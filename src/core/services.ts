import type { APIEmbed, EmbedBuilder, GuildMember } from 'discord.js';

export type CaseType = 'ban' | 'unban' | 'kick' | 'softban' | 'timeout' | 'untimeout' | 'warn' | 'note' | 'automod' | 'quarantine';
export interface NewCase { guildId: string; type: CaseType; userId: string; moderatorId: string; reason: string; durationMs?: number }
export interface CaseRecord extends NewCase { number: number; active: boolean; createdAt: number }

export type LogCategory = 'moderation' | 'message' | 'member' | 'role' | 'channel' | 'voice' | 'invite' | 'ticket' | 'giveaway' | 'economy' | 'leveling' | 'server' | 'protection';

/** Contracts between modules. The owning module calls `app.services.provide` in `setup`. */
export interface Services {
  /** moderation: records a case, numbers it per guild, and posts it to the moderation log. */
  cases: {
    create(input: NewCase): Promise<CaseRecord>;
    activeWarnings(guildId: string, userId: string): number;
  };
  /** community: posts to the guild's configured log channel. Never throws; silently skips when not configured. */
  logs: { send(guildId: string, category: LogCategory, embed: EmbedBuilder | APIEmbed): Promise<void> };
  /** economy: integer balances. Both are atomic; `debit` returns false when the wallet is too small. */
  economy: {
    balance(guildId: string, userId: string): { wallet: number; bank: number };
    credit(guildId: string, userId: string, amount: number, reason: string): void;
    debit(guildId: string, userId: string, amount: number, reason: string): boolean;
  };
  /** engagement: XP. */
  leveling: {
    get(guildId: string, userId: string): { xp: number; level: number; rank: number | null };
    addXp(member: GuildMember, amount: number): Promise<void>;
  };
  /** protection: bot-owner global word list. */
  /** protection: counts destructive actions a member performs THROUGH the bot, which the audit log blames on the bot. Call before acting; throws UserError once the member is over the limit. */
  nukeGuard: { count(actor: GuildMember, kind: 'ban' | 'kick' | 'role' | 'channel', amount?: number): Promise<void> };
  /** protection: runs automod's text rules on text the bot will publish for a member. Returns a plain reason when it must be refused. */
  textFilter: { check(member: GuildMember, channelId: string, text: string): string | null };
  globalWords: { list(): string[]; add(word: string): boolean; remove(word: string): boolean };
}

export class ServiceRegistry {
  private readonly items = new Map<keyof Services, unknown>();
  provide<K extends keyof Services>(name: K, service: Services[K]): void {
    if (this.items.has(name)) throw new Error(`Service ${name} is already provided`);
    this.items.set(name, service);
  }
  tryGet<K extends keyof Services>(name: K): Services[K] | undefined { return this.items.get(name) as Services[K] | undefined; }
}
