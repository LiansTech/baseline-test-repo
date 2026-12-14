import { describe, expect, it } from 'vitest';
import { totals } from '../src/pricing.ts';

const lines = (...cents: number[]) => cents.map((lineCents) => ({ lineCents }));

describe('totals', () => {
  it('is all zero with no lines', () => {
    expect(totals([], 810)).toEqual({ subtotalCents: 0, taxCents: 0, totalCents: 0 });
  });

  it('sums lines and adds tax on the subtotal', () => {
    expect(totals(lines(1000, 1250), 810)).toEqual({ subtotalCents: 2250, taxCents: 182, totalCents: 2432 });
  });

  it('charges tax once on the subtotal, not per line', () => {
    // per line: 3 × round(20.25) = 60; on the subtotal: round(60.75) = 61
    expect(totals(lines(250, 250, 250), 810)).toEqual({ subtotalCents: 750, taxCents: 61, totalCents: 811 });
  });

  it('rounds an exact half cent up', () => {
    expect(totals(lines(500), 810)).toEqual({ subtotalCents: 500, taxCents: 41, totalCents: 541 });
  });

  it('charges no tax at a zero rate', () => {
    expect(totals(lines(1000, 999), 0)).toEqual({ subtotalCents: 1999, taxCents: 0, totalCents: 1999 });
  });
});
