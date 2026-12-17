import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ConflictError, NotFoundError, ValidationError } from '../src/errors.ts';
import { available } from '../src/kits.ts';
import { KIT_SEED } from './helpers.ts';

function services() {
  return createApp({ seed: structuredClone(KIT_SEED) });
}

function reserved(inventory: ReturnType<typeof services>['inventory']) {
  return Object.fromEntries(inventory.levels().map((l) => [l.sku, l.reserved]));
}

describe('kit availability', () => {
  it('is the number of whole kits the components make up', () => {
    const { catalog, inventory } = services();
    const gift = catalog.get('GIFT');
    expect(available(gift, inventory, catalog)).toBe(3);

    inventory.reserve('STK', 2);
    expect(available(gift, inventory, catalog)).toBe(2);
    inventory.reserve('MUG', 4);
    expect(available(gift, inventory, catalog)).toBe(1);
    inventory.reserve('MUG', 1);
    expect(available(gift, inventory, catalog)).toBe(0);
  });

  it('is zero when a component was never stocked', () => {
    const seed = structuredClone(KIT_SEED);
    seed.stock = seed.stock.filter((s) => s.sku !== 'STK');
    const { catalog, inventory } = createApp({ seed });
    expect(available(catalog.get('GIFT'), inventory, catalog)).toBe(0);
  });

  it('is zero once a component is no longer sold', () => {
    const { catalog, inventory } = services();
    catalog.deactivate('MUG');
    expect(available(catalog.get('GIFT'), inventory, catalog)).toBe(0);
  });

  it('leaves plain products at their own stock', () => {
    const { catalog, inventory } = services();
    expect(available(catalog.get('STK'), inventory, catalog)).toBe(7);
  });

  it('refuses seed stock for a kit', () => {
    const seed = structuredClone(KIT_SEED);
    seed.stock.push({ sku: 'GIFT', onHand: 4 });
    expect(() => createApp({ seed })).toThrow(ValidationError);
  });

  it('refuses to receive stock for a kit, but not for its components', () => {
    const { inventory } = services();
    expect(() => inventory.receive('GIFT', 4)).toThrow(ValidationError);
    expect(inventory.levels().map((l) => l.sku)).toEqual(['MUG', 'STK', 'TEE']);
    expect(inventory.receive('MUG', 1).onHand).toBe(6);
  });

  it('refuses stock for a SKU not in the catalog, which could become a kit later', () => {
    const seed = structuredClone(KIT_SEED);
    seed.products = seed.products.filter((p) => p.sku !== 'GIFT');
    const { catalog, inventory } = createApp({ seed });
    expect(() => inventory.receive('GIFT', 4)).toThrow(NotFoundError);

    const gift = KIT_SEED.products.find((p) => p.sku === 'GIFT')!;
    catalog.add(gift);
    expect(inventory.level('GIFT').onHand).toBe(0);
    expect(available(gift, inventory, catalog)).toBe(3);

    seed.stock.push({ sku: 'GIFT', onHand: 4 });
    expect(() => createApp({ seed })).toThrow(NotFoundError);
  });
});

