import { DAY, FD_MAX_DAYS, LOAN_BPS_PER_MONTH, LOAN_DEFAULT_DAYS, LOAN_MONTH, MAX_BALANCE, START_WALLET, jobById, propertyById } from '../modules/economy/catalog.js';
import type { ImportContext } from './context.js';
import { BAD_ID, DUPLICATE, KEPT, skip, type Measure, type Skip } from './report.js';
import { entries, int, isRec, list, moment, num, owner, past, rec, text, type Owner, type Rec } from './values.js';

const keyOf = (o: Owner): string => `${o.guildId}/${o.userId}`;
const TABLES: readonly { table: string; sums: readonly (readonly [Measure, string])[] }[] = [
  { table: 'economy_properties', sums: [['property value', 'value']] },
  { table: 'economy_deposits', sums: [['deposits', 'amount']] },
  { table: 'economy_loans', sums: [['loan principal', 'principal'], ['loan repaid', 'repaid']] },
  { table: 'economy_accounts', sums: [['wallet', 'wallet'], ['bank', 'bank']] },
];

interface Old { wallet: number; bank: number }

/** One person's money, properties, deposits and loan move together or not at all: mixing old and new would create money. */
class People {
  private readonly present = new Set<string>();
  private readonly done = new Set<string>();
  readonly jobs: ReadonlyMap<string, Rec>;
  readonly rents: ReadonlyMap<string, unknown>;

  constructor(private readonly ctx: ImportContext) {
    for (const { table } of TABLES) {
      for (const row of ctx.db.prepare(`SELECT DISTINCT guild_id, user_id FROM ${table}`).all() as { guild_id: string; user_id: string }[]) this.present.add(`${row.guild_id}/${row.user_id}`);
    }
    const { database } = ctx.source;
    this.jobs = byOwner(entries(database.jobs));
    this.rents = new Map([...byOwner(entries(database.properties))].map(([k, r]) => [k, r.last_rent_collection]));
  }

  isDone(who: Owner): boolean { return this.done.has(keyOf(who)); }

  /** Decides once per person. Returns a skip when v3 already knows them and --replace was not given. */
  open(who: Owner, r: Rec): Skip | undefined {
    const key = keyOf(who);
    if (this.done.has(key)) return skip(DUPLICATE);
    let old: Old = { wallet: 0, bank: 0 };
    if (this.present.has(key)) {
      if (!this.ctx.replace) return skip(KEPT);
      old = this.clear(who);
    }
    this.done.add(key);
    this.insert(who, r, old);
    return undefined;
  }

  /** For belongings of someone without a balance record; the old bot would have given them the start balance. */
  ensure(who: Owner): Skip | undefined {
    const key = keyOf(who);
    if (this.done.has(key)) return undefined;
    if (this.present.has(key)) return skip(KEPT);
    this.ctx.report.adjust('wallet', 'start balance for people who own something but had no balance record', BigInt(START_WALLET), key);
    this.done.add(key);
    this.insert(who, { wallet: START_WALLET, bank: 0 }, { wallet: 0, bank: 0 });
    return undefined;
  }

  private clear(who: Owner): Old {
    const old = this.ctx.db.prepare('SELECT wallet, bank FROM economy_accounts WHERE guild_id = ? AND user_id = ?').get(who.guildId, who.userId) as Old | undefined;
    for (const { table, sums } of TABLES) {
      for (const row of this.ctx.db.prepare(`SELECT * FROM ${table} WHERE guild_id = ? AND user_id = ?`).all(who.guildId, who.userId) as Record<string, number>[]) {
        for (const [measure, column] of sums) this.ctx.noteReplaced(measure, row[column] ?? 0);
      }
      this.ctx.db.prepare(`DELETE FROM ${table} WHERE guild_id = ? AND user_id = ?`).run(who.guildId, who.userId);
    }
    this.ctx.report.note('v3 economy data replaced by the old data', keyOf(who));
    return old ?? { wallet: 0, bank: 0 };
  }

