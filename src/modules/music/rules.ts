import { randomInt } from 'node:crypto';
import type { RepeatMode } from './types.js';

/** `skip` and `stop` end what others are hearing, `control` is everything else. */
export type Action = 'skip' | 'stop' | 'control';
export interface Situation { action: Action; inChannel: boolean; othersListening: boolean; isDj: boolean; djRoleSet: boolean; ownTrack: boolean }

export function decide(s: Situation): 'allow' | 'vote' | 'deny' | 'join' {
  if (!s.inChannel) return 'join';
  if (s.isDj || !s.othersListening) return 'allow';
  if (s.action === 'skip') return s.ownTrack ? 'allow' : 'vote';
  if (s.djRoleSet) return 'deny';
  return s.action === 'stop' ? 'vote' : 'allow';
}

/** More than `percent` of the listeners, never more than all of them. */
export function votesNeeded(listeners: number, percent: number): number {
  return Math.max(1, Math.min(listeners, Math.floor((listeners * percent) / 100) + 1));
}

export function roomFor(wanted: number, state: { queued: number; mine: number; maxQueue: number; maxPerUser: number }): number {
  return Math.max(0, Math.min(wanted, state.maxQueue - state.queued, state.maxPerUser - state.mine));
}

/** Fisher-Yates on a copy. */
export function shuffled<T>(items: readonly T[], random: (max: number) => number = randomInt): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

export const LOOP_NAMES = { off: 'none', track: 'single', queue: 'queue' } as const satisfies Record<RepeatMode, string>;
export type LoopName = (typeof LOOP_NAMES)[RepeatMode];
export function loopMode(name: string): RepeatMode | undefined {
  return (Object.keys(LOOP_NAMES) as RepeatMode[]).find((mode) => LOOP_NAMES[mode] === name);
}
export function nextLoop(mode: RepeatMode): RepeatMode {
  return mode === 'off' ? 'track' : mode === 'track' ? 'queue' : 'off';
}

/** Time to let Discord confirm the voice connection before giving up on it. */
export const CONNECT_GRACE_MS = 30_000;
export interface SweepState {
  now: number; enabled: boolean; connected: boolean; listeners: number; createdAt: number;
  idleSince: number | undefined; emptySince: number | undefined; leaveIdleMs: number; leaveEmptyMs: number;
}
/** Decides whether to leave, and carries the "empty since" mark to the next check. */
export function sweep(s: SweepState): { emptySince: number | undefined; leave?: string } {
  const emptySince = s.listeners > 0 ? undefined : s.emptySince ?? s.now;
  if (!s.enabled) return { emptySince, leave: 'Music was turned off in this server.' };
  if (!s.connected) return s.now - s.createdAt >= CONNECT_GRACE_MS ? { emptySince, leave: 'I could not stay connected to the voice channel.' } : { emptySince };
  if (emptySince !== undefined && s.now - emptySince >= s.leaveEmptyMs) return { emptySince, leave: 'I left because nobody was listening.' };
  if (s.idleSince !== undefined && s.now - s.idleSince >= s.leaveIdleMs) return { emptySince, leave: 'I left because the queue ended.' };
  return { emptySince };
}

const FIRST_RETRY_MS = 5_000, LAST_RETRY_MS = 300_000;
export function retryDelay(attempt: number): number {
  return Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(attempt, 10));
}
