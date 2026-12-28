import { UserError } from '../../core/errors.js';
import { AUTO_TICKET_PRICE, LOTTERY_BASE, LOTTERY_DELAY, LOTTERY_NUMBERS, LOTTERY_ROLLOVER_STEP, MAX_BALANCE, MAX_TICKETS, TAX_BPS, TICKET_PRICE } from './catalog.js';
import { account, creditUpTo, move, tx, type Eco, type Who } from './store.js';
import { chargeTax } from './tax.js';

export interface Lottery { round: number; carry: number; rollovers: number; draw_at: number | null; last_number: number | null; last_pot: number | null; last_winner_id: string | null; last_drawn_at: number | null }
export interface Ticket { number: number; user_id: string; price: number }
export interface DrawResult { number: number; pot: number; winnerId: string | null; paid: number; tax: number; tickets: number; autoBought: number }
export const LOTTERY_JOB = 'economy.lottery';
const jobKey = (guildId: string) => `${LOTTERY_JOB}:${guildId}`;

export function getLottery(eco: Eco, guildId: string): Lottery {
  const row = eco.db.prepare('SELECT * FROM economy_lottery WHERE guild_id = ?').get(guildId) as Lottery | undefined;
  return row ?? { round: 1, carry: 0, rollovers: 0, draw_at: null, last_number: null, last_pot: null, last_winner_id: null, last_drawn_at: null };
}
export function tickets(eco: Eco, guildId: string): Ticket[] {
  return eco.db.prepare('SELECT number, user_id, price FROM economy_lottery_tickets WHERE guild_id = ? ORDER BY number').all(guildId) as Ticket[];
}
export const ticketsOf = (eco: Eco, who: Who): number[] => tickets(eco, who.guildId).filter((t) => t.user_id === who.userId).map((t) => t.number);

export function jackpot(lottery: Pick<Lottery, 'carry' | 'rollovers'>, ticketCount: number): number {
  const base = lottery.carry > 0 ? lottery.carry + Math.max(1, lottery.rollovers) * LOTTERY_ROLLOVER_STEP : LOTTERY_BASE;
  return base + ticketCount * TICKET_PRICE;
}
export const currentJackpot = (eco: Eco, guildId: string): number => jackpot(getLottery(eco, guildId), tickets(eco, guildId).length);

function checkNumber(number: number): void {
  if (!Number.isInteger(number) || number < 1 || number > LOTTERY_NUMBERS) throw new UserError(`Choose a number from 1 to ${LOTTERY_NUMBERS}.`);
}