  private insert(who: Owner, r: Rec, old: Old): void {
    const { ctx } = this;
    const sample = keyOf(who);
    const wallet = ctx.amount('wallet', r.wallet, MAX_BALANCE, sample);
    const bank = ctx.amount('bank', r.bank, MAX_BALANCE, sample);
    const job = this.jobs.get(sample) ?? {};
    ctx.db.prepare(`INSERT INTO economy_accounts (guild_id, user_id, wallet, bank, interest_base, interest_at, job, job_experience, last_work, daily_streak, last_daily, last_rent, reputation, experience, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      who.guildId, who.userId, wallet, bank, bank, ctx.now, this.jobOf(job, sample), int(job.experience), past(job.last_work, ctx.now, 0),
      int(r.daily_streak), past(r.last_daily, ctx.now, 0), past(this.rents.get(sample), ctx.now, 0), int(r.reputation, 0, Number.MIN_SAFE_INTEGER), int(r.experience), past(r.created_at, ctx.now),
    );
    // A replaced account keeps its v3 history, so the row holds the difference and the history still adds up.
    const detail = old.wallet || old.bank ? { source: 'v2', wallet, bank, replaced: old } : { source: 'v2' };
    ctx.db.prepare("INSERT INTO economy_ledger (guild_id, user_id, type, wallet_delta, bank_delta, detail, created_at) VALUES (?, ?, 'import', ?, ?, ?, ?)")
      .run(who.guildId, who.userId, wallet - old.wallet, bank - old.bank, JSON.stringify(detail), ctx.now);
  }

  private jobOf(job: Rec, sample: string): string | null {
    const name = text(job.job_type, 60);
    if (!name || name === 'unemployed') return null;
    if (jobById(name)) return name;
    this.ctx.report.review('Unknown job, imported as unemployed', `${sample}: ${name}`);
    return null;
  }
}

function byOwner(items: [string, unknown][]): Map<string, Rec> {
  const out = new Map<string, Rec>();
  for (const [key, value] of items) {
    const who = isRec(value) ? owner(key, value, 'user-guild') : null;
    if (who && !out.has(keyOf(who))) out.set(keyOf(who), value as Rec);
  }
  return out;
}

function importAccounts(ctx: ImportContext, people: People): void {
  ctx.each('economy accounts', entries(ctx.source.database.userEconomy), (key, r) => {
    const who = owner(key, r, 'user-guild');
    const out = who ? people.open(who, r) : skip(BAD_ID);
    if (out) { ctx.leaveOut('wallet', out.skip, r.wallet, key); ctx.leaveOut('bank', out.skip, r.bank, key); }
    if (!out && (list(r.items).length || list(r.achievements).length)) ctx.report.notImported('items and achievements (v3 has neither)', key);
    return out;
  });
}

function importJobs(ctx: ImportContext, people: People): void {
  const seen = new Set<string>();
  ctx.each('jobs', entries(ctx.source.database.jobs), (key, r) => {
    const who = owner(key, r, 'user-guild');
    if (!who) return skip(BAD_ID);
    if (seen.has(keyOf(who))) return skip(DUPLICATE);
    seen.add(keyOf(who));
    if ((r.job_type ?? 'unemployed') === 'unemployed' && !num(r.experience)) return skip('unemployed without experience, nothing to carry over');
    return people.ensure(who); // The job itself is written with the account.
  });
}

export const PROPERTY_LISTS = ['houses', 'shops', 'lands', 'businesses'] as const;
/** Every owned property as its own record. */
export function* ownedProperties(properties: unknown): Generator<[string, unknown, Rec]> {
  for (const [key, value] of entries(properties)) {
    for (const kind of PROPERTY_LISTS) for (const [i, item] of list(rec(value)[kind]).entries()) yield [`${key} ${kind}[${i}]`, item, rec(value)];
  }
}

function importProperties(ctx: ImportContext, people: People): void {
  const add = ctx.db.prepare('INSERT INTO economy_properties (guild_id, user_id, type, property_id, value, purchased_at) VALUES (?, ?, ?, ?, ?, ?)');
  const firstKey = new Map<string, string>();
  const items = [...ownedProperties(ctx.source.database.properties)];
  const parents = new Map(items.map(([key, , parent]) => [key, parent]));
  ctx.each('properties', items.map(([key, item]) => [key, item] as const), (key, r) => {
    const recordKey = key.slice(0, key.lastIndexOf(' '));
    const who = owner(recordKey, parents.get(key) ?? {}, 'user-guild');
    const info = propertyById(text(r.id, 60) ?? '');
    let out: Skip | undefined;
    if (!who) out = skip(BAD_ID);
    else if ((firstKey.get(keyOf(who)) ?? recordKey) !== recordKey) out = skip(DUPLICATE);
    else if (!info) { out = skip('unknown property'); ctx.report.review('Unknown property, not imported', `${key}: ${String(r.id).slice(0, 60)}`); }
    else out = people.ensure(who);
    if (out || !who || !info) { ctx.leaveOut('property value', out?.skip ?? BAD_ID, r.value, key); return out; }
    firstKey.set(keyOf(who), recordKey);
    const known = num(r.value) !== null;
    if (!known) ctx.report.adjust('property value', 'missing value set to the list price', BigInt(info.price), key);
    add.run(who.guildId, who.userId, info.type, info.id, known ? ctx.amount('property value', r.value, MAX_BALANCE, key) : info.price, past(r.purchased_at, ctx.now));
    return undefined;
  });
}

function importDeposits(ctx: ImportContext, people: People): void {
  const add = ctx.db.prepare('INSERT INTO economy_deposits (guild_id, user_id, amount, days, created_at, unlocks_at) VALUES (?, ?, ?, ?, ?, ?)');
  ctx.each('fixed deposits', entries(ctx.source.database.fixedDeposits), (key, r) => {
    const who = owner(key, r, 'user-guild');
    const out = !who ? skip(BAD_ID) : (num(r.amount) ?? 0) < 1 ? skip('no amount') : people.ensure(who);
    if (out || !who) { ctx.leaveOut('deposits', out?.skip ?? BAD_ID, r.amount, key); return out; }
    const created = past(r.created_at, ctx.now);
    if (!moment(r.created_at)) ctx.report.review('Fixed deposit without a start date, interest starts now', key);
    const locked = moment(r.locked_until);
    const days = int(r.days, locked ? Math.ceil((locked - created) / DAY) : 1, 1, FD_MAX_DAYS);
    add.run(who.guildId, who.userId, ctx.amount('deposits', r.amount, MAX_BALANCE, key), days, created, Math.min(locked ?? created + days * DAY, created + FD_MAX_DAYS * DAY));
    return undefined;
  });
}

function importLoans(ctx: ImportContext, people: People): void {
  const add = ctx.db.prepare('INSERT INTO economy_loans (guild_id, user_id, principal, repaid, taken_at) VALUES (?, ?, ?, ?, ?)');
  const seen = new Set<string>();
  const check = (who: Owner | null, r: Rec): Skip | undefined => {
    if (!who) return skip(BAD_ID);
    if (seen.has(keyOf(who))) return skip(DUPLICATE);
    const principal = Math.floor(num(r.amount) ?? 0);
    if (principal < 1) return skip('no open amount');
    const months = Math.floor((ctx.now - past(r.taken_at, ctx.now)) / LOAN_MONTH);
    if (Math.floor(num(r.repaid) ?? 0) >= principal * (1 + (LOAN_BPS_PER_MONTH / 10_000) * months)) return skip('already repaid');
    return people.ensure(who);
  };
  ctx.each('loans', entries(ctx.source.database.loans), (key, r) => {
    const who = owner(key, r, 'user-guild');
    const out = check(who, r);
    if (out || !who) { ctx.leaveOut('loan principal', out?.skip ?? BAD_ID, r.amount, key); ctx.leaveOut('loan repaid', out?.skip ?? BAD_ID, r.repaid, key); return out; }
    seen.add(keyOf(who));
    const taken = past(r.taken_at, ctx.now);
    add.run(who.guildId, who.userId, ctx.amount('loan principal', r.amount, MAX_BALANCE, key), ctx.amount('loan repaid', r.repaid ?? 0, MAX_BALANCE, key), taken);
    if (ctx.now - taken >= LOAN_DEFAULT_DAYS * DAY) ctx.report.review('Overdue loan: as in v2, the next property or loan command takes this person\'s properties', keyOf(who));
    return undefined;
  });
}

export function importEconomy(ctx: ImportContext): void {
  const people = new People(ctx);
  importAccounts(ctx, people);
  importJobs(ctx, people);
  importProperties(ctx, people);
  importDeposits(ctx, people);
  importLoans(ctx, people);
}
