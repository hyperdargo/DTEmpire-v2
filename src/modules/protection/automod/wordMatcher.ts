import { normalizeText, tokenizeText, unleet } from './normalize.js';

type Run = readonly [char: string, length: number];
interface Part { runs: readonly Run[]; key: string; prefix: boolean; suffix: boolean }

/** Letters that English almost never doubles, so "fuuck" is a dodge while "good" is not "god". */
const RARELY_DOUBLED = new Set('ahijkquvwxy');

function toRuns(word: string): Run[] {
  const runs: [string, number][] = [];
  for (const char of word) {
    const last = runs.at(-1);
    if (last?.[0] === char) last[1]++; else runs.push([char, 1]);
  }
  return runs;
}
const keyOf = (runs: readonly Run[]) => runs.map(([c]) => c).join('');

function runMatches([char, wanted]: Run, found: number): boolean {
  if (found === wanted) return true;
  if (found < wanted || /\d/.test(char)) return false;
  return found >= 3 || RARELY_DOUBLED.has(char);
}

function compilePart(raw: string): Part | null {
  const match = /^(\*?)([^*]+)(\*?)$/.exec(raw);
  if (!match) return null;
  const literal = match[2]!;
  const folded = /[@$€+!|]/.test(literal) ? unleet(literal)[0] ?? '' : literal;
  const word = folded.replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  const prefix = match[1] === '*', suffix = match[3] === '*';
  const least = (prefix || suffix) && /^[\x00-\x7f]*$/.test(word) ? 3 : 2;
  if ([...word].length < least) return null;
  const runs = toRuns(word);
  return { runs, key: keyOf(runs), prefix, suffix };
}

/** One word, a word with * at either end, or a phrase. Everything else is taken literally. */
function compile(pattern: string): Part[] | null {
  const pieces = normalizeText(pattern).trim().split(/\s+/).filter(Boolean);
  if (!pieces.length || pieces.length > 10) return null;
  const parts = pieces.map(compilePart);
  if (parts.some((p) => !p)) return null;
  return parts as Part[];
}
export function isUsableWord(pattern: string): boolean { return compile(pattern) !== null; }

function partMatches(part: Part, runs: readonly Run[], key: string): boolean {
  if (!key.includes(part.key)) return false;
  const chars = part.runs.length;
  const last = part.prefix ? runs.length - chars : 0;
  for (let at = 0; at <= last; at++) {
    if (!part.suffix && at + chars !== runs.length) continue;
    if (part.runs.every((run, i) => {
      const [char, found] = runs[at + i]!;
      const openEdge = (i === 0 && part.prefix) || (i === chars - 1 && part.suffix);
      return char === run[0] && (openEdge ? found >= run[1] : runMatches(run, found));
    })) return true;
  }
  return false;
}

interface Entry { word: string; parts: Part[] }

/** Whole-word matcher over plain words; no user text ever becomes a regular expression. */
export class WordMatcher {
  private readonly exact = new Map<string, Entry[]>();
  private readonly wild: Entry[] = [];
  private readonly phrases: Entry[] = [];

  constructor(words: Iterable<string>) {
    for (const word of words) {
      const parts = compile(word);
      if (!parts) continue;
      const entry = { word, parts };
      const [only] = parts;
      if (parts.length > 1) this.phrases.push(entry);
      else if (only!.prefix || only!.suffix) this.wild.push(entry);
      else this.exact.set(only!.key, [...(this.exact.get(only!.key) ?? []), entry]);
    }
  }

  /** The list entry that matched, or undefined. */
  find(text: string): string | undefined {
    if (!this.exact.size && !this.wild.length && !this.phrases.length) return undefined;
    const { words, joined } = tokenizeText(text);
    for (const candidate of new Set([...words.flat(), ...joined])) {
      const word = this.findOne(candidate);
      if (word) return word;
    }
    return this.findPhrase(words);
  }

  private findOne(candidate: string): string | undefined {
    const runs = toRuns(candidate);
    const key = keyOf(runs);
    const matches = (entry: Entry) => partMatches(entry.parts[0]!, runs, key);
    return (this.exact.get(key)?.find(matches) ?? this.wild.find(matches))?.word;
  }

  private findPhrase(words: string[][]): string | undefined {
    if (!this.phrases.length) return undefined;
    const tokens = words.map((readings) => readings.map((r) => { const runs = toRuns(r); return { runs, key: keyOf(runs) }; }));
    return this.phrases.find(({ parts }) => tokens.some((_, at) => parts.every((part, i) => tokens[at + i]?.some((t) => partMatches(part, t.runs, t.key)))))?.word;
  }
}
