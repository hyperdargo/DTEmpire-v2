import type { Guild, GuildMember, GuildTextBasedChannel, InteractionReplyOptions, Message, MessageReplyOptions, User } from 'discord.js';
import { ChatInputCommandInteraction, EmbedBuilder, MessageFlags } from 'discord.js';
import { errorEmbed, successEmbed } from '../ui/embeds.js';
import type { App } from './app.js';
import { replyOrSend } from './posting.js';
import type { Source } from './types.js';

export interface ReplyPayload extends Pick<MessageReplyOptions, 'content' | 'embeds' | 'components' | 'files' | 'allowedMentions'> {
  /** Slash only; a prefix reply is always visible. */
  ephemeral?: boolean;
}

/** One interface over a slash command and a `^` message. */
export class Ctx {
  readonly guild: Guild;
  readonly member: GuildMember;
  readonly user: User;
  readonly channel: GuildTextBasedChannel;
  private lastReply: Message<true> | undefined;

  constructor(readonly app: App, readonly source: Source, member: GuildMember, readonly prefix: string) {
    this.guild = source.guild;
    this.member = member;
    this.user = member.user;
    this.channel = source.channel as GuildTextBasedChannel;
  }
  get isSlash(): boolean { return this.source instanceof ChatInputCommandInteraction; }
  /** The slash interaction, for showModal and similar; undefined for prefix use. */
  get interaction(): ChatInputCommandInteraction<'cached'> | undefined { return this.source instanceof ChatInputCommandInteraction ? this.source : undefined; }
  /** The `^` message; undefined for slash use. */
  get message(): Message<true> | undefined { return this.source instanceof ChatInputCommandInteraction ? undefined : this.source; }

  /** Acknowledge now, answer later with `reply`. */
  async defer(ephemeral = false): Promise<void> {
    const { source } = this;
    if (source instanceof ChatInputCommandInteraction) {
      if (!source.deferred && !source.replied) await source.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
    } else await this.channel.sendTyping().catch(() => undefined);
  }

  /** First call replies; later calls follow up. Returns the sent message. */
  async reply(input: string | EmbedBuilder | ReplyPayload): Promise<Message<true>> {
    const { ephemeral, ...payload } = normalize(input);
    const { source } = this;
    let sent: Message<true>;
    if (source instanceof ChatInputCommandInteraction) {
      const options: InteractionReplyOptions = ephemeral ? { ...payload, flags: MessageFlags.Ephemeral } : payload;
      if (source.replied) sent = await source.followUp(options);
      else if (source.deferred) sent = await source.editReply(payload);
      else {
        const response = await source.reply({ ...options, withResponse: true });
        sent = (response.resource?.message ?? (await source.fetchReply())) as Message<true>;
      }
    } else sent = await replyOrSend(source, payload);
    this.lastReply = sent;
    return sent;
  }

  /** Edits the last reply, or sends one when there is none. */
  async edit(input: string | EmbedBuilder | ReplyPayload): Promise<Message<true>> {
    if (!this.lastReply) return this.reply(input);
    const { ephemeral: _ephemeral, ...payload } = normalize(input);
    const { source } = this;
    this.lastReply = source instanceof ChatInputCommandInteraction
      ? await source.webhook.editMessage(this.lastReply.id, payload) as Message<true>
      : await this.lastReply.edit(payload);
    return this.lastReply;
  }

  success(text: string, ephemeral = false): Promise<Message<true>> { return this.reply({ embeds: [successEmbed(text)], ephemeral }); }
  fail(text: string): Promise<Message<true>> { return this.reply({ embeds: [errorEmbed(text)], ephemeral: true }); }
}

function normalize(input: string | EmbedBuilder | ReplyPayload): ReplyPayload {
  if (typeof input === 'string') return { content: input };
  return input instanceof EmbedBuilder ? { embeds: [input] } : input;
}
