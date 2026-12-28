import type { Role } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { assertCanManageRole, isPrivilegedRole } from '../../../core/permissions.js';
import type { SubcommandDef } from '../../../core/types.js';
import { embed, warningEmbed } from '../../../ui/embeds.js';
import { confirm } from '../../../ui/interactive.js';
import { levelingSettings } from '../settings.js';
import { assertTextAllowed } from '../textFilter.js';
import { postableChannel } from '../util.js';
import { MAX_LEVEL, xpForLevel } from './maths.js';
import { applyRewards, levelStore } from './service.js';

const MANAGER = ['ManageGuild'] as const;
type LevelingConfig = ReturnType<typeof levelingSettings.schema.parse>;
const save = (ctx: Ctx, patch: Partial<LevelingConfig>) => ctx.app.settings.update(ctx.guild.id, levelingSettings, patch, ctx.user.id);
const log = (ctx: Ctx, text: string) => ctx.app.services.tryGet('logs')?.send(ctx.guild.id, 'leveling', embed('Leveling', `${text}\nBy <@${ctx.user.id}>`));

function mayManage(ctx: Ctx, role: Role): boolean {
  if (!ctx.member.permissions.has('ManageRoles')) return false;
  try { assertCanManageRole(ctx.member, role); return true; } catch (err) { if (err instanceof UserError) return false; throw err; }
}

async function setLevel(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  const level = args.numReq('level');
  if (user.bot) throw new UserError('Bots do not have levels.');
  levelStore(ctx.app).set(ctx.guild.id, user.id, xpForLevel(level));
  const member = await args.member('user');
  const skipped = member ? await applyRewards(ctx.app, member, level, (role) => mayManage(ctx, role)) : [];
  const note = skipped.length ? `\nI left these reward roles alone, because you can't manage them yourself: ${skipped.map((id) => `<@&${id}>`).join(', ')}` : '';
  await ctx.success(`<@${user.id}> is now level ${level}.${note}`);
  await log(ctx, `<@${user.id}> was set to level ${level}.`);
}

async function reset(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  if (!levelStore(ctx.app).reset(ctx.guild.id, user.id)) throw new UserError('They have no XP here.');
  await ctx.success(`Reset the XP of <@${user.id}>. Reward roles they already have were left alone.`);
  await log(ctx, `The XP of <@${user.id}> was reset.`);
}

async function resetAll(ctx: Ctx): Promise<void> {
  if (!(await confirm(ctx, warningEmbed('Delete the XP of every member in this server? This can\'t be undone.'), 'Delete all XP'))) return;
  const count = levelStore(ctx.app).resetAll(ctx.guild.id);
  await ctx.success(`Deleted the XP of ${count} members.`);
  await log(ctx, `The XP of all ${count} members was reset.`);
}

async function channel(ctx: Ctx, args: Args): Promise<void> {
  const picked = args.channel('channel');
  if (!picked) {
    const { announce: mode, announceChannel } = ctx.app.settings.get(ctx.guild.id, levelingSettings);
    const where = { off: 'Level-up messages are off.', current: 'Level-ups are posted where the member is chatting.', channel: announceChannel ? `Level-ups are posted in <#${announceChannel}>.` : 'No level-up channel is set.' }[mode];
    await ctx.reply(embed('Level-up messages', `${where}\nChange it with \`level channel\` and a channel, or turn it off with \`level announce off\`.`));
    return;
  }
  postableChannel(ctx, picked);
  save(ctx, { announce: 'channel', announceChannel: picked.id });
  await ctx.success(`Level-ups will be posted in <#${picked.id}>.`);
}

