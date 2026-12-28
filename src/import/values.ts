/** Tolerant readers for old JSON values: numbers may be strings, floats, null (a saved NaN) or garbage. */
export type Rec = Readonly<Record<string, unknown>>;
export const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
export const rec = (v: unknown): Rec => (isRec(v) ? v : {});
export const list = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

const ID = /^\d{17,20}$/;
/** Discord ids are only trusted as text: a JSON number that long has already lost digits. */
export const id = (v: unknown): string | null => (typeof v === 'string' && ID.test(v.trim()) ? v.trim() : null);

export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(v.trim())) return null;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : null;
}
/** Whole part of a stored amount, exact at any size. Unreadable values count as 0. */
export const floorBig = (v: unknown): bigint => BigInt(Math.floor(num(v) ?? 0));
export const int = (v: unknown, fallback = 0, min = 0, max = Number.MAX_SAFE_INTEGER): number => Math.min(max, Math.max(min, Math.floor(num(v) ?? fallback)));

export function bool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 1) return true;
  if (v === 'false' || v === 0) return false;
  return undefined;
}

const MAX_TIME = 8.64e15;
/** A moment in milliseconds, from a number, a numeric string or an ISO date. */
export function moment(v: unknown): number | null {
  const n = num(v) ?? (typeof v === 'string' && v.trim() ? Date.parse(v) : NaN);
  return Number.isFinite(n) && n > 0 && n <= MAX_TIME ? Math.floor(n) : null;
}
/** A moment that must lie in the past; later ones become `now` so that no cooldown lasts forever. */
export const past = (v: unknown, now: number, fallback = now): number => Math.min(now, moment(v) ?? fallback);

export function text(v: unknown, max: number): string | null {
  const s = typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
  return s.replaceAll('\0', '').trim().slice(0, max).replace(/[\ud800-\udbff]$/, '') || null;
}

export interface Owner { guildId: string; userId: string }
const keyIds = (key: string): string[] => (key.match(/\d+/g) ?? []).filter((s) => ID.test(s));
/** Old records are found by key, so the ids in the key win over the ids inside the record. */
export function owner(key: string, r: Rec, order: 'user-guild' | 'guild-user'): Owner | null {
  const [a, b] = keyIds(key);
  if (a && b) return order === 'user-guild' ? { userId: a, guildId: b } : { guildId: a, userId: b };
  const userId = id(r.user_id) ?? id(r.userId);
  const guildId = id(r.guild_id) ?? id(r.guildId);
  return userId && guildId ? { userId, guildId } : null;
}
/** Records with a proper key first, so a malformed copy can never push out the real one. */
export const entries = (v: unknown): [string, unknown][] => {
  const all = Object.entries(rec(v));
  const proper = (key: string) => keyIds(key).length >= 2;
  return [...all.filter(([k]) => proper(k)), ...all.filter(([k]) => !proper(k))];
};
