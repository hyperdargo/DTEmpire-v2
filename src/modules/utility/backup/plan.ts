import { ChannelType, PermissionsBitField } from 'discord.js';
import { BACKUP_CHANNELS, type ChannelSnapshot, type RoleSnapshot, type Snapshot } from './snapshot.js';

const MAX_ROLES = 250;
const MAX_CHANNELS = 500;
const ADMIN = PermissionsBitField.Flags.Administrator;

/** The server as it is now, reduced to what planning needs. */
export interface Current { roles: { id: string; name: string }[]; channels: { id: string; name: string; type: number; parentName: string | null }[]; botPermissions: bigint }
export interface RestorePlan {
  roles: RoleSnapshot[];
  channels: ChannelSnapshot[];
  /** Old id -> id of something that is still here. */
  known: Map<string, string>;
  skipped: string[];
}

/** Decides what is missing. Existing things are matched by id, then by name, and never changed. */
export function planRestore(snapshot: Snapshot, current: Current): RestorePlan {
  const known = new Map<string, string>();
  const skipped: string[] = [];
  const roles: RoleSnapshot[] = [];
  for (const role of snapshot.roles) {
    const here = current.roles.find((r) => r.id === role.id) ?? current.roles.find((r) => r.name === role.name);
    if (here) known.set(role.id, here.id);
    else if (role.managed) skipped.push(`Role ${role.name}: it belonged to a bot or integration`);
    else if (role.position >= snapshot.botPosition) skipped.push(`Role ${role.name}: it was above my role`);
    else if (current.roles.length + roles.length >= MAX_ROLES) skipped.push(`Role ${role.name}: the server is at the role limit`);
    else roles.push(role);
  }
  const parentName = (id: string | null) => snapshot.channels.find((c) => c.id === id)?.name ?? null;
  const channels: ChannelSnapshot[] = [];
  // Categories first, so that their channels can be put inside.
  const ordered = [...snapshot.channels].sort((a, b) => Number(b.type === ChannelType.GuildCategory) - Number(a.type === ChannelType.GuildCategory));
  for (const channel of ordered) {
    const same = current.channels.filter((c) => c.type === channel.type && c.name === channel.name);
    const here = current.channels.find((c) => c.id === channel.id) ?? same.find((c) => c.parentName === parentName(channel.parentId));
    if (here) known.set(channel.id, here.id);
    else if (!BACKUP_CHANNELS.has(channel.type)) skipped.push(`Channel ${channel.name}: unsupported type`);
    else if (current.channels.length + channels.length >= MAX_CHANNELS) skipped.push(`Channel ${channel.name}: the server is at the channel limit`);
    else channels.push(channel);
  }
  return { roles, channels, known, skipped };
}

/** The bot can only hand out what it has itself. */
export function grantable(permissions: string, bot: bigint): bigint {
  return (bot & ADMIN) === ADMIN ? BigInt(permissions) : BigInt(permissions) & bot;
}

export interface OverwritePlan { overwrites: { id: string; type: 'role' | 'member'; allow: bigint; deny: bigint }[]; blocked: boolean }
/** `blocked`: a denial cannot be reproduced, so creating the channel would leave it more open than it was. */
export function planOverwrites(channel: ChannelSnapshot, ids: ReadonlyMap<string, string>, members: ReadonlySet<string>, bot: bigint): OverwritePlan {
  let blocked = false;
  const overwrites = channel.overwrites.flatMap((o) => {
    const id = o.type === 'role' ? ids.get(o.id) : members.has(o.id) ? o.id : undefined;
    if (!id) return [];
    const deny = grantable(o.deny, bot);
    if (deny !== BigInt(o.deny)) blocked = true;
    return [{ id, type: o.type, allow: grantable(o.allow, bot), deny }];
  });
  return { overwrites, blocked };
}

/** Points saved role and channel ids at their replacements, in any nesting. */
export function remapIds(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => remapIds(v, ids));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [ids.get(k) ?? k, remapIds(v, ids)]));
  return value;
}
