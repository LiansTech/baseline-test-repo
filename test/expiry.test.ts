import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type AppOptions } from '../src/app.ts';
import { ConflictError } from '../src/errors.ts';
import { MAX_ORDER_TTL_MINUTES } from '../src/orders.ts';
import { startApp, TEST_SEED } from './helpers.ts';

const START = Date.parse('2026-01-01T12:00:00.000Z');
const MINUTE = 60_000;

/** A clock the test moves by hand. */
function clock() {
  let ms = START;
  return {
    now: () => new Date(ms),
    /** Sets the clock to `minutes` (plus `extraMs`) after the start. */
    at: (minutes: number, extraMs = 0) => {
      ms = START + minutes * MINUTE + extraMs;
    },
  };
}

function services(options: AppOptions = {}) {
  const time = clock();
  const app = createApp({ seed: structuredClone(TEST_SEED), now: time.now, ...options });
  return { ...app, time };
}

describe('order expiry window', () => {
  it('defaults to 30 minutes after the order is placed', () => {
    const { orders } = services();
    const order = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(order.createdAt).toBe('2026-01-01T12:00:00.000Z');
    expect(order.expiresAt).toBe('2026-01-01T12:30:00.000Z');
  });

  it('uses orderTtlMinutes when given', () => {
    const { orders } = services({ orderTtlMinutes: 90 });
    const order = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(order.expiresAt).toBe('2026-01-01T13:30:00.000Z');
  });

  it('counts from when each order is placed', () => {
    const { orders, time } = services({ orderTtlMinutes: 10 });
    time.at(7);
    expect(orders.create({ lines: [{ sku: 'A', quantity: 1 }] }).expiresAt).toBe(
      '2026-01-01T12:17:00.000Z',
    );
  });

  it('refuses a window that is not a positive number', () => {
    for (const orderTtlMinutes of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => services({ orderTtlMinutes })).toThrow(RangeError);
    }
  });

  it('refuses a window too large for an expiry date to be represented', () => {
    for (const orderTtlMinutes of [MAX_ORDER_TTL_MINUTES + 1, Number.MAX_SAFE_INTEGER]) {
      expect(() => services({ orderTtlMinutes })).toThrow(RangeError);
    }
  });

  it('still places orders with the largest window it accepts', () => {
    const { orders } = services({ orderTtlMinutes: MAX_ORDER_TTL_MINUTES });
    const order = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(Date.parse(order.expiresAt)).toBe(START + MAX_ORDER_TTL_MINUTES * MINUTE);
  });
});

describe('expiring a pending order', () => {
  it('keeps the order pending until the instant before expiresAt', () => {
    const { orders, inventory, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    time.at(30, -1);
    expect(orders.get(id).status).toBe('pending');
    expect(orders.expireDue()).toEqual([]);
    expect(inventory.available('A')).toBe(6);
  });

  it('expires it at exactly expiresAt and releases its stock', () => {
    const { orders, inventory, time } = services();
    const { id } = orders.create({
      lines: [
        { sku: 'A', quantity: 4 },
        { sku: 'B', quantity: 3 },
      ],
    });
    time.at(30);
    expect(orders.expireDue()).toEqual([id]);
    expect(orders.get(id)).toMatchObject({
      status: 'expired',
      updatedAt: '2026-01-01T12:30:00.000Z',
    });
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 0 });
    expect(inventory.level('B')).toEqual({ sku: 'B', onHand: 3, reserved: 0 });
  });

  it('dates the expiry at expiresAt however late it is noticed', () => {
    const { orders, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    time.at(60 * 24 * 3);
    expect(orders.get(id)).toMatchObject({
      status: 'expired',
      updatedAt: '2026-01-01T12:30:00.000Z',
    });
  });
});

describe('OrderService.expireDue', () => {
  it('expires only the orders that are due, oldest first', () => {
    const { orders, time } = services({ orderTtlMinutes: 10 });
    const first = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    time.at(2);
    const second = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    time.at(5);
    const notYet = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });

    time.at(12);
    expect(orders.expireDue()).toEqual([first.id, second.id]);
    expect(orders.get(notYet.id).status).toBe('pending');
    expect(orders.expireDue()).toEqual([]);
  });

  it('answers an empty list when nothing is due', () => {
    const { orders } = services();
    expect(orders.expireDue()).toEqual([]);
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(orders.expireDue()).toEqual([]);
  });

  it('never expires paid or cancelled orders', () => {
    const { orders, inventory, time } = services();
    const paid = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    const cancelled = orders.create({ lines: [{ sku: 'A', quantity: 3 }] });
    orders.pay(paid.id);
    orders.cancel(cancelled.id);

    time.at(60);
    expect(orders.expireDue()).toEqual([]);
    expect(orders.get(paid.id).status).toBe('paid');
    expect(orders.get(cancelled.id).status).toBe('cancelled');
    // The paid order still holds its 2 units; the cancelled one gave its 3 back once.
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 2 });
  });
});

