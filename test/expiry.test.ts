import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type AppOptions } from '../src/app.ts';
import { ConflictError } from '../src/errors.ts';
import { MAX_ORDER_TTL_MINUTES } from '../src/orders.ts';
import { startApp, TEST_SEED } from './helpers.ts';

const START = Date.parse('2026-01-01T12:00:00.000Z');
const MINUTE = 60_000;

/** A clock that stands still until a test moves it. */
function clock() {
  let at = START;
  return {
    now: () => new Date(at),
    /** Moves to `minutes` after START (fractions allowed). */
    at: (minutes: number) => {
      at = START + minutes * MINUTE;
    },
  };
}

function services(options: AppOptions = {}) {
  const time = clock();
  const app = createApp({ seed: structuredClone(TEST_SEED), now: time.now, ...options });
  return { ...app, time };
}

describe('order expiry window', () => {
  it('gives every order an expiresAt 30 minutes after createdAt by default', () => {
    const { orders } = services();
    const order = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(order.createdAt).toBe('2026-01-01T12:00:00.000Z');
    expect(order.expiresAt).toBe('2026-01-01T12:30:00.000Z');
  });

  it('uses the orderTtlMinutes passed to createApp', () => {
    const { orders, time } = services({ orderTtlMinutes: 5 });
    time.at(1);
    const order = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(order.expiresAt).toBe('2026-01-01T12:06:00.000Z');
    expect(orders.get(order.id).expiresAt).toBe('2026-01-01T12:06:00.000Z');
  });

  it('keeps expiresAt once an order is paid or cancelled', () => {
    const { orders } = services();
    const paid = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    const cancelled = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(orders.pay(paid.id).expiresAt).toBe('2026-01-01T12:30:00.000Z');
    expect(orders.cancel(cancelled.id).expiresAt).toBe('2026-01-01T12:30:00.000Z');
  });

  it.each([
    0,
    -5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    1e13,
    8.64e15 / MINUTE,
    MAX_ORDER_TTL_MINUTES + 1,
  ])('refuses a window of %s minutes', (orderTtlMinutes) => {
    expect(() => createApp({ orderTtlMinutes })).toThrow(RangeError);
  });

  it('accepts the longest window and still stamps a valid expiresAt', () => {
    const { orders } = services({ orderTtlMinutes: MAX_ORDER_TTL_MINUTES });
    const order = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(Date.parse(order.expiresAt)).toBe(START + MAX_ORDER_TTL_MINUTES * MINUTE);
  });
});

describe('expiring a pending order', () => {
  it('is still pending just before expiresAt', () => {
    const { orders, inventory, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    time.at(30 - 1 / MINUTE); // one millisecond early
    expect(orders.get(id).status).toBe('pending');
    expect(orders.expireDue()).toEqual([]);
    expect(inventory.available('A')).toBe(6);
  });

  it('expires at exactly expiresAt and releases its stock', () => {
    const { orders, inventory, time } = services();
    const { id } = orders.create({
      lines: [
        { sku: 'A', quantity: 4 },
        { sku: 'B', quantity: 3 },
      ],
    });
    time.at(30);
    expect(orders.get(id)).toMatchObject({
      status: 'expired',
      updatedAt: '2026-01-01T12:30:00.000Z',
    });
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 0 });
    expect(inventory.level('B')).toEqual({ sku: 'B', onHand: 3, reserved: 0 });
  });

  it('stamps updatedAt with expiresAt however late the expiry is noticed', () => {
    const { orders, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    time.at(60 * 24 * 3);
    expect(orders.get(id)).toMatchObject({
      status: 'expired',
      updatedAt: '2026-01-01T12:30:00.000Z',
      expiresAt: '2026-01-01T12:30:00.000Z',
    });
  });

  it('expires on a custom window', () => {
    const { orders, time } = services({ orderTtlMinutes: 5 });
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    time.at(4);
    expect(orders.get(id).status).toBe('pending');
    time.at(5);
    expect(orders.get(id)).toMatchObject({
      status: 'expired',
      updatedAt: '2026-01-01T12:05:00.000Z',
    });
  });

  it('shows due orders as expired in the list', () => {
    const { orders, inventory, time } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    time.at(30);
    expect(orders.list().map((o) => o.status)).toEqual(['expired']);
    expect(inventory.available('A')).toBe(10);
  });

  it('refuses to pay a due order, and expires it', () => {
    const { orders, inventory, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    time.at(30);
    expect(() => orders.pay(id)).toThrow(
      new ConflictError(`order ${id} is expired; only a pending order can be paid`),
    );
    expect(orders.get(id).status).toBe('expired');
    expect(inventory.available('A')).toBe(10);
  });

  it('refuses to cancel a due order, and releases its stock only once', () => {
    const { orders, inventory, time } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 2 }] }); // stays reserved
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 4 }] });
    time.at(29);
    orders.pay('ord_1'); // paid orders keep their stock
    time.at(30);
    expect(() => orders.cancel(id)).toThrow(
      new ConflictError(`order ${id} is expired; only a pending or paid order can be cancelled`),
    );
    expect(() => orders.cancel(id)).toThrow(ConflictError);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 2 });
  });

  it('never expires paid or cancelled orders', () => {
    const { orders, inventory, time } = services();
    const paid = orders.create({ lines: [{ sku: 'A', quantity: 3 }] });
    const cancelled = orders.create({ lines: [{ sku: 'B', quantity: 1 }] });
    time.at(10);
    orders.pay(paid.id);
    orders.cancel(cancelled.id);
    time.at(1000);
    expect(orders.expireDue()).toEqual([]);
    expect(orders.get(paid.id)).toMatchObject({
      status: 'paid',
      updatedAt: '2026-01-01T12:10:00.000Z',
    });
    expect(orders.get(cancelled.id)).toMatchObject({
      status: 'cancelled',
      updatedAt: '2026-01-01T12:10:00.000Z',
    });
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 3 });
    expect(inventory.level('B')).toEqual({ sku: 'B', onHand: 3, reserved: 0 });
  });

  it('refuses to cancel an order twice, so it releases its stock once', () => {
    const { orders, inventory } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 5 }] });
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    orders.cancel(id);
    expect(() => orders.cancel(id)).toThrow(ConflictError);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 5 });
  });
});

