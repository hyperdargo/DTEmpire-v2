import { coreSettings } from '../core/coreSettings.js';
import { logSettings } from '../modules/community/logs/settings.js';
import { autoroleSettings } from '../modules/community/roles/autoroleSettings.js';
import { autoroomSettings } from '../modules/community/rooms/settings.js';
import { leaveSettings, welcomeSettings } from '../modules/community/welcome/settings.js';
import { economySettings } from '../modules/economy/settings.js';
import { birthdaySettings, giveawaySettings, levelingSettings, starboardSettings, suggestionSettings } from '../modules/engagement/settings.js';
import { PROFILE_IDS, musicSettings } from '../modules/music/settings.js';
import { verificationSettings } from '../modules/protection/settings.js';
import { supportSettings, typeSettings } from '../modules/support/settings.js';
import { TICKET_TYPES, type TicketType } from '../modules/support/types.js';
import { mediaSettings } from '../modules/utility/settings.js';
import type { ImportContext } from './context.js';
import { BAD_ID, skip } from './report.js';
import { NOBODY } from './saveSettings.js';
import { UNUSED_DEFAULTS, unusedReason } from './legacyConfig.js';
import { bool, id, list, num, rec, text, type Rec } from './values.js';

/** Reads one server's old config and remembers which fields were looked at. */
class Fields {
  private readonly used = new Set<string>(['guild_id', 'created_at', 'updated_at']);
  constructor(private readonly ctx: ImportContext, readonly guildId: string, private readonly config: Rec) {}

  raw(key: string): unknown { this.used.add(key); return this.config[key]; }
  /** A channel or role id. Unset fields give undefined; broken ones are reported. */
  id(key: string): string | undefined {
    const value = this.raw(key);
    if (value === null || value === undefined || value === '') return undefined;
    const found = id(value);
    if (!found) this.ctx.report.count('settings', skip(`old setting ${key} is not a valid id`), `${this.guildId}: ${JSON.stringify(value).slice(0, 60)}`);
    return found ?? undefined;
  }
  bool(key: string): boolean | undefined { return bool(this.raw(key)); }
  /** Numbers saved as text are read as numbers. Anything unreadable is passed on, so the schema rejects and reports it. */
  number(key: string): unknown { const v = this.raw(key); return v === null || v === '' || v === undefined ? undefined : num(v) ?? v; }
  rest(): [string, unknown][] { return Object.entries(this.config).filter(([k]) => !this.used.has(k)); }
}

