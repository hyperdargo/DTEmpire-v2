/**
 * The curve of the old bot, kept so imported players keep their exact level.
 * Stored XP is CUMULATIVE and never resets on level-up: level = floor(sqrt(xp / 100)), at least 1.
 * Reaching level n (n >= 2) therefore takes n^2 * 100 XP in total. The level is never stored, only derived.
 */
export const MAX_LEVEL = 10_000;
/** Total XP at which `level` starts. Everyone starts at level 1 with 0 XP. */
export const xpForLevel = (level: number): number => (level <= 1 ? 0 : level * level * 100);
export const MAX_XP = xpForLevel(MAX_LEVEL);

export function levelForXp(xp: number): number {
  let level = Math.max(1, Math.floor(Math.sqrt(Math.max(0, xp) / 100)));
  // Guard against floating point error at the exact boundary.
  while (xpForLevel(level + 1) <= xp) level++;
  while (level > 1 && xpForLevel(level) > xp) level--;
  return level;
}

export interface Progress { level: number; into: number; needed: number; ratio: number }
/** Progress inside the current level. */
export function progress(xp: number): Progress {
  const level = levelForXp(xp);
  const into = xp - xpForLevel(level);
  const needed = xpForLevel(level + 1) - xpForLevel(level);
  return { level, into, needed, ratio: Math.min(1, into / needed) };
}

/** The best role multiplier times the channel and server ones, rounded down, at least 1 XP when the base is not zero. */
export function applyMultipliers(base: number, server: number, channel: number, roles: readonly number[]): number {
  if (base <= 0) return 0;
  const role = roles.length ? Math.max(...roles) : 1;
  // Rounding first hides binary noise such as 15 * 1.2 = 17.999999999999996.
  return Math.max(1, Math.floor(Number((base * server * channel * role).toFixed(6))));
}

/** Which reward roles a member should have, and which to take away, at `level`. */
export function rewardPlan(rewards: readonly { level: number; roleId: string }[], level: number, stack: boolean): { give: string[]; take: string[] } {
  const earned = rewards.filter((r) => r.level <= level);
  if (stack) return { give: earned.map((r) => r.roleId), take: [] };
  const top = Math.max(0, ...earned.map((r) => r.level));
  return { give: earned.filter((r) => r.level === top).map((r) => r.roleId), take: earned.filter((r) => r.level < top).map((r) => r.roleId) };
}
