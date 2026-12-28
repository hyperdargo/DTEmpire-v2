import type { Message } from 'discord.js';
import type { App } from '../../core/app.js';
import type { Args } from '../../core/args.js';
import type { Ctx } from '../../core/context.js';
import { coreSettings } from '../../core/coreSettings.js';
import { UserError } from '../../core/errors.js';
import { replyOrSend } from '../../core/posting.js';
import { RateLimiter } from '../../core/rateLimiter.js';
import { fillTemplate, safeText, truncate } from '../../core/text.js';
import type { CommandDef, MessageHandlerDef, OptionDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { cannotPost, pingOnly, withLineBreaks } from './shared.js';
import { assertTextAllowed } from './textFilter.js';

export const MAX_CUSTOM = 100;
const MAX_RESPONSE = 1900;
export interface CustomCommand { guild_id: string; name: string; response: string; embed: number; created_by: string; created_at: number; uses: number }

const perUser = new RateLimiter(4, 15_000);
const perCommand = new RateLimiter(1, 3_000);

/** A built-in command, an alias, or the first word of an old two-word path such as "mod ban". */
export function isBuiltIn(app: App, name: string): boolean {
  return !!app.registry.resolve(name) || [...app.registry.commands.values()].some(({ def }) => def.aliases?.some((a) => a.split(' ')[0] === name));
}
export function checkName(app: App, raw: string): string {
  const name = raw.trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,32}$/.test(name)) throw new UserError('A name can use letters, numbers, `-` and `_`, up to 32 characters.');
  if (isBuiltIn(app, name)) throw new UserError(`\`${name}\` is already a built-in command.`);
  return name;
}

export const getCustom = (app: App, guildId: string, name: string): CustomCommand | undefined => app.db.prepare('SELECT * FROM utility_custom_commands WHERE guild_id = ? AND name = ?').get(guildId, name) as CustomCommand | undefined;

