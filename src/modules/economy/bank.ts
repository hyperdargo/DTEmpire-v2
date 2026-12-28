import { UserError } from '../../core/errors.js';
import { DAY, FD_BPS_PER_DAY, FD_MAX_DAYS } from './catalog.js';
import { account, move, requireAmount, settleInterest, share, tx, type Balance, type Eco, type Who } from './store.js';

export interface Deposit { id: number; amount: number; days: number; created_at: number; unlocks_at: number }
const MAX_DEPOSITS = 25;
export interface BankResult extends Balance { amount: number; interest: number }

const result = (eco: Eco, who: Who, amount: number, interest: number): BankResult => {
  const { wallet, bank } = account(eco, who);
  return { amount, interest, wallet, bank };
};

export function deposit(eco: Eco, who: Who, input = 'all'): BankResult {
  return tx(eco, () => {
    const interest = settleInterest(eco, who);
    const amount = requireAmount(input, account(eco, who).wallet);
    move(eco, who, 'deposit', -amount, amount);
    return result(eco, who, amount, interest);
  });
}

export function withdraw(eco: Eco, who: Who, input = 'all'): BankResult {
  return tx(eco, () => {
    const interest = settleInterest(eco, who);
    const amount = requireAmount(input, account(eco, who).bank);
    move(eco, who, 'withdraw', amount, -amount);
    return result(eco, who, amount, interest);
  });
}

/** Like the old bot, a deposit keeps earning after it unlocks; the total is capped at a year. */
export function depositInterest(fd: Pick<Deposit, 'amount' | 'created_at'>, now: number): number {
  const days = Math.min(FD_MAX_DAYS, Math.max(0, Math.floor((now - fd.created_at) / DAY)));
  return share(fd.amount, FD_BPS_PER_DAY * days);
}
export const expectedInterest = (fd: Pick<Deposit, 'amount' | 'days'>): number => share(fd.amount, FD_BPS_PER_DAY * fd.days);

export function listDeposits(eco: Eco, who: Who): Deposit[] {
  return eco.db.prepare('SELECT id, amount, days, created_at, unlocks_at FROM economy_deposits WHERE guild_id = ? AND user_id = ? ORDER BY created_at, id').all(who.guildId, who.userId) as Deposit[];
}

export function createDeposit(eco: Eco, who: Who, input: string, days: number): Deposit {
  if (!Number.isInteger(days) || days < 1 || days > FD_MAX_DAYS) throw new UserError(`Choose between 1 and ${FD_MAX_DAYS} days.`);
  return tx(eco, () => {
    if (listDeposits(eco, who).length >= MAX_DEPOSITS) throw new UserError(`You can have ${MAX_DEPOSITS} fixed deposits at once. Withdraw one first.`);
    settleInterest(eco, who);
    const amount = requireAmount(input, account(eco, who).bank);
    move(eco, who, 'fd_create', 0, -amount, { days });
    const now = eco.now();
    const { lastInsertRowid } = eco.db.prepare('INSERT INTO economy_deposits (guild_id, user_id, amount, days, created_at, unlocks_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(who.guildId, who.userId, amount, days, now, now + days * DAY);
    return { id: Number(lastInsertRowid), amount, days, created_at: now, unlocks_at: now + days * DAY };
  });
}

/** `position` is the number shown by the list, starting at 1. Without it the first unlocked deposit is used. */
export function withdrawDeposit(eco: Eco, who: Who, position?: number): { amount: number; interest: number; left: number } {
  return tx(eco, () => {
    const all = listDeposits(eco, who);
    const now = eco.now();
    if (!all.length) throw new UserError('You have no fixed deposits.');
    const fd = position === undefined ? all.find((d) => d.unlocks_at <= now) : all[position - 1];
    if (!fd) throw new UserError(position === undefined ? 'None of your fixed deposits is unlocked yet.' : `Choose a number from 1 to ${all.length}.`);
    if (fd.unlocks_at > now) throw new UserError(`That deposit is locked until <t:${Math.floor(fd.unlocks_at / 1000)}:F>.`);
    settleInterest(eco, who);
    const { changes } = eco.db.prepare('DELETE FROM economy_deposits WHERE id = ? AND guild_id = ? AND user_id = ?').run(fd.id, who.guildId, who.userId);
    if (!changes) throw new UserError('That deposit was already withdrawn.');
    const interest = depositInterest(fd, now);
    move(eco, who, 'fd_withdraw', 0, fd.amount);
    if (interest > 0) move(eco, who, 'fd_interest', 0, interest);
    return { amount: fd.amount, interest, left: all.length - 1 };
  });
}
