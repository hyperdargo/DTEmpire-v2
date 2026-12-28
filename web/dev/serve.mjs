/** Serves dist/ with the mock API and the same CSP as the bot's server. Local use only. */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleMock } from './mock-api.mjs';

const ROOT = fileURLToPath(new URL('../dist', import.meta.url));
const PORT = Number(process.env.PORT ?? 4173);
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8' };

if (!existsSync(ROOT)) throw new Error('Run "npm run build" first.');
/** Listed on every request, so a new build is picked up without a restart. */
const listFiles = () => new Map(readdirSync(ROOT, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
  const file = path.join(e.parentPath, e.name);
  const relative = path.relative(ROOT, file).split(path.sep).join('/');
  return [relative.endsWith('.html') ? `/${relative.replace(/\.html$/, '').replace(/(^|\/)index$/, '')}` : `/${relative}`, file];
}));

function csp(html) {
  const hashes = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(([, attrs, body]) => body && !/\ssrc=/.test(attrs) && !/json/.test(attrs)).map(([, , body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`);
  return ["default-src 'self'", ["script-src 'self'", ...hashes].join(' '), "style-src 'self' 'unsafe-inline'", "img-src 'self' data: https://cdn.discordapp.com", "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');
}

function sendFile(res, file, status = 200) {
  const body = readFileSync(file);
  res.writeHead(status, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff', ...(file.endsWith('.html') && { 'content-security-policy': csp(body.toString('utf8')) }) });
  res.end(body);
}

createServer((req, res) => {
  handleMock(req, res).then((done) => {
    if (done) return;
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const files = listFiles();
    const file = files.get(pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname);
    if (file) sendFile(res, file); else sendFile(res, files.get('/404'), 404);
  }).catch((error) => { process.stderr.write(`${error.stack}\n`); res.writeHead(500); res.end(); });
}).listen(PORT, '127.0.0.1', () => process.stdout.write(`http://127.0.0.1:${PORT} (scenarios: /__mock)\n`));
