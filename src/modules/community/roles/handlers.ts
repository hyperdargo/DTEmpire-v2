import { MessageFlags, type Guild, type GuildMember, type MessageReaction, type PartialMessageReaction, type PartialUser, type User } from 'discord.js';
import type { App } from '../../../core/app.js';
import { UserError } from '../../../core/errors.js';
import { on, type ComponentDef, type ComponentInteraction, type EventDef } from '../../../core/types.js';
import { successEmbed } from '../../../ui/embeds.js';
import { stateOf } from '../state.js';
import { decideClick, decideReaction, emojiKey, findByEmoji, type Panel, type RoleChange } from './logic.js';
import { roleProblem } from './roleState.js';
import { deletePanelsByMessages, deletePanelsInChannel, panelById, panelByMessage } from './store.js';

/**
 * Applies a change after checking each role as it is now. A requested role that became unsafe stops everything;
 * another role of a "one at a time" panel that can't be taken away blocks the switch too, or people could hold both.
 */
export async function applyRoles(guild: Guild, userId: string, decide: (held: ReadonlySet<string>) => RoleChange): Promise<RoleChange> {
  // Fetched, not cached: two quick clicks must see each other's result.
  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
  if (!member) throw new UserError('You are not in this server any more.');
  if (member.pending) throw new UserError('Accept the server rules first.');
  const change = decide(new Set(member.roles.cache.keys()));
  for (const id of [...change.add, ...change.remove]) {
    const problem = roleProblem(guild.roles.cache.get(id));
    if (problem) throw new UserError(problem);
  }
  if (change.remove.length) await member.roles.remove(change.remove, 'Reaction role');
  if (change.add.length) await member.roles.add(change.add, 'Reaction role');
  return change;
}

const describe = ({ add, remove }: RoleChange) => [
  ...(add.length ? [`You now have ${add.map((id) => `<@&${id}>`).join(', ')}.`] : []), ...(remove.length ? [`Removed ${remove.map((id) => `<@&${id}>`).join(', ')}.`] : []),
].join('\n') || 'Nothing changed.';

async function click(app: App, interaction: ComponentInteraction, panelId: string | undefined, chosen: readonly string[]): Promise<void> {
  if (!interaction.inCachedGuild()) return;
  const panel = panelById(app.db, interaction.guildId, Number(panelId));
  if (!panel || panel.messageId !== interaction.message?.id) throw new UserError('This role panel is no longer active.');
  const ids = panel.roles.map((r) => r.roleId);
  if (!chosen.some((id) => ids.includes(id))) throw new UserError('That role is no longer on this panel.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const change = await locked(app, interaction.member, () => applyRoles(interaction.guild, interaction.user.id, (held) => decideClick(panel.mode, ids, held, chosen)));
  await interaction.editReply({ embeds: [successEmbed(describe(change))] });
}
const locked = <T>(app: App, member: Pick<GuildMember, 'id' | 'guild'>, work: () => Promise<T>) => stateOf(app).locks.run(`rr:${member.guild.id}:${member.id}`, work);

export const reactionRoleComponents: ComponentDef[] = [
  { id: 'community:rr', run: (app, interaction, [panelId, roleId]) => click(app, interaction, panelId, roleId ? [roleId] : []) },
  { id: 'community:rrmenu', run: (app, interaction, [panelId]) => (interaction.isStringSelectMenu() ? click(app, interaction, panelId, interaction.values) : undefined) },
];

export async function onReaction(app: App, reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser, added: boolean): Promise<void> {
  const { message } = reaction;
  if (!message.guildId || user.id === app.client.user?.id || user.bot) return;
  const panel = panelByMessage(app.db, message.guildId, message.id);
  if (panel?.style !== 'emoji') return;
  const entry = findByEmoji(panel, emojiKey(reaction.emoji.id, reaction.emoji.name));
  const guild = app.client.guilds.cache.get(message.guildId);
  if (!entry || !guild) return;
  const ids = panel.roles.map((r) => r.roleId);
  try {
    await locked(app, { id: user.id, guild }, () => applyRoles(guild, user.id, (held) => decideReaction(panel.mode, ids, held, entry.roleId, added)));
    if (added && panel.mode === 'unique') await clearOthers(reaction, panel, entry.roleId, user.id);
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    // There is nobody to answer privately; taking the reaction back shows that it did not work.
    app.log.info({ guild: guild.id, panel: panel.id, reason: err.message }, 'reaction role refused');
    if (added) await reaction.users.remove(user.id).catch(() => undefined);
  }
}

async function clearOthers(reaction: MessageReaction | PartialMessageReaction, panel: Panel, keep: string, userId: string): Promise<void> {
  const message = await reaction.message.fetch();
  for (const other of message.reactions.cache.values()) {
    const entry = findByEmoji(panel, emojiKey(other.emoji.id, other.emoji.name));
    if (entry && entry.roleId !== keep) await other.users.remove(userId).catch(() => undefined);
  }
}

export const reactionRoleEvents: EventDef[] = [
  on('messageReactionAdd', (app, reaction, user) => onReaction(app, reaction, user, true)),
  on('messageReactionRemove', (app, reaction, user) => onReaction(app, reaction, user, false)),
  on('messageDelete', (app, message) => { if (message.guildId) deletePanelsByMessages(app.db, message.guildId, [message.id]); }),
  on('messageDeleteBulk', (app, messages, channel) => deletePanelsByMessages(app.db, channel.guildId, [...messages.keys()])),
  on('channelDelete', (app, channel) => { if (!channel.isDMBased()) deletePanelsInChannel(app.db, channel.guild.id, channel.id); }),
];
