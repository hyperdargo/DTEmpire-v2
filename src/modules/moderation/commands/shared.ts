import type { Ctx } from '../../../core/context.js';
import { formatDuration } from '../../../core/duration.js';
import { UserError } from '../../../core/errors.js';
import type { OptionDef } from '../../../core/types.js';
import type { Action, Outcome } from '../actions.js';

export const CATEGORY = 'Moderation';
export const userOption = (description: string): OptionDef => ({ name: 'user', type: 'user', description, required: true });
export const reasonOption: OptionDef = { name: 'reason', type: 'string', description: 'Why, shown to them and kept in the case', maxLength: 400 };

const DELETE_DAYS = [0, 1, 2, 3, 4, 5, 6, 7];
/** Text values so that a reason starting with a number is never read as days to delete. */
export const deleteOption: OptionDef = {
  name: 'delete_days', type: 'string', description: 'Also delete their recent messages (with the prefix: del1 to del7)',
  choices: DELETE_DAYS.map((n) => ({ name: n === 0 ? 'None' : `${n} day${n === 1 ? '' : 's'}`, value: `del${n}` })),
};
export const readDeleteDays = (value: string | undefined, fallback: number): number => (value ? Number(value.slice(3)) : fallback);

export const actionOf = (ctx: Ctx, reason: string): Action => ({ app: ctx.app, guild: ctx.guild, actor: { id: ctx.user.id, username: ctx.user.username }, reason });

/** Call right before acting. Throws when anti-nuke has had enough of this member. */
export async function countForGuard(ctx: Ctx, kind: 'ban' | 'kick' | 'role', amount = 1): Promise<void> {
  await ctx.app.services.tryGet('nukeGuard')?.count(ctx.member, kind, amount);
}

export function checkDuration(ms: number, min: number, max: number): number {
  if (ms < min || ms > max) throw new UserError(`The duration must be between ${formatDuration(min)} and ${formatDuration(max)}.`);
  return ms;
}

/** "Case #4: banned X for 7d." plus whether they heard about it. */
export function outcomeText(outcome: Outcome, sentence: string, dmExpected: boolean): string {
  return `**Case #${outcome.record.number}:** ${sentence}.${dmExpected && !outcome.notified ? '\nI could not message them.' : ''}`;
}
