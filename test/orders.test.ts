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
      couponCode: null,
      subtotalCents: 2250,
      discountCents: 0,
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
  /** Services on a clock that moves a second per reading, so a stray update shows. */
  function ticking() {
    let seconds = 0;
    return createApp({
      seed: structuredClone(TEST_SEED),
      now: () => new Date(Date.UTC(2026, 0, 1, 12, 0, seconds++)),
    });
  }

  /** 2 x A + 1 x B: a 2250 cent subtotal. */
  const lines = [
    { sku: 'A', quantity: 2 },
    { sku: 'B', quantity: 1 },
  ];

  it('takes 10% off with SAVE10 and charges tax on what is left', () => {
    const { orders } = ticking();
    const { id } = orders.create({ lines });
    const order = orders.applyCoupon(id, 'SAVE10');
    expect(order).toMatchObject({
      status: 'pending',
      couponCode: 'SAVE10',
      subtotalCents: 2250,
      discountCents: 225,
      taxCents: 164,
      totalCents: 2189,
    });
    expect(order.updatedAt).not.toBe(order.createdAt);
    expect(orders.get(id)).toEqual(order);
  });

  it('matches codes without regard to case and stores them in upper case', () => {
    const { orders } = ticking();
    const { id } = orders.create({ lines });
    expect(orders.applyCoupon(id, 'save10').couponCode).toBe('SAVE10');
    expect(orders.get(id).couponCode).toBe('SAVE10');
  });

  it('takes 500 cents off with FIVEOFF from a 2000 cent subtotal', () => {
    const { orders } = ticking();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    expect(orders.applyCoupon(id, 'fiveoff')).toMatchObject({
      couponCode: 'FIVEOFF',
      subtotalCents: 2000,
      discountCents: 500,
      taxCents: 122,
      totalCents: 1622,
    });
  });

  it('refuses FIVEOFF on a subtotal below 2000 cents and changes nothing', () => {
    const { orders, catalog, inventory } = ticking();
    catalog.add({ sku: 'D', name: 'Durian', priceCents: 1999, active: true });
    inventory.receive('D', 1);
    const { id } = orders.create({ lines: [{ sku: 'D', quantity: 1 }] });
    const before = orders.get(id);
    expect(() => orders.applyCoupon(id, 'FIVEOFF')).toThrow(ValidationError);
    expect(orders.get(id)).toEqual(before);
    // The same order can still take a coupon that applies.
    expect(orders.applyCoupon(id, 'SAVE10').discountCents).toBe(200);
  });

  it('refuses an unknown code and changes nothing', () => {
    const { orders } = ticking();
    const { id } = orders.create({ lines });
    const before = orders.get(id);
    for (const bad of ['SAVE20', '', 'SAVE10FIVEOFF']) {
      expect(() => orders.applyCoupon(id, bad)).toThrow(ValidationError);
    }
    expect(orders.get(id)).toEqual(before);
  });

  it('refuses a second coupon and keeps the first', () => {
    const { orders } = ticking();
    const { id } = orders.create({ lines });
    const first = orders.applyCoupon(id, 'SAVE10');
    expect(() => orders.applyCoupon(id, 'FIVEOFF')).toThrow(ConflictError);
    expect(() => orders.applyCoupon(id, 'SAVE10')).toThrow(ConflictError);
    expect(orders.get(id)).toEqual(first);
  });

  it('refuses a coupon on a paid or cancelled order and changes nothing', () => {
    const { orders } = ticking();
    const paid = orders.pay(orders.create({ lines }).id);
    const cancelled = orders.cancel(orders.create({ lines: [{ sku: 'A', quantity: 1 }] }).id);
    for (const order of [paid, cancelled]) {
      expect(() => orders.applyCoupon(order.id, 'SAVE10')).toThrow(ConflictError);
      expect(orders.get(order.id)).toEqual(order);
    }
  });

  it('keeps the coupon once the order is paid', () => {
    const { orders } = ticking();
    const { id } = orders.create({ lines });
    orders.applyCoupon(id, 'SAVE10');
    expect(orders.pay(id)).toMatchObject({
      status: 'paid',
      couponCode: 'SAVE10',
      totalCents: 2189,
    });
  });

  it('hands out a copy', () => {
    const { orders } = ticking();
    const { id } = orders.create({ lines });
    const order = orders.applyCoupon(id, 'SAVE10');
    order.discountCents = 0;
    order.couponCode = null;
    expect(orders.get(id)).toMatchObject({ couponCode: 'SAVE10', discountCents: 225 });
  });
});
