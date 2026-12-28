import { randomInt } from 'node:crypto';
import type { App } from '../../core/app.js';
import { coreSettings } from '../../core/coreSettings.js';
import { UserError } from '../../core/errors.js';
import type { Services } from '../../core/services.js';
import { formatNumber } from '../../core/text.js';
import { economySettings } from './settings.js';
import { account, ensureAccount, move, tx, type Eco, type Who } from './store.js';

const instances = new WeakMap<App, Eco>();

/** One money engine per App. Tests may pass a clock or fixed randomness before first use. */
export function ecoOf(app: App, overrides: Partial<Pick<Eco, 'now' | 'rand'>> = {}): Eco {
  const existing = instances.get(app);
  if (existing) return existing;
  const eco: Eco = { db: app.db, scheduler: app.scheduler, now: Date.now, rand: (max) => randomInt(max), ...overrides };
  instances.set(app, eco);
  return eco;
}

export const settingsOf = (app: App, guildId: string) => app.settings.get(guildId, economySettings);
export const symbolOf = (app: App, guildId: string): string => settingsOf(app, guildId).currencySymbol;

export type Money = (amount: number) => string;
export function moneyOf(app: App, guildId: string): Money {
  const symbol = symbolOf(app, guildId);
  return (amount) => `${amount < 0 ? '-' : ''}${symbol}${formatNumber(Math.abs(amount))}`;
}

export function assertGambling(app: App, guildId: string): void {
  if (!settingsOf(app, guildId).gambling) throw new UserError('Betting and the lottery are turned off in this server.');
}
export function assertStealing(app: App, guildId: string): void {
  if (!settingsOf(app, guildId).stealing) throw new UserError('Stealing is turned off in this server.');
}
export function economyEnabled(app: App, guildId: string): boolean {
  return !app.settings.get(guildId, coreSettings).disabledModules.includes('economy');
}

/** The old bot's "player level" is the chat level, now owned by the leveling module. */
export const playerLevel = (app: App, who: Who): number => Math.max(1, app.services.tryGet('leveling')?.get(who.guildId, who.userId).level ?? 1);

/** Service for other modules. Amounts must be positive whole numbers; anything else is a bug in the caller. */
export function createService(app: App): Services['economy'] {
  const eco = ecoOf(app);
  const check = (amount: number) => { if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Amount must be a positive whole number'); };
  return {
    balance: (guildId, userId) => { const { wallet, bank } = account(eco, { guildId, userId }); return { wallet, bank }; },
    credit: (guildId, userId, amount, reason) => { check(amount); move(eco, { guildId, userId }, 'service', amount, 0, { reason: reason.slice(0, 200) }); },
    debit: (guildId, userId, amount, reason) => {
      check(amount);
      return tx(eco, () => {
        const who = { guildId, userId };
        ensureAccount(eco, who);
        if (account(eco, who).wallet < amount) return false;
        move(eco, who, 'service', -amount, 0, { reason: reason.slice(0, 200) });
        return true;
      });
    },
  };
}
