import { ActionRowBuilder, AttachmentBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, type EmbedBuilder, type Attachment, type GuildBasedChannel, type GuildMember, type GuildTextBasedChannel, type MessageMentionOptions, type Role } from 'discord.js';
import type { App } from '../../core/app.js';
import type { Args } from '../../core/args.js';
import type { Ctx } from '../../core/context.js';
import { UserError } from '../../core/errors.js';
import { safeFetch } from '../../core/safeFetch.js';
import type { CommandDef, ComponentDef, OptionDef } from '../../core/types.js';
import { COLORS, embed } from '../../ui/embeds.js';
import { assertCanPost, NO_PINGS, POST_CHANNELS, withLineBreaks } from './shared.js';
import { assertTextAllowed } from './textFilter.js';

export interface AnnounceParts { title: string; body: string; color?: string | undefined; image?: string | undefined; footer?: string | undefined }

/** "Title | Text". Without a bar the whole line is the text. */
export function splitAnnouncement(text: string): AnnounceParts {
  const bar = text.indexOf('|');
  if (bar < 0) return { title: '', body: withLineBreaks(text.trim()) };
  return { title: text.slice(0, bar).trim(), body: withLineBreaks(text.slice(bar + 1).trim()) };
}

export function announcementEmbed(parts: AnnounceParts, file?: AttachmentBuilder): EmbedBuilder {
  if (!parts.title && !parts.body && !file) throw new UserError('Write a title or a text.');
  if (parts.title.length > 256) throw new UserError('The title can be at most 256 characters.');
  if (parts.body.length > 4000) throw new UserError('The text can be at most 4000 characters.');
  const result = embed(parts.title || undefined, parts.body || undefined);
  if (parts.color) {
    const hex = /^#?([0-9a-f]{6})$/i.exec(parts.color.trim())?.[1];
    if (!hex) throw new UserError('The color must look like `#0061ff`.');
    result.setColor(Number.parseInt(hex, 16));
  } else result.setColor(COLORS.brand);
  if (parts.image) {
    if (!URL.canParse(parts.image) || new URL(parts.image).protocol !== 'https:') throw new UserError('The image must be an https:// link.');
    result.setImage(parts.image);
  }
  if (file) result.setImage(`attachment://${file.name}`);
  if (parts.footer) result.setFooter({ text: parts.footer.slice(0, 200) });
  return result;
}

export type Ping = 'none' | '@everyone' | '@here' | (string & {});

/** Pings need Mention Everyone in the target channel, for the person and for the bot. Everything else stays silent. */
export function resolvePing(channel: GuildBasedChannel, member: GuildMember, ping: Ping): { content?: string; allowedMentions: MessageMentionOptions } {
  if (ping === 'none') return { allowedMentions: NO_PINGS };
  if (!channel.permissionsFor(member)?.has('MentionEveryone')) throw new UserError(`You need **Mention Everyone** in ${channel} to ping from an announcement.`);
  const me = channel.guild.members.me;
  const botMay = !!me && !!channel.permissionsFor(me)?.has('MentionEveryone');
  if (ping === '@everyone' || ping === '@here') {
    if (!botMay) throw new UserError(`I need **Mention Everyone** in ${channel} to ping.`);
    return { content: ping, allowedMentions: { parse: ['everyone'] } };
  }
  const role: Role | undefined = channel.guild.roles.cache.get(ping);
  if (!role || role.id === channel.guild.id) throw new UserError('That role no longer exists.');
  if (!role.mentionable && !botMay) throw new UserError(`I need **Mention Everyone** in ${channel} to ping that role.`);
  return { content: `<@&${role.id}>`, allowedMentions: { parse: [], roles: [role.id] } };
}

const MAX_IMAGE = 8_000_000;
const EXTENSIONS: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
/** The link of a slash attachment expires, so the picture is uploaded again with the announcement. */
async function copyImage(image: Attachment): Promise<AttachmentBuilder> {
  const extension = EXTENSIONS[image.contentType?.split(';')[0] ?? ''];
  if (!extension) throw new UserError('The attachment must be a PNG, JPEG, GIF or WebP image.');
  if (image.size > MAX_IMAGE) throw new UserError('The picture can be at most 8 MB.');
  const response = await safeFetch(image.url, { maxBytes: MAX_IMAGE }).catch(() => undefined);
  if (response?.status !== 200) throw new UserError('I could not read the picture. Try again.');
  return new AttachmentBuilder(response.body, { name: `announcement.${extension}` });
}