describe('OrderService.expireDue', () => {
  it('expires every due pending order, oldest first, and leaves the rest', () => {
    const { orders, inventory, time } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 1 }] }); // ord_1, due at 30
    time.at(5);
    orders.create({ lines: [{ sku: 'A', quantity: 2 }] }); // ord_2, due at 35
    time.at(10);
    orders.create({ lines: [{ sku: 'B', quantity: 1 }] }); // ord_3, due at 40
    time.at(35);
    const expired = orders.expireDue();
    expect(expired.map((o) => [o.id, o.status, o.updatedAt])).toEqual([
      ['ord_1', 'expired', '2026-01-01T12:30:00.000Z'],
      ['ord_2', 'expired', '2026-01-01T12:35:00.000Z'],
    ]);
    expect(orders.get('ord_3').status).toBe('pending');
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 0 });
    expect(inventory.level('B')).toEqual({ sku: 'B', onHand: 3, reserved: 1 });
  });

  it('releases nothing more for an order a read already expired', () => {
    const { orders, inventory, time } = services();
    orders.create({ lines: [{ sku: 'A', quantity: 3 }] }); // ord_1
    orders.create({ lines: [{ sku: 'A', quantity: 4 }] }); // ord_2
    time.at(30);
    expect(orders.get('ord_1').status).toBe('expired');
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 4 });
    expect(orders.expireDue().map((o) => o.id)).toEqual(['ord_2']);
    expect(orders.expireDue()).toEqual([]);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 10, reserved: 0 });
  });

  it('frees the stock for new orders', () => {
    const { orders, time } = services();
    orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    expect(() => orders.create({ lines: [{ sku: 'B', quantity: 1 }] })).toThrow(ConflictError);
    time.at(30);
    orders.expireDue();
    expect(orders.create({ lines: [{ sku: 'B', quantity: 3 }] }).status).toBe('pending');
  });

  it('frees the stock for a new order without waiting for the sweep', () => {
    const { orders, time } = services();
    const first = orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    time.at(29);
    expect(() => orders.create({ lines: [{ sku: 'B', quantity: 3 }] })).toThrow(ConflictError);
    time.at(31);
    const second = orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    expect(second.status).toBe('pending');
    expect(second.createdAt).toBe('2026-01-01T12:31:00.000Z');
    expect(orders.get(first.id)).toMatchObject({
      status: 'expired',
      updatedAt: '2026-01-01T12:30:00.000Z',
    });
    expect(orders.expireDue()).toEqual([]);
  });

  it('hands out copies', () => {
    const { orders, time } = services();
    const { id } = orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    time.at(30);
    const [expired] = orders.expireDue();
    if (!expired) throw new Error('expected an expired order');
    expired.status = 'pending';
    expect(orders.get(id).status).toBe('expired');
  });
});

describe('HTTP API: order expiry', () => {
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
    const { request } = await start({ orderTtlMinutes: 15 });
    const created = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    expect(created.body).toMatchObject({
      createdAt: '2026-01-01T12:00:00.000Z',
      expiresAt: '2026-01-01T12:15:00.000Z',
    });
  });

  it('answers the sweep with the ids it expired, oldest first', async () => {
    const { request, time } = await start();
    expect(await request('POST', '/orders/expire')).toEqual({
      status: 200,
      body: { expired: [] },
    });
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    time.at(1);
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 3 }] });
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    await request('POST', '/orders/ord_3/pay');
    time.at(31);
    expect(await request('POST', '/orders/expire')).toEqual({
      status: 200,
      body: { expired: ['ord_1', 'ord_2'] },
    });
    expect(await request('POST', '/orders/expire')).toEqual({
      status: 200,
      body: { expired: [] },
    });
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
  });

  it('expires a due order on read, and the sweep then skips it', async () => {
    const { request, time } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 2 }] });
    time.at(30);
    expect(await request('GET', '/orders/ord_1')).toMatchObject({
      status: 200,
      body: { status: 'expired', updatedAt: '2026-01-01T12:30:00.000Z' },
    });
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
    expect((await request('POST', '/orders/expire')).body).toEqual({ expired: [] });
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
  });

  it.each(['pay', 'cancel'])('answers 409 to %s on a due order', async (action) => {
    const { request, time } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 2 }] });
    time.at(30);
    const res = await request('POST', `/orders/ord_1/${action}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/^order ord_1 is expired; /);
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
  });

  it('answers 404 for an unknown order', async () => {
    const { request } = await start();
    expect(await request('GET', '/orders/ord_9')).toEqual({
      status: 404,
      body: { error: 'order ord_9 not found' },
    });
  });
});
