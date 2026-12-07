import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ConflictError, NotFoundError, ValidationError } from '../src/errors.ts';
import type { NewRefund } from '../src/orders.ts';
import { startApp, TEST_SEED } from './helpers.ts';

function services() {
  const fixed = new Date('2026-01-01T12:00:00.000Z');
  return createApp({ seed: structuredClone(TEST_SEED), now: () => fixed });
}

/** A paid order for `lines`, with the services it lives in. */
function paidOrder(lines: NewRefund['lines']) {
  const app = services();
  const { id } = app.orders.create({ lines });
  app.orders.pay(id);
  return { ...app, id };
}

describe('OrderService.refund', () => {
  it('spreads the tax so one unit at a time adds up to the order total', () => {
    const { orders, id } = paidOrder([{ sku: 'B', quantity: 3 }]);
    expect(orders.get(id)).toMatchObject({ subtotalCents: 750, taxCents: 61, totalCents: 811 });

    const amounts = [1, 2, 3].map(
      () => orders.refund(id, { lines: [{ sku: 'B', quantity: 1 }] }).amountCents,
    );

    expect(amounts).toEqual([270, 271, 270]);
    expect(orders.refunds(id).map((r) => r.taxCents)).toEqual([20, 21, 20]);
    expect(orders.get(id)).toMatchObject({ status: 'refunded', refundedCents: 811 });
  });

  it.each([
    ['all at once', [[{ sku: 'A', quantity: 2 }, { sku: 'B', quantity: 3 }]]],
    [
      'unit by unit',
      [
        [{ sku: 'B', quantity: 1 }],
        [{ sku: 'A', quantity: 1 }],
        [{ sku: 'B', quantity: 1 }],
        [{ sku: 'A', quantity: 1 }],
        [{ sku: 'B', quantity: 1 }],
      ],
    ],
    [
      'in mixed refunds',
      [[{ sku: 'B', quantity: 2 }], [{ sku: 'A', quantity: 1 }, { sku: 'B', quantity: 1 }], [{ sku: 'A', quantity: 1 }]],
    ],
  ])('returns exactly the order total when every unit is refunded %s', (_name, refunds) => {
    const { orders, id } = paidOrder([
      { sku: 'A', quantity: 2 },
      { sku: 'B', quantity: 3 },
    ]);
    const { totalCents } = orders.get(id);
    const amounts = refunds.map((lines) => orders.refund(id, { lines }).amountCents);
    expect(amounts.reduce((sum, a) => sum + a, 0)).toBe(totalCents);
    expect(orders.get(id)).toMatchObject({ status: 'refunded', refundedCents: totalCents });
  });

  it('prices each line at the unit price on the order', () => {
    const { orders, catalog, id } = paidOrder([
      { sku: 'A', quantity: 2 },
      { sku: 'B', quantity: 1 },
    ]);
    catalog.setPrice('A', 5000);

    const refund = orders.refund(id, { lines: [{ sku: 'A', quantity: 1 }] });

    expect(refund).toEqual({
      id: 'ref_1',
      orderId: id,
      lines: [{ sku: 'A', quantity: 1, lineCents: 1000 }],
      subtotalCents: 1000,
      taxCents: 81,
      amountCents: 1081,
      createdAt: '2026-01-01T12:00:00.000Z',
    });
    expect(orders.get(id)).toMatchObject({ status: 'paid', refundedCents: 1081 });
  });

  it('stamps the refund and the order with the same time', () => {
    let tick = Date.parse('2026-01-01T12:00:00.000Z');
    const { orders } = createApp({
      seed: structuredClone(TEST_SEED),
      now: () => new Date(tick++),
    });
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    orders.pay(id);

    const refund = orders.refund(id, { lines: [{ sku: 'A', quantity: 1 }] });

    expect(orders.get(id).updatedAt).toBe(refund.createdAt);
  });

  it('starts every order with nothing refunded', () => {
    const { orders, id } = paidOrder([{ sku: 'A', quantity: 1 }]);
    expect(orders.get(id).refundedCents).toBe(0);
    expect(orders.refunds(id)).toEqual([]);
  });

  it('puts the refunded units back into available stock', () => {
    const { orders, inventory, id } = paidOrder([{ sku: 'A', quantity: 4 }]);
    expect(inventory.level('A')).toMatchObject({ onHand: 10, reserved: 4 });

    orders.refund(id, { lines: [{ sku: 'A', quantity: 3 }] });

    expect(inventory.level('A')).toMatchObject({ onHand: 10, reserved: 1 });
    expect(inventory.available('A')).toBe(9);
  });

  it('counts the same SKU twice as one line', () => {
    const { orders, inventory, id } = paidOrder([{ sku: 'A', quantity: 4 }]);
    const refund = orders.refund(id, {
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'A', quantity: 2 },
      ],
    });
    expect(refund.lines).toEqual([{ sku: 'A', quantity: 3, lineCents: 3000 }]);
    expect(inventory.available('A')).toBe(9);
  });

  it('lists the refunds oldest first, as copies', () => {
    const { orders, id } = paidOrder([{ sku: 'A', quantity: 3 }]);
    orders.refund(id, { lines: [{ sku: 'A', quantity: 1 }] });
    orders.refund(id, { lines: [{ sku: 'A', quantity: 2 }] });

    const listed = orders.refunds(id);
    expect(listed.map((r) => r.id)).toEqual(['ref_1', 'ref_2']);

    listed[0]!.lines[0]!.quantity = 99;
    listed.pop();
    expect(orders.refunds(id)).toHaveLength(2);
    expect(orders.refunds(id)[0]!.lines[0]!.quantity).toBe(1);
  });

  it('refuses an unknown order', () => {
    const { orders } = services();
    expect(() => orders.refund('ord_9', { lines: [{ sku: 'A', quantity: 1 }] })).toThrow(
      NotFoundError,
    );
    expect(() => orders.refunds('ord_9')).toThrow(NotFoundError);
  });

  describe('refusals change nothing', () => {
    /** Refunds `input` from a paid order holding A×2 and B×3, of which B×1 is already refunded. */
    function refused(input: unknown, prepare?: (app: ReturnType<typeof paidOrder>) => void) {
      const app = paidOrder([
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 3 },
      ]);
      app.orders.refund(app.id, { lines: [{ sku: 'B', quantity: 1 }] });
      prepare?.(app);
      const before = {
        order: app.orders.get(app.id),
        refunds: app.orders.refunds(app.id),
        stock: app.inventory.levels(),
      };
      let error: unknown;
      try {
        app.orders.refund(app.id, input as NewRefund);
      } catch (err) {
        error = err;
      }
      expect(app.orders.get(app.id)).toEqual(before.order);
      expect(app.orders.refunds(app.id)).toEqual(before.refunds);
      expect(app.inventory.levels()).toEqual(before.stock);
      return error;
    }

    it.each([
      ['a missing body', undefined],
      ['a null body', null],
      ['missing lines', {}],
      ['lines that are not an array', { lines: 'A' }],
      ['empty lines', { lines: [] }],
      ['a line that is not an object', { lines: [null] }],
      ['a missing SKU', { lines: [{ quantity: 1 }] }],
      ['a missing quantity', { lines: [{ sku: 'A' }] }],
      ['a zero quantity', { lines: [{ sku: 'A', quantity: 0 }] }],
      ['a negative quantity', { lines: [{ sku: 'A', quantity: -1 }] }],
      ['a fractional quantity', { lines: [{ sku: 'A', quantity: 1.5 }] }],
      ['a quantity given as a string', { lines: [{ sku: 'A', quantity: '1' }] }],
      ['a SKU not on the order', { lines: [{ sku: 'C', quantity: 1 }] }],
      ['an unknown SKU next to a valid line', { lines: [{ sku: 'A', quantity: 1 }, { sku: 'nope', quantity: 1 }] }],
      ['an unknown SKU next to too many units', { lines: [{ sku: 'B', quantity: 9 }, { sku: 'nope', quantity: 1 }] }],
    ])('answers 400 for %s', (_name, input) => {
      expect(refused(input)).toBeInstanceOf(ValidationError);
    });

    it.each([
      ['more units than were bought', { lines: [{ sku: 'A', quantity: 3 }] }],
      ['more units than are left to refund', { lines: [{ sku: 'B', quantity: 3 }] }],
      [
        'too many units once the same SKU is added up',
        { lines: [{ sku: 'B', quantity: 1 }, { sku: 'B', quantity: 2 }] },
      ],
      [
        'too many units of one SKU next to a valid line',
        { lines: [{ sku: 'A', quantity: 1 }, { sku: 'B', quantity: 3 }] },
      ],
    ])('answers 409 for %s', (_name, input) => {
      expect(refused(input)).toBeInstanceOf(ConflictError);
    });

    it('answers 409 for a cancelled order', () => {
      const error = refused({ lines: [{ sku: 'A', quantity: 1 }] }, ({ orders, id }) =>
        orders.cancel(id),
      );
      expect(error).toBeInstanceOf(ConflictError);
    });

    it('answers 409 for a refunded order', () => {
      const error = refused({ lines: [{ sku: 'A', quantity: 1 }] }, ({ orders, id }) => {
        orders.refund(id, {
          lines: [
            { sku: 'A', quantity: 2 },
            { sku: 'B', quantity: 2 },
          ],
        });
      });
      expect(error).toBeInstanceOf(ConflictError);
    });
  });

  it('refuses a pending order', () => {
    const { orders, inventory } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    expect(() => orders.refund(id, { lines: [{ sku: 'A', quantity: 1 }] })).toThrow(ConflictError);
    expect(orders.refunds(id)).toEqual([]);
    expect(orders.get(id)).toMatchObject({ status: 'pending', refundedCents: 0 });
    expect(inventory.level('A').reserved).toBe(2);
  });
});

