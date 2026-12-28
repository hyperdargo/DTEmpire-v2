import { ChannelType, type Guild, type GuildMember, type PermissionResolvable, type VoiceBasedChannel } from 'discord.js';
import { UserError } from '../../core/errors.js';
import { permissionNames } from '../../core/permissions.js';
import type { MusicSettings } from './settings.js';

/** Ids of the people (not bots) in a voice channel. Works from voice states, which are always cached. */
export function listenersIn(guild: Guild, channelId: string | null): string[] {
  if (!channelId) return [];
  return [...guild.voiceStates.cache.values()].filter((state) => state.channelId === channelId && !state.member?.user.bot).map((state) => state.id);
}

/** A deleted DJ role counts as "not set", so nobody is locked out. */
export function djRole(guild: Guild, settings: Readonly<MusicSettings>): string | null {
  return settings.djRoleId && guild.roles.cache.has(settings.djRoleId) ? settings.djRoleId : null;
}
export function isDj(member: GuildMember, settings: Readonly<MusicSettings>): boolean {
  const role = djRole(member.guild, settings);
  return member.permissions.has('ManageGuild') || (!!role && member.roles.cache.has(role));
}

/** Throws a sentence naming the exact reason when the bot cannot join and be heard. */
export function assertCanJoin(channel: VoiceBasedChannel): void {
  const me = channel.guild.members.me;
  if (!me) throw new UserError('I am still starting up. Try again in a moment.');
  if (channel.id === channel.guild.afkChannelId) throw new UserError('I can\'t play in the AFK channel.');
  const stage = channel.type === ChannelType.GuildStageVoice;
  const needed: PermissionResolvable[] = ['ViewChannel', 'Connect', stage ? 'MuteMembers' : 'Speak'];
  const permissions = channel.permissionsFor(me);
  const missing = permissions.missing(needed);
  if (missing.length) throw new UserError(`I need ${permissionNames(missing)} in <#${channel.id}>${stage ? ' to speak on a stage' : ''}.`);
  const inside = me.voice.channelId === channel.id;
  const full = channel.userLimit > 0 && [...channel.guild.voiceStates.cache.values()].filter((s) => s.channelId === channel.id).length >= channel.userLimit;
  if (full && !inside && !permissions.has('MoveMembers')) throw new UserError(`<#${channel.id}> is full.`);
}
