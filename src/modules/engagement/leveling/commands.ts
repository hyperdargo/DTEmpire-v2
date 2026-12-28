import { AttachmentBuilder, type GuildMember } from 'discord.js';
import type { Ctx } from '../../../core/context.js';
import type { Args } from '../../../core/args.js';
import type { CommandDef, SubcommandDef } from '../../../core/types.js';
import { formatNumber, safeText } from '../../../core/text.js';
import { embed } from '../../../ui/embeds.js';
import { paginate } from '../../../ui/interactive.js';
import { levelingSettings } from '../settings.js';
import { levelAdminCommands } from './adminCommands.js';
import { canRenderText, fetchAvatar, renderRankCard } from './card.js';
import { levelForXp, progress, xpForLevel } from './maths.js';
import { levelStore } from './service.js';

async function show(ctx: Ctx, args: Args): Promise<void> {
  const user = args.user('user') ?? ctx.user;
  if (user.bot) { await ctx.fail('Bots do not earn XP.'); return; }
  const member: GuildMember | undefined = user.id === ctx.user.id ? ctx.member : await args.member('user');
  const name = member?.displayName ?? user.displayName;
  const store = levelStore(ctx.app);
  const { xp, messages, voiceMinutes } = store.get(ctx.guild.id, user.id);
  const rank = store.rank(ctx.guild.id, user.id);
  const at = progress(xp);
  if (canRenderText()) {
    try {
      const png = await renderRankCard({ name, rank, xp, progress: at, avatar: await fetchAvatar(ctx.app, user) });
      await ctx.reply({ files: [new AttachmentBuilder(png, { name: 'rank.png', description: `${name}: level ${at.level}, ${xp} XP` })] });
      return;
    } catch (err) { ctx.app.log.warn({ err }, 'rank card failed, sending text'); }
  }
  await ctx.reply(embed(`${safeText(name, 60)}, level ${at.level}`, `${formatNumber(at.into)} of ${formatNumber(at.needed)} XP to level ${at.level + 1}`).addFields(
    { name: 'Rank', value: rank ? `#${rank}` : 'Not ranked yet', inline: true },
    { name: 'Total XP', value: formatNumber(xp), inline: true },
    { name: 'Activity', value: `${formatNumber(messages)} messages, ${formatNumber(voiceMinutes)} voice minutes`, inline: true },
  ));
}

async function leaderboard(ctx: Ctx): Promise<void> {
  const rows = levelStore(ctx.app).top(ctx.guild.id, 100);
  if (!rows.length) { await ctx.fail('Nobody has earned XP in this server yet.'); return; }
  const lines = rows.map((row, i) => `**${i + 1}.** <@${row.userId}> level ${levelForXp(row.xp)}, ${formatNumber(row.xp)} XP`);
  const pages = Array.from({ length: Math.ceil(lines.length / 10) }, (_, i) => embed('XP leaderboard', lines.slice(i * 10, i * 10 + 10).join('\n')));
  await paginate(ctx, pages);
}

async function info(ctx: Ctx): Promise<void> {
  const config = ctx.app.settings.get(ctx.guild.id, levelingSettings);
  const store = levelStore(ctx.app);
  if (!config.enabled) { await ctx.reply(embed('Leveling', 'Leveling is off in this server.')); return; }
  const rewards = store.rewards(ctx.guild.id).map((r) => `Level ${r.level}: <@&${r.roleId}>`);
  const boosts = store.multipliers(ctx.guild.id).map((m) => `${m.kind === 'role' ? `<@&${m.targetId}>` : `<#${m.targetId}>`} x${m.multiplier}`);
  const levels = [2, 5, 10, 25, 50].map((l) => `Level ${l}: ${formatNumber(xpForLevel(l))} XP`);
  await ctx.reply(embed('Leveling', [
    `A message earns ${config.messageXp} XP, at most once every ${config.cooldownSeconds} seconds.`,
    `Voice earns ${config.voiceXp} XP a minute while at least one other person is listening.`,
    ...(config.multiplier !== 1 ? [`Server multiplier: x${config.multiplier}`] : []),
  ].join('\n')).addFields(
    { name: 'Total XP needed', value: levels.join('\n'), inline: true },
    ...(rewards.length ? [{ name: 'Reward roles', value: rewards.join('\n').slice(0, 1024), inline: true }] : []),
    ...(boosts.length ? [{ name: 'Multipliers', value: boosts.join('\n').slice(0, 1024), inline: true }] : []),
  ));
}

const memberCommands: readonly SubcommandDef[] = [
  { name: 'show', description: 'Show your rank card, or someone else\'s', options: [{ name: 'user', description: 'Whose level to show', type: 'user' }], cooldown: 5, defer: true, botPermissions: ['AttachFiles', 'EmbedLinks'], execute: show },
  { name: 'leaderboard', aliases: ['lb', 'top'], description: 'Members with the most XP', cooldown: 5, execute: leaderboard },
  { name: 'info', description: 'How XP, rewards and multipliers work here', execute: info },
];

export const levelCommand: CommandDef = {
  name: 'level',
  description: 'Levels, leaderboard and XP settings',
  category: 'engagement',
  aliases: ['rank', 'xp', 'levels'],
  defaultSubcommand: 'show',
  subcommands: [...memberCommands, ...levelAdminCommands],
};
