import type { Message, PartialMessage } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { safeText, truncate } from '../../core/text.js';
import { TtlMap } from '../../core/ttlMap.js';
import type { CommandDef, MessageHandlerDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { isOptedOut, setOptOut } from './optouts.js';
import { saveAs } from './save.js';
import { snipeSettings } from './settings.js';
import { HOUR, NO_PINGS, when } from './shared.js';

export const SNIPES_PER_CHANNEL = 5;
export interface Snipe { guildId: string; authorId: string; authorName: string; content: string; files: number; pinged: boolean; deletedAt: number }

/** Memory only: nothing here is ever written to disk. */
export class SnipeStore {
  private readonly channels: TtlMap<string, readonly Snipe[]>;
  private readonly passed: TtlMap<string, true>;
  constructor(private readonly now: () => number = Date.now) {
    this.channels = new TtlMap(HOUR, 2_000, now);
    this.passed = new TtlMap(HOUR, 20_000, now);
  }
  /** Automod runs first and stops the chain, so a message that gets here was not removed by it. */
  markPassed(messageId: string): void { this.passed.set(messageId, true); }
  hasPassed(messageId: string): boolean { return this.passed.has(messageId); }
  add(channelId: string, snipe: Snipe): void { this.channels.set(channelId, [snipe, ...this.list(channelId)].slice(0, SNIPES_PER_CHANNEL)); }
  list(channelId: string): readonly Snipe[] { return (this.channels.get(channelId) ?? []).filter((s) => this.now() - s.deletedAt < HOUR); }
  clear(channelId: string): void { this.channels.delete(channelId); }
  forgetUser(userId: string, channelIds: Iterable<string>): void {
    for (const id of channelIds) this.replace(id, this.list(id).filter((s) => s.authorId !== userId));
  }
  private replace(channelId: string, snipes: readonly Snipe[]): void {
    if (snipes.length) this.channels.set(channelId, snipes);
    else this.channels.delete(channelId);
  }
}
export const snipes = new SnipeStore();

export function recordDeleted(app: App, message: Message | PartialMessage, store = snipes, now = Date.now()): void {
  if (!message.guildId || message.partial || message.author.bot || !store.hasPassed(message.id)) return;
  if (!message.content && !message.attachments.size) return;
  // An edit right before the deletion usually means automod caught the edited text.
  if (message.editedTimestamp && now - message.editedTimestamp < 10_000) return;
  if (!app.settings.get(message.guildId, snipeSettings).enabled || isOptedOut(app, message.author.id, 'snipe', message.guildId)) return;
  const { users, roles, everyone } = message.mentions;
  store.add(message.channelId, {
    guildId: message.guildId, authorId: message.author.id, authorName: message.author.username, content: truncate(message.content, 1500), files: message.attachments.size,
    pinged: users.size > 0 || roles.size > 0 || everyone, deletedAt: now,
  });
}

export const snipeHandler: MessageHandlerDef = {
  name: 'snipe', priority: 60,
  run: (app, message) => { if (app.settings.get(message.guildId, snipeSettings).enabled) snipes.markPassed(message.id); },
};

export const snipeCommand: CommandDef = {
  name: 'snipe', description: 'Shows recently deleted messages', category: 'utility', aliases: ['deleted', 'ghostping'], defaultSubcommand: 'show',
  subcommands: [
    {
      name: 'show', description: 'Shows the last deleted messages in this channel', userPermissions: ['ManageMessages'],
      execute: (ctx) => {
        if (!ctx.app.settings.get(ctx.guild.id, snipeSettings).enabled) throw new UserError('Snipe is off in this server. A manager can turn it on with `/snipe enable`.');
        const list = snipes.list(ctx.channel.id).filter((s) => !isOptedOut(ctx.app, s.authorId, 'snipe', ctx.guild.id));
        if (!list.length) return ctx.reply({ embeds: [embed('Deleted messages', 'Nothing was deleted here in the last hour.')], ephemeral: true });
        const fields = list.map((s) => ({
          name: truncate(`${s.authorName}${s.pinged ? ' (mentioned someone)' : ''}`, 256),
          value: truncate(`${s.content ? safeText(s.content, 700) : 'No text'}${s.files ? `\n${s.files} file(s)` : ''}\nDeleted ${when(s.deletedAt)}`, 1024),
        }));
        return ctx.reply({ embeds: [embed('Deleted messages').addFields(fields)], ephemeral: true, allowedMentions: NO_PINGS });
      },
    },
    { name: 'clear', description: 'Forgets the deleted messages of this channel', userPermissions: ['ManageMessages'], execute: (ctx) => { snipes.clear(ctx.channel.id); return ctx.success('Forgotten.', true); } },
    { name: 'enable', description: 'Starts remembering deleted messages for up to one hour', userPermissions: ['ManageGuild'], execute: (ctx) => { saveAs(ctx.app, ctx.member, snipeSettings, { enabled: true }); return ctx.success('Deleted messages are now kept in memory for up to one hour. Members can opt out with `/snipe privacy`.'); } },
    {
      name: 'disable', description: 'Stops and forgets everything remembered here', userPermissions: ['ManageGuild'],
      execute: (ctx) => {
        ctx.app.settings.update(ctx.guild.id, snipeSettings, { enabled: false }, ctx.user.id);
        for (const id of ctx.guild.channels.cache.keys()) snipes.clear(id);
        return ctx.success('Snipe is off, and what it remembered is gone.');
      },
    },
    {
      name: 'privacy', description: 'Choose whether your deleted messages can be shown, in every server',
      options: [{ name: 'hide', description: 'True hides your deleted messages', type: 'boolean', required: true }],
      execute: (ctx, args) => {
        const hide = !!args.bool('hide');
        setOptOut(ctx.app, ctx.user.id, 'snipe', hide);
        if (hide) snipes.forgetUser(ctx.user.id, ctx.app.client.channels.cache.keys());
        return ctx.success(hide ? 'Your deleted messages will not be remembered in any server.' : 'Your deleted messages can be shown again where snipe is on.', true);
      },
    },
  ],
};
