import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';

export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface AiConfig { base: string; key: string | undefined; model: string | undefined }

/** Routers that try several models in turn can need well over a minute. */
export const CHAT_TIMEOUT_MS = 120_000;
const MAX_CHAT_BYTES = 1_000_000;
const MAX_ERROR_BYTES = 2_000;
const MAX_REPLY_CHARACTERS = 6_000;

export const FAILED = 'The AI service did not answer. Try again in a minute.';
/** `charged` is true when the provider may have done the work anyway. */
export class UpstreamError extends Error {
  override name = 'UpstreamError';
  constructor(message: string, readonly charged: boolean) { super(message); }
}

/** The owner may write the URL with or without a trailing slash or /v1. */
export function aiConfig(app: App): AiConfig | undefined {
  const { AI_API_URL, AI_API_KEY, AI_MODEL } = app.env;
  if (!AI_API_URL) return undefined;
  return { base: AI_API_URL.replace(/\/+$/, '').replace(/\/v1$/, ''), key: AI_API_KEY, model: AI_MODEL };
}
export function requireChat(app: App): AiConfig {
  const config = aiConfig(app);
  if (!config?.model) throw new UserError('AI chat is not set up on this bot.');
  return config;
}

async function readLimited(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop cancels the stream.
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new UpstreamError('response is too large', true);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const redact = (text: string, key: string | undefined): string => (key ? text.replaceAll(key, '[redacted]') : text);

async function errorDetail(response: Response, key: string | undefined): Promise<string> {
  const body = await readLimited(response, MAX_ERROR_BYTES).catch(() => Buffer.alloc(0));
  return redact(body.toString('utf8'), key).slice(0, 200);
}

export interface Limits { timeoutMs: number; maxBytes: number }

/** One request to a host the bot owner configured. `key` is only used to keep it out of error text. */
export async function call(url: string, init: RequestInit, limits: Limits, key?: string): Promise<{ data: Buffer; type: string }> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(limits.timeoutMs) });
    if (!response.ok) throw new UpstreamError(`status ${response.status}: ${await errorDetail(response, key)}`, false);
    return { data: await readLimited(response, limits.maxBytes), type: response.headers.get('content-type') ?? '' };
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    throw new UpstreamError(timedOut ? 'timed out' : redact(err instanceof Error ? err.message : 'request failed', key), timedOut);
  }
}

export function post(config: AiConfig, path: string, body: unknown, limits: Limits): Promise<{ data: Buffer; type: string }> {
  return call(`${config.base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(config.key && { authorization: `Bearer ${config.key}` }) },
    body: JSON.stringify(body),
    redirect: 'error', // the key must only ever reach the configured host
  }, limits, config.key);
}

interface ReplyPart { message?: { content?: unknown }; delta?: { content?: unknown } }
interface ReplyJson { choices?: ReplyPart[]; response?: unknown; text?: unknown; error?: unknown }

function parse(text: string): ReplyJson | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' ? value : undefined;
  } catch { return undefined; }
}

const wholeText = (json: ReplyJson): unknown => json.choices?.[0]?.message?.content ?? json.response ?? json.text;

/**
 * Some routers stream (`data: {...}` lines) even when asked not to, or add `data: [DONE]` after a normal answer.
 * A whole answer wins over the pieces; an error or a broken piece fails the request instead of returning half a reply.
 */
function readStream(body: string): string {
  const events = body.split(/\r?\n/).map((line) => line.replace(/^data:/, '').trim()).filter((line) => line.startsWith('{'));
  const parts = events.map(parse);
  if (!parts.length || parts.includes(undefined)) throw new UpstreamError('response is not JSON', true);
  const good = parts as ReplyJson[];
  if (good.some((part) => part.error)) throw new UpstreamError('the stream reported an error', true);
  const whole = good.map(wholeText).find((text) => typeof text === 'string' && text.trim());
  if (typeof whole === 'string') return whole;
  return good.map((part) => part.choices?.[0]?.delta?.content).filter((text) => typeof text === 'string').join('');
}

/** Reads the OpenAI shape, whole or streamed, plus the two plain fields the old provider used. */
export function readReply(data: Buffer): string {
  const body = data.toString('utf8').replace(/data:\s*\[DONE\]\s*$/, '').trim();
  const json = parse(body);
  const text = json ? wholeText(json) : readStream(body);
  if (typeof text !== 'string' || !text.trim()) throw new UpstreamError('response has no text', true);
  return text.trim().slice(0, MAX_REPLY_CHARACTERS);
}

export async function requestChat(config: AiConfig, messages: readonly ChatMessage[]): Promise<string> {
  const { data, type } = await post(config, '/v1/chat/completions', { model: config.model, messages, stream: false }, { timeoutMs: CHAT_TIMEOUT_MS, maxBytes: MAX_CHAT_BYTES });
  try {
    return readReply(data);
  } catch (err) {
    // The kind and size of the answer are enough to find the cause; its text may hold a member's words.
    if (err instanceof UpstreamError) throw new UpstreamError(`${err.message} (${type.slice(0, 60) || 'no content type'}, ${data.length} bytes)`, err.charged);
    throw err;
  }
}
