import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type GuildMember } from 'discord.js';
import type { App } from '../../core/app.js';
import type { Args } from '../../core/args.js';
import type { Ctx } from '../../core/context.js';
import { UserError } from '../../core/errors.js';
import { RateLimiter } from '../../core/rateLimiter.js';
import { safeText, truncate } from '../../core/text.js';
import type { CommandDef, ComponentDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { isOptedOut, setOptOut } from './optouts.js';
import { memberByName } from './people.js';
import { HOUR, isPermanent, NO_PINGS, withLineBreaks } from './shared.js';

const perGuild = new RateLimiter(20, HOUR);
const perSender = new RateLimiter(5, 10 * 60_000);
const perRecipient = new RateLimiter(3, HOUR);

function toggle(guildId: string, allowed: boolean) {
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`utility:dm:${allowed ? 'stop' : 'allow'}:${guildId}`).setStyle(ButtonStyle.Secondary).setLabel(allowed ? 'Stop messages from this server' : 'Allow messages from this server again'))];
}

/** Checked before the limiter, so a refused message does not use up the quota. */
export function assertCanDm(app: App, sender: GuildMember, target: GuildMember): void {
  if (target.id === sender.id) throw new UserError('You can\'t send yourself a message.');
  if (target.user.bot) throw new UserError('Bots can\'t receive messages.');
  if (isOptedOut(app, target.id, 'dm', sender.guild.id)) throw new UserError('That member does not accept messages from this server.');
}

/** `^dm name text` worked in v2, so without a mention the first word is the member's name. */
async function recipient(ctx: Ctx, args: Args): Promise<{ member: GuildMember; message: string }> {
  const message = args.strReq('message');
  if (args.user('user')) return { member: await args.memberReq('user'), message };
  const [, name = '', text = ''] = /^(\S+)\s+([\s\S]+)$/.exec(message) ?? [];
  if (!ctx.message || !name) throw new UserError('Choose a member and write a message.');
  return { member: await memberByName(ctx.guild, name), message: text };
}

export const dmCommand: CommandDef = {
  name: 'dm', description: 'Sends a member a message from this server', category: 'utility', aliases: ['directmessage'], userPermissions: ['ManageGuild'], cooldown: 5, defer: 'ephemeral',
  options: [{ name: 'user', description: 'A member of this server', type: 'user' }, { name: 'message', description: 'What to say. Your name is shown', type: 'string', required: true, maxLength: 1800 }],
  execute: async (ctx, args) => {
    const { app, guild, user } = ctx;
    const { member, message } = await recipient(ctx, args);
    assertCanDm(app, ctx.member, member);
    const wait = perSender.take(user.id) || perGuild.take(guild.id) || perRecipient.take(`${guild.id}:${member.id}`);
    if (wait) throw new UserError(`Too many messages. Try again in ${Math.ceil(wait / 60_000)} min.`);
    const text = withLineBreaks(message);
    const card = embed(`Message from ${truncate(guild.name, 200)}`, text).setFooter({ text: `Sent by ${user.username} (${user.id}). Replies here are not read.` });
    try { await member.send({ embeds: [card], components: toggle(guild.id, true), allowedMentions: NO_PINGS }); } catch (err) {
      if (isPermanent(err)) throw new UserError('Discord did not deliver it. They probably don\'t accept DMs from this server.');
      throw err;
    }
    await app.services.tryGet('logs')?.send(guild.id, 'server', embed('Message sent with /dm', truncate(text, 2000)).addFields({ name: 'From', value: `<@${user.id}>`, inline: true }, { name: 'To', value: `<@${member.id}>`, inline: true }));
    return ctx.success(`Sent to ${safeText(member.user.username)}.`, true);
  },
};

/** Works inside the DM. A person can only ever change their own choice. */
export const dmComponent: ComponentDef = {
  id: 'utility:dm', allowDm: true,
  run: async (app, interaction, [action, guildId = '']) => {
    if (!interaction.isButton() || !/^\d{17,20}$/.test(guildId)) return;
    const stop = action === 'stop';
    setOptOut(app, interaction.user.id, 'dm', stop, guildId);
    await interaction.update({ components: toggle(guildId, !stop) });
  },
};
