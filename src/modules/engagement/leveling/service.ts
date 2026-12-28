import type { Collection, Guild, GuildMember, Message, Role, VoiceState } from 'discord.js';
import type { App } from '../../../core/app.js';
import type { Services } from '../../../core/services.js';
import { fillTemplate, safeText } from '../../../core/text.js';
import { levelingSettings } from '../settings.js';
import { isGrantable, moduleOn, perApp, textChannel } from '../util.js';
import { applyMultipliers, levelForXp, rewardPlan } from './maths.js';
import { LevelStore, type LevelChange } from './store.js';

export const levelStore = perApp((app) => new LevelStore(app.db));

/** `places` is the channel plus, for a thread, its parent. Null means no XP is earned here. */
function xpFor(app: App, member: GuildMember, places: readonly string[], base: number): number | null {
  const config = app.settings.get(member.guild.id, levelingSettings);
  if (!config.enabled || base <= 0) return null;
  if (places.some((id) => config.noXpChannels.includes(id)) || config.noXpRoles.some((id) => member.roles.cache.has(id))) return null;
  const all = levelStore(app).multipliers(member.guild.id);
  const channel = all.find((m) => m.kind === 'channel' && places.includes(m.targetId))?.multiplier ?? 1;
  const roles = all.filter((m) => m.kind === 'role' && member.roles.cache.has(m.targetId)).map((m) => m.multiplier);
  return applyMultipliers(base, config.multiplier, channel, roles);
}

export async function awardMessageXp(app: App, message: Message<true>, now = Date.now()): Promise<void> {
  const config = app.settings.get(message.guildId, levelingSettings);
  const { member, channel } = message;
  if (!config.enabled || !member || member.user.bot) return;
  const places = channel.isThread() && channel.parentId ? [channel.id, channel.parentId] : [channel.id];
  const amount = xpFor(app, member, places, config.messageXp);
  if (amount === null) return;
  const change = levelStore(app).addMessage(message.guildId, member.id, amount, config.cooldownSeconds * 1000, now);
  if (change) await onLevelChange(app, member, change, channel.id);
}

/** Announces a level-up and hands out reward roles. */
export async function onLevelChange(app: App, member: GuildMember, change: LevelChange, currentChannelId: string | null): Promise<void> {
  if (change.after <= change.before) return;
  await applyRewards(app, member, change.after);
  await announce(app, member, change.after, currentChannelId);
}

async function announce(app: App, member: GuildMember, level: number, currentChannelId: string | null): Promise<void> {
  const config = app.settings.get(member.guild.id, levelingSettings);
  if (config.announce === 'off') return;
  const channel = textChannel(member.guild, config.announce === 'channel' ? config.announceChannel : currentChannelId);
  if (!channel) return;
  const content = fillTemplate(config.message, { user: `<@${member.id}>`, username: safeText(member.displayName, 32), level, server: safeText(member.guild.name, 100) });
  await channel.send({ content, allowedMentions: { users: [member.id] } })
    .catch((err: unknown) => app.log.debug({ err, guild: member.guild.id }, 'could not post level-up'));
}

/**
 * Rewards are re-checked on every use: a role may have been deleted, moved or given permissions since it was set.
 * `mayChange` limits it to what the person asking could do; the roles left out because of it are returned.
 */
export async function applyRewards(app: App, member: GuildMember, level: number, mayChange: (role: Role) => boolean = () => true): Promise<string[]> {
  const { stackRewards } = app.settings.get(member.guild.id, levelingSettings);
  const plan = rewardPlan(levelStore(app).rewards(member.guild.id), level, stackRewards);
  const skipped: string[] = [];
  const change = async (roleIds: readonly string[], give: boolean) => {
    for (const id of roleIds) {
      const role = member.guild.roles.cache.get(id);
      if (!isGrantable(role) || member.roles.cache.has(id) === give) continue;
      if (!mayChange(role)) { skipped.push(id); continue; }
      await (give ? member.roles.add(role, `Reached level ${level}`) : member.roles.remove(role, `Reached level ${level}`))
        .catch((err: unknown) => app.log.warn({ err, guild: member.guild.id, role: id }, 'could not change level reward role'));
    }
  };
  await change(plan.give, true);
  await change(plan.take, false);
  return skipped;
}

const isListening = (state: VoiceState) => !!state.member && !state.member.user.bot && !state.deaf && !!state.channelId && state.channelId !== state.guild.afkChannelId;

/** Members who earn voice XP right now: at least two real people listening in the same channel. */
export function voiceEarners(states: Pick<Collection<string, VoiceState>, 'values'>): VoiceState[] {
  const byChannel = new Map<string, VoiceState[]>();
  for (const state of states.values()) if (isListening(state)) byChannel.set(state.channelId!, [...(byChannel.get(state.channelId!) ?? []), state]);
  return [...byChannel.values()].filter((group) => group.length >= 2).flat();
}

/** Runs once a minute. Nothing is kept in memory, so a restart loses at most one minute. */
export async function voiceTick(app: App): Promise<void> {
  for (const guild of app.client.guilds.cache.values()) {
    if (!moduleOn(app, guild.id)) continue;
    const { enabled, voiceXp } = app.settings.get(guild.id, levelingSettings);
    if (enabled && voiceXp > 0) await voiceTickGuild(app, guild, voiceXp);
  }
}

async function voiceTickGuild(app: App, guild: Guild, voiceXp: number): Promise<void> {
  const changes = app.db.transaction(() => voiceEarners(guild.voiceStates.cache).flatMap((state) => {
    const member = state.member!;
    const amount = xpFor(app, member, [state.channelId!], voiceXp);
    return amount === null ? [] : [{ member, change: levelStore(app).add(guild.id, member.id, { amount, voiceMinutes: 1 }) }];
  }))();
  for (const { member, change } of changes) await onLevelChange(app, member, change, null);
}

export function createLevelingService(app: App): Services['leveling'] {
  const store = levelStore(app);
  return {
    get(guildId, userId) {
      const { xp } = store.get(guildId, userId);
      return { xp, level: levelForXp(xp), rank: store.rank(guildId, userId) };
    },
    async addXp(member, amount) {
      if (!app.settings.get(member.guild.id, levelingSettings).enabled || !moduleOn(app, member.guild.id)) return;
      await onLevelChange(app, member, store.add(member.guild.id, member.id, { amount }), null);
    },
  };
}
