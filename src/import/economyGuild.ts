import { HOUR, LOTTERY_NUMBERS, MAX_BALANCE, TAX_THRESHOLD, TICKET_PRICE } from '../modules/economy/catalog.js';
import { economySettings } from '../modules/economy/settings.js';
import type { ImportContext } from './context.js';
import { BAD_ID, DUPLICATE, skip, type Skip } from './report.js';
import { entries, id, int, moment, num, owner, past, rec, type Rec } from './values.js';

function importTaxPools(ctx: ImportContext): void {
  const add = ctx.db.prepare('INSERT INTO economy_tax_pools (guild_id, amount, pending, threshold, total_collected) VALUES (?, ?, ?, ?, ?)');
  ctx.each('tax pools', Object.entries(rec(ctx.source.database.serverTaxPool)), (key, r) => {
    const guildId = id(key);
    const out = guildId ? claimTaxPool(ctx, guildId) : skip(BAD_ID);
    if (guildId) ctx.set(guildId, economySettings, { taxChannelId: id(r.giveaway_channel) ?? undefined });
    if (out || !guildId) { for (const raw of [r.amount, r.pending_pool]) ctx.leaveOut('tax pool', out?.skip ?? BAD_ID, raw, key); return out; }
    const amount = ctx.amount('tax pool', r.amount ?? 0, MAX_BALANCE, key);
    const waiting = ctx.amount('tax pool', r.pending_pool ?? 0, MAX_BALANCE, key);
    // `false` is only written after a giveaway ended, and v2 forgot to clear the prize then: it was already paid out.
    const paidOut = r.giveaway_pending === false && waiting > 0;
    if (paidOut) {
      ctx.report.adjust('tax pool', 'prize of a finished tax giveaway, already paid out', -BigInt(waiting), key);
      ctx.report.review('Tax giveaway prize left out because v2 had already paid it. Members\' voluntary tax payments since then are in the same number', `${guildId}: ${waiting}`);
    }
    const pending = r.giveaway_pending === true ? waiting : 0;
    // Without a giveaway the number holds voluntary payments that v2 never handed out: they join the pool.
    const pool = Math.min(MAX_BALANCE, amount + (r.giveaway_pending === true || paidOut ? 0 : waiting));
    ctx.report.adjust('tax pool', 'above the v3 limit', BigInt(pool) - BigInt(amount + (r.giveaway_pending === true || paidOut ? 0 : waiting)), key);
    add.run(guildId, pool, pending, int(r.next_giveaway_threshold, TAX_THRESHOLD, 1, MAX_BALANCE), int(r.total_collected, 0, 0, MAX_BALANCE));
    return undefined;
  });
}
function claimTaxPool(ctx: ImportContext, guildId: string): Skip | undefined {
  const old = ctx.db.prepare('SELECT amount, pending FROM economy_tax_pools WHERE guild_id = ?').get(guildId) as { amount: number; pending: number } | undefined;
  const out = ctx.claim('economy_tax_pools', { guild_id: guildId });
  if (!out && old) ctx.noteReplaced('tax pool', old.amount + old.pending);
  return out;
}

/** Newest activity in the old file: tickets are judged by when the old bot last ran, not by today. */
function lastActivity(ctx: ImportContext): number {
  const times = [ctx.source.database.userEconomy, ctx.source.database.guildConfigs, ctx.source.database.lottery]
    .flatMap((group) => Object.values(rec(group)).flatMap((r) => [moment(rec(r).updated_at), moment(rec(r).purchased_at)]))
    .filter((t): t is number => t !== null && t <= ctx.now);
  return times.reduce((a, b) => Math.max(a, b), 0);
}

/** Guilds whose v3 lottery was there before this run. */
const guildsIn = (ctx: ImportContext, table: string): Set<string> => new Set((ctx.db.prepare(`SELECT DISTINCT guild_id FROM ${table}`).all() as { guild_id: string }[]).map((r) => r.guild_id));

const CONFLICT = 'conflict: this server already uses the v3 lottery, the v3 data was kept';

