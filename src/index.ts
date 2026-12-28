import 'dotenv/config';
import { App } from './core/app.js';
import { loadEnv } from './core/env.js';
import { createLogger } from './core/logger.js';
import { modules } from './modules/index.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const log = createLogger(env);
  const app = new App(env, log, modules);
  let stopping = false;
  const stop = (signal: string, code = 0) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), 10_000).unref();
    void app.stop().catch((err: unknown) => log.error({ err }, 'shutdown failed')).finally(() => process.exit(code));
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('unhandledRejection', (err) => log.error({ err }, 'unhandled rejection'));
  process.on('uncaughtException', (err) => { log.fatal({ err }, 'uncaught exception'); stop('uncaughtException', 1); });
  await app.start();
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
