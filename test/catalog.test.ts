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
    const banana = { sku: 'B', name: 'Banana', priceCents: 250, active: true };

    it('changes every price and returns the products in input order', () => {
      const catalog = new Catalog([apple, banana]);
      const updated = catalog.setPrices([
        { sku: 'B', priceCents: 300 },
        { sku: 'A', priceCents: 0 },
      ]);
      expect(updated).toEqual([
        { ...banana, priceCents: 300 },
        { ...apple, priceCents: 0 },
      ]);
      expect(catalog.get('A').priceCents).toBe(0);
      expect(catalog.get('B').priceCents).toBe(300);
    });

    it.each([
      ['an unknown SKU', [{ sku: 'A', priceCents: 1 }, { sku: 'Z', priceCents: 1 }], NotFoundError],
      ['a fractional price', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: 1.5 }], ValidationError],
      ['a negative price', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: -1 }], ValidationError],
      ['the same SKU twice', [{ sku: 'A', priceCents: 1 }, { sku: 'A', priceCents: 2 }], ValidationError],
      ['an empty list', [], ValidationError],
    ])('refuses %s and changes nothing', (_name, updates, error) => {
      const catalog = new Catalog([apple, banana]);
      expect(() => catalog.setPrices(updates)).toThrow(error);
      expect(catalog.list()).toEqual([apple, banana]);
    });
  });
});
