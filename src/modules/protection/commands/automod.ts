import { ChannelType, PermissionFlagsBits } from 'discord.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { safeText } from '../../../core/text.js';
import type { CommandDef, OptionDef, SubcommandDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { paginate } from '../../../ui/interactive.js';
import { isUsableWord } from '../automod/wordMatcher.js';
import { missingNote } from '../guards.js';
import { automodSettings, MAX_WORDS, RULE_ACTIONS, ruleLabel, RULES, type AutomodSettings, type RuleAction, type RuleId } from '../settings.js';
import { saveAs } from '../save.js';
import { tidyWord } from '../storage.js';

const ruleChoices = RULES.map((r) => ({ name: r.label, value: r.id }));
const get = (ctx: Ctx) => ctx.app.settings.get(ctx.guild.id, automodSettings);
const save = (ctx: Ctx, patch: Partial<AutomodSettings>) => saveAs(ctx, automodSettings, patch);
const NEEDS = [PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ModerateMembers];
const mentions = (ids: readonly string[], sign: '#' | '@&') => ids.slice(0, 20).map((id) => `<${sign}${id}>`).join(' ') + (ids.length > 20 ? ` and ${ids.length - 20} more` : '') || 'None';

const LIMITS: Record<RuleId, (s: Readonly<AutomodSettings>) => string> = {
  words: (s) => `${s.words.length} words${s.useGlobalWords ? ' plus the built-in list' : ''}`,
  invites: () => 'invites to other servers',
  links: (s) => `${s.linkChannels.length} allowed channels, ${s.linkDomains.length} allowed domains`,
  mentions: (s) => `more than ${s.mentionLimit} in a message`,
  spam: (s) => `more than ${s.spamMessages} messages in ${s.spamSeconds}s`,
  duplicates: (s) => `same message more than ${s.duplicateLimit} times a minute`,
  caps: (s) => `over ${s.capsPercent}% capitals`,
};

async function view(ctx: Ctx): Promise<void> {
  const s = get(ctx);
  const rules = RULES.map((r) => `**${r.label}**: ${s[`${r.id}Enabled`] ? `on, ${s[`${r.id}Action`]}` : 'off'} (${LIMITS[r.id](s)})`);
  await ctx.reply(embed('Automod', rules.join('\n')).addFields(
    { name: 'Exempt roles', value: mentions(s.exemptRoles, '@&') }, { name: 'Exempt channels', value: mentions(s.exemptChannels, '#') }, { name: 'Timeout length', value: `${s.timeoutMinutes} minutes` },
  ));
}

const toggle = (on: boolean): SubcommandDef => ({
  name: on ? 'enable' : 'disable', description: `Turn a rule ${on ? 'on' : 'off'} (bad words when no rule is given)`,
  options: [{ name: 'rule', description: 'Which rule', type: 'string', choices: ruleChoices }],
  execute: async (ctx, args) => {
    const rule = (args.str('rule') ?? 'words') as RuleId;
    save(ctx, { [`${rule}Enabled`]: on });
    const empty = on && rule === 'words' && !get(ctx).words.length ? '\nAdd your own words with `/automod words add`.' : '';
    await ctx.success(`**${ruleLabel(rule)}** is ${on ? 'on' : 'off'}.${empty}${on ? missingNote(ctx.guild, NEEDS) : ''}`);
  },
});

const setAction: SubcommandDef = {
  name: 'action', description: 'Choose what happens when a rule is broken',
  options: [
    { name: 'rule', description: 'Which rule', type: 'string', required: true, choices: ruleChoices },
    { name: 'action', description: 'What to do', type: 'string', required: true, choices: RULE_ACTIONS.map((a) => ({ name: a, value: a })) },
  ],
  execute: async (ctx, args) => {
    const rule = args.strReq('rule') as RuleId;
    const action = args.strReq('action') as RuleAction;
    save(ctx, { [`${rule}Action`]: action });
    await ctx.success(`**${ruleLabel(rule)}** now means: ${action === 'delete' ? 'delete the message' : `delete the message and ${action === 'warn' ? 'warn' : 'time out'} the member`}.${missingNote(ctx.guild, NEEDS)}`);
  },
};

const LIMIT_OPTIONS: (OptionDef & { key: keyof AutomodSettings })[] = [
  { key: 'spamMessages', name: 'messages', description: 'Spam: most messages', type: 'integer', min: 3, max: 30 },
  { key: 'spamSeconds', name: 'seconds', description: 'Spam: within this many seconds', type: 'integer', min: 2, max: 60 },
  { key: 'duplicateLimit', name: 'duplicates', description: 'Same message allowed per minute', type: 'integer', min: 2, max: 20 },
  { key: 'mentionLimit', name: 'mentions', description: 'Most mentions in one message', type: 'integer', min: 1, max: 50 },
  { key: 'capsPercent', name: 'caps', description: 'Capitals allowed, in percent', type: 'integer', min: 50, max: 100 },
  { key: 'timeoutMinutes', name: 'timeout', description: 'Timeout length in minutes', type: 'integer', min: 1, max: 40_320 },
];
const limits: SubcommandDef = {
  name: 'limits', description: 'Change thresholds and the timeout length', options: LIMIT_OPTIONS.map(({ key: _key, ...option }) => option),
  execute: async (ctx, args) => {
    const patch = Object.fromEntries(LIMIT_OPTIONS.flatMap(({ key, name }) => (args.num(name) === undefined ? [] : [[key, args.num(name)]])));
    if (!Object.keys(patch).length) throw new UserError('Give at least one limit to change. `/automod view` shows the current ones.');
    save(ctx, patch);
    await ctx.success('Limits saved.');
  },
};

const wordOption: OptionDef = { name: 'word', description: 'One or more, separated by commas. word* also matches longer words', type: 'string', required: true, maxLength: 1_000 };
const parseWords = (text: string) => [...new Set(text.split(',').map(tidyWord).filter(Boolean))];

const words: SubcommandDef[] = [
  { group: 'words', name: 'add', description: 'Add words to the bad word list', options: [wordOption], execute: async (ctx, args) => {
    const { words: current, wordsEnabled } = get(ctx);
    const input = parseWords(args.strReq('word'));
    const bad = input.filter((w) => w.length > 60 || !isUsableWord(w));
    if (!input.length || bad.length) throw new UserError('Each word needs at least 2 letters and at most 60 characters. `*` is only allowed at the start or end, with at least 3 letters.');
    const fresh = input.filter((w) => !current.includes(w));
    if (!fresh.length) throw new UserError('That is already on the list.');
    if (current.length + fresh.length > MAX_WORDS) throw new UserError(`The list can hold ${MAX_WORDS} words.`);
    save(ctx, { words: [...current, ...fresh] });
    await ctx.success(`Added ${fresh.length} ${fresh.length === 1 ? 'word' : 'words'}.${wordsEnabled ? '' : '\nThe rule is still off. Turn it on with `/automod enable`.'}`, true);
  } },
  { group: 'words', name: 'remove', description: 'Remove words from the bad word list', options: [wordOption], execute: async (ctx, args) => {
    const { words: current } = get(ctx);
    const input = parseWords(args.strReq('word'));
    const left = current.filter((w) => !input.includes(tidyWord(w)));
    if (left.length === current.length) throw new UserError('That is not on this server\'s list. Words from the built-in list can\'t be removed one by one.');
    save(ctx, { words: left });
    await ctx.success(`Removed ${current.length - left.length} from the list.`, true);
  } },
  { group: 'words', name: 'list', description: 'Show the bad word list', execute: async (ctx) => {
    const { words: list } = get(ctx);
    if (!list.length) { await ctx.reply(embed('Bad words', 'This server has no words of its own yet. Add some with `/automod words add`.')); return; }
    await paginate(ctx, wordPages('Bad words', list));
  } },
  { group: 'words', name: 'global', description: 'Use the built-in word list as well, or not', options: [{ name: 'use', description: 'Use it', type: 'boolean', required: true }], execute: async (ctx, args) => {
    const use = args.bool('use') ?? true;
    save(ctx, { useGlobalWords: use });
    await ctx.success(`The built-in list is ${use ? 'used' : 'not used'} in this server.`);
  } },
];

/** Behind spoilers, because the list may be opened in a public channel. */
export function wordPages(title: string, list: readonly string[]) {
  const size = 30;
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) => embed(`${title} (${list.length})`, list.slice(i * size, (i + 1) * size).map((w) => `||${safeText(w, 60)}||`).join('  ')));
}

