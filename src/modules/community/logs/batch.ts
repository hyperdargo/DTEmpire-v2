import type { APIEmbed } from 'discord.js';

/** Discord allows 10 embeds and 6000 characters of embed text per message. */
const MAX_EMBEDS = 10, MAX_CHARS = 5_800;

export function embedLength(embed: APIEmbed): number {
  return (embed.title?.length ?? 0) + (embed.description?.length ?? 0) + (embed.footer?.text.length ?? 0) + (embed.author?.name.length ?? 0)
    + (embed.fields ?? []).reduce((sum, f) => sum + f.name.length + f.value.length, 0);
}

/** Splits off as many leading embeds as fit in one message; always at least one. */
export function takeBatch(queue: readonly APIEmbed[]): { batch: APIEmbed[]; rest: APIEmbed[] } {
  let count = 0, chars = 0;
  for (const embed of queue) {
    chars += embedLength(embed);
    if (count > 0 && (count >= MAX_EMBEDS || chars > MAX_CHARS)) break;
    count++;
  }
  return { batch: queue.slice(0, count), rest: queue.slice(count) };
}
