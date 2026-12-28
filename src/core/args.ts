import type { Attachment, Guild, GuildBasedChannel, GuildMember, Role, User } from 'discord.js';
import { ChatInputCommandInteraction, DiscordAPIError, Message, RESTJSONErrorCodes } from 'discord.js';
import { parseDuration } from './duration.js';
import { UserError } from './errors.js';
import type { OptionDef, OptionValue } from './types.js';

/** Validated option values. `x()` may be undefined, `xReq()` throws a UserError when missing. */
export class Args {
  constructor(private readonly values: ReadonlyMap<string, OptionValue>, private readonly guild: Guild) {}

  str(name: string): string | undefined { return this.values.get(name) as string | undefined; }
  strReq(name: string): string { return this.need(name, this.str(name)); }
  num(name: string): number | undefined { return this.values.get(name) as number | undefined; }
  numReq(name: string): number { return this.need(name, this.num(name)); }
  bool(name: string): boolean | undefined { return this.values.get(name) as boolean | undefined; }
  duration(name: string): number | undefined { return this.values.get(name) as number | undefined; }
  durationReq(name: string): number { return this.need(name, this.duration(name)); }
  user(name: string): User | undefined { return this.values.get(name) as User | undefined; }
  userReq(name: string): User { return this.need(name, this.user(name)); }
  channel(name: string): GuildBasedChannel | undefined { return this.values.get(name) as GuildBasedChannel | undefined; }
  channelReq(name: string): GuildBasedChannel { return this.need(name, this.channel(name)); }
  role(name: string): Role | undefined { return this.values.get(name) as Role | undefined; }
  roleReq(name: string): Role { return this.need(name, this.role(name)); }
  attachment(name: string): Attachment | undefined { return this.values.get(name) as Attachment | undefined; }

  /** The user option as a guild member, or undefined when they are not in the server. */
  async member(name: string): Promise<GuildMember | undefined> {
    const user = this.user(name);
    if (!user) return undefined;
    try { return await this.guild.members.fetch(user.id); } catch (err) {
      // Only "not a member" means absent. Hiding other failures would let callers skip hierarchy checks.
      if (err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.UnknownMember) return undefined;
      throw err;
    }
  }
  async memberReq(name: string): Promise<GuildMember> {
    const member = await this.member(name);
    if (!member) throw new UserError('That user is not in this server.');
    return member;
  }
  private need<T>(name: string, value: T | undefined): T {
    if (value === undefined) throw new UserError(`Missing \`${name}\`.`);
    return value;
  }
}

function checkScalar(option: OptionDef, value: string | number): string | number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || (option.type === 'integer' && !Number.isSafeInteger(value))) throw new UserError(`\`${option.name}\` must be a whole number.`);
    if (option.min !== undefined && value < option.min) throw new UserError(`\`${option.name}\` must be at least ${option.min}.`);
    if (option.max !== undefined && value > option.max) throw new UserError(`\`${option.name}\` must be at most ${option.max}.`);
  } else if (option.maxLength !== undefined && value.length > option.maxLength) {
    throw new UserError(`\`${option.name}\` can be at most ${option.maxLength} characters.`);
  }
  return value;
}

function readDuration(option: OptionDef, text: string): number {
  const ms = parseDuration(text);
  if (ms === null) throw new UserError(`\`${option.name}\` must be a duration such as \`30m\`, \`2h\` or \`7d\`.`);
  return checkScalar(option, ms) as number;
}

export function parseSlashArgs(interaction: ChatInputCommandInteraction<'cached'>, options: readonly OptionDef[]): Args {
  const values = new Map<string, OptionValue>();
  for (const option of options) {
    const raw = interaction.options.get(option.name);
    if (!raw) continue;
    let value: OptionValue | null | undefined;
    switch (option.type) {
      case 'user': value = raw.user; break;
      case 'role': value = raw.role; break;
      case 'channel': value = raw.channel; break;
      case 'attachment': value = raw.attachment; break;
      case 'boolean': value = raw.value as boolean; break;
      case 'duration': value = readDuration(option, String(raw.value)); break;
      default: value = checkScalar(option, raw.value as string | number);
    }
    if (value !== null && value !== undefined) values.set(option.name, value);
  }
  return new Args(values, interaction.guild);
}

