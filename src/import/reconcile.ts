import type { Db } from '../core/db.js';
import type { ImportContext } from './context.js';
import { ownedProperties } from './economy.js';
import { MEASURES, type Measure } from './report.js';
import type { Source } from './source.js';
import { floorBig, rec } from './values.js';

const IN_V3: Readonly<Record<Measure, string>> = {
  wallet: 'SELECT wallet AS v FROM economy_accounts',
  bank: 'SELECT bank AS v FROM economy_accounts',
  deposits: 'SELECT amount AS v FROM economy_deposits',
  'loan principal': 'SELECT principal AS v FROM economy_loans',
  'loan repaid': 'SELECT repaid AS v FROM economy_loans',
  xp: 'SELECT xp AS v FROM engagement_levels',
  'property value': 'SELECT value AS v FROM economy_properties',
  'tax pool': 'SELECT amount + pending AS v FROM economy_tax_pools',
  'lottery jackpot': 'SELECT carry AS v FROM economy_lottery',
};

export type Sums = Readonly<Record<Measure, bigint>>;
/** Adds row by row, because SQLite's own SUM can overflow. */
export function sumsInV3(db: Db): Sums {
  const sum = (sql: string): bigint => {
    let total = 0n;
    for (const row of db.prepare(sql).iterate() as Iterable<{ v: number }>) total += BigInt(row.v);
    return total;
  };
  return Object.fromEntries(MEASURES.map((m) => [m, sum(IN_V3[m])])) as Record<Measure, bigint>;
}

/** Adds up the raw old file without any of the import code, so a record the import forgets shows up here. */
export function sumsInSource({ database }: Source): Sums {
  const sum = (group: unknown, ...fields: string[]): bigint => Object.values(rec(group)).reduce((n: bigint, r) => n + fields.reduce((s, f) => s + floorBig(rec(r)[f]), 0n), 0n);
  const properties = [...ownedProperties(database.properties)].reduce((n, [, item]) => n + floorBig(rec(item).value), 0n);
  return {
    wallet: sum(database.userEconomy, 'wallet'), bank: sum(database.userEconomy, 'bank'), xp: sum(database.userEconomy, 'xp'), deposits: sum(database.fixedDeposits, 'amount'),
    'loan principal': sum(database.loans, 'amount'), 'loan repaid': sum(database.loans, 'repaid'), 'property value': properties,
    'tax pool': sum(database.serverTaxPool, 'amount', 'pending_pool'), 'lottery jackpot': sum(database.lotteryJackpots, 'carryPot'),
  };
}

/** Compares old and new totals. Returns a description of every mismatch. */
export function reconcile(ctx: ImportContext, before: Sums): string[] {
  const after = sumsInV3(ctx.db);
  const source = sumsInSource(ctx.source);
  const wrong = MEASURES.filter((m) => !ctx.report.setTotal(m, source[m], after[m] - before[m] + (ctx.replaced.get(m) ?? 0n)));
  const { n } = ctx.db.prepare(`SELECT COUNT(*) AS n FROM economy_accounts a WHERE
    a.wallet <> (SELECT COALESCE(SUM(wallet_delta), 0) FROM economy_ledger l WHERE l.guild_id = a.guild_id AND l.user_id = a.user_id)
    OR a.bank <> (SELECT COALESCE(SUM(bank_delta), 0) FROM economy_ledger l WHERE l.guild_id = a.guild_id AND l.user_id = a.user_id)`).get() as { n: number };
  if (n) ctx.report.note('accounts whose history does not add up to their balance', undefined, n);
  return [...wrong.map((m) => `the total of ${m} does not match`), ...ctx.report.unbalanced().map((t) => `not every record of ${t} is accounted for`)];
}
