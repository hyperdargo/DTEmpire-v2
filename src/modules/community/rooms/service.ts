import { ChannelType, DiscordAPIError, PermissionFlagsBits as P, type CategoryChannel, type Guild, type GuildMember, type VoiceBasedChannel, type VoiceChannel, type VoiceState } from 'discord.js';
import type { App } from '../../../core/app.js';
import { permissionNames } from '../../../core/permissions.js';
import { stateOf } from '../state.js';
import { blockedMembers, containsBlocked, roomName, roomOverwrites, sweepDecision, type Overwrite } from './logic.js';
import { roomPanel } from './panel.js';
import { autoroomSettings } from './settings.js';
import { allRooms, deleteRoom, insertRoom, roomByChannel, roomByOwner, roomsOf, type Room } from './store.js';

const MAX_ROOMS = 50, UNKNOWN_CHANNEL = 10003;
const NEEDED = [P.ViewChannel, P.Connect, P.ManageChannels, P.ManageRoles, P.MoveMembers];

/** Everyone in the channel from voice states, because the member cache can be incomplete after a restart. */
export function occupants(guild: Guild, channelId: string): { all: string[]; people: string[] } {
  const states = [...guild.voiceStates.cache.values()].filter((s) => s.channelId === channelId);
  return { all: states.map((s) => s.id), people: states.filter((s) => !s.member?.user.bot).map((s) => s.id) };
}

const plain = (channel: CategoryChannel | VoiceBasedChannel | null | undefined): Overwrite[] =>
  [...(channel?.permissionOverwrites.cache.values() ?? [])].map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield }));

export function overwritesNow(channel: VoiceBasedChannel, room: Room, extraBlocked: readonly string[] = []): Overwrite[] {
  const base = plain(channel.parent), me = channel.guild.members.me!;
  return roomOverwrites({
    base, room, everyoneId: channel.guild.id, botId: me.id, occupants: occupants(channel.guild, channel.id).all.filter((id) => !extraBlocked.includes(id)),
    blocked: [...blockedMembers(plain(channel), base), ...extraBlocked], botPermissions: me.permissions.bitfield,
  });
}

export function missingRoomPermissions(guild: Guild): string | null {
  const missing = guild.members.me?.permissions.missing(NEEDED) ?? [];
  return missing.length ? `I need ${permissionNames(missing)} to run personal rooms.` : null;
}

export async function onVoiceState(app: App, before: VoiceState, after: VoiceState): Promise<void> {
  if (before.channelId === after.channelId) return;
  const { guild } = after;
  const hub = app.settings.get(guild.id, autoroomSettings).hubChannelId;
  if (before.channelId) await closeIfEmpty(app, guild, before.channelId);
  if (after.channelId && after.channelId === hub && after.member && !after.member.user.bot) {
    const { member } = after;
    await stateOf(app).locks.run(`room:${guild.id}:${member.id}`, () => openRoom(app, member, hub));
  }
}

async function notice(app: App, hub: VoiceBasedChannel, member: GuildMember, text: string): Promise<void> {
  if (stateOf(app).roomNotices.take(`${member.guild.id}:${member.id}`)) return;
  await hub.send({ content: `<@${member.id}> ${text}`, allowedMentions: { users: [member.id] } }).catch(() => undefined);
}

export async function openRoom(app: App, member: GuildMember, hubId: string): Promise<void> {
  const { guild } = member;
  const hub = guild.channels.cache.get(hubId);
  if (!hub?.isVoiceBased() || member.voice.channelId !== hubId) return;
  const owned = roomByOwner(app.db, guild.id, member.id);
  const existing = owned && guild.channels.cache.get(owned.channelId);
  if (existing?.isVoiceBased()) { await member.voice.setChannel(existing, 'Back to their own room'); return; }
  const problem = missingRoomPermissions(guild);
  if (problem) return notice(app, hub, member, problem);
  if (roomsOf(app.db, guild.id).length >= MAX_ROOMS) return notice(app, hub, member, 'All personal rooms are in use. Try again later.');
  const wait = stateOf(app).roomCreation.take(`${guild.id}:${member.id}`);
  if (wait) return notice(app, hub, member, `You made several rooms already. Try again in ${Math.ceil(wait / 60_000)} min.`);
  const channel = await createChannel(app, member, hub);
  await moveIn(app, member, hubId, channel);
}

