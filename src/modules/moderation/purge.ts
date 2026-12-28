import { Constants, type Collection, type GuildTextBasedChannel, type Message } from 'discord.js';

export type PurgeKind = 'bots' | 'links' | 'attachments' | 'embeds';
export interface PurgeFilter { userId?: string | undefined; kind?: PurgeKind | undefined; contains?: string | undefined }
/** The parts of a message the filter looks at. */
export interface PurgeMessage { createdTimestamp: number; pinned: boolean; type: number; content: string; author: { id: string; bot: boolean }; attachments: { size: number }; embeds: { length: number } }

/** Discord refuses bulk deletion at 14 days; the margin keeps a message from ageing out mid-request. */
export const MAX_AGE_MS = 14 * 86_400_000 - 5 * 60_000;
const PAGE = 100;
const MAX_PAGES = 5;
const UNDELETABLE = new Set<number>(Constants.UndeletableMessageTypes);

export function matchesFilter(message: PurgeMessage, filter: PurgeFilter, now: number): boolean {
  if (message.pinned || UNDELETABLE.has(message.type) || now - message.createdTimestamp >= MAX_AGE_MS) return false;
  if (filter.userId && message.author.id !== filter.userId) return false;
  if (filter.contains && !message.content.toLowerCase().includes(filter.contains.toLowerCase())) return false;
  switch (filter.kind) {
    case 'bots': return message.author.bot;
    case 'links': return /https?:\/\/\S/i.test(message.content);
    case 'attachments': return message.attachments.size > 0;
    case 'embeds': return message.embeds.length > 0;
    default: return true;
  }
}

/** Newest matches first, looking through at most 500 messages. */
export async function collectMessages(channel: Pick<GuildTextBasedChannel, 'messages'>, filter: PurgeFilter, count: number, before?: string, now = Date.now()): Promise<string[]> {
  const found: string[] = [];
  let cursor = before;
  for (let page = 0; page < MAX_PAGES && found.length < count; page++) {
    const batch: Collection<string, Message<true>> = await channel.messages.fetch({ limit: PAGE, cache: false, ...(cursor && { before: cursor }) });
    const messages = [...batch.values()].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
    for (const message of messages) if (found.length < count && matchesFilter(message, filter, now)) found.push(message.id);
    const oldest = messages.at(-1);
    if (!oldest || messages.length < PAGE || now - oldest.createdTimestamp >= MAX_AGE_MS) break;
    cursor = oldest.id;
  }
  return found;
}
