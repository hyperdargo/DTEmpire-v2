import type { Db } from '../../core/db.js';
import { parseAmount } from '../../core/amount.js';
import { formatDuration } from '../../core/duration.js';
import { UserError } from '../../core/errors.js';
import type { Scheduler } from '../../core/scheduler.js';
import { formatNumber } from '../../core/text.js';
import { BANK_BPS_PER_DAY, BANK_MAX_ACCRUAL_DAYS, DAY, MAX_BALANCE, START_WALLET } from './catalog.js';

/** Everything the money logic needs; clock and randomness are injected so tests can control them. */
export interface Eco {
  readonly db: Db;
  readonly scheduler: Pick<Scheduler, 'schedule' | 'cancel'>;
  readonly now: () => number;
  /** Uniform integer in [0, maxExclusive). */
  readonly rand: (maxExclusive: number) => number;
}
export interface Who { readonly guildId: string; readonly userId: string }
export interface Balance { wallet: number; bank: number }
export interface Account extends Balance {
  interest_base: number; interest_at: number; job: string | null; job_experience: number; last_work: number; daily_streak: number;
  last_daily: number; last_rent: number; last_steal: number; reputation: number; experience: number; created_at: number;
}
export interface LedgerRow { type: string; wallet_delta: number; bank_delta: number; detail: string; created_at: number }
export type Detail = Readonly<Record<string, string | number | boolean>>;

export const tx = <T>(eco: Eco, work: () => T): T => eco.db.transaction(work)();

/** `amount * bps / 10000`, rounded down, exact for any balance. */
export const share = (amount: number, bps: number): number => Number((BigInt(amount) * BigInt(bps)) / 10_000n);

/** Read-only: someone without an account sees the starting balance and nothing is stored. */
export function account(eco: Eco, who: Who): Account {
  const row = eco.db.prepare('SELECT * FROM economy_accounts WHERE guild_id = ? AND user_id = ?').get(who.guildId, who.userId) as Account | undefined;
  return row ?? {
    wallet: START_WALLET, bank: 0, interest_base: 0, interest_at: eco.now(), job: null, job_experience: 0, last_work: 0, daily_streak: 0,
    last_daily: 0, last_rent: 0, last_steal: 0, reputation: 0, experience: 0, created_at: eco.now(),
  };
}

