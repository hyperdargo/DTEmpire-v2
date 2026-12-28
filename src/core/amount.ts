/** Parses a money amount. Accepts 1000, 1,000, 5k, 2.5m, all, half. Integers only; null if invalid. */
export function parseAmount(input: string, balance: number): number | null {
  const text = input.trim().toLowerCase().replaceAll(',', '');
  if (text === 'all' || text === 'max') return balance > 0 ? balance : null;
  if (text === 'half') return balance > 1 ? Math.floor(balance / 2) : null;
  const match = /^(\d{1,16})(?:\.(\d{1,3}))?([kmb])?$/.exec(text);
  if (!match) return null;
  const [, whole, fraction = '', suffix] = match;
  if (fraction && !suffix) return null;
  const digits = suffix ? { k: 3, m: 6, b: 9 }[suffix as 'k' | 'm' | 'b'] : 0;
  const value = Number(BigInt(whole! + fraction.padEnd(digits, '0').slice(0, digits)));
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}
