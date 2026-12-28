import { parsePrefixArgs, type Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { missingPermissions, permissionNames } from '../../../core/permissions.js';
import { pathOf, usageOf } from '../../../core/registry.js';
import type { SubcommandDef } from '../../../core/types.js';
import { dashboardView } from '../views.js';

/** Old prefix words and bare group names -> new subcommand path plus fixed leading arguments. */
const REDIRECTS: Readonly<Record<string, readonly [path: string, lead: string]>> = {
  buyticket: ['lottery buy', ''], lotteryresult: ['lottery result', ''], forcelottery: ['lottery force', ''],
  autoticket: ['lottery auto', 'on'], cancelautoticket: ['lottery auto', 'off'], autoticketstatus: ['lottery auto', 'status'],
  taxpay: ['tax pay', ''],
  lottery: ['lottery view', ''], bank: ['bank view', ''], fd: ['fd view', ''], loan: ['loan status', ''], tax: ['tax status', ''], taxgiveaway: ['tax status', ''],
};

export interface Target { sub: SubcommandDef; input: string }

export function redirect(subs: readonly SubcommandDef[], action: string, details: string): Target | undefined {
  const word = action.toLowerCase();
  if (word === 'taxgiveaway' && details) {
    const [first = '', ...rest] = details.split(/\s+/);
    const sub = subs.find((s) => s.group === 'tax' && (s.name === first.toLowerCase() || s.aliases?.includes(first.toLowerCase())));
    return sub && { sub, input: rest.join(' ') };
  }
  const entry = Object.hasOwn(REDIRECTS, word) ? REDIRECTS[word] : undefined;
  const sub = entry && subs.find((s) => pathOf(s) === entry[0]);
  // A bare group name followed by an unknown word is a typo, not a request for the overview.
  if (!sub || (details && !sub.options?.length)) return undefined;
  return { sub, input: `${entry[1]} ${details}`.trim() };
}

/** Runs for `^economy` alone and for words that are not subcommands. The dispatcher only checked the command itself, so check the target here. */
export async function runFallback(subs: readonly SubcommandDef[], ctx: Ctx, args: Args): Promise<unknown> {
  const action = args.str('action');
  if (!action) return ctx.reply(dashboardView(ctx.app, ctx.guild, ctx.user, ctx.prefix));
  const target = redirect(subs, action, args.str('details') ?? '');
  if (!target || !ctx.message) throw new UserError(`There is no such economy command. Use \`${ctx.prefix}economy help\`.`);
  const missing = missingPermissions(ctx.member, ctx.channel, [...(target.sub.userPermissions ?? [])] as never);
  if (missing.length) throw new UserError(`You need ${permissionNames(missing)} to use this.`);
  const parsed = await parsePrefixArgs(ctx.message, target.input, target.sub.options ?? [], usageOf(ctx.prefix, `economy ${pathOf(target.sub)}`, target.sub));
  return target.sub.execute!(ctx, parsed);
}
