import { describe, expect, it } from 'vitest';
import { ValidationError } from '../src/errors.ts';
import { parsePriceUpdates } from '../src/price-input.ts';

describe('parsePriceUpdates', () => {
  it('returns the updates it was given', () => {
    expect(parsePriceUpdates([{ sku: 'A', priceCents: 150 }])).toEqual([
      { sku: 'A', priceCents: 150 },
    ]);
  });

  it.each([
    ['a string', '1'],
    ['missing', undefined],
    ['null', null],
    ['negative', -1],
    ['fractional', 1.5],
  ])('rejects a price that is %s', (_label, priceCents) => {
    expect(() => parsePriceUpdates([{ sku: 'A', priceCents }])).toThrow(ValidationError);
  });

  it('names the offending item', () => {
    expect(() =>
      parsePriceUpdates([{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: '1' }]),
    ).toThrow(/item 1 price/);
  });
});