export function ensureAccount(eco: Eco, who: Who): void {
  tx(eco, () => {
    const now = eco.now();
    const { changes } = eco.db.prepare('INSERT INTO economy_accounts (guild_id, user_id, wallet, interest_at, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(who.guildId, who.userId, START_WALLET, now, now);
    if (changes) record(eco, who, 'start', START_WALLET, 0, {});
  });
}

/** `record` with no balance change is used for events such as a seized property. */
export function record(eco: Eco, who: Who, type: string, wallet: number, bank: number, detail: Detail): void {
  eco.db.prepare('INSERT INTO economy_ledger (guild_id, user_id, type, wallet_delta, bank_delta, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(who.guildId, who.userId, type, wallet, bank, JSON.stringify(detail), eco.now());
}

const MOVE = `
  UPDATE economy_accounts SET wallet = wallet + @w, bank = bank + @b, interest_base = MIN(interest_base, bank + @b)
  WHERE guild_id = @g AND user_id = @u AND wallet + @w >= 0 AND bank + @b >= 0
    AND (@w <= 0 OR wallet + @w <= @max) AND (@b <= 0 OR bank + @b <= @max)`;

/** The only code that changes a balance. Updates it and writes the ledger row together, or throws and changes nothing. */
export function move(eco: Eco, who: Who, type: string, wallet: number, bank: number, detail: Detail = {}): void {
  if (!Number.isSafeInteger(wallet) || !Number.isSafeInteger(bank)) throw new Error(`Invalid amount for ${type}`);
  tx(eco, () => {
    ensureAccount(eco, who);
    const { changes } = eco.db.prepare(MOVE).run({ w: wallet, b: bank, g: who.guildId, u: who.userId, max: MAX_BALANCE });
    if (!changes) throw refusal(account(eco, who), wallet, bank);
    record(eco, who, type, wallet, bank, detail);
  });
}

function refusal(have: Balance, wallet: number, bank: number): UserError {
  if (have.wallet + wallet < 0) return new UserError(`You need ${formatNumber(-wallet)}, but your wallet has ${formatNumber(have.wallet)}.`);
  if (have.bank + bank < 0) return new UserError(`You need ${formatNumber(-bank)}, but your bank has ${formatNumber(have.bank)}.`);
  return new UserError(`That would go over the limit of ${formatNumber(MAX_BALANCE)}.`);
}

/** Wallet credit for automatic payouts, which must not fail: pays what fits and returns it. */
export function creditUpTo(eco: Eco, who: Who, type: string, amount: number, detail: Detail = {}): number {
  return tx(eco, () => {
    const paid = Math.min(amount, Math.max(0, MAX_BALANCE - account(eco, who).wallet));
    if (paid > 0) move(eco, who, type, paid, 0, detail);
    return paid;
  });
}

export function requireAmount(input: string, balance: number): number {
  const amount = parseAmount(input, balance);
  if (amount !== null) return amount;
  if (/^\s*(all|max|half)\s*$/i.test(input)) throw new UserError('There is nothing there to use.');
  throw new UserError('Enter a whole amount above zero, such as `500`, `10k` or `all`.');
}

/**
 * Pays whole days of interest since the last payment. The first day counts only the lowest balance held during it,
 * so money deposited minutes before the day ends earns nothing for that day.
 */
export function settleInterest(eco: Eco, who: Who): number {
  return tx(eco, () => {
    ensureAccount(eco, who);
    const row = account(eco, who);
    const elapsed = Math.floor((eco.now() - row.interest_at) / DAY);
    if (elapsed < 1) return 0;
    const days = Math.min(elapsed, BANK_MAX_ACCRUAL_DAYS);
    const owed = Number(((BigInt(row.interest_base) + BigInt(row.bank) * BigInt(days - 1)) * BigInt(BANK_BPS_PER_DAY)) / 10_000n);
    const paid = Math.min(owed, Math.max(0, MAX_BALANCE - row.bank));
    const { changes } = eco.db.prepare('UPDATE economy_accounts SET interest_at = interest_at + ? WHERE guild_id = ? AND user_id = ? AND interest_at = ?')
      .run(elapsed * DAY, who.guildId, who.userId, row.interest_at);
    if (!changes) return 0;
    if (paid > 0) move(eco, who, 'interest', 0, paid, { days });
    eco.db.prepare('UPDATE economy_accounts SET interest_base = bank WHERE guild_id = ? AND user_id = ?').run(who.guildId, who.userId);
    return paid;
  });
}

type CooldownColumn = 'last_work' | 'last_daily' | 'last_rent' | 'last_steal';

/** Starts a cooldown, or throws with the time left. Call inside the transaction that pays out. */
export function claimCooldown(eco: Eco, who: Who, column: CooldownColumn, cooldown: number, action: string): void {
  ensureAccount(eco, who);
  const now = eco.now();
  const { changes } = eco.db.prepare(`UPDATE economy_accounts SET ${column} = ? WHERE guild_id = ? AND user_id = ? AND ${column} <= ?`)
    .run(now, who.guildId, who.userId, now - cooldown);
  if (!changes) throw new UserError(`You can ${action} again in ${formatDuration(Math.max(1_000, account(eco, who)[column] + cooldown - now))}.`);
}

export function recentLedger(eco: Eco, who: Who, limit: number): LedgerRow[] {
  return eco.db.prepare('SELECT type, wallet_delta, bank_delta, detail, created_at FROM economy_ledger WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?')
    .all(who.guildId, who.userId, limit) as LedgerRow[];
}

export interface LeaderRow { user_id: string; wallet: number; bank: number; properties: number; worth: number }
export function leaderboard(eco: Eco, guildId: string, limit = 10): LeaderRow[] {
  return eco.db.prepare(`
    SELECT a.user_id, a.wallet, a.bank, COALESCE(p.value, 0) AS properties, a.wallet + a.bank + COALESCE(p.value, 0) AS worth
    FROM economy_accounts a LEFT JOIN (SELECT user_id, SUM(value) AS value FROM economy_properties WHERE guild_id = @g GROUP BY user_id) p ON p.user_id = a.user_id
    WHERE a.guild_id = @g ORDER BY worth DESC, a.user_id LIMIT @limit`).all({ g: guildId, limit }) as LeaderRow[];
}
