import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { isRec, type Rec } from './values.js';

/** A problem the owner can act on. Shown without a stack trace. */
export class ImportError extends Error {}

const DATABASE = 'database.json';
const WORDS = 'bad-words.json';
const LINKS = 'link-channels.json';
export interface Source { dir: string; hash: string; database: Rec; words: Rec; links: Rec; otherFiles: string[]; rejectedKeys: number }

const POLLUTING = new Set(['__proto__', 'constructor', 'prototype']);

function parse(file: string, bytes: Buffer): { data: Rec; rejected: number } {
  let rejected = 0;
  let data: unknown;
  try {
    data = JSON.parse(bytes.toString('utf8').replace(/^\ufeff/, ''), (key, value: unknown) => {
      if (!POLLUTING.has(key)) return value;
      rejected++;
      return undefined;
    });
  } catch (err) {
    throw new ImportError(`${file} is not valid JSON (${err instanceof Error ? err.message : 'unknown error'}). It may have been cut off while the old bot was saving. Nothing was imported.`);
  }
  if (!isRec(data)) throw new ImportError(`${file} does not contain the expected data. Nothing was imported.`);
  return { data, rejected };
}

function readBytes(dir: string): { name: string; bytes: Buffer | null }[] {
  return [DATABASE, WORDS, LINKS].map((name) => {
    const file = path.join(dir, name);
    return { name, bytes: existsSync(file) ? readFileSync(file) : null };
  });
}
function hashOf(files: { name: string; bytes: Buffer | null }[]): string {
  const hash = createHash('sha256');
  for (const { name, bytes } of files) hash.update(`${name}:${bytes?.length ?? -1}:`).update(bytes ?? '');
  return hash.digest('hex');
}
export const sourceHash = (dir: string): string => hashOf(readBytes(dir));

/** Reads the old files. Never writes to them. */
export function readSource(from: string): Source {
  const dir = path.resolve(from);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new ImportError(`There is no folder ${dir}.`);
  const files = readBytes(dir);
  const [database, words, links] = files.map(({ name, bytes }) => (bytes ? parse(path.join(dir, name), bytes) : { data: {}, rejected: 0 }));
  if (!files[0]!.bytes) throw new ImportError(`${dir} has no ${DATABASE}. Give the old bot's data folder, the one that holds ${DATABASE}.`);
  const known = new Set([DATABASE, WORDS, LINKS]);
  return {
    dir, hash: hashOf(files), database: database!.data, words: words!.data, links: links!.data,
    otherFiles: jsonFiles(dir).filter((name) => !known.has(name)), rejectedKeys: database!.rejected + words!.rejected + links!.rejected,
  };
}
export const jsonFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith('.json')).map((f) => f.name).sort();
