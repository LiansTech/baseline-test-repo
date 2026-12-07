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

  it('changes the lines of a pending order', async () => {
    const { app, request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
    app.catalog.setPrice('A', 1200);
    const changed = await request('PATCH', '/orders/ord_1', {
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'B', quantity: 2 },
      ],
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      id: 'ord_1',
      status: 'pending',
      lines: [
        { sku: 'A', name: 'Apple', quantity: 1, unitCents: 1000, lineCents: 1000 },
        { sku: 'B', name: 'Banana', quantity: 2, unitCents: 250, lineCents: 500 },
      ],
      subtotalCents: 1500,
      taxCents: 122,
      totalCents: 1622,
      total: '$16.22',
    });
    expect(changed.body).toEqual((await request('GET', '/orders/ord_1')).body);
    expect((await request('GET', '/products/A')).body).toMatchObject({ available: 9 });
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 1 });
  });

  it('refuses order changes with the right status, changing nothing', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
    const before = (await request('GET', '/orders/ord_1')).body;
    const patch = (lines: unknown) => request('PATCH', '/orders/ord_1', { lines });

    const unknown = await request('PATCH', '/orders/ord_9', { lines: [{ sku: 'A', quantity: 1 }] });
    expect(unknown.status).toBe(404);
    expect((await patch([])).status).toBe(400);
    expect((await patch([{ sku: 'A', quantity: 0 }])).status).toBe(400);
    expect((await patch([{ sku: 'OLD', quantity: 1 }])).status).toBe(400);
    expect((await patch([{ sku: 'nope', quantity: 1 }])).status).toBe(404);
    // A could drop to 1, but C has no stock: the whole change is refused.
    const short = await patch([
      { sku: 'A', quantity: 1 },
      { sku: 'C', quantity: 1 },
    ]);
    expect(short.status).toBe(409);
    expect((await request('PATCH', '/orders/ord_1')).status).toBe(400);
    expect((await request('GET', '/orders/ord_1')).body).toEqual(before);
    expect((await request('GET', '/products/A')).body).toMatchObject({ available: 8 });

    await request('POST', '/orders/ord_1/pay');
    expect((await patch([{ sku: 'A', quantity: 1 }])).status).toBe(409);
  });

  it('answers 404 for an unknown order', async () => {
    const { request } = await start();
    expect((await request('GET', '/orders/ord_9')).status).toBe(404);
    expect((await request('POST', '/orders/ord_9/pay')).status).toBe(404);
    expect((await request('POST', '/orders/ord_9/cancel')).status).toBe(404);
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
