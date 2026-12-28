import { ChannelType, OverwriteType, type Guild, type GuildChannelCreateOptions } from 'discord.js';
import type { App } from '../../../core/app.js';
import { coreSettings } from '../../../core/coreSettings.js';
import { grantable, planOverwrites, planRestore, remapIds, type Current, type RestorePlan } from './plan.js';
import type { ChannelSnapshot, Snapshot } from './snapshot.js';

export interface RestoreResult { roles: number; channels: number; settings: number; skipped: string[] }

export function currentState(guild: Guild): Current {
  return {
    roles: guild.roles.cache.map((r) => ({ id: r.id, name: r.name })),
    channels: [...guild.channels.cache.values()].filter((c) => !c.isThread()).map((c) => ({ id: c.id, name: c.name, type: c.type, parentName: c.parent?.name ?? null })),
    botPermissions: guild.members.me?.permissions.bitfield ?? 0n,
  };
}

function channelOptions(channel: ChannelSnapshot, parent: string | undefined): GuildChannelCreateOptions {
  const voice = channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice;
  const category = channel.type === ChannelType.GuildCategory;
  return {
    name: channel.name, type: channel.type as GuildChannelCreateOptions['type'], ...(parent && { parent }),
    ...(!voice && !category && channel.topic && { topic: channel.topic }), ...(!category && { nsfw: channel.nsfw }), ...(!category && channel.slowmode > 0 && { rateLimitPerUser: channel.slowmode }),
    ...(voice && { bitrate: Math.min(channel.bitrate ?? 64_000, 96_000), userLimit: channel.userLimit ?? 0 }),
  };
}

/** Only fills in settings that this server does not have at the moment. */
function restoreSettings(app: App, guildId: string, saved: Snapshot['settings'], ids: ReadonlyMap<string, string>, actorId: string): number {
  const defs = [coreSettings, ...app.registry.modules.flatMap((m) => m.settings ?? [])];
  let count = 0;
  for (const def of defs) {
    if (!(def.id in saved) || app.db.prepare('SELECT 1 FROM guild_settings WHERE guild_id = ? AND module = ?').get(guildId, def.id)) continue;
    try { app.settings.update(guildId, def, remapIds(saved[def.id], ids) as object, actorId); count++; } catch (err) { app.log.warn({ err, settings: def.id }, 'saved settings no longer fit'); }
  }
  return count;
}

/** Additive: creates what is missing and never edits or deletes. One failed item does not stop the rest. */
export async function restore(app: App, guild: Guild, snapshot: Snapshot, actorId: string): Promise<RestoreResult> {
  const plan: RestorePlan = planRestore(snapshot, currentState(guild));
  const bot = guild.members.me?.permissions.bitfield ?? 0n;
  const reason = 'Backup restore by the server owner';
  const ids = new Map([...plan.known, [snapshot.guildId, guild.id]]);
  const skipped = [...plan.skipped];
  const fail = (what: string, err: unknown) => { app.log.warn({ err, guild: guild.id }, 'backup item could not be restored'); skipped.push(`${what}: Discord refused`); };
  let [roles, channels] = [0, 0];
  // Discord puts each new role at the bottom, so creating from the top down keeps the old order.
  for (const role of [...plan.roles].sort((a, b) => b.position - a.position)) {
    const permissions = grantable(role.permissions, bot);
    try {
      const created = await guild.roles.create({ name: role.name, colors: { primaryColor: role.color }, hoist: role.hoist, mentionable: role.mentionable, permissions, reason });
      ids.set(role.id, created.id);
      roles++;
      if (permissions !== BigInt(role.permissions)) skipped.push(`Role ${role.name}: created without permissions that I don't have`);
    } catch (err) { fail(`Role ${role.name}`, err); }
  }
  const wanted = new Set(plan.channels.flatMap((c) => c.overwrites.filter((o) => o.type === 'member').map((o) => o.id)));
  const members = new Set(wanted.size ? (await guild.members.fetch({ user: [...wanted].slice(0, 100) }).catch(() => guild.members.cache)).keys() : []);
  for (const channel of plan.channels) {
    const { overwrites, blocked } = planOverwrites(channel, ids, members, bot);
    if (blocked) { skipped.push(`Channel ${channel.name}: I lack a permission that it restricts, so it would be too open`); continue; }
    try {
      const created = await guild.channels.create({
        ...channelOptions(channel, channel.parentId ? ids.get(channel.parentId) : undefined), reason,
        permissionOverwrites: overwrites.map((o) => ({ ...o, type: o.type === 'role' ? OverwriteType.Role : OverwriteType.Member })),
      });
      ids.set(channel.id, created.id);
      channels++;
    } catch (err) { fail(`Channel ${channel.name}`, err); }
  }
  return { roles, channels, settings: restoreSettings(app, guild.id, snapshot.settings, ids, actorId), skipped };
}
