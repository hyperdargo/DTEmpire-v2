import type { Ctx } from '../../core/context.js';
import type { SettingsDef } from '../../core/settings.js';

/** Saves for the member running a command, after the same check the dashboard makes. */
export function saveAs<T extends object>(ctx: Ctx, def: SettingsDef<T>, patch: Partial<T>): Readonly<T> {
  const previous = ctx.app.settings.get(ctx.guild.id, def);
  const next = { ...previous, ...patch };
  const changed = (Object.keys(patch) as (keyof T & string)[]).filter((key) => JSON.stringify(next[key]) !== JSON.stringify(previous[key]));
  if (changed.length) def.authorize?.(ctx.member, next, previous, changed);
  return ctx.app.settings.update(ctx.guild.id, def, patch, ctx.user.id);
}
