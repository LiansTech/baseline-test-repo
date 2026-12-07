import { describe, expect, it } from 'vitest';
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
