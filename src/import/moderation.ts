import { TICKET_TYPES, type TicketType } from '../modules/support/types.js';
import type { ImportContext } from './context.js';
import { BAD_ID, DUPLICATE, KEPT, skip, type Skip } from './report.js';
import { NOBODY } from './saveSettings.js';
import { bool, entries, id, list, moment, owner, past, rec, text, type Rec } from './values.js';

const MAX_REASON = 1_000;
interface NewCase { guildId: string; userId: string; type: 'warn' | 'timeout'; moderatorId: string; reason: string; durationMs: number | null; expiresAt: number | null; active: boolean; createdAt: number }

function caseWriter(ctx: ImportContext): (input: NewCase) => void {
  // The counter can lag behind if cases exist without one; never hand out a used number.
  const next = ctx.db.prepare(`INSERT INTO moderation_counters (guild_id, last_number) VALUES (@g, (SELECT COALESCE(MAX(number), 0) + 1 FROM moderation_cases WHERE guild_id = @g))
    ON CONFLICT (guild_id) DO UPDATE SET last_number = last_number + 1 RETURNING last_number AS n`);
  const add = ctx.db.prepare('INSERT INTO moderation_cases (guild_id, number, type, user_id, moderator_id, reason, duration_ms, expires_at, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  return (c) => {
    const { n } = next.get({ g: c.guildId }) as { n: number };
    add.run(c.guildId, n, c.type, c.userId, c.moderatorId, c.reason, c.durationMs, c.expiresAt, Number(c.active), c.createdAt);
  };
}

export function importWarnings(ctx: ImportContext): void {
  const write = caseWriter(ctx);
  // Warnings of one person given in the same millisecond are real, so only rows from before this run count as known.
  const existing = new Set((ctx.db.prepare("SELECT guild_id AS g, user_id AS u, created_at AS t FROM moderation_cases WHERE type = 'warn'").all() as { g: string; u: string; t: number }[]).map((r) => `${r.g}/${r.u}/${r.t}`));
  const flat = entries(ctx.source.database.warnings).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map((w: unknown, i) => ({ key: `${key}[${i}]`, group: key, value: w })));
  const groups = new Map(flat.map((w) => [w.key, w.group]));
  const ordered = [...flat].sort((a, b) => (moment(rec(a.value).timestamp) ?? 0) - (moment(rec(b.value).timestamp) ?? 0));
  const seen = new Set<string>();
  ctx.each('warnings', ordered.map((w) => [w.key, w.value] as const), (key, r) => {
    const who = owner(groups.get(key) ?? key, r, 'guild-user');
    if (!who) return skip(BAD_ID);
    const createdAt = past(r.timestamp, ctx.now);
    const same = `${who.guildId}/${who.userId}/${createdAt}`;
    if (existing.has(same)) return skip(KEPT);
    const mark = `${same}/${String(r.id)}/${String(r.reason)}`;
    if (seen.has(mark)) return skip(DUPLICATE);
    seen.add(mark);
    const active = bool(r.active) === true; // v2 only counted warnings marked active
    write({ ...who, type: 'warn', moderatorId: id(r.moderatorId) ?? NOBODY, reason: text(r.reason, MAX_REASON) ?? 'No reason given', durationMs: null, expiresAt: null, active, createdAt });
    return undefined;
  });
}

/** v2 muted with Discord's own timeout, so Discord ends it. Only the record is carried over. */
export function importMutes(ctx: ImportContext): void {
  const write = caseWriter(ctx);
  const running = ctx.db.prepare("SELECT 1 FROM moderation_cases WHERE guild_id = ? AND user_id = ? AND type = 'timeout' AND active = 1 AND expires_at > ?");
  ctx.each('mutes', entries(ctx.source.database.mutes), (key, r) => {
    const who = owner(key, r, 'guild-user');
    if (!who) return skip(BAD_ID);
    const until = moment(r.unmuteTime);
    if (bool(r.active) !== true || until === null || until <= ctx.now) return skip('already over');
    if (running.get(who.guildId, who.userId, ctx.now)) return skip(KEPT);
    const createdAt = past(r.createdAt, ctx.now);
    write({ ...who, type: 'timeout', moderatorId: id(r.moderatorId) ?? NOBODY, reason: text(r.reason, MAX_REASON) ?? 'No reason given', durationMs: until - createdAt, expiresAt: until, active: true, createdAt });
    ctx.report.review('Running mute, recorded as a timeout. v2 did not notice mutes that were lifted by hand', `${who.guildId}/${who.userId}`);
    return undefined;
  });
}

export function ticketType(raw: unknown): TicketType | null {
  const name = (text(raw, 60) ?? '').toLowerCase();
  if ((TICKET_TYPES as readonly string[]).includes(name)) return name as TicketType;
  if (name.includes('bug')) return 'bug';
  if (name.includes('staff')) return 'staff';
  if (name.includes('report')) return 'reports';
  return name.includes('support') ? 'support' : null;
}

