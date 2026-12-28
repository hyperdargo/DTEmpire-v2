import type { Db, Migration } from '../../core/db.js';
import { UserError } from '../../core/errors.js';
import type { Answer, Ticket, TicketType } from './types.js';

export const supportMigrations: Migration[] = [{
  id: 'support-001',
  sql: `
    CREATE TABLE support_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('support', 'staff', 'bug', 'reports')),
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      channel_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('opening', 'open', 'closed', 'deleted')),
      slot INTEGER,
      claimed_by TEXT,
      answers TEXT NOT NULL DEFAULT '[]',
      opened_at INTEGER NOT NULL,
      last_activity_at INTEGER NOT NULL,
      closed_at INTEGER,
      closed_by TEXT,
      close_reason TEXT,
      UNIQUE (guild_id, number),
      CHECK ((status IN ('opening', 'open')) = (slot IS NOT NULL))
    );
    CREATE UNIQUE INDEX support_tickets_slot ON support_tickets (guild_id, user_id, type, slot) WHERE slot IS NOT NULL;
    CREATE UNIQUE INDEX support_tickets_channel ON support_tickets (channel_id) WHERE channel_id IS NOT NULL;
    CREATE INDEX support_tickets_status ON support_tickets (status, guild_id, last_activity_at);
    CREATE TABLE support_counters (guild_id TEXT PRIMARY KEY, last INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE support_transcripts (
      ticket_id INTEGER PRIMARY KEY REFERENCES support_tickets (id) ON DELETE CASCADE,
      guild_id TEXT NOT NULL,
      data TEXT NOT NULL,
      message_count INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX support_transcripts_age ON support_transcripts (guild_id, created_at);
  `,
}];

const HOUR = 3_600_000;
const MAX_OPENED_PER_HOUR = 5;
const LIMIT_TEXT = 'You already have the most open tickets of this type. Use or close the one you have first.';

export interface NewTicket { guildId: string; userId: string; userName: string; type: TicketType; limit: number; answers: readonly Answer[] }

/** The lowest unused slot, or a UserError when the member is at the limit. The unique index is the final guard. */
function freeSlot(db: Db, guildId: string, userId: string, type: TicketType, limit: number, message = LIMIT_TEXT): number {
  const rows = db.prepare('SELECT slot FROM support_tickets WHERE guild_id = ? AND user_id = ? AND type = ? AND slot IS NOT NULL').all(guildId, userId, type) as { slot: number }[];
  if (rows.length >= limit) throw new UserError(message);
  const used = new Set(rows.map((r) => r.slot));
  let slot = 1;
  while (used.has(slot)) slot++;
  return slot;
}

function nextNumber(db: Db, guildId: string): number {
  const row = db.prepare(`
    INSERT INTO support_counters (guild_id, last) VALUES (?, (SELECT COALESCE(MAX(number), 0) + 1 FROM support_tickets WHERE guild_id = ?))
    ON CONFLICT (guild_id) DO UPDATE SET last = last + 1 RETURNING last`).get(guildId, guildId) as { last: number };
  return row.last;
}

/** Takes a slot and a number before any Discord call, so a double click can only win once. */
export function reserveTicket(db: Db, input: NewTicket, now = Date.now()): Ticket {
  return db.transaction(() => {
    const recent = db.prepare('SELECT COUNT(*) AS n FROM support_tickets WHERE guild_id = ? AND user_id = ? AND opened_at > ?').get(input.guildId, input.userId, now - HOUR) as { n: number };
    const slot = freeSlot(db, input.guildId, input.userId, input.type, input.limit);
    if (recent.n >= MAX_OPENED_PER_HOUR) throw new UserError('You have opened several tickets in the last hour. Try again later.');
    return db.prepare(`
      INSERT INTO support_tickets (guild_id, number, type, user_id, user_name, status, slot, answers, opened_at, last_activity_at)
      VALUES (?, ?, ?, ?, ?, 'opening', ?, ?, ?, ?) RETURNING *`)
      .get(input.guildId, nextNumber(db, input.guildId), input.type, input.userId, input.userName, slot, JSON.stringify(input.answers), now, now) as Ticket;
  })();
}

