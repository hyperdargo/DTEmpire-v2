import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type EmbedBuilder, type Guild, type User } from 'discord.js';
import type { App } from '../../core/app.js';
import { formatNumber, safeText, truncate } from '../../core/text.js';
import { embed } from '../../ui/embeds.js';
import { expectedInterest, listDeposits } from './bank.js';
import { BANK_BPS_PER_DAY, JOBS, MAX_TICKETS, PROPERTIES, PROPERTY_TYPES, TICKET_PRICE, jobById, type PropertyType } from './catalog.js';
import { getLoan, maxLoan, propertyValue, settleDefault } from './loan.js';
import { autoNumbers, autoRoundPrice, currentJackpot, getLottery, tickets, ticketsOf } from './lottery.js';
import { dailyIncome, listProperties } from './property.js';
import { ecoOf, moneyOf, playerLevel, settingsOf } from './runtime.js';
import { account, leaderboard, recentLedger, settleInterest, share, type LedgerRow, type Who } from './store.js';
import { taxPool } from './tax.js';

const TYPE_LABEL: Record<PropertyType, string> = { house: 'Houses', shop: 'Shops', land: 'Land', business: 'Businesses' };
const field = (name: string, value: string | number, inline = true) => ({ name, value: String(value), inline });
const at = (ms: number, style: 'R' | 'F' = 'R') => `<t:${Math.floor(ms / 1000)}:${style}>`;
export const whoOf = (guild: Guild, user: Pick<User, 'id'>): Who => ({ guildId: guild.id, userId: user.id });

export function dashboardView(app: App, guild: Guild, user: User, prefix: string) {
  const eco = ecoOf(app), who = whoOf(guild, user), money = moneyOf(app, guild.id);
  const me = account(eco, who), job = jobById(me.job), owned = listProperties(eco, who), value = propertyValue(eco, who);
  const view = embed('Economy', `Play money for ${safeText(user.displayName, 80)}.`).addFields(
    field('Wallet', money(me.wallet)), field('Bank', money(me.bank)), field('Net worth', money(me.wallet + me.bank + value)),
    field('Job', job?.name ?? 'Unemployed'), field('Properties', owned.length), field('Daily income', money(dailyIncome(owned))),
  ).setFooter({ text: `${prefix}economy help lists every command` });
  const button = (action: string, label: string, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`economy:go:${action}`).setLabel(label).setStyle(style);
  const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);
  return {
    embeds: [view],
    components: [
      row(button('work', 'Work', ButtonStyle.Primary), button('bank', 'Bank'), button('properties', 'Properties'), button('lottery', 'Lottery')),
      row(button('jobs', 'Jobs'), button('leaderboard', 'Leaderboard'), button('profile', 'Profile'), button('help', 'Help')),
    ],
  };
}

export function jobsView(app: App, who: Who): EmbedBuilder {
  const money = moneyOf(app, who.guildId), level = playerLevel(app, who), current = account(ecoOf(app), who).job;
  const lines = JOBS.map((job) => `**${job.name}** \`${job.id}\` ${money(job.salary)} per shift, ${level >= job.level ? 'available' : `needs level ${job.level}`}${job.id === current ? ' (your job)' : ''}`);
  return embed('Jobs', lines.join('\n')).setFooter({ text: `You are level ${level}. You can work every 8 hours.` });
}

export function catalogView(app: App, guildId: string, type?: PropertyType): EmbedBuilder {
  const money = moneyOf(app, guildId);
  const view = embed('Property for sale', 'Buy with `economy buy <property>`, for example `economy buy small_land`. Each house needs a free place on your land.');
  for (const kind of type ? [type] : PROPERTY_TYPES) {
    const lines = PROPERTIES.filter((p) => p.type === kind).map((p) => `**${p.name}** \`${p.id}\` ${money(p.price)}${p.daily ? `, earns ${money(p.daily)} a day` : ''}, ${p.note}`);
    view.addFields(field(TYPE_LABEL[kind], lines.join('\n'), false));
  }
  return view;
}

