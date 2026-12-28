import { PermissionFlagsBits, type GuildMember, type PermissionResolvable } from 'discord.js';
import { z } from 'zod';
import { defineSettings, type SettingField } from '../../core/settings.js';
import { domainOf } from './automod/links.js';
import { isUsableWord } from './automod/wordMatcher.js';
import { requirePower, requireServerOwner } from './guards.js';

const id = z.string().regex(/^\d{17,20}$/, 'is not a valid Discord id');
const ids = (max: number) => z.array(id).max(max, `can have at most ${max} entries`).default([]);
/** One channel or role; an empty string (or null from a form) means "not set". */
const optionalId = z.preprocess((v) => v ?? '', z.union([id, z.literal('')]));
const int = (min: number, max: number, fallback: number) => z.number().int('must be a whole number').min(min, `must be at least ${min}`).max(max, `must be at most ${max}`).default(fallback);
const off = z.boolean().default(false);

export const RULES = [
  { id: 'words', label: 'Bad words' }, { id: 'invites', label: 'Invite links' }, { id: 'links', label: 'Links' }, { id: 'mentions', label: 'Mass mentions' },
  { id: 'spam', label: 'Message spam' }, { id: 'duplicates', label: 'Repeated messages' }, { id: 'caps', label: 'Excessive capitals' },
] as const;
export type RuleId = (typeof RULES)[number]['id'];
export const ruleLabel = (rule: RuleId): string => RULES.find((r) => r.id === rule)!.label;
export const RULE_ACTIONS = ['delete', 'warn', 'timeout'] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];
const action = z.enum(RULE_ACTIONS).default('delete');
const actionOptions = [{ value: 'delete', label: 'Delete the message' }, { value: 'warn', label: 'Delete and warn' }, { value: 'timeout', label: 'Delete and time out' }];
const ruleFields = (rule: RuleId): SettingField[] => [
  { key: `${rule}Enabled`, label: `${ruleLabel(rule)}: on`, type: 'toggle' },
  { key: `${rule}Action`, label: `${ruleLabel(rule)}: action`, type: 'select', options: actionOptions },
];

export const MAX_WORDS = 500;
const automodSchema = z.object({
  wordsEnabled: off, wordsAction: action,
  words: z.array(z.string().trim().max(60, 'words can be at most 60 characters').refine(isUsableWord, 'each entry needs at least 2 letters; * is only allowed at the start or end')).max(MAX_WORDS, `can have at most ${MAX_WORDS} words`).default([]),
  useGlobalWords: z.boolean().default(true),
  invitesEnabled: off, invitesAction: action,
  linksEnabled: off, linksAction: action,
  linkChannels: ids(100),
  linkDomains: z.array(z.string().max(300).transform((value, ctx) => {
    const domain = domainOf(value);
    if (domain) return domain;
    ctx.addIssue({ code: 'custom', message: 'write domains like example.com' });
    return z.NEVER;
  })).max(200, 'can have at most 200 domains').default([]),
  mentionsEnabled: off, mentionsAction: action, mentionLimit: int(1, 50, 5),
  spamEnabled: off, spamAction: action, spamMessages: int(3, 30, 6), spamSeconds: int(2, 60, 5),
  duplicatesEnabled: off, duplicatesAction: action, duplicateLimit: int(2, 20, 3),
  capsEnabled: off, capsAction: action, capsPercent: int(50, 100, 75),
  timeoutMinutes: int(1, 40_320, 10),
  exemptRoles: ids(50), exemptChannels: ids(100),
});
export type AutomodSettings = z.infer<typeof automodSchema>;

