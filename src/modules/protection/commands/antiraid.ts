import { PermissionFlagsBits } from 'discord.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { missingNote } from '../guards.js';
import { beginRaid, endRaid, ACTION_TEXT } from '../raid/handler.js';
import { activeRaid } from '../raid/logic.js';
import { saveAs } from '../save.js';
import { antiraidSettings, RAID_ACTIONS, RAID_NEEDS, requireRaidRight, type AntiraidSettings, type RaidAction } from '../settings.js';

const get = (ctx: Ctx) => ctx.app.settings.get(ctx.guild.id, antiraidSettings);
const save = (ctx: Ctx, patch: Partial<AntiraidSettings>) => saveAs(ctx, antiraidSettings, patch);

const NUMBERS: (OptionDef & { key: keyof AntiraidSettings })[] = [
  { key: 'joinCount', name: 'joins', description: 'Joins that count as a raid', type: 'integer', min: 3, max: 100 },
  { key: 'joinSeconds', name: 'seconds', description: 'Within this many seconds', type: 'integer', min: 5, max: 300 },
  { key: 'minAccountAgeHours', name: 'min-age', description: 'Minimum account age in hours, 0 for none', type: 'integer', min: 0, max: 8_760 },
  { key: 'raidMinutes', name: 'length', description: 'Raid mode length in minutes', type: 'integer', min: 1, max: 1_440 },
  { key: 'timeoutMinutes', name: 'timeout', description: 'Timeout length in minutes', type: 'integer', min: 1, max: 40_320 },
];

export const antiraidCommand: CommandDef = {
  name: 'antiraid', description: 'React to mass joins and very new accounts', category: 'protection', userPermissions: [PermissionFlagsBits.ManageGuild], defaultSubcommand: 'view',
  subcommands: [
    { name: 'view', description: 'Show anti-raid settings', execute: async (ctx) => {
      const s = get(ctx);
      const raid = activeRaid(ctx.app.db, ctx.guild.id, Date.now());
      await ctx.reply(embed('Anti-raid', [
        `Status: **${s.enabled ? 'on' : 'off'}**${raid ? `, raid mode until <t:${Math.floor(raid.ends_at / 1000)}:t>` : ''}`,
        `Raid: **${s.joinCount}** joins within **${s.joinSeconds}s**`, `Minimum account age: **${s.minAccountAgeHours ? `${s.minAccountAgeHours}h` : 'none'}**`,
        `New members are then **${ACTION_TEXT[s.action]}**`, `Raid mode lasts **${s.raidMinutes}** minutes`,
      ].join('\n')));
    } },
    { name: 'enable', description: 'Turn anti-raid on', execute: async (ctx) => {
      const s = save(ctx, { enabled: true });
      await ctx.success(`Anti-raid is on: ${s.joinCount} joins within ${s.joinSeconds}s start raid mode.${missingNote(ctx.guild, RAID_NEEDS[s.action])}`);
    } },
    { name: 'disable', description: 'Turn anti-raid off and end raid mode', execute: async (ctx) => {
      save(ctx, { enabled: false });
      await endRaid(ctx.app, ctx.guild.id, true);
      await ctx.success('Anti-raid is off.');
    } },
    { name: 'set', description: 'Change the action and the limits', options: [{ name: 'action', description: 'What happens to them', type: 'string', choices: RAID_ACTIONS.map((a) => ({ name: a, value: a })) }, ...NUMBERS.map(({ key: _key, ...option }) => option)], execute: async (ctx, args) => {
      const action = args.str('action') as RaidAction | undefined;
      const patch = { ...Object.fromEntries(NUMBERS.flatMap(({ key, name }) => (args.num(name) === undefined ? [] : [[key, args.num(name)]]))), ...(action && { action }) };
      if (!Object.keys(patch).length) throw new UserError('Give at least one thing to change.');
      const s = save(ctx, patch);
      await ctx.success(`Saved. Anti-raid is ${s.enabled ? 'on' : 'off'}.${missingNote(ctx.guild, RAID_NEEDS[s.action])}`);
    } },
    { name: 'start', description: 'Turn raid mode on now', execute: async (ctx) => {
      const s = get(ctx);
      requireRaidRight(ctx.member, s.action);
      if (!(await beginRaid(ctx.app, ctx.guild, s, { reason: `Started by <@${ctx.user.id}>`, manual: true, minutes: s.raidMinutes }))) throw new UserError('Raid mode is already on.');
      await ctx.success(`Raid mode is on for ${s.raidMinutes} minutes. New members are ${ACTION_TEXT[s.action]}.${missingNote(ctx.guild, RAID_NEEDS[s.action])}`);
    } },
    { name: 'stop', description: 'End raid mode now', execute: async (ctx) => {
      if (!(await endRaid(ctx.app, ctx.guild.id, true))) throw new UserError('Raid mode is not on.');
      await ctx.success('Raid mode is over.');
    } },
  ],
};