async function createChannel(app: App, member: GuildMember, hub: VoiceBasedChannel): Promise<VoiceChannel> {
  const { guild } = member, settings = app.settings.get(guild.id, autoroomSettings);
  const chosen = settings.categoryId ? guild.channels.cache.get(settings.categoryId) : undefined;
  const parent = chosen?.type === ChannelType.GuildCategory ? chosen : hub.parent;
  const words = app.services.tryGet('globalWords')?.list() ?? [];
  const count = roomsOf(app.db, guild.id).length + 1;
  const wanted = roomName(settings.nameTemplate, member.displayName, count);
  const refused = containsBlocked(wanted, words) || app.services.tryGet('textFilter')?.check(member, hub.id, wanted);
  const room = { ownerId: member.id, locked: settings.private, hidden: false };
  const me = guild.members.me!;
  const channel = await guild.channels.create({
    name: refused ? `Room ${count}` : wanted, type: ChannelType.GuildVoice, parent: parent?.id ?? null, userLimit: settings.userLimit,
    bitrate: Math.min(settings.bitrate * 1_000, guild.maximumBitrate), reason: `Personal room for ${member.user.username}`,
    permissionOverwrites: roomOverwrites({ base: plain(parent), room, everyoneId: guild.id, botId: me.id, occupants: [], blocked: [], botPermissions: me.permissions.bitfield }),
  });
  insertRoom(app.db, { ...room, channelId: channel.id, guildId: guild.id, createdAt: Date.now() });
  return channel;
}

async function moveIn(app: App, member: GuildMember, hubId: string, channel: VoiceChannel): Promise<void> {
  try {
    if (member.voice.channelId !== hubId) throw new Error('member left before the room was ready');
    await member.voice.setChannel(channel, 'Their new personal room');
  } catch (err) {
    app.log.debug({ err, guild: member.guild.id }, 'owner did not reach the new room');
    await removeRoom(app, member.guild, channel.id);
    return;
  }
  await channel.send(roomPanel(member.id)).catch((err: unknown) => app.log.debug({ err }, 'room controls were not posted'));
}

export async function closeIfEmpty(app: App, guild: Guild, channelId: string): Promise<boolean> {
  if (!roomByChannel(app.db, guild.id, channelId)) return false;
  return occupants(guild, channelId).people.length === 0 && removeRoom(app, guild, channelId);
}

/** Deletes the channel, then forgets it. If Discord refuses, the row stays and the periodic sweep tries again. */
export async function removeRoom(app: App, guild: Guild, channelId: string): Promise<boolean> {
  const channel = guild.channels.cache.get(channelId);
  if (channel) {
    if (guild.members.me && !channel.permissionsFor(guild.members.me).has([P.ViewChannel, P.ManageChannels])) return false;
    try { await channel.delete('Personal room is empty'); } catch (err) {
      if (!(err instanceof DiscordAPIError && err.code === UNKNOWN_CHANNEL)) { app.log.warn({ err, guild: guild.id, channelId }, 'room was not deleted'); return false; }
    }
  }
  deleteRoom(app.db, guild.id, channelId);
  return true;
}

/** Runs after a restart and every few minutes; returns how many empty rooms were removed. */
export async function sweepRooms(app: App, guildId?: string): Promise<number> {
  let removed = 0;
  for (const room of guildId ? roomsOf(app.db, guildId) : allRooms(app.db)) {
    const guild = app.client.guilds.cache.get(room.guildId);
    if (!guild?.available) continue; // outage or not in the server right now
    const exists = guild.channels.cache.has(room.channelId);
    const decision = sweepDecision(exists ? occupants(guild, room.channelId).people.length : null, Date.now() - room.createdAt);
    if (decision === 'forget') deleteRoom(app.db, room.guildId, room.channelId);
    else if (decision === 'delete' && await removeRoom(app, guild, room.channelId)) removed++;
  }
  return removed;
}
