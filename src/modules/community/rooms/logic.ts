import { OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import { fillTemplate, truncate } from '../../../core/text.js';
import type { Room } from './store.js';

export const ROOM_ACTIONS = ['rename', 'limit', 'lock', 'hide', 'kick', 'transfer', 'claim'] as const;
export type RoomAction = (typeof ROOM_ACTIONS)[number];
export const isRoomAction = (value: string | undefined): value is RoomAction => (ROOM_ACTIONS as readonly string[]).includes(value ?? '');

/** Why this user may not do that, or null when they may. Checked again on every click. */
export function roomDenial(room: Room | undefined, action: RoomAction, userId: string, occupants: ReadonlySet<string>): string | null {
  if (!room) return 'This is not a personal room any more.';
  if (action === 'claim') {
    if (room.ownerId === userId) return 'You already own this room.';
    if (!occupants.has(userId)) return 'Join the room first.';
    return occupants.has(room.ownerId) ? 'The owner is still here.' : null;
  }
  return room.ownerId === userId ? null : 'Only the owner of this room can do that.';
}

/** Null when nothing readable is left. */
export function cleanRoomName(input: string): string | null {
  const name = truncate(input.replace(/[\p{Cc}\u200b-\u200f\u202a-\u202e\u2060-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim(), 100);
  return name || null;
}
export function roomName(template: string, username: string, count: number): string {
  const owner = cleanRoomName(username);
  if (!owner) return `Room ${count}`;
  return cleanRoomName(fillTemplate(template, { username: owner, user: owner, count })) ?? `Room ${count}`;
}
export const containsBlocked = (name: string, words: readonly string[]): boolean => words.some((word) => word.trim() !== '' && name.toLowerCase().includes(word.trim().toLowerCase()));

export interface Overwrite { id: string; type: OverwriteType; allow: bigint; deny: bigint }
export interface AccessInput {
  /** Overrides of the category, the starting point for every room. */
  base: readonly Overwrite[];
  room: Pick<Room, 'ownerId' | 'locked' | 'hidden'>;
  everyoneId: string;
  botId: string;
  /** People in the room keep access when it is locked or hidden. */
  occupants: readonly string[];
  blocked: readonly string[];
  /** Discord rejects overrides for permissions the bot does not hold. */
  botPermissions: bigint;
}
const BOT_ALLOW = P.ViewChannel | P.Connect | P.ManageChannels | P.MoveMembers | P.SendMessages | P.EmbedLinks;
const GUEST_ALLOW = P.ViewChannel | P.Connect;

export function roomOverwrites(input: AccessInput): Overwrite[] {
  const { room, everyoneId, botId } = input;
  const restricted = (room.locked ? P.Connect : 0n) | (room.hidden ? P.ViewChannel : 0n);
  const result = new Map(input.base.map((o) => [o.id, { ...o, allow: o.allow & ~restricted }]));
  const put = (id: string, type: OverwriteType, allow: bigint, deny: bigint) => {
    const old = result.get(id);
    result.set(id, { id, type, allow: ((old?.allow ?? 0n) & ~deny) | allow, deny: ((old?.deny ?? 0n) & ~allow) | deny });
  };
  if (restricted) {
    put(everyoneId, OverwriteType.Role, 0n, restricted);
    for (const id of input.occupants) put(id, OverwriteType.Member, GUEST_ALLOW, 0n);
  }
  for (const id of input.blocked) if (id !== room.ownerId) put(id, OverwriteType.Member, 0n, P.Connect);
  put(room.ownerId, OverwriteType.Member, GUEST_ALLOW | P.Speak | P.Stream, 0n);
  put(botId, OverwriteType.Member, BOT_ALLOW, 0n);
  // Manage Roles inside an override is only accepted from administrators, so it is never copied.
  const mask = input.botPermissions & ~P.ManageRoles;
  return [...result.values()].map((o) => ({ ...o, allow: o.allow & mask, deny: o.deny & mask })).filter((o) => o.allow || o.deny).slice(0, 100);
}

/** Members blocked by "kick": overrides that the room has but its category does not. */
export const blockedMembers = (current: readonly Overwrite[], base: readonly Overwrite[]): string[] =>
  current.filter((o) => o.type === OverwriteType.Member && (o.deny & P.Connect) !== 0n && !base.some((b) => b.id === o.id)).map((o) => o.id);

export type SweepResult = 'keep' | 'forget' | 'delete';
/** `people` is null when the channel no longer exists. A brand new room gets time for its owner to arrive. */
export function sweepDecision(people: number | null, ageMs: number, graceMs = 30_000): SweepResult {
  if (people === null) return 'forget';
  return people > 0 || ageMs < graceMs ? 'keep' : 'delete';
}
