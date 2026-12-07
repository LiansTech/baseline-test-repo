import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ConflictError, NotFoundError, ValidationError } from '../src/errors.ts';
import { TEST_SEED } from './helpers.ts';

function services() {
  const fixed = new Date('2026-01-01T12:00:00.000Z');
  return createApp({ seed: structuredClone(TEST_SEED), now: () => fixed });
}

describe('OrderService.create', () => {
  it('prices the lines and charges tax on the subtotal', () => {
    const { orders } = services();
    const order = orders.create({
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(order).toMatchObject({
      id: 'ord_1',
      status: 'pending',
      subtotalCents: 2250,
      taxCents: 182,
      totalCents: 2432,
      createdAt: '2026-01-01T12:00:00.000Z',
    });
    expect(order.lines[0]).toEqual({
      sku: 'A',
      name: 'Apple',
      quantity: 2,
      unitCents: 1000,
      lineCents: 2000,
    });
  });

  it('adds up the same SKU on two lines', () => {
    const { orders } = services();
    const order = orders.create({
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'A', quantity: 2 },
      ],
    });
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0]?.quantity).toBe(3);
  });

  it('reserves the stock', () => {
    const { orders, inventory } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    expect(inventory.available('A')).toBe(6);
  });

  it('reserves every line or none', () => {
    const { orders, inventory } = services();
    expect(() =>
      orders.create({
        lines: [
          { sku: 'A', quantity: 4 },
          { sku: 'B', quantity: 9 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(inventory.available('A')).toBe(10);
    expect(orders.list()).toHaveLength(0);
  });

  it('rejects empty orders, bad quantities and products no longer sold', () => {
    const { orders } = services();
    expect(() => orders.create({ lines: [] })).toThrow(ValidationError);
    expect(() => orders.create({ lines: [{ sku: 'A', quantity: 0 }] })).toThrow(ValidationError);
    expect(() => orders.create({ lines: [{ sku: 'OLD', quantity: 1 }] })).toThrow(
      ValidationError,
    );
    expect(() => orders.create({ lines: [{ sku: 'nope', quantity: 1 }] })).toThrow(NotFoundError);
  });
});

describe('OrderService lifecycle', () => {
  it('pays a pending order once', () => {
    const { orders } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(orders.pay(id).status).toBe('paid');
    expect(() => orders.pay(id)).toThrow(ConflictError);
  });

  it('cancels an order and gives its stock back', () => {
    const { orders, inventory } = services();
    const { id } = orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    expect(inventory.available('B')).toBe(0);
    expect(orders.cancel(id).status).toBe('cancelled');
    expect(inventory.available('B')).toBe(3);
  });

  it("refuses to cancel twice, leaving other orders' stock reserved", () => {
    const { orders, inventory } = services();
    const first = orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    orders.cancel(first.id);
    const second = orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    expect(() => orders.cancel(first.id)).toThrow(ConflictError);
    expect(inventory.level('B').reserved).toBe(3);
    expect(orders.get(first.id).status).toBe('cancelled');
    expect(orders.get(second.id).status).toBe('pending');
  });

  it('cancels a paid order', () => {
    const { orders, inventory } = services();
    const { id } = orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    orders.pay(id);
    expect(orders.cancel(id).status).toBe('cancelled');
    expect(inventory.available('B')).toBe(3);
  });

  it('lists orders oldest first', () => {
    const { orders } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.create({ lines: [{ sku: 'B', quantity: 1 }] });
    expect(orders.list().map((o) => o.id)).toEqual(['ord_1', 'ord_2']);
  });
});

describe('OrderService.update', () => {
  /** Services on a clock that moves a minute every time it's read. */
  function ticking() {
    let minute = 0;
    return createApp({
      seed: structuredClone(TEST_SEED),
      now: () => new Date(Date.UTC(2026, 0, 1, 12, minute++)),
    });
  }

  /** What a refused change must leave alone: the order and every stock level. */
  function snapshot({ orders, inventory }: ReturnType<typeof ticking>, id: string) {
    return { order: orders.get(id), stock: inventory.levels() };
  }

  it('replaces the lines and recomputes the totals', () => {
    const { orders } = ticking();
    const placed = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    const changed = orders.update(placed.id, {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 2 },
      ],
    });
    expect(changed).toMatchObject({
      id: placed.id,
      status: 'pending',
      subtotalCents: 2500,
      taxCents: 203,
      totalCents: 2703,
      createdAt: placed.createdAt,
    });
    expect(changed.updatedAt > placed.updatedAt).toBe(true);
    expect(orders.get(placed.id)).toEqual(changed);
  });

  it('keeps the price of a SKU already on the order and prices a new one today', () => {
    const { orders, catalog } = ticking();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    catalog.setPrice('A', 1200);
    catalog.setPrice('B', 300);
    const changed = orders.update(id, {
      lines: [
        { sku: 'A', quantity: 3 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(changed.lines).toEqual([
      { sku: 'A', name: 'Apple', quantity: 3, unitCents: 1000, lineCents: 3000 },
      { sku: 'B', name: 'Banana', quantity: 1, unitCents: 300, lineCents: 300 },
    ]);
    expect(changed.subtotalCents).toBe(3300);
  });

  it('prices a SKU at today’s price once it has left the order and comes back', () => {
    const { orders, catalog } = ticking();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.update(id, { lines: [{ sku: 'B', quantity: 1 }] });
    catalog.setPrice('A', 1200);
    const changed = orders.update(id, { lines: [{ sku: 'A', quantity: 1 }] });
    expect(changed.lines[0]?.unitCents).toBe(1200);
  });

  it('reserves more stock when a quantity goes up or a SKU is added', () => {
    const { orders, inventory } = ticking();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    orders.update(id, {
      lines: [
        { sku: 'A', quantity: 5 },
        { sku: 'B', quantity: 3 },
      ],
    });
    expect(inventory.level('A')).toMatchObject({ onHand: 10, reserved: 5 });
    expect(inventory.level('B')).toMatchObject({ onHand: 3, reserved: 3 });
  });

  it('can use up exactly the stock left, counting what the order already holds', () => {
    const { orders, inventory } = ticking();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    orders.create({ lines: [{ sku: 'A', quantity: 6 }] });
    expect(inventory.available('A')).toBe(0);
    // Staying at 4 needs nothing new; the order already holds those units.
    expect(orders.update(id, { lines: [{ sku: 'A', quantity: 4 }] }).lines[0]?.quantity).toBe(4);
    expect(inventory.level('A').reserved).toBe(10);
  });

  it('releases the difference when a quantity goes down or a SKU is removed', () => {
    const { orders, inventory } = ticking();
    const { id } = orders.create({
      lines: [
        { sku: 'A', quantity: 5 },
        { sku: 'B', quantity: 3 },
      ],
    });
    orders.update(id, { lines: [{ sku: 'A', quantity: 2 }] });
    expect(inventory.level('A').reserved).toBe(2);
    expect(inventory.level('B').reserved).toBe(0);
    expect(inventory.available('B')).toBe(3);
  });

  it('moves stock both ways in one change', () => {
    const { orders, inventory } = ticking();
    const { id } = orders.create({
      lines: [
        { sku: 'A', quantity: 5 },
        { sku: 'B', quantity: 1 },
      ],
    });
    orders.update(id, { lines: [{ sku: 'A', quantity: 2 }, { sku: 'B', quantity: 3 }] });
    expect(inventory.level('A').reserved).toBe(2);
    expect(inventory.level('B').reserved).toBe(3);
  });

  it('adds up the same SKU on two lines', () => {
    const { orders, inventory } = ticking();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    const changed = orders.update(id, {
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'B', quantity: 1 },
        { sku: 'A', quantity: 2 },
      ],
    });
    expect(changed.lines.map(({ sku, quantity }) => [sku, quantity])).toEqual([
      ['A', 3],
      ['B', 1],
    ]);
    expect(inventory.level('A').reserved).toBe(3);
  });

  it('lets a product no longer sold stay at the same or a smaller quantity', () => {
    const { orders, catalog, inventory } = ticking();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 3 }] });
    catalog.deactivate('A');
    catalog.setPrice('A', 1500);
    expect(orders.update(id, { lines: [{ sku: 'A', quantity: 3 }] }).lines[0]).toMatchObject({
      quantity: 3,
      unitCents: 1000,
    });
    expect(orders.update(id, { lines: [{ sku: 'A', quantity: 1 }] }).lines[0]?.quantity).toBe(1);
    expect(inventory.level('A').reserved).toBe(1);
  });

  it('refuses to raise a product no longer sold, changing nothing', () => {
    const app = ticking();
    const { id } = app.orders.create({
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    app.catalog.deactivate('A');
    const before = snapshot(app, id);
    expect(() =>
      app.orders.update(id, {
        lines: [
          { sku: 'A', quantity: 3 },
          { sku: 'B', quantity: 2 },
        ],
      }),
    ).toThrow(ValidationError);
    expect(snapshot(app, id)).toEqual(before);
  });

  it('refuses to add a product that is not sold, changing nothing', () => {
    const app = ticking();
    const { id } = app.orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    const before = snapshot(app, id);
    expect(() =>
      app.orders.update(id, {
        lines: [
          { sku: 'A', quantity: 1 },
          { sku: 'OLD', quantity: 1 },
        ],
      }),
    ).toThrow(ValidationError);
    expect(snapshot(app, id)).toEqual(before);
  });

  it('refuses an unknown order', () => {
    const { orders, inventory } = ticking();
    const stock = inventory.levels();
    expect(() => orders.update('ord_404', { lines: [{ sku: 'A', quantity: 1 }] })).toThrow(
      NotFoundError,
    );
    expect(inventory.levels()).toEqual(stock);
  });

  it('refuses an order that is paid or cancelled, changing nothing', () => {
    const app = ticking();
    const paid = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    app.orders.pay(paid.id);
    const cancelled = app.orders.create({ lines: [{ sku: 'B', quantity: 1 }] });
    app.orders.cancel(cancelled.id);
    for (const id of [paid.id, cancelled.id]) {
      const before = snapshot(app, id);
      expect(() => app.orders.update(id, { lines: [{ sku: 'A', quantity: 2 }] })).toThrow(
        ConflictError,
      );
      expect(snapshot(app, id)).toEqual(before);
    }
  });

  it('refuses the lines a new order would refuse, changing nothing', () => {
    const app = ticking();
    const { id } = app.orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    const before = snapshot(app, id);
    const refused: Array<[unknown, typeof ValidationError | typeof NotFoundError]> = [
      [{ lines: [] }, ValidationError],
      [{ lines: [{ sku: 'A', quantity: 0 }] }, ValidationError],
      [{ lines: [{ sku: 'A', quantity: -1 }] }, ValidationError],
      [{ lines: [{ sku: 'A', quantity: 1.5 }] }, ValidationError],
      [{ lines: [{ sku: 'A', quantity: '2' }] }, ValidationError],
      [{ lines: [{ sku: 'A', quantity: 3 }, { sku: 'B', quantity: 0 }] }, ValidationError],
      [{ lines: [{ quantity: 1 }] }, ValidationError],
      [{}, ValidationError],
      [undefined, ValidationError],
      [{ lines: [{ sku: 'A', quantity: 3 }, { sku: 'nope', quantity: 1 }] }, NotFoundError],
    ];
    for (const [input, error] of refused) {
      expect(() => app.orders.update(id, input as never)).toThrow(error);
      expect(snapshot(app, id)).toEqual(before);
    }
  });

  it('refuses a change stock cannot cover, even when other lines could be reserved', () => {
    const app = ticking();
    const { id } = app.orders.create({
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    const before = snapshot(app, id);
    // A could go up and B could go down, but C has nothing left.
    expect(() =>
      app.orders.update(id, {
        lines: [
          { sku: 'A', quantity: 6 },
          { sku: 'C', quantity: 1 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(snapshot(app, id)).toEqual(before);
    // B is short only by what the order doesn't already hold: 1 held + 2 left = 3.
    expect(() => app.orders.update(id, { lines: [{ sku: 'B', quantity: 4 }] })).toThrow(
      ConflictError,
    );
    expect(snapshot(app, id)).toEqual(before);
  });
});
