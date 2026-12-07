import { ValidationError } from './errors.ts';
import { percentOf, type Cents } from './money.ts';

/** The discount a coupon gives on `subtotalCents`; throws `ValidationError` if it doesn't apply. */
type Discount = (code: string, subtotalCents: Cents) => Cents;

const FIVEOFF_MINIMUM_CENTS = 2000;

/** The coupons on offer, by upper-case code. Fixed in code for now. */
const COUPONS = new Map<string, Discount>([
  ['SAVE10', (_code, subtotalCents) => percentOf(subtotalCents, 1000)],
  [
    'FIVEOFF',
    (code, subtotalCents) => {
      if (subtotalCents < FIVEOFF_MINIMUM_CENTS) {
        throw new ValidationError(
          `coupon ${code} needs a subtotal of at least ${FIVEOFF_MINIMUM_CENTS} cents`,
        );
      }
      return 500;
    },
  ],
]);

export interface AppliedCoupon {
  /** The code as stored: upper case. */
  code: string;
  discountCents: Cents;
}

/** Looks `code` up, ignoring case and surrounding spaces, and works out its discount. */
export function redeemCoupon(code: string, subtotalCents: Cents): AppliedCoupon {
  const normalized = code.trim().toUpperCase();
  const discount = COUPONS.get(normalized);
  if (!discount) throw new ValidationError(`unknown coupon code ${JSON.stringify(code)}`);
  return { code: normalized, discountCents: discount(normalized, subtotalCents) };
}
