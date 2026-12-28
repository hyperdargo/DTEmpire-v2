export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 10;
export const MAX_QUESTION = 250;
/** Fits a select menu label. */
export const MAX_OPTION = 80;

/** "Question | first | second" -> parts, or a sentence that says what is wrong. */
export function parsePoll(text: string): { question: string; options: string[] } | { error: string } {
  const [question = '', ...rest] = text.split('|').map((part) => part.trim());
  const options = rest.filter(Boolean);
  if (!question || options.length < MIN_OPTIONS) return { error: 'Write a question and at least two options, separated by `|`. For example: `Pizza or pasta? | Pizza | Pasta`' };
  if (options.length > MAX_OPTIONS) return { error: `A poll can have ${MAX_OPTIONS} options at most.` };
  if (question.length > MAX_QUESTION) return { error: `The question can be at most ${MAX_QUESTION} characters.` };
  if (options.some((o) => o.length > MAX_OPTION)) return { error: `Each option can be at most ${MAX_OPTION} characters.` };
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return { error: 'Two options are the same.' };
  return { question, options };
}

/** Untrusted choice values -> distinct valid indexes, or null when any is invalid. */
export function readChoices(values: readonly string[], optionCount: number, multiple: boolean): number[] | null {
  const indexes = [...new Set(values)].map((v) => (/^\d{1,2}$/.test(v) ? Number(v) : NaN));
  if (indexes.some((i) => !(i >= 0 && i < optionCount)) || (!multiple && indexes.length > 1)) return null;
  return indexes;
}

/** Ten blocks. Percentages are of voters, so with several choices they can add up to more than 100. */
export function resultBar(votes: number, voters: number): string {
  const share = voters ? votes / voters : 0;
  const filled = Math.round(share * 10);
  return `\`${'█'.repeat(filled)}${'░'.repeat(10 - filled)}\` ${Math.round(share * 100)}% (${votes})`;
}
