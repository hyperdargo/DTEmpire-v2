// Start file for panels such as Pterodactyl: prepares everything, then runs the bot in this process.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBot, buildWebsite, fixNativeModules, importOldData, nodeIsNewEnough, savedSecret, say } from './launcher/prepare.js';
import { panelSettings } from './launcher/settings.js';

const root = path.dirname(fileURLToPath(import.meta.url));
function stop(reason) { say(reason); process.exit(1); }

process.chdir(root);
if (!nodeIsNewEnough(process.versions.node)) stop(`DTEmpire v3 needs Node.js 22.12 or newer, this is ${process.versions.node}. In Pterodactyl: Startup > Docker Image > Node 24.`);

await import('dotenv/config');
const dataDir = path.resolve(process.env.DATA_DIR?.trim() || './data');
const { add, warnings } = panelSettings(process.env, () => savedSecret(dataDir));
Object.assign(process.env, add);
warnings.forEach(say);

if (!buildBot(root)) stop('The bot could not be built. The error is above.');
if (!fixNativeModules(root)) stop('better-sqlite3 or @napi-rs/canvas does not work on this Node version. Delete node_modules and start again.');
if (process.env.WEB_ENABLED === 'true' && !buildWebsite(root)) say('The website could not be built. The bot starts without its pages.');
if (!importOldData(root, dataDir)) stop('The v2 data could not be imported, so the bot was not started. Your old files are unchanged.');

await import('./dist/index.js');
