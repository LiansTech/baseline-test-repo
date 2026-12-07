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

  it('lists orders oldest first', () => {
    const { orders } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.create({ lines: [{ sku: 'B', quantity: 1 }] });
    expect(orders.list().map((o) => o.id)).toEqual(['ord_1', 'ord_2']);
  });
});

describe('OrderService.applyCoupon', () => {
  /** A pending order for 2250 cents: two apples and a banana. */
  function placed() {
    const app = services();
    const order = app.orders.create({
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    return { ...app, id: order.id };
  }

  it('starts every order with no coupon and no discount', () => {
    const { orders, id } = placed();
    expect(orders.get(id)).toMatchObject({ couponCode: null, discountCents: 0 });
  });

  it('takes 10% off with SAVE10 and charges tax on what is left', () => {
    const { orders, id } = placed();
    const order = orders.applyCoupon(id, 'SAVE10');
    expect(order).toMatchObject({
      couponCode: 'SAVE10',
      subtotalCents: 2250,
      discountCents: 225,
      taxCents: 164,
      totalCents: 2189,
    });
    expect(orders.get(id)).toEqual(order);
  });

  it('rounds the SAVE10 discount to the nearest cent', () => {
    const { orders, inventory } = services();
    inventory.receive('C', 1);
    const { id } = orders.create({ lines: [{ sku: 'C', quantity: 1 }] });
    expect(orders.applyCoupon(id, 'SAVE10')).toMatchObject({
      subtotalCents: 1999,
      discountCents: 200,
      taxCents: 146,
      totalCents: 1945,
    });
  });

  it('takes 500 cents off with FIVEOFF from a subtotal of exactly 2000 cents', () => {
    const { orders } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    expect(orders.applyCoupon(id, 'FIVEOFF')).toMatchObject({
      couponCode: 'FIVEOFF',
      subtotalCents: 2000,
      discountCents: 500,
      taxCents: 122,
      totalCents: 1622,
    });
  });

  it('refuses FIVEOFF below a 2000 cent subtotal and changes nothing', () => {
    const { orders, inventory } = services();
    inventory.receive('C', 1);
    const { id } = orders.create({ lines: [{ sku: 'C', quantity: 1 }] });
    const before = orders.get(id);
    expect(() => orders.applyCoupon(id, 'FIVEOFF')).toThrow(ValidationError);
    expect(orders.get(id)).toEqual(before);
  });

  it('matches codes regardless of case and stores them upper case', () => {
    const { orders, id } = placed();
    expect(orders.applyCoupon(id, 'save10').couponCode).toBe('SAVE10');

    const other = services();
    const { id: otherId } = other.orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    expect(other.orders.applyCoupon(otherId, 'FiveOff').couponCode).toBe('FIVEOFF');
  });

  it('refuses an unknown code and changes nothing', () => {
    const { orders, id } = placed();
    const before = orders.get(id);
    expect(() => orders.applyCoupon(id, 'SAVE100')).toThrow(ValidationError);
    expect(() => orders.applyCoupon(id, '')).toThrow(ValidationError);
    expect(orders.get(id)).toEqual(before);
    // A refused code does not use up the order's one coupon.
    expect(orders.applyCoupon(id, 'SAVE10').couponCode).toBe('SAVE10');
  });

  it('refuses a second coupon and keeps the first', () => {
    const { orders, id } = placed();
    const first = orders.applyCoupon(id, 'SAVE10');
    expect(() => orders.applyCoupon(id, 'FIVEOFF')).toThrow(ConflictError);
    expect(() => orders.applyCoupon(id, 'SAVE10')).toThrow(ConflictError);
    expect(orders.get(id)).toEqual(first);
  });

  it('refuses a coupon on an order that is not pending', () => {
    const { orders, id } = placed();
    orders.pay(id);
    const paid = orders.get(id);
    expect(() => orders.applyCoupon(id, 'SAVE10')).toThrow(ConflictError);
    expect(orders.get(id)).toEqual(paid);

    const { id: cancelledId } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.cancel(cancelledId);
    expect(() => orders.applyCoupon(cancelledId, 'SAVE10')).toThrow(ConflictError);
  });

  it('keeps the discount when the order is paid', () => {
    const { orders, id } = placed();
    orders.applyCoupon(id, 'SAVE10');
    expect(orders.pay(id)).toMatchObject({
      status: 'paid',
      couponCode: 'SAVE10',
      discountCents: 225,
      totalCents: 2189,
    });
  });

  it('hands out a copy', () => {
    const { orders, id } = placed();
    const order = orders.applyCoupon(id, 'SAVE10');
    order.discountCents = 0;
    order.couponCode = null;
    expect(orders.get(id)).toMatchObject({ couponCode: 'SAVE10', discountCents: 225 });
  });
});
