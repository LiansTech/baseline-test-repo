import { percentOf, type Cents } from './money.ts';

export interface Totals {
  subtotalCents: Cents;
  taxCents: Cents;
  totalCents: Cents;
}

/** An order's totals: tax is charged once, on the subtotal, at `taxRateBasisPoints`. */
export function totals(lines: Array<{ lineCents: Cents }>, taxRateBasisPoints: number): Totals {
  const subtotalCents = lines.reduce((sum, line) => sum + line.lineCents, 0);
  const taxCents = percentOf(subtotalCents, taxRateBasisPoints);
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}
