import type { OptionDef, SubcommandDef } from '../../../core/types.js';
import { paginate } from '../../../ui/interactive.js';
import { createDeposit, deposit, expectedInterest, withdraw, withdrawDeposit, type BankResult } from '../bank.js';
import { FD_MAX_DAYS } from '../catalog.js';
import { rejectIfDefaulted, repayLoan, takeLoan } from '../loan.js';
import { collectRent } from '../property.js';
import { ecoOf, moneyOf, settingsOf, type Money } from '../runtime.js';
import { bankView, depositPages, loanView, whoOf } from '../views.js';

export const amountOption = (description: string, required = true): OptionDef => ({ name: 'amount', description, type: 'string', required, maxLength: 30 });
const balances = (money: Money, r: BankResult) => `Wallet ${money(r.wallet)}, bank ${money(r.bank)}.${r.interest ? ` Interest received: ${money(r.interest)}.` : ''}`;

export const bankCommands: readonly SubcommandDef[] = [
  { group: 'bank', name: 'view', description: 'See your bank account', execute: (ctx) => ctx.reply(bankView(ctx.app, whoOf(ctx.guild, ctx.user))) },
  {
    group: 'bank', name: 'deposit', description: 'Move money from your wallet to the bank', options: [amountOption('Such as 500, 10k or all; everything if left out', false)],
    execute: (ctx, args) => {
      const money = moneyOf(ctx.app, ctx.guild.id), result = deposit(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.str('amount'));
      return ctx.success(`Deposited ${money(result.amount)}. ${balances(money, result)}`);
    },
  },
  {
    group: 'bank', name: 'withdraw', description: 'Move money from the bank to your wallet', options: [amountOption('Such as 500, 10k or all; everything if left out', false)],
    execute: (ctx, args) => {
      const money = moneyOf(ctx.app, ctx.guild.id), result = withdraw(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.str('amount'));
      return ctx.success(`Withdrew ${money(result.amount)}. ${balances(money, result)}`);
    },
  },
  {
    group: 'bank', name: 'collect', description: 'Collect a day of income from your properties',
    execute: (ctx) => {
      const money = moneyOf(ctx.app, ctx.guild.id);
      const result = collectRent(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), settingsOf(ctx.app, ctx.guild.id).fullTaxes);
      return ctx.success(`Collected ${money(result.gross - result.tax)} from ${result.count} properties${result.tax ? ` after ${money(result.tax)} tax` : ''}.`);
    },
  },
  {
    group: 'fd', name: 'create', description: 'Lock bank money for 3% interest a day',
    options: [amountOption('Amount from your bank'), { name: 'days', description: `1 to ${FD_MAX_DAYS} days`, type: 'integer', required: true, min: 1, max: FD_MAX_DAYS }],
    execute: (ctx, args) => {
      const money = moneyOf(ctx.app, ctx.guild.id), fd = createDeposit(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.strReq('amount'), args.numReq('days'));
      return ctx.success(`Locked ${money(fd.amount)} until <t:${Math.floor(fd.unlocks_at / 1000)}:F>. It will pay ${money(expectedInterest(fd))} interest.`);
    },
  },
  { group: 'fd', name: 'view', description: 'List your fixed deposits', execute: (ctx) => paginate(ctx, depositPages(ctx.app, whoOf(ctx.guild, ctx.user))) },
  {
    group: 'fd', name: 'withdraw', description: 'Take out an unlocked fixed deposit',
    options: [{ name: 'number', description: 'Its number in the list; the first unlocked one if left out', type: 'integer', min: 1, max: 100_000 }],
    execute: (ctx, args) => {
      const money = moneyOf(ctx.app, ctx.guild.id), result = withdrawDeposit(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.num('number'));
      return ctx.success(`${money(result.amount)} plus ${money(result.interest)} interest went to your bank. Deposits left: ${result.left}.`);
    },
  },
  {
    group: 'loan', name: 'apply', description: 'Borrow up to 80% of your property value', options: [amountOption('Amount to borrow')],
    execute: (ctx, args) => {
      const loan = takeLoan(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.strReq('amount'));
      return ctx.success(`You borrowed ${moneyOf(ctx.app, ctx.guild.id)(loan.principal)}. Repay it by <t:${Math.floor(loan.defaultsAt / 1000)}:F> or **all** your properties are taken. Until then you can't sell them, and 20% of your salary goes to the loan.`);
    },
  },
  {
    group: 'loan', name: 'repay', description: 'Pay back your loan', options: [amountOption('Such as 500, 10k or all')],
    execute: (ctx, args) => {
      const money = moneyOf(ctx.app, ctx.guild.id), result = repayLoan(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.strReq('amount'));
      return ctx.success(`Paid ${money(result.amount)}. ${result.remaining ? `${money(result.remaining)} left.` : 'Your loan is closed and your properties are unlocked.'}`);
    },
  },
  {
    group: 'loan', name: 'status', description: 'See what you owe or could borrow',
    execute: (ctx) => {
      const who = whoOf(ctx.guild, ctx.user);
      rejectIfDefaulted(ecoOf(ctx.app), who);
      return ctx.reply(loanView(ctx.app, who));
    },
  },
];
