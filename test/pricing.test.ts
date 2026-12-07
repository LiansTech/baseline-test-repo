import { describe, expect, it } from 'vitest';
import { redeemCoupon } from '../src/coupons.ts';
import { ValidationError } from '../src/errors.ts';
import { totals } from '../src/pricing.ts';

describe('totals', () => {
  it('charges tax on the subtotal when there is no discount', () => {
    expect(totals([{ lineCents: 2000 }, { lineCents: 250 }], 810)).toEqual({
      subtotalCents: 2250,
      discountCents: 0,
      taxCents: 182,
      totalCents: 2432,
    });
  });

  it('charges tax on the subtotal minus the discount', () => {
    expect(totals([{ lineCents: 2250 }], 810, 225)).toEqual({
      subtotalCents: 2250,
      discountCents: 225,
      taxCents: 164,
      totalCents: 2189,
    });
  });

  it('never takes off more than the subtotal', () => {
    expect(totals([{ lineCents: 300 }], 810, 500)).toEqual({
      subtotalCents: 300,
      discountCents: 300,
      taxCents: 0,
      totalCents: 0,
    });
  });

  it('rejects a discount that is not whole, non-negative cents', () => {
    expect(() => totals([{ lineCents: 300 }], 810, -1)).toThrow(ValidationError);
    expect(() => totals([{ lineCents: 300 }], 810, 1.5)).toThrow(ValidationError);
  });
});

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
