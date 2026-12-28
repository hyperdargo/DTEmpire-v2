import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { api } from './api.ts';
import { useLoad } from './hooks.ts';
import type { AuditEntry, Case, Guild } from './types.ts';
import { Failure, Message, Skeleton } from './ui.tsx';

const CASE_NAMES: Readonly<Record<string, string>> = { warn: 'Warning', timeout: 'Timeout', untimeout: 'Timeout removed', kick: 'Kick', ban: 'Ban', unban: 'Unban', softban: 'Softban', quarantine: 'Quarantine' };
/** Only these stay in force after they are given. */
const LASTING = new Set(['warn', 'timeout', 'ban', 'quarantine']);
const When = ({ at }: { at: number }) => <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>;

interface Page<T> { items: readonly T[]; nextBefore: number | null }
interface PagedProps<T> { id: string; label: string; load: (before?: number) => Promise<Page<T>>; empty: ComponentChildren; row: (item: T) => ComponentChildren; class?: string }

/** Newest first, 25 at a time. `trail` remembers where each opened page began. */
function Paged<T>({ id, label, load, empty, row, class: extra = '' }: PagedProps<T>) {
  const [trail, setTrail] = useState<readonly number[]>([]);
  const before = trail.at(-1);
  const page = useLoad(`${id}:${before ?? ''}`, () => load(before));
  const box = useRef<HTMLDivElement>(null);
  const turn = (next: readonly number[]): void => { setTrail(next); box.current?.focus({ preventScroll: true }); box.current?.scrollIntoView({ block: 'nearest' }); };
  const next = page.data?.nextBefore ?? null;
  return (
    <div ref={box} tabIndex={-1} class="history" aria-label={`${label}, newest first`} role="region">
      {page.loading && <Skeleton rows={6} label={`Loading: ${label}`} />}
      {page.error && (page.error.status === 403 ? <Message title="You don’t have access to this list"><p>{page.error.message}</p></Message> : <Failure error={page.error} retry={page.reload} />)}
      {page.data?.items.length === 0 && empty}
      {!!page.data?.items.length && <ol class={`entries ${extra}`}>{page.data.items.map(row)}</ol>}
      {(trail.length > 0 || next !== null) && <nav class="row pager" aria-label={`Pages: ${label}`}><button class="btn btn-line" type="button" disabled={!trail.length || page.loading} onClick={() => turn(trail.slice(0, -1))}>Newer</button><button class="btn btn-line" type="button" disabled={next === null || page.loading} onClick={() => next !== null && turn([...trail, next])}>Older</button></nav>}
    </div>
  );
}

const CaseRow = (c: Case) => (
  <li key={c.number}>
    <p class="entry-main"><strong class="num">#{c.number}</strong> <strong>{CASE_NAMES[c.type] ?? c.type}</strong>{LASTING.has(c.type) && <span class={c.active ? 'tag on' : 'tag'}>{c.active ? 'Active' : 'Ended'}</span>}</p>
    <p>{c.userName}</p>
    <p class="entry-text">{c.reason || <span class="soft">No reason given</span>}</p>
    <p class="soft">By {c.moderatorName}, <When at={c.createdAt} /></p>
  </li>
);

export function Cases({ guildId }: { guildId: string }) {
  const empty = <Message title="No cases yet"><p>Warnings, timeouts, kicks and bans given with the bot appear here. Try /warn in your server.</p></Message>;
  return <Paged id={guildId} label="Cases" empty={empty} row={CaseRow} load={async (before) => { const { cases, nextBefore } = await api.cases(guildId, before); return { items: cases, nextBefore }; }} />;
}

/** Turns "settings.moderation" and "warnTimeoutAt, dmOnAction" into the titles and labels of the forms. */
function describe(guild: Guild, action: string, detail: string): { title: string; text: string } {
  const settings = guild.modules.flatMap((m) => m.settings).find((s) => `settings.${s.id}` === action);
  if (!settings) return { title: action, text: detail };
  const label = (key: string): string => (key === 'disabledModules' ? 'Which features are on' : settings.fields.find((f) => f.key === key)?.label ?? key);
  return { title: settings.title, text: detail.split(', ').filter(Boolean).map(label).join(', ') };
}

export function Audit({ guild }: { guild: Guild }) {
  const empty = <Message title="No changes yet"><p>Every change to the settings is listed here with the person who made it. Entries are kept for 180 days.</p></Message>;
  const row = (e: AuditEntry) => {
    const { title, text } = describe(guild, e.action, e.detail);
    return <li key={e.id}><p class="entry-main"><strong>{title}</strong></p><p class="entry-text">{text}</p><p class="soft">By {e.userName}, <When at={e.createdAt} /></p></li>;
  };
  return <Paged id={guild.id} label="Audit log" class="audit" empty={empty} row={row} load={async (before) => { const { entries, nextBefore } = await api.audit(guild.id, before); return { items: entries, nextBefore }; }} />;
}