export function propertyPages(app: App, who: Who): EmbedBuilder[] {
  const eco = ecoOf(app), money = moneyOf(app, who.guildId);
  settleDefault(eco, who);
  const owned = listProperties(eco, who);
  if (!owned.length) return [embed('Your properties', 'You own nothing yet. `economy buy` shows what is for sale.')];
  const lines = PROPERTY_TYPES.flatMap((type) => owned.filter((p) => p.info.type === type)
    .map((p, index) => `\`${type} ${index}\` **${p.info.name}** ${money(p.info.price)}${p.info.daily ? `, ${money(p.info.daily)} a day` : ''}`));
  const loan = getLoan(eco, who);
  const footer = `Value ${money(propertyValue(eco, who))}, income ${money(dailyIncome(owned))} a day. ${loan ? 'Locked by your loan.' : 'Sell with: economy sell <type> <number>'}`;
  return chunk(lines, 15).map((page) => embed('Your properties', page.join('\n')).setFooter({ text: footer }));
}
const chunk = <T>(items: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

export function bankView(app: App, who: Who): EmbedBuilder {
  const eco = ecoOf(app), money = moneyOf(app, who.guildId);
  settleDefault(eco, who);
  const interest = settleInterest(eco, who);
  const me = account(eco, who), loan = getLoan(eco, who);
  const view = embed('Bank', interest ? `You received ${money(interest)} interest.` : undefined).addFields(
    field('Wallet', money(me.wallet)), field('Bank', money(me.bank)), field('Next interest', `${money(share(me.bank, BANK_BPS_PER_DAY))} (1% a day)`),
    field('Property income', `${money(dailyIncome(listProperties(eco, who)))} a day`),
  );
  if (loan) view.addFields(field('Loan', `${money(loan.remaining)} due ${at(loan.defaultsAt)}`));
  return view.setFooter({ text: 'economy bank deposit, withdraw or collect. Interest builds up for at most 30 days.' });
}

export function depositPages(app: App, who: Who): EmbedBuilder[] {
  const eco = ecoOf(app), money = moneyOf(app, who.guildId), now = eco.now();
  const lines = listDeposits(eco, who).map((fd, i) => `**${i + 1}.** ${money(fd.amount)} for ${fd.days}d, pays ${money(expectedInterest(fd))}, ${fd.unlocks_at <= now ? 'ready' : `unlocks ${at(fd.unlocks_at)}`}`);
  if (!lines.length) return [embed('Fixed deposits', 'You have none. `economy fd create <amount> <days>` locks bank money for 3% a day.')];
  return chunk(lines, 15).map((page) => embed('Fixed deposits', page.join('\n')).setFooter({ text: 'economy fd withdraw <number>' }));
}

export function loanView(app: App, who: Who): EmbedBuilder {
  const eco = ecoOf(app), money = moneyOf(app, who.guildId), loan = getLoan(eco, who);
  if (!loan) return embed('Loan', `You have no loan. You can borrow up to ${money(maxLoan(eco, who))}, 80% of your property value.`);
  return embed('Loan', `Your properties are locked. If this is not repaid by ${at(loan.defaultsAt, 'F')}, all of them are taken.`).addFields(
    field('Borrowed', money(loan.principal)), field('Interest', money(loan.interest)), field('Repaid', money(loan.repaid)), field('Still owed', money(loan.remaining)),
  );
}

export function lotteryView(app: App, who: Who): EmbedBuilder {
  const eco = ecoOf(app), money = moneyOf(app, who.guildId), lottery = getLottery(eco, who.guildId), sold = tickets(eco, who.guildId);
  const mine = ticketsOf(eco, who);
  return embed('Lottery', `Pick a number from 1 to 100. The draw runs 10 minutes after the first ticket. If nobody wins, the jackpot rolls over.`).addFields(
    field('Jackpot', money(currentJackpot(eco, who.guildId))), field('Ticket', money(TICKET_PRICE)), field('Sold', `${sold.length} to ${new Set(sold.map((t) => t.user_id)).size} players`),
    field('Draw', lottery.draw_at ? at(lottery.draw_at) : 'starts with the first ticket'), field('Your numbers', mine.map((n) => `#${n}`).join(', ') || `none (up to ${MAX_TICKETS})`),
  ).setFooter({ text: 'economy lottery buy <number>' });
}

export function lotteryResultView(app: App, guildId: string): EmbedBuilder {
  const eco = ecoOf(app), money = moneyOf(app, guildId), last = getLottery(eco, guildId);
  const view = embed('Last lottery draw');
  if (last.last_drawn_at === null) view.setDescription('No draw yet.');
  else view.addFields(field('Number', `#${last.last_number}`), field('Jackpot', money(last.last_pot ?? 0)), field('Winner', last.last_winner_id ? `<@${last.last_winner_id}>` : 'nobody, rolled over'), field('When', at(last.last_drawn_at)));
  return view.addFields(field('Current jackpot', money(currentJackpot(eco, guildId))));
}

export function autoView(app: App, who: Who): EmbedBuilder {
  const eco = ecoOf(app), money = moneyOf(app, who.guildId), numbers = autoNumbers(eco, who);
  if (!numbers.length) return embed('Auto tickets', 'You have none. `economy lottery auto on <number>` buys that number every round.');
  const price = autoRoundPrice(numbers.length), { wallet } = account(eco, who);
  const note = wallet >= price ? 'Your wallet covers the next round.' : 'Your wallet can\'t cover all of them, so only the first number is tried for the usual single price.';
  return embed('Auto tickets', note).addFields(field('Numbers', numbers.map((n) => `#${n}`).join(', ')), field('Per round', money(price)))
    .setFooter({ text: '2,000 each for 1-3 numbers, 4,000 each for 4-5. A win in the server clears all auto tickets.' });
}

export function taxView(app: App, guildId: string): EmbedBuilder {
  const pool = taxPool(ecoOf(app), guildId), money = moneyOf(app, guildId), { taxChannelId } = settingsOf(app, guildId);
  return embed('Tax pool', 'When the pool reaches the threshold it becomes a giveaway.').addFields(
    field('Pool', money(pool.amount)), field('Threshold', money(pool.threshold)), field('Progress', `${Math.floor((pool.amount / pool.threshold) * 100)}%`),
    field('Giveaway waiting', pool.pending ? money(pool.pending) : 'none'), field('Channel', taxChannelId ? `<#${taxChannelId}>` : 'not set'), field('Collected in total', money(pool.total_collected)),
  );
}

export function leaderboardView(app: App, guild: Guild): EmbedBuilder {
  const money = moneyOf(app, guild.id);
  const lines = leaderboard(ecoOf(app), guild.id).map((r, i) => `**${i + 1}.** <@${r.user_id}> ${money(r.worth)}\nwallet ${money(r.wallet)}, bank ${money(r.bank)}, property ${money(r.properties)}`);
  return embed(`Richest in ${safeText(guild.name, 100)}`, lines.join('\n') || 'Nobody has played yet.');
}

const LEDGER_LABEL: Record<string, string> = {
  start: 'Starting money', import: 'Carried over', work: 'Salary', tax: 'Tax', tax_payment: 'Tax payment', fee: 'Transfer fee', loan: 'Loan', loan_garnish: 'Loan payment from salary',
  loan_repayment: 'Loan repayment', loan_default: 'Loan default', deposit: 'Deposit', withdraw: 'Withdrawal', interest: 'Bank interest', fd_create: 'Fixed deposit', fd_withdraw: 'Fixed deposit back',
  fd_interest: 'Fixed deposit interest', rent: 'Property income', buy: 'Property bought', sell: 'Property sold', daily: 'Daily check-in', pay_sent: 'Payment sent', pay_received: 'Payment received',
  steal: 'Stolen money', stolen: 'Stolen from you', steal_fine: 'Fine', race_bet: 'Race bet', race_win: 'Race win', football_bet: 'Football bet', football_win: 'Football win', gamble_bet: 'Gamble bet',
  gamble_win: 'Gamble win', lottery_ticket: 'Lottery ticket', auto_ticket: 'Auto ticket', lottery_win: 'Lottery win', tax_giveaway: 'Tax giveaway', service: 'Other',
};
function ledgerLine(app: App, guildId: string, row: LedgerRow): string {
  const amount = row.wallet_delta || row.bank_delta;
  return `${LEDGER_LABEL[row.type] ?? row.type}: ${amount > 0 ? '+' : ''}${moneyOf(app, guildId)(amount)} ${at(row.created_at)}`;
}

export function profileView(app: App, guild: Guild, user: User): EmbedBuilder {
  const eco = ecoOf(app), who = whoOf(guild, user), money = moneyOf(app, guild.id);
  const me = account(eco, who), job = jobById(me.job), owned = listProperties(eco, who), value = propertyValue(eco, who);
  const view = embed(`Economy profile of ${safeText(user.displayName, 80)}`).setThumbnail(user.displayAvatarURL()).addFields(
    field('Wallet', money(me.wallet)), field('Bank', money(me.bank)), field('Net worth', money(me.wallet + me.bank + value)),
    field('Job', job ? `${job.name}, ${money(job.salary)} per shift` : 'Unemployed'), field('Job XP', formatNumber(me.job_experience)), field('Streak', `${me.daily_streak} days`),
    field('Properties', `${owned.length} worth ${money(value)}`), field('Daily income', money(dailyIncome(owned))), field('Points', formatNumber(me.reputation)),
    field('Lottery numbers', ticketsOf(eco, who).map((n) => `#${n}`).join(', ') || 'none'),
  );
  const recent = recentLedger(eco, who, 5).map((row) => ledgerLine(app, guild.id, row));
  return recent.length ? view.addFields(field('Recent', truncate(recent.join('\n'), 1024), false)) : view;
}

export function helpView(app: App, guildId: string, prefix: string): EmbedBuilder {
  const { gambling, stealing, maxBet, fullTaxes } = settingsOf(app, guildId), money = moneyOf(app, guildId);
  const list = (...items: string[]) => items.map((item) => `\`${prefix}economy ${item}\``).join('\n');
  const bets = `Payouts include your stake. Minimum bet ${money(50)} to ${money(100)}, ${maxBet ? `highest bet ${money(maxBet)}` : 'no highest bet'}.${fullTaxes ? ' 15% tax on what you win.' : ''}`;
  const view = embed('Economy help', 'This is **play money**. It can\'t be bought, sold or exchanged for anything of real value.').addFields(
    field('Earn', list('work', 'jobs', 'apply <job>', 'daily', 'streak'), false),
    field('Property', `${list('buy [property]', 'properties', 'sell <type> <number>', 'bank collect')}\nProperty income is paid once per 24 hours.`, false),
    field('Bank', `${list('bank deposit [amount]', 'bank withdraw [amount]', 'fd create <amount> <days>', 'fd withdraw [number]', 'loan apply <amount>', 'loan repay <amount>')}\nBank money earns 1% a day, fixed deposits 3%. Loans must be repaid within 7 days or you lose all your properties.`, false),
    field('People', `${list('pay <user> <amount>', ...(stealing ? ['steal <user>'] : []), 'profile [user]', 'leaderboard')}\nPayments cost 5% tax, plus a 2% fee above ${money(50_000)}.`, false),
  );
  if (gambling) view.addFields(field('Games', `${list('race <amount>', 'football <amount> <red|blue>', 'gamble <amount>', 'lottery buy <number>', 'lottery auto on <number>')}\n${bets}`, false));
  return view.addFields(field('Taxes', list('tax status', 'tax pay <amount>', 'tax channel <channel>', 'tax trigger'), false));
}
