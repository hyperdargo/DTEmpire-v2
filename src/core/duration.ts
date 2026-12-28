const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** "1h30m", "2 days", "45s" -> ms. Returns null for anything else. */
export function parseDuration(input: string): number | null {
  const text = input.trim().toLowerCase();
  if (!text || text.length > 40) return null;
  const part = /(\d{1,6})\s*(weeks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s*/y;
  let total = 0;
  let index = 0;
  while (index < text.length) {
    part.lastIndex = index;
    const match = part.exec(text);
    if (!match) return null;
    total += Number(match[1]) * UNITS[match[2]![0]!]!;
    index = part.lastIndex;
  }
  return total > 0 && Number.isSafeInteger(total) ? total : null;
}

export function formatDuration(ms: number): string {
  let rest = Math.max(0, Math.round(ms / 1000));
  if (rest === 0) return '0s';
  const out: string[] = [];
  for (const [label, size] of [['d', 86_400], ['h', 3_600], ['m', 60], ['s', 1]] as const) {
    const n = Math.floor(rest / size);
    if (n) out.push(`${n}${label}`);
    rest %= size;
  }
  return out.slice(0, 3).join(' ');
}