describe('OrderService.cancel after refunds', () => {
  it('gives back only the units not refunded yet', () => {
    const { orders, inventory, id } = paidOrder([{ sku: 'A', quantity: 3 }]);
    // Another order holds A too, so releasing too much would show.
    orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    orders.refund(id, { lines: [{ sku: 'A', quantity: 1 }] });
    expect(inventory.level('A').reserved).toBe(4);

    expect(orders.cancel(id).status).toBe('cancelled');

    expect(inventory.level('A')).toMatchObject({ onHand: 10, reserved: 2 });
  });

  it('skips a line that was refunded in full', () => {
    const { orders, inventory, id } = paidOrder([
      { sku: 'A', quantity: 1 },
      { sku: 'B', quantity: 2 },
    ]);
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    orders.refund(id, { lines: [{ sku: 'A', quantity: 1 }] });

    orders.cancel(id);

    expect(inventory.level('A').reserved).toBe(1);
    expect(inventory.level('B').reserved).toBe(0);
  });

  it('refuses to cancel a refunded order', () => {
    const { orders, inventory, id } = paidOrder([{ sku: 'A', quantity: 2 }]);
    orders.create({ lines: [{ sku: 'A', quantity: 3 }] });
    orders.refund(id, { lines: [{ sku: 'A', quantity: 2 }] });
    const before = orders.get(id);

    expect(() => orders.cancel(id)).toThrow(ConflictError);

    expect(orders.get(id)).toEqual(before);
    expect(inventory.level('A').reserved).toBe(3);
  });
});

