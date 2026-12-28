import { parseDuration } from '../../core/duration.js';
import { UserError } from '../../core/errors.js';

const HELP = 'Use a delay such as `2h` or `3d`, or a UTC date such as `2026-05-31 20:00`.';

function utc(year: number, month: number, day: number, hour: number, minute: number): number | null {
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const d = new Date(ms);
  const real = d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day && d.getUTCHours() === hour && d.getUTCMinutes() === minute;
  return real ? ms : null;
}
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

function readDate(text: string): number | null {
  const stamp = /^<t:(\d{1,12})(?::[a-zA-Z])?>$/.exec(text);
  if (stamp) return Number(stamp[1]) * 1000;
  const isoDate = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?(?:\s*(?:z|utc))?$/i.exec(text);
  if (isoDate) return utc(Number(isoDate[1]), Number(isoDate[2]), Number(isoDate[3]), Number(isoDate[4] ?? 0), Number(isoDate[5] ?? 0));
  const slash = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?$/i.exec(text);
  if (!slash) return null;
  const [a, b, year] = [Number(slash[1]), Number(slash[2]), Number(slash[3])];
  const half = slash[6]?.toLowerCase();
  const raw = Number(slash[4] ?? 0);
  if (half && (raw < 1 || raw > 12)) return null;
  const hour = half ? (raw % 12) + (half === 'pm' ? 12 : 0) : raw;
  const monthFirst = utc(year, a, b, hour, Number(slash[5] ?? 0));
  const dayFirst = utc(year, b, a, hour, Number(slash[5] ?? 0));
  if (monthFirst !== null && dayFirst !== null && monthFirst !== dayFirst) throw new UserError(`That date can be read two ways. Write \`${iso(monthFirst)}\` or \`${iso(dayFirst)}\`.`);
  return monthFirst ?? dayFirst;
}

/** Reads a delay or UTC date into a future timestamp in ms. */
export function parseWhen(input: string, now: number, maxAheadMs: number): number {
  const text = input.trim().replace(/^in\s+/i, '');
  const delay = parseDuration(text);
  const at = delay !== null ? now + delay : readDate(text);
  if (at === null) throw new UserError(`I can't read that time. ${HELP}`);
  if (at <= now) throw new UserError('That time is in the past. Dates are read as UTC.');
  if (at - now > maxAheadMs) throw new UserError(`That is too far away. The limit is ${Math.round(maxAheadMs / 86_400_000)} days.`);
  return at;
}
