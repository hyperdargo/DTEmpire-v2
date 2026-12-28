import { createHash } from 'node:crypto';
import path from 'node:path';
import { ActivityType, Client, GatewayIntentBits, Guild, Options, Partials } from 'discord.js';
import { backupDatabase, coreMigrations, migrate, openDatabase, type Db } from './db.js';
import { Dispatcher } from './dispatcher.js';
import { registerGuildPurge } from './guildPurge.js';
import type { Env } from './env.js';
import type { Logger } from './logger.js';
import { Registry } from './registry.js';
import { Scheduler } from './scheduler.js';
import { ServiceRegistry } from './services.js';
import { SettingsStore } from './settings.js';
import type { BotModule } from './types.js';

export class App {
  readonly client: Client;
  readonly db: Db;
  readonly settings: SettingsStore;
  readonly scheduler: Scheduler;
  readonly services = new ServiceRegistry();
  readonly registry: Registry;
  readonly dispatcher: Dispatcher;
  readonly dataDir: string;
  readonly startedAt = Date.now();
  /** Receives unexpected errors, for the owner's error log. */
  onError: ((source: string, err: unknown) => void) | undefined;
  private readonly timers: NodeJS.Timeout[] = [];

  constructor(readonly env: Env, readonly log: Logger, modules: readonly BotModule[], db?: Db) {
    this.dataDir = path.resolve(env.DATA_DIR);
    this.db = db ?? openDatabase(path.join(this.dataDir, 'dtempire.db'));
    migrate(this.db, [...coreMigrations, ...modules.flatMap((m) => m.migrations ?? [])]);
    this.settings = new SettingsStore(this.db);
    this.scheduler = new Scheduler(this.db, log);
    this.registry = new Registry(modules);
    this.dispatcher = new Dispatcher(this);
    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildInvites, GatewayIntentBits.GuildExpressions, GatewayIntentBits.DirectMessages,
      ],
      partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User, Partials.GuildMember],
      allowedMentions: { parse: ['users'], repliedUser: false },
      makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 100 }),
      sweepers: { ...Options.DefaultSweeperSettings, messages: { interval: 600, lifetime: 3_600 } },
    });
  }

  isOwner(userId: string): boolean { return this.env.OWNER_IDS.includes(userId); }

  async setup(): Promise<void> {
    for (const module of this.registry.modules) {
      await module.setup?.(this);
      for (const [type, handler] of Object.entries(module.jobs ?? {})) this.scheduler.register(type, (job) => handler(this, job));
      for (const { event, run } of module.events ?? []) {
        this.client.on(event, (...args: unknown[]) => {
          const guildId = guildIdOf(args);
          if (guildId && !this.dispatcher.moduleEnabled(guildId, module)) return;
          this.safely(`${module.id}:${event}`, () => (run as (app: App, ...rest: unknown[]) => unknown)(this, ...args));
        });
      }
    }
    registerGuildPurge(this);
    this.client.on('interactionCreate', (i) => this.safely('interaction', () => this.dispatcher.handleInteraction(i)));
    this.client.on('messageCreate', (m) => this.safely('message', () => this.dispatcher.handleMessage(m)));
    this.client.on('error', (err) => this.log.error({ err }, 'client error'));
    this.client.on('shardDisconnect', (event) => this.log.warn({ code: event.code }, 'gateway disconnected'));
    this.client.once('clientReady', (client) => this.safely('ready', async () => {
      this.syncCommandsLater(0);
      for (const module of this.registry.modules) {
        try { await module.ready?.(this, client); } catch (err) { this.log.error({ err, module: module.id }, 'module failed to start'); }
        for (const interval of module.intervals ?? []) this.every(interval.everyMs, `${module.id}:${interval.name}`, () => interval.run(this));
      }
      this.scheduler.start();
      this.every(3_600_000, 'audit cleanup', () => this.db.prepare('DELETE FROM audit WHERE created_at < ?').run(Date.now() - 180 * 86_400_000));
      this.every(3_600_000, 'backup', () => backupDatabase(this.db, path.join(this.dataDir, 'backups')));
      client.user.setActivity({ name: `/help | ${this.env.BOT_PREFIX}help`, type: ActivityType.Listening });
      this.log.info({ user: client.user.tag, guilds: client.guilds.cache.size }, 'bot is ready');
    }));
  }

  reportError(source: string, err: unknown, text: string, detail: object = {}): void {
    this.log.error({ err, source, ...detail }, text);
    this.onError?.(source, err);
  }

  /** Runs detached work; a failure is logged and never crashes the process. */
  safely(label: string, work: () => unknown): void {
    void (async () => work())().catch((err: unknown) => this.reportError(label, err, 'background task failed'));
  }
  private every(ms: number, label: string, work: () => unknown): void {
    let busy = false;
    this.timers.push(setInterval(() => {
      if (busy) return;
      busy = true;
      this.safely(label, async () => { try { await work(); } finally { busy = false; } });
    }, ms));
  }

  /** Runs beside startup: a failed upload must never hold back timers, music or the website. */
  private syncCommandsLater(attempt: number): void {
    this.syncCommands().catch((err: unknown) => {
      this.reportError('slash commands', err, 'could not upload slash commands, will retry');
      if (attempt < 10) this.timers.push(setTimeout(() => this.syncCommandsLater(attempt + 1), Math.min(3_600_000, 60_000 * 2 ** attempt)));
    });
  }

  /** Uploads slash commands only when they changed since the last boot. */
  private async syncCommands(): Promise<void> {
    const data = this.registry.slashData();
    const scope = this.env.DEV_GUILD_ID ?? 'global';
    const hash = createHash('sha256').update(JSON.stringify(data, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))).digest('hex');
    const saved = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(`commands:${scope}`) as { value: string } | undefined;
    if (saved?.value === hash) return;
    if (this.env.DEV_GUILD_ID) await this.client.application!.commands.set(data, this.env.DEV_GUILD_ID);
    else await this.client.application!.commands.set(data);
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(`commands:${scope}`, hash);
    this.log.info({ count: data.length, scope }, 'slash commands updated');
  }

  async start(): Promise<void> { await this.setup(); await this.client.login(this.env.BOT_TOKEN); }

  async stop(): Promise<void> {
    this.scheduler.stop();
    this.timers.forEach((t) => clearInterval(t));
    for (const module of this.registry.modules) {
      try { await module.shutdown?.(this); } catch (err) { this.log.error({ err, module: module.id }, 'module failed to stop'); }
    }
    await this.client.destroy();
    this.db.close();
  }
}

/** Best-effort guild lookup so a disabled module also stops reacting to events. */
function guildIdOf(args: unknown[]): string | undefined {
  for (const arg of args) {
    if (!arg || typeof arg !== 'object') continue;
    if (arg instanceof Guild) return arg.id;
    const { guildId, guild, message } = arg as { guildId?: unknown; guild?: { id?: unknown } | null; message?: { guildId?: unknown } };
    const id = guildId ?? guild?.id ?? message?.guildId;
    if (typeof id === 'string') return id;
  }
  return undefined;
}
