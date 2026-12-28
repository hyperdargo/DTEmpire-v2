import { UserError } from '../../core/errors.js';
import { APPRECIATION_BPS_PER_DAY, APPRECIATION_MAX_BPS, DAY, TAX_BPS, propertyById, type Property, type PropertyType } from './catalog.js';
import { getLoan, rejectIfDefaulted } from './loan.js';
import { claimCooldown, move, share, tx, type Eco, type Who } from './store.js';
import { chargeTax } from './tax.js';

export interface Owned { id: number; value: number; purchased_at: number; info: Property }

export function listProperties(eco: Eco, who: Who, type?: PropertyType): Owned[] {
  const rows = eco.db.prepare('SELECT id, property_id, value, purchased_at FROM economy_properties WHERE guild_id = ? AND user_id = ? ORDER BY purchased_at, id')
    .all(who.guildId, who.userId) as (Omit<Owned, 'info'> & { property_id: string })[];
  return rows.flatMap(({ property_id, ...row }) => {
    const info = propertyById(property_id);
    return info && (!type || info.type === type) ? [{ ...row, info }] : [];
  });
}
export const dailyIncome = (owned: readonly Owned[]): number => owned.reduce((sum, p) => sum + p.info.daily, 0);

export function buyProperty(eco: Eco, who: Who, propertyId: string): Property {
  const info = propertyById(propertyId);
  if (!info) throw new UserError('There is no such property. Use `economy buy` to see the list.');
  rejectIfDefaulted(eco, who);
  return tx(eco, () => {
    if (info.type === 'house') {
      const room = listProperties(eco, who, 'land').reduce((sum, p) => sum + p.info.landSlots, 0);
      if (listProperties(eco, who, 'house').length >= room) throw new UserError('You have no land left for a house. Buy land first.');
    }
    move(eco, who, 'buy', -info.price, 0, { property: info.id });
    eco.db.prepare('INSERT INTO economy_properties (guild_id, user_id, type, property_id, value, purchased_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(who.guildId, who.userId, info.type, info.id, info.price, eco.now());
    return info;
  });
}

/** 0.1% per full day held, up to 50%. */
export function salePrice(owned: Pick<Owned, 'info' | 'purchased_at'>, now: number): { price: number; days: number } {
  const days = Math.max(0, Math.floor((now - owned.purchased_at) / DAY));
  return { days, price: owned.info.price + share(owned.info.price, Math.min(APPRECIATION_MAX_BPS, days * APPRECIATION_BPS_PER_DAY)) };
}

/** `index` counts from 0 within the type, as in the old bot. */
export function sellProperty(eco: Eco, who: Who, type: PropertyType, index: number): { info: Property; price: number; days: number } {
  rejectIfDefaulted(eco, who);
  return tx(eco, () => {
    const owned = listProperties(eco, who, type);
    if (!owned.length) throw new UserError(`You don't own any property of the type ${type}.`);
    const target = owned[index];
    if (!target) throw new UserError(`Choose a number from 0 to ${owned.length - 1}. \`economy properties\` shows them.`);
    if (getLoan(eco, who)) throw new UserError('Your properties are locked as collateral until your loan is repaid.');
    const { changes } = eco.db.prepare('DELETE FROM economy_properties WHERE id = ? AND guild_id = ? AND user_id = ?').run(target.id, who.guildId, who.userId);
    if (!changes) throw new UserError('That property was already sold.');
    const { price, days } = salePrice(target, eco.now());
    move(eco, who, 'sell', price, 0, { property: target.info.id, days });
    return { info: target.info, price, days };
  });
}

/** One day of income per 24 hours, from properties owned for at least a day. */
export function collectRent(eco: Eco, who: Who, taxed: boolean): { gross: number; tax: number; count: number } {
  rejectIfDefaulted(eco, who);
  return tx(eco, () => {
    const earning = listProperties(eco, who).filter((p) => p.info.daily > 0);
    if (!earning.length) throw new UserError('You own nothing that earns income yet.');
    const ready = earning.filter((p) => p.purchased_at <= eco.now() - DAY);
    if (!ready.length) throw new UserError('New properties earn their first income after 24 hours.');
    claimCooldown(eco, who, 'last_rent', DAY, 'collect income');
    const gross = dailyIncome(ready);
    move(eco, who, 'rent', gross, 0, { properties: ready.length });
    return { gross, tax: taxed ? chargeTax(eco, who, gross, TAX_BPS.property, 'rent') : 0, count: ready.length };
  });
}