const flip = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
const exempt: SubcommandDef[] = [
  { group: 'exempt', name: 'role', description: 'Exempt a role from automod, or undo it', options: [{ name: 'role', description: 'The role', type: 'role', required: true }], execute: async (ctx, args) => {
    const role = args.roleReq('role');
    if (role.id === ctx.guild.id) throw new UserError('That would exempt everyone. Turn the rules off instead.');
    const { exemptRoles } = save(ctx, { exemptRoles: flip(get(ctx).exemptRoles, role.id) });
    await ctx.success(`${role} is ${exemptRoles.includes(role.id) ? 'now exempt from' : 'checked again by'} automod.`);
  } },
  { group: 'exempt', name: 'channel', description: 'Exempt a channel or category from automod, or undo it', options: [{ name: 'channel', description: 'The channel or category', type: 'channel', required: true, channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia, ChannelType.GuildVoice, ChannelType.GuildStageVoice, ChannelType.GuildCategory] }], execute: async (ctx, args) => {
    const channel = args.channelReq('channel');
    const { exemptChannels } = save(ctx, { exemptChannels: flip(get(ctx).exemptChannels, channel.id) });
    await ctx.success(`${channel} is ${exemptChannels.includes(channel.id) ? 'now exempt from' : 'checked again by'} automod.`);
  } },
];

export const automodCommand: CommandDef = {
  name: 'automod', description: 'Remove bad words, invites, links, spam and more', category: 'protection', aliases: ['mod badwords', 'badwords'],
  userPermissions: [PermissionFlagsBits.ManageGuild], defaultSubcommand: 'view',
  subcommands: [{ name: 'view', description: 'Show the automod rules', execute: view }, toggle(true), toggle(false), setAction, limits, ...words, ...exempt],
};
