import { TtlMap } from '../../core/ttlMap.js';

export interface DebounceTiming { quietMs: number; maxWaitMs: number; gapMs: number }
interface State { firstAt: number | null; timer: NodeJS.Timeout | undefined; lastRun: number; running: boolean; again: boolean }
const IDLE: State = { firstAt: null, timer: undefined, lastRun: Number.NEGATIVE_INFINITY, running: false, again: false };

/** Runs once a key has been quiet for a while, never more often than `gapMs`, and never twice at the same time. */
export class Debouncer {
  private readonly states = new TtlMap<string, State>(3_600_000, 20_000);
  private stopped = false;
  constructor(private readonly timing: DebounceTiming, private readonly run: (key: string) => Promise<void>, private readonly onError: (err: unknown) => void) {}

  touch(key: string): void {
    if (this.stopped) return;
    const now = Date.now();
    const state = this.states.get(key) ?? IDLE;
    if (state.running) { this.states.set(key, { ...state, again: true }); return; }
    const firstAt = state.firstAt ?? now;
    const at = Math.max(Math.min(now + this.timing.quietMs, firstAt + this.timing.maxWaitMs), state.lastRun + this.timing.gapMs);
    clearTimeout(state.timer);
    const timer = setTimeout(() => void this.fire(key), Math.max(0, at - now));
    timer.unref();
    this.states.set(key, { ...state, firstAt, timer });
  }
  stop(): void { this.stopped = true; this.states.clear(); }

  private async fire(key: string): Promise<void> {
    if (this.stopped) return;
    this.states.set(key, { ...IDLE, running: true });
    try { await this.run(key); } catch (err) { this.onError(err); }
    const again = this.states.get(key)?.again ?? false;
    this.states.set(key, { ...IDLE, lastRun: Date.now() });
    if (again) this.touch(key);
  }
}
