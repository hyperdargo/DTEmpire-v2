import { AutocompleteInteraction, ChatInputCommandInteraction, DiscordAPIError, MessageFlags, type GuildMember, type Interaction, type Message } from 'discord.js';
import { errorEmbed } from '../ui/embeds.js';
import type { App } from './app.js';
import { parsePrefixArgs, parseSlashArgs } from './args.js';
import { Ctx } from './context.js';
import { ALWAYS_ON, coreSettings } from './coreSettings.js';
import { UserError } from './errors.js';
import { missingPermissions, permissionNames } from './permissions.js';
import { RateLimiter } from './rateLimiter.js';
import { pathOf, usageOf, type Resolved } from './registry.js';
import { TtlMap } from './ttlMap.js';
import type { BotModule, ComponentInteraction } from './types.js';

const UNKNOWN_CHANNEL = 10003, UNKNOWN_MESSAGE = 10008, UNKNOWN_INTERACTION = 10062, MISSING_ACCESS = 50001, MISSING_PERMISSIONS = 50013;

export class Dispatcher {
  private readonly cooldowns = new TtlMap<string, number>(3_600_000, 100_000);
  private readonly perUser = new RateLimiter(10, 10_000);
  private readonly componentsPerUser = new RateLimiter(15, 10_000);
  private readonly warned = new TtlMap<string, true>(10_000, 20_000);

  constructor(private readonly app: App) {}

  prefixFor(guildId: string): string { return this.app.settings.get(guildId, coreSettings).prefix || this.app.env.BOT_PREFIX; }
  moduleEnabled(guildId: string, module: BotModule): boolean {
    return ALWAYS_ON.has(module.id) || !this.app.settings.get(guildId, coreSettings).disabledModules.includes(module.id);
  }

  async handleInteraction(interaction: Interaction): Promise<void> {
    if (interaction instanceof AutocompleteInteraction) return this.autocomplete(interaction);
    if (interaction instanceof ChatInputCommandInteraction) return this.slash(interaction);
    if (interaction.isMessageComponent() || interaction.isModalSubmit()) return this.component(interaction);
  }

  async handleMessage(message: Message): Promise<void> {
    if (message.author.bot || message.webhookId || message.system || !message.inGuild()) return;
    let commandsDone = false;
    for (const { module, def } of this.app.registry.messageHandlers) {
      if (!commandsDone && def.priority >= 50) { commandsDone = true; if (await this.prefix(message)) return; }
      if (!this.moduleEnabled(message.guildId, module)) continue;
      try {
        if ((await def.run(this.app, message)) === 'stop') return;
      } catch (err) { this.app.reportError(`handler ${def.name}`, err, 'message handler failed', { guild: message.guildId }); }
    }
    if (!commandsDone) await this.prefix(message);
  }

  /** True when the message was a command, whether or not it succeeded. */
  private async prefix(message: Message<true>): Promise<boolean> {
    const prefix = this.prefixFor(message.guildId);
    const mention = new RegExp(`^<@!?${message.client.user.id}>\\s*`).exec(message.content)?.[0];
    const used = message.content.startsWith(prefix) ? prefix : mention;
    if (!used) return false;
    const resolved = this.app.registry.resolve(message.content.slice(used.length));
    if (!resolved || resolved.command.def.slashOnly) return false;
    const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
    if (!member) return false;
    const ctx = new Ctx(this.app, message, member, prefix);
    await this.guard(ctx, resolved, async () => {
      if (!resolved.run.execute) throw new UserError(this.subcommandHelp(prefix, resolved));
      return parsePrefixArgs(message, resolved.rest, resolved.run.options ?? [], usageOf(prefix, resolved.path, resolved.run));
    });
    return true;
  }

