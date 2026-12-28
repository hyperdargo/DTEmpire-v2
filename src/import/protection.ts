import { isUsableWord } from '../modules/protection/automod/wordMatcher.js';
import { MAX_WORDS, automodSettings } from '../modules/protection/settings.js';
import { tidyWord } from '../modules/protection/storage.js';
import type { ImportContext } from './context.js';
import { BAD_ID, KEPT, skip } from './report.js';
import { bool, id, isRec, list, rec } from './values.js';

const MAX_GLOBAL = 2_000;
const usable = (word: string): boolean => word.length <= 60 && isUsableWord(word);
/** Same words in v3 spelling, without repeats. */
const tidyAll = (words: readonly unknown[]): string[] => [...new Set(words.filter((w): w is string => typeof w === 'string').map(tidyWord))].filter(Boolean);

function importGlobalWords(ctx: ImportContext): ReadonlySet<string> {
  const lists = rec(ctx.source.words.default);
  const raw = Array.isArray(ctx.source.words.default) ? ctx.source.words.default : Object.values(lists).flatMap(list);
  const words = tidyAll(raw);
  const has = ctx.db.prepare('SELECT 1 FROM protection_global_words WHERE word = ?');
  const add = ctx.db.prepare('INSERT INTO protection_global_words (word, created_at) VALUES (?, ?)');
  let room = MAX_GLOBAL - (ctx.db.prepare('SELECT COUNT(*) AS n FROM protection_global_words').get() as { n: number }).n;
  for (const word of words) {
    const out = !usable(word) ? skip('v3 can\'t match this word (too short, too long or no letters)') : has.get(word) ? skip(KEPT) : room <= 0 ? skip('the v3 word list is full') : undefined;
    if (!out) { add.run(word, ctx.now); room--; }
    ctx.report.count('global bad words', out, word);
  }
  return new Set(words);
}

function importServerWords(ctx: ImportContext, global: ReadonlySet<string>): void {
  ctx.each('server word lists', Object.entries(ctx.source.words).filter(([key]) => key !== 'default'), (key, r) => {
    const guildId = id(key);
    if (!guildId) return skip(BAD_ID);
    const words = tidyAll(list(r.words));
    const own = new Set(words);
    // v2 copied the global list into every server. If it is still complete, v3's shared list does the same job.
    const shared = global.size > 0 && [...global].every((w) => own.has(w));
    const kept = (shared ? words.filter((w) => !global.has(w)) : words).filter((w) => {
      if (usable(w)) return true;
      ctx.report.notImported('server bad words that v3 can\'t match', `${guildId}: ${w}`);
      return false;
    });
    if (kept.length > MAX_WORDS) ctx.report.notImported(`server bad words above the limit of ${MAX_WORDS}`, guildId, kept.length - MAX_WORDS);
    // As in v2, a server without words has nothing to filter.
    const on = r.enabled !== false && words.length > 0;
    ctx.set(guildId, automodSettings, { wordsEnabled: on, words: kept.slice(0, MAX_WORDS), useGlobalWords: shared });
    if (on) ctx.report.review('Bad word filter stays on. v3 matches whole words, v2 also matched inside words: add word* or *word* where that is wanted', guildId);
    return undefined;
  });
}

function importLinkRules(ctx: ImportContext): void {
  ctx.each('link rules', Object.entries(ctx.source.links), (key, r) => {
    const guildId = id(key);
    if (!guildId) return skip(BAD_ID);
    const channels = [...new Set(list(r.channels).map(id).filter((c) => c !== null))];
    const dropped = list(r.channels).length - channels.length;
    ctx.report.notImported('allowed link channels that are repeated or no valid id', guildId, dropped);
    if (channels.length > 100) ctx.report.notImported('allowed link channels above the limit of 100', guildId, channels.length - 100);
    ctx.set(guildId, automodSettings, { linksEnabled: r.enabled !== false, linkChannels: channels.slice(0, 100) });
    const roles = list(r.exemptRoles).map(id).filter((c) => c !== null);
    const rawWords = ctx.source.words[guildId];
    if (roles.length && isRec(rawWords) && bool(rawWords.enabled) !== false) {
      // An exempt role in v3 skips every automod rule, so this would also lift the word filter.
      ctx.report.review('Roles that could post links in v2. Not imported, because in v3 they would also escape the word filter', `${guildId}: ${roles.join(' ')}`);
      ctx.report.notImported('roles exempt from the link rule', guildId, roles.length);
    } else if (roles.length) ctx.set(guildId, automodSettings, { exemptRoles: [...new Set(roles)].slice(0, 50) });
    ctx.report.notImported('members exempt from the link rule (v3 exempts roles, not members)', guildId, list(r.exemptUsers).length);
    return undefined;
  });
}

export function importProtection(ctx: ImportContext): void {
  importServerWords(ctx, importGlobalWords(ctx));
  importLinkRules(ctx);
}