export const automodSettings = defineSettings<AutomodSettings>({
  id: 'protection.automod',
  title: 'Automod',
  description: 'Removes unwanted messages. Members with Manage Messages are never affected.',
  schema: automodSchema as z.ZodType<AutomodSettings>,
  fields: [
    ...ruleFields('words'),
    { key: 'words', label: 'Bad words', type: 'list', help: 'One per line. Matches whole words, including common disguises. Use word* or *word* to match parts of words.' },
    { key: 'useGlobalWords', label: 'Also use the built-in word list', type: 'toggle' },
    ...ruleFields('invites'),
    ...ruleFields('links'),
    { key: 'linkChannels', label: 'Channels where links are allowed', type: 'channels' },
    { key: 'linkDomains', label: 'Domains allowed everywhere', type: 'list', help: 'One per line, such as example.com. Subdomains are included.' },
    ...ruleFields('mentions'),
    { key: 'mentionLimit', label: 'Most mentions in one message', type: 'number', min: 1, max: 50 },
    ...ruleFields('spam'),
    { key: 'spamMessages', label: 'Spam: most messages', type: 'number', min: 3, max: 30 },
    { key: 'spamSeconds', label: 'Spam: within this many seconds', type: 'number', min: 2, max: 60 },
    ...ruleFields('duplicates'),
    { key: 'duplicateLimit', label: 'Same message allowed this many times a minute', type: 'number', min: 2, max: 20 },
    ...ruleFields('caps'),
    { key: 'capsPercent', label: 'Capitals allowed (%)', type: 'number', min: 50, max: 100, help: 'Only messages with 12 or more letters are checked.' },
    { key: 'timeoutMinutes', label: 'Timeout length (minutes)', type: 'number', min: 1, max: 40_320 },
    { key: 'exemptRoles', label: 'Exempt roles', type: 'roles' },
    { key: 'exemptChannels', label: 'Exempt channels', type: 'channels' },
  ],
  authorize: (actor, next, _previous, changed) => {
    const touched = RULES.some(({ id: rule }) => next[`${rule}Action`] === 'timeout' && (changed.includes(`${rule}Action`) || (next[`${rule}Enabled`] && (changed.includes(`${rule}Enabled`) || changed.includes('timeoutMinutes')))));
    if (touched) requirePower(actor, PermissionFlagsBits.ModerateMembers, 'timeout');
  },
});

export const RAID_ACTIONS = ['log', 'timeout', 'kick', 'ban'] as const;
export type RaidAction = (typeof RAID_ACTIONS)[number];
export const RAID_NEEDS: Record<RaidAction, PermissionResolvable[]> = { log: [], timeout: [PermissionFlagsBits.ModerateMembers], kick: [PermissionFlagsBits.KickMembers], ban: [PermissionFlagsBits.BanMembers] };
/** Whoever sets a punishment must be allowed to hand it out. */
export const requireRaidRight = (actor: GuildMember, action: RaidAction): void => requirePower(actor, RAID_NEEDS[action], action);
const antiraidSchema = z.object({
  enabled: off, joinCount: int(3, 100, 10), joinSeconds: int(5, 300, 15), minAccountAgeHours: int(0, 8_760, 0),
  action: z.enum(RAID_ACTIONS).default('timeout'), timeoutMinutes: int(1, 40_320, 60), raidMinutes: int(1, 1_440, 15),
});
export type AntiraidSettings = z.infer<typeof antiraidSchema>;
export const antiraidSettings = defineSettings<AntiraidSettings>({
  id: 'protection.antiraid',
  title: 'Anti-raid',
  description: 'Reacts when many accounts join at once, or when very new accounts join.',
  schema: antiraidSchema as z.ZodType<AntiraidSettings>,
  fields: [
    { key: 'enabled', label: 'Anti-raid on', type: 'toggle' },
    { key: 'joinCount', label: 'Joins that count as a raid', type: 'number', min: 3, max: 100 },
    { key: 'joinSeconds', label: 'Within this many seconds', type: 'number', min: 5, max: 300 },
    { key: 'minAccountAgeHours', label: 'Minimum account age (hours)', type: 'number', min: 0, max: 8_760, help: '0 turns this check off. Younger accounts get the action below, raid or not.' },
    { key: 'action', label: 'Action', type: 'select', options: [{ value: 'log', label: 'Only log' }, { value: 'timeout', label: 'Time out' }, { value: 'kick', label: 'Kick' }, { value: 'ban', label: 'Ban' }] },
    { key: 'timeoutMinutes', label: 'Timeout length (minutes)', type: 'number', min: 1, max: 40_320 },
    { key: 'raidMinutes', label: 'Raid mode length (minutes)', type: 'number', min: 1, max: 1_440 },
  ],
  authorize: (actor, next, _previous, changed) => { if (changed.includes('action') || (next.enabled && changed.length)) requireRaidRight(actor, next.action); },
});

