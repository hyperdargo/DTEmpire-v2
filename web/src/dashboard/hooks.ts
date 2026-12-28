import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { asApiError, type ApiError } from './api.ts';
import type { Drafts } from './forms.ts';

export interface Loaded<T> { data?: T; error?: ApiError; loading: boolean; reload: () => void; replace: (change: (old: T) => T) => void }

/** Loads on mount and whenever `key` changes. An answer for an older key is ignored. */
export function useLoad<T>(key: string, load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ data?: T; error?: ApiError; loading: boolean }>({ loading: true });
  const run = useRef(0);
  const latest = useRef(load);
  latest.current = load;
  const reload = useCallback(() => {
    run.current += 1;
    const mine = run.current;
    setState({ loading: true });
    latest.current().then((data) => { if (mine === run.current) setState({ data, loading: false }); }, (error: unknown) => { if (mine === run.current) setState({ error: asApiError(error), loading: false }); });
  }, []);
  useEffect(() => { reload(); return () => { run.current += 1; }; }, [key, reload]);
  const replace = useCallback((change: (old: T) => T) => setState((old) => (old.data === undefined ? old : { ...old, data: change(old.data) })), []);
  return { ...state, reload, replace };
}

export interface Route { server: string; tab: string }
const readRoute = (): Route => { const q = new URLSearchParams(location.search); return { server: q.get('server') ?? '', tab: q.get('tab') ?? '' }; };

export function useRoute(): [Route, (next: Partial<Route>) => void] {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const update = (): void => setRoute(readRoute());
    addEventListener('popstate', update);
    return () => removeEventListener('popstate', update);
  }, []);
  const go = useCallback((next: Partial<Route>) => {
    const q = new URLSearchParams(Object.entries(next).filter(([, value]) => value) as [string, string][]);
    history.pushState(null, '', q.size ? `/dashboard?${q}` : '/dashboard');
    setRoute(readRoute());
    scrollTo(0, 0);
  }, []);
  return [route, go];
}

/** Moves focus to the new heading after navigation, but not on the first page view. */
export function useHeadingFocus(key: string) {
  const ref = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => { if (first.current) first.current = false; else ref.current?.focus({ preventScroll: true }); }, [key]);
  return ref;
}

export type AllDrafts = Readonly<Record<string, Drafts>>;
const STASH = 'dte-drafts';
/** Unsaved changes survive a new sign-in in this tab. They are removed as soon as they are read. */
export function stashDrafts(drafts: AllDrafts): void { try { sessionStorage.setItem(STASH, JSON.stringify(drafts)); } catch { /* storage is blocked: the changes stay on this page only */ } }
export function takeDrafts(): AllDrafts {
  try {
    const text = sessionStorage.getItem(STASH);
    sessionStorage.removeItem(STASH);
    const value: unknown = text ? JSON.parse(text) : {};
    return typeof value === 'object' && value !== null ? value as AllDrafts : {};
  } catch { return {}; }
}
