import type { Embed, Guild, Message, TextChannel } from 'discord.js';
import type { App } from '../../core/app.js';
import { loadTranscript, saveTranscript } from './store.js';
import type { Transcript, TranscriptMessage } from './transcript.js';
import { readAnswers, type Ticket } from './types.js';

export const MAX_MESSAGES = 2_000;
export const MAX_CHARACTERS = 1_000_000;
const PAGE = 100;

const embedText = (e: Embed): string => [e.title, e.description, ...e.fields.map((f) => `${f.name}: ${f.value}`)].filter(Boolean).join('\n');

function convert(message: Message): TranscriptMessage {
  return {
    author: message.author.username,
    authorId: message.author.id,
    bot: message.author.bot,
    at: message.createdTimestamp,
    content: message.cleanContent,
    embeds: message.embeds.map(embedText).filter(Boolean),
    attachments: [...message.attachments.values()].map((a) => ({ name: a.name, url: a.url })),
  };
}
const sizeOf = (m: TranscriptMessage): number => m.content.length + m.embeds.join('').length + m.attachments.reduce((n, a) => n + a.name.length + a.url.length, 0) + 100;

/** Newest first from Discord, returned oldest first, within both limits. */
export async function collectMessages(channel: TextChannel): Promise<{ messages: TranscriptMessage[]; truncated: boolean }> {
  const messages: TranscriptMessage[] = [];
  let characters = 0;
  let before: string | undefined;
  while (true) {
    const page = [...(await channel.messages.fetch({ limit: PAGE, cache: false, ...(before && { before }) })).values()];
    for (const raw of page) {
      const message = convert(raw);
      characters += sizeOf(message);
      if (messages.length >= MAX_MESSAGES || characters > MAX_CHARACTERS) return { messages: messages.reverse(), truncated: true };
      messages.push(message);
    }
    if (page.length < PAGE) return { messages: messages.reverse(), truncated: false };
    before = page.at(-1)!.id;
  }
}

async function nameOf(app: App, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const user = await app.client.users.fetch(userId).catch(() => undefined);
  return user ? `${user.username} (${userId})` : userId;
}

export async function buildTranscript(app: App, guild: Guild, ticket: Ticket, channel: TextChannel): Promise<Transcript> {
  const { messages, truncated } = await collectMessages(channel);
  return {
    server: guild.name, number: ticket.number, type: ticket.type,
    openedBy: ticket.user_name, openedById: ticket.user_id, openedAt: ticket.opened_at,
    closedAt: ticket.closed_at, closedBy: await nameOf(app, ticket.closed_by), reason: ticket.close_reason,
    answers: readAnswers(ticket), messages, truncated,
  };
}

export async function storeTranscript(app: App, guild: Guild, ticket: Ticket, channel: TextChannel): Promise<Transcript> {
  const transcript = await buildTranscript(app, guild, ticket, channel);
  saveTranscript(app.db, ticket, JSON.stringify(transcript), transcript.messages.length);
  return transcript;
}

export function storedTranscript(app: App, ticket: Ticket): Transcript | undefined {
  const row = loadTranscript(app.db, ticket.guild_id, ticket.id);
  return row && (JSON.parse(row.data) as Transcript);
}
