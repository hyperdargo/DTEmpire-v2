import { PermissionFlagsBits, type Guild, type GuildMember, type Invite } from 'discord.js';
import type { App } from '../../../core/app.js';
import { attribute, GRACE_MS, isFake, isLastUse, newUses, type Attribution, type InviteUse, type Snapshot } from './logic.js';
import { recordJoin } from './store.js';

interface GuildInvites { snapshot: Map<string, InviteUse> | null; pool: InviteUse[]; poolUntil: number }
interface Waiting { member: GuildMember; resolve: (result: Attribution) => void }

const toUse = (invite: Invite): InviteUse => ({
  code: invite.code, uses: invite.uses ?? 0, maxUses: invite.maxUses ?? 0, inviterId: invite.inviterId ?? invite.inviter?.id ?? null, inviterName: invite.inviter?.displayName ?? null, expiresAt: invite.expiresTimestamp,
});

/** Reads all invites including the vanity link; null when the bot may not see them. */
export async function fetchSnapshot(guild: Guild): Promise<Map<string, InviteUse> | null> {
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild)) return null;
  const invites = await guild.invites.fetch({ cache: false });
  const snapshot = new Map(invites.map((invite) => [invite.code, toUse(invite)]));
  if (guild.vanityURLCode) {
    const vanity = await guild.fetchVanityData().catch(() => null);
    if (vanity?.code) snapshot.set(vanity.code, { code: vanity.code, uses: vanity.uses, maxUses: 0, inviterId: null, inviterName: null, expiresAt: null, vanity: true });
  }
  return snapshot;
}

/** Works out which invite each member used by comparing use counts before and after the join. */
export class InviteTracker {
  /** One small entry per server the bot is in; removed when it leaves. */
  private readonly guilds = new Map<string, GuildInvites>();
  private readonly queues = new Map<string, Waiting[]>();
  constructor(private readonly app: App, private readonly read: (guild: Guild) => Promise<Map<string, InviteUse> | null> = fetchSnapshot, private readonly now: () => number = Date.now) {}

  async load(guild: Guild): Promise<void> {
    const snapshot = await this.safeRead(guild);
    this.guilds.set(guild.id, { snapshot, pool: [], poolUntil: 0 });
  }
  forget(guildId: string): void { this.guilds.delete(guildId); }

  created(guildId: string, invite: Invite): void { this.guilds.get(guildId)?.snapshot?.set(invite.code, toUse(invite)); }
  /** An invite on its last use is deleted by Discord just before the join event, so it is kept for a moment. */
  deleted(guildId: string, code: string): void {
    const snapshot = this.guilds.get(guildId)?.snapshot;
    const invite = snapshot?.get(code);
    if (!snapshot || !invite) return;
    if (isLastUse(invite)) snapshot.set(code, { ...invite, deletedAt: this.now() });
    else snapshot.delete(code);
  }

  /** Records who invited the member. Never throws; joins that arrive together share one request. */
  join(member: GuildMember): Promise<Attribution> {
    return new Promise((resolve) => {
      const queue = this.queues.get(member.guild.id);
      if (queue) { queue.push({ member, resolve }); return; }
      this.queues.set(member.guild.id, [{ member, resolve }]);
      void this.drain(member.guild);
    });
  }

  private async drain(guild: Guild): Promise<void> {
    const queue = this.queues.get(guild.id)!;
    while (queue.length) {
      // Taken before the request: someone who joins while it runs may not be counted in its answer yet.
      const batch = queue.splice(0);
      this.settle(guild, batch, await this.safeRead(guild));
    }
    this.queues.delete(guild.id);
  }

  private settle(guild: Guild, batch: Waiting[], fresh: Map<string, InviteUse> | null): void {
    const now = this.now();
    const known = this.guilds.get(guild.id);
    const before: Snapshot | null = known?.snapshot ?? null;
    const leftover = known && known.poolUntil > now ? known.pool : [];
    let pool = before && fresh ? [...leftover, ...newUses(before, fresh, now)] : [];
    for (const { member, resolve } of batch) {
      const { result, rest } = attribute(pool);
      pool = rest;
      this.save(member, result, now);
      resolve(result);
    }
    this.guilds.set(guild.id, { snapshot: fresh ?? known?.snapshot ?? null, pool: pool.slice(0, 1_000), poolUntil: now + GRACE_MS });
  }

  private save(member: GuildMember, source: Attribution, now: number): void {
    try {
      if (member.user.bot) return;
      recordJoin(this.app.db, member.guild.id, member.id, source, isFake(member.user.createdTimestamp, now, member.id, source.inviterId), now);
    } catch (err) { this.app.log.error({ err, guild: member.guild.id }, 'invite was not saved'); }
  }

  private async safeRead(guild: Guild): Promise<Map<string, InviteUse> | null> {
    try { return await this.read(guild); } catch (err) { this.app.log.debug({ err, guild: guild.id }, 'invites could not be read'); return null; }
  }
}