export function dropReservation(db: Db, id: number): void {
  db.prepare("DELETE FROM support_tickets WHERE id = ? AND status = 'opening'").run(id);
}
export function activateTicket(db: Db, id: number, channelId: string): boolean {
  return db.prepare("UPDATE support_tickets SET status = 'open', channel_id = ? WHERE id = ? AND status = 'opening'").run(channelId, id).changes === 1;
}
/** A restart in the middle of opening leaves a reservation without a channel. */
export function dropStaleReservations(db: Db): number {
  return db.prepare("DELETE FROM support_tickets WHERE status = 'opening'").run().changes;
}

export function ticketById(db: Db, guildId: string, id: number): Ticket | undefined {
  return db.prepare('SELECT * FROM support_tickets WHERE guild_id = ? AND id = ?').get(guildId, id) as Ticket | undefined;
}
export function ticketByNumber(db: Db, guildId: string, number: number): Ticket | undefined {
  return db.prepare("SELECT * FROM support_tickets WHERE guild_id = ? AND number = ? AND status != 'opening'").get(guildId, number) as Ticket | undefined;
}
export function ticketByChannel(db: Db, guildId: string, channelId: string): Ticket | undefined {
  return db.prepare("SELECT * FROM support_tickets WHERE channel_id = ? AND guild_id = ? AND status IN ('open', 'closed')").get(channelId, guildId) as Ticket | undefined;
}
export function openTicketsOf(db: Db, guildId: string, userId: string): Ticket[] {
  return db.prepare("SELECT * FROM support_tickets WHERE guild_id = ? AND user_id = ? AND status = 'open'").all(guildId, userId) as Ticket[];
}
export function ticketsWithChannel(db: Db): Ticket[] {
  return db.prepare("SELECT * FROM support_tickets WHERE status IN ('open', 'closed')").all() as Ticket[];
}
export function idleTickets(db: Db, guildId: string, before: number, limit = 20): Ticket[] {
  return db.prepare("SELECT * FROM support_tickets WHERE status = 'open' AND guild_id = ? AND last_activity_at < ? ORDER BY last_activity_at LIMIT ?").all(guildId, before, limit) as Ticket[];
}
export function guildsWithOpenTickets(db: Db): string[] {
  return (db.prepare("SELECT DISTINCT guild_id FROM support_tickets WHERE status = 'open'").all() as { guild_id: string }[]).map((r) => r.guild_id);
}

/** Called for every message, so it reads through an index first and writes at most once a minute per ticket. */
export function touchTicket(db: Db, guildId: string, channelId: string, now = Date.now()): void {
  const row = db.prepare("SELECT id FROM support_tickets WHERE channel_id = ? AND guild_id = ? AND status = 'open' AND last_activity_at < ?").get(channelId, guildId, now - 60_000) as { id: number } | undefined;
  if (row) db.prepare('UPDATE support_tickets SET last_activity_at = ? WHERE id = ?').run(now, row.id);
}

export function wroteLater(db: Db, id: number, at: number): void {
  db.prepare("UPDATE support_tickets SET last_activity_at = ? WHERE id = ? AND status = 'open' AND last_activity_at < ?").run(at, id, at);
}

/** Each transition names the state it starts from; false means somebody else got there first. */
export function markClosed(db: Db, id: number, by: string | null, reason: string, now = Date.now()): boolean {
  return db.prepare("UPDATE support_tickets SET status = 'closed', slot = NULL, closed_at = ?, closed_by = ?, close_reason = ? WHERE id = ? AND status = 'open'").run(now, by, reason, id).changes === 1;
}
export function markReopened(db: Db, ticket: Ticket, limit: number, now = Date.now()): boolean {
  return db.transaction(() => {
    const slot = freeSlot(db, ticket.guild_id, ticket.user_id, ticket.type, limit, 'That member already has another open ticket of this type.');
    return db.prepare("UPDATE support_tickets SET status = 'open', slot = ?, closed_at = NULL, closed_by = NULL, close_reason = NULL, last_activity_at = ? WHERE id = ? AND status = 'closed'").run(slot, now, ticket.id).changes === 1;
  })();
}
/** Taken before the channel is deleted, so a reopen can't race it. */
export function markDeleted(db: Db, id: number): boolean {
  return db.prepare("UPDATE support_tickets SET status = 'deleted' WHERE id = ? AND status = 'closed'").run(id).changes === 1;
}
export function undoDeleted(db: Db, id: number): void {
  db.prepare("UPDATE support_tickets SET status = 'closed' WHERE id = ? AND status = 'deleted'").run(id);
}
/** The channel vanished outside our control. */
export function markGone(db: Db, id: number, now = Date.now()): boolean {
  return db.prepare("UPDATE support_tickets SET status = 'deleted', slot = NULL, closed_at = COALESCE(closed_at, ?), close_reason = COALESCE(close_reason, 'The channel was deleted') WHERE id = ? AND status != 'deleted'").run(now, id).changes === 1;
}

