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

  it('starts every order unshipped', () => {
    const { orders } = services();
    const { id, shippedAt } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(shippedAt).toBeNull();
    expect(orders.get(id).shippedAt).toBeNull();
  });

  it('ships a paid order and takes its units out of stock', () => {
    let clock = new Date('2026-01-01T12:00:00.000Z');
    const { orders, inventory } = createApp({
      seed: structuredClone(TEST_SEED),
      now: () => clock,
    });
    const { id } = orders.create({
      lines: [
        { sku: 'A', quantity: 4 },
        { sku: 'B', quantity: 2 },
      ],
    });
    orders.pay(id);
    clock = new Date('2026-01-02T09:30:00.000Z');

    const shipped = orders.ship(id);
    expect(shipped).toMatchObject({
      status: 'shipped',
      shippedAt: '2026-01-02T09:30:00.000Z',
      updatedAt: '2026-01-02T09:30:00.000Z',
    });
    expect(orders.get(id)).toEqual(shipped);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 6, reserved: 0 });
    expect(inventory.level('B')).toEqual({ sku: 'B', onHand: 1, reserved: 0 });
    expect(inventory.available('A')).toBe(6);
    expect(inventory.available('B')).toBe(1);
  });

  it('leaves stock and the order untouched when a later line cannot ship', () => {
    const { orders, inventory } = services();
    const { id } = orders.create({
      lines: [
        { sku: 'B', quantity: 1 },
        { sku: 'A', quantity: 1 },
      ],
    });
    orders.pay(id);
    inventory.release('A', 1);

    const before = { order: orders.get(id), stock: inventory.levels() };
    expect(() => orders.ship(id)).toThrow(ConflictError);
    expect({ order: orders.get(id), stock: inventory.levels() }).toEqual(before);
  });

  it('stamps shippedAt and updatedAt from a single clock read', () => {
    let tick = Date.parse('2026-01-01T12:00:00.000Z');
    const { orders } = createApp({
      seed: structuredClone(TEST_SEED),
      now: () => new Date((tick += 1)),
    });
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.pay(id);
    const shipped = orders.ship(id);
    expect(shipped.updatedAt).toBe(shipped.shippedAt);
  });

  it('refuses to ship an order that is pending, cancelled or already shipped', () => {
    const { orders, inventory } = services();
    const pending = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    const cancelled = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.cancel(cancelled.id);
    const shipped = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.pay(shipped.id);
    orders.ship(shipped.id);

    const before = { orders: orders.list(), stock: inventory.levels() };
    for (const { id } of [pending, cancelled, shipped]) {
      expect(() => orders.ship(id)).toThrow(ConflictError);
    }
    expect({ orders: orders.list(), stock: inventory.levels() }).toEqual(before);
  });

  it('refuses to cancel a shipped order', () => {
    const { orders, inventory } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    orders.pay(id);
    orders.ship(id);

    const before = { order: orders.get(id), stock: inventory.levels() };
    expect(() => orders.cancel(id)).toThrow(ConflictError);
    expect({ order: orders.get(id), stock: inventory.levels() }).toEqual(before);
  });

  it('lists orders oldest first', () => {
    const { orders } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.create({ lines: [{ sku: 'B', quantity: 1 }] });
    expect(orders.list().map((o) => o.id)).toEqual(['ord_1', 'ord_2']);
  });
});
