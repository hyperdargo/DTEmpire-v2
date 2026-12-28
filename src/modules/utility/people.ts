import { ChannelType, GuildPremiumTier, type Guild, type GuildMember } from 'discord.js';
import { UserError } from '../../core/errors.js';
import { formatNumber, safeText, truncate } from '../../core/text.js';
import type { CommandDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { when } from './shared.js';

/** v2 also took a name. Only a full username, display name or nickname counts, so nobody gets someone else by accident. */
export async function memberByName(guild: Guild, text: string): Promise<GuildMember> {
  const wanted = text.trim().replace(/^@/, '').toLowerCase();
  const found = wanted ? [...(await guild.members.fetch({ query: wanted, limit: 20 })).values()] : [];
  const byUsername = found.filter((m) => m.user.username.toLowerCase() === wanted);
  const matches = byUsername.length ? byUsername : found.filter((m) => m.displayName.toLowerCase() === wanted || m.user.displayName.toLowerCase() === wanted);
  if (matches.length === 1) return matches[0]!;
  throw new UserError(matches.length ? 'More than one member has that name. Mention them or use their ID.' : `I can't find a member called "${safeText(text, 50)}". Mention them or use their ID.`);
}

export const whoisCommand: CommandDef = {
  name: 'whois', description: 'Shows details about a user', category: 'utility', aliases: ['userinfo', 'user'],
  options: [{ name: 'user', description: 'Who to look up (default: you)', type: 'user' }, { name: 'name', description: 'Or the full name of a member here', type: 'string', maxLength: 100 }],
  execute: async (ctx, args) => {
    const name = args.str('name');
    const named = name && !args.user('user') ? await memberByName(ctx.guild, name) : undefined;
    const user = args.user('user') ?? named?.user ?? ctx.user;
    const member = named ?? (user.id === ctx.user.id ? ctx.member : await args.member('user'));
    const card = embed(safeText(user.displayName, 100)).setThumbnail(user.displayAvatarURL({ size: 256 })).addFields(
      { name: 'Username', value: safeText(user.username), inline: true },
      { name: 'ID', value: user.id, inline: true },
      { name: 'Type', value: user.bot ? 'Bot' : 'Person', inline: true },
      { name: 'Account created', value: `${when(user.createdTimestamp, 'D')} (${when(user.createdTimestamp)})` },
    );
    if (!member) return ctx.reply(card.setFooter({ text: 'Not in this server' }));
    const roles = [...member.roles.cache.values()].filter((r) => r.id !== ctx.guild.id).sort((a, b) => b.position - a.position);
    if (member.joinedTimestamp) card.addFields({ name: 'Joined', value: `${when(member.joinedTimestamp, 'D')} (${when(member.joinedTimestamp)})` });
    if (member.nickname) card.addFields({ name: 'Nickname', value: safeText(member.nickname), inline: true });
    if (member.premiumSinceTimestamp) card.addFields({ name: 'Boosting since', value: when(member.premiumSinceTimestamp, 'D'), inline: true });
    const standing = member.id === ctx.guild.ownerId ? 'Server owner' : member.permissions.has('Administrator') ? 'Administrator' : member.permissions.has('ManageGuild') ? 'Manager' : null;
    if (standing) card.addFields({ name: 'Standing', value: standing, inline: true });
    const shown = roles.slice(0, 20).join(' ');
    card.addFields({ name: `Roles (${roles.length})`, value: truncate(`${shown || 'None'}${roles.length > 20 ? ` and ${roles.length - 20} more` : ''}`, 1024) });
    return ctx.reply(card);
  },
};

export const serverstatsCommand: CommandDef = {
  name: 'serverstats', description: 'Shows details about this server', category: 'utility', aliases: ['serverstatistics', 'guildstats', 'stats', 'serverinfo', 'guildinfo'],
  execute: (ctx) => {
    const { guild } = ctx;
    const count = (...types: ChannelType[]) => guild.channels.cache.filter((c) => types.includes(c.type)).size;
    const bots = guild.members.cache.filter((m) => m.user.bot).size;
    const card = embed(safeText(guild.name, 100)).addFields(
      { name: 'Members', value: formatNumber(guild.memberCount), inline: true },
      { name: 'Bots seen', value: formatNumber(bots), inline: true },
      { name: 'Owner', value: `<@${guild.ownerId}>`, inline: true },
      { name: 'Text channels', value: String(count(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum)), inline: true },
      { name: 'Voice channels', value: String(count(ChannelType.GuildVoice, ChannelType.GuildStageVoice)), inline: true },
      { name: 'Roles', value: String(Math.max(0, guild.roles.cache.size - 1)), inline: true },
      { name: 'Boosts', value: `${guild.premiumSubscriptionCount ?? 0} (level ${guild.premiumTier === GuildPremiumTier.None ? 0 : guild.premiumTier})`, inline: true },
      { name: 'Emojis', value: String(guild.emojis.cache.size), inline: true },
      { name: 'Created', value: `${when(guild.createdTimestamp, 'D')} (${when(guild.createdTimestamp)})` },
    ).setFooter({ text: `ID ${guild.id}` });
    const icon = guild.iconURL({ size: 256 });
    return ctx.reply(icon ? card.setThumbnail(icon) : card);
  },
};
