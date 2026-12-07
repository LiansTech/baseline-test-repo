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

describe('GET /orders', () => {
  /** Places `n` orders of one Apple each: ord_1 .. ord_n. */
  async function placeOrders(request: (m: string, p: string, b?: unknown) => Promise<unknown>, n: number) {
    for (let i = 0; i < n; i++) await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
  }

  const ids = (body: Record<string, unknown>) =>
    (body.orders as Array<{ id: string }>).map((order) => order.id);

  it('lists nothing when there are no orders', async () => {
    const { request } = await start();
    expect(await request('GET', '/orders')).toEqual({ status: 200, body: { orders: [], count: 0 } });
  });

  it('lists every order oldest first, shaped like GET /orders/:id', async () => {
    const { request } = await start();
    await placeOrders(request, 3);
    const { status, body } = await request('GET', '/orders');
    expect(status).toBe(200);
    expect(body.count).toBe(3);
    expect(ids(body)).toEqual(['ord_1', 'ord_2', 'ord_3']);
    expect((body.orders as unknown[])[0]).toEqual((await request('GET', '/orders/ord_1')).body);
  });

  it('keeps only orders in the given status', async () => {
    const { request } = await start();
    await placeOrders(request, 4);
    await request('POST', '/orders/ord_2/pay');
    await request('POST', '/orders/ord_4/pay');
    await request('POST', '/orders/ord_3/cancel');

    const paid = await request('GET', '/orders?status=paid');
    expect(ids(paid.body)).toEqual(['ord_2', 'ord_4']);
    expect(paid.body.count).toBe(2);
    expect(ids((await request('GET', '/orders?status=pending')).body)).toEqual(['ord_1']);
    expect(ids((await request('GET', '/orders?status=cancelled')).body)).toEqual(['ord_3']);
  });

  it('pages with limit and offset; count ignores paging', async () => {
    const { request } = await start();
    await placeOrders(request, 5);

    const page = await request('GET', '/orders?limit=2&offset=1');
    expect(ids(page.body)).toEqual(['ord_2', 'ord_3']);
    expect(page.body.count).toBe(5);
    expect(ids((await request('GET', '/orders?limit=2&offset=4')).body)).toEqual(['ord_5']);
    expect(await request('GET', '/orders?offset=5')).toEqual({
      status: 200,
      body: { orders: [], count: 5 },
    });
  });

  it('pages within the status filter', async () => {
    const { request } = await start();
    await placeOrders(request, 5);
    for (const id of ['ord_1', 'ord_3', 'ord_5']) await request('POST', `/orders/${id}/pay`);
    const { body } = await request('GET', '/orders?status=paid&limit=1&offset=1');
    expect(ids(body)).toEqual(['ord_3']);
    expect(body.count).toBe(3);
  });

  it('returns at most 20 orders by default and accepts a limit of 100', async () => {
    const { request } = await start();
    // Stock of A is 10; cancelling gives it back so we can place more.
    for (let i = 1; i <= 25; i++) {
      await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
      await request('POST', `/orders/ord_${i}/cancel`);
    }
    const first = await request('GET', '/orders');
    expect(ids(first.body)).toHaveLength(20);
    expect(first.body.count).toBe(25);
    expect(ids((await request('GET', '/orders?limit=100')).body)).toHaveLength(25);
    expect(ids((await request('GET', '/orders?limit=1')).body)).toEqual(['ord_1']);
  });

  it.each([
    'status=shipped',
    'status=',
    'status=PAID',
    'status=paid&status=pending',
    'limit=0',
    'limit=101',
    'limit=-1',
    'limit=',
    'limit=abc',
    'limit=5.0',
    'limit=1.5',
    'limit=1e1',
    'limit=0x10',
    'limit=+5',
    'limit= 5',
    'limit=5&limit=6',
    'offset=-1',
    'offset=',
    'offset=abc',
    'offset=1.5',
    'offset=1e1',
    'offset=0x10',
    'offset=99999999999999999999',
    'offset=1&offset=2',
  ])('rejects %s with 400', async (query) => {
    const { request } = await start();
    const { status, body } = await request('GET', `/orders?${query}`);
    expect(status).toBe(400);
    expect(body.error).toEqual(expect.any(String));
  });

  it('names the real upper bound when offset is beyond the safe-integer range', async () => {
    const { request } = await start();
    const { status, body } = await request('GET', '/orders?offset=99999999999999999999');
    expect(status).toBe(400);
    expect(body.error).toBe(`offset must be a whole number from 0 to ${Number.MAX_SAFE_INTEGER}`);
  });
});
