/** Development only: answers /api and /auth like the bot's server does. Never part of a build. */
import { AUDIT, CASES, GUILDS, guildDetail, USER } from './mock-data.mjs';

const SCENARIOS = {
  normal: 'Signed in as the server owner, everything works', member: 'Signed in as a manager without Moderate Members who does not own the server', signedout: 'Signed out', expired: 'Session ends when a server is saved', expiredread: 'Session ends when a server is opened',
  empty: 'No servers to manage', error: 'Every request fails with 500', discord: 'Discord does not answer (503)', forbidden: 'Access to the server was removed (404)', slow: 'Every answer takes 2.5 seconds',
  savefails: 'Saving fails with 500', limit: 'Saving is rate limited (429)', toolarge: 'Saving is refused as too large (413)', nocases: 'No cases and no audit entries', offline: 'The bot is offline', malformed: 'The server sends HTML instead of JSON',
};
const CSRF = 'mock-csrf-token';
const MAX_BODY = 64 * 1024;
const fresh = () => new Map(GUILDS.map((g) => [g.id, guildDetail(g)]));
let guilds = fresh();

const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(body)); return true; };
const fail = (res, status, error, headers) => send(res, status, { error }, headers);
const cookie = (value) => ({ 'set-cookie': `mock=${value}; Path=/; SameSite=Lax` });
const redirect = (res, to, scenario) => { res.writeHead(303, { location: to, ...cookie(scenario) }); res.end(); return true; };
const scenarioOf = (req) => /(?:^|;\s*)mock=(\w+)/.exec(req.headers.cookie ?? '')?.[1] ?? 'normal';

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** Same message format as the real server: "<Field label>: <what is wrong>". */
function problemWith(field, value) {
  if (!field) return 'That setting does not exist.';
  if (field.type === 'number' && typeof value !== 'number') return `${field.label}: must be a number`;
  if (field.type === 'number' && field.min !== undefined && value < field.min) return `${field.label}: must be at least ${field.min}`;
  if (field.type === 'number' && field.max !== undefined && value > field.max) return `${field.label}: must be at most ${field.max}`;
  if (typeof value === 'string' && value.includes('invalid')) return `${field.label}: that text is not allowed`;
  return undefined;
}

const replaceModule = (guild, moduleId, change) => { guilds = new Map(guilds).set(guild.id, { ...guild, modules: guild.modules.map((m) => (m.id === moduleId ? change(m) : m)) }); };

function saveSettings(res, guild, settingsId, patch, scenario) {
  const module = guild.modules.find((m) => m.settings.some((s) => s.id === settingsId));
  const settings = module?.settings.find((s) => s.id === settingsId);
  if (!settings) return fail(res, 404, 'There is no such setting.');
  if (scenario === 'member' && settingsId.startsWith('protection.antinuke')) return fail(res, 403, 'Only the server owner can change this.');
  if (scenario === 'member' && 'disabledCommands' in patch) return fail(res, 403, 'Only the server owner can turn the antinuke command on or off.');
  for (const [key, value] of Object.entries(patch)) {
    const problem = problemWith(settings.fields.find((f) => f.key === key), value);
    if (problem) return fail(res, 400, problem);
  }
  const values = { ...settings.values, ...patch };
  replaceModule(guild, module.id, (m) => ({ ...m, settings: m.settings.map((s) => (s.id === settingsId ? { ...s, values } : s)) }));
  return send(res, 200, { values });
}

function setModule(res, guild, moduleId, enabled, scenario) {
  const module = guild.modules.find((m) => m.id === moduleId);
  if (!module) return fail(res, 404, 'There is no such module.');
  if (module.locked && !enabled) return fail(res, 409, 'This module is always on.');
  if (scenario === 'member' && moduleId === 'protection' && !enabled) return fail(res, 403, 'Only the server owner can turn this off, because it includes anti-nuke.');
  replaceModule(guild, moduleId, (m) => ({ ...m, enabled }));
  return send(res, 200, { enabled });
}

const WRITE_FAILURES = { expired: [401, 'Sign in first.'], savefails: [500, 'Something went wrong on our side.'], limit: [429, 'Too many changes. Slow down.', { 'retry-after': '20' }], toolarge: [413, 'That request is too large.'] };

async function writeProblem(req, res, scenario) {
  if (req.headers['x-csrf-token'] !== CSRF) return fail(res, 403, 'That request could not be verified. Reload the page and try again.');
  if (WRITE_FAILURES[scenario]) return fail(res, ...WRITE_FAILURES[scenario]);
  return false;
}

