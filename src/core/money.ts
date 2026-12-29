/** A decimal string, never a floating-point number: 0.1 + 0.2 must be 0.3. */
export type Money = { amount: string; currency: string };

const PLACES = 4;

/** Whole ten-thousandths, for adding and comparing. Throws for anything that is not a plain amount. */
export function units(amount: string): bigint {
  const found = /^(\d+)(?:\.(\d{1,4}))?$/.exec(amount);
  if (!found) throw new Error("Not an amount of money");
  return BigInt(found[1] + (found[2] ?? "").padEnd(PLACES, "0"));
}
const amountOf = (u: bigint) => { const s = String(u).padStart(PLACES + 1, "0"); return `${s.slice(0, -PLACES)}.${s.slice(-PLACES)}`; };

/** Throws when the currencies differ, because adding those would be meaningless. */
export function add(currency: string, items: Money[]): Money {
  if (items.some((m) => m.currency !== currency)) throw new Error("Different currencies");
  return money(amountOf(items.reduce((sum, m) => sum + units(m.amount), BigInt(0))), currency);
}

/** The usual way to write it: 18.4 EUR becomes 18.40 EUR, and yen have no decimals. */
export function money(amount: string, currency: string): Money {
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const [whole, part] = amountOf(units(amount)).split("."), rest = part.slice(digits).replace(/0+$/, "");
  const decimals = part.slice(0, digits) + rest;
  return { amount: decimals ? `${whole}.${decimals}` : whole, currency };
}
export const show = (m: Money) => `${m.amount} ${m.currency}`;
export const same = (a: Money, b: Money) => a.currency === b.currency && units(a.amount) === units(b.amount);
export const isZero = (m: Money) => units(m.amount) === BigInt(0);
