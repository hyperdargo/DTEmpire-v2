import type { App } from '../../../core/app.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { safeText, truncate } from '../../../core/text.js';
import { TtlMap } from '../../../core/ttlMap.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed, warningEmbed } from '../../../ui/embeds.js';
import { confirm } from '../../../ui/interactive.js';
import { when } from '../shared.js';
import { planRestore } from './plan.js';
import { currentState, restore } from './restore.js';
import { snapshotSchema, takeSnapshot, type Snapshot } from './snapshot.js';

export const MAX_BACKUPS = 5;
const MAX_BYTES = 3_000_000;
interface Row { id: number; guild_id: string; name: string; data: string; created_by: string; created_at: number }
const busy = new TtlMap<string, true>(60 * 60_000);

export function saveBackup(app: App, guildId: string, name: string, snapshot: Snapshot, userId: string): number {
  const data = JSON.stringify(snapshot);
  if (data.length > MAX_BYTES) throw new UserError('This server is too large to back up.');
  return app.db.transaction(() => {
    const { n } = app.db.prepare('SELECT COUNT(*) AS n FROM utility_backups WHERE guild_id = ?').get(guildId) as { n: number };
    if (n >= MAX_BACKUPS) throw new UserError(`This server already has ${MAX_BACKUPS} backups. The server owner can delete one with \`/backup delete\`.`);
    return Number(app.db.prepare('INSERT INTO utility_backups (guild_id, name, data, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(guildId, name, data, userId, Date.now()).lastInsertRowid);
  })();
}
export function loadBackup(app: App, guildId: string, id: number): { row: Row; snapshot: Snapshot } {
  const row = app.db.prepare('SELECT * FROM utility_backups WHERE id = ? AND guild_id = ?').get(id, guildId) as Row | undefined;
  if (!row) throw new UserError('There is no backup with that number.');
  const parsed = snapshotSchema.safeParse(JSON.parse(row.data));
  if (!parsed.success) throw new UserError('That backup can\'t be read.');
  return { row, snapshot: parsed.data };
}
/** Administrators are not enough: a restore creates roles with permissions. */
export function assertOwner(ctx: Pick<Ctx, 'user' | 'guild'>): void {
  if (ctx.user.id !== ctx.guild.ownerId) throw new UserError('Only the server owner can do that.');
}

const list = (items: string[], max = 1024) => truncate(items.join('\n') || 'None', max);
const idOption: OptionDef = { name: 'id', description: 'Number shown in /backup list', type: 'integer', required: true, min: 1 };

async function runRestore(ctx: Ctx, id: number): Promise<void> {
  assertOwner(ctx);
  const { row, snapshot } = loadBackup(ctx.app, ctx.guild.id, id);
  if (busy.has(ctx.guild.id)) throw new UserError('A restore is already running.');
  const plan = planRestore(snapshot, currentState(ctx.guild));
  const prompt = warningEmbed(`Restore **${safeText(row.name, 50)}** from ${when(row.created_at, 'f')}?\n\nThis creates ${plan.roles.length} missing roles and ${plan.channels.length} missing channels, and fills in bot settings that are unset. Nothing is changed or deleted. Messages are not part of a backup.`)
    .addFields({ name: 'Will be skipped', value: list(plan.skipped.map((s) => safeText(s, 150))) });
  if (!(await confirm(ctx, prompt, 'Restore'))) { await ctx.reply('Cancelled. Nothing was changed.'); return; }
  assertOwner(ctx);
  if (busy.has(ctx.guild.id)) throw new UserError('A restore is already running.');
  busy.set(ctx.guild.id, true);
  try {
    const result = await restore(ctx.app, ctx.guild, snapshot, ctx.user.id);
    const report = embed('Restore finished', `Created ${result.roles} roles and ${result.channels} channels. Filled in ${result.settings} settings groups.`).addFields({ name: `Skipped (${result.skipped.length})`, value: list(result.skipped.map((s) => safeText(s, 150))) });
    // A long restore can outlive the interaction, so fall back to a normal message.
    await ctx.reply(report).catch(() => ctx.channel.send({ embeds: [report] }));
  } finally { busy.delete(ctx.guild.id); }
}

export const backupCommand: CommandDef = {
  name: 'backup', description: 'Saves roles, channels and settings of this server', category: 'utility', userPermissions: ['Administrator'], defaultSubcommand: 'list',
  subcommands: [
    {
      name: 'create', description: 'Saves the server structure, without messages', cooldown: 60, options: [{ name: 'name', description: 'A name to recognise it', type: 'string', maxLength: 50 }],
      execute: (ctx, args) => {
        const snapshot = takeSnapshot(ctx.app, ctx.guild);
        const id = saveBackup(ctx.app, ctx.guild.id, args.str('name') ?? new Date().toISOString().slice(0, 10), snapshot, ctx.user.id);
        return ctx.success(`Backup #${id} saved with ${snapshot.roles.length} roles and ${snapshot.channels.length} channels.`);
      },
    },
    {
      name: 'list', description: 'Shows the backups of this server',
      execute: (ctx) => {
        const rows = ctx.app.db.prepare('SELECT id, name, created_by, created_at FROM utility_backups WHERE guild_id = ? ORDER BY id').all(ctx.guild.id) as Omit<Row, 'data'>[];
        return ctx.reply({ embeds: [embed('Backups', rows.map((r) => `**#${r.id}** ${safeText(r.name, 50)} ${when(r.created_at, 'f')} by <@${r.created_by}>`).join('\n') || 'None yet. Make one with `/backup create`.')], ephemeral: true });
      },
    },
    {
      name: 'view', description: 'Shows what is in a backup', options: [idOption],
      execute: (ctx, args) => {
        const { row, snapshot } = loadBackup(ctx.app, ctx.guild.id, args.numReq('id'));
        const names = (items: { name: string }[]) => truncate(items.map((i) => safeText(i.name, 50)).join(', ') || 'None', 1024);
        return ctx.reply({ embeds: [embed(`Backup #${row.id}`, `${safeText(row.name, 50)}, saved ${when(row.created_at, 'f')}`).addFields({ name: `Roles (${snapshot.roles.length})`, value: names(snapshot.roles) }, { name: `Channels (${snapshot.channels.length})`, value: names(snapshot.channels) }, { name: 'Bot settings', value: truncate(Object.keys(snapshot.settings).join(', ') || 'None', 1024) })], ephemeral: true });
      },
    },
    {
      name: 'delete', description: 'Deletes a backup (server owner only)', options: [idOption],
      execute: async (ctx, args) => {
        assertOwner(ctx);
        const { row } = loadBackup(ctx.app, ctx.guild.id, args.numReq('id'));
        if (!(await confirm(ctx, warningEmbed(`Delete backup #${row.id} **${safeText(row.name, 50)}**? This can't be undone.`), 'Delete'))) return ctx.reply('Cancelled. The backup is still there.');
        ctx.app.db.prepare('DELETE FROM utility_backups WHERE id = ? AND guild_id = ?').run(row.id, ctx.guild.id);
        return ctx.success(`Backup #${row.id} is deleted.`);
      },
    },
    { name: 'restore', description: 'Creates what is missing (server owner only)', options: [idOption], botPermissions: ['ManageRoles', 'ManageChannels'], cooldown: 30, execute: (ctx, args) => runRestore(ctx, args.numReq('id')) },
  ],
};
