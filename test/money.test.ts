import { describe, expect, it } from 'vitest';
import { ValidationError } from '../src/errors.ts';
import { assertPrice, formatCents, percentOf } from '../src/money.ts';

describe('formatCents', () => {
  it('formats whole and fractional dollars', () => {
    expect(formatCents(0)).toBe('$0.00');
    expect(formatCents(1)).toBe('$0.01');
    expect(formatCents(5)).toBe('$0.05');
    expect(formatCents(1234)).toBe('$12.34');
    expect(formatCents(250000)).toBe('$2500.00');
  });

  it('puts the minus sign in front of negative amounts', () => {
    expect(formatCents(-1)).toBe('-$0.01');
    expect(formatCents(-50)).toBe('-$0.50');
    expect(formatCents(-150)).toBe('-$1.50');
    expect(formatCents(-100000)).toBe('-$1000.00');
  });
});

describe('percentOf', () => {
  it('rounds to the nearest cent', () => {
    expect(percentOf(1000, 810)).toBe(81);
    expect(percentOf(1999, 810)).toBe(162);
    expect(percentOf(0, 810)).toBe(0);
  });
});

describe('assertPrice', () => {
  it('accepts whole, non-negative cents', () => {
    expect(assertPrice(0)).toBe(0);
    expect(assertPrice(1999)).toBe(1999);
  });

  it('rejects anything else', () => {
    for (const bad of [-1, 1.5, '100', null, Number.NaN]) {
      expect(() => assertPrice(bad)).toThrow(ValidationError);
    }
  });
});