interface Token { text: string; start: number }

export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  for (const match of input.matchAll(/"([^"]*)"|(\S+)/g)) tokens.push({ text: match[1] ?? match[2]!, start: match.index });
  return tokens;
}

/** Fills options in order. An optional option that does not match is skipped; the last string takes the rest of the line. */
export async function parsePrefixArgs(message: Message<true>, input: string, options: readonly OptionDef[], usage: string): Promise<Args> {
  const tokens = tokenize(input);
  const values = new Map<string, OptionValue>();
  const attachments = [...message.attachments.values()];
  let index = 0;
  for (const [position, option] of options.entries()) {
    if (option.type === 'attachment') {
      const file = attachments.shift();
      if (file) values.set(option.name, file);
      else if (option.required) throw new UserError(`Attach a file for \`${option.name}\`.`);
      continue;
    }
    const token = tokens[index];
    if (!token) {
      if (option.required) throw new UserError(`Missing \`${option.name}\`. Usage: \`${usage}\``);
      continue;
    }
    const isRest = option.type === 'string' && !option.choices && !options.slice(position + 1).some((o) => o.type !== 'attachment');
    if (isRest) {
      const rest = index === tokens.length - 1 ? token.text : input.slice(token.start).trim();
      values.set(option.name, checkScalar(option, rest));
      index = tokens.length;
      continue;
    }
    const value = await readToken(message, option, token.text);
    if (value !== undefined) { values.set(option.name, value); index++; continue; }
    if (option.required) throw new UserError(`\`${option.name}\` is not a valid ${option.type}. Usage: \`${usage}\``);
  }
  if (index < tokens.length && options.length) throw new UserError(`I did not understand \`${tokens[index]!.text.replaceAll('`', '').slice(0, 50)}\`. Usage: \`${usage}\``);
  return new Args(values, message.guild);
}

async function readToken(message: Message<true>, option: OptionDef, text: string): Promise<OptionValue | undefined> {
  const id = /^(?:<(?:@!?|@&|#)(\d{17,20})>|(\d{17,20}))$/.exec(text);
  const snowflake = id?.[1] ?? id?.[2];
  switch (option.type) {
    case 'string': {
      if (!option.choices) return checkScalar(option, text);
      const choice = option.choices.find((c) => String(c.value).toLowerCase() === text.toLowerCase() || c.name.toLowerCase() === text.toLowerCase());
      return choice?.value;
    }
    case 'integer': return /^[+-]?\d+$/.test(text) ? checkScalar(option, Number(text)) : undefined;
    case 'number': return /^[+-]?\d+(\.\d+)?$/.test(text) ? checkScalar(option, Number(text)) : undefined;
    case 'boolean': return /^(true|yes|on|enable)$/i.test(text) ? true : /^(false|no|off|disable)$/i.test(text) ? false : undefined;
    case 'duration': { const ms = parseDuration(text); return ms === null ? undefined : checkScalar(option, ms); }
    case 'user': return snowflake && !text.startsWith('<#') && !text.startsWith('<@&') ? message.client.users.fetch(snowflake).catch(() => undefined) : undefined;
    case 'role': {
      if (snowflake) return message.guild.roles.cache.get(snowflake);
      return message.guild.roles.cache.find((r) => r.name.toLowerCase() === text.toLowerCase());
    }
    case 'channel': {
      const channel = snowflake ? message.guild.channels.cache.get(snowflake) : undefined;
      return channel && (!option.channelTypes || option.channelTypes.includes(channel.type)) ? channel : undefined;
    }
    default: return undefined;
  }
}
