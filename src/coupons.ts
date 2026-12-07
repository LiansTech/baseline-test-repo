import { ValidationError } from './errors.ts';
import { formatCents, percentOf, type Cents } from './money.ts';

interface Coupon {
  /** The smallest subtotal the coupon applies to. */
  minimumSubtotalCents: Cents;
  discount: (subtotalCents: Cents) => Cents;
}

/** The coupons on offer, keyed by their upper-case code. Fixed in code for now. */
const COUPONS: ReadonlyMap<string, Coupon> = new Map([
  ['SAVE10', { minimumSubtotalCents: 0, discount: (subtotal) => percentOf(subtotal, 1000) }],
  ['FIVEOFF', { minimumSubtotalCents: 2000, discount: () => 500 }],
]);

export interface Redemption {
  /** The code as stored: upper case. */
  code: string;
  discountCents: Cents;
}

/**
 * What coupon `code` takes off `subtotalCents`. Codes match regardless of case.
 * Throws `ValidationError` for an unknown code or a subtotal under the coupon's minimum.
 */
export function redeem(code: string, subtotalCents: Cents): Redemption {
  const normalized = code.trim().toUpperCase();
  const coupon = COUPONS.get(normalized);
  if (!coupon) throw new ValidationError(`unknown coupon code ${JSON.stringify(code)}`);
  if (subtotalCents < coupon.minimumSubtotalCents) {
    throw new ValidationError(
      `coupon ${normalized} needs a subtotal of at least ${formatCents(coupon.minimumSubtotalCents)}`,
    );
  }
  return {
    code: normalized,
    discountCents: Math.min(coupon.discount(subtotalCents), subtotalCents),
  };
}
