const INVISIBLE = /[\p{Cf}\u034f\ufe00-\ufe0f]/gu;
const INVITE = /(?:discord(?:app)?\s{0,3}\.\s{0,3}com[\s/]{1,5}invite|(?:discord|dsc|invite)\s{0,3}\.\s{0,3}gg|discord\s{0,3}\.\s{0,3}(?:me|li))\s{0,3}\/[\s/]{0,5}([\w-]{2,64})/gi;
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

const clean = (text: string) => text.normalize('NFKC').replace(INVISIBLE, '');

/** Every http(s) address in the text. One inside another's path or query counts by itself, because a redirect leads there. */
export function extractUrls(text: string): string[] {
  return [...text.matchAll(/https?:\/\//gi)].map((match) => /^[^\s<>]*/.exec(text.slice(match.index, match.index + 2_000))![0]);
}

/** Undoes %3A%2F%2F and the like. Unlike decodeURIComponent it can't be stopped by one stray "%". */
const unescapeAscii = (text: string) => text.replace(/%([2-7][0-9a-f])/gi, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)));

function decode(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}

/** Codes of all Discord invites, including disguised ones. */
export function inviteCodes(text: string): string[] {
  const plain = clean(text);
  const candidates = [plain.replaceAll('\\', '/'), ...extractUrls(plain).map(decode)];
  return [...new Set(candidates.flatMap((c) => [...c.matchAll(INVITE)].map((m) => m[1]!)))];
}

function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.toLowerCase().replace(/[^a-z0-9\]]+$/, '');
  } catch { return ''; }
}
const isMessageLink = (url: string, host: string) => /^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/.test(host) && /^https?:\/\/[^/]+\/channels\//i.test(url);

/** Links whose real host is not on the allowlist. Links to Discord messages are always fine. */
export function blockedLinks(text: string, allowedDomains: readonly string[]): string[] {
  const plain = clean(text);
  return [...new Set([...extractUrls(plain), ...extractUrls(unescapeAscii(plain))])].filter((url) => {
    const host = hostOf(url);
    if (isMessageLink(url, host)) return false;
    return !host || !allowedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  });
}

/** "https://www.Example.com/x" -> "example.com"; null when it is not a domain. */
export function domainOf(input: string): string | null {
  const text = input.trim().toLowerCase().replace(/^\*\./, '');
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^https?:\/\//.test(text) ? text : `https://${text}`);
    const host = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
    return HOST.test(host) && host.length <= 253 ? host : null;
  } catch { return null; }
}
