import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { ICONS, type IconName } from '../icons.ts';
import { LINKS } from '../site.ts';
import { loginUrl, type ApiError } from './api.ts';

export const Icon = ({ name }: { name: IconName }) => <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">{ICONS[name].map((d) => <path key={d} d={d} />)}</svg>;

/** Pictures come from Discord. A missing or broken one becomes the first letter. */
export function Picture({ url, name }: { url: string | null; name: string }) {
  const [broken, setBroken] = useState(false);
  return url && !broken ? <img class="pic" src={url} alt="" width="48" height="48" onError={() => setBroken(true)} /> : <span class="pic" aria-hidden="true">{[...name.trim()][0] ?? '?'}</span>;
}

export const Skeleton = ({ rows, label }: { rows: number; label: string }) => <div class="skeleton" role="status"><span class="sr">{label}</span>{Array.from({ length: rows }, (_, i) => <span key={i} aria-hidden="true" />)}</div>;

export const Message = ({ title, children }: { title: string; children: ComponentChildren }) => <div class="message"><h2>{title}</h2>{children}</div>;

const TITLES: Readonly<Record<number, string>> = { 401: 'Your sign-in has ended', 403: 'You can’t do that', 404: 'You can’t open this server', 429: 'Too many requests', 503: 'Discord is not answering' };

export function Failure({ error, retry, back }: { error: ApiError; retry: () => void; back?: () => void }) {
  return (
    <div class="message" role="alert">
      <h2>{TITLES[error.status] ?? 'This did not load'}</h2>
      {error.status === 404 ? <p>It may have been removed, or you no longer have Manage Server there. The bot also has to be a member.</p> : <p>{error.status === 401 ? 'Sign in again to carry on where you were.' : error.message}</p>}
      <div class="row">
        {error.status === 401 ? <a class="btn btn-act" href={loginUrl()}>Sign in with Discord</a> : <button class="btn btn-act" type="button" onClick={retry}>Try again</button>}
        {back && <button class="btn btn-line" type="button" onClick={back}>All servers</button>}
        {error.status !== 401 && error.status !== 404 && <a class="btn btn-line" href="/status">Check the bot’s status</a>}
      </div>
    </div>
  );
}

export function SignedOut() {
  return (
    <div class="message">
      <h1>Your servers, one page</h1>
      <p>Sign in with Discord to change the bot’s settings, read moderation cases and see who changed what. You need Manage Server in the servers you want to open.</p>
      <a class="btn btn-act" href={loginUrl()}>Sign in with Discord</a>
      <p class="soft">We see your name, avatar and list of servers. We do not see your email or messages. <a href="/privacy">Read the privacy page</a>.</p>
      <p class="soft">Bot not in your server yet? <a href={LINKS.invite}>Add it first</a>.</p>
    </div>
  );
}