export function claimTicket(db: Db, id: number, userId: string): boolean {
  return db.prepare("UPDATE support_tickets SET claimed_by = ? WHERE id = ? AND status = 'open' AND claimed_by IS NULL").run(userId, id).changes === 1;
}
export function unclaimTicket(db: Db, id: number, claimedBy: string): boolean {
  return db.prepare("UPDATE support_tickets SET claimed_by = NULL WHERE id = ? AND status = 'open' AND claimed_by = ?").run(id, claimedBy).changes === 1;
}

export interface TicketFilter { types: readonly TicketType[]; userId?: string; status?: 'open' | 'closed'; text?: string }
export function searchTickets(db: Db, guildId: string, filter: TicketFilter, limit = 50): Ticket[] {
  if (!filter.types.length) return [];
  const where = ['guild_id = ?', `type IN (${filter.types.map(() => '?').join(', ')})`];
  const values: (string | number)[] = [guildId, ...filter.types];
  if (filter.userId) { where.push('user_id = ?'); values.push(filter.userId); }
  where.push(filter.status === 'open' ? "status = 'open'" : filter.status === 'closed' ? "status IN ('closed', 'deleted')" : "status != 'opening'");
  if (filter.text) {
    const like = `%${filter.text.replace(/[\\%_]/g, '\\$&')}%`;
    where.push("(user_name LIKE ? ESCAPE '\\' OR close_reason LIKE ? ESCAPE '\\' OR answers LIKE ? ESCAPE '\\')");
    values.push(like, like, like);
  }
  return db.prepare(`SELECT * FROM support_tickets WHERE ${where.join(' AND ')} ORDER BY number DESC LIMIT ?`).all(...values, limit) as Ticket[];
}

export interface TicketStats { total: number; open: number; lastWeek: number; avgCloseMs: number | null; byType: { type: TicketType; n: number }[]; byCloser: { userId: string; n: number }[] }
export function ticketStats(db: Db, guildId: string, now = Date.now()): TicketStats {
  const totals = db.prepare(`
    SELECT COUNT(*) AS total, COALESCE(SUM(status = 'open'), 0) AS open, COALESCE(SUM(opened_at > ?), 0) AS lastWeek, AVG(closed_at - opened_at) AS avgCloseMs
    FROM support_tickets WHERE guild_id = ? AND status != 'opening'`).get(now - 7 * 24 * HOUR, guildId) as Pick<TicketStats, 'total' | 'open' | 'lastWeek' | 'avgCloseMs'>;
  const byType = db.prepare("SELECT type, COUNT(*) AS n FROM support_tickets WHERE guild_id = ? AND status != 'opening' GROUP BY type ORDER BY n DESC").all(guildId) as TicketStats['byType'];
  const byCloser = db.prepare('SELECT closed_by AS userId, COUNT(*) AS n FROM support_tickets WHERE guild_id = ? AND closed_by IS NOT NULL GROUP BY closed_by ORDER BY n DESC LIMIT 5').all(guildId) as TicketStats['byCloser'];
  return { ...totals, byType, byCloser };
}

export function saveTranscript(db: Db, ticket: Ticket, data: string, messageCount: number, now = Date.now()): void {
  db.prepare('INSERT INTO support_transcripts (ticket_id, guild_id, data, message_count, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (ticket_id) DO UPDATE SET data = excluded.data, message_count = excluded.message_count, created_at = excluded.created_at')
    .run(ticket.id, ticket.guild_id, data, messageCount, now);
}
export function loadTranscript(db: Db, guildId: string, ticketId: number): { data: string; created_at: number } | undefined {
  return db.prepare('SELECT data, created_at FROM support_transcripts WHERE guild_id = ? AND ticket_id = ?').get(guildId, ticketId) as { data: string; created_at: number } | undefined;
}
export function guildsWithTranscripts(db: Db): string[] {
  return (db.prepare('SELECT DISTINCT guild_id FROM support_transcripts').all() as { guild_id: string }[]).map((r) => r.guild_id);
}
export function pruneTranscripts(db: Db, guildId: string, before: number): number {
  return db.prepare('DELETE FROM support_transcripts WHERE guild_id = ? AND created_at < ?').run(guildId, before).changes;
}
