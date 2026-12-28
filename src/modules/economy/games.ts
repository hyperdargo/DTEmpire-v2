import { UserError } from '../../core/errors.js';
import { formatNumber } from '../../core/text.js';
import { FEE_BPS, FEE_THRESHOLD, STEAL_COOLDOWN, STEAL_MIN_TARGET, STEAL_MIN_WALLET, TAX_BPS } from './catalog.js';
import { account, claimCooldown, ensureAccount, move, requireAmount, share, tx, type Eco, type Who } from './store.js';
import { chargeTax, payIntoPool } from './tax.js';

export const HORSES = ['Lightning', 'Blaze', 'Thunder', 'Star', 'Champion'] as const;
export type Team = 'red' | 'blue';
export type GameId = 'race' | 'football' | 'gamble';
export const GAMES: Readonly<Record<GameId, { payout: number; minBet: number }>> = {
  race: { payout: 3, minBet: 100 },
  football: { payout: 2, minBet: 100 },
  gamble: { payout: 2, minBet: 50 },
};
export interface BetRules { maxBet: number; taxed: boolean }
export interface BetResult { stake: number; won: boolean; payout: number; tax: number; wallet: number }

/**
 * Takes the stake, then draws, then pays, all in one transaction. Nothing is left open between
 * the bet and its result, so a restart or a repeated command can't settle a bet twice.
 */
function placeBet(eco: Eco, who: Who, game: GameId, input: string, rules: BetRules, draw: () => boolean): BetResult {
  return tx(eco, () => {
    const { payout: multiplier, minBet } = GAMES[game];
    const stake = requireAmount(input, account(eco, who).wallet);
    if (stake < minBet) throw new UserError(`The smallest bet is ${minBet}.`);
    if (rules.maxBet > 0 && stake > rules.maxBet) throw new UserError(`The highest bet in this server is ${formatNumber(rules.maxBet)}.`);
    move(eco, who, `${game}_bet`, -stake, 0);
    const won = draw();
    const payout = won ? stake * multiplier : 0;
    if (won) move(eco, who, `${game}_win`, payout, 0, { stake });
    const tax = won && rules.taxed ? chargeTax(eco, who, payout - stake, TAX_BPS.gambling, game) : 0;
    return { stake, won, payout, tax, wallet: account(eco, who).wallet };
  });
}

export function race(eco: Eco, who: Who, input: string, rules: BetRules): BetResult & { winner: string; yours: string } {
  let winner = 0, yours = 0;
  const bet = placeBet(eco, who, 'race', input, rules, () => {
    winner = eco.rand(HORSES.length);
    yours = eco.rand(HORSES.length);
    return winner === yours;
  });
  return { ...bet, winner: HORSES[winner]!, yours: HORSES[yours]! };
}

export function football(eco: Eco, who: Who, input: string, team: Team, rules: BetRules): BetResult & { winner: Team; score: Record<Team, number> } {
  let winner: Team = 'red';
  const bet = placeBet(eco, who, 'football', input, rules, () => {
    winner = eco.rand(2) === 0 ? 'red' : 'blue';
    return winner === team;
  });
  const lost = eco.rand(4);
  const top = lost + 1 + eco.rand(3);
  return { ...bet, winner, score: winner === 'red' ? { red: top, blue: lost } : { red: lost, blue: top } };
}

export const gamble = (eco: Eco, who: Who, input: string, rules: BetRules): BetResult => placeBet(eco, who, 'gamble', input, rules, () => eco.rand(2) === 0);

export interface PayResult { amount: number; fee: number; tax: number; total: number }

/** The recipient gets the full amount; the sender also pays 5% tax and, above 50,000, a 2% fee. */
export function pay(eco: Eco, from: Who, toId: string, input: string): PayResult {
  if (toId === from.userId) throw new UserError('You can\'t pay yourself.');
  return tx(eco, () => {
    const { wallet } = account(eco, from);
    const amount = requireAmount(input, wallet);
    const fee = amount > FEE_THRESHOLD ? share(amount, FEE_BPS) : 0;
    const total = amount + fee + share(amount, TAX_BPS.trading);
    if (total > wallet) throw new UserError(`You need ${formatNumber(total)} for this payment including fee and tax. Your wallet has ${formatNumber(wallet)}.`);
    move(eco, from, 'pay_sent', -amount, 0, { to: toId });
    move(eco, { guildId: from.guildId, userId: toId }, 'pay_received', amount, 0, { from: from.userId });
    if (fee > 0) move(eco, from, 'fee', -fee, 0, { source: 'pay' });
    const tax = chargeTax(eco, from, amount, TAX_BPS.trading, 'pay');
    return { amount, fee, tax, total };
  });
}

export type StealResult = { success: true; amount: number; tax: number } | { success: false; fine: number };

export function steal(eco: Eco, thief: Who, victimId: string, taxed: boolean): StealResult {
  if (victimId === thief.userId) throw new UserError('You can\'t steal from yourself.');
  const victim: Who = { guildId: thief.guildId, userId: victimId };
  return tx(eco, () => {
    ensureAccount(eco, thief);
    const { wallet } = account(eco, thief);
    if (wallet < STEAL_MIN_WALLET) throw new UserError(`You need at least ${formatNumber(STEAL_MIN_WALLET)} in your wallet to try.`);
    const loot = account(eco, victim).wallet;
    if (loot < STEAL_MIN_TARGET) throw new UserError('They don\'t have enough in their wallet.');
    claimCooldown(eco, thief, 'last_steal', STEAL_COOLDOWN, 'steal');
    if (eco.rand(2) !== 0) {
      const fine = Math.max(100, share(wallet, 1_000));
      payIntoPool(eco, thief, 'steal_fine', fine, 'steal');
      return { success: false, fine };
    }
    const amount = share(loot, 1_000 + eco.rand(2_001));
    move(eco, victim, 'stolen', -amount, 0, { by: thief.userId });
    move(eco, thief, 'steal', amount, 0, { from: victimId });
    return { success: true, amount, tax: taxed ? chargeTax(eco, thief, amount, TAX_BPS.trading, 'steal') : 0 };
  });
}