function importTickets(ctx: ImportContext, blocked: ReadonlySet<string>): void {
  const seenAt = lastActivity(ctx);
  const add = ctx.db.prepare('INSERT INTO economy_lottery_tickets (guild_id, number, user_id, price, bought_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const holder = ctx.db.prepare('SELECT user_id FROM economy_lottery_tickets WHERE guild_id = ? AND number = ?');
  const time = (v: unknown) => moment(rec(v).purchased_at) ?? Infinity;
  const oldestFirst = entries(ctx.source.database.lottery).sort(([, a], [, b]) => (time(a) === time(b) ? 0 : time(a) - time(b)));
  ctx.each('lottery tickets', oldestFirst, (key, r) => {
    if (r.drawn === true) return skip('already drawn');
    const who = owner(key, r, 'user-guild');
    if (!who) return skip(BAD_ID);
    const bought = moment(r.purchased_at);
    if (bought !== null && seenAt - bought > HOUR) return skip('older than an hour when the old bot stopped, which v2 treated as drawn');
    const number = num(r.ticket_number);
    if (number === null || !Number.isInteger(number) || number < 1 || number > LOTTERY_NUMBERS) return skip('number is not from 1 to 100');
    if (blocked.has(who.guildId)) return skip(CONFLICT);
    const price = int(r.amount, TICKET_PRICE, 0, MAX_BALANCE);
    if (add.run(who.guildId, number, who.userId, price, past(r.purchased_at, ctx.now)).changes) return undefined;
    if ((holder.get(who.guildId, number) as { user_id: string }).user_id === who.userId) return skip(DUPLICATE);
    ctx.report.review('Lottery number held by two people. v3 allows one, the first buyer keeps it. Consider refunding the other', `${who.guildId}/${who.userId}: #${number}, paid ${price}`);
    return skip('another person bought this number first');
  });
}

function importAutoTickets(ctx: ImportContext, blocked: ReadonlySet<string>): void {
  const add = ctx.db.prepare('INSERT INTO economy_auto_tickets (guild_id, user_id, number, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const numbersOf = (r: Rec): readonly unknown[] => (Array.isArray(r.numbers) ? r.numbers : typeof r.numbers === 'string' ? r.numbers.split(',') : [r.numbers ?? r.number ?? r.ticket_number]);
  const flat = entries(ctx.source.database.autoLottery).flatMap(([key, value]) => numbersOf(rec(value)).map((number, i) => [`${key}[${i}]`, { ...rec(value), number }] as const));
  ctx.each('auto tickets', flat, (key, r) => {
    const who = owner(key, r, 'user-guild');
    if (!who) return skip(BAD_ID);
    if (r.enabled === false) return skip('switched off');
    const number = num(r.number);
    if (number === null || !Number.isInteger(number) || number < 1 || number > LOTTERY_NUMBERS) return skip('number is not from 1 to 100');
    if (blocked.has(who.guildId)) return skip(CONFLICT);
    return add.run(who.guildId, who.userId, number, past(r.created_at, ctx.now)).changes ? undefined : skip(DUPLICATE);
  });
}

function importJackpots(ctx: ImportContext): void {
  ctx.each('lottery jackpots', Object.entries(rec(ctx.source.database.lotteryJackpots)), (key, r) => {
    const guildId = id(key);
    const out = guildId ? ctx.claim('economy_lottery', { guild_id: guildId }, { name: 'lottery jackpot', column: 'carry' }) : skip(BAD_ID);
    if (out || !guildId) { ctx.leaveOut('lottery jackpot', out?.skip ?? BAD_ID, r.carryPot, key); return out; }
    ctx.db.prepare('INSERT INTO economy_lottery (guild_id, carry, rollovers) VALUES (?, ?, ?)').run(guildId, ctx.amount('lottery jackpot', r.carryPot ?? 0, MAX_BALANCE, key), int(r.rolloverCount));
    return undefined;
  });
}

export function importEconomyGuilds(ctx: ImportContext): void {
  importTaxPools(ctx);
  const tickets = guildsIn(ctx, 'economy_lottery_tickets');
  const auto = guildsIn(ctx, 'economy_auto_tickets');
  if (ctx.replace) {
    const old = rec(ctx.source.database);
    clearReplaced(ctx, 'economy_lottery_tickets', tickets, old.lottery);
    clearReplaced(ctx, 'economy_auto_tickets', auto, old.autoLottery);
  }
  importTickets(ctx, ctx.replace ? new Set() : tickets);
  importAutoTickets(ctx, ctx.replace ? new Set() : auto);
  importJackpots(ctx);
}
/** Only servers that the old data has something for lose their v3 tickets. */
function clearReplaced(ctx: ImportContext, table: string, present: ReadonlySet<string>, old: unknown): void {
  const inOld = new Set(entries(old).map(([key, value]) => owner(key, rec(value), 'user-guild')?.guildId));
  for (const guildId of present) if (inOld.has(guildId)) ctx.db.prepare(`DELETE FROM ${table} WHERE guild_id = ?`).run(guildId);
}
