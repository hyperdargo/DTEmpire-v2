import { escapeMarkdown } from 'discord.js';

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** Makes user-controlled text safe to embed in bot output: no markdown, masked links or mentions. Plain URLs survive; use the textFilter service for those. */
export function safeText(text: string, max = 200): string {
  const flat = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  return escapeMarkdown(truncate(flat, max)).replace(/([\[\]<>@])/g, '$1\u200b');
}

/** Fills {placeholders} once; values are never re-expanded. Unknown names stay as written. */
export function fillTemplate(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{([a-z_.]+)\}/gi, (whole, key: string) => {
    const name = key.toLowerCase();
    return Object.hasOwn(values, name) ? String(values[name]) : whole;
  });
}

export function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}
