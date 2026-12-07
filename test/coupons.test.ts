import { describe, expect, it } from 'vitest';
import { redeemCoupon } from '../src/coupons.ts';
import { ValidationError } from '../src/errors.ts';

describe('redeemCoupon', () => {
  it('takes 10% off with SAVE10, rounded to the nearest cent', () => {
    expect(redeemCoupon('SAVE10', 2250)).toEqual({ code: 'SAVE10', discountCents: 225 });
    expect(redeemCoupon('SAVE10', 1995)).toEqual({ code: 'SAVE10', discountCents: 200 });
    expect(redeemCoupon('SAVE10', 1994)).toEqual({ code: 'SAVE10', discountCents: 199 });
  });

  it('takes 500 cents off with FIVEOFF from a 2000 cent subtotal up', () => {
    expect(redeemCoupon('FIVEOFF', 2000)).toEqual({ code: 'FIVEOFF', discountCents: 500 });
    expect(redeemCoupon('FIVEOFF', 9999)).toEqual({ code: 'FIVEOFF', discountCents: 500 });
    expect(() => redeemCoupon('FIVEOFF', 1999)).toThrow(ValidationError);
  });

  it('matches codes regardless of case and stores them in upper case', () => {
    expect(redeemCoupon('save10', 1000).code).toBe('SAVE10');
    expect(redeemCoupon(' FiveOff ', 2000).code).toBe('FIVEOFF');
  });

  it('rejects unknown codes', () => {
    for (const bad of ['', 'SAVE20', 'constructor', '__proto__', 'toString']) {
      expect(() => redeemCoupon(bad, 5000)).toThrow(ValidationError);
    }
  });
});