  private async slash(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.inCachedGuild()) { await interaction.reply({ content: 'Use this in a server I am in.', flags: MessageFlags.Ephemeral }); return; }
    const resolved = this.app.registry.findSlash(interaction.commandName, interaction.options.getSubcommandGroup(false), interaction.options.getSubcommand(false));
    if (!resolved) { await interaction.reply({ content: 'That command is out of date. Restart Discord and try again.', flags: MessageFlags.Ephemeral }); return; }
    const ctx = new Ctx(this.app, interaction, interaction.member, this.prefixFor(interaction.guildId));
    await this.guard(ctx, resolved, async () => parseSlashArgs(interaction, resolved.run.options ?? []));
  }

  private async guard(ctx: Ctx, resolved: Resolved, parse: () => Promise<Parameters<NonNullable<Resolved['run']['execute']>>[1]>): Promise<void> {
    const { command: { def, module }, run, path } = resolved;
    try {
      if (def.ownerOnly && !this.app.isOwner(ctx.user.id)) { if (ctx.isSlash) await ctx.fail('Only the bot owner can use this.'); return; }
      const wait = this.perUser.take(ctx.user.id);
      if (wait) return void (await this.warnOnce(ctx, `rate:${ctx.user.id}`, `Slow down. Try again in ${Math.ceil(wait / 1000)}s.`));
      if (!this.moduleEnabled(ctx.guild.id, module)) throw new UserError(`${module.name} is turned off in this server.`);
      if (this.app.settings.get(ctx.guild.id, coreSettings).disabledCommands.includes(def.name)) throw new UserError('That command is turned off in this server.');
      this.checkPermissions(ctx.member, [...(def.userPermissions ?? []), ...(resolved.sub?.userPermissions ?? [])], ctx);
      const bot = [...(def.botPermissions ?? []), ...(resolved.sub?.botPermissions ?? [])];
      const missing = ctx.guild.members.me?.permissionsIn(ctx.channel).missing(bot) ?? [];
      if (missing.length) throw new UserError(`I need ${permissionNames(missing)} to do that.`);
      const args = await parse();
      const key = `${ctx.guild.id}:${ctx.user.id}:${path}`;
      const until = this.cooldowns.get(key);
      if (until && until > Date.now()) return void (await this.warnOnce(ctx, key, `Wait ${Math.ceil((until - Date.now()) / 1000)}s before using that again.`));
      const cooldownMs = (run.cooldown ?? 2) * 1000;
      if (cooldownMs > 0) this.cooldowns.set(key, Date.now() + cooldownMs, cooldownMs);
      if (run.defer) await ctx.defer(run.defer === 'ephemeral');
      await run.execute!(ctx, args);
    } catch (err) {
      const text = this.describe(err, { command: path, guild: ctx.guild.id, user: ctx.user.id });
      if (text) await ctx.fail(text).catch((e: unknown) => this.app.log.debug({ err: e }, 'could not deliver error reply'));
    }
  }

  private checkPermissions(member: GuildMember, needed: ConstructorParameters<typeof Array>[0][], ctx: Ctx): void {
    const missing = missingPermissions(member, ctx.channel, needed as never);
    if (missing.length) throw new UserError(`You need ${permissionNames(missing)} to use this.`);
  }

  private async warnOnce(ctx: Ctx, key: string, text: string): Promise<void> {
    if (!ctx.isSlash && this.warned.has(key)) return;
    this.warned.set(key, true);
    await ctx.fail(text);
  }

  private async component(interaction: ComponentInteraction): Promise<void> {
    const [module, action, ...params] = interaction.customId.split(':');
    if (module === 'ui') return;
    const entry = this.app.registry.components.get(`${module}:${action}`);
    const deny = (text: string) => replyError(interaction, text);
    try {
      if (!entry) return await deny('This button no longer works.');
      if (!entry.def.allowDm && !interaction.inCachedGuild()) return await deny('Use this in a server.');
      if (this.componentsPerUser.take(interaction.user.id)) return await deny('Slow down a little.');
      if (interaction.guildId && !this.moduleEnabled(interaction.guildId, entry.module)) return await deny(`${entry.module.name} is turned off in this server.`);
      await entry.def.run(this.app, interaction, params);
    } catch (err) {
      const text = this.describe(err, { component: `${module}:${action}`, guild: interaction.guildId, user: interaction.user.id });
      if (text) await deny(text).catch((e: unknown) => this.app.log.debug({ err: e }, 'could not deliver error reply'));
    }
  }

  private async autocomplete(interaction: AutocompleteInteraction): Promise<void> {
    try {
      const resolved = this.app.registry.findSlash(interaction.commandName, interaction.options.getSubcommandGroup(false), interaction.options.getSubcommand(false));
      const focused = interaction.options.getFocused(true);
      const option = resolved?.run.options?.find((o) => o.name === focused.name);
      const allowed = interaction.inCachedGuild() && resolved && this.moduleEnabled(interaction.guildId, resolved.command.module)
        && interaction.memberPermissions.has([...(resolved.command.def.userPermissions ?? []), ...(resolved.sub?.userPermissions ?? [])] as never);
      const choices = allowed && option?.autocomplete ? await option.autocomplete(this.app, interaction.guildId!, String(focused.value), interaction.user.id) : [];
      await interaction.respond(choices.slice(0, 25).map((c) => ({ name: c.name.slice(0, 100) || '-', value: c.value.slice(0, 100) })));
    } catch (err) { this.app.log.debug({ err }, 'autocomplete failed'); }
  }

  /** Message for the user, or null when nothing useful can be said. Unexpected errors get a reference id. */
  private describe(err: unknown, where: Record<string, unknown>): string | null {
    if (err instanceof UserError) return err.message;
    if (err instanceof DiscordAPIError) {
      if (err.code === UNKNOWN_INTERACTION) { this.app.log.warn(where, 'interaction expired before a reply'); return null; }
      if (err.code === MISSING_PERMISSIONS || err.code === MISSING_ACCESS) return 'Discord refused: I am missing a permission, or my role is too low.';
      if (err.code === UNKNOWN_CHANNEL || err.code === UNKNOWN_MESSAGE) return 'That channel or message no longer exists.';
    }
    const ref = Math.random().toString(36).slice(2, 8).toUpperCase();
    this.app.reportError(`${String(where.command ?? where.component)} (${ref})`, err, 'command failed', { ref, ...where });
    return `Something went wrong on my side. If it keeps happening, report code \`${ref}\`.`;
  }

  private subcommandHelp(prefix: string, { command: { def } }: Resolved): string {
    const names = (def.subcommands ?? []).map((s) => `\`${prefix}${def.name} ${pathOf(s)}\` ${s.description}`);
    return `Pick one:\n${names.join('\n')}`.slice(0, 4000);
  }
}

export async function replyError(interaction: ComponentInteraction, text: string): Promise<void> {
  const payload = { embeds: [errorEmbed(text)], flags: MessageFlags.Ephemeral } as const;
  if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
  else await interaction.reply(payload);
}
