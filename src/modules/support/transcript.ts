import { createHash } from 'node:crypto';
import { TYPE_NAMES, type Answer, type TicketType } from './types.js';

export interface TranscriptMessage { author: string; authorId: string; bot: boolean; at: number; content: string; embeds: string[]; attachments: { name: string; url: string }[] }
export interface Transcript {
  server: string; number: number; type: TicketType; openedBy: string; openedById: string; openedAt: number;
  closedAt: number | null; closedBy: string | null; reason: string | null;
  answers: Answer[]; messages: TranscriptMessage[]; truncated: boolean;
}

export const MAX_HTML_BYTES = 4_000_000;
export const MAX_TEXT_BYTES = 2_000_000;

const CSS = 'body{font:15px/1.5 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1c2024;background:#fff}h1{font-size:1.4rem}dl{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1rem}dt{color:#5c6470}dd{margin:0}article{border-top:1px solid #dfe3e8;padding:.6rem 0}header{color:#5c6470;font-size:.85rem}header b{color:#1c2024;font-size:.95rem}p,dd{white-space:pre-wrap;overflow-wrap:anywhere}p{margin:.2rem 0}.embed{border-left:3px solid #0061ff;padding-left:.7rem}@media(prefers-color-scheme:dark){body{background:#16181c;color:#e6e8eb}header b{color:#e6e8eb}article{border-color:#2c3036}a{color:#7fb0ff}}';
const CSP = `default-src 'none'; style-src 'sha256-${createHash('sha256').update(CSS).digest('base64')}'; base-uri 'none'; form-action 'none'`;

const ENTITIES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
/** Control characters and direction overrides can hide or reorder what a reader sees. */
const clean = (text: string): string => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
export const escapeHtml = (text: string): string => clean(text).replace(/[&<>"'`]/g, (c) => ENTITIES[c]!);

const time = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`;

function httpsUrl(url: string): string | null {
  try { const parsed = new URL(url); return parsed.protocol === 'https:' ? parsed.href : null; } catch { return null; }
}

/** Keeps the newest messages that fit, in their original order. */
function newestThatFit(messages: readonly TranscriptMessage[], render: (m: TranscriptMessage) => string, maxBytes: number): { parts: string[]; dropped: boolean } {
  const parts: string[] = [];
  let bytes = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const part = render(messages[i]!);
    bytes += Buffer.byteLength(part);
    if (bytes > maxBytes) return { parts: parts.reverse(), dropped: true };
    parts.push(part);
  }
  return { parts: parts.reverse(), dropped: false };
}

function facts(t: Transcript): [string, string][] {
  return [
    ['Server', t.server],
    ['Type', TYPE_NAMES[t.type]],
    ['Opened by', `${t.openedBy} (${t.openedById})`],
    ['Opened', time(t.openedAt)],
    ...(t.closedAt === null ? [] : [['Closed', time(t.closedAt)], ['Closed by', t.closedBy ?? 'Automatic'], ['Reason', t.reason ?? 'None given']] as [string, string][]),
    ...t.answers.map((a): [string, string] => [a.question, a.answer || '-']),
  ];
}

function messageHtml(m: TranscriptMessage): string {
  const files = m.attachments.map((a) => {
    const url = httpsUrl(a.url);
    return `<p>File: ${url ? `<a href="${escapeHtml(url)}" rel="noopener noreferrer nofollow">${escapeHtml(a.name)}</a>` : escapeHtml(a.name)}</p>`;
  });
  return `<article><header><b>${escapeHtml(m.author)}</b>${m.bot ? ' bot' : ''} ${time(m.at)}</header>${m.content ? `<p>${escapeHtml(m.content)}</p>` : ''}${m.embeds.map((e) => `<p class="embed">${escapeHtml(e)}</p>`).join('')}${files.join('')}</article>`;
}

export function renderHtml(t: Transcript, maxBytes = MAX_HTML_BYTES): string {
  const { parts, dropped } = newestThatFit(t.messages, messageHtml, maxBytes);
  const title = `Ticket ${t.number}`;
  const rows = facts(t).map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('');
  const note = dropped || t.truncated ? '<p>Older messages were left out because the ticket is very long.</p>' : '';
  return `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width"><title>${title}</title><style>${CSS}</style></head><body><h1>${title}</h1><dl>${rows}</dl>${note}${parts.join('\n')}</body></html>\n`;
}

function messageText(m: TranscriptMessage): string {
  const lines = [m.content, ...m.embeds.map((e) => `[embed] ${e}`), ...m.attachments.map((a) => `[file] ${a.name} ${httpsUrl(a.url) ?? ''}`)].filter(Boolean);
  // Continuation lines are indented, so a message can't imitate the next entry.
  const body = lines.join('\n').replace(/\r?\n/g, '\n    ');
  return clean(`[${time(m.at)}] ${m.author.replace(/\s+/g, ' ')}${m.bot ? ' (bot)' : ''}: ${body}\n`);
}

export function renderText(t: Transcript, maxBytes = MAX_TEXT_BYTES): string {
  const { parts, dropped } = newestThatFit(t.messages, messageText, maxBytes);
  const head = facts(t).map(([k, v]) => clean(`${k}: ${v.replace(/\r?\n/g, '\n    ')}`)).join('\n');
  return `Ticket ${t.number}\n${head}\n${dropped || t.truncated ? 'Older messages were left out because the ticket is very long.\n' : ''}\n${parts.join('')}`;
}
