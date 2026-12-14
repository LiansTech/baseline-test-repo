import { describe, expect, it } from 'vitest';
import { Catalog } from '../src/catalog.ts';
import { ConflictError, NotFoundError, ValidationError } from '../src/errors.ts';

const apple = { sku: 'A', name: 'Apple', priceCents: 1000, active: true };

describe('Catalog edge cases', () => {
  it('rejects an empty or blank SKU', () => {
    const catalog = new Catalog();
    expect(() => catalog.add({ ...apple, sku: '' })).toThrow(ValidationError);
    expect(() => catalog.add({ ...apple, sku: '   ' })).toThrow(ValidationError);
  });

  it('accepts a zero price but rejects fractional or NaN prices', () => {
    const catalog = new Catalog();
    expect(catalog.add({ ...apple, priceCents: 0 }).priceCents).toBe(0);
    expect(catalog.get('A').priceCents).toBe(0);
    expect(() => catalog.add({ ...apple, sku: 'B', priceCents: 1.5 })).toThrow(ValidationError);
    expect(() => catalog.add({ ...apple, sku: 'C', priceCents: NaN })).toThrow(ValidationError);
  });

  it('refuses the same SKU twice in the constructor', () => {
    expect(() => new Catalog([apple, apple])).toThrow(ConflictError);
  });

  it('stores a copy on add and returns a separate copy', () => {
    const catalog = new Catalog();
    const input = { ...apple };
    const returned = catalog.add(input);
    input.priceCents = 1;
    input.name = 'Changed';
    returned.priceCents = 2;
    returned.active = false;
    expect(catalog.get('A')).toEqual(apple);
  });

  it('list() returns copies', () => {
    const catalog = new Catalog([{ ...apple }]);
    const [listed] = catalog.list();
    listed!.priceCents = 1;
    listed!.active = false;
    expect(catalog.get('A')).toEqual(apple);
  });

  it('throws NotFoundError for setPrice and deactivate on an unknown SKU', () => {
    const catalog = new Catalog([apple]);
    expect(() => catalog.setPrice('nope', 100)).toThrow(NotFoundError);
    expect(() => catalog.deactivate('nope')).toThrow(NotFoundError);
  });

  it('keeps a deactivated product reachable but out of list()', () => {
    const banana = { sku: 'B', name: 'Banana', priceCents: 500, active: true };
    const catalog = new Catalog([apple, banana]);
    catalog.deactivate('A');
    expect(catalog.get('A')).toEqual({ ...apple, active: false });
    expect(catalog.find('A')).toEqual({ ...apple, active: false });
    expect(catalog.list().map((p) => p.sku)).toEqual(['B']);
    expect(catalog.setPrice('A', 750)).toEqual({ ...apple, priceCents: 750, active: false });
    expect(catalog.get('A').priceCents).toBe(750);
    expect(catalog.deactivate('A').active).toBe(false);
    expect(catalog.get('A').active).toBe(false);
  });
});
