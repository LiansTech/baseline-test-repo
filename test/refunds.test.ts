import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ConflictError, NotFoundError, ValidationError } from '../src/errors.ts';
import type { NewOrder, NewRefund } from '../src/orders.ts';
import { TEST_SEED } from './helpers.ts';

function services() {
  const fixed = new Date('2026-01-01T12:00:00.000Z');
  return createApp({ seed: structuredClone(TEST_SEED), now: () => fixed });
}

function paidOrder(app: ReturnType<typeof services>, lines: NewOrder['lines']) {
  const { id } = app.orders.create({ lines });
  return app.orders.pay(id);
}

/** Everything a refusal must leave alone. */
function snapshot(app: ReturnType<typeof services>, id: string) {
  return {
    order: app.orders.get(id),
    refunds: app.orders.refunds(id),
    stock: app.inventory.levels(),
  };
}

describe('OrderService.refund', () => {
  it('refunds units at the order price, with tax', () => {
    const app = services();
    const order = paidOrder(app, [
      { sku: 'A', quantity: 2 },
      { sku: 'B', quantity: 1 },
    ]);
    expect(app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 1 }] })).toEqual({
      id: 'ref_1',
      orderId: order.id,
      lines: [{ sku: 'A', quantity: 1, lineCents: 1000 }],
      subtotalCents: 1000,
      taxCents: 81,
      amountCents: 1081,
      createdAt: '2026-01-01T12:00:00.000Z',
    });
  });

  it('keeps the price the order was placed at', () => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'A', quantity: 2 }]);
    app.catalog.setPrice('A', 5000);
    const refund = app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 1 }] });
    expect(refund.lines[0]?.lineCents).toBe(1000);
  });

  it('spreads the rounding so refunding every unit returns the order total', () => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'B', quantity: 3 }]);
    expect(order).toMatchObject({ subtotalCents: 750, taxCents: 61, totalCents: 811 });

    const refunds = [1, 2, 3].map(() =>
      app.orders.refund(order.id, { lines: [{ sku: 'B', quantity: 1 }] }),
    );
    expect(refunds.map((r) => r.taxCents)).toEqual([20, 21, 20]);
    expect(refunds.map((r) => r.amountCents)).toEqual([270, 271, 270]);
    expect(app.orders.get(order.id)).toMatchObject({ status: 'refunded', refundedCents: 811 });
  });

  it('returns the order total when the units are refunded in uneven parts', () => {
    const app = services();
    const order = paidOrder(app, [
      { sku: 'A', quantity: 3 },
      { sku: 'B', quantity: 3 },
    ]);
    app.orders.refund(order.id, { lines: [{ sku: 'B', quantity: 1 }] });
    app.orders.refund(order.id, {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    app.orders.refund(order.id, {
      lines: [
        { sku: 'B', quantity: 1 },
        { sku: 'A', quantity: 1 },
      ],
    });
    const refunds = app.orders.refunds(order.id);
    expect(refunds.reduce((sum, r) => sum + r.amountCents, 0)).toBe(order.totalCents);
    expect(refunds.reduce((sum, r) => sum + r.taxCents, 0)).toBe(order.taxCents);
    expect(app.orders.get(order.id)).toMatchObject({
      status: 'refunded',
      refundedCents: order.totalCents,
    });
  });

  it('gives the refunded units back to available stock', () => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'A', quantity: 4 }]);
    expect(app.inventory.available('A')).toBe(6);
    app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 3 }] });
    expect(app.inventory.available('A')).toBe(9);
    expect(app.inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 1 });
  });

  it('adds up the same SKU on two lines', () => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'A', quantity: 4 }]);
    const refund = app.orders.refund(order.id, {
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'A', quantity: 2 },
      ],
    });
    expect(refund.lines).toEqual([{ sku: 'A', quantity: 3, lineCents: 3000 }]);
    expect(app.inventory.available('A')).toBe(9);
  });

  it('shows the refunded amount on the order and keeps it paid until every unit is back', () => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'A', quantity: 2 }]);
    expect(order.refundedCents).toBe(0);
    app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 1 }] });
    expect(app.orders.get(order.id)).toMatchObject({ status: 'paid', refundedCents: 1081 });
  });

  it('lists the refunds oldest first, as copies', () => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'A', quantity: 3 }]);
    expect(app.orders.refunds(order.id)).toEqual([]);
    app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 1 }] });
    app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 2 }] });
    const refunds = app.orders.refunds(order.id);
    expect(refunds.map((r) => [r.id, r.lines[0]?.quantity])).toEqual([
      ['ref_1', 1],
      ['ref_2', 2],
    ]);

    refunds[0]!.amountCents = 0;
    refunds[0]!.lines[0]!.quantity = 99;
    expect(app.orders.refunds(order.id)[0]).toMatchObject({
      amountCents: 1081,
      lines: [{ quantity: 1 }],
    });
    expect(() => app.orders.refunds('nope')).toThrow(NotFoundError);
  });

  it('keeps each order to its own refunds', () => {
    const app = services();
    const first = paidOrder(app, [{ sku: 'A', quantity: 1 }]);
    const second = paidOrder(app, [{ sku: 'A', quantity: 1 }]);
    app.orders.refund(first.id, { lines: [{ sku: 'A', quantity: 1 }] });
    expect(app.orders.refunds(second.id)).toEqual([]);
    expect(app.orders.refund(second.id, { lines: [{ sku: 'A', quantity: 1 }] }).taxCents).toBe(81);
  });
});

