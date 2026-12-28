import { MessageFlags } from 'discord.js';
import type { App } from '../../../core/app.js';
import { coreSettings } from '../../../core/coreSettings.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef, ComponentInteraction, SubcommandDef } from '../../../core/types.js';
import { bankView, helpView, jobsView, leaderboardView, lotteryView, profileView, propertyPages, whoOf } from '../views.js';
import { bankCommands } from './bank.js';
import { earningCommands, workView } from './earning.js';
import { runFallback } from './legacy.js';
import { publicCommands } from './public.js';
import { socialCommands } from './social.js';

const subcommands: readonly SubcommandDef[] = [...earningCommands, ...socialCommands, ...bankCommands, ...publicCommands];

export const economyCommand: CommandDef = {
  name: 'economy',
  description: 'Play money: jobs, property, bank, lottery and games',
  category: 'Economy',
  aliases: ['eco', 'money', 'rich'],
  subcommands,
  // Prefix only: `^economy` alone and the old one-word subcommands arrive here.
  options: [
    { name: 'action', description: 'Subcommand', type: 'string' },
    { name: 'details', description: 'Its options', type: 'string' },
  ],
  execute: (ctx, args) => runFallback(subcommands, ctx, args),
};

/** Dashboard buttons. Each acts on the account of whoever clicks, and answers only them. */
export async function dashboardButton(app: App, interaction: ComponentInteraction, params: string[]): Promise<void> {
  if (!interaction.inCachedGuild()) return;
  const { guild, user, member } = interaction;
  if (app.settings.get(guild.id, coreSettings).disabledCommands.includes('economy')) throw new UserError('That command is turned off in this server.');
  const who = whoOf(guild, user);
  const view = () => {
    switch (params[0]) {
      case 'work': return workView(app, member);
      case 'bank': return bankView(app, who);
      case 'properties': return propertyPages(app, who)[0]!;
      case 'lottery': return lotteryView(app, who);
      case 'jobs': return jobsView(app, who);
      case 'leaderboard': return leaderboardView(app, guild);
      case 'profile': return profileView(app, guild, user);
      case 'help': return helpView(app, guild.id, app.dispatcher.prefixFor(guild.id));
      default: throw new UserError('This button no longer works.');
    }
  };
  await interaction.reply({ embeds: [view()], flags: MessageFlags.Ephemeral });
}
