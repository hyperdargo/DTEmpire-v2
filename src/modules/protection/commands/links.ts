import { ChannelType, PermissionFlagsBits } from 'discord.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { domainOf } from '../automod/links.js';
import { missingNote } from '../guards.js';
import { saveAs } from '../save.js';
import { automodSettings, type AutomodSettings } from '../settings.js';

const get = (ctx: Ctx) => ctx.app.settings.get(ctx.guild.id, automodSettings);
const save = (ctx: Ctx, patch: Partial<AutomodSettings>) => saveAs(ctx, automodSettings, patch);
const channelOption: OptionDef = { name: 'channel', description: 'The channel or category', type: 'channel', required: true, channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia, ChannelType.GuildVoice, ChannelType.GuildStageVoice, ChannelType.GuildCategory] };
const domainOption: OptionDef = { name: 'domain', description: 'Such as example.com', type: 'string', required: true, maxLength: 300 };
const readDomain = (text: string) => {
  const domain = domainOf(text);
  if (!domain) throw new UserError('Write a domain such as `example.com`.');
  return domain;
};
const HINT = 'Links are not blocked yet. Turn that on with `/links enable`.';

async function show(ctx: Ctx): Promise<void> {
  const { linksEnabled, linkChannels, linkDomains } = get(ctx);
  const known = linkChannels.filter((c) => ctx.guild.channels.cache.has(c));
  await ctx.reply(embed('Links', linksEnabled ? 'Links are blocked, except in the places below.' : HINT).addFields(
    { name: 'Channels', value: known.slice(0, 40).map((c) => `<#${c}>`).join(' ') || 'None' },
    { name: 'Domains allowed everywhere', value: linkDomains.map((d) => `\`${d}\``).join(' ').slice(0, 1_000) || 'None' },
  ));
}

export const linksCommand: CommandDef = {
  name: 'links', description: 'Choose where links are allowed', category: 'protection', aliases: ['mod linkchannel', 'mod linkprotection'],
  // Keeps the old `mod linkchannel #channel` working, and without a channel it shows the list.
  userPermissions: [PermissionFlagsBits.ManageGuild], defaultSubcommand: 'add',
  subcommands: [
    { name: 'add', description: 'Allow links in a channel. Shows the list when empty', options: [{ ...channelOption, required: false }], execute: async (ctx, args) => {
      const channel = args.channel('channel');
      if (!channel) return show(ctx);
      const { linkChannels, linksEnabled } = get(ctx);
      if (linkChannels.includes(channel.id)) throw new UserError('Links are already allowed there.');
      save(ctx, { linkChannels: [...linkChannels, channel.id] });
      await ctx.success(`Links are allowed in ${channel}.${linksEnabled ? '' : `\n${HINT}`}`);
    } },
    { name: 'remove', description: 'Stop allowing links in a channel', options: [channelOption], execute: async (ctx, args) => {
      const channel = args.channelReq('channel');
      const { linkChannels } = get(ctx);
      if (!linkChannels.includes(channel.id)) throw new UserError('That channel is not on the list.');
      save(ctx, { linkChannels: linkChannels.filter((c) => c !== channel.id) });
      await ctx.success(`Links are no longer allowed in ${channel}.`);
    } },
    { name: 'list', aliases: ['settings'], description: 'Show where links are allowed', execute: show },
    { name: 'enable', description: 'Block links outside the allowed places', execute: async (ctx) => {
      save(ctx, { linksEnabled: true });
      await ctx.success(`Links are now blocked outside allowed channels and domains.${missingNote(ctx.guild, [PermissionFlagsBits.ManageMessages])}`);
    } },
    { name: 'disable', description: 'Stop blocking links', execute: async (ctx) => { save(ctx, { linksEnabled: false }); await ctx.success('Links are allowed everywhere. Invite links have their own automod rule.'); } },
    { group: 'domain', name: 'add', description: 'Allow a domain and its subdomains everywhere', options: [domainOption], execute: async (ctx, args) => {
      const domain = readDomain(args.strReq('domain'));
      const { linkDomains } = get(ctx);
      if (linkDomains.includes(domain)) throw new UserError('That domain is already allowed.');
      save(ctx, { linkDomains: [...linkDomains, domain] });
      await ctx.success(`Links to \`${domain}\` are allowed everywhere.`);
    } },
    { group: 'domain', name: 'remove', description: 'Stop allowing a domain', options: [domainOption], execute: async (ctx, args) => {
      const domain = readDomain(args.strReq('domain'));
      const { linkDomains } = get(ctx);
      if (!linkDomains.includes(domain)) throw new UserError('That domain is not on the list.');
      save(ctx, { linkDomains: linkDomains.filter((d) => d !== domain) });
      await ctx.success(`\`${domain}\` is no longer allowed everywhere.`);
    } },
  ],
};
