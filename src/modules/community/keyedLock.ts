/** Runs work for the same key one at a time. Entries disappear once their queue is empty. */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const current = previous.then(work, work);
    const tail = current.catch(() => undefined);
    this.tails.set(key, tail);
    try { return await current; } finally { if (this.tails.get(key) === tail) this.tails.delete(key); }
  }
  get size(): number { return this.tails.size; }
}