async function announce(ctx: Ctx, args: Args): Promise<void> {
  const mode = args.strReq('mode') as LevelingConfig['announce'];
  if (mode === 'channel' && !ctx.app.settings.get(ctx.guild.id, levelingSettings).announceChannel) throw new UserError('Choose the channel first with `level channel`.');
  save(ctx, { announce: mode });
  await ctx.success({ off: 'Level-up messages are off.', current: 'Level-ups will be posted where the member is chatting.', channel: 'Level-ups will be posted in the level-up channel.' }[mode]);
}

async function message(ctx: Ctx, args: Args): Promise<void> {
  assertTextAllowed(ctx.app, ctx.member, ctx.channel.id, args.strReq('text'));
  save(ctx, { message: args.strReq('text') });
  await ctx.success('Saved the level-up text. It can use {user}, {username}, {level} and {server}.');
}

async function rates(ctx: Ctx, args: Args): Promise<void> {
  const given = { messageXp: args.num('message'), voiceXp: args.num('voice'), cooldownSeconds: args.num('cooldown'), multiplier: args.num('multiplier') };
  const patch = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as Partial<LevelingConfig>;
  if (!Object.keys(patch).length) throw new UserError('Give at least one value to change.');
  const now = save(ctx, patch);
  await ctx.success(`Now ${now.messageXp} XP per message every ${now.cooldownSeconds} s, ${now.voiceXp} XP per voice minute, server multiplier x${now.multiplier}.`);
}

async function rewardAdd(ctx: Ctx, args: Args): Promise<void> {
  const role = args.roleReq('role');
  const level = args.numReq('level');
  assertCanManageRole(ctx.member, role);
  if (isPrivilegedRole(role)) throw new UserError('That role has moderation permissions, so it can\'t be a reward.');
  const store = levelStore(ctx.app);
  const existing = store.rewards(ctx.guild.id);
  if (existing.length >= 50 && !existing.some((r) => r.roleId === role.id)) throw new UserError('A server can have 50 reward roles at most.');
  store.setReward(ctx.guild.id, level, role.id);
  await ctx.success(`<@&${role.id}> is given at level ${level}. Members already past it get the role at their next level-up.`);
}

async function rewardRemove(ctx: Ctx, args: Args): Promise<void> {
  const role = args.roleReq('role');
  if (!levelStore(ctx.app).removeReward(ctx.guild.id, role.id)) throw new UserError('That role is not a level reward.');
  await ctx.success(`<@&${role.id}> is no longer a level reward.`);
}

/** Commands that take either a role or a channel. */
function target(args: Args): { id: string; kind: 'role' | 'channel'; mention: string } {
  const role = args.role('role');
  const picked = args.channel('channel');
  if (!!role === !!picked) throw new UserError('Pick one role or one channel.');
  return role ? { id: role.id, kind: 'role', mention: `<@&${role.id}>` } : { id: picked!.id, kind: 'channel', mention: `<#${picked!.id}>` };
}
const targetOptions = [
  { name: 'channel', description: 'Channel to change', type: 'channel' },
  { name: 'role', description: 'Role to change', type: 'role' },
] as const;

async function boostSet(ctx: Ctx, args: Args): Promise<void> {
  const value = args.numReq('multiplier');
  const { id, kind, mention } = target(args);
  const store = levelStore(ctx.app);
  const existing = store.multipliers(ctx.guild.id);
  if (existing.length >= 50 && !existing.some((m) => m.targetId === id)) throw new UserError('A server can have 50 multipliers at most.');
  store.setMultiplier(ctx.guild.id, id, kind, value);
  await ctx.success(`${mention} now earns x${value} XP. With several boosted roles only the highest counts.`);
}

async function boostRemove(ctx: Ctx, args: Args): Promise<void> {
  const { id, mention } = target(args);
  if (!levelStore(ctx.app).removeMultiplier(ctx.guild.id, id)) throw new UserError('That has no multiplier.');
  await ctx.success(`${mention} earns normal XP again.`);
}

