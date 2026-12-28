import { SettingsStore, type SettingsDef } from '../core/settings.js';
import type { ImportContext } from './context.js';
import { KEPT, skip } from './report.js';
import type { Rec } from './values.js';

/** Recorded as the author of imported rows whose real author is unknown. */
export const NOBODY = '0';

const show = (v: unknown): string => JSON.stringify(v)?.slice(0, 80) ?? '';

/** Removes the values the v3 schema does not accept, one at a time, and reports each. */
function acceptable(ctx: ImportContext, guildId: string, def: SettingsDef<object>, current: object, patch: Rec): Rec {
  let left = patch;
  while (Object.keys(left).length) {
    const result = def.schema.safeParse({ ...current, ...left });
    if (result.success) return left;
    const bad = String(result.error.issues[0]?.path[0]);
    if (!(bad in left)) throw new Error(`Settings ${def.id} of server ${guildId} can't be saved: ${result.error.issues[0]?.message}`);
    ctx.report.count('settings', skip(`${def.id}.${bad} ${result.error.issues[0]?.message}`), `${guildId}: ${show(left[bad])}`);
    left = Object.fromEntries(Object.entries(left).filter(([k]) => k !== bad));
  }
  return left;
}

export function saveSettings(ctx: ImportContext): void {
  const store = new SettingsStore(ctx.db);
  const stored = ctx.db.prepare('SELECT 1 FROM guild_settings WHERE guild_id = ? AND module = ?');
  for (const [guildId, defs] of ctx.patches) {
    for (const { def, patch } of defs.values()) {
      const exists = stored.get(guildId, def.id) !== undefined;
      if (exists && !ctx.replace) {
        for (const key of Object.keys(patch)) ctx.report.count('settings', skip(KEPT), `${guildId}: ${def.id}.${key}`);
        continue;
      }
      const current = store.get(guildId, def);
      const good = acceptable(ctx, guildId, def, current, patch);
      for (const key of Object.keys(good)) ctx.report.count('settings', undefined, guildId);
      // Values equal to the v3 defaults need no row.
      const changed = JSON.stringify(def.schema.parse({ ...current, ...good })) !== JSON.stringify(current);
      if (changed) store.update(guildId, def, good, NOBODY);
    }
  }
}
