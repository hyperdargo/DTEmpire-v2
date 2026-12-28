import { fillTemplate, formatNumber, safeText, truncate } from '../../../core/text.js';

export type GreetingKind = 'welcome' | 'leave';
export interface GreetingFacts { kind: GreetingKind; userId: string; username: string; server: string; memberCount: number; inviter: string | null }

/** Fills a server's own template. Names come from users, so they are escaped and can't add mentions or links. */
export function renderGreeting(template: string, facts: GreetingFacts): string {
  const username = safeText(facts.username, 80) || 'someone';
  // Someone who left often can't be resolved by Discord clients, so a leave message uses the name.
  const user = facts.kind === 'welcome' ? `<@${facts.userId}>` : username;
  const count = formatNumber(facts.memberCount);
  return truncate(fillTemplate(template, {
    user, mention: user, username, server: safeText(facts.server, 100), membercount: count, count, inviter: facts.inviter ? safeText(facts.inviter, 80) : 'an unknown invite',
  }), 2_000);
}
