import type { MessageCreateOptions } from 'discord.js';

const MAX_LENGTH = 2000;
const FENCE = '```';
/** Room to close and reopen a code block around a split. */
const ROOM = MAX_LENGTH - 40;

/** Model output is untrusted. Shows where a masked link goes and drops invisible direction overrides. */
export function cleanOutput(text: string): string {
  return text.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\]\((?=\s*<?\s*[a-z][a-z0-9+.-]*:)/gi, '] (');
}

function cutAt(text: string): number {
  const newline = text.lastIndexOf('\n', ROOM);
  if (newline > ROOM / 2) return newline;
  const space = text.lastIndexOf(' ', ROOM);
  if (space > ROOM / 2) return space;
  const high = text.charCodeAt(ROOM - 1);
  return high >= 0xd800 && high <= 0xdbff ? ROOM - 1 : ROOM; // never cut an emoji in half
}

/** Splits at line or word ends into messages Discord accepts, keeping code blocks closed. */
export function splitMessage(text: string): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_LENGTH) {
    const cut = cutAt(rest);
    const head = rest.slice(0, cut);
    const insideCode = (head.split(FENCE).length - 1) % 2 === 1;
    parts.push(insideCode ? `${head}\n${FENCE}` : head);
    rest = (insideCode ? `${FENCE}\n` : '') + rest.slice(cut).replace(/^[ \n]/, '');
  }
  if (rest.trim()) parts.push(rest);
  return parts;
}

/** Every AI message goes through here, so none of them can ping anyone. */
export function safeMessages(text: string): (Pick<MessageCreateOptions, 'content' | 'allowedMentions'> & { content: string })[] {
  return splitMessage(cleanOutput(text)).map((content) => ({ content, allowedMentions: { parse: [], repliedUser: false } }));
}
