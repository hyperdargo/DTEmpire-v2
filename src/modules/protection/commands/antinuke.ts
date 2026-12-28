import { PermissionFlagsBits } from 'discord.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { safeText } from '../../../core/text.js';
import type { CommandDef, OptionDef, SubcommandDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { missingNote, requireServerOwner } from '../guards.js';
import { KIND_TEXT, type NukeKind } from '../nuke/logic.js';
import { listQuarantined, restore } from '../nuke/quarantine.js';
import { antinukeSettings, type AntinukeSettings } from '../settings.js';
import { saveAs } from '../save.js';
import { audit, trusted } from '../storage.js';

const MAX_TRUSTED = 25;
const NEEDS = [PermissionFlagsBits.ViewAuditLog, PermissionFlagsBits.ManageRoles];
const get = (ctx: Ctx) => ctx.app.settings.get(ctx.guild.id, antinukeSettings);
const save = (ctx: Ctx, patch: Partial<AntinukeSettings>) => saveAs(ctx, antinukeSettings, patch);

/** Every subcommand except `view` goes through here. */
const ownerOnly = (sub: SubcommandDef): SubcommandDef => ({ ...sub, execute: (ctx, args) => { requireServerOwner(ctx.guild, ctx.user.id); return sub.execute(ctx, args); } });
const userOption: OptionDef = { name: 'user', description: 'The user', type: 'user', required: true };

const LIMITS: (OptionDef & { key: keyof AntinukeSettings })[] = [
  { key: 'windowSeconds', name: 'seconds', description: 'Count actions within this many seconds', type: 'integer', min: 10, max: 600 },
  { key: 'channelDeletes', name: 'channels', description: 'Channels deleted, 0 for off', type: 'integer', min: 0, max: 50 },
  { key: 'roleDeletes', name: 'roles', description: 'Roles deleted, 0 for off', type: 'integer', min: 0, max: 50 },
  { key: 'bans', name: 'bans', description: 'Members banned, 0 for off', type: 'integer', min: 0, max: 100 },
  { key: 'kicks', name: 'kicks', description: 'Members kicked, 0 for off', type: 'integer', min: 0, max: 100 },
  { key: 'webhookCreates', name: 'webhooks', description: 'Webhooks created, 0 for off', type: 'integer', min: 0, max: 50 },
  { key: 'permissionGrants', name: 'grants', description: 'Dangerous permissions granted, 0 for off', type: 'integer', min: 0, max: 50 },
  { key: 'botAdds', name: 'bots', description: 'Bots added, 0 for off', type: 'integer', min: 0, max: 50 },
  { key: 'roleChanges', name: 'role-changes', description: 'Roles given or taken with my commands, 0 for off', type: 'integer', min: 0, max: 100 },
  { key: 'totalActions', name: 'total', description: 'All except role changes together, 0 for off', type: 'integer', min: 0, max: 200 },
];

function roleNote(ctx: Ctx): string {
  const me = ctx.guild.members.me;
  const above = me ? ctx.guild.roles.cache.filter((r) => r.comparePositionTo(me.roles.highest) > 0).size : 0;
  return above ? `\n${above} ${above === 1 ? 'role is' : 'roles are'} above mine. I can't stop members who hold them, so move my role to the top.` : '';
}

async function view(ctx: Ctx): Promise<void> {
  const s = get(ctx);
  const limits = (Object.keys(KIND_TEXT) as NukeKind[]).map((k) => `${KIND_TEXT[k]}: **${s[k] || 'off'}**`);
  await ctx.reply(embed('Anti-nuke', [
    `Status: **${s.enabled ? 'on' : 'off'}**, action: **${s.action}**`, `One account reaching a limit within **${s.windowSeconds}s** is stopped:`, ...limits, `all except role changes together: **${s.totalActions || 'off'}**`,
    `Trusted users: **${trusted.list(ctx.app.db, ctx.guild.id).length}**`, 'Only the server owner can change this.',
  ].join('\n')));
}

const subcommands: SubcommandDef[] = [
  { name: 'enable', description: 'Turn anti-nuke on (server owner only)', execute: async (ctx) => { save(ctx, { enabled: true }); await ctx.success(`Anti-nuke is on.${missingNote(ctx.guild, NEEDS)}${roleNote(ctx)}\nTrust moderation bots you rely on with \`/antinuke trust add\`.`); } },
  { name: 'disable', description: 'Turn anti-nuke off (server owner only)', execute: async (ctx) => { save(ctx, { enabled: false }); await ctx.success('Anti-nuke is off.'); } },
  { name: 'set', description: 'Change the action and limits (server owner only)', options: [{ name: 'action', description: 'What to do with the account', type: 'string', choices: [{ name: 'quarantine', value: 'quarantine' }, { name: 'alert', value: 'alert' }] }, ...LIMITS.map(({ key: _key, ...option }) => option)], execute: async (ctx, args) => {
    const action = args.str('action') as AntinukeSettings['action'] | undefined;
    const patch = { ...Object.fromEntries(LIMITS.flatMap(({ key, name }) => (args.num(name) === undefined ? [] : [[key, args.num(name)]]))), ...(action && { action }) };
    if (!Object.keys(patch).length) throw new UserError('Give at least one thing to change.');
    save(ctx, patch);
    await ctx.success('Anti-nuke settings saved.');
  } },
  { name: 'quarantined', description: 'Show who is in quarantine (server owner only)', execute: async (ctx) => {
    const rows = listQuarantined(ctx.app, ctx.guild.id);
    await ctx.reply(embed('Quarantine', rows.map((r) => `<@${r.user_id}> <t:${Math.floor(r.created_at / 1000)}:R>: ${safeText(r.reason, 120)}`).join('\n').slice(0, 4_000) || 'Nobody is in quarantine.'));
  } },
  { name: 'restore', description: 'Give a quarantined user their roles back (server owner only)', options: [userOption], defer: true, execute: async (ctx, args) => {
    const user = args.userReq('user');
    const { restored, skipped } = await restore(ctx.app, ctx.member, user.id);
    await ctx.success(`${user} got ${restored.length} ${restored.length === 1 ? 'role' : 'roles'} back${restored.length ? `: ${safeText(restored.join(', '), 800)}` : ''}.${skipped ? `\n${skipped} could not be given back, because they were deleted or are above my role.` : ''}`);
  } },
  { group: 'trust', name: 'add', description: 'Never stop this user or bot (server owner only)', options: [userOption], execute: async (ctx, args) => {
    const user = args.userReq('user');
    if (trusted.list(ctx.app.db, ctx.guild.id).length >= MAX_TRUSTED) throw new UserError(`You can trust at most ${MAX_TRUSTED} users.`);
    if (!trusted.add(ctx.app.db, ctx.guild.id, user.id, ctx.user.id)) throw new UserError('You already trust that user.');
    audit(ctx.app.db, ctx.guild.id, ctx.user.id, 'antinuke.trust', user.id);
    await ctx.success(`Anti-nuke will ignore ${user}.`);
  } },
  { group: 'trust', name: 'remove', description: 'Stop trusting a user (server owner only)', options: [userOption], execute: async (ctx, args) => {
    const user = args.userReq('user');
    if (!trusted.remove(ctx.app.db, ctx.guild.id, user.id)) throw new UserError('That user is not on the trusted list.');
    audit(ctx.app.db, ctx.guild.id, ctx.user.id, 'antinuke.untrust', user.id);
    await ctx.success(`Anti-nuke watches ${user} again.`);
  } },
  { group: 'trust', name: 'list', description: 'Show trusted users (server owner only)', execute: async (ctx) => { await ctx.reply(embed('Trusted users', trusted.list(ctx.app.db, ctx.guild.id).map((id) => `<@${id}>`).join('\n') || 'Nobody yet.')); } },
];

export const antinukeCommand: CommandDef = {
  name: 'antinuke', description: 'Stop one account from destroying the server', category: 'protection', userPermissions: [PermissionFlagsBits.ManageGuild], defaultSubcommand: 'view',
  subcommands: [{ name: 'view', description: 'Show anti-nuke settings', execute: view }, ...subcommands.map(ownerOnly)],
};
