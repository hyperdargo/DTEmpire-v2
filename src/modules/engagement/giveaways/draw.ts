import { randomInt } from 'node:crypto';

/** Fisher-Yates with a cryptographic source; returns a new array. */
export function shuffle<T>(items: readonly T[], random: (max: number) => number = randomInt): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const BATCH = 20;

/**
 * Draws up to `count` different entrants. The whole pool is shuffled first and then checked in that order,
 * so skipping someone who left does not change anyone else's chance.
 */
export async function drawWinners(entrants: readonly string[], count: number, isEligible: (userId: string) => Promise<boolean>): Promise<string[]> {
  const order = shuffle([...new Set(entrants)]);
  const winners: string[] = [];
  for (let at = 0; at < order.length && winners.length < count;) {
    const batch = order.slice(at, at + Math.min(BATCH, count - winners.length));
    at += batch.length;
    const checks = await Promise.all(batch.map(isEligible));
    winners.push(...batch.filter((_, i) => checks[i]));
  }
  return winners;
}
