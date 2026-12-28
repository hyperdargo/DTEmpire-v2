import type { GuildMember } from 'discord.js';
import type { z } from 'zod';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { TtlMap } from './ttlMap.js';

export type FieldType = 'toggle' | 'text' | 'textarea' | 'number' | 'select' | 'channel' | 'category' | 'voice' | 'role' | 'channels' | 'roles' | 'list' | 'color';
/** Describes one setting for the dashboard form. `key` is a top-level key of the schema. */
export interface SettingField { key: string; label: string; type: FieldType; help?: string; options?: { value: string; label: string }[]; min?: number; max?: number }

export interface SettingsDef<T extends object> {
  /** Unique storage key, e.g. "welcome". */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** Every key needs a default, so that `schema.parse({})` succeeds. */
  readonly schema: z.ZodType<T>;
  readonly fields: readonly SettingField[];
  /**
   * Refuses (UserError) a change the member could not make with the matching command. Gets the merged
   * result, so switching on a ban action somebody else saved earlier is checked too. The dashboard calls
   * it after its own generic checks: server ownership of ids, View/Send on channels, Manage Roles on roles.
   */
  readonly authorize?: (actor: GuildMember, next: T, previous: Readonly<T>, changed: readonly (keyof T & string)[]) => void;
}
export function defineSettings<T extends object>(def: SettingsDef<T>): SettingsDef<T> { return def; }

export class SettingsStore {
  private readonly cache = new TtlMap<string, object>(10 * 60_000, 20_000);
  constructor(private readonly db: Db) {}

  /** Treat the result as read-only. */
  get<T extends object>(guildId: string, def: SettingsDef<T>): Readonly<T> {
    const key = `${def.id}:${guildId}`;
    const hit = this.cache.get(key) as T | undefined;
    if (hit) return hit;
    const row = this.db.prepare('SELECT data FROM guild_settings WHERE guild_id = ? AND module = ?').get(guildId, def.id) as { data: string } | undefined;
    const value = Object.freeze(row ? tolerantParse(def, row.data) : def.schema.parse({}));
    this.cache.set(key, value);
    return value;
  }

  /** Validates and saves. `actorId` is recorded in the audit table. */
  update<T extends object>(guildId: string, def: SettingsDef<T>, patch: Partial<T>, actorId: string): Readonly<T> {
    const result = def.schema.safeParse({ ...this.get(guildId, def), ...patch });
    if (!result.success) {
      const issue = result.error.issues[0];
      const label = def.fields.find((f) => f.key === issue?.path[0])?.label ?? String(issue?.path[0] ?? def.title);
      throw new UserError(`${label}: ${issue?.message ?? 'invalid value'}`);
    }
    // Saving the same values again must not add audit rows, or the trail could be flooded.
    if (JSON.stringify(result.data) === JSON.stringify(this.get(guildId, def))) return this.get(guildId, def);
    const now = Date.now();
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO guild_settings (guild_id, module, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (guild_id, module) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
        .run(guildId, def.id, JSON.stringify(result.data), now);
      this.db.prepare('INSERT INTO audit (guild_id, user_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(guildId, actorId, `settings.${def.id}`, JSON.stringify(Object.keys(patch)), now);
    })();
    const value = Object.freeze(result.data);
    this.cache.set(`${def.id}:${guildId}`, value);
    return value;
  }
}

/** One bad stored key falls back to its default instead of losing the whole record. */
function tolerantParse<T extends object>(def: SettingsDef<T>, json: string): T {
  let data: Record<string, unknown>;
  try { data = JSON.parse(json) as Record<string, unknown>; } catch { return def.schema.parse({}); }
  for (let i = 0; i < 100; i++) {
    const result = def.schema.safeParse(data);
    if (result.success) return result.data;
    const bad = result.error.issues[0]?.path[0];
    if (bad === undefined) break;
    data = Object.fromEntries(Object.entries(data).filter(([k]) => k !== String(bad)));
  }
  return def.schema.parse({});
}
