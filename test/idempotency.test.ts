import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ConflictError, ValidationError } from '../src/errors.ts';
import { startApp, TEST_SEED } from './helpers.ts';

describe('OrderService.create with an idempotency key', () => {
  const services = () => createApp({ seed: structuredClone(TEST_SEED) });
  const order = { lines: [{ sku: 'A', quantity: 2 }] };

  it('answers a retry with the order the first request placed, as it is now', () => {
    const { orders, inventory } = services();
    const first = orders.create(order, 'k1');
    orders.pay(first.id);
    const again = orders.create(structuredClone(order), 'k1');
    expect(again).toMatchObject({ id: first.id, status: 'paid' });
    expect(orders.list()).toHaveLength(1);
    expect(inventory.available('A')).toBe(8);
  });

  it('hands out a copy on a retry', () => {
    const { orders } = services();
    orders.create(order, 'k1');
    orders.create(order, 'k1').lines[0]!.quantity = 99;
    expect(orders.get('ord_1').lines[0]!.quantity).toBe(2);
  });

  it('rejects the same key with different lines and places nothing', () => {
    const { orders, inventory } = services();
    orders.create(order, 'k1');
    const different = [
      { lines: [{ sku: 'A', quantity: 3 }] },
      { lines: [{ sku: 'B', quantity: 2 }] },
      { lines: [...order.lines, { sku: 'B', quantity: 1 }] },
    ];
    for (const input of different) expect(() => orders.create(input, 'k1')).toThrow(ConflictError);
    // The same lines in another order are a different body.
    const two = { lines: [{ sku: 'A', quantity: 1 }, { sku: 'B', quantity: 1 }] };
    orders.create(two, 'k2');
    expect(() => orders.create({ lines: [...two.lines].reverse() }, 'k2')).toThrow(ConflictError);
    expect(orders.list()).toHaveLength(2);
    expect(inventory.available('A')).toBe(7);
  });

  it('does not remember a request that failed', () => {
    const { orders, inventory } = services();
    expect(() => orders.create({ lines: [{ sku: 'C', quantity: 1 }] }, 'k1')).toThrow(
      ConflictError,
    );
    inventory.receive('C', 1);
    expect(orders.create({ lines: [{ sku: 'C', quantity: 1 }] }, 'k1').id).toBe('ord_1');

    expect(() => orders.create({ lines: [] }, 'k2')).toThrow(ValidationError);
    expect(orders.create(order, 'k2').id).toBe('ord_2');
  });

  it('accepts keys of 1 to 255 characters', () => {
    const { orders, inventory } = services();
    expect(() => orders.create(order, '')).toThrow(ValidationError);
    expect(() => orders.create(order, 'x'.repeat(256))).toThrow(ValidationError);
    expect(orders.list()).toHaveLength(0);
    expect(inventory.available('A')).toBe(10);
    expect(orders.create(order, 'x').id).toBe('ord_1');
    expect(orders.create(order, 'x'.repeat(255)).id).toBe('ord_2');
  });

  it('places a new order every time without a key', () => {
    const { orders } = services();
    expect(orders.create(order).id).toBe('ord_1');
    expect(orders.create(order).id).toBe('ord_2');
  });
});

describe('POST /orders with an Idempotency-Key header', () => {
  let running: Awaited<ReturnType<typeof startApp>> | undefined;
  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  async function start() {
    running = await startApp();
    const { port } = running;
    const post = async (body: unknown, key?: string) => {
      const res = await fetch(`http://127.0.0.1:${port}/orders`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(key === undefined ? {} : { 'Idempotency-Key': key }),
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    return { ...running, post };
  }

  const order = { lines: [{ sku: 'A', quantity: 2 }] };

  it('places the order once and answers a retry with it', async () => {
    const { post, request, app } = await start();
    const first = await post(order, 'retry-me');
    expect(first).toMatchObject({ status: 201, body: { id: 'ord_1', status: 'pending' } });
    await request('POST', '/orders/ord_1/pay');
    const again = await post(order, 'retry-me');
    expect(again).toMatchObject({ status: 201, body: { id: 'ord_1', status: 'paid' } });
    expect(app.orders.list()).toHaveLength(1);
    expect(app.inventory.available('A')).toBe(8);
  });

  it('answers 409 for the same key with a different body', async () => {
    const { post, app } = await start();
    await post(order, 'k');
    expect((await post({ lines: [{ sku: 'A', quantity: 1 }] }, 'k')).status).toBe(409);
    expect(app.orders.list()).toHaveLength(1);
    expect(app.inventory.available('A')).toBe(8);
  });

  it('places the order when a failed request is retried after the cause is fixed', async () => {
    const { post, app } = await start();
    const cherry = { lines: [{ sku: 'C', quantity: 1 }] };
    expect((await post(cherry, 'k')).status).toBe(409);
    app.inventory.receive('C', 1);
    expect(await post(cherry, 'k')).toMatchObject({ status: 201, body: { id: 'ord_1' } });
  });

  it('answers 400 for an empty or too long key', async () => {
    const { post, app } = await start();
    expect((await post(order, '')).status).toBe(400);
    expect((await post(order, 'k'.repeat(256))).status).toBe(400);
    expect(app.orders.list()).toHaveLength(0);
    expect((await post(order, 'k'.repeat(255))).status).toBe(201);
  });

  it('places two orders for two identical requests without a key', async () => {
    const { post, app } = await start();
    expect((await post(order)).body).toMatchObject({ id: 'ord_1' });
    expect((await post(order)).body).toMatchObject({ id: 'ord_2' });
    expect(app.inventory.available('A')).toBe(6);
  });
});
