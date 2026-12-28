import { useEffect, useState } from 'preact/hooks';
import { LINKS } from '../site.ts';
import { api, asApiError, inviteUrlFor, loginUrl } from './api.ts';
import { countChanges, type Drafts } from './forms.ts';
import { stashDrafts, takeDrafts, useHeadingFocus, useLoad, useRoute, type AllDrafts } from './hooks.ts';
import { Server } from './Server.tsx';
import type { GuildList, GuildSummary, Me } from './types.ts';
import { Failure, Message, Picture, SignedOut, Skeleton } from './ui.tsx';

function Servers({ data, drafts, open }: { data: GuildList; drafts: AllDrafts; open: (id: string) => void }) {
  if (!data.guilds.length) return <Message title="No servers to manage"><p>You need to own a server, or have Manage Server in it, to see it here. If someone just gave you that permission, sign in again.</p><div class="row"><a class="btn btn-act" href={LINKS.invite}>Add the bot to a server</a><a class="btn btn-line" href={loginUrl()}>Sign in again</a></div></Message>;
  const groups = [{ title: 'With the bot', items: data.guilds.filter((g) => g.installed) }, { title: 'Without the bot', items: data.guilds.filter((g) => !g.installed) }].filter((g) => g.items.length);
  const row = (g: GuildSummary) => g.installed
    ? <a class="server-row" href={`/dashboard?server=${g.id}`} onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); open(g.id); }}><Picture url={g.iconUrl} name={g.name} /><span>{g.name}</span><small>{countChanges(drafts[g.id] ?? {}) ? 'Unsaved changes' : 'Open settings'}</small></a>
    : <a class="server-row" href={inviteUrlFor(data.inviteUrl, g.id, LINKS.invite)}><Picture url={g.iconUrl} name={g.name} /><span>{g.name}</span><small>Add the bot</small></a>;
  return <>{groups.map((group) => <section key={group.title} class="server-group" aria-label={group.title}><h2>{group.title}</h2><ul class="server-list">{group.items.map((g) => <li key={g.id}>{row(g)}</li>)}</ul></section>)}</>;
}

function NotInstalled({ guild, inviteUrl, back, retry }: { guild: GuildSummary; inviteUrl: string; back: () => void; retry: () => void }) {
  return <Message title={`The bot is not in ${guild.name}`}><p>Add it, then come back to this page.</p><div class="row"><a class="btn btn-act" href={inviteUrlFor(inviteUrl, guild.id, LINKS.invite)}>Add to this server</a><button class="btn btn-line" type="button" onClick={retry}>I have added it</button><button class="btn btn-line" type="button" onClick={back}>All servers</button></div></Message>;
}

function Account({ me, unsaved, onOut }: { me: Me; unsaved: boolean; onOut: () => void }) {
  const [problem, setProblem] = useState('');
  const signOut = async (): Promise<void> => {
    if (unsaved && !confirm('You have unsaved changes. Sign out and lose them?')) return;
    try { await api.logout(me.csrfToken); onOut(); } catch (error) { const failure = asApiError(error); if (failure.status === 401) onOut(); else setProblem(failure.message); }
  };
  return <div class="account"><Picture url={me.user.avatarUrl} name={me.user.name} /><span>{me.user.name}</span><button class="btn btn-line btn-sm" type="button" onClick={() => { void signOut(); }}>Sign out</button>{problem && <p class="error" role="alert">{problem}</p>}</div>;
}

function Expired({ hasDrafts }: { hasDrafts: boolean }) {
  return <Message title="Your sign-in has ended"><p role="alert">{hasDrafts ? 'Sign in again. Your unsaved changes are kept in this tab and will be waiting.' : 'Sign in again to carry on where you were.'}</p><a class="btn btn-act" href={loginUrl()}>Sign in with Discord</a></Message>;
}

function SignedIn({ me, onOut }: { me: Me; onOut: () => void }) {
  const [route, go] = useRoute();
  const [drafts, setDrafts] = useState<AllDrafts>(takeDrafts);
  const [expired, setExpired] = useState(false);
  const list = useLoad('guilds', api.guilds);
  const heading = useHeadingFocus(route.server);
  const unsaved = Object.values(drafts).some((d) => countChanges(d) > 0);
  useEffect(() => {
    if (!unsaved || expired) return undefined;
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [unsaved, expired]);
  useEffect(() => { if (!route.server) document.title = 'Dashboard, DTEmpire Bot'; }, [route.server]);

  if (expired) return <Expired hasDrafts={unsaved} />;
  const expire = (): void => { stashDrafts(drafts); setExpired(true); };
  const back = (): void => go({});
  const missing = list.data?.guilds.find((g) => g.id === route.server && !g.installed);
  const setFor = (id: string) => (change: (old: Drafts) => Drafts): void => setDrafts((all) => ({ ...all, [id]: change(all[id] ?? {}) }));
  if (missing && list.data) return <NotInstalled guild={missing} inviteUrl={list.data.inviteUrl} back={back} retry={list.reload} />;
  if (route.server) return <Server key={route.server} id={route.server} tab={route.tab} csrf={me.csrfToken} drafts={drafts[route.server] ?? {}} setDrafts={setFor(route.server)} openTab={(tab) => go({ server: route.server, tab })} back={back} onExpired={expire} />;
  return (
    <>
      <div class="dash-head"><h1 ref={heading} tabIndex={-1}>Your servers</h1><Account me={me} unsaved={unsaved} onOut={onOut} /></div>
      {list.loading && <Skeleton rows={4} label="Loading your servers" />}
      {list.error && <Failure error={list.error} retry={list.reload} />}
      {list.data && <Servers data={list.data} drafts={drafts} open={(server) => go({ server })} />}
    </>
  );
}

export function App() {
  const me = useLoad('me', api.me);
  const [out, setOut] = useState(false);
  if (out || me.error?.status === 401) return <SignedOut />;
  if (me.error) return <Failure error={me.error} retry={me.reload} />;
  return me.data ? <SignedIn me={me.data} onOut={() => setOut(true)} /> : <Skeleton rows={4} label="Loading the dashboard" />;
}
