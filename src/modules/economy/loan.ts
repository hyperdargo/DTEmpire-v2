import { UserError } from '../../core/errors.js';
import { formatNumber } from '../../core/text.js';
import { DAY, LOAN_BPS_PER_MONTH, LOAN_DEFAULT_DAYS, LOAN_GARNISH_BPS, LOAN_MAX_BPS, LOAN_MONTH } from './catalog.js';
import { account, move, record, requireAmount, share, tx, type Eco, type Who } from './store.js';

interface LoanRow { principal: number; repaid: number; taken_at: number }
export interface Loan extends LoanRow { interest: number; due: number; remaining: number; defaultsAt: number }

export function getLoan(eco: Eco, who: Who): Loan | undefined {
  const row = eco.db.prepare('SELECT principal, repaid, taken_at FROM economy_loans WHERE guild_id = ? AND user_id = ?').get(who.guildId, who.userId) as LoanRow | undefined;
  if (!row) return undefined;
  const months = Math.max(0, Math.floor((eco.now() - row.taken_at) / LOAN_MONTH));
  const interest = share(row.principal, LOAN_BPS_PER_MONTH * months);
  const due = row.principal + interest;
  return { ...row, interest, due, remaining: Math.max(0, due - row.repaid), defaultsAt: row.taken_at + LOAN_DEFAULT_DAYS * DAY };
}

export function propertyValue(eco: Eco, who: Who): number {
  return (eco.db.prepare('SELECT COALESCE(SUM(value), 0) AS value FROM economy_properties WHERE guild_id = ? AND user_id = ?').get(who.guildId, who.userId) as { value: number }).value;
}
export const maxLoan = (eco: Eco, who: Who): number => share(propertyValue(eco, who), LOAN_MAX_BPS);

/** After 7 days unpaid, every property is taken and the loan is cleared. Returns the value taken. */
export function settleDefault(eco: Eco, who: Who): number | undefined {
  return tx(eco, () => {
    const loan = getLoan(eco, who);
    if (!loan || eco.now() < loan.defaultsAt) return undefined;
    const seized = propertyValue(eco, who);
    eco.db.prepare('DELETE FROM economy_properties WHERE guild_id = ? AND user_id = ?').run(who.guildId, who.userId);
    eco.db.prepare('DELETE FROM economy_loans WHERE guild_id = ? AND user_id = ?').run(who.guildId, who.userId);
    record(eco, who, 'loan_default', 0, 0, { principal: loan.principal, unpaid: loan.remaining, seized });
    return seized;
  });
}

/** Call before, never inside, the transaction of a property or loan action: the seizure must survive the error. */
export function rejectIfDefaulted(eco: Eco, who: Who): void {
  const seized = settleDefault(eco, who);
  if (seized !== undefined) throw new UserError(`Your loan was not repaid within ${LOAN_DEFAULT_DAYS} days. Your properties (worth ${formatNumber(seized)}) were taken and the loan is closed.`);
}

export function takeLoan(eco: Eco, who: Who, input: string): Loan {
  rejectIfDefaulted(eco, who);
  return tx(eco, () => {
    if (getLoan(eco, who)) throw new UserError('You already have a loan. Repay it first.');
    const limit = maxLoan(eco, who);
    if (limit <= 0) throw new UserError('You need to own property before you can borrow.');
    const amount = requireAmount(input, limit);
    if (amount > limit) throw new UserError(`You can borrow up to ${formatNumber(limit)}, which is 80% of your property value.`);
    eco.db.prepare('INSERT INTO economy_loans (guild_id, user_id, principal, repaid, taken_at) VALUES (?, ?, ?, 0, ?)').run(who.guildId, who.userId, amount, eco.now());
    move(eco, who, 'loan', amount, 0);
    return getLoan(eco, who)!;
  });
}

/** Pays from the wallet towards the loan and closes it when nothing is left. Returns what is still owed. */
function payDown(eco: Eco, who: Who, loan: Loan, amount: number, type: string): number {
  move(eco, who, type, -amount, 0);
  const left = loan.remaining - amount;
  if (left > 0) eco.db.prepare('UPDATE economy_loans SET repaid = repaid + ? WHERE guild_id = ? AND user_id = ?').run(amount, who.guildId, who.userId);
  else eco.db.prepare('DELETE FROM economy_loans WHERE guild_id = ? AND user_id = ?').run(who.guildId, who.userId);
  return left;
}

export function repayLoan(eco: Eco, who: Who, input: string): { amount: number; remaining: number } {
  rejectIfDefaulted(eco, who);
  return tx(eco, () => {
    const loan = getLoan(eco, who);
    if (!loan) throw new UserError('You have no loan.');
    const all = /^\s*(all|max)\s*$/i.test(input);
    const amount = requireAmount(input, all ? Math.min(loan.remaining, account(eco, who).wallet) : account(eco, who).wallet);
    if (amount > loan.remaining) throw new UserError(`You only owe ${formatNumber(loan.remaining)}.`);
    return { amount, remaining: payDown(eco, who, loan, amount, 'loan_repayment') };
  });
}

/** Takes 20% of take-home pay for an open loan. */
export function garnish(eco: Eco, who: Who, net: number): { paid: number; remaining: number } | undefined {
  const loan = getLoan(eco, who);
  if (!loan) return undefined;
  const paid = Math.min(loan.remaining, share(net, LOAN_GARNISH_BPS));
  return { paid, remaining: paid > 0 ? payDown(eco, who, loan, paid, 'loan_garnish') : loan.remaining };
}
