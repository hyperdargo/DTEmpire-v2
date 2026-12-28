/** Map with expiry and a hard size cap, for caches fed by untrusted activity. */
export class TtlMap<K, V> {
  private nextSweep = 0;
  private readonly store = new Map<K, { value: V; expires: number }>();
  constructor(private readonly ttlMs: number, private readonly maxSize = 10_000, private readonly now: () => number = Date.now) {}

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expires <= this.now()) { this.store.delete(key); return undefined; }
    return entry.value;
  }
  has(key: K): boolean { return this.get(key) !== undefined; }
  set(key: K, value: V, ttlMs = this.ttlMs): this {
    this.store.delete(key);
    if (this.store.size >= this.maxSize) this.evict();
    this.store.set(key, { value, expires: this.now() + ttlMs });
    return this;
  }
  delete(key: K): boolean { return this.store.delete(key); }
  clear(): void { this.store.clear(); }
  get size(): number { return this.store.size; }

  /** A full sweep at most every 5 s; between sweeps only the oldest entry goes, so a full map stays cheap. */
  private evict(): void {
    const now = this.now();
    if (now >= this.nextSweep) {
      this.nextSweep = now + 5_000;
      for (const [key, entry] of this.store) if (entry.expires <= now) this.store.delete(key);
    }
    while (this.store.size >= this.maxSize) {
      const oldest = this.store.keys().next();
      if (oldest.done) return;
      this.store.delete(oldest.value);
    }
  }
}