const empty = (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
const round = (v: unknown, divide = 1): unknown => (typeof v === 'number' ? Math.round(v / divide) : v);

/** v2: {user} was the plain name and {mention} the ping. In v3 {user} is the ping. */
export const greeting = (raw: unknown): string | undefined =>
  (typeof raw === 'string' ? raw.replaceAll('{user}', '{username}').replaceAll('{mention}', '{user}').replaceAll('{count}', '{membercount}') : raw === null ? '' : undefined);

function community(ctx: ImportContext, f: Fields): void {
  const { guildId } = f;
  // v2 sent a greeting picture-embed plus the text; the v3 equivalent of the extra greeting is the image card.
  const card = f.bool('welcome_embed') ?? true;
  const greetingOf = (name: 'welcome' | 'leave') => ({ channelId: f.id(`${name}_channel`), message: greeting(f.raw(`${name}_message`)), embed: false, card });
  const welcome = greetingOf('welcome'), leave = greetingOf('leave');
  if (welcome.channelId) ctx.set(guildId, welcomeSettings, welcome);
  if (leave.channelId) ctx.set(guildId, leaveSettings, leave);
  const role = f.id('auto_role');
  if (role) {
    ctx.set(guildId, autoroleSettings, { memberRoles: [role] });
    ctx.report.review('Automatic role for new members. Check it has no moderation permissions: v3 refuses to give such roles', `${guildId}: role ${role}`);
  }
  const hubChannelId = f.id('autoroom_creator');
  const room = {
    hubChannelId, categoryId: f.id('autoroom_category'), nameTemplate: roomName(f.raw('autoroom_format')), userLimit: round(f.number('autoroom_limit')),
    bitrate: round(f.number('autoroom_bitrate')), private: f.bool('autoroom_private'),
  };
  f.raw('autoroom_cleanup'); // Never used by v2 either: both versions remove a room as soon as it is empty.
  if (hubChannelId) ctx.set(guildId, autoroomSettings, room);
  ctx.set(guildId, logSettings, {
    moderation: f.id('mod_log_channel'), member: f.id('join_leave_log_channel'), message: f.id('message_log_channel'), role: f.id('role_log_channel'), channel: f.id('channel_log_channel'),
    voice: f.id('voice_log_channel'), invite: f.id('invite_log_channel'), ticket: f.id('ticket_log_channel'), server: f.id('audit_log_channel'),
    economy: f.id('economy_log_channel'), leveling: f.id('leveling_log_channel'), giveaway: f.id('giveaway_log_channel'),
  });
}
function roomName(raw: unknown): string | undefined {
  const name = text(raw, 100);
  return name?.replaceAll('{user}', '{username}').replaceAll('{game}', '').trim().slice(0, 100) || undefined;
}

function engagement(ctx: ImportContext, f: Fields): void {
  const channel = f.id('level_up_channel');
  ctx.set(f.guildId, levelingSettings, {
    enabled: f.raw('leveling_enabled') === undefined ? undefined : !!f.raw('leveling_enabled') && f.bool('leveling_enabled') !== false,
    messageXp: round(f.number('xp_per_message') || undefined), cooldownSeconds: round(f.number('xp_cooldown') || undefined, 1000), multiplier: f.number('level_multiplier') || undefined,
    // v2 always announced where the member was chatting, and also in the channel when one was set.
    announce: channel ? 'channel' : 'current', announceChannel: channel,
  });
  ctx.set(f.guildId, suggestionSettings, { channel: f.id('suggestion_channel') });
  ctx.set(f.guildId, birthdaySettings, { channel: f.id('birthday_channel') });
  const starboard = f.id('starboard_channel');
  f.raw('starboard_enabled');
  if (starboard) {
    ctx.set(f.guildId, starboardSettings, { channel: starboard });
    ctx.report.review('Starboard channel imported but switched off, because v2 never posted to it', f.guildId);
  }
}

function other(ctx: ImportContext, f: Fields): void {
  const { guildId } = f;
  const prefix = f.raw('prefix');
  if (!empty(prefix) && prefix !== '^') {
    ctx.set(guildId, coreSettings, { prefix });
    ctx.report.review('Server prefix imported. v2 stored it but always answered to its global prefix', `${guildId}: ${String(prefix).slice(0, 10)}`);
  }
  const symbol = f.raw('currency_symbol');
  ctx.set(guildId, economySettings, { dailyAmount: round(f.number('daily_amount')), currencySymbol: empty(symbol) || symbol === '\u{1fa99}' ? undefined : symbol });
  const profile = text(f.raw('dj_mode_profile'), 20)?.toLowerCase();
  if (profile && !(PROFILE_IDS as readonly string[]).includes(profile)) ctx.report.count('settings', skip('unknown DJ profile'), `${guildId}: ${profile}`);
  ctx.set(guildId, musicSettings, { musicChannelId: f.id('music_channel'), djMode: f.bool('dj_mode_enabled'), djProfile: PROFILE_IDS.find((p) => p === profile) });
  const verify = f.id('verification_channel');
  if (verify) {
    ctx.set(guildId, verificationSettings, { channelId: verify });
    ctx.report.review('Verification channel imported but switched off, because v2 had no working verification', guildId);
  }
  ctx.set(guildId, mediaSettings, { channel: f.id('media_notification_channel') });
  importCreators(ctx, guildId, f.raw('media_creators'));
}

const MAX_FEEDS = 25;
/** Feeds are stored by account id. Names need an online lookup, which an offline import can't do. */
function importCreators(ctx: ImportContext, guildId: string, raw: unknown): void {
  const has = ctx.db.prepare("SELECT 1 FROM utility_feeds WHERE guild_id = ? AND platform = 'youtube' AND account_id = ?");
  const count = ctx.db.prepare('SELECT COUNT(*) AS n FROM utility_feeds WHERE guild_id = ?');
  const add = ctx.db.prepare("INSERT INTO utility_feeds (guild_id, platform, account_id, name, channel_id, created_by, created_at) VALUES (?, 'youtube', ?, ?, NULL, ?, ?)");
  ctx.each('media creators', list(raw).map((c, i) => [`${guildId} creator[${i}]`, c] as const), (_key, r) => {
    const platform = text(r.platform, 20)?.toLowerCase() ?? 'unknown';
    const name = text(r.username, 100) ?? '';
    const account = platform === 'youtube' ? /(?:^|\/channel\/)(UC[\w-]{22})(?:$|[/?])/.exec(name)?.[1] : undefined;
    if (!account) {
      ctx.report.review('Creator to add again with /medianotifi add', `${guildId}: ${platform} ${name}`);
      return skip(platform === 'tiktok' ? 'TikTok has no feed that bots may read' : 'stored by name, which needs an online lookup');
    }
    if (has.get(guildId, account)) return skip('already followed');
    if ((count.get(guildId) as { n: number }).n >= MAX_FEEDS) return skip(`more than ${MAX_FEEDS} creators`);
    add.run(guildId, account, name, id(r.addedBy) ?? NOBODY, ctx.now);
    return undefined;
  });
}

function leftovers(ctx: ImportContext, f: Fields): void {
  for (const [key, value] of f.rest()) {
    if (empty(value) || (key in UNUSED_DEFAULTS && UNUSED_DEFAULTS[key] === value)) continue;
    ctx.report.notImported(`server setting ${key}: ${unusedReason(key)}`, `${f.guildId}: ${JSON.stringify(value)?.slice(0, 60)}`);
  }
}

const COLORS = [[0x5865f2, 'blue'], [0x4f545c, 'grey'], [0x57f287, 'green'], [0x43b581, 'green'], [0xed4245, 'red']] as const;
/** The nearest of the four colours Discord buttons can have. */
export function buttonColor(raw: unknown): string | undefined {
  const hex = /^#?([0-9a-f]{6})$/i.exec(text(raw, 10) ?? '')?.[1];
  if (!hex) return undefined;
  const channels = (n: number) => [n >> 16, (n >> 8) & 255, n & 255];
  const wanted = channels(Number.parseInt(hex, 16));
  const distance = (n: number) => channels(n).reduce((sum, c, i) => sum + (c - wanted[i]!) ** 2, 0);
  return [...COLORS].sort((a, b) => distance(a[0]) - distance(b[0]))[0]![1];
}

function importTicketSystems(ctx: ImportContext): void {
  ctx.each('ticket settings', Object.entries(rec(ctx.source.database.ticketSystems)), (key, r) => {
    const [, keyGuild, keyType] = /^(\d{17,20})_(\w+)$/.exec(key) ?? [];
    const guildId = keyGuild ?? id(r.guild_id);
    const type = TICKET_TYPES.find((t): t is TicketType => t === (keyType ?? r.type));
    if (!guildId) return skip(BAD_ID);
    if (!type) return skip('unknown ticket type');
    const given = (field: string): unknown => (empty(r[field]) ? undefined : r[field]);
    ctx.set(guildId, typeSettings[type], {
      enabled: bool(r.enabled), category: given('category_id'), staffRole: given('support_role_id'), welcome: given('welcome_message'),
      buttonLabel: given('button_label'), buttonEmoji: given('button_emoji'), buttonColor: buttonColor(r.button_color),
    });
    const log = id(r.log_channel_id);
    if (log) ctx.set(guildId, supportSettings, { logChannel: log });
    if (bool(r.enabled)) ctx.report.review('Tickets are on. Post the ticket panel again: buttons on old panels no longer work', `${guildId}: ${type}`);
    if (!empty(r.panel_channel_id)) ctx.report.notImported('ticket panel channels (the panel has to be posted again)', `${guildId}: ${type}`);
    return undefined;
  });
}

export function importGuildConfigs(ctx: ImportContext): void {
  ctx.each('server configs', Object.entries(rec(ctx.source.database.guildConfigs)), (key, r) => {
    const guildId = id(key) ?? id(r.guild_id);
    if (!guildId) return skip(BAD_ID);
    const f = new Fields(ctx, guildId, r);
    community(ctx, f);
    engagement(ctx, f);
    other(ctx, f);
    leftovers(ctx, f);
    return undefined;
  });
  for (const [guildId, role] of Object.entries(rec(ctx.source.database.giveawayPingRole))) {
    if (id(guildId) && id(role)) ctx.set(guildId, giveawaySettings, { pingRole: role });
    else if (!empty(role)) ctx.report.count('settings', skip('giveaway ping role without valid ids'), guildId);
  }
  importTicketSystems(ctx);
}
