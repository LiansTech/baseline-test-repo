import { describe, expect, it } from 'vitest';
import { Catalog } from '../src/catalog.ts';
import { ConflictError, NotFoundError, ValidationError } from '../src/errors.ts';

const apple = { sku: 'A', name: 'Apple', priceCents: 1000, active: true };

describe('Catalog', () => {
  it('adds and finds products', () => {
    const catalog = new Catalog([apple]);
    expect(catalog.get('A')).toEqual(apple);
    expect(catalog.find('Z')).toBeUndefined();
  });

  it('rejects a duplicate SKU', () => {
    const catalog = new Catalog([apple]);
    expect(() => catalog.add(apple)).toThrow(ConflictError);
  });

  it('rejects an empty name or a bad price', () => {
    const catalog = new Catalog();
    expect(() => catalog.add({ ...apple, name: ' ' })).toThrow(ValidationError);
    expect(() => catalog.add({ ...apple, priceCents: -5 })).toThrow(ValidationError);
  });

  it('throws NotFoundError for an unknown SKU', () => {
    expect(() => new Catalog().get('nope')).toThrow(NotFoundError);
  });

  it('lists active products by SKU unless asked for all', () => {
    const catalog = new Catalog([
      { ...apple, sku: 'Z' },
      apple,
      { ...apple, sku: 'M', active: false },
    ]);
    expect(catalog.list().map((p) => p.sku)).toEqual(['A', 'Z']);
    expect(catalog.list({ includeInactive: true }).map((p) => p.sku)).toEqual(['A', 'M', 'Z']);
  });

  it('hands out copies', () => {
    const catalog = new Catalog([apple]);
    catalog.get('A').priceCents = 1;
    expect(catalog.get('A').priceCents).toBe(1000);
  });

  it('changes a price and deactivates a product', () => {
    const catalog = new Catalog([apple]);
    expect(catalog.setPrice('A', 1200).priceCents).toBe(1200);
    expect(catalog.deactivate('A').active).toBe(false);
    expect(() => catalog.setPrice('A', 1.5)).toThrow(ValidationError);
  });

  describe('setPrices', () => {
    const fruit = () =>
      new Catalog([apple, { ...apple, sku: 'B', name: 'Banana', priceCents: 250 }]);

    it('changes every price and returns the products in the order given', () => {
      const catalog = fruit();
      const updated = catalog.setPrices([
        { sku: 'B', priceCents: 300 },
        { sku: 'A', priceCents: 0 },
      ]);
      expect(updated.map((p) => [p.sku, p.priceCents])).toEqual([
        ['B', 300],
        ['A', 0],
      ]);
      expect(catalog.get('A').priceCents).toBe(0);
      expect(catalog.get('B').priceCents).toBe(300);
    });

    it('hands out copies', () => {
      const catalog = fruit();
      const [a] = catalog.setPrices([{ sku: 'A', priceCents: 1100 }]);
      a!.priceCents = 1;
      expect(catalog.get('A').priceCents).toBe(1100);
    });

    it.each([
      ['an unknown SKU', [{ sku: 'A', priceCents: 1 }, { sku: 'Z', priceCents: 1 }], NotFoundError],
      ['a negative price', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: -1 }], ValidationError],
      ['a fractional price', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: 1.5 }], ValidationError],
      ['a price that is a string', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: '1' }], ValidationError],
      ['a missing price', [{ sku: 'A', priceCents: 1 }, { sku: 'B' }], ValidationError],
      ['a missing SKU', [{ sku: 'A', priceCents: 1 }, { priceCents: 1 }], ValidationError],
      ['an entry that is not an object', [{ sku: 'A', priceCents: 1 }, null], ValidationError],
      ['the same SKU twice', [{ sku: 'A', priceCents: 1 }, { sku: 'A', priceCents: 2 }], ValidationError],
      ['an empty list', [], ValidationError],
      ['a body that is not a list', { sku: 'A', priceCents: 1 }, ValidationError],
    ])('refuses %s and changes nothing', (_label, changes, error) => {
      const catalog = fruit();
      const before = catalog.list({ includeInactive: true });
      expect(() => catalog.setPrices(changes)).toThrow(error);
      expect(catalog.list({ includeInactive: true })).toEqual(before);
    });
  });
});
