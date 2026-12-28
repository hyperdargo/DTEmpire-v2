import { TtlMap } from './ttlMap.js';

/** Sliding-window limiter. `take` returns 0 when allowed, otherwise ms to wait. */
export class RateLimiter {
  private readonly hits: TtlMap<string, number[]>;
  constructor(private readonly limit: number, private readonly windowMs: number, private readonly now: () => number = Date.now) {
    this.hits = new TtlMap(windowMs, 50_000, now);
  }
  take(key: string): number {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.limit) return Math.max(1, this.windowMs - (now - recent[0]!));
    this.hits.set(key, [...recent, now]);
    return 0;
  }
}
