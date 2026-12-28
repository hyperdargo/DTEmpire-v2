import { ChannelType, PermissionFlagsBits as P, type GuildTextBasedChannel, type Message, type Role } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { assertCanManageRole, isPrivilegedRole, permissionNames } from '../../../core/permissions.js';
import { safeText } from '../../../core/text.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { paginate } from '../../../ui/interactive.js';
import { stateOf } from '../state.js';
import { assertTextAllowed } from '../textFilter.js';
import { findByEmoji, maxRoles, parseEmoji, parseMessageRef, splitRoleTokens, type Panel, type PanelMode, type PanelRole, type PanelStyle } from './logic.js';
import { renderPanel } from './panel.js';
import { createPanel, deletePanel, dropPanelRole, panelById, panelByMessage, panelsOf, putPanelRole } from './store.js';

const MAX_PANELS = 50;

export function assertOfferable(ctx: Pick<Ctx, 'member'>, role: Role): void {
  assertCanManageRole(ctx.member, role);
  if (isPrivilegedRole(role)) throw new UserError('That role has moderation permissions, so people can\'t give it to themselves.');
}
function needChannel(ctx: Ctx, channel: GuildTextBasedChannel, mine: readonly bigint[], theirs: readonly bigint[]): void {
  if (!channel.permissionsFor(ctx.member)?.has([...theirs])) throw new UserError('You don\'t have access to that channel yourself.');
  const missing = ctx.guild.members.me ? channel.permissionsFor(ctx.guild.members.me)?.missing([...mine]) ?? [] : [];
  if (missing.length) throw new UserError(`I need ${permissionNames(missing)} in <#${channel.id}>.`);
}
function readEmoji(ctx: Pick<Ctx, 'app'>, input: string | undefined): string | null {
  if (!input) return null;
  const emoji = parseEmoji(input);
  if (!emoji) throw new UserError('That is not an emoji I can read.');
  if (emoji.customId && !ctx.app.client.emojis.cache.has(emoji.customId)) throw new UserError('I can only use emoji from servers I am in.');
  return emoji.text;
}
function needPanel(ctx: Ctx, args: Args): Panel {
  const panel = panelById(ctx.app.db, ctx.guild.id, args.numReq('panel'));
  if (!panel) throw new UserError('There is no panel with that number. Use `reactionrole list`.');
  return panel;
}
async function panelMessage(ctx: Ctx, panel: Panel): Promise<Message<true>> {
  const channel = ctx.guild.channels.cache.get(panel.channelId);
  const message = channel?.isTextBased() ? await channel.messages.fetch(panel.messageId).catch(() => null) : null;
  if (!message) throw new UserError('The message of that panel is gone or I can\'t see it. Delete the panel and make a new one.');
  return message;
}
const oneAtATime = (ctx: Ctx, work: () => Promise<unknown>) => stateOf(ctx.app).locks.run(`rrpanel:${ctx.guild.id}`, work);

interface NewPanelInput { title: string; description: string; roles: PanelRole[] }
/** In a `^` command a role only counts when it was mentioned; otherwise a title that equals a role name would be lost. */
export function readCreate(ctx: Pick<Ctx, 'app' | 'guild' | 'member' | 'message'>, args: Args): NewPanelInput {
  const role = args.role('role'), title = args.strReq('title'), description = args.str('description') ?? '';
  const mentioned = !ctx.message || !role || new RegExp(`create\\s+(?:<@&)?${role.id}`, 'i').test(ctx.message.content);
  if (role && mentioned) {
    assertOfferable(ctx, role);
    return { title, description, roles: [{ roleId: role.id, emoji: null, label: '' }] };
  }
  if (!ctx.message) return { title, description, roles: [] };
  const { text, roles } = splitRoleTokens(role ? `${title} ${description}` : description);
  if (roles.length > maxRoles('buttons')) throw new UserError(`A panel can have at most ${maxRoles('buttons')} roles.`);
  return {
    title: role ? role.name : title, description: text,
    roles: roles.map(({ roleId, emoji }) => {
      const found = ctx.guild.roles.cache.get(roleId);
      if (!found) throw new UserError('One of those roles no longer exists.');
      assertOfferable(ctx, found);
      return { roleId, emoji: readEmoji(ctx, emoji ?? undefined), label: '' };
    }),
  };
}

