import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const say = (text) => { process.stdout.write(`[launcher] ${text}\n`); };

export function nodeIsNewEnough(version) {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 12);
}

function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, stdio: 'inherit', shell: command === 'npm' && process.platform === 'win32' }).status === 0;
}

function hashOf(root, names) {
  const hash = createHash('sha256');
  const visit = (relative) => {
    const full = path.join(root, relative);
    if (!existsSync(full)) return;
    const children = readdirSync(path.dirname(full), { withFileTypes: true }).find((e) => e.name === path.basename(full))?.isDirectory();
    if (children) { for (const name of readdirSync(full).sort()) visit(path.join(relative, name)); return; }
    hash.update(`${relative.replaceAll('\\', '/')}\0`).update(readFileSync(full)).update('\0');
  };
  names.forEach(visit);
  return hash.digest('hex');
}

/** Runs `build` only when the source changed since the last successful one. */
function buildOnce(root, sources, output, build) {
  const stamp = path.join(root, output, '.source-hash');
  const hash = hashOf(root, sources);
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === hash) return true;
  if (!build()) return false;
  writeFileSync(stamp, hash);
  return true;
}

export function buildBot(root) {
  return buildOnce(root, ['src', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json'], 'dist', () => {
    say('Building the bot...');
    if (!existsSync(path.join(root, 'node_modules', 'typescript')) && !run('npm', ['install', '--include=dev', '--no-audit', '--no-fund'], root)) return false;
    return run('npm', ['run', 'build'], root);
  });
}

export function buildWebsite(root) {
  return buildOnce(root, ['web/src', 'web/public', 'web/package.json', 'web/package-lock.json', 'web/astro.config.mjs'], 'web/dist', () => {
    say('Building the website, this takes about a minute...');
    return run('npm', ['--prefix', 'web', 'ci', '--include=dev', '--no-audit', '--no-fund'], root) && run('npm', ['run', 'build:web'], root);
  });
}

/** Panels often install packages with another Node version than the one that runs the bot. */
export function fixNativeModules(root) {
  const works = () => spawnSync(process.execPath, ['--input-type=module', '-e', 'import D from "better-sqlite3"; new D(":memory:").close(); await import("@napi-rs/canvas")'], { cwd: root, stdio: 'ignore' }).status === 0;
  if (works()) return true;
  say('Rebuilding native packages for this Node version...');
  run('npm', ['rebuild', 'better-sqlite3', '@napi-rs/canvas'], root);
  return works();
}

/** The first start next to v2 data brings it over. The importer backs everything up and only reads the old files. */
export function importOldData(root, dataDir) {
  if (!existsSync(path.join(dataDir, 'database.json')) || existsSync(path.join(dataDir, 'dtempire.db'))) return true;
  say('Found v2 data. Importing it once...');
  return run(process.execPath, ['dist/import/cli.js', '--from', dataDir, '--data', dataDir], root);
}

export function savedSecret(dataDir) {
  const file = path.join(dataDir, '.session-secret');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const secret = randomBytes(32).toString('hex');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