export function addCustom(app: App, input: { guildId: string; name: string; response: string; asEmbed: boolean; userId: string }): string {
  const name = checkName(app, input.name);
  app.db.transaction(() => {
    if (getCustom(app, input.guildId, name)) throw new UserError(`\`${name}\` already exists. Use \`/customcommand edit\`.`);
    const { n } = app.db.prepare('SELECT COUNT(*) AS n FROM utility_custom_commands WHERE guild_id = ?').get(input.guildId) as { n: number };
    if (n >= MAX_CUSTOM) throw new UserError(`This server already has ${MAX_CUSTOM} custom commands.`);
    app.db.prepare('INSERT INTO utility_custom_commands (guild_id, name, response, embed, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(input.guildId, name, input.response, Number(input.asEmbed), input.userId, Date.now());
  })();
  return name;
}

export function renderCustom(response: string, message: Pick<Message<true>, 'author' | 'guild' | 'channel'>, args: string): string {
  return truncate(fillTemplate(response, {
    user: `<@${message.author.id}>`, 'user.name': safeText(message.author.displayName, 80), 'user.id': message.author.id,
    server: safeText(message.guild.name, 100), 'server.members': message.guild.memberCount, channel: `<#${message.channel.id}>`, args: safeText(args, 300),
  }), 2000);
}

export async function runCustom(app: App, message: Message<true>): Promise<'stop' | void> {
  const prefix = app.dispatcher.prefixFor(message.guildId);
  if (!message.content.startsWith(prefix)) return;
  const [, word, args = ''] = /^(\S+)\s*([\s\S]*)$/.exec(message.content.slice(prefix.length)) ?? [];
  const name = word?.toLowerCase();
  if (!name || name.length > 32) return;
  const row = getCustom(app, message.guildId, name);
  if (!row || isBuiltIn(app, name) || app.settings.get(message.guildId, coreSettings).disabledCommands.includes('customcommand')) return;
  if (cannotPost(message.channel) || perUser.take(`${message.guildId}:${message.author.id}`) || perCommand.take(`${message.channel.id}:${name}`)) return 'stop';
  const refused = args && message.member && app.services.tryGet('textFilter')?.check(message.member, message.channel.id, args);
  const text = renderCustom(row.response, message, refused ? '' : args);
  await replyOrSend(message, { ...(row.embed ? { embeds: [embed(undefined, text)] } : { content: text }), allowedMentions: pingOnly(message.author.id) });
  app.db.prepare('UPDATE utility_custom_commands SET uses = uses + 1 WHERE guild_id = ? AND name = ?').run(message.guildId, name);
  return 'stop';
}
export const customHandler: MessageHandlerDef = { name: 'custom-commands', priority: 60, run: runCustom };

const nameOption: OptionDef = { name: 'name', description: 'Name without the prefix', type: 'string', required: true, maxLength: 32 };
const existing: OptionDef = {
  ...nameOption,
  autocomplete: (app, guildId, typed) => (app.db.prepare('SELECT name FROM utility_custom_commands WHERE guild_id = ? AND instr(name, ?) > 0 ORDER BY name LIMIT 25').all(guildId, typed.toLowerCase()) as { name: string }[]).map(({ name }) => ({ name, value: name })),
};
const responseOption: OptionDef = { name: 'response', description: '{user} {user.name} {server} {server.members} {channel} {args}', type: 'string', required: true, maxLength: MAX_RESPONSE };
const add = (asEmbed: boolean) => (ctx: Ctx, args: Args) => {
  assertTextAllowed(ctx.app, ctx.member, ctx.channel.id, args.strReq('response'));
  const name = addCustom(ctx.app, { guildId: ctx.guild.id, name: args.strReq('name'), response: withLineBreaks(args.strReq('response')), asEmbed, userId: ctx.user.id });
  return ctx.success(`Done. Try \`${ctx.prefix}${name}\`.`);
};
const missing = (name: string) => new UserError(`There is no custom command called "${safeText(name, 40)}".`);

export const customCommand: CommandDef = {
  name: 'customcommand', description: 'Your server\'s own commands', category: 'utility', aliases: ['cc'], defaultSubcommand: 'list',
  subcommands: [
    { name: 'add', description: 'Adds a command that answers with text', aliases: ['create'], userPermissions: ['ManageGuild'], options: [nameOption, responseOption], execute: add(false) },
    { name: 'embed', description: 'Adds a command that answers with an embed', userPermissions: ['ManageGuild'], options: [nameOption, responseOption], execute: add(true) },
    {
      name: 'edit', description: 'Changes the answer of a command', userPermissions: ['ManageGuild'], options: [existing, responseOption],
      execute: (ctx, args) => {
        const name = args.strReq('name').toLowerCase();
        assertTextAllowed(ctx.app, ctx.member, ctx.channel.id, args.strReq('response'));
        if (!ctx.app.db.prepare('UPDATE utility_custom_commands SET response = ? WHERE guild_id = ? AND name = ?').run(withLineBreaks(args.strReq('response')), ctx.guild.id, name).changes) throw missing(name);
        return ctx.success(`\`${name}\` is updated.`);
      },
    },
    {
      name: 'remove', description: 'Deletes a command', aliases: ['delete'], userPermissions: ['ManageGuild'], options: [existing],
      execute: (ctx, args) => {
        const name = args.strReq('name').toLowerCase();
        if (!ctx.app.db.prepare('DELETE FROM utility_custom_commands WHERE guild_id = ? AND name = ?').run(ctx.guild.id, name).changes) throw missing(name);
        return ctx.success(`\`${name}\` is deleted.`);
      },
    },
    {
      name: 'show', description: 'Shows the unfilled answer of a command', userPermissions: ['ManageGuild'], options: [existing],
      execute: (ctx, args) => {
        const row = getCustom(ctx.app, ctx.guild.id, args.strReq('name').toLowerCase());
        if (!row) throw missing(args.strReq('name'));
        return ctx.reply({ embeds: [embed(`${ctx.prefix}${row.name}`, `\`\`\`\n${row.response.replaceAll('```', '` ` `')}\n\`\`\``).setFooter({ text: `Used ${row.uses} times${row.embed ? ', shown as an embed' : ''}` })], ephemeral: true });
      },
    },
    {
      name: 'list', description: 'Shows this server\'s custom commands',
      execute: (ctx) => {
        const rows = ctx.app.db.prepare('SELECT name FROM utility_custom_commands WHERE guild_id = ? ORDER BY name').all(ctx.guild.id) as { name: string }[];
        return ctx.reply(embed('Custom commands', rows.map((r) => `\`${ctx.prefix}${r.name}\``).join(' ') || 'None yet. A manager can add one with `/customcommand add`.'));
      },
    },
  ],
};