describe('refunds over HTTP', () => {
  let running: Awaited<ReturnType<typeof startApp>> | undefined;

  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  async function paidOverHttp() {
    running = await startApp();
    const { request } = running;
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 3 }] });
    await request('POST', '/orders/ord_1/pay');
    return request;
  }

  it('refunds part of a paid order and lists the refunds', async () => {
    const request = await paidOverHttp();
    expect(await request('GET', '/orders/ord_1/refunds')).toEqual({ status: 200, body: [] });
    expect((await request('GET', '/orders/ord_1')).body).toMatchObject({ refundedCents: 0 });

    const created = await request('POST', '/orders/ord_1/refunds', {
      lines: [{ sku: 'B', quantity: 1 }],
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: 'ref_1',
      orderId: 'ord_1',
      lines: [{ sku: 'B', quantity: 1, lineCents: 250 }],
      subtotalCents: 250,
      taxCents: 20,
      amountCents: 270,
      createdAt: expect.any(String),
    });

    await request('POST', '/orders/ord_1/refunds', { lines: [{ sku: 'B', quantity: 1 }] });
    const listed = await request('GET', '/orders/ord_1/refunds');
    expect(listed.status).toBe(200);
    expect((listed.body as unknown as Array<{ amountCents: number }>).map((r) => r.amountCents)).toEqual([
      270, 271,
    ]);
    expect((await request('GET', '/orders/ord_1')).body).toMatchObject({
      status: 'paid',
      refundedCents: 541,
    });
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 2 });
  });

  it('marks the order refunded once every unit is back, and then refuses to cancel it', async () => {
    const request = await paidOverHttp();
    await request('POST', '/orders/ord_1/refunds', { lines: [{ sku: 'B', quantity: 3 }] });
    expect((await request('GET', '/orders/ord_1')).body).toMatchObject({
      status: 'refunded',
      refundedCents: 811,
    });
    expect((await request('POST', '/orders/ord_1/cancel')).status).toBe(409);
    expect(
      (await request('POST', '/orders/ord_1/refunds', { lines: [{ sku: 'B', quantity: 1 }] }))
        .status,
    ).toBe(409);
  });

  it('maps refusals to status codes', async () => {
    const request = await paidOverHttp();
    const refund = (path: string, body?: unknown) => request('POST', path, body);

    expect((await refund('/orders/ord_9/refunds', { lines: [{ sku: 'B', quantity: 1 }] })).status).toBe(404);
    expect((await request('GET', '/orders/ord_9/refunds')).status).toBe(404);
    expect((await request('GET', '/orders/ord_9')).status).toBe(404);
    expect((await refund('/orders/ord_1/refunds')).status).toBe(400);
    expect((await refund('/orders/ord_1/refunds', { lines: [] })).status).toBe(400);
    expect((await refund('/orders/ord_1/refunds', { lines: [{ sku: 'B', quantity: 0 }] })).status).toBe(400);
    expect((await refund('/orders/ord_1/refunds', { lines: [{ sku: 'A', quantity: 1 }] })).status).toBe(400);
    expect((await refund('/orders/ord_1/refunds', { lines: [{ sku: 'B', quantity: 4 }] })).status).toBe(409);

    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    expect((await refund('/orders/ord_2/refunds', { lines: [{ sku: 'A', quantity: 1 }] })).status).toBe(409);

    expect((await request('GET', '/orders/ord_1/refunds')).body).toEqual([]);
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 0 });
  });
});
