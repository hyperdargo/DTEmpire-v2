import type { App } from '../../core/app.js';
import { createScrubber } from '../../core/logger.js';
import { safeText, truncate } from '../../core/text.js';
import type { CommandDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { paginate } from '../../ui/interactive.js';
import { when } from './shared.js';

export const MAX_ERRORS = 200;

/** Removes configured secrets and anything that looks like a credential. */
export function redact(app: App, text: string): string {
  return createScrubber(app.env)(text)
    .replace(/https?:\/\/[^\s]*\/webhooks\/\S+/gi, '[webhook]')
    .replace(/\b(bearer|bot|token|secret|password|authorization|api[_-]?key|client_secret)(["']?\s*[:=]\s*["']?|\s+)[^\s"',;&]{6,}/gi, '$1 [redacted]')
    .replace(/[\w-]{23,28}\.[\w-]{6}\.[\w-]{27,}/g, '[token]');
}

export function recordError(app: App, source: string, err: unknown): void {
  const text = err instanceof Error ? `${err.name}: ${err.message}\n${(err.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 3).join('\n')}` : String(err);
  try {
    app.db.transaction(() => {
      app.db.prepare('INSERT INTO utility_errors (source, message, created_at) VALUES (?, ?, ?)').run(source, truncate(redact(app, text), 800), Date.now());
      app.db.prepare('DELETE FROM utility_errors WHERE id <= (SELECT max(id) FROM utility_errors) - ?').run(MAX_ERRORS);
    })();
  } catch (failure) { app.log.warn({ err: failure }, 'could not store an error'); }
}

const stops = new WeakMap<App, () => void>();
/** The entry point already handles these events; this only takes a copy. */
export function watchProcess(app: App): void {
  if (stops.has(app)) return;
  app.onError = (source, err) => recordError(app, source, err);
  const rejected = (err: unknown) => recordError(app, 'unhandled rejection', err);
  const crashed = (err: unknown) => recordError(app, 'crash', err);
  process.on('unhandledRejection', rejected);
  process.on('uncaughtExceptionMonitor', crashed);
  stops.set(app, () => { process.off('unhandledRejection', rejected); process.off('uncaughtExceptionMonitor', crashed); });
}
export function unwatchProcess(app: App): void { stops.get(app)?.(); stops.delete(app); }

interface Row { id: number; source: string; message: string; created_at: number }
export const errorlogCommand: CommandDef = {
  name: 'errorlog', description: 'Recent command errors and crashes', category: 'utility', aliases: ['errors', 'crashlog'], ownerOnly: true, defaultSubcommand: 'view',
  subcommands: [
    {
      name: 'view', description: 'Shows recent errors, secrets removed',
      execute: async (ctx) => {
        const rows = ctx.app.db.prepare('SELECT * FROM utility_errors ORDER BY id DESC LIMIT 50').all() as Row[];
        if (!rows.length) return ctx.reply(embed('Errors', 'Nothing recorded.'));
        const pages = Array.from({ length: Math.ceil(rows.length / 5) }, (_, i) => embed('Errors', rows.slice(i * 5, i * 5 + 5).map((r) => `**${r.source}** ${when(r.created_at)}\n${safeText(r.message, 500)}`).join('\n\n')));
        return paginate(ctx, pages);
      },
    },
    { name: 'clear', description: 'Empties the list', execute: (ctx) => { ctx.app.db.prepare('DELETE FROM utility_errors').run(); return ctx.success('The error list is empty.'); } },
  ],
};
