import type { Db } from '../../../core/db.js';

export type SuggestionStatus = 'pending' | 'approved' | 'denied';
export interface Suggestion {
  guildId: string; number: number; channelId: string; messageId: string | null; authorId: string; content: string; status: SuggestionStatus;
  reviewerId: string | null; reason: string | null; createdAt: number; reviewedAt: number | null;
}
const COLUMNS = `guild_id AS guildId, number, channel_id AS channelId, message_id AS messageId, author_id AS authorId, content, status, reviewer_id AS reviewerId, reason,
  created_at AS createdAt, reviewed_at AS reviewedAt`;

export class SuggestionStore {
  constructor(private readonly db: Db) {}

  create(input: Pick<Suggestion, 'guildId' | 'channelId' | 'authorId' | 'content' | 'createdAt'>): Suggestion {
    return this.db.transaction(() => {
      const { n } = this.db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM engagement_suggestions WHERE guild_id = ?').get(input.guildId) as { n: number };
      this.db.prepare('INSERT INTO engagement_suggestions (guild_id, number, channel_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(input.guildId, n, input.channelId, input.authorId, input.content, input.createdAt);
      return this.get(input.guildId, n)!;
    })();
  }
  get(guildId: string, number: number): Suggestion | undefined {
    return this.db.prepare(`SELECT ${COLUMNS} FROM engagement_suggestions WHERE guild_id = ? AND number = ?`).get(guildId, number) as Suggestion | undefined;
  }
  countPending(guildId: string, authorId: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM engagement_suggestions WHERE guild_id = ? AND author_id = ? AND status = 'pending'").get(guildId, authorId) as { n: number }).n;
  }
  /** Forgets old reviewed ones. The newest number of a server stays, because the next number is counted from it. */
  prune(before: number): number {
    return this.db.prepare(`DELETE FROM engagement_suggestions WHERE status <> 'pending' AND COALESCE(reviewed_at, created_at) < ?
      AND number < (SELECT MAX(number) FROM engagement_suggestions s WHERE s.guild_id = engagement_suggestions.guild_id)`).run(before).changes;
  }
  setMessage(guildId: string, number: number, messageId: string): void { this.db.prepare('UPDATE engagement_suggestions SET message_id = ? WHERE guild_id = ? AND number = ?').run(messageId, guildId, number); }
  remove(guildId: string, number: number): void { this.db.prepare('DELETE FROM engagement_suggestions WHERE guild_id = ? AND number = ?').run(guildId, number); }

  /** One vote per person: voting again switches it, repeating the same vote takes it back. Null once reviewed. */
  vote(guildId: string, number: number, userId: string, vote: 1 | -1): 'saved' | 'removed' | null {
    return this.db.transaction(() => {
      if (this.get(guildId, number)?.status !== 'pending') return null;
      if (this.db.prepare('DELETE FROM engagement_suggestion_votes WHERE guild_id = ? AND number = ? AND user_id = ? AND vote = ?').run(guildId, number, userId, vote).changes) return 'removed';
      this.db.prepare('INSERT INTO engagement_suggestion_votes (guild_id, number, user_id, vote) VALUES (?, ?, ?, ?) ON CONFLICT (guild_id, number, user_id) DO UPDATE SET vote = excluded.vote').run(guildId, number, userId, vote);
      return 'saved';
    })();
  }
  votes(guildId: string, number: number): { up: number; down: number } {
    return this.db.prepare('SELECT COALESCE(SUM(vote = 1), 0) AS up, COALESCE(SUM(vote = -1), 0) AS down FROM engagement_suggestion_votes WHERE guild_id = ? AND number = ?').get(guildId, number) as { up: number; down: number };
  }
  /** Staff can change their mind, so this also works on a reviewed suggestion. */
  review(guildId: string, number: number, status: 'approved' | 'denied', reviewerId: string, reason: string | null, now: number): boolean {
    return this.db.prepare('UPDATE engagement_suggestions SET status = ?, reviewer_id = ?, reason = ?, reviewed_at = ? WHERE guild_id = ? AND number = ?').run(status, reviewerId, reason, now, guildId, number).changes === 1;
  }
}