async function create(ctx: Ctx, args: Args): Promise<void> {
  const channel = (args.channel('channel') ?? ctx.channel) as GuildTextBasedChannel;
  const { title, description, roles } = readCreate(ctx, args);
  needChannel(ctx, channel, [P.ViewChannel, P.SendMessages, P.EmbedLinks], [P.ViewChannel, P.SendMessages]);
  assertTextAllowed(ctx.app, ctx.member, channel.id, title, description);
  if (panelsOf(ctx.app.db, ctx.guild.id).length >= MAX_PANELS) throw new UserError(`A server can have at most ${MAX_PANELS} panels.`);
  const base = {
    guildId: ctx.guild.id, channelId: channel.id, style: (args.str('style') ?? 'buttons') as PanelStyle, mode: (args.str('mode') ?? 'toggle') as PanelMode,
    title, description,
  };
  const message = await channel.send({ embeds: [embed(base.title, 'Setting up...')] });
  const id = createPanel(ctx.app.db, { ...base, messageId: message.id, createdBy: ctx.user.id });
  for (const role of roles) putPanelRole(ctx.app.db, id, role);
  await message.edit(renderPanel(ctx.guild, panelById(ctx.app.db, ctx.guild.id, id)!));
  await ctx.success(`Panel **${id}** is in <#${channel.id}>. Add ${roles.length ? 'more ' : ''}roles with \`reactionrole add ${id}\`.`);
}

async function add(ctx: Ctx, args: Args): Promise<unknown> {
  const role = args.roleReq('role'), emoji = readEmoji(ctx, args.str('emoji'));
  assertOfferable(ctx, role);
  return oneAtATime(ctx, async () => {
    const panel = needPanel(ctx, args);
    assertTextAllowed(ctx.app, ctx.member, panel.channelId, args.str('label'));
    await putRole(ctx, panel, await panelMessage(ctx, panel), role, emoji, args.str('label') ?? '');
    return ctx.success(`<@&${role.id}> is on panel **${panel.id}**.`);
  });
}

async function putRole(ctx: Ctx, panel: Panel, message: Message<true>, role: Role, emoji: string | null, label: string): Promise<void> {
  const previous = panel.roles.find((r) => r.roleId === role.id);
  if (!previous && panel.roles.length >= maxRoles(panel.style)) throw new UserError(`That panel is full (${maxRoles(panel.style)} roles).`);
  const taken = emoji && findByEmoji(panel, parseEmoji(emoji)!.key);
  if (panel.style === 'emoji') {
    if (!emoji) throw new UserError('A panel with reactions needs an emoji for every role.');
    if (taken && taken.roleId !== role.id) throw new UserError('Another role on that message already uses this emoji.');
    // Reacting first proves that the emoji works before anything is saved.
    await message.react(emoji);
    if (previous?.emoji && previous.emoji !== emoji) await ownReaction(message, previous.emoji)?.users.remove().catch(() => undefined);
  }
  putPanelRole(ctx.app.db, panel.id, { roleId: role.id, emoji, label });
  if (panel.style !== 'emoji') await message.edit(renderPanel(ctx.guild, panelById(ctx.app.db, ctx.guild.id, panel.id)!));
}
const ownReaction = (message: Message, emoji: string) => { const key = parseEmoji(emoji)?.key; return message.reactions.cache.find((r) => (r.emoji.id ?? (r.emoji.name ?? '').replaceAll('\ufe0f', '')) === key); };

async function attach(ctx: Ctx, args: Args): Promise<unknown> {
  const ref = parseMessageRef(args.strReq('message')), role = args.roleReq('role'), emoji = readEmoji(ctx, args.strReq('emoji'));
  if (!ref) throw new UserError('Give a message link, or the id of a message in this channel.');
  if (ref.guildId && ref.guildId !== ctx.guild.id) throw new UserError('That message is in another server.');
  assertOfferable(ctx, role);
  const channel = ref.channelId ? ctx.guild.channels.cache.get(ref.channelId) : ctx.channel;
  if (!channel?.isTextBased()) throw new UserError('I can\'t find that channel.');
  needChannel(ctx, channel, [P.ViewChannel, P.ReadMessageHistory, P.AddReactions, P.ManageMessages], [P.ViewChannel, P.ReadMessageHistory]);
  const message = await channel.messages.fetch(ref.messageId).catch(() => null);
  if (!message) throw new UserError('I can\'t find that message.');
  return oneAtATime(ctx, async () => {
    const { db } = ctx.app, existing = panelByMessage(db, ctx.guild.id, message.id);
    if (existing && existing.style !== 'emoji') throw new UserError('That message is already a panel with buttons or a menu.');
    if (!existing && panelsOf(db, ctx.guild.id).length >= MAX_PANELS) throw new UserError(`A server can have at most ${MAX_PANELS} panels.`);
    const id = existing?.id ?? createPanel(db, { guildId: ctx.guild.id, channelId: channel.id, messageId: message.id, style: 'emoji', mode: (args.str('mode') ?? 'toggle') as PanelMode, title: '', description: '', createdBy: ctx.user.id });
    try { await putRole(ctx, panelById(db, ctx.guild.id, id)!, message, role, emoji, ''); } catch (err) { if (!existing) deletePanel(db, ctx.guild.id, id); throw err; }
    return ctx.success(`Reacting with ${emoji} now gives <@&${role.id}>. This is panel **${id}**.`);
  });
}

