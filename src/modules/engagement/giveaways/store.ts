import type { Db } from '../../../core/db.js';
import { parseReference } from '../util.js';

export interface Giveaway {
  id: number; guildId: string; channelId: string; messageId: string | null; hostId: string; prize: string; winners: number;
  requiredRoleId: string | null; minLevel: number; status: 'active' | 'ended' | 'cancelled'; announced: number; createdAt: number; endsAt: number; endedAt: number | null;
}
export type NewGiveaway = Pick<Giveaway, 'guildId' | 'channelId' | 'hostId' | 'prize' | 'winners' | 'requiredRoleId' | 'minLevel' | 'createdAt' | 'endsAt'>;

const COLUMNS = `id, guild_id AS guildId, channel_id AS channelId, message_id AS messageId, host_id AS hostId, prize, winners, required_role_id AS requiredRoleId,
  min_level AS minLevel, status, announced, created_at AS createdAt, ends_at AS endsAt, ended_at AS endedAt`;

export class GiveawayStore {
  constructor(private readonly db: Db) {}

  create(input: NewGiveaway): number {
    return Number(this.db.prepare(`INSERT INTO engagement_giveaways (guild_id, channel_id, host_id, prize, winners, required_role_id, min_level, created_at, ends_at)
      VALUES (@guildId, @channelId, @hostId, @prize, @winners, @requiredRoleId, @minLevel, @createdAt, @endsAt)`).run(input).lastInsertRowid);
  }
  setMessage(guildId: string, id: number, messageId: string): void {
    this.db.prepare('UPDATE engagement_giveaways SET message_id = ? WHERE id = ? AND guild_id = ?').run(messageId, id, guildId);
  }
  remove(guildId: string, id: number): void { this.db.prepare('DELETE FROM engagement_giveaways WHERE id = ? AND guild_id = ?').run(id, guildId); }

  get(guildId: string, id: number): Giveaway | undefined {
    return this.db.prepare(`SELECT ${COLUMNS} FROM engagement_giveaways WHERE id = ? AND guild_id = ?`).get(id, guildId) as Giveaway | undefined;
  }
  /** By number, message id or message link. */
  find(guildId: string, text: string): Giveaway | undefined {
    const ref = parseReference(text);
    if (!ref) return undefined;
    if ('id' in ref) return this.get(guildId, ref.id);
    return this.db.prepare(`SELECT ${COLUMNS} FROM engagement_giveaways WHERE guild_id = ? AND message_id = ?`).get(guildId, ref.messageId) as Giveaway | undefined;
  }
  list(guildId: string, status: Giveaway['status'], limit = 25): Giveaway[] {
    const order = status === 'active' ? 'ends_at' : 'ends_at DESC';
    return this.db.prepare(`SELECT ${COLUMNS} FROM engagement_giveaways WHERE guild_id = ? AND status = ? ORDER BY ${order} LIMIT ?`).all(guildId, status, limit) as Giveaway[];
  }
  allActive(): Giveaway[] { return this.db.prepare(`SELECT ${COLUMNS} FROM engagement_giveaways WHERE status = 'active' ORDER BY ends_at`).all() as Giveaway[]; }

  /** Enters or leaves in one step. Null when the giveaway is no longer open. */
  toggleEntry(guildId: string, id: number, userId: string, now: number): 'entered' | 'left' | null {
    return this.db.transaction(() => {
      const giveaway = this.get(guildId, id);
      if (giveaway?.status !== 'active' || giveaway.endsAt <= now) return null;
      if (this.db.prepare('DELETE FROM engagement_giveaway_entries WHERE giveaway_id = ? AND user_id = ?').run(id, userId).changes) return 'left';
      this.db.prepare('INSERT INTO engagement_giveaway_entries (giveaway_id, user_id, entered_at) VALUES (?, ?, ?)').run(id, userId, now);
      return 'entered';
    })();
  }
  hasEntry(id: number, userId: string): boolean { return !!this.db.prepare('SELECT 1 FROM engagement_giveaway_entries WHERE giveaway_id = ? AND user_id = ?').get(id, userId); }
  countEntries(id: number): number { return (this.db.prepare('SELECT COUNT(*) AS n FROM engagement_giveaway_entries WHERE giveaway_id = ?').get(id) as { n: number }).n; }
  entrants(id: number): string[] { return (this.db.prepare('SELECT user_id FROM engagement_giveaway_entries WHERE giveaway_id = ?').all(id) as { user_id: string }[]).map((r) => r.user_id); }
  winners(id: number): string[] { return (this.db.prepare('SELECT user_id FROM engagement_giveaway_winners WHERE giveaway_id = ? ORDER BY drawn_at, user_id').all(id) as { user_id: string }[]).map((r) => r.user_id); }

  /** Moves active -> ended and stores the winners, all or nothing. False when someone else already finished or cancelled it. */
  finish(guildId: string, id: number, winners: readonly string[], now: number): boolean {
    return this.db.transaction(() => {
      const { changes } = this.db.prepare("UPDATE engagement_giveaways SET status = 'ended', ended_at = ? WHERE id = ? AND guild_id = ? AND status = 'active'").run(now, id, guildId);
      if (changes !== 1) return false;
      this.addWinners(id, winners, now);
      return true;
    })();
  }
  cancel(guildId: string, id: number, now: number): boolean {
    return this.db.prepare("UPDATE engagement_giveaways SET status = 'cancelled', ended_at = ? WHERE id = ? AND guild_id = ? AND status = 'active'").run(now, id, guildId).changes === 1;
  }
  /** Only the caller that gets true may post the result. */
  claimAnnouncement(id: number): boolean {
    return this.db.prepare("UPDATE engagement_giveaways SET announced = 1 WHERE id = ? AND status = 'ended' AND announced = 0").run(id).changes === 1;
  }
  releaseAnnouncement(id: number): void { this.db.prepare('UPDATE engagement_giveaways SET announced = 0 WHERE id = ?').run(id); }

  /** Records rerolled winners; false when one of them has already won, i.e. two rerolls ran at once. */
  addReroll(id: number, winners: readonly string[], now: number): boolean {
    return this.db.transaction(() => {
      const existing = new Set(this.winners(id));
      if (winners.some((w) => existing.has(w))) return false;
      this.addWinners(id, winners, now);
      return true;
    })();
  }
  private addWinners(id: number, winners: readonly string[], now: number): void {
    const insert = this.db.prepare('INSERT INTO engagement_giveaway_winners (giveaway_id, user_id, drawn_at) VALUES (?, ?, ?)');
    for (const winner of winners) insert.run(id, winner, now);
  }
  /** Finished giveaways can be rerolled for 90 days, then their entries are deleted. */
  prune(before: number): number { return this.db.prepare("DELETE FROM engagement_giveaways WHERE status <> 'active' AND ended_at < ?").run(before).changes; }
}
