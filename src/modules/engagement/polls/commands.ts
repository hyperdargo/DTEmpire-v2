import type { App } from '../../../core/app.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { safeText, truncate } from '../../../core/text.js';
import { embed } from '../../../ui/embeds.js';
import { assertTextAllowed } from '../textFilter.js';
import { postableChannel } from '../util.js';
import { parsePoll } from './logic.js';
import { closePoll, createPoll, pollEmbed, pollStore } from './service.js';
import type { Poll } from './store.js';

const MAX_OPEN = 50;
const MAX_OPEN_PER_AUTHOR = 3;
const DEFAULT_LENGTH_MS = 7 * 86_400_000;

async function create(ctx: Ctx, args: Args): Promise<void> {
  const parsed = parsePoll(args.strReq('poll'));
  if ('error' in parsed) throw new UserError(parsed.error);
  if (pollStore(ctx.app).countOpen(ctx.guild.id) >= MAX_OPEN) throw new UserError(`A server can have ${MAX_OPEN} open polls at once. End one first.`);
  if (pollStore(ctx.app).countOpenBy(ctx.guild.id, ctx.user.id) >= MAX_OPEN_PER_AUTHOR) throw new UserError(`You already have ${MAX_OPEN_PER_AUTHOR} open polls. End one first with \`poll end\`.`);
  const channel = postableChannel(ctx, ctx.channel);
  assertTextAllowed(ctx.app, ctx.member, channel.id, parsed.question, ...parsed.options);
  const now = Date.now();
  const poll = await createPoll(ctx.app, channel, {
    guildId: ctx.guild.id, channelId: channel.id, authorId: ctx.user.id, ...parsed, createdAt: now, endsAt: now + (args.duration('duration') ?? DEFAULT_LENGTH_MS),
    multiple: args.str('choices') === 'multiple-choice', anonymous: args.str('voters') === 'anonymous-votes',
  });
  if (ctx.isSlash) await ctx.success(`Poll #${poll.id} is up.`, true);
}

const canSee = (ctx: Ctx, poll: Poll) => !!ctx.guild.channels.cache.get(poll.channelId)?.permissionsFor(ctx.member)?.has('ViewChannel');

function lookup(ctx: Ctx, args: Args): Poll {
  const poll = pollStore(ctx.app).find(ctx.guild.id, args.strReq('poll'));
  // A poll in a hidden channel gets the same answer as a missing one.
  if (!poll || (!canSee(ctx, poll) && !ctx.member.permissions.has('ManageMessages'))) throw new UserError('I can\'t find that poll. Use its number or message link; `poll list` shows them.');
  return poll;
}

async function end(ctx: Ctx, args: Args): Promise<void> {
  const poll = lookup(ctx, args);
  if (poll.authorId !== ctx.user.id && !ctx.member.permissions.has('ManageMessages')) throw new UserError('Only the person who made the poll, or someone who can manage messages, can end it.');
  if (!(await closePoll(ctx.app, ctx.guild.id, poll.id))) throw new UserError('That poll is already closed.');
  await ctx.success(`Poll #${poll.id} is closed.`);
}

async function results(ctx: Ctx, args: Args): Promise<void> {
  const poll = lookup(ctx, args);
  const store = pollStore(ctx.app);
  const tally = store.tally(poll);
  const card = pollEmbed(poll, tally);
  if (!poll.anonymous) {
    card.addFields(poll.options.flatMap((option, i) => {
      if (!tally.counts[i]) return [];
      const shown = store.votersOf(poll.id, i, 30).map((id) => `<@${id}>`);
      const more = tally.counts[i]! - shown.length;
      return [{ name: truncate(`${i + 1}. ${safeText(option, 80)}`, 256), value: `${shown.join(' ')}${more > 0 ? ` and ${more} more` : ''}` }];
    }));
  }
  await ctx.reply({ embeds: [card], ephemeral: true });
}

async function list(ctx: Ctx): Promise<void> {
  const lines = pollStore(ctx.app).recent(ctx.guild.id, true).filter((p) => canSee(ctx, p)).map((p) => `**#${p.id}** ${safeText(p.question, 80)} in <#${p.channelId}>`);
  await ctx.reply(embed('Open polls', lines.length ? truncate(lines.join('\n'), 4000) : 'No polls are open.'));
}

/** Autocomplete cannot tell which channels the user can see, so it only offers their own polls. */
const suggest = (openOnly: boolean) => (app: App, guildId: string, typed: string, userId: string) => pollStore(app).recent(guildId, openOnly)
  .filter((p) => p.authorId === userId && `#${p.id} ${p.question}`.toLowerCase().includes(typed.toLowerCase())).map((p) => ({ name: `#${p.id} ${p.question}`, value: String(p.id) }));
const which = (openOnly: boolean): OptionDef => ({ name: 'poll', description: 'Its number or message link', type: 'string', required: true, maxLength: 200, autocomplete: suggest(openOnly) });

export const pollCommand: CommandDef = {
  name: 'poll',
  description: 'Ask the server a question',
  category: 'engagement',
  aliases: ['vote', 'survey'],
  defaultSubcommand: 'create',
  subcommands: [
    {
      name: 'create', description: 'Start a poll with 2 to 10 options', cooldown: 15, defer: 'ephemeral', execute: create, options: [
        { name: 'duration', description: 'When it closes, such as 2h or 3d; 7 days if empty', type: 'duration', min: 30_000, max: 90 * 86_400_000 },
        // Hyphenated values can't be mistaken for the first word of a question in a prefix command.
        { name: 'choices', description: 'How many options a person can pick', type: 'string', choices: [{ name: 'One option', value: 'single-choice' }, { name: 'Several options', value: 'multiple-choice' }] },
        { name: 'voters', description: 'Whether the results show who voted for what', type: 'string', choices: [{ name: 'Show who voted', value: 'public-votes' }, { name: 'Keep votes anonymous', value: 'anonymous-votes' }] },
        { name: 'poll', description: 'Question | first option | second option', type: 'string', required: true, maxLength: 1_200 },
      ],
    },
    { name: 'end', aliases: ['close'], description: 'Close a poll and show the result', options: [which(true)], execute: end },
    { name: 'results', description: 'Show the votes so far', options: [which(false)], execute: results },
    { name: 'list', description: 'Show open polls', execute: list },
  ],
};