function remove(ctx: Ctx, args: Args): Promise<unknown> {
  const role = args.roleReq('role');
  return oneAtATime(ctx, async () => {
    const panel = needPanel(ctx, args), entry = panel.roles.find((r) => r.roleId === role.id);
    if (!entry || !dropPanelRole(ctx.app.db, panel.id, role.id)) throw new UserError('That role is not on this panel.');
    const message = await panelMessage(ctx, panel);
    if (panel.style === 'emoji') await ownReaction(message, entry.emoji ?? '')?.remove().catch(() => undefined);
    else await message.edit(renderPanel(ctx.guild, panelById(ctx.app.db, ctx.guild.id, panel.id)!));
    return ctx.success(`Removed <@&${role.id}> from panel **${panel.id}**.`);
  });
}

async function list(ctx: Ctx): Promise<void> {
  const panels = panelsOf(ctx.app.db, ctx.guild.id);
  if (!panels.length) throw new UserError('There are no role panels yet. Make one with `reactionrole create`.');
  const pages = [];
  for (let i = 0; i < panels.length; i += 5) {
    pages.push(embed('Role panels').addFields(panels.slice(i, i + 5).map((p) => ({
      name: `Panel ${p.id}: ${safeText(p.title || 'existing message', 80)}`,
      value: `[Open](https://discord.com/channels/${p.guildId}/${p.channelId}/${p.messageId}) in <#${p.channelId}>, ${p.style}, ${p.mode}\n${p.roles.map((r) => `${r.emoji ?? ''} <@&${r.roleId}>`).join(' ')}`.slice(0, 1_000),
    }))));
  }
  await paginate(ctx, pages);
}

async function destroy(ctx: Ctx, args: Args): Promise<void> {
  const panel = needPanel(ctx, args);
  deletePanel(ctx.app.db, ctx.guild.id, panel.id);
  const message = await panelMessage(ctx, panel).catch(() => null);
  if (message && panel.style !== 'emoji') await message.delete().catch(() => undefined);
  else if (message) for (const role of panel.roles) await ownReaction(message, role.emoji ?? '')?.users.remove().catch(() => undefined);
  await ctx.success(`Panel **${panel.id}** is deleted. Members keep the roles they chose.`);
}

const role: OptionDef = { name: 'role', description: 'The role people can choose', type: 'role', required: true };
const panel: OptionDef = { name: 'panel', description: 'Panel number, see reactionrole list', type: 'integer', required: true, min: 1 };
const mode: OptionDef = { name: 'mode', description: 'Any number of roles, or one at a time', type: 'string', choices: [{ name: 'Any number', value: 'toggle' }, { name: 'One at a time', value: 'unique' }] };

export const reactionRoleCommand: CommandDef = {
  name: 'reactionrole', description: 'Let people choose their own roles', category: 'community', aliases: ['rr', 'reactionroles', 'rolereaction'],
  userPermissions: [P.ManageRoles], botPermissions: [P.ManageRoles], defaultSubcommand: 'list',
  subcommands: [
    {
      name: 'create', description: 'Post a new panel with buttons or a menu', cooldown: 5, defer: 'ephemeral', execute: create,
      options: [{ ...role, description: 'The first role; you can add roles later', required: false }, { name: 'channel', description: 'Where to post it, default here', type: 'channel', channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement] },
        { name: 'style', description: 'Buttons (default) or a menu', type: 'string', choices: [{ name: 'Buttons', value: 'buttons' }, { name: 'Menu', value: 'menu' }] }, mode,
        { name: 'title', description: 'Heading of the panel', type: 'string', required: true, maxLength: 200 }, { name: 'description', description: 'Text under the heading', type: 'string', maxLength: 1500 }],
    },
    { name: 'attach', description: 'Use emoji reactions on an existing message', cooldown: 3, defer: 'ephemeral', execute: attach, options: [{ name: 'message', description: 'Message link or id', type: 'string', required: true, maxLength: 200 }, { name: 'emoji', description: 'The emoji to react with', type: 'string', required: true, maxLength: 80 }, role, mode] },
    { name: 'add', description: 'Add a role to a panel, or change its emoji and label', defer: 'ephemeral', execute: add, options: [panel, role, { name: 'emoji', description: 'Emoji shown with the role', type: 'string', maxLength: 80 }, { name: 'label', description: 'Text on the button, default the role name', type: 'string', maxLength: 80 }] },
    { name: 'remove', description: 'Take a role off a panel', aliases: ['rm'], defer: 'ephemeral', execute: remove, options: [panel, role] },
    { name: 'list', description: 'Show all panels', execute: list },
    { name: 'delete', description: 'Delete a panel', aliases: ['del'], defer: 'ephemeral', execute: destroy, options: [panel] },
  ],
};