async function writeRoute(req, res, scenario, guild, kind, target) {
  const text = await readBody(req);
  if (await writeProblem(req, res, scenario)) return true;
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return fail(res, 415, 'Send JSON.');
  if (Buffer.byteLength(text) > MAX_BODY) return fail(res, 413, 'That request is too large.');
  const body = JSON.parse(text);
  if (kind === 'settings' && req.method === 'PATCH') return saveSettings(res, guild, target, body, scenario);
  if (kind === 'modules' && req.method === 'PUT') return setModule(res, guild, target, body.enabled, scenario);
  return fail(res, 404, 'Not found.');
}

/** Someone who is not the owner gets `protection` locked while it is on. */
const viewFor = (guild, scenario) => (scenario === 'member' ? { ...guild, modules: guild.modules.map((m) => (m.id === 'protection' ? { ...m, locked: m.enabled } : m)) } : guild);

function guildRoute(req, res, url, scenario) {
  const [, guildId, kind, target] = /^\/api\/guilds\/(\d+)(?:\/(\w+)(?:\/([\w.]+))?)?$/.exec(url.pathname) ?? [];
  const guild = guilds.get(guildId);
  if (scenario === 'expiredread') return fail(res, 401, 'Sign in first.');
  if (!guild || scenario === 'forbidden' || !GUILDS.find((g) => g.id === guildId)?.installed) return fail(res, 404, "Server not found, or you can't manage it.");
  if (req.method !== 'GET') return writeRoute(req, res, scenario, guild, kind, target);
  if (!kind) return send(res, 200, viewFor(guild, scenario));
  if (kind !== 'cases' && kind !== 'audit') return fail(res, 404, 'Not found.');
  const before = Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
  if (kind === 'cases' && scenario === 'member') return fail(res, 403, 'You need Moderate Members to see cases.');
  const [name, all, key] = kind === 'cases' ? ['cases', CASES, 'number'] : ['entries', AUDIT, 'id'];
  const rest = scenario === 'nocases' ? [] : all.filter((item) => item[key] < before);
  return send(res, 200, { [name]: rest.slice(0, 25), nextBefore: rest.length > 25 ? rest[24][key] : null });
}

const STATUS = { online: true, pingMs: 48, uptimeSec: 273_845, guilds: 3, version: '3.0.0' };

function api(req, res, url, scenario) {
  if (scenario === 'error') return fail(res, 500, 'Something went wrong on our side.');
  if (scenario === 'malformed') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<h1>proxy</h1>'); return true; }
  if (url.pathname === '/api/status') return send(res, 200, scenario === 'offline' ? { ...STATUS, online: false, pingMs: null, uptimeSec: 42, guilds: 0 } : STATUS);
  if (scenario === 'signedout') return fail(res, 401, 'Sign in first.');
  if (url.pathname === '/api/me') return send(res, 200, { user: USER, csrfToken: CSRF });
  if (scenario === 'discord') return fail(res, 503, 'Discord is not answering. Try again in a moment.');
  if (url.pathname === '/api/guilds') return send(res, 200, { guilds: scenario === 'empty' ? [] : GUILDS, inviteUrl: 'https://discord.com/oauth2/authorize?client_id=0&scope=bot' });
  return guildRoute(req, res, url, scenario);
}

function picker(res, current) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>Mock scenarios</title><h1>Mock scenarios</h1><ul>${Object.entries(SCENARIOS).map(([key, text]) => `<li><a href="/__mock?set=${key}">${text}</a>${key === current ? ' (current)' : ''}</li>`).join('')}</ul>`);
  return true;
}

function auth(req, res, url) {
  if (url.pathname === '/auth/login') { const next = url.searchParams.get('next') ?? ''; return redirect(res, /^\/(?![/\\])/.test(next) ? next : '/dashboard', 'normal'); }
  if (url.pathname !== '/auth/logout' || req.method !== 'POST') return fail(res, 404, 'Not found.');
  return req.headers['x-csrf-token'] === CSRF ? send(res, 200, { ok: true }, cookie('signedout')) : fail(res, 403, 'That request could not be verified. Reload the page and try again.');
}

/** Resolves to true when the request was answered. */
export async function handleMock(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const scenario = scenarioOf(req);
  if (url.pathname === '/__mock') {
    const wanted = url.searchParams.get('set');
    if (!wanted || !Object.hasOwn(SCENARIOS, wanted)) return picker(res, scenario);
    guilds = fresh(); // choosing a scenario starts over
    return redirect(res, '/dashboard', wanted);
  }
  if (url.pathname.startsWith('/auth/')) return auth(req, res, url);
  if (!url.pathname.startsWith('/api/')) return false;
  if (scenario === 'slow') await new Promise((resolve) => { setTimeout(resolve, 2500); });
  return api(req, res, url, scenario);
}