describe('OrderService.refund refusals change nothing', () => {
  it('refuses an unknown order with 404', () => {
    const app = services();
    const before = app.inventory.levels();
    expect(() => app.orders.refund('nope', { lines: [{ sku: 'A', quantity: 1 }] })).toThrow(
      NotFoundError,
    );
    expect(app.inventory.levels()).toEqual(before);
  });

  it.each([
    ['pending', () => undefined],
    ['cancelled', (app: ReturnType<typeof services>, id: string) => void app.orders.cancel(id)],
    [
      'refunded',
      (app: ReturnType<typeof services>, id: string) => {
        app.orders.pay(id);
        app.orders.refund(id, { lines: [{ sku: 'A', quantity: 2 }] });
      },
    ],
  ])('refuses a %s order with 409', (status, prepare) => {
    const app = services();
    const { id } = app.orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    prepare(app, id);
    expect(app.orders.get(id).status).toBe(status);
    const before = snapshot(app, id);
    expect(() => app.orders.refund(id, { lines: [{ sku: 'A', quantity: 1 }] })).toThrow(
      ConflictError,
    );
    expect(snapshot(app, id)).toEqual(before);
  });

  it.each([
    ['no body', undefined],
    ['no lines', {}],
    ['lines that are not a list', { lines: 'A' }],
    ['empty lines', { lines: [] }],
    ['a line that is not an object', { lines: [null] }],
    ['a line without a sku', { lines: [{ quantity: 1 }] }],
    ['a zero quantity', { lines: [{ sku: 'A', quantity: 0 }] }],
    ['a negative quantity', { lines: [{ sku: 'A', quantity: -1 }] }],
    ['a fractional quantity', { lines: [{ sku: 'A', quantity: 1.5 }] }],
    ['a quantity that is a string', { lines: [{ sku: 'A', quantity: '1' }] }],
    ['a missing quantity', { lines: [{ sku: 'A' }] }],
    ['a SKU not on the order', { lines: [{ sku: 'B', quantity: 1 }] }],
    ['a SKU that does not exist', { lines: [{ sku: 'nope', quantity: 1 }] }],
    [
      'one good line and one bad',
      {
        lines: [
          { sku: 'A', quantity: 1 },
          { sku: 'A', quantity: 0 },
        ],
      },
    ],
  ])('refuses %s with 400', (_label, input) => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'A', quantity: 2 }]);
    const before = snapshot(app, order.id);
    expect(() => app.orders.refund(order.id, input as NewRefund)).toThrow(ValidationError);
    expect(snapshot(app, order.id)).toEqual(before);
  });

  it('refuses more units than were bought with 409', () => {
    const app = services();
    const order = paidOrder(app, [
      { sku: 'A', quantity: 2 },
      { sku: 'B', quantity: 1 },
    ]);
    const before = snapshot(app, order.id);
    expect(() =>
      app.orders.refund(order.id, {
        lines: [
          { sku: 'B', quantity: 1 },
          { sku: 'A', quantity: 3 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(snapshot(app, order.id)).toEqual(before);
  });

  it('refuses more units than are left to refund with 409, also when split over two lines', () => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'A', quantity: 3 }]);
    app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 2 }] });
    const before = snapshot(app, order.id);
    expect(() => app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 2 }] })).toThrow(
      ConflictError,
    );
    expect(() =>
      app.orders.refund(order.id, {
        lines: [
          { sku: 'A', quantity: 1 },
          { sku: 'A', quantity: 1 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(snapshot(app, order.id)).toEqual(before);
  });
});

describe('OrderService.cancel after refunds', () => {
  it('gives back only the units not refunded yet', () => {
    const app = services();
    // Another order holds stock too, so releasing too much would show.
    app.orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    const order = paidOrder(app, [
      { sku: 'A', quantity: 4 },
      { sku: 'B', quantity: 2 },
    ]);
    app.orders.refund(order.id, {
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'B', quantity: 2 },
      ],
    });
    expect(app.inventory.levels()).toEqual(
      expect.arrayContaining([
        { sku: 'A', onHand: 10, reserved: 5 },
        { sku: 'B', onHand: 3, reserved: 0 },
      ]),
    );

    expect(app.orders.cancel(order.id).status).toBe('cancelled');
    expect(app.inventory.levels()).toEqual(
      expect.arrayContaining([
        { sku: 'A', onHand: 10, reserved: 2 },
        { sku: 'B', onHand: 3, reserved: 0 },
      ]),
    );
  });

  it('refuses to cancel a refunded order with 409', () => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'A', quantity: 2 }]);
    app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 2 }] });
    const before = snapshot(app, order.id);
    expect(() => app.orders.cancel(order.id)).toThrow(ConflictError);
    expect(snapshot(app, order.id)).toEqual(before);
  });

  it.each([
    [
      'pending',
      (app: ReturnType<typeof services>) =>
        app.orders.create({ lines: [{ sku: 'A', quantity: 2 }] }),
    ],
    [
      'partially refunded',
      (app: ReturnType<typeof services>) => {
        const order = paidOrder(app, [{ sku: 'A', quantity: 2 }]);
        app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 1 }] });
        return order;
      },
    ],
  ])('refuses to cancel a %s order twice with 409', (_, place) => {
    const app = services();
    // Another order holds stock too, so a second release would eat into it.
    app.orders.create({ lines: [{ sku: 'A', quantity: 3 }] });
    const order = place(app);
    app.orders.cancel(order.id);
    expect(app.inventory.levels()).toEqual(
      expect.arrayContaining([{ sku: 'A', onHand: 10, reserved: 3 }]),
    );
    const before = snapshot(app, order.id);
    expect(() => app.orders.cancel(order.id)).toThrow(ConflictError);
    expect(snapshot(app, order.id)).toEqual(before);
  });

  it('refuses to refund a cancelled order after a partial refund', () => {
    const app = services();
    const order = paidOrder(app, [{ sku: 'A', quantity: 2 }]);
    app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 1 }] });
    app.orders.cancel(order.id);
    expect(() => app.orders.refund(order.id, { lines: [{ sku: 'A', quantity: 1 }] })).toThrow(
      ConflictError,
    );
    expect(app.inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 0 });
  });
});
