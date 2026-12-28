import { AttachmentBuilder, PermissionFlagsBits as P, type Guild, type GuildMember, type GuildTextBasedChannel, type MessageCreateOptions, type PartialGuildMember } from 'discord.js';
import type { App } from '../../../core/app.js';
import { permissionNames } from '../../../core/permissions.js';
import { embed } from '../../../ui/embeds.js';
import { stateOf } from '../state.js';
import { fetchAvatar } from './avatar.js';
import { canDrawCards, renderCard } from './card.js';
import { leaveSettings, welcomeSettings, type GreetingSettings } from './settings.js';
import { renderGreeting, type GreetingFacts, type GreetingKind } from './template.js';

type AnyMember = GuildMember | PartialGuildMember;
export const factsFor = (kind: GreetingKind, member: AnyMember, inviter: string | null): GreetingFacts => ({
  kind, userId: member.id, username: member.user.displayName, server: member.guild.name, memberCount: member.guild.memberCount, inviter,
});

export async function buildGreeting(app: App, settings: Readonly<GreetingSettings>, member: AnyMember, facts: GreetingFacts): Promise<MessageCreateOptions> {
  const text = renderGreeting(settings.message, facts);
  const card = settings.card && canDrawCards() ? await drawCard(app, member, facts) : null;
  const files = card ? [new AttachmentBuilder(card, { name: 'card.png', description: `${facts.kind === 'welcome' ? 'Welcome' : 'Goodbye'} card for ${facts.username}`.slice(0, 200) })] : [];
  const allowedMentions = { parse: [], users: facts.kind === 'welcome' ? [facts.userId] : [] };
  if (!settings.embed) return { content: text || undefined, files, allowedMentions };
  const box = embed(undefined, text);
  if (card) box.setImage('attachment://card.png');
  else box.setThumbnail(member.user.displayAvatarURL({ size: 256 }));
  return { embeds: [box], files, allowedMentions };
}

async function drawCard(app: App, member: AnyMember, facts: GreetingFacts): Promise<Buffer | null> {
  try {
    const avatar = await fetchAvatar(app, member.user.displayAvatarURL({ extension: 'png', forceStatic: true, size: 256 }));
    return await renderCard({ kind: facts.kind, name: facts.username, server: facts.server, memberCount: facts.memberCount, avatar });
  } catch (err) { app.log.warn({ err }, 'card could not be drawn'); return null; }
}

/** Why a greeting can't be sent to the configured channel, or null when it can. */
export function greetingProblem(guild: Guild, settings: Readonly<GreetingSettings>): string | null {
  if (!settings.channelId) return 'no channel is set';
  const channel = guild.channels.cache.get(settings.channelId);
  if (!channel?.isTextBased()) return 'the channel no longer exists';
  const needed = [P.ViewChannel, P.SendMessages, ...(settings.embed ? [P.EmbedLinks] : []), ...(settings.card ? [P.AttachFiles] : [])];
  const missing = guild.members.me ? channel.permissionsFor(guild.members.me).missing(needed) : [];
  return missing.length ? `I need ${permissionNames(missing)} in <#${channel.id}>` : null;
}

export async function sendGreeting(app: App, kind: GreetingKind, member: AnyMember, inviter: string | null): Promise<void> {
  const { guild } = member;
  const welcome = app.settings.get(guild.id, welcomeSettings);
  const saved: Readonly<GreetingSettings> = kind === 'welcome' ? welcome : app.settings.get(guild.id, leaveSettings);
  // Without Attach Files the text still goes out, just without the card.
  const settings = greetingProblem(guild, saved) ? { ...saved, card: false } : saved;
  const wantsDm = kind === 'welcome' && welcome.dm && !!welcome.dmMessage && !member.user.bot;
  const problem = greetingProblem(guild, settings);
  if (problem && settings.channelId) app.log.debug({ guild: guild.id, problem }, 'greeting skipped');
  if (problem && !wantsDm) return;
  if (stateOf(app).greetings.take(guild.id)) { app.log.debug({ guild: guild.id }, 'greeting skipped: too many joins at once'); return; }
  const facts = factsFor(kind, member, inviter);
  if (!problem) {
    const payload = await buildGreeting(app, settings, member, facts);
    if (payload.content || payload.embeds?.length || payload.files?.length) await (guild.channels.cache.get(settings.channelId!) as GuildTextBasedChannel | undefined)?.send(payload);
  }
  // Closed direct messages are normal, not an error.
  if (wantsDm) await member.send({ content: `${renderGreeting(welcome.dmMessage, facts)}\n-# Sent from ${renderGreeting('{server}', facts)}`.slice(0, 2_000), allowedMentions: { parse: [] } }).catch(() => undefined);
}
