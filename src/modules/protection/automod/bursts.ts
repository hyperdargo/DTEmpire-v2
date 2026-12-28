import { TtlMap } from '../../../core/ttlMap.js';
import { normalizeText } from './normalize.js';

export const DUPLICATE_WINDOW_MS = 60_000;
const KEEP = 60;

export interface TrackedMessage { id: string; channelId: string; text: string }
interface Entry { id: string; channelId: string; print: string; at: number; taken: boolean }
export interface Burst { messages: number; duplicates: number }
export interface WindowOptions { windowMs: number; now: number }

/** What makes two messages "the same": letters and digits only, shortened. */
const fingerprint = (text: string) => normalizeText(text).replace(/[^\p{L}\p{M}\p{N}]+/gu, '').slice(0, 200) || text.replace(/\s+/g, '').slice(0, 200);

/** Recent messages per member, for flood and repeat detection. */
export class BurstTracker {
  private readonly recent = new TtlMap<string, Entry[]>(DUPLICATE_WINDOW_MS, 20_000);

  add(key: string, message: TrackedMessage, { windowMs, now }: WindowOptions): Burst {
    const print = fingerprint(message.text);
    const kept = (this.recent.get(key) ?? []).filter((e) => now - e.at < DUPLICATE_WINDOW_MS);
    const list = [...kept, { id: message.id, channelId: message.channelId, print, at: now, taken: false }].slice(-KEEP);
    this.recent.set(key, list);
    return { messages: list.filter((e) => now - e.at < windowMs).length, duplicates: print ? list.filter((e) => e.print === print).length : 0 };
  }

  /** Earlier messages belonging to the same burst (recent, or the same text), each returned once. */
  takeBurst(key: string, currentId: string, { windowMs, now }: WindowOptions): { id: string; channelId: string }[] {
    const list = this.recent.get(key) ?? [];
    const print = list.find((e) => e.id === currentId)?.print;
    const burst = new Set(list.filter((e) => e.id !== currentId && !e.taken && (now - e.at < windowMs || (!!print && e.print === print))));
    this.recent.set(key, list.map((e) => (burst.has(e) ? { ...e, taken: true } : e)));
    return [...burst].map(({ id, channelId }) => ({ id, channelId }));
  }
}
