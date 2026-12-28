import type { ImportContext } from './context.js';
import { list, rec } from './values.js';

const HANDLED = new Set([
  'guildConfigs', 'userEconomy', 'properties', 'jobs', 'lottery', 'autoLottery', 'lotteryJackpots', 'fixedDeposits', 'loans', 'serverTaxPool', 'warnings', 'mutes', 'giveaways', 'giveawayPingRole',
  'polls', 'suggestions', 'birthdays', 'reactionRoles', 'stickyMessages', 'tickets', 'ticketSystems', 'ticketLogs',
]);
const WHY: Readonly<Record<string, string>> = {
  snipes: 'deleted messages (v3 keeps these in memory only, for privacy)',
  transactions: 'transaction history (only the last 100 per server were kept; balances are complete, the old files are in the backup)',
  lotteryTimers: 'lottery timers (v3 starts a new 10 minute draw)',
};
const FILES: Readonly<Record<string, string>> = { 'users.json': 'AI chat memory of the old bot', 'bot.json': 'settings of the old AI bot' };

const size = (v: unknown): number => (Array.isArray(v) ? v.length : typeof v === 'object' && v !== null ? Object.keys(v).length : v === null || v === undefined ? 0 : 1);

/** Everything in the old data that no importer looked at. */
export function reportLeftovers(ctx: ImportContext): void {
  for (const [key, value] of Object.entries(ctx.source.database)) {
    if (HANDLED.has(key)) {
      if (size(value) && Object.keys(rec(value)).length === 0) ctx.report.notImported(`"${key}" does not have the expected form`, undefined, size(value));
      continue;
    }
    const count = key === 'transactions' ? Object.values(rec(value)).reduce((n: number, rows) => n + list(rows).length, 0) : size(value);
    ctx.report.notImported(WHY[key] ?? `unknown data "${key.slice(0, 60)}"`, undefined, count);
  }
  for (const file of ctx.source.otherFiles) ctx.report.notImported(`file ${file}: ${FILES[file] ?? 'not used by the import'}`);
  ctx.report.notImported('dangerous keys such as __proto__', undefined, ctx.source.rejectedKeys);
}
