import { readFileSync } from 'node:fs';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import type { App } from '../../core/app.js';
import { formatDuration } from '../../core/duration.js';
import { formatNumber } from '../../core/text.js';
import type { CommandDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { inviteUrlFor } from '../../web/invite.js';

export const WEBSITE = 'https://bot.dtempire.com';
const VERSION = (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

function links(app: App) {
  const button = (label: string, url: string) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);
  const support = app.env.SUPPORT_SERVER_URL;
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(button('Invite the bot', inviteUrlFor(app.env.CLIENT_ID)), button('Website', WEBSITE), ...(support ? [button('Support server', support)] : []))];
}

export const infoCommand: CommandDef = {
  name: 'info', description: 'About this bot, with links', category: 'utility', aliases: ['about', 'botinfo', 'aboutme'],
  execute: (ctx) => {
    const { client, registry } = ctx.app;
    const members = client.guilds.cache.reduce((sum, g) => sum + (g.memberCount ?? 0), 0);
    const commands = [...registry.commands.values()].filter((c) => !c.def.ownerOnly).length;
    return ctx.reply({
      embeds: [embed('DTEmpire', 'Moderation, music, economy, levels, tickets and more. Change settings with commands or on the website.').addFields(
        { name: 'Version', value: VERSION, inline: true },
        { name: 'Servers', value: formatNumber(client.guilds.cache.size), inline: true },
        { name: 'Members', value: formatNumber(members), inline: true },
        { name: 'Commands', value: String(commands), inline: true },
        { name: 'Online for', value: formatDuration(Date.now() - ctx.app.startedAt), inline: true },
        { name: 'Made by', value: 'DargoTamber', inline: true },
      )],
      components: links(ctx.app),
    });
  },
};

export const inviteCommand: CommandDef = {
  name: 'invite', description: 'Links to add the bot or get support', category: 'utility', aliases: ['supportserver', 'invitelink'],
  execute: (ctx) => ctx.reply({ embeds: [embed('Add DTEmpire', 'The invite asks only for the permissions its features use, never Administrator. You can untick any of them.')], components: links(ctx.app) }),
};

export const uptimeCommand: CommandDef = {
  name: 'uptime', description: 'How long the bot has been online, and its ping', category: 'utility', aliases: ['status', 'ping'],
  execute: (ctx) => {
    const ping = ctx.app.client.ws.ping;
    return ctx.reply(embed('Online').addFields(
      { name: 'Uptime', value: formatDuration(Date.now() - ctx.app.startedAt), inline: true },
      { name: 'Ping', value: ping >= 0 ? `${Math.round(ping)} ms` : 'Measuring', inline: true },
      { name: 'Memory', value: `${Math.round(process.memoryUsage().rss / 1_048_576)} MB`, inline: true },
    ));
  },
};
