import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { RateLimiter } from '../../core/rateLimiter.js';
import { TtlMap } from '../../core/ttlMap.js';
import { truncate } from '../../core/text.js';
import { buildMessages, buildSpokenMessages } from './prompt.js';
import { aiSettings } from './settings.js';
import { requestSpeech, requireSpeech, type Audio, type Language } from './speech.js';
import { FAILED, requestChat, requireChat, UpstreamError, type ChatMessage } from './upstream.js';
import { refundDaily, takeDaily } from './usage.js';

export const MAX_INPUT = 1_500;
export const MAX_SPEECH_INPUT = 500;
const MAX_SPOKEN_ANSWER = 300;
const MINUTE = 60_000;
const USER_PER_MINUTE = 5;
const GUILD_PER_MINUTE = 20;
const MAX_IN_FLIGHT = 10;
const MEMORY_TTL_MS = 30 * MINUTE;
const MAX_CONVERSATIONS = 2_000;
const MAX_TURNS = 6;
const MAX_MEMORY_CHARACTERS = 8_000;

export interface Speaker { guildId: string; channelId: string; userId: string }
const memoryKey = ({ guildId, channelId, userId }: Speaker): string => `${guildId}:${channelId}:${userId}`;

/** Limits and short-lived memory for one App. Nothing said to the AI is written to disk. */
export class AiService {
  private readonly memory = new TtlMap<string, readonly ChatMessage[]>(MEMORY_TTL_MS, MAX_CONVERSATIONS);
  private readonly users = new RateLimiter(USER_PER_MINUTE, MINUTE);
  private readonly guilds = new RateLimiter(GUILD_PER_MINUTE, MINUTE);
  /** Holds at most MAX_IN_FLIGHT entries. */
  private readonly inFlight = new Set<string>();
  constructor(private readonly app: App) {}

  async chat(speaker: Speaker, input: string): Promise<string> {
    const text = checkInput(input, MAX_INPUT);
    const config = requireChat(this.app);
    const key = memoryKey(speaker);
    return this.limited(speaker, async () => {
      const history = this.memory.get(key) ?? [];
      const { personality } = this.app.settings.get(speaker.guildId, aiSettings);
      const reply = await requestChat(config, buildMessages(personality, history, text));
      // A reset while the request ran wins over the older history.
      const kept = this.memory.has(key) ? history : [];
      this.memory.set(key, trimHistory([...kept, { role: 'user', content: text }, { role: 'assistant', content: reply }]));
      return reply;
    });
  }

  /** Reads the text aloud, or with `answerFirst` a short AI answer to it. Counts as one request either way. */
  async speech(speaker: Speaker, input: string, language: Language, answerFirst = false): Promise<{ audio: Audio; spoken: string }> {
    const text = checkInput(input, MAX_SPEECH_INPUT);
    const speech = requireSpeech(this.app);
    const chat = answerFirst ? requireChat(this.app) : undefined;
    return this.limited(speaker, async () => {
      const { personality } = this.app.settings.get(speaker.guildId, aiSettings);
      const spoken = chat ? truncate(await requestChat(chat, buildSpokenMessages(personality, text)), MAX_SPOKEN_ANSWER) : text;
      return { audio: await requestSpeech(speech, spoken, language), spoken };
    });
  }

  reset(speaker: Speaker): boolean { return this.memory.delete(memoryKey(speaker)); }

  private async limited<T>(speaker: Speaker, work: () => Promise<T>): Promise<T> {
    const { guildId, userId } = speaker;
    if (this.inFlight.has(userId)) throw new UserError('I am still working on your last message.');
    if (this.inFlight.size >= MAX_IN_FLIGHT) throw new UserError('The AI is busy. Try again in a moment.');
    const wait = this.users.take(`${guildId}:${userId}`) || this.guilds.take(guildId);
    if (wait) throw new UserError(`Slow down. Try again in ${Math.ceil(wait / 1000)}s.`);
    const { dailyLimit } = this.app.settings.get(guildId, aiSettings);
    if (!takeDaily(this.app.db, guildId, dailyLimit)) throw new UserError('This server has used its AI requests for today. The limit resets at midnight UTC.');
    this.inFlight.add(userId);
    try { return await work(); } catch (err) {
      if (!(err instanceof UpstreamError)) throw err;
      if (!err.charged) refundDaily(this.app.db, guildId);
      this.app.log.error({ detail: err.message, guild: guildId }, 'AI request failed');
      throw new UserError(FAILED);
    } finally { this.inFlight.delete(userId); }
  }
}

function checkInput(input: string, max: number): string {
  const text = input.trim();
  if (!text) throw new UserError('Write a message first.');
  if (text.length > max) throw new UserError(`That is too long. Use at most ${max} characters.`);
  return text;
}

/** Drops the oldest question and answer pairs until both bounds hold. */
export function trimHistory(history: readonly ChatMessage[]): ChatMessage[] {
  let kept = history.slice(-MAX_TURNS * 2);
  while (kept.length > 2 && kept.reduce((n, m) => n + m.content.length, 0) > MAX_MEMORY_CHARACTERS) kept = kept.slice(2);
  return kept;
}

const services = new WeakMap<App, AiService>();
export function aiFor(app: App): AiService {
  const existing = services.get(app);
  if (existing) return existing;
  const created = new AiService(app);
  services.set(app, created);
  return created;
}
