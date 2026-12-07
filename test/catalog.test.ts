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

  describe('kits', () => {
    const mug = { sku: 'MUG', name: 'Mug', priceCents: 1450, active: true };
    const stickers = { sku: 'STK', name: 'Sticker pack', priceCents: 399, active: true };
    const gift = {
      sku: 'GIFT',
      name: 'Gift set',
      priceCents: 2000,
      active: true,
      components: [
        { sku: 'MUG', quantity: 1 },
        { sku: 'STK', quantity: 2 },
      ],
    };
    const withComponents = (components: unknown) =>
      ({ ...gift, components }) as unknown as typeof gift;

    it('adds a kit made of products already in the catalog', () => {
      const catalog = new Catalog([mug, stickers]);
      expect(catalog.add(gift)).toEqual(gift);
      expect(catalog.get('GIFT').components).toEqual(gift.components);
    });

    it('takes a kit listed before its components in a seed', () => {
      const catalog = new Catalog([gift, mug, stickers]);
      expect(catalog.get('GIFT').components).toEqual(gift.components);
    });

    it('rejects a component that is not in the catalog', () => {
      const catalog = new Catalog([mug]);
      expect(() => catalog.add(gift)).toThrow(ValidationError);
      expect(catalog.find('GIFT')).toBeUndefined();
    });

    it('rejects a kit as a component', () => {
      const catalog = new Catalog([mug, stickers, gift]);
      const bigger = { ...gift, sku: 'BIG', components: [{ sku: 'GIFT', quantity: 1 }] };
      expect(() => catalog.add(bigger)).toThrow(ValidationError);
      expect(() => catalog.add({ ...bigger, components: [{ sku: 'BIG', quantity: 1 }] })).toThrow(
        ValidationError,
      );
    });

    it('rejects the same SKU twice', () => {
      const catalog = new Catalog([mug, stickers]);
      const twice = withComponents([
        { sku: 'MUG', quantity: 1 },
        { sku: 'MUG', quantity: 1 },
      ]);
      expect(() => catalog.add(twice)).toThrow(ValidationError);
    });

    it('rejects a quantity that is not a positive whole number', () => {
      const catalog = new Catalog([mug, stickers]);
      for (const quantity of [0, -1, 1.5, Number.NaN, '2', undefined]) {
        expect(() => catalog.add(withComponents([{ sku: 'MUG', quantity }]))).toThrow(
          ValidationError,
        );
      }
      expect(catalog.find('GIFT')).toBeUndefined();
    });

    it('rejects a kit with no components', () => {
      const catalog = new Catalog([mug]);
      expect(() => catalog.add(withComponents([]))).toThrow(ValidationError);
      expect(() => catalog.add(withComponents('MUG'))).toThrow(ValidationError);
      expect(() => catalog.add(withComponents([{ quantity: 1 }]))).toThrow(ValidationError);
    });

    it('hands out copies of the components', () => {
      const catalog = new Catalog([mug, stickers]);
      const input = structuredClone(gift);
      catalog.add(input).components?.push({ sku: 'X', quantity: 1 });
      input.components[0]!.quantity = 9;
      const found = catalog.get('GIFT');
      found.components![1]!.quantity = 9;
      expect(catalog.get('GIFT').components).toEqual(gift.components);
      expect(catalog.list()[0]?.components).toEqual(gift.components);
    });
  });
});
