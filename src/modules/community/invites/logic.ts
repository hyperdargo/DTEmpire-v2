export interface InviteUse { code: string; uses: number; maxUses: number; inviterId: string | null; inviterName: string | null; expiresAt: number | null; vanity?: boolean; deletedAt?: number }
export type Snapshot = ReadonlyMap<string, InviteUse>;
export type InviteKind = 'invite' | 'vanity' | 'unknown';
export interface Attribution { kind: InviteKind; code: string | null; inviterId: string | null; inviterName: string | null }

export const UNKNOWN: Attribution = { kind: 'unknown', code: null, inviterId: null, inviterName: null };
export const FAKE_AGE_MS = 7 * 86_400_000;
/** How long an exhausted invite, or a use nobody claimed yet, still counts for the next join. */
export const GRACE_MS = 10_000;

/** True for an invite that Discord removes on its next use. */
export const isLastUse = (invite: Pick<InviteUse, 'uses' | 'maxUses'>): boolean => invite.maxUses > 0 && invite.uses === invite.maxUses - 1;

/** Uses that happened between two snapshots, one entry per use. */
export function newUses(before: Snapshot, after: Snapshot, now: number): InviteUse[] {
  const used: InviteUse[] = [];
  for (const invite of after.values()) {
    const count = invite.uses - (before.get(invite.code)?.uses ?? 0);
    for (let i = 0; i < Math.min(count, 1_000); i++) used.push(invite);
  }
  for (const invite of before.values()) {
    if (after.has(invite.code) || !isLastUse(invite) || (invite.expiresAt !== null && invite.expiresAt <= now)) continue;
    if (invite.deletedAt === undefined || now - invite.deletedAt <= GRACE_MS) used.push(invite);
  }
  return used;
}

/** Takes one use for a joining member. When several different invites were used, guessing would credit the wrong person. */
export function attribute(pool: readonly InviteUse[]): { result: Attribution; rest: InviteUse[] } {
  const first = pool[0];
  if (!first || pool.some((use) => use.code !== first.code)) return { result: UNKNOWN, rest: [...pool] };
  return {
    result: { kind: first.vanity ? 'vanity' : 'invite', code: first.code, inviterId: first.vanity ? null : first.inviterId, inviterName: first.vanity ? null : first.inviterName },
    rest: pool.slice(1),
  };
}

export const isFake = (accountCreatedAt: number, joinedAt: number, userId: string, inviterId: string | null): boolean => joinedAt - accountCreatedAt < FAKE_AGE_MS || userId === inviterId;

export function describeSource(source: Pick<Attribution, 'kind' | 'code' | 'inviterId'>): string {
  if (source.kind === 'vanity') return 'the server\'s own link';
  if (source.kind === 'unknown') return 'unknown';
  return source.inviterId ? `<@${source.inviterId}> (\`${source.code}\`)` : `\`${source.code}\``;
}