describe('ordering kits', () => {
  it('reserves N times each component and prices the line at the kit', () => {
    const { orders, inventory } = services();
    const order = orders.create({ lines: [{ sku: 'GIFT', quantity: 2 }] });
    expect(order.lines).toEqual([
      {
        sku: 'GIFT',
        name: 'Gift set',
        quantity: 2,
        unitCents: 1999,
        lineCents: 3998,
        components: [
          { sku: 'MUG', quantity: 1 },
          { sku: 'STK', quantity: 2 },
        ],
      },
    ]);
    expect(order.subtotalCents).toBe(3998);
    expect(reserved(inventory)).toEqual({ MUG: 2, STK: 4, TEE: 0 });
    expect(inventory.level('GIFT').reserved).toBe(0);
  });

  it('draws a kit and its components on the same order from the same stock', () => {
    const { orders, inventory } = services();
    // 2 kits take 4 sticker packs; 3 more make 7, all there is.
    orders.create({
      lines: [
        { sku: 'GIFT', quantity: 2 },
        { sku: 'STK', quantity: 3 },
      ],
    });
    expect(reserved(inventory)).toEqual({ MUG: 2, STK: 7, TEE: 0 });
  });

  it('refuses a kit and its component that need more than the stock together', () => {
    const { orders, inventory } = services();
    // Each line fits alone: 3 kits take 6 sticker packs, 2 more make 8 of 7.
    expect(() =>
      orders.create({
        lines: [
          { sku: 'STK', quantity: 2 },
          { sku: 'GIFT', quantity: 3 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(reserved(inventory)).toEqual({ MUG: 0, STK: 0, TEE: 0 });
    expect(orders.list()).toHaveLength(0);
  });

  it('reserves nothing when more kits are ordered than the stock makes up', () => {
    const { orders, inventory } = services();
    expect(() => orders.create({ lines: [{ sku: 'GIFT', quantity: 4 }] })).toThrow(ConflictError);
    expect(reserved(inventory)).toEqual({ MUG: 0, STK: 0, TEE: 0 });
  });

  it('refuses a kit whose component is no longer sold, reserving nothing', () => {
    const { orders, inventory, catalog } = services();
    catalog.deactivate('MUG');
    expect(() =>
      orders.create({
        lines: [
          { sku: 'STK', quantity: 1 },
          { sku: 'GIFT', quantity: 1 },
        ],
      }),
    ).toThrow(new ConflictError('product GIFT contains MUG, which is no longer sold'));
    expect(reserved(inventory)).toEqual({ MUG: 0, STK: 0, TEE: 0 });
    expect(orders.list()).toHaveLength(0);
  });

  it('reports a bad line before a kit whose component is no longer sold', () => {
    const { orders, catalog } = services();
    catalog.deactivate('MUG');
    expect(() =>
      orders.create({
        lines: [
          { sku: 'GIFT', quantity: 1 },
          { sku: 'NOPE', quantity: 1 },
        ],
      }),
    ).toThrow(NotFoundError);
  });

  it("releases a kit's components when another line can't be reserved", () => {
    const { orders, inventory } = services();
    expect(() =>
      orders.create({
        lines: [
          { sku: 'GIFT', quantity: 1 },
          { sku: 'TEE', quantity: 2 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(reserved(inventory)).toEqual({ MUG: 0, STK: 0, TEE: 0 });
    expect(orders.list()).toHaveLength(0);
  });

  it('gives the components back when the order is cancelled', () => {
    const { orders, inventory, catalog } = services();
    const { id } = orders.create({
      lines: [
        { sku: 'GIFT', quantity: 3 },
        { sku: 'MUG', quantity: 1 },
      ],
    });
    expect(reserved(inventory)).toEqual({ MUG: 4, STK: 6, TEE: 0 });
    expect(available(catalog.get('GIFT'), inventory, catalog)).toBe(0);

    orders.cancel(id);
    expect(reserved(inventory)).toEqual({ MUG: 0, STK: 0, TEE: 0 });
    expect(available(catalog.get('GIFT'), inventory, catalog)).toBe(3);
  });

  it('gives the components back only once when cancelled twice', () => {
    const { orders, inventory } = services();
    const { id } = orders.create({ lines: [{ sku: 'GIFT', quantity: 2 }] });
    orders.create({
      lines: [
        { sku: 'MUG', quantity: 2 },
        { sku: 'STK', quantity: 3 },
      ],
    });
    orders.cancel(id);
    expect(() => orders.cancel(id)).toThrow(ConflictError);
    expect(reserved(inventory)).toEqual({ MUG: 2, STK: 3, TEE: 0 });
  });

  it("keeps the order's own copy of the components", () => {
    const { orders } = services();
    const order = orders.create({ lines: [{ sku: 'GIFT', quantity: 1 }] });
    order.lines[0]?.components?.push({ sku: 'TEE', quantity: 1 });
    expect(orders.get(order.id).lines[0]?.components).toHaveLength(2);
  });
});
