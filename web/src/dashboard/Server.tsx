import { useEffect } from 'preact/hooks';
import { api } from './api.ts';
import { changedIn, countChanges, type Drafts, type Problem } from './forms.ts';
import { Audit, Cases } from './History.tsx';
import { useHeadingFocus, useLoad } from './hooks.ts';
import { fieldId, ModuleView } from './ModuleView.tsx';
import type { Guild, Module } from './types.ts';
import { Failure, Icon, Picture, Skeleton } from './ui.tsx';
import { useServer } from './useServer.ts';

interface Props { id: string; tab: string; csrf: string; drafts: Drafts; setDrafts: (change: (old: Drafts) => Drafts) => void; openTab: (tab: string) => void; back: () => void; onExpired: () => void }
const EXTRA = [{ id: 'cases', name: 'Cases' }, { id: 'audit', name: 'Audit log' }] as const;

/** Focuses the field with a problem once its tab is on screen. */
function reveal(problem: Problem): void {
  requestAnimationFrame(() => {
    const target = document.getElementById(problem.key ? fieldId(problem.settingsId, problem.key) : `block-${problem.settingsId.replaceAll('.', '-')}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'center' });
  });
}

function Tabs({ guild, current, drafts, openTab }: { guild: Guild; current: string; drafts: Drafts; openTab: (tab: string) => void }) {
  const note = (m: Module): string => (changedIn(m, drafts) ? 'Unsaved' : m.enabled ? '' : 'Off');
  return (
    <>
      <nav class="tabs" aria-label="Server sections"><ul class="tab-list">
        {[...guild.modules.map((m) => ({ id: m.id, name: m.name, note: note(m) })), ...EXTRA.map((e) => ({ ...e, note: '' }))].map((t) => <li key={t.id} class={t.id === 'cases' ? 'split' : undefined}><a href={`/dashboard?server=${guild.id}&tab=${t.id}`} aria-current={t.id === current ? 'page' : undefined} onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); openTab(t.id); }}><span>{t.name}</span>{t.note && <small>{t.note}</small>}</a></li>)}
      </ul></nav>
      <div class="tab-pick"><label for="tab-pick">Section</label><select id="tab-pick" value={current} onChange={(e) => openTab(e.currentTarget.value)}><optgroup label="Settings">{guild.modules.map((m) => <option key={m.id} value={m.id}>{note(m) ? `${m.name} (${note(m).toLowerCase()})` : m.name}</option>)}</optgroup><optgroup label="History">{EXTRA.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</optgroup></select></div>
    </>
  );
}

/** "Channel: pick a text channel from this server." */
function sentence(guild: Guild, { settingsId, key, message }: Problem): string {
  const settings = guild.modules.flatMap((m) => m.settings).find((s) => s.id === settingsId);
  return `${settings?.fields.find((f) => f.key === key)?.label ?? settings?.title ?? 'Settings'}: ${message}`;
}

function SaveBar({ guild, count, server, onSave }: { guild: Guild; count: number; server: ReturnType<typeof useServer>; onSave: () => void }) {
  const { state, problems, notice } = server;
  const saving = state === 'saving';
  const status = saving ? 'Saving…' : problems.length ? `${problems.length} ${problems.length === 1 ? 'setting needs' : 'settings need'} a fix` : count ? `${count} unsaved ${count === 1 ? 'change' : 'changes'}` : state === 'saved' ? 'Saved' : '';
  const visible = count > 0 || saving || state === 'saved' || !!notice;
  return (
    <div class={visible ? 'save-bar' : 'save-bar away'} role="region" aria-label="Unsaved changes">
      <div class="save-text"><p role="status" class={problems.length ? 'bad' : state === 'saved' && !count ? 'good' : undefined}>{state === 'saved' && !count && <Icon name="check" />}{status}</p>{problems[0] && <p class="why">{sentence(guild, problems[0])}</p>}{notice && <p class="error" role="alert">{notice}</p>}</div>
      {(count > 0 || saving) && <div class="row"><button class="btn btn-line btn-sm" type="button" disabled={saving} onClick={server.discard}>Discard</button><button class="btn btn-act btn-sm" type="button" aria-disabled={saving} onClick={() => { if (!saving) onSave(); }}>{saving ? 'Saving…' : 'Save changes'}</button></div>}
    </div>
  );
}

export function Server({ id, tab, csrf, drafts, setDrafts, openTab, back, onExpired }: Props) {
  const load = useLoad(id, () => api.guild(id));
  const server = useServer({ guildId: id, csrf, load, drafts, setDrafts, onExpired });
  const guild = load.data;
  const module = guild?.modules.find((m) => m.id === tab) ?? (EXTRA.some((e) => e.id === tab) ? undefined : guild?.modules[0]);
  const current = module?.id ?? tab;
  const title = module?.name ?? EXTRA.find((e) => e.id === tab)?.name ?? '';
  const heading = useHeadingFocus(current);
  useEffect(() => { document.title = guild ? `${title}: ${guild.name}, DTEmpire dashboard` : 'Dashboard, DTEmpire Bot'; }, [guild, title]);

  if (load.loading) return <><BackButton back={back} /><Skeleton rows={7} label="Loading the server" /></>;
  if (load.error) return <Failure error={load.error} retry={load.reload} back={back} />;
  if (!guild) return null;

  const onSave = async (): Promise<void> => {
    const problem = await server.save();
    if (!problem) return;
    const owner = guild.modules.find((m) => m.settings.some((s) => s.id === problem.settingsId));
    if (owner && owner.id !== current) openTab(owner.id);
    setTimeout(() => reveal(problem), 50);
  };
  return (
    <>
      <BackButton back={back} />
      <div class="server-head"><Picture key={guild.id} url={guild.iconUrl} name={guild.name} /><div><h1>{guild.name}</h1><p class="soft num">{guild.memberCount.toLocaleString()} members</p></div></div>
      <div class="server">
        <Tabs guild={guild} current={current} drafts={drafts} openTab={openTab} />
        <div class="panel">
          <h2 ref={heading} tabIndex={-1}>{title}</h2>
          {module ? <><p class="soft">{module.description}</p><ModuleView key={module.id} guild={guild} module={module} drafts={drafts} problems={server.problems} version={server.version} switching={server.switching} onSwitch={(on) => { void server.toggle(module.id, on); }} onChange={server.change} /></> : tab === 'cases' ? <Cases guildId={id} /> : <Audit guild={guild} />}
          <SaveBar guild={guild} count={countChanges(drafts)} server={server} onSave={() => { void onSave(); }} />
        </div>
      </div>
    </>
  );
}
const BackButton = ({ back }: { back: () => void }) => <button class="back" type="button" onClick={back}><Icon name="back" />All servers</button>;
