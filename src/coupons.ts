import { ValidationError } from './errors.ts';
import { formatCents, percentOf, type Cents } from './money.ts';

export interface Coupon {
  /** Upper case, as stored on an order. */
  code: string;
  /** The smallest subtotal the coupon applies to. */
  minimumSubtotalCents: Cents;
  /** What the coupon takes off `subtotalCents`, before any cap. */
  discount: (subtotalCents: Cents) => Cents;
}

/** The coupons on offer. Fixed in code for now. */
const COUPONS = new Map<string, Coupon>(
  [
    {
      code: 'SAVE10',
      minimumSubtotalCents: 0,
      discount: (subtotalCents: Cents) => percentOf(subtotalCents, 1000),
    },
    {
      code: 'FIVEOFF',
      minimumSubtotalCents: 2000,
      discount: () => 500,
    },
  ].map((coupon) => [coupon.code, coupon]),
);

/** The coupon for `code`, matched without regard to case. Throws for an unknown code. */
export function findCoupon(code: string): Coupon {
  const coupon = COUPONS.get(code.trim().toUpperCase());
  if (!coupon) throw new ValidationError(`unknown coupon code ${JSON.stringify(code)}`);
  return coupon;
}

/** What `coupon` takes off `subtotalCents`. Throws when the subtotal is below its minimum. */
export function couponDiscount(coupon: Coupon, subtotalCents: Cents): Cents {
  if (subtotalCents < coupon.minimumSubtotalCents) {
    const minimum = formatCents(coupon.minimumSubtotalCents);
    throw new ValidationError(`coupon ${coupon.code} needs a subtotal of at least ${minimum}`);
  }
  return Math.min(coupon.discount(subtotalCents), subtotalCents);
}
