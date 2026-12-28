import { DiscordAPIError, PermissionFlagsBits, type Guild, type GuildBasedChannel, type GuildMember, type Message, type PermissionsBitField } from 'discord.js';
import type { App } from '../../../core/app.js';
import { RULES, automodSettings, type AutomodSettings } from '../settings.js';
import { stateOf } from '../state.js';
import { detect, type MessageFacts, type Violation } from './detect.js';
import { inviteCodes } from './links.js';
import { punish } from './punish.js';
import { WordMatcher } from './wordMatcher.js';

const UNKNOWN_MESSAGE = 10008;
/** Later "edits" are pins, embeds and other updates of old messages. */
const EDIT_WINDOW_MS = 60_000;
/** Settings objects are frozen and replaced on change, so they can key their compiled word list. */
const matchers = new WeakMap<object, WordMatcher>();

export function wordsFor(app: App, s: Readonly<AutomodSettings>): Pick<WordMatcher, 'find'> {
  let own = matchers.get(s);
  if (!own) matchers.set(s, own = new WordMatcher(s.words));
  const server = own;
  return { find: (text) => server.find(text) ?? (s.useGlobalWords ? stateOf(app).globalWords.matcher().find(text) : undefined) };
}

/** Everything a member can say with: the text, forwarded messages and a poll. */
export function messageText(message: Message): string {
  const forwarded = [...(message.messageSnapshots?.values() ?? [])].map((s) => s.content ?? '');
  const poll = message.poll ? [message.poll.question.text ?? '', ...[...message.poll.answers.values()].map((a) => a.text ?? '')] : [];
  return [message.content, ...forwarded, ...poll].filter(Boolean).join('\n').slice(0, 8_000);
}

/** The channel, then its parents. */
export function chainOf(channel: GuildBasedChannel): string[] {
  return [channel.id, channel.parentId, channel.parent?.parentId].filter((c): c is string => !!c);
}

export function isExemptIn(member: GuildMember | null, permissions: Readonly<PermissionsBitField> | undefined, channelIds: readonly string[], s: Readonly<AutomodSettings>): boolean {
  if (channelIds.some((c) => s.exemptChannels.includes(c))) return true;
  if (!member) return false;
  return member.id === member.guild.ownerId || !!permissions?.has(PermissionFlagsBits.ManageMessages) || s.exemptRoles.some((r) => member.roles.cache.has(r));
}

/** Invite codes that are not known to lead to this server. */
export const foreignCodes = (guild: Guild, text: string): string[] => inviteCodes(text).filter((code) => code !== guild.vanityURLCode && !guild.invites.cache.has(code));

/** Loads this server's invites, at most once every few minutes. */
export async function refreshInvites(app: App, guild: Guild): Promise<void> {
  const { inviteFetches } = stateOf(app);
  if (inviteFetches.has(guild.id) || !guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild)) return;
  inviteFetches.set(guild.id, true);
  await guild.invites.fetch().catch((err: unknown) => app.log.debug({ err, guild: guild.id }, 'could not fetch invites'));
}

async function foreignInvites(app: App, guild: Guild, text: string): Promise<string[]> {
  if (!foreignCodes(guild, text).length) return [];
  await refreshInvites(app, guild);
  return foreignCodes(guild, text);
}

async function remove(app: App, message: Message<true>): Promise<boolean> {
  try { await message.delete(); return true; } catch (err) {
    if (err instanceof DiscordAPIError && err.code === UNKNOWN_MESSAGE) return true;
    app.log.debug({ err, guild: message.guildId }, 'automod could not delete a message');
    return false;
  }
}

async function check(app: App, message: Message<true>, s: Readonly<AutomodSettings>, edited: boolean): Promise<Violation | null> {
  const text = messageText(message);
  const count = !edited && (s.spamEnabled || s.duplicatesEnabled);
  // Counted before anything is awaited, so messages stay in order.
  const burst = count ? stateOf(app).bursts.add(`${message.guildId}:${message.author.id}`, { id: message.id, channelId: message.channelId, text }, { windowMs: s.spamSeconds * 1_000, now: Date.now() }) : undefined;
  const facts: MessageFacts = { text, burst, channelIds: chainOf(message.channel), foreignInvites: s.invitesEnabled ? await foreignInvites(app, message.guild, text) : [] };
  return detect(facts, s, wordsFor(app, s));
}

export async function runAutomod(app: App, message: Message<true>, edited = false): Promise<'stop' | void> {
  const s = app.settings.get(message.guildId, automodSettings);
  if (!RULES.some((r) => s[`${r.id}Enabled`])) return;
  const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
  if (isExemptIn(member, member?.permissionsIn(message.channel), chainOf(message.channel), s)) return;
  const violation = await check(app, message, s, edited);
  if (!violation) return;
  const removed = await remove(app, message);
  await punish(app, message, member, violation, s, removed);
  if (removed) return 'stop';
}

export async function onMessageEdit(app: App, before: { partial: boolean; content: string | null }, after: Message): Promise<void> {
  if (!after.inGuild() || after.author.bot || after.webhookId || after.system) return;
  if (!after.editedTimestamp || Date.now() - after.editedTimestamp > EDIT_WINDOW_MS) return;
  if (!before.partial && before.content === after.content) return;
  await runAutomod(app, after, true);
}