interface Ticket { guildId: string; userId: string; userName: string; type: TicketType; channelId: string | null; open: boolean; reason: string | null; openedAt: number; lastAt: number; closedAt: number | null; closedBy: string | null; closeReason: string | null }

function readTicket(ctx: ImportContext, r: Rec): Ticket | Skip {
  const guildId = id(r.guild_id) ?? id(r.guildId), userId = id(r.user_id) ?? id(r.userId);
  if (!guildId) return skip('no valid server id');
  const type = ticketType(r.type ?? r.ticketType);
  if (!type) ctx.report.review('Ticket of an unknown type, imported as a support ticket', `${guildId}: ${text(r.type ?? r.ticketType, 60) ?? 'no type'}`);
  const channelId = id(r.channel_id) ?? id(r.channelId);
  const open = r.status === 'open' && channelId !== null && userId !== null;
  const closed = open ? null : moment(r.closed_at) ?? moment(r.closedAt) ?? moment(r.logged_at) ?? moment(r.updated_at) ?? ctx.now;
  const openedAt = past(r.created_at, ctx.now, Math.min(closed ?? ctx.now, ctx.now));
  return {
    guildId, userId: userId ?? NOBODY, userName: text(r.user_name ?? r.userTag, 100) ?? 'Unknown', type: type ?? 'support', channelId, open, reason: text(r.status === undefined ? null : r.reason, 1_000),
    openedAt, lastAt: open ? past(r.updated_at, ctx.now) : Math.min(closed!, ctx.now), closedAt: closed === null ? null : Math.min(closed, ctx.now), closedBy: id(r.closed_by) ?? id(r.closedBy),
    closeReason: text(r.close_reason ?? (r.status === undefined ? r.reason : null), 500),
  };
}

export function importTickets(ctx: ImportContext): void {
  const { database } = ctx.source;
  const logs = Object.entries(rec(database.ticketLogs)).flatMap(([guildId, rows]) => list(rows).map((r, i) => [`${guildId} log[${i}]`, rec(r) === r ? { guild_id: id(guildId) ?? undefined, ...rec(r) } : r] as const));
  const nextNumber = ctx.db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM support_tickets WHERE guild_id = ?');
  const slots = ctx.db.prepare('SELECT slot FROM support_tickets WHERE guild_id = ? AND user_id = ? AND type = ? AND slot IS NOT NULL');
  const channelUsed = ctx.db.prepare('SELECT 1 FROM support_tickets WHERE channel_id = ?');
  const add = ctx.db.prepare(`INSERT INTO support_tickets (guild_id, number, type, user_id, user_name, channel_id, status, slot, answers, opened_at, last_activity_at, closed_at, closed_by, close_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const same = new Set((ctx.db.prepare('SELECT guild_id AS g, user_id AS u, type AS t, closed_at AS c FROM support_tickets WHERE closed_at IS NOT NULL').all() as { g: string; u: string; t: string; c: number }[]).map((r) => `${r.g}/${r.u}/${r.t}/${r.c}`));
  const at = (r: unknown) => moment(rec(r).created_at) ?? moment(rec(r).closedAt) ?? moment(rec(r).logged_at) ?? 0;
  const oldestFirst = <T extends readonly [string, unknown]>(rows: T[]): T[] => [...rows].sort((a, b) => at(a[1]) - at(b[1]));

  const save = (_key: string, r: Rec): Skip | undefined => {
    const t = readTicket(ctx, r);
    if ('skip' in t) return t;
    if (t.channelId && channelUsed.get(t.channelId)) return skip('this ticket is already there');
    const mark = `${t.guildId}/${t.userId}/${t.type}/${t.closedAt}`;
    if (!t.open && !t.channelId && same.has(mark)) return skip('this ticket is already there');
    const used = new Set((slots.all(t.guildId, t.userId, t.type) as { slot: number }[]).map((s) => s.slot));
    let slot = 1;
    while (used.has(slot)) slot++;
    const { n } = nextNumber.get(t.guildId) as { n: number };
    add.run(t.guildId, n, t.type, t.userId, t.userName, t.channelId, t.open ? 'open' : 'deleted', t.open ? slot : null, JSON.stringify(t.reason ? [{ question: 'Reason', answer: t.reason }] : []), t.openedAt, t.lastAt, t.closedAt, t.closedBy, t.closeReason);
    if (t.open) ctx.report.review('Open ticket: its old close button no longer works, staff can use the ticket commands', `${t.guildId}: channel ${t.channelId}`);
    if (r.transcript_data || list(r.messages).length) ctx.report.notImported('ticket transcripts (v2 used another format)', `${t.guildId} ticket ${n}`);
    return undefined;
  };
  ctx.each('tickets', oldestFirst(Object.entries(rec(database.tickets))), save);
  ctx.each('ticket log', oldestFirst(logs), save);
  // Left alone when there is none: v3 then starts after the highest number by itself.
  ctx.db.prepare('UPDATE support_counters SET last = MAX(last, (SELECT COALESCE(MAX(number), 0) FROM support_tickets t WHERE t.guild_id = support_counters.guild_id))').run();
}
