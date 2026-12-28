import { DiscordAPIError, type ActionRowBuilder, type ButtonBuilder, type EmbedBuilder, type PermissionResolvable } from 'discord.js';
import type { App } from '../../core/app.js';

export interface PanelView { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }
const UNKNOWN_MESSAGE = 10008;

/** One message per session, edited in place. Updates are merged so a burst of clicks costs one edit. */
export class Panel {
  messageId: string | undefined;
  private work: Promise<void> | undefined;
  private wanted = false;

  constructor(private readonly app: App, private readonly channelId: string, private readonly view: () => PanelView | undefined) {}

  refresh(): void {
    this.wanted = true;
    this.work ??= this.renderAll();
  }
  /** Resolves once no edit is pending. */
  async idle(): Promise<void> { await this.work; }

  private async renderAll(): Promise<void> {
    while (this.wanted) { this.wanted = false; await this.render(); }
    this.work = undefined;
  }

  /** A short notice next to the panel. Never throws. */
  async notice(embed: EmbedBuilder): Promise<void> {
    await this.channel()?.send({ embeds: [embed] }).catch((err: unknown) => this.app.log.debug({ err }, 'music notice not sent'));
  }

  private async render(): Promise<void> {
    try {
      const view = this.view();
      const channel = this.channel();
      if (!view || !channel) return;
      if (this.messageId) {
        try { await channel.messages.edit(this.messageId, view); return; } catch (err) {
          if (!(err instanceof DiscordAPIError) || err.code !== UNKNOWN_MESSAGE) throw err;
          this.messageId = undefined;
        }
      }
      // A closing view only updates an existing panel.
      if (view.components.length) this.messageId = (await channel.send(view)).id;
    } catch (err) { this.app.log.debug({ err }, 'music panel not updated'); }
  }

  private channel() {
    const channel = this.app.client.channels.cache.get(this.channelId);
    if (!channel?.isTextBased() || channel.isDMBased()) return undefined;
    const me = channel.guild.members.me;
    const needed: PermissionResolvable[] = ['ViewChannel', 'EmbedLinks', channel.isThread() ? 'SendMessagesInThreads' : 'SendMessages'];
    return me && channel.permissionsFor(me)?.has(needed) ? channel : undefined;
  }
}
