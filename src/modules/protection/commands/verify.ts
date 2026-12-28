import { ChannelType, PermissionFlagsBits, type GuildTextBasedChannel } from 'discord.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { assertCanManageRole, isPrivilegedRole } from '../../../core/permissions.js';
import { assertCanPost } from '../../../core/posting.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { missingNote } from '../guards.js';
import { saveAs } from '../save.js';
import { verificationSettings, type VerificationSettings } from '../settings.js';
import { postPanel, usableRole } from '../verify/handler.js';

const get = (ctx: Ctx) => ctx.app.settings.get(ctx.guild.id, verificationSettings);
const save = (ctx: Ctx, patch: Partial<VerificationSettings>) => saveAs(ctx, verificationSettings, patch);
const channelTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;
const channelOption: OptionDef = { name: 'channel', description: 'Where the panel goes', type: 'channel', channelTypes };

function panelChannel(ctx: Ctx, id: string): GuildTextBasedChannel {
  const channel = ctx.guild.channels.cache.get(id);
  if (!channel) throw new UserError('That channel no longer exists. Pick another one.');
  return assertCanPost(channel, ctx.member);
}

export const verifyCommand: CommandDef = {
  name: 'verify', description: 'Let new members verify to get a role', category: 'protection', userPermissions: [PermissionFlagsBits.ManageGuild],
  subcommands: [
    { name: 'setup', description: 'Choose the role and post the panel', defer: true, userPermissions: [PermissionFlagsBits.ManageRoles], botPermissions: [PermissionFlagsBits.ManageRoles], options: [
      { name: 'role', description: 'Role for verified members', type: 'role', required: true }, { ...channelOption, required: true },
      { name: 'mode', description: 'A simple button, or a code from an image', type: 'string', choices: [{ name: 'button', value: 'button' }, { name: 'code', value: 'code' }] },
      { name: 'message', description: 'Text on the panel', type: 'string', maxLength: 1_000 },
    ], execute: async (ctx, args) => {
      const role = args.roleReq('role');
      assertCanManageRole(ctx.member, role);
      if (isPrivilegedRole(role)) throw new UserError('That role has moderation powers, so I won\'t hand it out. Pick a plain member role.');
      const channel = panelChannel(ctx, args.channelReq('channel').id);
      const patch = { enabled: true, roleId: role.id, channelId: channel.id, mode: (args.str('mode') ?? get(ctx).mode) as VerificationSettings['mode'], message: args.str('message') ?? get(ctx).message };
      // Posted first, so a channel I can't write in does not leave verification half set up.
      await postPanel(channel, { ...get(ctx), ...patch });
      save(ctx, patch);
      await ctx.success(`Verification is on. The panel is in ${channel} and gives ${role}.\nMake sure your other channels are hidden from members without that role.`);
    } },
    { name: 'panel', description: 'Post the panel again', defer: true, userPermissions: [PermissionFlagsBits.ManageRoles], options: [channelOption], execute: async (ctx, args) => {
      const s = get(ctx);
      if (!s.enabled) throw new UserError('Verification is off. Start with `/verify setup`.');
      usableRole(ctx.guild, s.roleId);
      const channel = panelChannel(ctx, args.channel('channel')?.id ?? s.channelId);
      await postPanel(channel, s);
      if (channel.id !== s.channelId) save(ctx, { channelId: channel.id });
      await ctx.success(`Panel posted in ${channel}.${missingNote(ctx.guild, [PermissionFlagsBits.ManageRoles])}`);
    } },
    { name: 'disable', description: 'Turn verification off', execute: async (ctx) => { save(ctx, { enabled: false }); await ctx.success('Verification is off. Old panels no longer do anything, so you can delete them.'); } },
  ],
};
