import { ChannelType, type Guild, type GuildBasedChannel, type Role } from 'discord.js';
import type { App } from '../core/app.js';
import { ALWAYS_ON, coreSettings } from '../core/coreSettings.js';
import { assertCanManageRole, isPrivilegedRole } from '../core/permissions.js';
import type { SettingsDef } from '../core/settings.js';
import type { BotModule } from '../core/types.js';
import type { Granted } from './access.js';

// Settings of different shapes share one list, as in BotModule.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySettings = SettingsDef<any>;
export type ChannelKind = 'text' | 'voice' | 'category';

const KINDS: Partial<Record<ChannelType, ChannelKind>> = {
  [ChannelType.GuildText]: 'text', [ChannelType.GuildAnnouncement]: 'text',
  [ChannelType.GuildVoice]: 'voice', [ChannelType.GuildStageVoice]: 'voice', [ChannelType.GuildCategory]: 'category',
};
export const channelKind = (channel: Pick<GuildBasedChannel, 'type'>): ChannelKind | undefined => KINDS[channel.type];

/** Settings only the server owner may change: anti-nuke exists to stop a rogue or hijacked admin. */
export const isOwnerOnly = (settingsId: string): boolean => settingsId.startsWith('protection.antinuke');

/** Modules with something to configure; the web server itself has nothing. */
export const listedModules = (app: App): BotModule[] => app.registry.modules.filter((m) => m.id !== 'web' && !!(m.commands?.length || m.settings?.length || m.events?.length || m.messageHandlers?.length));

/** Turning off the module would also turn off its owner-only protection, so that needs the owner too. */
export const needsOwnerToDisable = (module: BotModule): boolean => !!module.settings?.some((s) => isOwnerOnly(s.id));

export function findSettings(app: App, id: string): AnySettings | undefined {
  return [coreSettings as AnySettings, ...app.registry.modules.flatMap((m) => m.settings ?? [])].find((s) => s.id === id);
}

/** Declared fields only: other stored keys are internal state and stay private. */
export function visibleValues(app: App, guildId: string, def: AnySettings): Record<string, unknown> {
  const values = app.settings.get(guildId, def) as Record<string, unknown>;
  return Object.fromEntries(def.fields.map((f) => [f.key, values[f.key]]));
}

export function guildView(app: App, granted: Granted) {
  const { guild } = granted;
  return {
    id: guild.id, name: guild.name, iconUrl: guild.iconURL({ size: 128 }), memberCount: guild.memberCount,
    channels: channelsOf(guild), roles: rolesOf(granted), modules: modulesOf(app, granted),
  };
}

function channelsOf(guild: Guild) {
  return [...guild.channels.cache.values()].flatMap((channel) => {
    const kind = channelKind(channel);
    return kind ? [{ id: channel.id, name: channel.name, kind, parentId: channel.parentId, position: 'rawPosition' in channel ? channel.rawPosition : 0 }] : [];
  }).sort((a, b) => a.position - b.position).map(({ position: _position, ...channel }) => channel);
}

function rolesOf({ guild, member }: Granted) {
  const assignable = (role: Role) => { try { assertCanManageRole(member, role); return true; } catch { return false; } };
  return [...guild.roles.cache.values()].filter((role) => role.id !== guild.id).sort((a, b) => b.position - a.position).map((role) => ({
    id: role.id, name: role.name, color: `#${role.colors.primaryColor.toString(16).padStart(6, '0')}`,
    assignable: assignable(role), privileged: isPrivilegedRole(role),
  }));
}

function modulesOf(app: App, { guild, isOwner }: Granted) {
  const settings = (defs: readonly AnySettings[]) => defs.map((def) => ({ id: def.id, title: def.title, description: def.description, fields: def.fields, values: visibleValues(app, guild.id, def) }));
  const core = { id: 'core', name: coreSettings.title, description: coreSettings.description, enabled: true, locked: true, settings: settings([coreSettings]) };
  return [core, ...listedModules(app).map((module) => {
    const enabled = app.dispatcher.moduleEnabled(guild.id, module);
    return {
      id: module.id, name: module.name, description: module.description, enabled,
      locked: ALWAYS_ON.has(module.id) || (enabled && !isOwner && needsOwnerToDisable(module)),
      settings: settings(module.settings ?? []),
    };
  })];
}
