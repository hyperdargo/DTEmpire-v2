export const MEASURES = ['wallet', 'bank', 'deposits', 'loan principal', 'loan repaid', 'xp', 'property value', 'tax pool', 'lottery jackpot'] as const;
export type Measure = (typeof MEASURES)[number];

interface Reason { count: number; samples: string[] }
interface TypeStats { read: number; imported: number; skipped: Record<string, Reason> }
interface Adjustment extends Reason { amount: string }
export interface Total { source: string; adjustments: Record<string, Adjustment>; expected: string; imported: string; fractionsDropped: number; ok: boolean }
export interface ReportData {
  status: 'imported' | 'dry-run' | 'failed'; error?: string; startedAt: string; source: string; hash: string; replace: boolean;
  types: Record<string, TypeStats>; totals: Record<string, Total>; review: Record<string, Reason>; notImported: Record<string, Reason>; notes: Record<string, Reason>;
}

/** Return this from a row handler to leave the row out. Returning nothing means it was imported. */
export interface Skip { skip: string }
export const skip = (reason: string): Skip => ({ skip: reason });
export const KEPT = 'conflict: already in v3, the v3 data was kept';
export const DUPLICATE = 'duplicate of another old record';
export const BAD_ID = 'no valid server or user id';

const SAMPLES = 10;
/** Review items name things the owner must look at, so many more of them are kept. */
const REVIEW_SAMPLES = 1_000;

function bump(into: Map<string, Reason>, key: string, sample: string | undefined, max: number, count = 1): void {
  const old = into.get(key) ?? { count: 0, samples: [] };
  into.set(key, { count: old.count + count, samples: sample !== undefined && old.samples.length < max && !old.samples.includes(sample) ? [...old.samples, sample] : old.samples });
}
const plain = <T>(map: ReadonlyMap<string, T>): Record<string, T> => Object.fromEntries(map);

export class Report {
  private readonly types = new Map<string, { read: number; imported: number; skipped: Map<string, Reason> }>();
  private readonly adjustments = new Map<Measure, Map<string, { amount: bigint } & Reason>>();
  private readonly fractions = new Map<Measure, number>();
  private readonly reviews = new Map<string, Reason>();
  private readonly left = new Map<string, Reason>();
  private readonly remarks = new Map<string, Reason>();
  totals: Record<string, Total> = {};

  count(type: string, outcome: Skip | void, sample: string): void {
    const stats = this.types.get(type) ?? { read: 0, imported: 0, skipped: new Map<string, Reason>() };
    if (outcome) bump(stats.skipped, outcome.skip, sample, SAMPLES);
    this.types.set(type, { ...stats, read: stats.read + 1, imported: stats.imported + (outcome ? 0 : 1) });
  }
  /** Explains why an imported total differs from the old one. */
  adjust(measure: Measure, reason: string, amount: bigint, sample: string): void {
    if (amount === 0n) return;
    const all = this.adjustments.get(measure) ?? new Map<string, { amount: bigint } & Reason>();
    const old = all.get(reason) ?? { amount: 0n, count: 0, samples: [] };
    all.set(reason, { amount: old.amount + amount, count: old.count + 1, samples: old.samples.length < SAMPLES ? [...old.samples, sample] : old.samples });
    this.adjustments.set(measure, all);
  }
  fraction(measure: Measure, amount: number): void { if (amount > 0) this.fractions.set(measure, (this.fractions.get(measure) ?? 0) + amount); }
  review(topic: string, sample: string): void { bump(this.reviews, topic, sample, REVIEW_SAMPLES); }
  notImported(what: string, sample?: string, count = 1): void { if (count > 0) bump(this.left, what, sample, SAMPLES, count); }
  note(what: string, sample?: string, count = 1): void { if (count > 0) bump(this.remarks, what, sample, SAMPLES, count); }

  imported(type: string): number { return this.types.get(type)?.imported ?? 0; }
  setTotal(measure: Measure, source: bigint, imported: bigint): boolean {
    const adjustments = [...(this.adjustments.get(measure) ?? [])];
    const expected = adjustments.reduce((sum, [, a]) => sum + a.amount, source);
    const ok = expected === imported;
    this.totals = {
      ...this.totals,
      [measure]: { source: String(source), adjustments: Object.fromEntries(adjustments.map(([k, a]) => [k, { ...a, amount: String(a.amount) }])), expected: String(expected), imported: String(imported), fractionsDropped: this.fractions.get(measure) ?? 0, ok },
    };
    return ok;
  }
  /** Every row read is either imported or skipped for a stated reason. */
  unbalanced(): string[] {
    return [...this.types].filter(([, t]) => t.read !== t.imported + [...t.skipped.values()].reduce((n, r) => n + r.count, 0)).map(([name]) => name);
  }
  data(head: Pick<ReportData, 'status' | 'error' | 'startedAt' | 'source' | 'hash' | 'replace'>): ReportData {
    return {
      ...head, types: Object.fromEntries([...this.types].map(([k, t]) => [k, { ...t, skipped: plain(t.skipped) }])), totals: this.totals,
      review: plain(this.reviews), notImported: plain(this.left), notes: plain(this.remarks),
    };
  }
}

const reasons = (map: Record<string, Reason>, indent = '  '): string[] =>
  Object.entries(map).map(([what, r]) => `${indent}- ${what}: ${r.count}${r.samples.length ? ` (${r.samples.slice(0, 3).join(', ')}${r.count > 3 ? ', ...' : ''})` : ''}`);

export function formatReport(data: ReportData): string {
  const section = (title: string, lines: string[]) => (lines.length ? ['', title, ...lines] : []);
  return [
    `Import report: ${data.status === 'dry-run' ? 'DRY RUN, nothing was saved' : data.status === 'imported' ? 'imported' : 'FAILED, nothing was changed'}`,
    `Old data: ${data.source}`,
    ...(data.error ? [`Problem: ${data.error}`] : []),
    ...section('Records', Object.entries(data.types).flatMap(([name, t]) => [`  ${name}: read ${t.read}, imported ${t.imported}, skipped ${t.read - t.imported}`, ...reasons(t.skipped, '      ')])),
    ...section('Totals', Object.entries(data.totals).flatMap(([name, t]) => [
      `  ${name}: old ${t.source}, expected ${t.expected}, in v3 ${t.imported} ${t.ok ? 'OK' : 'MISMATCH'}`,
      ...Object.entries(t.adjustments).map(([why, a]) => `      ${why}: ${a.amount} (${a.count}; ${a.samples.slice(0, 3).join(', ')})`),
      ...(t.fractionsDropped ? [`      fractions rounded down: ${t.fractionsDropped.toFixed(4)} in total`] : []),
    ])),
    ...section('Please review', reasons(data.review)),
    ...section('Not imported', reasons(data.notImported)),
    ...section('Notes', reasons(data.notes)),
    '',
  ].join('\n');
}
