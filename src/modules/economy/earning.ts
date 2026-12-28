import { UserError } from '../../core/errors.js';
import { DAY, TAX_BPS, WORK_COOLDOWN, WORK_MAX_BONUS, WORK_XP, jobById, type JobInfo } from './catalog.js';
import { garnish, settleDefault } from './loan.js';
import { account, claimCooldown, ensureAccount, move, tx, type Eco, type Who } from './store.js';
import { chargeTax } from './tax.js';

export interface WorkResult { job: JobInfo; bonus: number; gross: number; tax: number; takeHome: number; loan: { paid: number; remaining: number } | undefined; seized: number | undefined }

export function work(eco: Eco, who: Who): WorkResult {
  const seized = settleDefault(eco, who);
  return tx(eco, () => {
    const job = jobById(account(eco, who).job);
    if (!job) throw new UserError('You need a job first. See `economy jobs`, then `economy apply`.');
    claimCooldown(eco, who, 'last_work', WORK_COOLDOWN, 'work');
    const bonus = eco.rand(Math.min(WORK_MAX_BONUS, job.salary));
    const gross = job.salary + bonus;
    move(eco, who, 'work', gross, 0, { job: job.id, bonus });
    const tax = chargeTax(eco, who, gross, TAX_BPS.job, 'work');
    const loan = garnish(eco, who, gross - tax);
    eco.db.prepare('UPDATE economy_accounts SET job_experience = job_experience + ? WHERE guild_id = ? AND user_id = ?').run(WORK_XP, who.guildId, who.userId);
    return { job, bonus, gross, tax, takeHome: gross - tax - (loan?.paid ?? 0), loan, seized };
  });
}

export function applyForJob(eco: Eco, who: Who, jobId: string, playerLevel: number): JobInfo {
  const job = jobById(jobId.toLowerCase());
  if (!job) throw new UserError('There is no such job. See `economy jobs`.');
  if (playerLevel < job.level) throw new UserError(`**${job.name}** needs level ${job.level}. You are level ${playerLevel}.`);
  return tx(eco, () => {
    ensureAccount(eco, who);
    if (account(eco, who).job === job.id) throw new UserError(`You already work as **${job.name}**.`);
    eco.db.prepare('UPDATE economy_accounts SET job = ?, job_experience = 0 WHERE guild_id = ? AND user_id = ?').run(job.id, who.guildId, who.userId);
    return job;
  });
}

/** 5% extra per streak day, up to 150%. */
export const dailyReward = (base: number, streak: number): number => base + Math.floor((base * Math.min(streak, 30) * 5) / 100);

export function daily(eco: Eco, who: Who, base: number): { coins: number; streak: number; xp: number; points: number } {
  return tx(eco, () => {
    const before = account(eco, who);
    claimCooldown(eco, who, 'last_daily', DAY, 'check in');
    const streak = eco.now() - before.last_daily <= 2 * DAY ? before.daily_streak + 1 : 1;
    const coins = dailyReward(base, streak);
    const points = 1 + Math.floor(streak / 7);
    move(eco, who, 'daily', coins, 0, { streak });
    eco.db.prepare('UPDATE economy_accounts SET daily_streak = ?, reputation = reputation + ? WHERE guild_id = ? AND user_id = ?').run(streak, points, who.guildId, who.userId);
    return { coins, streak, xp: 50 + eco.rand(51), points };
  });
}
