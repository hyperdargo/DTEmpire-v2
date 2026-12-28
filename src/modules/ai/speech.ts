import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { safeFetch } from '../../core/safeFetch.js';
import { aiConfig, call, post, UpstreamError, type AiConfig } from './upstream.js';

export const LANGUAGES = { en: 'English', ne: 'Nepali', hi: 'Hindi', ja: 'Japanese', es: 'Spanish', fr: 'French', de: 'German' } as const;
export type Language = keyof typeof LANGUAGES;
export interface Audio { data: Buffer; extension: 'mp3' | 'ogg' }
export type SpeechConfig = { kind: 'own'; url: string } | { kind: 'ai'; config: AiConfig; model: string };

const TIMEOUT_MS = 30_000;
const MAX_AUDIO_BYTES = 8_000_000;
const MAX_JSON_BYTES = 100_000;
const VOICE = 'alloy';

/** The owner's own service comes first: it is the one that knows about languages. */
export function requireSpeech(app: App): SpeechConfig {
  const { TTS_API_URL, AI_TTS_MODEL } = app.env;
  if (TTS_API_URL) return { kind: 'own', url: TTS_API_URL };
  const config = aiConfig(app);
  if (config && AI_TTS_MODEL) return { kind: 'ai', config, model: AI_TTS_MODEL };
  throw new UserError('Text to speech is not set up on this bot.');
}

export function requestSpeech(speech: SpeechConfig, text: string, language: Language): Promise<Audio> {
  return speech.kind === 'own' ? fromOwnService(speech.url, text, language) : fromAiProvider(speech.config, speech.model, text);
}

function readLink(data: Buffer): string {
  let json: { url?: unknown } | null;
  try { json = JSON.parse(data.toString('utf8')) as typeof json; } catch { throw new UpstreamError('speech response is not JSON', true); }
  if (typeof json?.url !== 'string') throw new UpstreamError('speech response has no url', true);
  return json.url;
}

/** The service is trusted, the link it returns is not. */
async function fromOwnService(base: string, text: string, language: Language): Promise<Audio> {
  const url = new URL(base);
  url.searchParams.set('message', text);
  url.searchParams.set('lang', language);
  const { data } = await call(url.href, {}, { timeoutMs: TIMEOUT_MS, maxBytes: MAX_JSON_BYTES });
  return download(readLink(data));
}

async function download(link: string): Promise<Audio> {
  const file = await safeFetch(link, { maxBytes: MAX_AUDIO_BYTES, timeoutMs: TIMEOUT_MS }).catch((err: unknown) => {
    throw new UpstreamError(`audio download failed: ${err instanceof Error ? err.message : 'unknown error'}`, true);
  });
  const type = (file.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  const extension = type === 'audio/ogg' ? 'ogg' : type === 'audio/mpeg' ? 'mp3' : undefined;
  if (file.status !== 200 || !extension || !file.body.length) throw new UpstreamError(`expected audio, got status ${file.status} and ${type.slice(0, 60) || 'no type'}`, true);
  return { data: file.body, extension };
}

async function fromAiProvider(config: AiConfig, model: string, text: string): Promise<Audio> {
  const { data, type } = await post(config, '/v1/audio/speech', { model, input: text, voice: VOICE, response_format: 'mp3' }, { timeoutMs: TIMEOUT_MS, maxBytes: MAX_AUDIO_BYTES });
  if (!data.length || !/^(audio\/|application\/octet-stream)/i.test(type)) throw new UpstreamError(`expected audio, got ${type.slice(0, 60) || 'nothing'}`, true);
  return { data, extension: 'mp3' };
}

export interface SpeechRequest { text: string; language: Language; ai: boolean }

/** Reads `--ai` and `--lang <code>` from the start of a prefix command. Anything else is text to speak. */
export function parseSpeechFlags(input: string): SpeechRequest {
  let text = input.trim();
  let language: Language = 'en';
  let ai = false;
  while (true) {
    const flag = /^(--ai|--lang|-l)(?:\s+|$)/i.exec(text);
    if (!flag) return { text, language, ai };
    text = text.slice(flag[0].length);
    if (flag[1]!.toLowerCase() === '--ai') { ai = true; continue; }
    const code = /^\S*/.exec(text)![0];
    language = readLanguage(code);
    text = text.slice(code.length).trimStart();
  }
}

function readLanguage(code: string): Language {
  const wanted = code.toLowerCase();
  if (!Object.hasOwn(LANGUAGES, wanted)) throw new UserError(`Pick one of these languages after \`--lang\`: ${Object.keys(LANGUAGES).join(', ')}.`);
  return wanted as Language;
}
