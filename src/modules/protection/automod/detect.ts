import type { AutomodSettings, RuleAction, RuleId } from '../settings.js';
import type { Burst } from './bursts.js';
import { blockedLinks } from './links.js';
import type { WordMatcher } from './wordMatcher.js';

const CAPS_MIN_LETTERS = 12;

export interface MessageFacts {
  text: string;
  /** The channel, then its parents. */
  channelIds: readonly string[];
  /** Invite codes that do not lead to this server. */
  foreignInvites: readonly string[];
  /** Missing for edited messages, which never count as spam. */
  burst: Burst | undefined;
}
/** `detail` is for the staff log only. */
export interface Violation { rule: RuleId; action: RuleAction; detail: string }

export function countMentions(text: string): number {
  return new Set([...text.matchAll(/<@([!&]?)(\d+)>/g)].map((m) => `${m[1] === '&' ? '&' : ''}${m[2]}`)).size;
}

export function capsPercent(text: string): number {
  const plain = text.replace(/<[^>\s]{1,100}>|https?:\/\/\S+/gi, '');
  const upper = plain.match(/\p{Lu}/gu)?.length ?? 0;
  const letters = upper + (plain.match(/\p{Ll}/gu)?.length ?? 0);
  return letters < CAPS_MIN_LETTERS ? 0 : (upper / letters) * 100;
}

/** The first broken rule, most serious first. */
export function detect(facts: MessageFacts, s: Readonly<AutomodSettings>, words: Pick<WordMatcher, 'find'>): Violation | null {
  const { text, burst } = facts;
  const checks: Record<RuleId, () => string | undefined> = {
    words: () => words.find(text),
    invites: () => facts.foreignInvites[0],
    links: () => (facts.channelIds.some((c) => s.linkChannels.includes(c)) ? undefined : blockedLinks(text, s.linkDomains)[0]),
    mentions: () => { const n = countMentions(text); return n > s.mentionLimit ? `${n} mentions` : undefined; },
    spam: () => (burst && burst.messages > s.spamMessages ? `${burst.messages} messages in ${s.spamSeconds}s` : undefined),
    duplicates: () => (burst && burst.duplicates > s.duplicateLimit ? `same message ${burst.duplicates} times` : undefined),
    caps: () => { const p = capsPercent(text); return p > s.capsPercent ? `${Math.round(p)}% capitals` : undefined; },
  };
  for (const rule of Object.keys(checks) as RuleId[]) {
    if (!s[`${rule}Enabled`]) continue;
    const detail = checks[rule]();
    if (detail !== undefined) return { rule, action: s[`${rule}Action`], detail };
  }
  return null;
}
