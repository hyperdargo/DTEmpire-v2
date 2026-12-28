import { AuditLogEvent, PermissionFlagsBits, PermissionsBitField, type Guild, type GuildAuditLogsEntry } from 'discord.js';
import { TtlMap } from '../../../core/ttlMap.js';
import type { AntinukeSettings } from '../settings.js';

export type NukeKind = 'channelDeletes' | 'roleDeletes' | 'bans' | 'kicks' | 'webhookCreates' | 'permissionGrants' | 'botAdds' | 'roleChanges';
export const KIND_TEXT: Record<NukeKind, string> = {
  channelDeletes: 'channels deleted', roleDeletes: 'roles deleted', bans: 'members banned', kicks: 'members kicked', webhookCreates: 'webhooks created', permissionGrants: 'dangerous permissions granted', botAdds: 'bots added', roleChanges: 'roles given or taken with my commands',
};

/** Permissions that let an account take over or wreck a server. */
export const DANGEROUS = new PermissionsBitField([
  PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.BanMembers, PermissionFlagsBits.KickMembers,
]).freeze();
export const isDangerous = (bits: bigint): boolean => (bits & DANGEROUS.bitfield) !== 0n;

const SIMPLE: Partial<Record<AuditLogEvent, NukeKind>> = {
  [AuditLogEvent.ChannelDelete]: 'channelDeletes', [AuditLogEvent.RoleDelete]: 'roleDeletes', [AuditLogEvent.MemberBanAdd]: 'bans', [AuditLogEvent.MemberKick]: 'kicks', [AuditLogEvent.WebhookCreate]: 'webhookCreates', [AuditLogEvent.BotAdd]: 'botAdds',
};
type Entry = Pick<GuildAuditLogsEntry, 'action' | 'changes' | 'extra'>;

function toBits(value: unknown): bigint {
  try { return typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' ? BigInt(value) : 0n; } catch { return 0n; }
}

function grantsPower(entry: Entry, guild: Pick<Guild, 'roles'>): boolean {
  const changes = (entry.changes ?? []) as { key: string; old?: unknown; new?: unknown }[];
  if (entry.action === AuditLogEvent.MemberRoleUpdate) {
    const added = changes.filter((c) => c.key === '$add').flatMap((c) => (Array.isArray(c.new) ? c.new as { id: string }[] : []));
    return added.some((r) => isDangerous(guild.roles.cache.get(r.id)?.permissions.bitfield ?? 0n));
  }
  return changes.some((c) => c.key === 'permissions' && isDangerous(toBits(c.new) & ~toBits(c.old)));
}

/** What a destructive audit log entry counts as, or null for ordinary work. */
export function classify(entry: Entry, guild: Pick<Guild, 'roles'>): { kind: NukeKind; count: number } | null {
  const simple = SIMPLE[entry.action];
  if (simple) return { kind: simple, count: 1 };
  if (entry.action === AuditLogEvent.MemberPrune) {
    const removed = Number((entry.extra as { removed?: unknown } | null)?.removed ?? 1);
    return { kind: 'kicks', count: Number.isFinite(removed) ? Math.min(1_000, Math.max(0, removed)) : 1 };
  }
  const grant = entry.action === AuditLogEvent.RoleCreate || entry.action === AuditLogEvent.RoleUpdate || entry.action === AuditLogEvent.MemberRoleUpdate;
  return grant && grantsPower(entry, guild) ? { kind: 'permissionGrants', count: 1 } : null;
}

export type Counts = Partial<Record<NukeKind, number>>;

export class NukeTracker {
  private readonly recent = new TtlMap<string, { kind: NukeKind; count: number; at: number }[]>(600_000, 20_000);
  add(key: string, kind: NukeKind, count: number, windowMs: number, now: number): Counts {
    const list = [...(this.recent.get(key) ?? []).filter((e) => now - e.at < windowMs), { kind, count, at: now }].slice(-300);
    this.recent.set(key, list);
    return list.reduce<Counts>((sum, e) => ({ ...sum, [e.kind]: (sum[e.kind] ?? 0) + e.count }), {});
  }
  clear(key: string): void { this.recent.delete(key); }
}

/** Limits that were reached. Kinds switched off (0) count neither alone nor in the total, and role changes, often made in bulk, only alone. */
export function exceeded(counts: Counts, s: Readonly<AntinukeSettings>): boolean {
  const watched = (Object.entries(counts) as [NukeKind, number][]).filter(([kind]) => s[kind] > 0);
  const total = watched.reduce((sum, [kind, n]) => (kind === 'roleChanges' ? sum : sum + n), 0);
  return watched.some(([kind, n]) => n >= s[kind]) || (s.totalActions > 0 && total >= s.totalActions);
}

export function describeCounts(counts: Counts): string {
  return (Object.entries(counts) as [NukeKind, number][]).map(([kind, n]) => `${n} ${KIND_TEXT[kind]}`).join(', ');
}
