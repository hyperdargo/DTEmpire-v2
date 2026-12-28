import { useState } from 'preact/hooks';
import { api, asApiError, type ApiError } from './api.ts';
import { findProblems, problemFrom, withChange, withoutSaved, type Drafts, type Problem } from './forms.ts';
import type { Loaded } from './hooks.ts';
import type { Guild, Settings, Values } from './types.ts';

export type SaveState = 'idle' | 'saving' | 'saved';
interface Input { guildId: string; csrf: string; load: Loaded<Guild>; drafts: Drafts; setDrafts: (change: (old: Drafts) => Drafts) => void; onExpired: () => void }

const withValues = (guild: Guild, settingsId: string, values: Values): Guild => ({ ...guild, modules: guild.modules.map((m) => ({ ...m, settings: m.settings.map((s) => (s.id === settingsId ? { ...s, values } : s)) })) });

/** Changing, saving and switching for one server. */
export function useServer({ guildId, csrf, load, drafts, setDrafts, onExpired }: Input) {
  const [state, setState] = useState<SaveState>('idle');
  const [problems, setProblems] = useState<readonly Problem[]>([]);
  const [notice, setNotice] = useState('');
  const [switching, setSwitching] = useState(false);
  /** Goes up on discard, which makes every field start again from its saved value. */
  const [version, setVersion] = useState(0);
  const all = load.data?.modules.flatMap((m) => m.settings) ?? [];

  const change = (settings: Settings, key: string, value: unknown): void => {
    setDrafts((old) => withChange(old, settings, key, value));
    setProblems((old) => old.filter((p) => p.settingsId !== settings.id || (p.key !== undefined && p.key !== key)));
    setNotice('');
    setState((old) => (old === 'saving' ? old : 'idle'));
  };

  const discard = (): void => { setDrafts(() => ({})); setProblems([]); setNotice(''); setState('idle'); setVersion((v) => v + 1); };

  const failed = (error: ApiError, settings?: Settings): Problem | undefined => {
    if (error.status === 401) { onExpired(); return undefined; }
    if (settings && (error.status === 400 || error.status === 403)) return problemFrom(settings, error.message);
    setNotice(error.message);
    return undefined;
  };

  /** One request per settings block. A block that fails does not undo the others. */
  const save = async (): Promise<Problem | undefined> => {
    const early = findProblems(load.data?.modules ?? [], drafts);
    setProblems(early);
    setNotice('');
    if (early.length) return early[0];
    setState('saving');
    const found: Problem[] = [];
    let stopped = false;
    for (const settings of all) {
      const sent = drafts[settings.id];
      if (!sent || stopped) continue;
      try {
        const { values } = await api.save(guildId, settings.id, sent, csrf);
        load.replace((guild) => withValues(guild, settings.id, values));
        setDrafts((old) => withoutSaved(old, settings.id, sent));
      } catch (error) {
        const problem = failed(asApiError(error), settings);
        if (problem) found.push(problem); else stopped = true;
      }
    }
    setProblems(found);
    setState(found.length || stopped ? 'idle' : 'saved');
    return found[0];
  };

  const toggle = async (moduleId: string, enabled: boolean): Promise<void> => {
    setSwitching(true);
    setNotice('');
    try {
      const answer = await api.toggle(guildId, moduleId, enabled, csrf);
      load.replace((guild) => ({ ...guild, modules: guild.modules.map((m) => (m.id === moduleId ? { ...m, enabled: answer.enabled } : m)) }));
    } catch (error) { failed(asApiError(error)); } finally { setSwitching(false); }
  };

  return { state, problems, notice, switching, version, change, discard, save, toggle };
}
