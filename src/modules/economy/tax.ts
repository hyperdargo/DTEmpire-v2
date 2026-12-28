import { UserError } from '../../core/errors.js';
import { TAX_PAY_MIN, TAX_THRESHOLD, TAX_THRESHOLD_STEP } from './catalog.js';
import { creditUpTo, move, requireAmount, account, share, tx, type Eco, type Who } from './store.js';

export interface TaxPool { amount: number; pending: number; threshold: number; total_collected: number }
export interface TaxDraw { id: number; guild_id: string; channel_id: string; message_id: string | null; prize: number; ends_at: number; status: 'open' | 'won' | 'rolled' | 'cancelled'; winner_id: string | null }
export const TAX_JOB = 'economy.taxdraw';
const jobKey = (id: number) => `${TAX_JOB}:${id}`;

export function taxPool(eco: Eco, guildId: string): TaxPool {
  const row = eco.db.prepare('SELECT amount, pending, threshold, total_collected FROM economy_tax_pools WHERE guild_id = ?').get(guildId) as TaxPool | undefined;
  return row ?? { amount: 0, pending: 0, threshold: TAX_THRESHOLD, total_collected: 0 };
}

/** Adds to the pool; at the threshold the pool becomes a pending giveaway and the threshold rises. */
function fillPool(eco: Eco, guildId: string, amount: number, collected: number): void {
  eco.db.prepare('INSERT INTO economy_tax_pools (guild_id, threshold) VALUES (?, ?) ON CONFLICT DO NOTHING').run(guildId, TAX_THRESHOLD);
  eco.db.prepare('UPDATE economy_tax_pools SET amount = amount + ?, total_collected = total_collected + ? WHERE guild_id = ?').run(amount, collected, guildId);
  eco.db.prepare('UPDATE economy_tax_pools SET pending = pending + amount, amount = 0, threshold = threshold + ? WHERE guild_id = ? AND amount >= threshold').run(TAX_THRESHOLD_STEP, guildId);
}

/** Takes money from a wallet into the pool. If the wallet can't cover it, neither side changes. */
export function payIntoPool(eco: Eco, who: Who, type: 'tax' | 'tax_payment' | 'steal_fine', amount: number, source: string): void {
  if (amount <= 0) return;
  tx(eco, () => {
    move(eco, who, type, -amount, 0, { source });
    fillPool(eco, who.guildId, amount, amount);
  });
}

export function chargeTax(eco: Eco, who: Who, base: number, bps: number, source: string): number {
  const amount = share(base, bps);
  payIntoPool(eco, who, 'tax', amount, source);
  return amount;
}

export function donate(eco: Eco, who: Who, input: string): { amount: number; xp: number } {
  return tx(eco, () => {
    const amount = requireAmount(input, account(eco, who).wallet);
    if (amount < TAX_PAY_MIN) throw new UserError(`The smallest tax payment is ${TAX_PAY_MIN}.`);
    payIntoPool(eco, who, 'tax_payment', amount, 'donation');
    const xp = Math.floor(amount / 1_000);
    eco.db.prepare('UPDATE economy_accounts SET experience = experience + ? WHERE guild_id = ? AND user_id = ?').run(xp, who.guildId, who.userId);
    return { amount, xp };
  });
}

