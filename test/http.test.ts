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
    expect((await request('DELETE', '/health')).status).toBe(405);
  });

  it('rejects a body that is not JSON', async () => {
    const { port, request } = await start();
    const res = await fetch(`http://127.0.0.1:${port}/orders`, { method: 'POST', body: '{nope' });
    expect(res.status).toBe(400);
    expect(await request('GET', '/health')).toMatchObject({ status: 200 });
  });
});

describe('POST /orders with a malformed body', () => {
  const invalid = (...details: Array<{ path: string; message: string }>) => ({
    status: 400,
    body: { error: 'invalid order', details },
  });

  it('reports a missing body or one that is not an object at "body"', async () => {
    const { request } = await start();
    const notObject = invalid({ path: 'body', message: 'must be a JSON object' });
    expect(await request('POST', '/orders')).toEqual(notObject);
    expect(await request('POST', '/orders', null)).toEqual(notObject);
    expect(await request('POST', '/orders', [{ sku: 'A', quantity: 1 }])).toEqual(notObject);
    expect(await request('POST', '/orders', 'A')).toEqual(notObject);
  });

  it('reports missing, non-list or empty lines at "lines"', async () => {
    const { request } = await start();
    const notList = invalid({ path: 'lines', message: 'must be a list of order lines' });
    expect(await request('POST', '/orders', {})).toEqual(notList);
    expect(await request('POST', '/orders', { lines: 5 })).toEqual(notList);
    expect(await request('POST', '/orders', { lines: [] })).toEqual(
      invalid({ path: 'lines', message: 'must have at least one line' }),
    );
  });

  it('reports a bad sku at "lines[i].sku" instead of looking it up', async () => {
    const { request } = await start();
    const badSku = (i: number) => ({ path: `lines[${i}].sku`, message: 'must be a non-empty string' });
    const lines = [
      { sku: 'A', quantity: 1 },
      { sku: 5, quantity: 1 },
      { sku: '', quantity: 1 },
      { quantity: 1 },
    ];
    expect(await request('POST', '/orders', { lines })).toEqual(
      invalid(badSku(1), badSku(2), badSku(3)),
    );
  });

  it('reports a bad quantity at "lines[i].quantity"', async () => {
    const { request } = await start();
    const badQty = (i: number) => ({
      path: `lines[${i}].quantity`,
      message: 'must be a positive whole number',
    });
    const lines = [
      { sku: 'A', quantity: 0 },
      { sku: 'A', quantity: -1 },
      { sku: 'A', quantity: 1.5 },
      { sku: 'A', quantity: '2' },
      { sku: 'A' },
      { sku: 'A', quantity: 1 },
    ];
    expect(await request('POST', '/orders', { lines })).toEqual(
      invalid(badQty(0), badQty(1), badQty(2), badQty(3), badQty(4)),
    );
  });

  it('reports every problem on every line, and lines that are not objects', async () => {
    const { request } = await start();
    const lines = [{ sku: 7, quantity: 0 }, 'A', { sku: 'B', quantity: 1 }];
    expect(await request('POST', '/orders', { lines })).toEqual(
      invalid(
        { path: 'lines[0].sku', message: 'must be a non-empty string' },
        { path: 'lines[0].quantity', message: 'must be a positive whole number' },
        { path: 'lines[1]', message: 'must be an object with sku and quantity' },
      ),
    );
  });

  it('reserves nothing when the body is rejected', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }, { sku: 'A', quantity: 0 }] });
    expect((await request('GET', '/products/A')).body).toMatchObject({ available: 10 });
  });

  it('still places a valid body, and still answers 404 and 409 from the service', async () => {
    const { request } = await start();
    expect((await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] })).status).toBe(
      201,
    );
    expect(await request('POST', '/orders', { lines: [{ sku: 'nope', quantity: 1 }] })).toEqual({
      status: 404,
      body: { error: 'product nope not found' },
    });
    const short = await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 4 }] });
    expect(short.status).toBe(409);
    expect(short.body).not.toHaveProperty('details');
  });
});
