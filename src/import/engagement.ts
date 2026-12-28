import { MAX_LEVEL, MAX_XP, levelForXp, xpForLevel } from '../modules/engagement/leveling/maths.js';
import type { ImportContext } from './context.js';
import { BAD_ID, DUPLICATE, KEPT, skip, type Skip } from './report.js';
import { NOBODY } from './saveSettings.js';
import { bool, entries, id, int, list, moment, num, owner, past, rec, text, type Rec } from './values.js';

const DAY = 86_400_000;
const MINUTE = 60_000;

export function importLevels(ctx: ImportContext): void {
  const add = ctx.db.prepare('INSERT INTO engagement_levels (guild_id, user_id, xp, messages, voice_minutes, last_message_at) VALUES (?, ?, ?, ?, ?, ?)');
  const seen = new Set<string>();
  ctx.each('levels', entries(ctx.source.database.userEconomy), (key, r) => {
    const who = owner(key, r, 'user-guild');
    const level = int(r.level, 1, 1, MAX_LEVEL);
    const sample = who ? `${who.guildId}/${who.userId}` : key;
    const voice = int(num(r.voice_time) === null ? 0 : num(r.voice_time)! / MINUTE);
    let out: Skip | undefined;
    if (!who) out = skip(BAD_ID);
    else if (seen.has(sample)) out = skip(DUPLICATE);
    else if (level === 1 && !(num(r.xp) ?? 0) && !int(r.messages) && !voice) out = skip('no XP or activity, nothing to carry over');
    else out = ctx.claim('engagement_levels', { guild_id: who.guildId, user_id: who.userId }, { name: 'xp', column: 'xp' });
    if (out || !who) { ctx.leaveOut('xp', out?.skip ?? BAD_ID, r.xp, key); return out; }
    seen.add(sample);
    const xp = ctx.amount('xp', r.xp ?? 0, MAX_XP, sample);
    const needed = levelForXp(xp) < level ? xpForLevel(level) : xp;
    if (needed !== xp) ctx.report.adjust('xp', 'raised to keep a stored level that was higher than the XP gives', BigInt(needed - xp), sample);
    add.run(who.guildId, who.userId, needed, int(r.messages), voice, past(r.last_message_xp, ctx.now, 0));
    return undefined;
  });
}

