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

  it('cancels a paid order and gives its stock back', () => {
    const { orders, inventory } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    orders.pay(id);
    expect(orders.cancel(id).status).toBe('cancelled');
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 0 });
  });

  it('refuses to cancel a cancelled order and changes nothing', () => {
    const { orders, inventory } = services();
    const first = orders.create({ lines: [{ sku: 'A', quantity: 2 }, { sku: 'B', quantity: 1 }] });
    const other = orders.create({ lines: [{ sku: 'A', quantity: 3 }, { sku: 'B', quantity: 2 }] });
    orders.cancel(first.id);
    const orderBefore = orders.get(first.id);
    const stockBefore = inventory.levels();
    expect(stockBefore).toContainEqual({ sku: 'A', onHand: 10, reserved: 3 });
    expect(stockBefore).toContainEqual({ sku: 'B', onHand: 3, reserved: 2 });

    expect(() => orders.cancel(first.id)).toThrow(ConflictError);

    expect(orders.get(first.id)).toEqual(orderBefore);
    expect(orders.get(other.id).status).toBe('pending');
    expect(inventory.levels()).toEqual(stockBefore);
  });

  it('refuses a cancel whose stock is no longer reserved and releases nothing', () => {
    const { orders, inventory } = services();
    const order = orders.create({ lines: [{ sku: 'A', quantity: 2 }, { sku: 'B', quantity: 1 }] });
    inventory.release('B', 1);
    const stockBefore = inventory.levels();

    expect(() => orders.cancel(order.id)).toThrow(ConflictError);

    expect(orders.get(order.id).status).toBe('pending');
    expect(inventory.levels()).toEqual(stockBefore);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 2 });
  });

  it('lists orders oldest first', () => {
    const { orders } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.create({ lines: [{ sku: 'B', quantity: 1 }] });
    expect(orders.list().map((o) => o.id)).toEqual(['ord_1', 'ord_2']);
  });
});
