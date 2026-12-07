import { ValidationError } from './errors.ts';

/** Money is kept as whole cents, so sums never drift. */
export type Cents = number;

/** Throws unless `value` is a whole, non-negative number of cents. */
export function assertPrice(value: unknown, label = 'price'): Cents {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new ValidationError(`${label} must be a whole, non-negative number of cents`);
  }
  return value;
}

/** `1234` becomes `$12.34`, `-50` becomes `-$0.50`. */
export function formatCents(cents: Cents): string {
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const dollars = Math.trunc(absolute / 100);
  const rest = (absolute % 100).toString().padStart(2, '0');
  return `${sign}$${dollars}.${rest}`;
}

/** `rateBasisPoints` of `cents`, rounded to the nearest cent (810 bp is 8.1%). */
export function percentOf(cents: Cents, rateBasisPoints: number): Cents {
  return Math.round((cents * rateBasisPoints) / 10_000);
}