function isDate(day: number, month: number): boolean {
  const date = new Date(Date.UTC(2024, month - 1, day)); // 2024 has a 29 February
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function importBirthdays(ctx: ImportContext): void {
  const add = ctx.db.prepare('INSERT INTO engagement_birthdays (guild_id, user_id, day, month, year, show_age, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const seen = new Set<string>();
  ctx.each('birthdays', entries(ctx.source.database.birthdays), (key, r) => {
    const who = owner(key, r, 'user-guild');
    if (!who) return skip(BAD_ID);
    if (seen.has(`${who.guildId}/${who.userId}`)) return skip(DUPLICATE);
    const day = int(r.day), month = int(r.month);
    if (!isDate(day, month)) return skip('not a real date');
    const out = ctx.claim('engagement_birthdays', { guild_id: who.guildId, user_id: who.userId });
    if (out) return out;
    seen.add(`${who.guildId}/${who.userId}`);
    const year = int(r.year);
    const known = year >= 1900 && year <= new Date(ctx.now).getUTCFullYear();
    add.run(who.guildId, who.userId, day, month, known ? year : null, Number(known && bool(r.showYear) === true), past(r.setAt, ctx.now));
    return undefined;
  });
}

/** True when v3 already holds the row for this Discord message. */
const known = (ctx: ImportContext, table: string, guildId: string, messageId: string | null): boolean =>
  messageId !== null && ctx.db.prepare(`SELECT 1 FROM ${table} WHERE guild_id = ? AND message_id = ?`).get(guildId, messageId) !== undefined;
const STALE = 7 * DAY;

export function importGiveaways(ctx: ImportContext): void {
  const add = ctx.db.prepare(`INSERT INTO engagement_giveaways (guild_id, channel_id, message_id, host_id, prize, winners, status, announced, created_at, ends_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const enter = ctx.db.prepare('INSERT OR IGNORE INTO engagement_giveaway_entries (giveaway_id, user_id, entered_at) VALUES (?, ?, ?)');
  const shortcuts = Object.entries(rec(ctx.source.database.giveaways));
  // v2 stored a second key, message id -> giveaway id, next to every giveaway.
  ctx.each('giveaways', shortcuts.filter(([, v]) => typeof v !== 'string' && typeof v !== 'number'), (key, r) => {
    const guildId = id(r.guildId), channelId = id(r.channelId), messageId = id(r.messageId);
    if (!guildId || !channelId) return skip('no valid server or channel id');
    const ends = moment(r.endTime ?? r.end_time ?? r.endsAt);
    if (ends === null) return skip('no end time');
    if (known(ctx, 'engagement_giveaways', guildId, messageId)) return skip(KEPT);
    const done = bool(r.ended) === true;
    // v2 forgot running giveaways on every restart. Drawing one from months ago would surprise everybody.
    const stale = !done && ends < ctx.now - STALE;
    if (stale) ctx.report.review('Giveaway that v2 never finished, more than a week overdue. Imported as ended without winners', `${guildId}: ${text(r.prize, 60) ?? key}`);
    else if (!done && ends < ctx.now) ctx.report.review('Giveaway that ended while the bot was off. Winners are drawn when v3 starts', `${guildId}: ${text(r.prize, 60) ?? key}`);
    const over = done || stale;
    const winners = int(r.winners, 1, 1, 50);
    const created = past(r.createdAt ?? r.created_at, ctx.now, Math.min(ends, ctx.now));
    const { lastInsertRowid } = add.run(guildId, channelId, messageId, id(r.hostId) ?? NOBODY, text(r.prize, 200) ?? 'Prize', winners, over ? 'ended' : 'active', Number(over), created, ends, over ? Math.min(ends, ctx.now) : null);
    const people = [...list(r.entries), ...list(r.participants)];
    const valid = new Set(people.map(id).filter((v) => v !== null));
    for (const userId of valid) enter.run(lastInsertRowid, userId, created);
    ctx.report.note('giveaway entries imported', undefined, valid.size);
    ctx.report.note('giveaway entries left out (repeated or without a valid user id)', key, people.length - valid.size);
    if (done) ctx.report.notImported('winners of finished giveaways (v2 never stored them)', key);
    return undefined;
  });
}

const POLL_LIFE = DAY;

/** v2 kept a count per option and a list of voters, not who chose what. */
function spreadVotes(votes: Rec, voters: readonly string[], options: number): { userId: string; option: number }[] {
  const order = Array.from({ length: options }, (_, i) => Array<number>(Math.min(voters.length, int(votes[i]))).fill(i)).flat();
  return voters.slice(0, order.length).map((userId, i) => ({ userId, option: order[i]! }));
}

export function importPolls(ctx: ImportContext): void {
  const add = ctx.db.prepare('INSERT INTO engagement_polls (guild_id, channel_id, message_id, author_id, question, options, multiple, anonymous, status, created_at, ends_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?)');
  const vote = ctx.db.prepare('INSERT INTO engagement_poll_votes (poll_id, user_id, option_index, voted_at) VALUES (?, ?, ?, ?)');
  const job = ctx.db.prepare("INSERT INTO jobs (type, guild_id, unique_key, payload, run_at) VALUES ('engagement.poll-end', ?, ?, ?, ?)");
  ctx.each('polls', Object.entries(rec(ctx.source.database.polls)), (key, r) => {
    const guildId = id(r.guildId), channelId = id(r.channelId), messageId = id(r.messageId);
    if (!guildId || !channelId) return skip('no valid server or channel id');
    const options = list(r.options).map((o) => text(o, 100) ?? '-');
    const question = text(r.question, 250);
    if (!question || options.length < 2) return skip('no question or fewer than two options');
    if (known(ctx, 'engagement_polls', guildId, messageId)) return skip(KEPT);
    const created = past(r.createdAt, ctx.now);
    const ends = created + POLL_LIFE;
    const open = ends > ctx.now;
    const pollId = Number(add.run(guildId, channelId, messageId, id(r.createdBy) ?? NOBODY, question, JSON.stringify(options), open ? 'open' : 'closed', created, ends, open ? null : ends).lastInsertRowid);
    const voters = [...new Set(list(r.voters).map(id).filter((v) => v !== null))];
    const spread = spreadVotes(rec(r.votes), voters, options.length);
    for (const v of spread) vote.run(pollId, v.userId, v.option, created);
    const counted = options.reduce((n, _, i) => n + int(rec(r.votes)[i]), 0);
    ctx.report.note('poll votes imported (counts are exact, but v2 did not store who chose what, so imported polls are anonymous)', undefined, spread.length);
    if (counted > spread.length) ctx.report.notImported('poll votes whose voter v2 did not store', key, counted - spread.length);
    if (open) {
      job.run(guildId, `engagement.poll:${pollId}`, JSON.stringify({ id: pollId }), ends);
      ctx.report.review('Open poll: its old buttons no longer work, results are posted when it ends', `${guildId}: ${question.slice(0, 60)}`);
    }
    return undefined;
  });
}

const STATUS: Readonly<Record<string, string>> = { pending: 'pending', approved: 'approved', denied: 'denied' };

export function importSuggestions(ctx: ImportContext): void {
  const next = ctx.db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM engagement_suggestions WHERE guild_id = ?');
  const add = ctx.db.prepare('INSERT INTO engagement_suggestions (guild_id, number, channel_id, message_id, author_id, content, status, reviewer_id, created_at, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const vote = ctx.db.prepare('INSERT OR IGNORE INTO engagement_suggestion_votes (guild_id, number, user_id, vote) VALUES (?, ?, ?, ?)');
  const oldestFirst = Object.entries(rec(ctx.source.database.suggestions)).sort(([, a], [, b]) => (moment(rec(a).createdAt) ?? 0) - (moment(rec(b).createdAt) ?? 0));
  ctx.each('suggestions', oldestFirst, (key, r) => {
    const guildId = id(r.guildId), channelId = id(r.channelId), messageId = id(r.messageId);
    const content = text(r.suggestion, 1_000);
    if (!guildId || !channelId) return skip('no valid server or channel id');
    if (!content) return skip('no text');
    if (known(ctx, 'engagement_suggestions', guildId, messageId)) return skip(KEPT);
    const old = text(r.status, 20) ?? 'pending';
    if (!STATUS[old]) ctx.report.review('Suggestion with a status v3 does not have, imported as pending', `${guildId}: ${key} was ${old}`);
    const status = STATUS[old] ?? 'pending';
    const { n } = next.get(guildId) as { n: number };
    const reviewed = status !== 'pending';
    add.run(guildId, n, channelId, messageId, id(r.userId) ?? NOBODY, content, status, reviewed ? id(r.reviewedBy) : null, past(r.createdAt, ctx.now), reviewed ? moment(r.reviewedAt) : null);
    for (const [voters, value] of [[r.upvotes, 1], [r.downvotes, -1]] as const) for (const userId of list(voters).map(id)) if (userId) vote.run(guildId, n, userId, value);
    ctx.report.note('suggestions get new numbers, because v2 counted per person', undefined);
    if (!reviewed) ctx.report.review('Pending suggestion: the old vote buttons stay dead until staff review it', `${guildId}: number ${n}`);
    return undefined;
  });
}