function ignore(add: boolean) {
  return async (ctx: Ctx, args: Args): Promise<void> => {
    const { id, kind, mention } = target(args);
    const key = kind === 'role' ? 'noXpRoles' as const : 'noXpChannels' as const;
    const rest = ctx.app.settings.get(ctx.guild.id, levelingSettings)[key].filter((v) => v !== id);
    save(ctx, { [key]: add ? [...rest, id] : rest });
    await ctx.success(add ? `${mention} no longer earns XP.` : `${mention} earns XP again.`);
  };
}

const toggle = (enabled: boolean) => async (ctx: Ctx): Promise<void> => {
  save(ctx, { enabled });
  await ctx.success(enabled ? 'Leveling is on.' : 'Leveling is off. Nobody loses their XP.');
};

const user = { name: 'user', description: 'The member', type: 'user', required: true } as const;
const role = { name: 'role', description: 'The reward role', type: 'role', required: true } as const;
const level = { name: 'level', description: 'The level', type: 'integer', required: true, min: 1, max: MAX_LEVEL } as const;

const definitions: readonly SubcommandDef[] = [
  { name: 'set', description: 'Set a member\'s level', options: [user, level], execute: setLevel },
  { name: 'reset', description: 'Delete a member\'s XP', options: [user], execute: reset },
  { name: 'reset-all', description: 'Delete the XP of everyone in the server', cooldown: 30, execute: resetAll },
  { name: 'enable', description: 'Turn leveling on', execute: toggle(true) },
  { name: 'disable', description: 'Turn leveling off, keeping everyone\'s XP', execute: toggle(false) },
  { name: 'channel', description: 'Post level-ups in a channel; leave empty to see the current one', options: [{ name: 'channel', description: 'Level-up channel', type: 'channel' }], execute: channel },
  { name: 'announce', description: 'Choose where level-ups are posted', options: [{ name: 'mode', description: 'Where to post', type: 'string', required: true, choices: [{ name: 'Off', value: 'off' }, { name: 'Where the member is chatting', value: 'current' }, { name: 'Level-up channel', value: 'channel' }] }], execute: announce },
  { name: 'message', description: 'Change the level-up text', options: [{ name: 'text', description: 'Can use {user}, {username}, {level} and {server}', type: 'string', required: true, maxLength: 500 }], execute: message },
  {
    name: 'rates', description: 'Change how much XP is earned', execute: rates, options: [
      { name: 'message', description: 'XP per message', type: 'integer', min: 0, max: 1_000 },
      { name: 'voice', description: 'XP per voice minute', type: 'integer', min: 0, max: 1_000 },
      { name: 'cooldown', description: 'Seconds between messages that count', type: 'integer', min: 5, max: 86_400 },
      { name: 'multiplier', description: 'Server XP multiplier', type: 'number', min: 0.1, max: 10 },
    ],
  },
  { group: 'reward', name: 'add', description: 'Give a role when members reach a level', options: [level, role], userPermissions: ['ManageRoles'], botPermissions: ['ManageRoles'], execute: rewardAdd },
  { group: 'reward', name: 'remove', description: 'Stop giving a reward role', options: [role], execute: rewardRemove },
  { group: 'boost', name: 'set', description: 'Give a role or channel an XP multiplier', options: [{ name: 'multiplier', description: 'For example 1.5', type: 'number', required: true, min: 0.1, max: 10 }, ...targetOptions], execute: boostSet },
  { group: 'boost', name: 'remove', description: 'Remove the multiplier of a role or channel', options: targetOptions, execute: boostRemove },
  { group: 'ignore', name: 'add', description: 'Stop XP in a channel or for a role', options: targetOptions, execute: ignore(true) },
  { group: 'ignore', name: 'remove', description: 'Allow XP in a channel or for a role again', options: targetOptions, execute: ignore(false) },
];

export const levelAdminCommands: readonly SubcommandDef[] = definitions.map((d) => ({ ...d, userPermissions: [...MANAGER, ...(d.userPermissions ?? [])] }));
