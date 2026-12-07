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

  it('ships a paid order and answers with it, shaped like GET /orders/:id', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 2 }] });
    await request('POST', '/orders/ord_1/pay');

    const shipped = await request('POST', '/orders/ord_1/ship');
    expect(shipped.status).toBe(200);
    expect(shipped.body).toMatchObject({ id: 'ord_1', status: 'shipped', total: '$5.41' });
    expect(new Date(shipped.body.shippedAt as string).toISOString()).toBe(shipped.body.shippedAt);
    expect((await request('GET', '/orders/ord_1')).body).toEqual(shipped.body);
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 1 });
  });

  it('carries shippedAt as null until the order ships', async () => {
    const { request } = await start();
    const created = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    expect(created.body).toMatchObject({ shippedAt: null });
    const paid = await request('POST', '/orders/ord_1/pay');
    expect(paid.body).toMatchObject({ shippedAt: null });
  });

  it('refuses to ship an order that is not paid, and changes nothing', async () => {
    const { app, request } = await start();
    // ord_1 stays pending, ord_2 is cancelled, ord_3 is shipped already.
    for (let i = 0; i < 3; i++) {
      await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    }
    await request('POST', '/orders/ord_2/cancel');
    await request('POST', '/orders/ord_3/pay');
    await request('POST', '/orders/ord_3/ship');

    for (const id of ['ord_1', 'ord_2', 'ord_3']) {
      const before = (await request('GET', `/orders/${id}`)).body;
      const stockBefore = app.inventory.levels();
      const res = await request('POST', `/orders/${id}/ship`);
      expect(res.status).toBe(409);
      expect((await request('GET', `/orders/${id}`)).body).toEqual(before);
      expect(app.inventory.levels()).toEqual(stockBefore);
    }
  });

  it('refuses to cancel a shipped or cancelled order, and changes nothing', async () => {
    const { app, request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 3 }] });
    await request('POST', '/orders/ord_1/pay');
    await request('POST', '/orders/ord_1/ship');
    await request('POST', '/orders/ord_2/cancel');

    for (const id of ['ord_1', 'ord_2']) {
      const before = (await request('GET', `/orders/${id}`)).body;
      const stockBefore = app.inventory.levels();
      const res = await request('POST', `/orders/${id}/cancel`);
      expect(res.status).toBe(409);
      expect((await request('GET', `/orders/${id}`)).body).toEqual(before);
      expect(app.inventory.levels()).toEqual(stockBefore);
    }
  });

  it('answers 404 for an unknown order', async () => {
    const { request } = await start();
    expect((await request('GET', '/orders/ord_404')).status).toBe(404);
    expect((await request('POST', '/orders/ord_404/ship')).status).toBe(404);
    expect((await request('POST', '/orders/ord_404/pay')).status).toBe(404);
    expect((await request('POST', '/orders/ord_404/cancel')).status).toBe(404);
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
