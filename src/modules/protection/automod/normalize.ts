/** Lookalike letters from other scripts, folded to Latin on both the word list and the message. */
const LOOKALIKES: Readonly<Record<string, string>> = {
  а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', ո: 'n', ս: 'u',
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ı: 'i', ɡ: 'g', ø: 'o', ł: 'l', đ: 'd', ß: 'ss',
};
const LEET: Readonly<Record<string, string>> = { 0: 'o', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '€': 'e', '+': 't' };
/** Characters that may stand for i or l. */
const AMBIGUOUS = /[1!|]/g;
const INVISIBLE = /[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\uffa0\ufe00-\ufe0f]/gu;

/** NFKC, lower case, no invisible characters, no Latin accents, lookalikes folded. Other scripts keep their marks. */
export function normalizeText(text: string): string {
  return text.normalize('NFKC').replace(INVISIBLE, '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f\u0488\u0489]/g, '').normalize('NFC')
    .replace(/[^\x00-\x7f]/g, (c) => LOOKALIKES[c] ?? c);
}

/** Possible readings of a leet-spelled token. Prices ("$455") and model numbers ("a55") are not leet. */
export function unleet(token: string): string[] {
  const hasLetter = /\p{L}/u.test(token);
  if (!hasLetter && /\d/.test(token)) return [];
  if (/^\p{L}\d+$/u.test(token)) return [];
  const folded = token.replace(/[03-57-9@$€+]/g, (c) => LEET[c] ?? c);
  return [...new Set([folded.replace(AMBIGUOUS, 'i'), folded.replace(AMBIGUOUS, 'l')])];
}

export interface Tokens {
  /** Each word in order, with every reading of it. */
  words: string[][];
  /** Words rebuilt from split spellings such as "f.u.c.k" or "f u c k". */
  joined: string[];
}

const NOT_WORD = /[^\p{L}\p{M}\p{N}]+/u;
const NOT_LEET_WORD = /[^\p{L}\p{M}\p{N}@$€+!|]+/u;
const EDGE = /^[!|+.,?]+|[!|+.,?]+$/g;
const split = (text: string, by: RegExp) => text.split(by).filter(Boolean);

export function tokenizeText(input: string): Tokens {
  const words: string[][] = [];
  const joined: string[] = [];
  let run: string[] = [];
  const endRun = () => { if (run.length >= 3) joined.push(run.join('')); run = []; };
  for (const chunk of normalizeText(input).replaceAll('||', '*').split(/\s+/)) {
    if (!chunk) continue;
    const plain = split(chunk, NOT_WORD);
    const leet = split(chunk, NOT_LEET_WORD).map((w) => w.replace(EDGE, '')).filter(Boolean);
    if (plain.length === leet.length) plain.forEach((word, i) => words.push([...new Set([word, ...unleet(leet[i]!)])]));
    else words.push(...plain.map((word) => [...new Set([word, ...unleet(word)])]), ...leet.map(unleet).filter((r) => r.length));
    if (plain.length > 1 && !/['’`]\p{L}/u.test(chunk)) joined.push(...unleetOrPlain(plain.join('')));
    if (plain.length && plain.every((word) => [...word].length === 1)) run.push(...plain); else if (plain.length) endRun();
  }
  endRun();
  return { words, joined: joined.flatMap(unleetOrPlain) };
}
const unleetOrPlain = (word: string) => [...new Set([word, ...unleet(word)])];
