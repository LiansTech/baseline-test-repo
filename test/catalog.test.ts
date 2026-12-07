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
});
