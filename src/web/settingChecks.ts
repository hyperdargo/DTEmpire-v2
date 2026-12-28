import { PermissionFlagsBits, type GuildBasedChannel } from 'discord.js';
import { UserError } from '../core/errors.js';
import { assertCanManageRole } from '../core/permissions.js';
import { assertCanPost } from '../core/posting.js';
import type { SettingField } from '../core/settings.js';
import type { Granted } from './access.js';
import { HttpError } from './errors.js';
import { channelKind, type AnySettings, type ChannelKind } from './guildView.js';

type Values = Readonly<Record<string, unknown>>;
const CHANNEL_FIELDS: Partial<Record<SettingField['type'], ChannelKind>> = { channel: 'text', channels: 'text', voice: 'voice', category: 'category' };

/**
 * Role fields the bot only compares or mentions ("settingsId.key"). Every other role field, including
 * new ones, counts as handing the role out and needs Manage Roles.
 */
const REFERENCED_ONLY = new Set(['music.djRoleId', 'engagement.giveaways.pingRole', 'engagement.leveling.noXpRoles', 'protection.automod.exemptRoles']);
const isReferencedOnly = (path: string) => REFERENCED_ONLY.has(path) || /^support\.\w+\.staffRole$/.test(path);

/** Rule texts are written for Discord messages; the dashboard shows them as plain text. */
function plain(message: string, { guild }: Granted): string {
  return message.replaceAll('**', '').replace(/<#(\d+)>/g, (_all, id: string) => `#${guild.channels.cache.get(id)?.name ?? 'unknown'}`);
}

/** Runs a permission rule shared with the commands; what it refuses becomes a 403. */
function allow(granted: Granted, rule: () => unknown, label?: string): void {
  try { rule(); } catch (err) {
    if (!(err instanceof UserError)) throw err;
    throw new HttpError(403, `${label ? `${label}: ` : ''}${plain(err.message, granted)}`);
  }
}

/** The module's own rules. `previous` is what `changed` is measured against. */
export function authorizeChange(granted: Granted, def: AnySettings, next: Values, previous: Values, changed: readonly string[]): void {
  allow(granted, () => def.authorize?.(granted.member, next, previous, changed));
}

/** A manager may save only ids of this server that they could also use with the matching command. */
export function checkReferences(granted: Granted, def: AnySettings, next: Values, previous: Values, changed: readonly string[]): void {
  for (const field of def.fields.filter((f) => changed.includes(f.key))) {
    const before = idsIn(previous[field.key]), after = idsIn(next[field.key]);
    const added = after.filter((id) => !before.includes(id));
    const kind = CHANNEL_FIELDS[field.type];
    if (kind) {
      for (const id of added) checkChannel(granted, field, id, kind);
      // Taking a channel off an ignore list can expose what is written there, so that needs access too.
      if (field.type === 'channels') for (const id of before.filter((old) => !after.includes(old))) checkRemoved(granted, field, id);
    } else if (field.type === 'role' || field.type === 'roles') {
      for (const id of added) checkRole(granted, field, id, isReferencedOnly(`${def.id}.${field.key}`));
    }
  }
}

const idsIn = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string' && v !== '');

function assertCanView({ member }: Granted, channel: GuildBasedChannel): void {
  if (!channel.permissionsFor(member)?.has('ViewChannel')) throw new UserError(`You can't see ${channel}.`);
}

function checkChannel(granted: Granted, field: SettingField, id: string, kind: ChannelKind): void {
  const channel = granted.guild.channels.cache.get(id);
  if (!channel || channelKind(channel) !== kind) throw new HttpError(400, `${field.label}: pick a ${kind === 'category' ? 'category' : `${kind} channel`} from this server.`);
  // A single text channel is always one the bot posts to; lists only include or leave out channels.
  allow(granted, () => (field.type === 'channel' ? assertCanPost(channel, granted.member) : assertCanView(granted, channel)), field.label);
}

function checkRemoved(granted: Granted, field: SettingField, id: string): void {
  const channel = granted.guild.channels.cache.get(id);
  if (channel) allow(granted, () => assertCanView(granted, channel), field.label);
}

function checkRole(granted: Granted, field: SettingField, id: string, referencedOnly: boolean): void {
  const { guild, member, isOwner } = granted;
  const role = guild.roles.cache.get(id);
  if (!role) throw new HttpError(400, `${field.label}: pick a role from this server.`);
  allow(granted, () => {
    if (!referencedOnly && !isOwner && !member.permissions.has(PermissionFlagsBits.ManageRoles)) throw new UserError('You need Manage Roles to choose this role.');
    assertCanManageRole(member, role);
  }, field.label);
}