/** Moves the pending pool into a draw and schedules its end, so a restart can't lose either. */
export function openDraw(eco: Eco, guildId: string, channelId: string, durationMs: number): TaxDraw {
  return tx(eco, () => {
    if (eco.db.prepare(`SELECT 1 FROM economy_tax_draws WHERE guild_id = ? AND status = 'open'`).get(guildId)) throw new UserError('A tax giveaway is already running.');
    const { pending } = taxPool(eco, guildId);
    if (pending <= 0) throw new UserError('There is no tax giveaway waiting. Taxes must reach the threshold first.');
    eco.db.prepare('UPDATE economy_tax_pools SET pending = 0 WHERE guild_id = ?').run(guildId);
    const endsAt = eco.now() + durationMs;
    const id = Number(eco.db.prepare('INSERT INTO economy_tax_draws (guild_id, channel_id, prize, ends_at) VALUES (?, ?, ?, ?)').run(guildId, channelId, pending, endsAt).lastInsertRowid);
    scheduleDraw(eco, { id, guild_id: guildId, ends_at: endsAt });
    return getDraw(eco, id)!;
  });
}
export function scheduleDraw(eco: Eco, draw: Pick<TaxDraw, 'id' | 'guild_id' | 'ends_at'>): void {
  eco.scheduler.schedule(TAX_JOB, draw.ends_at, { id: draw.id }, { guildId: draw.guild_id, key: jobKey(draw.id) });
}
export const getDraw = (eco: Eco, id: number): TaxDraw | undefined => eco.db.prepare('SELECT * FROM economy_tax_draws WHERE id = ?').get(id) as TaxDraw | undefined;
export const openDraws = (eco: Eco): TaxDraw[] => eco.db.prepare(`SELECT * FROM economy_tax_draws WHERE status = 'open'`).all() as TaxDraw[];
export function attachMessage(eco: Eco, id: number, messageId: string): void {
  eco.db.prepare('UPDATE economy_tax_draws SET message_id = ? WHERE id = ?').run(messageId, id);
}

/** The announcement could not be posted: the prize goes back to pending. */
export function cancelDraw(eco: Eco, id: number): void {
  tx(eco, () => {
    const draw = getDraw(eco, id);
    if (!draw || !eco.db.prepare(`UPDATE economy_tax_draws SET status = 'cancelled' WHERE id = ? AND status = 'open'`).run(id).changes) return;
    eco.db.prepare('UPDATE economy_tax_pools SET pending = pending + ? WHERE guild_id = ?').run(draw.prize, draw.guild_id);
    eco.scheduler.cancel(jobKey(id));
  });
}

/** Returns false when the user had already joined. */
export function joinDraw(eco: Eco, id: number, who: Who): boolean {
  return tx(eco, () => {
    const draw = getDraw(eco, id);
    if (!draw || draw.guild_id !== who.guildId || draw.status !== 'open' || draw.ends_at <= eco.now()) throw new UserError('This giveaway has ended.');
    return eco.db.prepare('INSERT INTO economy_tax_entries (draw_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, who.userId).changes > 0;
  });
}
export function entryCount(eco: Eco, id: number): number {
  return (eco.db.prepare('SELECT COUNT(*) AS n FROM economy_tax_entries WHERE draw_id = ?').get(id) as { n: number }).n;
}

/** Entrants in random order, so the caller can skip people who left the server. */
export function shuffledEntrants(eco: Eco, id: number): string[] {
  const users = (eco.db.prepare('SELECT user_id FROM economy_tax_entries WHERE draw_id = ? ORDER BY user_id').all(id) as { user_id: string }[]).map((r) => r.user_id);
  for (let i = users.length - 1; i > 0; i--) {
    const j = eco.rand(i + 1);
    [users[i], users[j]] = [users[j]!, users[i]!];
  }
  return users;
}

/** Ends a draw exactly once: pays the winner, or returns the prize to the pool. Undefined when it was already ended. */
export function closeDraw(eco: Eco, id: number, winnerId: string | null): { draw: TaxDraw; paid: number } | undefined {
  return tx(eco, () => {
    const draw = getDraw(eco, id);
    const { changes } = eco.db.prepare(`UPDATE economy_tax_draws SET status = ?, winner_id = ? WHERE id = ? AND status = 'open'`).run(winnerId ? 'won' : 'rolled', winnerId, id);
    if (!draw || !changes) return undefined;
    const paid = winnerId ? creditUpTo(eco, { guildId: draw.guild_id, userId: winnerId }, 'tax_giveaway', draw.prize, { draw: id }) : 0;
    if (paid < draw.prize) fillPool(eco, draw.guild_id, draw.prize - paid, 0);
    eco.db.prepare('DELETE FROM economy_tax_entries WHERE draw_id = ?').run(id);
    return { draw, paid };
  });
}
