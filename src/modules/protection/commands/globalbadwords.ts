import { UserError } from '../../../core/errors.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { paginate } from '../../../ui/interactive.js';
import { stateOf } from '../state.js';
import { wordPages } from './automod.js';

const wordOption: OptionDef = { name: 'word', description: 'One or more, separated by commas', type: 'string', required: true, maxLength: 1_000 };
/** v2 took a language after the word: `add <word> <en|hi|ne>`. There is one list now. */
const withoutLanguage = (text: string) => text.replace(/\s+(?:en|hi|ne)$/i, '');
const split = (text: string) => text.split(',').map((w) => w.trim()).filter(Boolean);

export const globalBadWordsCommand: CommandDef = {
  name: 'globalbadwords', description: 'Edit the word list shared by all servers', category: 'protection', aliases: ['gbadwords', 'globalbad', 'gbw'], ownerOnly: true, defaultSubcommand: 'list',
  subcommands: [
    { name: 'list', description: 'Show the global list', execute: async (ctx) => {
      const list = stateOf(ctx.app).globalWords.service.list();
      if (!list.length) { await ctx.reply(embed('Global bad words', 'The list is empty.')); return; }
      await paginate(ctx, wordPages('Global bad words', list));
    } },
    { name: 'add', description: 'Add words to the global list', options: [wordOption], execute: async (ctx, args) => {
      const { service } = stateOf(ctx.app).globalWords;
      const added = ctx.app.db.transaction(() => split(ctx.message ? withoutLanguage(args.strReq('word')) : args.strReq('word')).filter((w) => service.add(w)).length)();
      if (!added) throw new UserError('Already on the list.');
      await ctx.success(`Added ${added}. Servers with the bad word rule on use it right away.`);
    } },
    { name: 'remove', description: 'Remove words from the global list', options: [wordOption], execute: async (ctx, args) => {
      const { service } = stateOf(ctx.app).globalWords;
      const removed = split(args.strReq('word')).filter((w) => service.remove(w)).length;
      if (!removed) throw new UserError('Not on the list.');
      await ctx.success(`Removed ${removed}.`);
    } },
  ],
};
