import type { Db } from '../../../core/db.js';

export interface Room { channelId: string; guildId: string; ownerId: string; locked: boolean; hidden: boolean; createdAt: number }
interface Row { channel_id: string; guild_id: string; owner_id: string; locked: number; hidden: number; created_at: number }
const toRoom = (row: Row): Room => ({ channelId: row.channel_id, guildId: row.guild_id, ownerId: row.owner_id, locked: row.locked === 1, hidden: row.hidden === 1, createdAt: row.created_at });
const one = (row: unknown) => (row ? toRoom(row as Row) : undefined);

export const roomByChannel = (db: Db, guildId: string, channelId: string): Room | undefined => one(db.prepare('SELECT * FROM community_autorooms WHERE guild_id = ? AND channel_id = ?').get(guildId, channelId));
export const roomByOwner = (db: Db, guildId: string, ownerId: string): Room | undefined => one(db.prepare('SELECT * FROM community_autorooms WHERE guild_id = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 1').get(guildId, ownerId));
export const roomsOf = (db: Db, guildId: string): Room[] => (db.prepare('SELECT * FROM community_autorooms WHERE guild_id = ? ORDER BY created_at').all(guildId) as Row[]).map(toRoom);
export const allRooms = (db: Db): Room[] => (db.prepare('SELECT * FROM community_autorooms').all() as Row[]).map(toRoom);

export function insertRoom(db: Db, room: Room): void {
  db.prepare('INSERT INTO community_autorooms (channel_id, guild_id, owner_id, locked, hidden, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(room.channelId, room.guildId, room.ownerId, Number(room.locked), Number(room.hidden), room.createdAt);
}
export const deleteRoom = (db: Db, guildId: string, channelId: string): boolean => db.prepare('DELETE FROM community_autorooms WHERE guild_id = ? AND channel_id = ?').run(guildId, channelId).changes > 0;
/** Only succeeds while `from` still owns the room, so of two claims one wins. */
export const changeOwner = (db: Db, room: Room, to: string): boolean =>
  db.prepare('UPDATE community_autorooms SET owner_id = ? WHERE guild_id = ? AND channel_id = ? AND owner_id = ?').run(to, room.guildId, room.channelId, room.ownerId).changes > 0;
export function saveFlags(db: Db, room: Room): void {
  db.prepare('UPDATE community_autorooms SET locked = ?, hidden = ? WHERE guild_id = ? AND channel_id = ?').run(Number(room.locked), Number(room.hidden), room.guildId, room.channelId);
}
