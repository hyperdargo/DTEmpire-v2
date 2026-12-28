export interface DayMonth { day: number; month: number }
export interface LocalDate extends DayMonth { year: number; hour: number; /** YYYY-MM-DD */ key: string }

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

export const isLeapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** Names only: "UTC", "Europe/Copenhagen". Fixed offsets such as "+02:00" are refused, they ignore summer time. */
export function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(value) || value.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
}

/** DD/MM or DD/MM/YYYY ("." and "-" also work). Null when the date does not exist or lies in the future. */
export function parseBirthday(text: string, now = Date.now()): (DayMonth & { year: number | null }) | null {
  const match = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/.exec(text.trim());
  if (!match) return null;
  const day = Number(match[1]), month = Number(match[2]), year = match[3] ? Number(match[3]) : null;
  if (month < 1 || month > 12 || day < 1 || day > DAYS[month - 1]!) return null;
  if (year === null) return { day, month, year };
  if (month === 2 && day === 29 && !isLeapYear(year)) return null;
  if (year < 1900 || Date.UTC(year, month - 1, day) > now) return null;
  return { day, month, year };
}

export function localDate(timeZone: string, at: number): LocalDate {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric' }).formatToParts(at);
  const read = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const year = read('year'), month = read('month'), day = read('day');
  const pad = (n: number) => String(n).padStart(2, '0');
  return { year, month, day, hour: read('hour'), key: `${year}-${pad(month)}-${pad(day)}` };
}

/** The day a birthday is celebrated in `year`: 29 February moves to the 28th in common years. */
export function celebratedOn(birthday: DayMonth, year: number): DayMonth {
  return birthday.month === 2 && birthday.day === 29 && !isLeapYear(year) ? { day: 28, month: 2 } : { day: birthday.day, month: birthday.month };
}

/** Calendar birthdays to look up for a given day. */
export function birthdaysCelebratedOn(date: DayMonth & { year: number }): DayMonth[] {
  const own = { day: date.day, month: date.month };
  return date.month === 2 && date.day === 28 && !isLeapYear(date.year) ? [own, { day: 29, month: 2 }] : [own];
}

/** Whole days until the next celebration (0 = today) and the year it falls in. */
export function nextBirthday(birthday: DayMonth, today: DayMonth & { year: number }): { inDays: number; year: number } {
  const start = Date.UTC(today.year, today.month - 1, today.day);
  for (const year of [today.year, today.year + 1]) {
    const on = celebratedOn(birthday, year);
    const inDays = Math.round((Date.UTC(year, on.month - 1, on.day) - start) / 86_400_000);
    if (inDays >= 0) return { inDays, year };
  }
  throw new Error('unreachable: next year is always ahead');
}

export const formatDay = ({ day, month }: DayMonth): string => `${day} ${MONTHS[month - 1]}`;
