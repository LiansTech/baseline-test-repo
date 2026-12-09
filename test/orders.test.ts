import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ConflictError, NotFoundError, ValidationError } from '../src/errors.ts';
import type { NewOrder } from '../src/orders.ts';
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
    expect(() => orders.create({ lines: [{ sku: 'OLD', quantity: 1 }] })).toThrow(ValidationError);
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

  it('lists orders oldest first', () => {
    const { orders } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.create({ lines: [{ sku: 'B', quantity: 1 }] });
    expect(orders.list().map((o) => o.id)).toEqual(['ord_1', 'ord_2']);
  });
});

describe('OrderService.changeLines', () => {
  /** Services on a clock that only moves when told to. */
  function clocked() {
    let at = new Date('2026-01-01T12:00:00.000Z').getTime();
    const app = createApp({ seed: structuredClone(TEST_SEED), now: () => new Date(at) });
    const tick = () => {
      at += 60_000;
    };
    return { ...app, tick };
  }

  it('replaces the lines, recomputes the totals and moves only updatedAt', () => {
    const { orders, tick } = clocked();
    const placed = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    tick();
    const changed = orders.changeLines(placed.id, {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(changed).toEqual({
      id: placed.id,
      status: 'pending',
      lines: [
        { sku: 'A', name: 'Apple', quantity: 2, unitCents: 1000, lineCents: 2000 },
        { sku: 'B', name: 'Banana', quantity: 1, unitCents: 250, lineCents: 250 },
      ],
      subtotalCents: 2250,
      taxCents: 182,
      totalCents: 2432,
      createdAt: '2026-01-01T12:00:00.000Z',
      updatedAt: '2026-01-01T12:01:00.000Z',
    });
    expect(orders.get(placed.id)).toEqual(changed);
  });

  it('keeps the price of a SKU already on the order and prices a new SKU today', () => {
    const { orders, catalog } = clocked();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    catalog.setPrice('A', 1500);
    catalog.setPrice('B', 300);
    const changed = orders.changeLines(id, {
      lines: [
        { sku: 'A', quantity: 3 },
        { sku: 'B', quantity: 2 },
      ],
    });
    expect(changed.lines).toEqual([
      { sku: 'A', name: 'Apple', quantity: 3, unitCents: 1000, lineCents: 3000 },
      { sku: 'B', name: 'Banana', quantity: 2, unitCents: 300, lineCents: 600 },
    ]);
    expect(changed.subtotalCents).toBe(3600);
  });

  it("prices a SKU that was removed and added back at today's price", () => {
    const { orders, catalog } = clocked();
    const { id } = orders.create({
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'B', quantity: 1 },
      ],
    });
    orders.changeLines(id, { lines: [{ sku: 'A', quantity: 1 }] });
    catalog.setPrice('B', 300);
    const changed = orders.changeLines(id, {
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(changed.lines[1]?.unitCents).toBe(300);
  });

  it('reserves more units and releases fewer or removed ones', () => {
    const { orders, inventory } = clocked();
    const { id } = orders.create({
      lines: [
        { sku: 'A', quantity: 4 },
        { sku: 'B', quantity: 2 },
      ],
    });
    expect(inventory.available('A')).toBe(6);
    expect(inventory.available('B')).toBe(1);

    orders.changeLines(id, { lines: [{ sku: 'A', quantity: 7 }] });
    expect(inventory.level('A')).toMatchObject({ onHand: 10, reserved: 7 });
    expect(inventory.level('B')).toMatchObject({ onHand: 3, reserved: 0 });

    orders.changeLines(id, {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 3 },
      ],
    });
    expect(inventory.level('A')).toMatchObject({ onHand: 10, reserved: 2 });
    expect(inventory.level('B')).toMatchObject({ onHand: 3, reserved: 3 });

    orders.cancel(id);
    expect(inventory.available('A')).toBe(10);
    expect(inventory.available('B')).toBe(3);
  });

  it('only needs stock for the extra units', () => {
    const { orders, inventory } = clocked();
    const { id } = orders.create({ lines: [{ sku: 'B', quantity: 2 }] });
    expect(inventory.available('B')).toBe(1);
    expect(orders.changeLines(id, { lines: [{ sku: 'B', quantity: 3 }] }).lines[0]?.quantity).toBe(
      3,
    );
    expect(inventory.available('B')).toBe(0);
  });

  it('adds up the same SKU on two lines', () => {
    const { orders, inventory } = clocked();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    const changed = orders.changeLines(id, {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
        { sku: 'A', quantity: 3 },
      ],
    });
    expect(changed.lines.map((l) => [l.sku, l.quantity])).toEqual([
      ['A', 5],
      ['B', 1],
    ]);
    expect(inventory.available('A')).toBe(5);
  });

  it('lets a product no longer sold go down and back up to its most, but no higher', () => {
    const { orders, catalog, inventory } = clocked();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 3 }] });
    catalog.deactivate('A');

    const same = orders.changeLines(id, {
      lines: [
        { sku: 'A', quantity: 3 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(same.lines[0]).toMatchObject({ sku: 'A', quantity: 3, unitCents: 1000 });

    const fewer = orders.changeLines(id, { lines: [{ sku: 'A', quantity: 1 }] });
    expect(fewer.lines).toEqual([
      { sku: 'A', name: 'Apple', quantity: 1, unitCents: 1000, lineCents: 1000 },
    ]);
    expect(inventory.available('A')).toBe(9);
    expect(inventory.available('B')).toBe(3);

    const back = orders.changeLines(id, { lines: [{ sku: 'A', quantity: 3 }] });
    expect(back.lines[0]).toMatchObject({ sku: 'A', quantity: 3, lineCents: 3000 });
    expect(inventory.available('A')).toBe(7);
    expect(() => orders.changeLines(id, { lines: [{ sku: 'A', quantity: 4 }] })).toThrow(
      ValidationError,
    );
    expect(inventory.available('A')).toBe(7);
  });

  it('remembers the most of a SKU across taking it off and adding it back', () => {
    const { orders, catalog } = clocked();
    const { id } = orders.create({
      lines: [
        { sku: 'A', quantity: 3 },
        { sku: 'B', quantity: 1 },
      ],
    });
    orders.changeLines(id, { lines: [{ sku: 'B', quantity: 1 }] });
    orders.changeLines(id, {
      lines: [
        { sku: 'B', quantity: 1 },
        { sku: 'A', quantity: 1 },
      ],
    });
    catalog.deactivate('A');

    const back = orders.changeLines(id, {
      lines: [
        { sku: 'B', quantity: 1 },
        { sku: 'A', quantity: 3 },
      ],
    });
    expect(back.lines[1]).toMatchObject({ sku: 'A', quantity: 3 });
    expect(() =>
      orders.changeLines(id, {
        lines: [
          { sku: 'B', quantity: 1 },
          { sku: 'A', quantity: 4 },
        ],
      }),
    ).toThrow(ValidationError);
  });

  describe('refusals change nothing', () => {
    function placed() {
      const app = clocked();
      const order = app.orders.create({
        lines: [
          { sku: 'A', quantity: 2 },
          { sku: 'B', quantity: 1 },
        ],
      });
      app.tick();
      const before = { order: app.orders.get(order.id), stock: app.inventory.levels() };
      const unchanged = () => {
        expect(app.orders.get(order.id)).toEqual(before.order);
        expect(app.inventory.levels()).toEqual(before.stock);
      };
      return { ...app, id: order.id, unchanged };
    }

    it('404s an unknown order', () => {
      const { orders, inventory } = clocked();
      const stock = inventory.levels();
      expect(() => orders.changeLines('ord_404', { lines: [{ sku: 'A', quantity: 1 }] })).toThrow(
        NotFoundError,
      );
      expect(inventory.levels()).toEqual(stock);
    });

    it('409s an order that is paid or cancelled', () => {
      const paid = placed();
      paid.orders.pay(paid.id);
      const paidBefore = paid.orders.get(paid.id);
      const paidStock = paid.inventory.levels();
      expect(() =>
        paid.orders.changeLines(paid.id, { lines: [{ sku: 'A', quantity: 1 }] }),
      ).toThrow(ConflictError);
      expect(paid.orders.get(paid.id)).toEqual(paidBefore);
      expect(paid.inventory.levels()).toEqual(paidStock);

      const cancelled = placed();
      cancelled.orders.cancel(cancelled.id);
      const cancelledBefore = cancelled.orders.get(cancelled.id);
      const cancelledStock = cancelled.inventory.levels();
      expect(() =>
        cancelled.orders.changeLines(cancelled.id, { lines: [{ sku: 'A', quantity: 1 }] }),
      ).toThrow(ConflictError);
      expect(cancelled.orders.get(cancelled.id)).toEqual(cancelledBefore);
      expect(cancelled.inventory.levels()).toEqual(cancelledStock);
    });

    it.each([
      ['an empty list', { lines: [] }],
      ['a zero quantity', { lines: [{ sku: 'A', quantity: 0 }] }],
      ['a negative quantity', { lines: [{ sku: 'A', quantity: -1 }] }],
      ['a fractional quantity', { lines: [{ sku: 'A', quantity: 1.5 }] }],
      ['a quantity that is not a number', { lines: [{ sku: 'A', quantity: '2' }] }],
      [
        'a bad line after a good one',
        {
          lines: [
            { sku: 'B', quantity: 1 },
            { sku: 'A', quantity: 0 },
          ],
        },
      ],
      ['a line that is not an object', { lines: [5] }],
      ['a line without a sku', { lines: [{ quantity: 1 }] }],
      ['no lines at all', {}],
      ['no body', undefined],
    ])('400s %s', (_label, input) => {
      const { orders, id, unchanged } = placed();
      expect(() => orders.changeLines(id, input as unknown as NewOrder)).toThrow(ValidationError);
      unchanged();
    });

    it('404s an unknown SKU, even next to lines that would work', () => {
      const { orders, id, unchanged } = placed();
      expect(() =>
        orders.changeLines(id, {
          lines: [
            { sku: 'A', quantity: 5 },
            { sku: 'nope', quantity: 1 },
          ],
        }),
      ).toThrow(NotFoundError);
      unchanged();
    });

    it('400s adding a product that is not sold', () => {
      const { orders, id, unchanged } = placed();
      expect(() =>
        orders.changeLines(id, {
          lines: [
            { sku: 'A', quantity: 3 },
            { sku: 'OLD', quantity: 1 },
          ],
        }),
      ).toThrow(ValidationError);
      unchanged();
    });

    it('400s raising a product that is no longer sold', () => {
      const { orders, catalog, id, unchanged } = placed();
      catalog.deactivate('A');
      expect(() =>
        orders.changeLines(id, {
          lines: [
            { sku: 'A', quantity: 3 },
            { sku: 'B', quantity: 2 },
          ],
        }),
      ).toThrow(ValidationError);
      // The same quantity split over two lines still adds up to more.
      expect(() =>
        orders.changeLines(id, {
          lines: [
            { sku: 'A', quantity: 2 },
            { sku: 'A', quantity: 1 },
          ],
        }),
      ).toThrow(ValidationError);
      unchanged();
    });

    it('409s stock that cannot cover the change, even when other lines could be reserved', () => {
      const { orders, id, unchanged } = placed();
      // A could grow by 5, but B has only 2 more units.
      expect(() =>
        orders.changeLines(id, {
          lines: [
            { sku: 'A', quantity: 7 },
            { sku: 'B', quantity: 4 },
          ],
        }),
      ).toThrow(ConflictError);
      unchanged();
      // A release elsewhere in the change does not cover a shortfall.
      expect(() =>
        orders.changeLines(id, {
          lines: [
            { sku: 'B', quantity: 1 },
            { sku: 'C', quantity: 1 },
          ],
        }),
      ).toThrow(ConflictError);
      unchanged();
    });
  });

  it('hands out copies', () => {
    const { orders } = clocked();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    const changed = orders.changeLines(id, { lines: [{ sku: 'A', quantity: 2 }] });
    changed.lines[0]!.quantity = 99;
    changed.lines.push({ sku: 'B', name: 'Banana', quantity: 1, unitCents: 1, lineCents: 1 });
    expect(orders.get(id).lines).toEqual([
      { sku: 'A', name: 'Apple', quantity: 2, unitCents: 1000, lineCents: 2000 },
    ]);
  });
});