async function post(app: App, channel: GuildBasedChannel, member: GuildMember, ping: Ping, parts: AnnounceParts, image?: Attachment): Promise<GuildTextBasedChannel> {
  const target = assertCanPost(channel, member);
  if (!channel.permissionsFor(member)?.has('ManageMessages')) throw new UserError(`You need **Manage Messages** in ${channel}.`);
  assertTextAllowed(app, member, target.id, parts.title, parts.body, parts.footer);
  if (image && !channel.permissionsFor(member)?.has('AttachFiles')) throw new UserError(`You need **Attach Files** in ${channel}.`);
  const file = image && await copyImage(image);
  await target.send({ embeds: [announcementEmbed(parts, file)], ...(file && { files: [file] }), ...resolvePing(channel, member, ping) });
  return target;
}

function modal(channelId: string, ping: Ping): ModalBuilder {
  const field = (id: string, label: string, style: TextInputStyle, max: number, required = false) =>
    new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(required));
  return new ModalBuilder().setCustomId(`utility:announce:${channelId}:${ping}`).setTitle('Write the announcement').addComponents(
    field('title', 'Title', TextInputStyle.Short, 256), field('body', 'Text', TextInputStyle.Paragraph, 4000, true), field('color', 'Color, like #0061ff', TextInputStyle.Short, 7),
    field('image', 'Image link (https)', TextInputStyle.Short, 500), field('footer', 'Footer', TextInputStyle.Short, 200),
  );
}

async function start(ctx: Ctx, args: Args, ping: Ping) {
  const channel = args.channelReq('channel');
  assertCanPost(channel, ctx.member);
  resolvePing(channel, ctx.member, ping);
  const text = args.str('text');
  const image = args.attachment('image');
  if (!text && !image && ctx.interaction) return ctx.interaction.showModal(modal(channel.id, ping));
  if (!text && !image) throw new UserError(`Write it like \`${ctx.prefix}announce create #channel Title | Text\`.`);
  if (image) await ctx.defer(true);
  await post(ctx.app, channel, ctx.member, ping, splitAnnouncement(text ?? ''), image);
  return ctx.success(`Posted in ${channel}.`, true);
}

const channelOption: OptionDef = { name: 'channel', description: 'Where to post it', type: 'channel', required: true, channelTypes: POST_CHANNELS };
const textOptions: OptionDef[] = [{ name: 'text', description: 'Title | Text. Leave empty with / to open a form', type: 'string', maxLength: 4000 }, { name: 'image', description: 'Picture shown below the text', type: 'attachment' }];

export const announceCommand: CommandDef = {
  name: 'announce', description: 'Posts an announcement or a custom embed', category: 'utility', aliases: ['announcement', 'embed'], userPermissions: ['ManageMessages'],
  subcommands: [
    {
      name: 'create', description: 'Posts an announcement', cooldown: 10,
      options: [channelOption, { name: 'ping', description: 'Who to ping (default: nobody)', type: 'string', choices: [{ name: '@everyone', value: '@everyone' }, { name: '@here', value: '@here' }] }, ...textOptions],
      execute: (ctx, args) => start(ctx, args, args.str('ping') ?? 'none'),
    },
    {
      name: 'role', description: 'Posts an announcement that pings one role', cooldown: 10,
      options: [channelOption, { name: 'role', description: 'Role to ping', type: 'role', required: true }, ...textOptions],
      execute: (ctx, args) => start(ctx, args, args.roleReq('role').id),
    },
  ],
};

export const announceComponent: ComponentDef = {
  id: 'utility:announce',
  run: async (app, interaction, [channelId = '', ping = 'none']) => {
    if (!interaction.isModalSubmit() || !interaction.inCachedGuild()) return;
    const channel = interaction.guild.channels.cache.get(channelId);
    if (!channel) throw new UserError('That channel no longer exists.');
    const read = (id: string) => interaction.fields.getTextInputValue(id).trim();
    await interaction.deferReply({ flags: 64 });
    await post(app, channel, interaction.member, ping, { title: read('title'), body: read('body'), color: read('color') || undefined, image: read('image') || undefined, footer: read('footer') || undefined });
    await interaction.editReply({ content: `Posted in ${channel}.` });
  },
};