describe('expiry when an order is read or acted on', () => {
  it('expires a due order on read, and a later sweep releases nothing more', () => {
    const { orders, inventory, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    // Another order keeps A's reservation above zero, so a second release would show.
    orders.pay(orders.create({ lines: [{ sku: 'A', quantity: 5 }] }).id);
    expect(inventory.level('A').reserved).toBe(9);

    time.at(30);
    expect(orders.get(id).status).toBe('expired');
    expect(inventory.level('A').reserved).toBe(5);

    expect(orders.expireDue()).toEqual([]);
    expect(orders.get(id).status).toBe('expired');
    expect(inventory.level('A').reserved).toBe(5);
  });

  it('expires due orders when they are listed', () => {
    const { orders, time } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    time.at(30);
    expect(orders.list().map((o) => o.status)).toEqual(['expired']);
    expect(orders.expireDue()).toEqual([]);
  });

  it('refuses to pay a due order', () => {
    const { orders, inventory, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    time.at(30);
    expect(() => orders.pay(id)).toThrow(ConflictError);
    expect(orders.get(id).status).toBe('expired');
    expect(inventory.level('A').reserved).toBe(0);
  });

  it('pays an order the instant before it is due', () => {
    const { orders, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    time.at(30, -1);
    expect(orders.pay(id).status).toBe('paid');
    time.at(31);
    expect(orders.get(id).status).toBe('paid');
  });

  it('refuses to cancel a due order and does not release its stock twice', () => {
    const { orders, inventory, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    orders.pay(orders.create({ lines: [{ sku: 'A', quantity: 5 }] }).id);
    time.at(30);
    expect(() => orders.cancel(id)).toThrow(ConflictError);
    expect(() => orders.cancel(id)).toThrow(ConflictError);
    expect(orders.get(id).status).toBe('expired');
    expect(inventory.level('A').reserved).toBe(5);
  });
});

describe('expiry when a new order is placed', () => {
  it('frees stock held by a due order that nothing has read or swept', () => {
    const { orders, inventory, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    time.at(31);
    const next = orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    expect(next.status).toBe('pending');
    expect(next.createdAt).toBe(next.updatedAt);
    expect(next.createdAt).toBe('2026-01-01T12:31:00.000Z');
    expect(orders.get(id)).toMatchObject({ status: 'expired', updatedAt: '2026-01-01T12:30:00.000Z' });
    expect(inventory.level('B').reserved).toBe(3);
    expect(orders.expireDue()).toEqual([]);
  });

  it('still refuses stock held by an order that is not yet due', () => {
    const { orders, inventory, time } = services();
    orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    time.at(30, -1);
    expect(() => orders.create({ lines: [{ sku: 'B', quantity: 1 }] })).toThrow(ConflictError);
    expect(inventory.level('B').reserved).toBe(3);
  });
});

describe('HTTP: order expiry', () => {
  let running: Awaited<ReturnType<typeof startApp>> | undefined;

  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  async function start(options: AppOptions = {}) {
    const time = clock();
    running = await startApp({ now: time.now, ...options });
    return { ...running, time };
  }

  it('shows expiresAt on a placed order', async () => {
    const { request } = await start({ orderTtlMinutes: 5 });
    const { body } = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    expect(body).toMatchObject({
      createdAt: '2026-01-01T12:00:00.000Z',
      expiresAt: '2026-01-01T12:05:00.000Z',
    });
  });

  it('sweeps due orders with POST /orders/expire', async () => {
    const { request, time } = await start();
    expect(await request('POST', '/orders/expire')).toEqual({
      status: 200,
      body: { expired: [] },
    });

    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 3 }] });
    time.at(1);
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
    time.at(31);
    expect(await request('POST', '/orders/expire')).toEqual({
      status: 200,
      body: { expired: ['ord_1', 'ord_2'] },
    });
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
    expect((await request('GET', '/products/A')).body).toMatchObject({ available: 10 });
    expect((await request('POST', '/orders/expire')).body).toEqual({ expired: [] });
  });

  it('reports stock held by a due order as available, matching what POST /orders accepts', async () => {
    const { request, time } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 3 }] });
    time.at(29);
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 0 });

    time.at(31);
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
    expect(await request('GET', '/orders/ord_1')).toMatchObject({
      body: { status: 'expired', updatedAt: '2026-01-01T12:30:00.000Z' },
    });
    expect((await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 3 }] })).status).toBe(
      201,
    );
  });

  it('lists products with stock held by a due order as available', async () => {
    const { request, time } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 3 }] });
    time.at(31);
    expect((await request('GET', '/products')).body).toEqual(
      expect.arrayContaining([expect.objectContaining({ sku: 'B', available: 3 })]),
    );
  });

  it('shows a due order as expired on read, and refuses to pay or cancel it', async () => {
    const { request, time } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 3 }] });
    time.at(30);

    expect(await request('GET', '/orders/ord_1')).toMatchObject({
      status: 200,
      body: { status: 'expired', updatedAt: '2026-01-01T12:30:00.000Z' },
    });
    expect((await request('POST', '/orders/ord_1/pay')).status).toBe(409);
    expect((await request('POST', '/orders/ord_1/cancel')).status).toBe(409);
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
    expect((await request('POST', '/orders/expire')).body).toEqual({ expired: [] });
  });

  it('expires a due order when it is paid without a read first', async () => {
    const { request, time } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 3 }] });
    time.at(45);
    expect((await request('POST', '/orders/ord_1/pay')).status).toBe(409);
    expect((await request('GET', '/orders/ord_1')).body).toMatchObject({ status: 'expired' });
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
  });

  it('answers 404 for an order that does not exist', async () => {
    const { request } = await start();
    expect((await request('GET', '/orders/ord_99')).status).toBe(404);
    expect((await request('POST', '/orders/ord_99/pay')).status).toBe(404);
  });
});
