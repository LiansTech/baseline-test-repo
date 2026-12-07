import { assertPrice, percentOf, type Cents } from './money.ts';

export interface Totals {
  subtotalCents: Cents;
  /** Taken off the subtotal before tax; never more than the subtotal. */
  discountCents: Cents;
  taxCents: Cents;
  totalCents: Cents;
}

/**
 * An order's totals. The discount comes off the subtotal (but never below zero), and tax is
 * charged once, on what is left, at `taxRateBasisPoints`.
 */
export function totals(
  lines: Array<{ lineCents: Cents }>,
  taxRateBasisPoints: number,
  discountCents: Cents = 0,
): Totals {
  assertPrice(discountCents, 'discount');
  const subtotalCents = lines.reduce((sum, line) => sum + line.lineCents, 0);
  const discount = Math.min(discountCents, subtotalCents);
  const taxable = subtotalCents - discount;
  const taxCents = percentOf(taxable, taxRateBasisPoints);
  return { subtotalCents, discountCents: discount, taxCents, totalCents: taxable + taxCents };
}
