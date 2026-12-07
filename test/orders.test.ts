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

  it('refuses to cancel twice and leaves stock held by other orders alone', () => {
    const { orders, inventory } = services();
    const first = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    orders.create({ lines: [{ sku: 'A', quantity: 3 }] });
    orders.cancel(first.id);
    const cancelled = orders.get(first.id);
    const levels = inventory.levels();
    expect(() => orders.cancel(first.id)).toThrow(ConflictError);
    expect(orders.get(first.id)).toEqual(cancelled);
    expect(inventory.levels()).toEqual(levels);
    expect(inventory.available('A')).toBe(7);
  });

  it('lists orders oldest first', () => {
    const { orders } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.create({ lines: [{ sku: 'B', quantity: 1 }] });
    expect(orders.list().map((o) => o.id)).toEqual(['ord_1', 'ord_2']);
  });
});

describe('OrderService.ship', () => {
  function placed(lines = [{ sku: 'A', quantity: 2 }, { sku: 'B', quantity: 1 }]) {
    let clock = new Date('2026-01-01T12:00:00.000Z');
    const app = createApp({ seed: structuredClone(TEST_SEED), now: () => clock });
    const { id } = app.orders.create({ lines });
    return {
      ...app,
      id,
      setClock: (iso: string) => {
        clock = new Date(iso);
      },
    };
  }

  it('starts every order with shippedAt null', () => {
    const { orders, id } = placed();
    expect(orders.get(id).shippedAt).toBeNull();
    expect(orders.pay(id).shippedAt).toBeNull();
  });

  it('ships a paid order, stamps shippedAt and takes its units out of stock', () => {
    const { orders, inventory, id, setClock } = placed();
    orders.pay(id);
    setClock('2026-01-02T09:30:00.000Z');
    const shipped = orders.ship(id);
    expect(shipped).toMatchObject({
      status: 'shipped',
      shippedAt: '2026-01-02T09:30:00.000Z',
      updatedAt: '2026-01-02T09:30:00.000Z',
    });
    expect(orders.get(id)).toEqual(shipped);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 8, reserved: 0 });
    expect(inventory.level('B')).toEqual({ sku: 'B', onHand: 2, reserved: 0 });
  });

  it('stamps shippedAt and updatedAt from a single clock read', () => {
    let ms = Date.parse('2026-01-01T12:00:00.000Z');
    const app = createApp({ seed: structuredClone(TEST_SEED), now: () => new Date(ms++) });
    const { id } = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    app.orders.pay(id);
    const shipped = app.orders.ship(id);
    expect(shipped.shippedAt).toBe(shipped.updatedAt);
  });

  it('leaves what other orders can buy unchanged', () => {
    const { orders, inventory, id } = placed([{ sku: 'A', quantity: 3 }]);
    orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    orders.pay(id);
    expect(inventory.available('A')).toBe(5);
    orders.ship(id);
    expect(inventory.available('A')).toBe(5);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 7, reserved: 2 });
  });

  it.each([
    ['pending', () => {}],
    ['cancelled', (o: ReturnType<typeof placed>) => o.orders.cancel(o.id)],
    [
      'shipped',
      (o: ReturnType<typeof placed>) => {
        o.orders.pay(o.id);
        o.orders.ship(o.id);
      },
    ],
  ])('refuses to ship a %s order and changes nothing', (_status, prepare) => {
    const o = placed();
    prepare(o);
    const order = o.orders.get(o.id);
    const levels = o.inventory.levels();
    o.setClock('2026-01-03T00:00:00.000Z');
    expect(() => o.orders.ship(o.id)).toThrow(ConflictError);
    expect(o.orders.get(o.id)).toEqual(order);
    expect(o.inventory.levels()).toEqual(levels);
  });

  it('refuses to cancel a shipped order and changes nothing', () => {
    const { orders, inventory, id, setClock } = placed();
    orders.pay(id);
    const shipped = orders.ship(id);
    const levels = inventory.levels();
    setClock('2026-01-03T00:00:00.000Z');
    expect(() => orders.cancel(id)).toThrow(ConflictError);
    expect(orders.get(id)).toEqual(shipped);
    expect(inventory.levels()).toEqual(levels);
  });
});
