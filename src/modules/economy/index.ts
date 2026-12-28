import type { BotModule } from '../../core/types.js';
import { autoStartDraws, joinTaxDraw, lotteryJob, taxDrawJob } from './announce.js';
import { dashboardButton, economyCommand } from './commands/index.js';
import { pruneLedger } from './ledger.js';
import { LOTTERY_JOB, resumeLotteries } from './lottery.js';
import { createService, ecoOf } from './runtime.js';
import { economyMigrations } from './schema.js';
import { economySettings } from './settings.js';
import { TAX_JOB, openDraws, scheduleDraw } from './tax.js';

export const economyModule: BotModule = {
  id: 'economy',
  name: 'Economy',
  description: 'Play money with jobs, property, banking, a lottery and betting games.',
  commands: [economyCommand],
  components: [{ id: 'economy:go', run: dashboardButton }, { id: 'economy:taxjoin', run: joinTaxDraw }],
  jobs: { [LOTTERY_JOB]: lotteryJob, [TAX_JOB]: taxDrawJob },
  intervals: [{ name: 'tax-giveaways', everyMs: 30_000, run: autoStartDraws }, { name: 'ledger-prune', everyMs: 600_000, run: pruneLedger }],
  migrations: economyMigrations,
  settings: [economySettings],
  setup: (app) => app.services.provide('economy', createService(app)),
  ready: (app) => {
    const eco = ecoOf(app);
    resumeLotteries(eco);
    for (const draw of openDraws(eco)) scheduleDraw(eco, draw);
  },
};
