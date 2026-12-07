import { percentOf, type Cents } from './money.ts';

export interface Totals {
  subtotalCents: Cents;
  /** Taken off the subtotal before tax; never more than the subtotal. */
  discountCents: Cents;
  taxCents: Cents;
  totalCents: Cents;
}

/**
 * An order's totals. The discount comes off the subtotal first (capped at the
 * subtotal), then tax is charged once, on what is left, at `taxRateBasisPoints`.
 */
export function totals(
  lines: Array<{ lineCents: Cents }>,
  taxRateBasisPoints: number,
  discountCents: Cents = 0,
): Totals {
  const subtotalCents = lines.reduce((sum, line) => sum + line.lineCents, 0);
  const discount = Math.min(Math.max(0, discountCents), subtotalCents);
  const taxableCents = subtotalCents - discount;
  const taxCents = percentOf(taxableCents, taxRateBasisPoints);
  return {
    subtotalCents,
    discountCents: discount,
    taxCents,
    totalCents: taxableCents + taxCents,
  };
}
