import { describe, expect, it } from 'vitest';
import { totals } from '../src/pricing.ts';

const lines = [{ lineCents: 2000 }, { lineCents: 250 }];

describe('totals', () => {
  it('charges tax on the subtotal when there is no discount', () => {
    expect(totals(lines, 810)).toEqual({
      subtotalCents: 2250,
      discountCents: 0,
      taxCents: 182,
      totalCents: 2432,
    });
  });

  it('charges tax on the subtotal minus the discount', () => {
    expect(totals(lines, 810, 225)).toEqual({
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

  it('treats a negative discount as none', () => {
    expect(totals(lines, 810, -100)).toEqual(totals(lines, 810));
  });
});
