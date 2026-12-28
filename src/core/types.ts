import type { Attachment, ChannelType, ChatInputCommandInteraction, Client, ClientEvents, GuildBasedChannel, GuildMember, Message, MessageComponentInteraction, ModalSubmitInteraction, PermissionResolvable, Role, User } from 'discord.js';
import type { App } from './app.js';
import type { Args } from './args.js';
import type { Ctx } from './context.js';
import type { Migration } from './db.js';
import type { JobHandler } from './scheduler.js';
import type { SettingsDef } from './settings.js';

/** `duration` is typed as text ("1h30m") and read with `args.duration()` in ms. */
export type OptionType = 'string' | 'integer' | 'number' | 'boolean' | 'user' | 'channel' | 'role' | 'attachment' | 'duration';
export type OptionValue = string | number | boolean | User | GuildBasedChannel | Role | Attachment;

export interface OptionDef {
  name: string;
  description: string;
  type: OptionType;
  required?: boolean;
  choices?: readonly { name: string; value: string | number }[];
  min?: number;
  max?: number;
  maxLength?: number;
  channelTypes?: readonly ChannelType[];
  /** Up to 25 suggestions. Input is untrusted; the final value may be anything. */
  autocomplete?: (app: App, guildId: string, typed: string, userId: string) => Promise<{ name: string; value: string }[]> | { name: string; value: string }[];
}

export interface Runnable {
  options?: readonly OptionDef[];
  /** Enforced for both slash and prefix use. */
  userPermissions?: readonly PermissionResolvable[];
  botPermissions?: readonly PermissionResolvable[];
  /** Seconds per user, per guild. Default 2. */
  cooldown?: number;
  /** Acknowledge a slash command before running; use for anything that may take over 2 s. */
  defer?: boolean | 'ephemeral';
  execute?: (ctx: Ctx, args: Args) => Promise<unknown> | unknown;
}

export interface SubcommandDef extends Runnable {
  name: string;
  description: string;
  /** Optional slash subcommand group: /economy fd create -> group "fd", name "create". */
  group?: string;
  /** Extra prefix names for this subcommand within its parent, e.g. ["checkin"]. */
  aliases?: readonly string[];
  execute: (ctx: Ctx, args: Args) => Promise<unknown> | unknown;
}

export interface CommandDef extends Runnable {
  name: string;
  description: string;
  category: string;
  /** Prefix-only names. May contain spaces to keep old paths alive, e.g. "mod ban". */
  aliases?: readonly string[];
  subcommands?: readonly SubcommandDef[];
  /** Prefix `^level` with no subcommand runs this subcommand ("name" or "group name"). */
  defaultSubcommand?: string;
  /** Only OWNER_IDS; never registered as a slash command. */
  ownerOnly?: boolean;
  /** Slash only, e.g. when it needs an ephemeral reply. */
  slashOnly?: boolean;
}

export interface EventDef<K extends keyof ClientEvents = keyof ClientEvents> {
  event: K;
  run: (app: App, ...args: ClientEvents[K]) => Promise<unknown> | unknown;
}
/** Typed helper: `on('guildMemberAdd', async (app, member) => {})`. */
export function on<K extends keyof ClientEvents>(event: K, run: EventDef<K>['run']): EventDef { return { event, run } as unknown as EventDef; }

export type ComponentInteraction = MessageComponentInteraction | ModalSubmitInteraction;
export interface ComponentDef {
  /** "module:action"; the rest of the customId arrives in `params`, split on ":". */
  id: string;
  /** Default false: outside a guild the click is rejected before `run`. */
  allowDm?: boolean;
  run: (app: App, interaction: ComponentInteraction, params: string[]) => Promise<unknown> | unknown;
}

/** Guild messages from humans only. Priorities: 10 automod, 50 commands (core), 60-90 everything else. */
export interface MessageHandlerDef { name: string; priority: number; run: (app: App, message: Message<true>) => Promise<'stop' | void> | 'stop' | void }
export interface IntervalDef { name: string; everyMs: number; run: (app: App) => Promise<unknown> | unknown }

export interface BotModule {
  id: string;
  name: string;
  description: string;
  commands?: readonly CommandDef[];
  events?: readonly EventDef[];
  components?: readonly ComponentDef[];
  messageHandlers?: readonly MessageHandlerDef[];
  jobs?: Readonly<Record<string, (app: App, ...args: Parameters<JobHandler>) => ReturnType<JobHandler>>>;
  intervals?: readonly IntervalDef[];
  migrations?: readonly Migration[];
  // Settings of different shapes share one list; each def validates its own data.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  settings?: readonly SettingsDef<any>[];
  /** Old prefix paths (1-3 lowercase words) and the text that replaces them: { 'badwords add': 'automod words add' }. */
  rewrites?: Readonly<Record<string, string>>;
  /** Before login: provide services. */
  setup?: (app: App) => Promise<void> | void;
  /** After login, guild cache filled. */
  ready?: (app: App, client: Client<true>) => Promise<void> | void;
  shutdown?: (app: App) => Promise<void> | void;
}

export type Source = ChatInputCommandInteraction<'cached'> | Message<true>;
export type { GuildMember };
