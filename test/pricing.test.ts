import { describe, expect, it } from 'vitest';
import { couponDiscount, findCoupon } from '../src/coupons.ts';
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
});

describe('coupons', () => {
  it('finds codes without regard to case or surrounding spaces', () => {
    expect(findCoupon('SAVE10').code).toBe('SAVE10');
    expect(findCoupon('save10').code).toBe('SAVE10');
    expect(findCoupon(' FiveOff ').code).toBe('FIVEOFF');
  });

  it('refuses unknown codes', () => {
    for (const bad of ['', 'SAVE11', 'SAVE 10', 'constructor', '__proto__']) {
      expect(() => findCoupon(bad)).toThrow(ValidationError);
    }
  });

  it('SAVE10 takes 10% of the subtotal, rounded to the nearest cent', () => {
    const save10 = findCoupon('SAVE10');
    expect(couponDiscount(save10, 2250)).toBe(225);
    expect(couponDiscount(save10, 1255)).toBe(126);
    expect(couponDiscount(save10, 1254)).toBe(125);
    expect(couponDiscount(save10, 0)).toBe(0);
  });

  it('FIVEOFF takes 500 cents off a subtotal of at least 2000 cents', () => {
    const fiveOff = findCoupon('FIVEOFF');
    expect(couponDiscount(fiveOff, 2000)).toBe(500);
    expect(couponDiscount(fiveOff, 9999)).toBe(500);
    expect(() => couponDiscount(fiveOff, 1999)).toThrow(ValidationError);
    expect(() => couponDiscount(fiveOff, 1999)).toThrow(
      'coupon FIVEOFF needs a subtotal of at least 2000 cents',
    );
    expect(() => couponDiscount(fiveOff, 0)).toThrow(ValidationError);
  });
});