const antinukeSchema = z.object({
  enabled: off, action: z.enum(['alert', 'quarantine']).default('quarantine'), windowSeconds: int(10, 600, 60),
  channelDeletes: int(0, 50, 3), roleDeletes: int(0, 50, 3), bans: int(0, 100, 5), kicks: int(0, 100, 5), webhookCreates: int(0, 50, 5), permissionGrants: int(0, 50, 3), botAdds: int(0, 50, 2), roleChanges: int(0, 100, 20), totalActions: int(0, 200, 8),
});
export type AntinukeSettings = z.infer<typeof antinukeSchema>;
const limitField = (key: keyof AntinukeSettings, label: string, max: number): SettingField => ({ key, label, type: 'number', min: 0, max, help: '0 turns this check off.' });
/** Only the SERVER OWNER may change these. */
export const antinukeSettings = defineSettings<AntinukeSettings>({
  id: 'protection.antinuke',
  title: 'Anti-nuke',
  description: 'Stops one account from destroying the server. Only the server owner can change this.',
  schema: antinukeSchema as z.ZodType<AntinukeSettings>,
  fields: [
    { key: 'enabled', label: 'Anti-nuke on', type: 'toggle' },
    { key: 'action', label: 'Action', type: 'select', options: [{ value: 'quarantine', label: 'Remove their roles and alert' }, { value: 'alert', label: 'Only alert' }] },
    { key: 'windowSeconds', label: 'Count actions within (seconds)', type: 'number', min: 10, max: 600 },
    limitField('channelDeletes', 'Channels deleted', 50), limitField('roleDeletes', 'Roles deleted', 50), limitField('bans', 'Members banned', 100), limitField('kicks', 'Members kicked', 100),
    limitField('webhookCreates', 'Webhooks created', 50), limitField('permissionGrants', 'Dangerous permissions granted', 50), limitField('botAdds', 'Bots added', 50), limitField('roleChanges', 'Roles given or taken with the bot\'s commands', 100), limitField('totalActions', 'All except role changes together', 200),
  ],
  authorize: (actor) => requireServerOwner(actor.guild, actor.id),
});

const verificationSchema = z.object({
  enabled: off, mode: z.enum(['button', 'code']).default('button'), roleId: optionalId, channelId: optionalId,
  message: z.string().trim().max(1_000, 'can be at most 1000 characters').default('Press the button below to get access to the server.'),
  attempts: int(1, 10, 3), expiryMinutes: int(1, 30, 5),
});
export type VerificationSettings = z.infer<typeof verificationSchema>;
export const verificationSettings = defineSettings<VerificationSettings>({
  id: 'protection.verification',
  title: 'Verification',
  description: 'New members press a button, or solve a code, to get a role. Post the panel with /verify panel.',
  schema: verificationSchema as z.ZodType<VerificationSettings>,
  fields: [
    { key: 'enabled', label: 'Verification on', type: 'toggle' },
    { key: 'mode', label: 'Method', type: 'select', options: [{ value: 'button', label: 'Press a button' }, { value: 'code', label: 'Type a code from an image' }] },
    { key: 'roleId', label: 'Role to give', type: 'role', help: 'Roles with moderation powers are refused.' },
    { key: 'channelId', label: 'Panel channel', type: 'channel' },
    { key: 'message', label: 'Panel text', type: 'textarea' },
    { key: 'attempts', label: 'Wrong answers allowed', type: 'number', min: 1, max: 10 },
    { key: 'expiryMinutes', label: 'Code valid for (minutes)', type: 'number', min: 1, max: 30 },
  ],
  authorize: (actor, next, previous, changed) => { if (changed.includes('roleId') || (next.enabled && !previous.enabled)) requirePower(actor, PermissionFlagsBits.ManageRoles, 'verification'); },
});
