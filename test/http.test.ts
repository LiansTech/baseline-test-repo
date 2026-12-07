import { afterEach, describe, expect, it } from 'vitest';
import { startApp, TEST_SEED } from './helpers.ts';

let running: Awaited<ReturnType<typeof startApp>> | undefined;

async function start(options?: Parameters<typeof startApp>[0]) {
  running = await startApp(options);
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

  describe('GET /orders', () => {
    async function withOrders(n: number) {
      const seed = structuredClone(TEST_SEED);
      seed.stock = [{ sku: 'A', onHand: 100 }];
      const app = await start({ seed });
      for (let i = 0; i < n; i++) {
        await app.request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
      }
      return app;
    }
    const ids = (body: Record<string, unknown>) =>
      (body.orders as Array<{ id: string }>).map((order) => order.id);

    it('lists every order oldest first, shaped like GET /orders/:id', async () => {
      const { request } = await withOrders(3);
      const { status, body } = await request('GET', '/orders');
      expect(status).toBe(200);
      expect(body.count).toBe(3);
      expect(ids(body)).toEqual(['ord_1', 'ord_2', 'ord_3']);
      expect((body.orders as unknown[])[0]).toEqual((await request('GET', '/orders/ord_1')).body);
    });

    it('answers an empty list when there are no orders', async () => {
      const { request } = await start();
      expect(await request('GET', '/orders')).toEqual({
        status: 200,
        body: { orders: [], count: 0 },
      });
    });

    it('filters by status and counts the matches before paging', async () => {
      const { request } = await withOrders(4);
      await request('POST', '/orders/ord_2/pay');
      await request('POST', '/orders/ord_3/cancel');
      await request('POST', '/orders/ord_4/pay');

      const paid = (await request('GET', '/orders?status=paid')).body;
      expect(ids(paid)).toEqual(['ord_2', 'ord_4']);
      expect(paid.count).toBe(2);
      expect(ids((await request('GET', '/orders?status=pending')).body)).toEqual(['ord_1']);
      expect(ids((await request('GET', '/orders?status=cancelled')).body)).toEqual(['ord_3']);

      const page = (await request('GET', '/orders?status=paid&limit=1&offset=1')).body;
      expect(ids(page)).toEqual(['ord_4']);
      expect(page.count).toBe(2);
    });

    it('pages with limit and offset', async () => {
      const { request } = await withOrders(5);
      const page = (await request('GET', '/orders?limit=2&offset=1')).body;
      expect(ids(page)).toEqual(['ord_2', 'ord_3']);
      expect(page.count).toBe(5);
      expect(ids((await request('GET', '/orders?offset=4')).body)).toEqual(['ord_5']);
      const past = (await request('GET', '/orders?offset=10')).body;
      expect(past).toEqual({ orders: [], count: 5 });
    });

    it('defaults limit to 20 and accepts up to 100', async () => {
      const { request } = await withOrders(21);
      const first = (await request('GET', '/orders')).body;
      expect(ids(first)).toHaveLength(20);
      expect(first.count).toBe(21);
      expect(ids((await request('GET', '/orders?limit=100')).body)).toHaveLength(21);
    });

    it.each([
      'status=shipped',
      'status=',
      'status=PAID',
      'limit=0',
      'limit=101',
      'limit=-1',
      'limit=1.5',
      'limit=abc',
      'limit=',
      'limit=+5',
      'limit=1e1',
      'offset=-1',
      'offset=0.5',
      'offset=abc',
      'offset=',
    ])('rejects %s with 400', async (query) => {
      const { request } = await start();
      const { status, body } = await request('GET', `/orders?${query}`);
      expect(status).toBe(400);
      expect(body.error).toEqual(expect.any(String));
    });
  });
});
