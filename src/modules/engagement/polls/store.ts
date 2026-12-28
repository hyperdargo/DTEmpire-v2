import type { Db } from '../../../core/db.js';
import { parseReference } from '../util.js';

export interface Poll {
  id: number; guildId: string; channelId: string; messageId: string | null; authorId: string; question: string; options: string[];
  multiple: boolean; anonymous: boolean; status: 'open' | 'closed'; createdAt: number; endsAt: number | null; closedAt: number | null;
}
export type NewPoll = Pick<Poll, 'guildId' | 'channelId' | 'authorId' | 'question' | 'options' | 'multiple' | 'anonymous' | 'createdAt' | 'endsAt'>;
export interface Tally { counts: number[]; voters: number }
type Row = Omit<Poll, 'options' | 'multiple' | 'anonymous'> & { options: string; multiple: number; anonymous: number };

const COLUMNS = `id, guild_id AS guildId, channel_id AS channelId, message_id AS messageId, author_id AS authorId, question, options, multiple, anonymous, status,
  created_at AS createdAt, ends_at AS endsAt, closed_at AS closedAt`;
const toPoll = (row: Row | undefined): Poll | undefined => row && { ...row, options: JSON.parse(row.options) as string[], multiple: !!row.multiple, anonymous: !!row.anonymous };

export class PollStore {
  constructor(private readonly db: Db) {}

  create(input: NewPoll): number {
    return Number(this.db.prepare(`INSERT INTO engagement_polls (guild_id, channel_id, author_id, question, options, multiple, anonymous, created_at, ends_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(input.guildId, input.channelId, input.authorId, input.question, JSON.stringify(input.options), Number(input.multiple), Number(input.anonymous), input.createdAt, input.endsAt).lastInsertRowid);
  }
  setMessage(guildId: string, id: number, messageId: string): void { this.db.prepare('UPDATE engagement_polls SET message_id = ? WHERE id = ? AND guild_id = ?').run(messageId, id, guildId); }
  remove(guildId: string, id: number): void { this.db.prepare('DELETE FROM engagement_polls WHERE id = ? AND guild_id = ?').run(id, guildId); }
  get(guildId: string, id: number): Poll | undefined {
    return toPoll(this.db.prepare(`SELECT ${COLUMNS} FROM engagement_polls WHERE id = ? AND guild_id = ?`).get(id, guildId) as Row | undefined);
  }
  find(guildId: string, text: string): Poll | undefined {
    const ref = parseReference(text);
    if (!ref) return undefined;
    if ('id' in ref) return this.get(guildId, ref.id);
    return toPoll(this.db.prepare(`SELECT ${COLUMNS} FROM engagement_polls WHERE guild_id = ? AND message_id = ?`).get(guildId, ref.messageId) as Row | undefined);
  }
  recent(guildId: string, openOnly: boolean): Poll[] {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM engagement_polls WHERE guild_id = ? AND (? = 0 OR status = 'open') ORDER BY id DESC LIMIT 25`).all(guildId, Number(openOnly)) as Row[]).map((r) => toPoll(r)!);
  }
  countOpenBy(guildId: string, authorId: string): number { return (this.db.prepare("SELECT COUNT(*) AS n FROM engagement_polls WHERE guild_id = ? AND author_id = ? AND status = 'open'").get(guildId, authorId) as { n: number }).n; }
  countOpen(guildId: string): number { return (this.db.prepare("SELECT COUNT(*) AS n FROM engagement_polls WHERE guild_id = ? AND status = 'open'").get(guildId) as { n: number }).n; }

  /** Replaces a person's whole vote; an empty list takes it back. False when the poll is closed. */
  vote(guildId: string, id: number, userId: string, choices: readonly number[], now: number): boolean {
    return this.db.transaction(() => {
      const poll = this.get(guildId, id);
      if (poll?.status !== 'open' || (poll.endsAt !== null && poll.endsAt <= now)) return false;
      this.db.prepare('DELETE FROM engagement_poll_votes WHERE poll_id = ? AND user_id = ?').run(id, userId);
      const insert = this.db.prepare('INSERT INTO engagement_poll_votes (poll_id, user_id, option_index, voted_at) VALUES (?, ?, ?, ?)');
      for (const choice of poll.multiple ? choices : choices.slice(0, 1)) insert.run(id, userId, choice, now);
      return true;
    })();
  }
  choicesOf(id: number, userId: string): number[] {
    return (this.db.prepare('SELECT option_index AS i FROM engagement_poll_votes WHERE poll_id = ? AND user_id = ? ORDER BY option_index').all(id, userId) as { i: number }[]).map((r) => r.i);
  }
  tally(poll: Poll): Tally {
    const rows = this.db.prepare('SELECT option_index AS i, COUNT(*) AS n FROM engagement_poll_votes WHERE poll_id = ? GROUP BY option_index').all(poll.id) as { i: number; n: number }[];
    const byOption = new Map(rows.map((r) => [r.i, r.n]));
    const { n } = this.db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM engagement_poll_votes WHERE poll_id = ?').get(poll.id) as { n: number };
    return { counts: poll.options.map((_, i) => byOption.get(i) ?? 0), voters: n };
  }
  /** Names behind the votes. Never call this for an anonymous poll. */
  votersOf(id: number, option: number, limit: number): string[] {
    return (this.db.prepare('SELECT user_id FROM engagement_poll_votes WHERE poll_id = ? AND option_index = ? ORDER BY voted_at LIMIT ?').all(id, option, limit) as { user_id: string }[]).map((r) => r.user_id);
  }
  close(guildId: string, id: number, now: number): boolean {
    return this.db.prepare("UPDATE engagement_polls SET status = 'closed', closed_at = ? WHERE id = ? AND guild_id = ? AND status = 'open'").run(now, id, guildId).changes === 1;
  }
  prune(before: number): number { return this.db.prepare("DELETE FROM engagement_polls WHERE status = 'closed' AND closed_at < ?").run(before).changes; }
}