export function buyTicket(eco: Eco, who: Who, number: number, price = TICKET_PRICE, type = 'lottery_ticket'): { owned: number[]; drawAt: number } {
  checkNumber(number);
  return tx(eco, () => {
    if (ticketsOf(eco, who).length >= MAX_TICKETS) throw new UserError(`You can hold ${MAX_TICKETS} tickets per round.`);
    const { changes } = eco.db.prepare('INSERT INTO economy_lottery_tickets (guild_id, number, user_id, price, bought_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(who.guildId, number, who.userId, price, eco.now());
    if (!changes) throw new UserError(`Number ${number} is already taken.`);
    move(eco, who, type, -price, 0, { number });
    return { owned: ticketsOf(eco, who), drawAt: ensureTimer(eco, who.guildId) };
  });
}

/** The first ticket of a round starts the timer; later tickets leave it alone. */
export function ensureTimer(eco: Eco, guildId: string): number {
  return tx(eco, () => {
    eco.db.prepare('INSERT INTO economy_lottery (guild_id) VALUES (?) ON CONFLICT DO NOTHING').run(guildId);
    const { round, draw_at: running } = getLottery(eco, guildId);
    if (running !== null) return running;
    const drawAt = eco.now() + LOTTERY_DELAY;
    eco.db.prepare('UPDATE economy_lottery SET draw_at = ? WHERE guild_id = ?').run(drawAt, guildId);
    eco.scheduler.schedule(LOTTERY_JOB, drawAt, { round }, { guildId, key: jobKey(guildId) });
    return drawAt;
  });
}

/** After a restart or an import: every guild holding tickets has a draw scheduled. */
export function resumeLotteries(eco: Eco): void {
  const guilds = eco.db.prepare('SELECT DISTINCT guild_id FROM economy_lottery_tickets').all() as { guild_id: string }[];
  for (const { guild_id: guildId } of guilds) {
    tx(eco, () => {
      const drawAt = ensureTimer(eco, guildId);
      eco.scheduler.schedule(LOTTERY_JOB, drawAt, { round: getLottery(eco, guildId).round }, { guildId, key: jobKey(guildId) });
    });
  }
}

/** Draws the current round. With `round` given, does nothing when that round was already drawn. */
export function drawLottery(eco: Eco, guildId: string, opts: { round?: number; taxed: boolean; auto: boolean }): DrawResult | undefined {
  return tx(eco, () => {
    const lottery = getLottery(eco, guildId);
    const sold = tickets(eco, guildId);
    if (!sold.length || (opts.round !== undefined && opts.round !== lottery.round)) return undefined;
    const number = eco.rand(LOTTERY_NUMBERS) + 1;
    const pot = Math.min(MAX_BALANCE, jackpot(lottery, sold.length));
    const winnerId = sold.find((t) => t.number === number)?.user_id ?? null;
    eco.db.prepare('DELETE FROM economy_lottery_tickets WHERE guild_id = ?').run(guildId);
    eco.scheduler.cancel(jobKey(guildId));
    eco.db.prepare(`UPDATE economy_lottery SET round = round + 1, draw_at = NULL, carry = ?, rollovers = ?, last_number = ?, last_pot = ?, last_winner_id = ?, last_drawn_at = ? WHERE guild_id = ?`)
      .run(winnerId ? 0 : pot, winnerId ? 0 : lottery.rollovers + 1, number, pot, winnerId, eco.now(), guildId);
    let paid = 0, tax = 0;
    if (winnerId) {
      const winner = { guildId, userId: winnerId };
      paid = creditUpTo(eco, winner, 'lottery_win', pot, { number });
      if (opts.taxed) tax = chargeTax(eco, winner, paid, TAX_BPS.lottery, 'lottery');
      eco.db.prepare('DELETE FROM economy_auto_tickets WHERE guild_id = ?').run(guildId); // as in the old bot, a win resets auto tickets
    }
    return { number, pot, winnerId, paid, tax, tickets: sold.length, autoBought: opts.auto ? buyAutoTickets(eco, guildId) : 0 };
  });
}

/** 2,000 each for up to three numbers, 4,000 each for four or five. */
export const autoUnitPrice = (count: number): number => (count <= 3 ? AUTO_TICKET_PRICE : AUTO_TICKET_PRICE * 2);
export const autoRoundPrice = (count: number): number => count * autoUnitPrice(count);

export function autoNumbers(eco: Eco, who: Who): number[] {
  return (eco.db.prepare('SELECT number FROM economy_auto_tickets WHERE guild_id = ? AND user_id = ? ORDER BY id').all(who.guildId, who.userId) as { number: number }[]).map((r) => r.number);
}

/** Buys what it can: all numbers, or only the first one when the wallet can't cover the full price. */
function buyAutoTickets(eco: Eco, guildId: string): number {
  const users = eco.db.prepare('SELECT DISTINCT user_id FROM economy_auto_tickets WHERE guild_id = ? ORDER BY user_id').all(guildId) as { user_id: string }[];
  let bought = 0;
  for (const { user_id: userId } of users) {
    const who = { guildId, userId };
    const wanted = autoNumbers(eco, who);
    const numbers = account(eco, who).wallet >= autoRoundPrice(wanted.length) ? wanted : wanted.slice(0, 1);
    for (const number of numbers) if (tryAuto(eco, who, number, autoUnitPrice(numbers.length))) bought++;
  }
  return bought;
}

/** False when the number is taken, the ticket limit is reached or the wallet is too small. */
function tryAuto(eco: Eco, who: Who, number: number, price: number): boolean {
  try { buyTicket(eco, who, number, price, 'auto_ticket'); return true; } catch (err) {
    if (err instanceof UserError) return false;
    throw err;
  }
}

export function addAuto(eco: Eco, who: Who, number: number): { numbers: number[]; boughtNow: boolean } {
  checkNumber(number);
  return tx(eco, () => {
    const current = autoNumbers(eco, who);
    if (current.includes(number)) throw new UserError(`Number ${number} is already one of your auto tickets.`);
    if (current.length >= MAX_TICKETS) throw new UserError(`You can have ${MAX_TICKETS} auto tickets.`);
    eco.db.prepare('INSERT INTO economy_auto_tickets (guild_id, user_id, number, created_at) VALUES (?, ?, ?, ?)').run(who.guildId, who.userId, number, eco.now());
    return { numbers: [...current, number], boughtNow: tryAuto(eco, who, number, AUTO_TICKET_PRICE) };
  });
}

/** Without a number, removes all of them. Returns how many were removed. */
export function removeAuto(eco: Eco, who: Who, number?: number): number {
  const only = number === undefined ? '' : ' AND number = ?';
  return eco.db.prepare(`DELETE FROM economy_auto_tickets WHERE guild_id = ? AND user_id = ?${only}`).run(who.guildId, who.userId, ...(number === undefined ? [] : [number])).changes;
}
