import 'dotenv/config';
import { parseArgs } from 'node:util';
import { formatReport } from './report.js';
import { FailedImport, runImport } from './run.js';
import { ImportError } from './source.js';

const HELP = `Moves the data of the old bot into v3. Stop both bots first.

  npm run import:legacy -- --from <old data folder> [--data <v3 data folder>] [--dry-run] [--replace]

  --from      The old bot's data folder, the one that holds database.json. It is only read.
  --data      Where v3 keeps its database. Default: DATA_DIR, or ./data.
  --dry-run   Does everything on a temporary copy, prints the report and saves nothing.
  --replace   Lets the old data overwrite v3 data. Without it, a member or server that already
              has data in v3 keeps it and is listed as a conflict. With it, that member's v3
              balance, properties, deposits, loan, level and birthday, and that server's
              settings, tax pool, lottery and sticky messages are replaced by the old ones:
              whatever was earned or changed in v3 since is lost. Cases, tickets, giveaways,
              polls and suggestions are only ever added, never replaced.
`;
const print = (text: string): void => { process.stdout.write(`${text}\n`); };

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { from: { type: 'string' }, data: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, replace: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false } },
  });
  if (values.help) { print(HELP); return 0; }
  if (!values.from) { process.stderr.write(`Missing --from.\n\n${HELP}`); return 2; }
  if (values.replace) print('--replace: v3 data of members and servers that are also in the old files will be overwritten.\n');
  const { report, reportFile, backupDir } = await runImport({ from: values.from, dataDir: values.data ?? (process.env.DATA_DIR?.trim() || './data'), dryRun: values['dry-run'], replace: values.replace });
  print(formatReport(report));
  if (backupDir) print(`Backup of the old files and of the previous v3 database: ${backupDir}\n${reportFile ? `Full report: ${reportFile}` : 'The report file could not be written, but the data is saved.'}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  if (err instanceof FailedImport) {
    if (Object.keys(err.result.report.types).length) print(formatReport(err.result.report));
    if (err.result.reportFile) print(`Full report: ${err.result.reportFile}`);
  }
  process.stderr.write(`Import stopped: ${err instanceof Error ? err.message : String(err)}\n`);
  // Our own messages explain themselves; anything else needs the details to be fixed.
  if (err instanceof FailedImport && !(err.cause instanceof ImportError) && err.cause instanceof Error) process.stderr.write(`${err.cause.stack ?? ''}\n`);
  process.exitCode = 1;
}
