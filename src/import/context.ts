import type { Db } from '../core/db.js';
import type { SettingsDef } from '../core/settings.js';
import { KEPT, type Measure, type Report, type Skip } from './report.js';
import type { Source } from './source.js';
import { floorBig, isRec, num, type Rec } from './values.js';

type Patches = Map<string, { def: SettingsDef<object>; patch: Rec }>;

/** Everything one run shares. Runs inside a single transaction. */
export class ImportContext {
  /** Values of v3 rows removed by --replace, so that the totals can still be compared. */
  readonly replaced = new Map<Measure, bigint>();
  readonly patches = new Map<string, Patches>();
  constructor(readonly db: Db, readonly source: Source, readonly report: Report, readonly now: number, readonly replace: boolean) {}

  /** Walks records of one kind and counts each as imported or skipped. */
  each(type: string, items: Iterable<readonly [string, unknown]>, handle: (key: string, record: Rec) => Skip | void): void {
    for (const [key, value] of items) this.report.count(type, isRec(value) ? handle(key, value) : { skip: 'not a record' }, key.slice(0, 100));
  }

  /** A stored amount as a whole number from 0 to `max`. Every difference is written to the report. */
  amount(measure: Measure, raw: unknown, max: number, sample: string): number {
    const n = num(raw);
    if (n === null) {
      this.report.note(`${measure}: missing or unreadable amount counted as 0`, sample);
      return 0;
    }
    const whole = floorBig(raw);
    this.report.fraction(measure, n - Math.floor(n));
    if (whole < 0n) { this.report.adjust(measure, 'negative amounts set to 0', -whole, sample); return 0; }
    if (whole > BigInt(max)) { this.report.adjust(measure, `amounts above the v3 limit of ${max} lowered`, BigInt(max) - whole, sample); return max; }
    return Number(whole);
  }
  /** Takes the amount of a record that is left out off the expected total. */
  leaveOut(measure: Measure, reason: string, raw: unknown, sample: string): void { this.report.adjust(measure, `left out, ${reason}`, -floorBig(raw), sample); }

  noteReplaced(measure: Measure, value: number): void { this.replaced.set(measure, (this.replaced.get(measure) ?? 0n) + BigInt(value)); }

  /** For rows with a fixed key: keeps what v3 has, or removes it first with --replace. */
  claim(table: string, where: Readonly<Record<string, string>>, measure?: { name: Measure; column: string }): Skip | undefined {
    const cols = Object.keys(where);
    const match = cols.map((c) => `${c} = ?`).join(' AND ');
    const row = this.db.prepare(`SELECT * FROM ${table} WHERE ${match}`).get(...Object.values(where)) as Record<string, number> | undefined;
    if (!row) return undefined;
    if (!this.replace) return { skip: KEPT };
    if (measure) this.noteReplaced(measure.name, row[measure.column] ?? 0);
    this.db.prepare(`DELETE FROM ${table} WHERE ${match}`).run(...Object.values(where));
    return undefined;
  }

  /** Collects settings; they are validated and saved together at the end. */
  set<T extends object>(guildId: string, def: SettingsDef<T>, patch: Rec): void {
    const guild: Patches = this.patches.get(guildId) ?? new Map();
    const old = guild.get(def.id)?.patch ?? {};
    const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    if (Object.keys(given).length) guild.set(def.id, { def: def as unknown as SettingsDef<object>, patch: { ...old, ...given } });
    this.patches.set(guildId, guild);
  }
}
