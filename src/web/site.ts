import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sha256 } from './crypto.js';

interface Page { html: string; etag: string; csp: string }
export interface Site { pages: ReadonlyMap<string, Page>; assets: ReadonlyMap<string, string>; notFound: Page | undefined }

// Comments are matched first, so a "<script>" mentioned in one is not taken for a real tag.
const SCRIPT = /<!--[\s\S]*?-->|<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/script\s*>/gi;
const NOT_EXECUTED = /\btype\s*=\s*["']?application\/(?:ld\+)?json\b/i;

/** CSP hashes of the inline scripts in a page. Browsers hash the text after turning CRLF into LF. */
export function inlineScriptHashes(html: string): string[] {
  const hashes = [...html.matchAll(SCRIPT)].flatMap(([, attributes, body]) =>
    body && !/\ssrc\s*=/i.test(attributes ?? '') && !NOT_EXECUTED.test(attributes ?? '') ? [`'sha256-${sha256(body.replace(/\r\n?/g, '\n'), 'base64')}'`] : []);
  return [...new Set(hashes)];
}

/** No unsafe-inline for scripts. Inline styles stay allowed: Astro emits them and they cannot run code. */
export function pageCsp(html: string, secure: boolean): string {
  return [
    "default-src 'self'", ["script-src 'self'", ...inlineScriptHashes(html)].join(' '), "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https://cdn.discordapp.com", "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ...(secure ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

/**
 * Lists the build once. Requests are looked up in this list and never turned into file paths,
 * which rules out path traversal. Pages stay in memory so that the hashes always match them;
 * restart the bot after building the site again.
 */
export function loadSite(root: string, secure: boolean): Site {
  const pages = new Map<string, Page>();
  const assets = new Map<string, string>();
  const entries = existsSync(root) ? readdirSync(root, { recursive: true, withFileTypes: true }) : [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(root, file).split(path.sep).join('/');
    if (relative.split('/').some((part) => part.startsWith('.') && part !== '.well-known')) continue;
    if (!relative.endsWith('.html')) { assets.set(`/${relative}`, relative); continue; }
    const html = readFileSync(file, 'utf8');
    pages.set(cleanUrl(relative), { html, etag: `"${sha256(html, 'base64url')}"`, csp: pageCsp(html, secure) });
  }
  const notFound = pages.get('/404');
  pages.delete('/404');
  return { pages, assets, notFound };
}

/** "index.html" -> "/", "docs/index.html" and "docs.html" -> "/docs". */
const cleanUrl = (relative: string): string => `/${relative.replace(/\.html$/, '').replace(/(^|\/)index$/, '')}`;

function requestPath(request: FastifyRequest): string | undefined {
  try {
    const pathname = decodeURIComponent(request.url.split(/[?#]/, 1)[0]!);
    return pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  } catch { return undefined; }
}

function sendPage(request: FastifyRequest, reply: FastifyReply, page: Page, status = 200): FastifyReply {
  void reply.headers({ 'content-security-policy': page.csp, 'cache-control': 'no-cache' });
  if (status === 200) {
    void reply.header('etag', page.etag);
    if (request.headers['if-none-match']?.includes(page.etag)) return reply.code(304).send();
  }
  return reply.code(status).type('text/html; charset=utf-8').send(page.html);
}

export async function siteRoutes(server: FastifyInstance, root: string, secure: boolean): Promise<void> {
  const site = loadSite(root, secure);
  await server.register(fastifyStatic, { serve: false, cacheControl: false });

  server.setNotFoundHandler({ preHandler: server.rateLimit() }, (request, reply) => {
    const wantsPage = (request.method === 'GET' || request.method === 'HEAD') && !/^\/(?:api|auth)(?:\/|$)/.test(request.url);
    if (wantsPage && site.notFound) return sendPage(request, reply, site.notFound, 404);
    return reply.code(404).send({ error: 'Not found.' });
  });

  server.get('/*', (request, reply) => {
    const pathname = requestPath(request);
    const page = pathname && site.pages.get(pathname);
    if (page) return sendPage(request, reply, page);
    const asset = pathname && site.assets.get(pathname);
    if (!asset) return reply.callNotFound();
    // Astro puts a content hash in every name under /_astro, so those never change.
    void reply.header('cache-control', asset.startsWith('_astro/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
    return reply.sendFile(asset, root);
  });
}
