import { EmbedBuilder, PermissionFlagsBits, type APIEmbed, type Guild, type GuildTextBasedChannel } from 'discord.js';
import type { App } from '../../../core/app.js';
import { permissionNames } from '../../../core/permissions.js';
import type { LogCategory, Services } from '../../../core/services.js';
import { COLORS } from '../../../ui/embeds.js';
import { communityEnabled } from '../state.js';
import { takeBatch } from './batch.js';
import { logSettings } from './settings.js';

const FLUSH_MS = 2_000, MAX_QUEUED = 50;
const NEEDED = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];

interface Buffer { guildId: string; queue: APIEmbed[]; dropped: number; timer: NodeJS.Timeout | undefined }

/** Why a log channel cannot be used, or null when it is fine. */
export function logChannelProblem(guild: Guild, channelId: string): string | null {
  const channel = guild.channels.cache.get(channelId);
  if (!channel) return 'the channel no longer exists';
  if (!channel.isTextBased()) return 'it is not a text channel';
  const me = guild.members.me;
  const missing = me ? channel.permissionsFor(me).missing(NEEDED) : [];
  return missing.length ? `I need ${permissionNames(missing)} there` : null;
}

/** Collects log entries per channel and sends them at most once every two seconds. */
export class LogService implements NonNullable<Services['logs']> {
  private readonly buffers = new Map<string, Buffer>();
  constructor(private readonly app: App) {}

  async send(guildId: string, category: LogCategory, embed: EmbedBuilder | APIEmbed): Promise<void> {
    try {
      if (!communityEnabled(this.app, guildId)) return;
      const channelId = this.app.settings.get(guildId, logSettings)[category];
      if (!channelId || !this.channel(guildId, channelId)) return;
      const data = embed instanceof EmbedBuilder ? embed.toJSON() : embed;
      this.enqueue(guildId, channelId, data.timestamp ? data : { ...data, timestamp: new Date().toISOString() });
    } catch (err) { this.app.log.warn({ err, guildId, category }, 'log entry was not queued'); }
  }

  /** Sends everything still waiting; used on shutdown. */
  async flushAll(): Promise<void> {
    await Promise.all([...this.buffers.keys()].map((id) => this.flush(id, true)));
  }

  private channel(guildId: string, channelId: string): GuildTextBasedChannel | undefined {
    const guild = this.app.client.guilds.cache.get(guildId);
    if (!guild || logChannelProblem(guild, channelId)) return undefined;
    return guild.channels.cache.get(channelId) as GuildTextBasedChannel;
  }

  private enqueue(guildId: string, channelId: string, embed: APIEmbed): void {
    const buffer = this.buffers.get(channelId) ?? { guildId, queue: [], dropped: 0, timer: undefined };
    this.buffers.set(channelId, buffer);
    if (buffer.queue.length >= MAX_QUEUED) buffer.dropped++;
    else buffer.queue.push(embed);
    buffer.timer ??= this.arm(channelId);
  }

  private arm(channelId: string): NodeJS.Timeout {
    const timer = setTimeout(() => void this.flush(channelId), FLUSH_MS);
    timer.unref();
    return timer;
  }

  private async flush(channelId: string, all = false): Promise<void> {
    const buffer = this.buffers.get(channelId);
    if (!buffer) return;
    clearTimeout(buffer.timer);
    do {
      const { batch, rest } = takeBatch(buffer.queue);
      buffer.queue = rest;
      if (!rest.length && buffer.dropped && batch.length < 10) {
        batch.push({ color: COLORS.warning, description: `${buffer.dropped} more events happened at the same time and are not shown.` });
        buffer.dropped = 0;
      }
      if (batch.length) await this.deliver(buffer.guildId, channelId, batch);
    } while (all && (buffer.queue.length || buffer.dropped));
    if (buffer.queue.length || buffer.dropped) buffer.timer = this.arm(channelId);
    else this.buffers.delete(channelId);
  }

  private async deliver(guildId: string, channelId: string, embeds: APIEmbed[]): Promise<void> {
    try {
      await this.channel(guildId, channelId)?.send({ embeds, allowedMentions: { parse: [] } });
    } catch (err) { this.app.log.warn({ err, guildId, channelId }, 'log message was not delivered'); }
  }
}
