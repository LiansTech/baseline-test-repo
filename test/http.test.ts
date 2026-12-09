import { afterEach, describe, expect, it } from 'vitest';
import { startApp } from './helpers.ts';

let running: Awaited<ReturnType<typeof startApp>> | undefined;

async function start() {
  running = await startApp();
  return running;
}

afterEach(async () => {
  await running?.close();
  running = undefined;
});

describe('HTTP API', () => {
  it('answers the health check', async () => {
    const { request } = await start();
    expect(await request('GET', '/health')).toEqual({ status: 200, body: { ok: true } });
  });

  it('lists active products with price and availability', async () => {
    const { request } = await start();
    const { status, body } = await request('GET', '/products');
    expect(status).toBe(200);
    expect(body).toEqual([
      { sku: 'A', name: 'Apple', priceCents: 1000, active: true, price: '$10.00', available: 10 },
      { sku: 'B', name: 'Banana', priceCents: 250, active: true, price: '$2.50', available: 3 },
      { sku: 'C', name: 'Cherry', priceCents: 1999, active: true, price: '$19.99', available: 0 },
    ]);
  });

  it('returns one product, or 404', async () => {
    const { request } = await start();
    expect((await request('GET', '/products/B')).body).toMatchObject({ sku: 'B', available: 3 });
    expect((await request('GET', '/products/nope')).status).toBe(404);
  });

  it('places, reads, pays and cancels an order', async () => {
    const { request } = await start();
    const created = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ id: 'ord_1', status: 'pending', total: '$21.62' });

    expect((await request('GET', '/orders/ord_1')).body).toMatchObject({ status: 'pending' });
    expect((await request('POST', '/orders/ord_1/pay')).body).toMatchObject({ status: 'paid' });
    expect((await request('POST', '/orders/ord_1/cancel')).body).toMatchObject({
      status: 'cancelled',
    });
  });

  it('maps errors to status codes', async () => {
    const { request } = await start();
    expect((await request('POST', '/orders', { lines: [{ sku: 'C', quantity: 1 }] })).status).toBe(
      409,
    );
    expect((await request('POST', '/orders', { lines: [] })).status).toBe(400);
    expect((await request('GET', '/nowhere')).status).toBe(404);
    expect(await request('GET', '/orders/ord_99')).toEqual({
      status: 404,
      body: { error: 'order ord_99 not found' },
    });
    expect((await request('DELETE', '/health')).status).toBe(405);
  });

  it('answers 400 with every problem in a malformed order body', async () => {
    const { port, request } = await start();
    const empty = await fetch(`http://127.0.0.1:${port}/orders`, { method: 'POST' });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({
      error: 'invalid order',
      details: [{ path: 'body', message: 'must be a JSON object' }],
    });

    expect(await request('POST', '/orders', ['A'])).toEqual({
      status: 400,
      body: { error: 'invalid order', details: [{ path: 'body', message: 'must be a JSON object' }] },
    });
    expect(await request('POST', '/orders', { lines: 5 })).toEqual({
      status: 400,
      body: {
        error: 'invalid order',
        details: [{ path: 'lines', message: 'must be a list of order lines' }],
      },
    });
    expect(
      await request('POST', '/orders', {
        lines: [
          { sku: 'A', quantity: 1.5 },
          { sku: 5, quantity: 1 },
        ],
      }),
    ).toEqual({
      status: 400,
      body: {
        error: 'invalid order',
        details: [
          { path: 'lines[0].quantity', message: 'must be a positive whole number' },
          { path: 'lines[1].sku', message: 'must be a non-empty string' },
        ],
      },
    });
  });

  it('still answers 404 for an unknown SKU and 409 for too little stock', async () => {
    const { request } = await start();
    expect(await request('POST', '/orders', { lines: [{ sku: 'nope', quantity: 1 }] })).toEqual({
      status: 404,
      body: { error: 'product nope not found' },
    });
    const short = await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 4 }] });
    expect(short.status).toBe(409);
    expect(short.body).not.toHaveProperty('details');
  });

  it('rejects a body that is not JSON', async () => {
    const { port, request } = await start();
    const res = await fetch(`http://127.0.0.1:${port}/orders`, { method: 'POST', body: '{nope' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'body is not valid JSON',
      details: [{ path: 'body', message: 'must be valid JSON' }],
    });
    expect(await request('GET', '/health')).toMatchObject({ status: 200 });
  });
});
