import { mkdirSync, writeFileSync } from 'node:fs';
import { modules } from '../modules/index.js';
import { buildCommandExport } from './commandExport.js';

const target = process.argv[2] ?? 'web/src/data/commands.json';
mkdirSync(target.replace(/[^/\\]+$/, '') || '.', { recursive: true });
writeFileSync(target, `${JSON.stringify(buildCommandExport(modules, '^'), null, 2)}\n`);
process.stdout.write(`Wrote ${target}\n`);
