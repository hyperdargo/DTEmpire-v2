import type { Db } from './db.js';
import { isOutage } from './errors.js';
import type { Logger } from './logger.js';
import { TtlMap } from './ttlMap.js';

export interface Job<P = unknown> { id: number; type: string; guildId: string | null; payload: P; runAt: number; attempts: number }
export type JobHandler = (job: Job) => Promise<void> | void;
interface Row { id: number; type: string; guild_id: string | null; payload: string; run_at: number; attempts: number }

const MAX_ATTEMPTS = 5;
const MAX_GROUPS = 10;
const JOB_WAIT_MS = 60_000;
/** At most 10 due jobs per server, so one server cannot fill the batch. */
const DUE = `SELECT id, type, guild_id, payload, run_at, attempts FROM (
  SELECT *, row_number() OVER (PARTITION BY coalesce(guild_id, 'job:' || id) ORDER BY run_at, id) AS place FROM jobs WHERE run_at <= ?
) WHERE place <= 10 ORDER BY run_at, id LIMIT 500`;
const OUTAGE_RETRY_MS = 5 * 60_000;
/** Safety stop for a job that never gets through. */
const MAX_AGE_MS = 30 * 86_400_000;

/** Persistent timers. Handlers may run again after a crash, so they must be idempotent. */
export class Scheduler {
  private readonly handlers = new Map<string, JobHandler>();
  private timer: NodeJS.Timeout | undefined;
  private readonly activeGroups = new Set<string>();
  private readonly inProgress = new Set<number>();
  private readonly outages = new TtlMap<number, { first: number }>(MAX_AGE_MS, 10_000);
  constructor(private readonly db: Db, private readonly log: Logger, private readonly now: () => number = Date.now) {}

  register(type: string, handler: JobHandler): void {
    if (this.handlers.has(type)) throw new Error(`Duplicate job type ${type}`);
    this.handlers.set(type, handler);
  }

  /** Scheduling the same `key` again replaces the earlier job. */
  schedule(type: string, runAt: number, payload: unknown, opts: { guildId?: string; key?: string } = {}): number {
    return this.db.transaction(() => {
      if (opts.key) this.cancel(opts.key);
      const result = this.db.prepare('INSERT INTO jobs (type, guild_id, unique_key, payload, run_at) VALUES (?, ?, ?, ?, ?)')
        .run(type, opts.guildId ?? null, opts.key ?? null, JSON.stringify(payload), runAt);
      return Number(result.lastInsertRowid);
    })();
  }

  cancel(key: string): boolean {
    return this.db.prepare('DELETE FROM jobs WHERE unique_key = ?').run(key).changes > 0;
  }

  start(intervalMs = 2_000): void {
    this.timer ??= setInterval(() => void this.tick(), intervalMs);
  }
  stop(): void { clearInterval(this.timer); this.timer = undefined; }

  /**
   * Runs due jobs: in order within one server, several servers side by side. A slow or stuck job
   * therefore only delays its own server, and only for JOB_WAIT_MS.
   */
  async tick(): Promise<void> {
    try {
      const rows = this.db.prepare(DUE).all(this.now()) as Row[];
      const groups = new Map<string, Row[]>();
      for (const row of rows) {
        const key = row.guild_id ?? `job:${row.id}`;
        if (this.activeGroups.has(key) || this.inProgress.has(row.id)) continue;
        groups.set(key, [...(groups.get(key) ?? []), row]);
      }
      const free = Math.max(0, MAX_GROUPS - this.activeGroups.size);
      await Promise.all([...groups].slice(0, free).map(([key, jobs]) => this.runGroup(key, jobs)));
    } catch (err) {
      this.log.error({ err }, 'scheduler tick failed');
    }
  }

  private async runGroup(key: string, rows: readonly Row[]): Promise<void> {
    this.activeGroups.add(key);
    try {
      for (const row of rows) {
        this.inProgress.add(row.id);
        const work = this.run(row).catch((err: unknown) => this.log.error({ err, id: row.id }, 'could not record a job result')).finally(() => this.inProgress.delete(row.id));
        let timer: NodeJS.Timeout | undefined;
        // The job keeps running and keeps its inProgress mark, so it can never start twice.
        await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(() => { this.log.warn({ job: row.type, id: row.id }, 'scheduled job is slow'); resolve(); }, JOB_WAIT_MS); })]);
        clearTimeout(timer);
      }
    } finally {
      this.activeGroups.delete(key);
    }
  }

  private async run(row: Row): Promise<void> {
    const handler = this.handlers.get(row.type);
    if (!this.db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(row.id)) return; // cancelled by an earlier job in this tick
    try {
      if (!handler) throw new Error(`No handler for job type ${row.type}`);
      await handler({ id: row.id, type: row.type, guildId: row.guild_id, payload: JSON.parse(row.payload) as unknown, runAt: row.run_at, attempts: row.attempts });
      this.db.prepare('DELETE FROM jobs WHERE id = ?').run(row.id);
    } catch (err) {
      const { first = row.run_at } = this.outages.get(row.id) ?? {};
      if (isOutage(err) && this.now() - first < MAX_AGE_MS) {
        this.outages.set(row.id, { first });
        this.log.warn({ err, job: row.type, id: row.id }, 'scheduled job postponed: service unreachable');
        this.db.prepare('UPDATE jobs SET run_at = ? WHERE id = ?').run(this.now() + OUTAGE_RETRY_MS, row.id);
        return;
      }
      const attempts = row.attempts + 1;
      this.log.error({ err, job: row.type, id: row.id, attempts }, 'scheduled job failed');
      if (attempts >= MAX_ATTEMPTS) this.db.prepare('DELETE FROM jobs WHERE id = ?').run(row.id);
      else this.db.prepare('UPDATE jobs SET attempts = ?, run_at = ? WHERE id = ?').run(attempts, this.now() + 15_000 * 2 ** attempts, row.id);
    }
  }
}
