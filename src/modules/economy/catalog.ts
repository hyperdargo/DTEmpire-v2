/** Prices, rates and names carried over unchanged from the old bot. */
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const PROPERTY_TYPES = ['house', 'shop', 'land', 'business'] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];
export interface Property { id: string; name: string; type: PropertyType; price: number; daily: number; note: string; landSlots: number }

const house = (id: string, name: string, price: number, daily: number, slots: number): Property => ({ id, name, type: 'house', price, daily, note: `${slots} slot${slots === 1 ? '' : 's'}`, landSlots: 0 });
const shop = (id: string, name: string, price: number, daily: number, kind: string): Property => ({ id, name, type: 'shop', price, daily, note: kind, landSlots: 0 });
const land = (id: string, name: string, price: number, landSlots: number): Property => ({ id, name, type: 'land', price, daily: 0, note: `room for ${landSlots} house${landSlots === 1 ? '' : 's'}`, landSlots });
const business = (id: string, name: string, price: number, daily: number, staff: number): Property => ({ id, name, type: 'business', price, daily, note: `${staff} employees`, landSlots: 0 });

export const PROPERTIES: readonly Property[] = [
  house('small_house', 'Small House', 50_000, 500, 1),
  house('medium_house', 'Medium House', 150_000, 1_500, 2),
  house('large_house', 'Large House', 300_000, 3_000, 3),
  house('mansion', 'Mansion', 1_000_000, 10_000, 5),
  shop('small_shop', 'Small Shop', 75_000, 750, 'retail'),
  shop('medium_shop', 'Medium Shop', 200_000, 2_000, 'retail'),
  shop('large_shop', 'Large Shop', 500_000, 5_000, 'retail'),
  shop('mall', 'Shopping Mall', 2_000_000, 20_000, 'commercial'),
  land('small_land', 'Small Land Plot', 100_000, 1),
  land('medium_land', 'Medium Land Plot', 300_000, 3),
  land('large_land', 'Large Land Plot', 750_000, 5),
  land('estate', 'Estate', 2_000_000, 10),
  business('cafe', 'Coffee Shop', 500_000, 5_000, 3),
  business('restaurant', 'Restaurant', 1_000_000, 10_000, 5),
  business('hotel', 'Hotel', 3_000_000, 30_000, 10),
  business('factory', 'Factory', 5_000_000, 50_000, 20),
];
export const propertyById = (id: string): Property | undefined => PROPERTIES.find((p) => p.id === id);

export interface JobInfo { id: string; name: string; salary: number; level: number; xpRequired: number }
const job = (id: string, name: string, salary: number, level: number, xpRequired: number): JobInfo => ({ id, name, salary, level, xpRequired });
export const JOBS: readonly JobInfo[] = [
  job('intern', 'Intern', 5_000, 1, 0),
  job('associate', 'Associate', 25_000, 3, 300),
  job('specialist', 'Specialist', 75_000, 5, 1_000),
  job('coordinator', 'Coordinator', 150_000, 7, 2_100),
  job('manager', 'Manager', 300_000, 9, 3_600),
  job('director', 'Director', 500_000, 11, 5_500),
  job('vp', 'Vice President', 750_000, 13, 7_800),
  job('senior_vp', 'Senior Vice President', 1_000_000, 15, 10_500),
  job('president', 'President', 1_250_000, 17, 13_500),
  job('cfo', 'Chief Financial Officer', 1_500_000, 19, 16_500),
  job('ceo', 'Chief Executive Officer (CEO)', 1_700_000, 21, 20_000),
];
export const jobById = (id: string | null): JobInfo | undefined => JOBS.find((j) => j.id === id);

export const START_WALLET = 100;
/** Per wallet and per bank account. Keeps every sum the bot computes inside exact integer range. */
export const MAX_BALANCE = 1_000_000_000_000_000;

/** Rates in basis points (1/100 of a percent), so all money maths stays in integers. */
export const TAX_BPS = { job: 1_000, property: 800, gambling: 1_500, trading: 500, lottery: 2_000 } as const;
export const BANK_BPS_PER_DAY = 100;
export const FD_BPS_PER_DAY = 300;
export const FD_MAX_DAYS = 365;
export const BANK_MAX_ACCRUAL_DAYS = 30;
export const LOAN_BPS_PER_MONTH = 500;
export const LOAN_MAX_BPS = 8_000;
export const LOAN_MONTH = 30 * DAY;
export const LOAN_DEFAULT_DAYS = 7;
export const LOAN_GARNISH_BPS = 2_000;
export const FEE_THRESHOLD = 50_000;
export const FEE_BPS = 200;

export const WORK_COOLDOWN = 8 * HOUR;
export const WORK_XP = 10;
export const WORK_MAX_BONUS = 1_500_000;
export const APPRECIATION_BPS_PER_DAY = 10;
export const APPRECIATION_MAX_BPS = 5_000;

export const STEAL_COOLDOWN = HOUR;
export const STEAL_MIN_WALLET = 10_000;
export const STEAL_MIN_TARGET = 100;

export const TICKET_PRICE = 1_000;
export const AUTO_TICKET_PRICE = 2_000;
export const MAX_TICKETS = 5;
export const LOTTERY_BASE = 100_000;
export const LOTTERY_ROLLOVER_STEP = 10_000;
export const LOTTERY_DELAY = 10 * MINUTE;
export const LOTTERY_NUMBERS = 100;

export const TAX_THRESHOLD = 500_000;
export const TAX_THRESHOLD_STEP = 500_000;
export const TAX_PAY_MIN = 100;
