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

  describe('GET /orders', () => {
    /** Places `n` orders of one Apple each, cancelling each so stock never runs out. */
    function placeCancelled(app: Awaited<ReturnType<typeof startApp>>['app'], n: number) {
      for (let i = 0; i < n; i++) {
        app.orders.cancel(app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] }).id);
      }
    }

    it('lists every order oldest first, shaped like GET /orders/:id', async () => {
      const { request } = await start();
      await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
      await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 1 }] });
      const one = await request('GET', '/orders/ord_1');
      const two = await request('GET', '/orders/ord_2');

      expect(await request('GET', '/orders')).toEqual({
        status: 200,
        body: { orders: [one.body, two.body], count: 2 },
      });
    });

    it('answers an empty list when there are no orders', async () => {
      const { request } = await start();
      expect(await request('GET', '/orders')).toEqual({
        status: 200,
        body: { orders: [], count: 0 },
      });
    });

    it('keeps only orders in the given status, counting before paging', async () => {
      const { request } = await start();
      for (let i = 0; i < 4; i++) {
        await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
      }
      await request('POST', '/orders/ord_2/pay');
      await request('POST', '/orders/ord_3/cancel');
      await request('POST', '/orders/ord_4/pay');

      const ids = (body: Record<string, unknown>) =>
        (body.orders as Array<{ id: string; status: string }>).map((o) => `${o.id}:${o.status}`);

      const paid = await request('GET', '/orders?status=paid');
      expect(ids(paid.body)).toEqual(['ord_2:paid', 'ord_4:paid']);
      expect(paid.body.count).toBe(2);

      const pending = await request('GET', '/orders?status=pending');
      expect(ids(pending.body)).toEqual(['ord_1:pending']);
      expect(pending.body.count).toBe(1);

      const cancelled = await request('GET', '/orders?status=cancelled');
      expect(ids(cancelled.body)).toEqual(['ord_3:cancelled']);

      const pagedPaid = await request('GET', '/orders?status=paid&limit=1&offset=1');
      expect(ids(pagedPaid.body)).toEqual(['ord_4:paid']);
      expect(pagedPaid.body.count).toBe(2);
    });

    it('pages with limit and offset, defaulting to the first 20', async () => {
      const { app, request } = await start();
      placeCancelled(app, 25);
      const ids = (body: Record<string, unknown>) =>
        (body.orders as Array<{ id: string }>).map((o) => o.id);
      const range = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, i) => `ord_${from + i}`);

      const first = await request('GET', '/orders');
      expect(ids(first.body)).toEqual(range(1, 20));
      expect(first.body.count).toBe(25);

      const page = await request('GET', '/orders?limit=5&offset=10');
      expect(ids(page.body)).toEqual(range(11, 15));
      expect(page.body.count).toBe(25);

      const tail = await request('GET', '/orders?limit=100&offset=20');
      expect(ids(tail.body)).toEqual(range(21, 25));

      const past = await request('GET', '/orders?offset=25');
      expect(past.body).toEqual({ orders: [], count: 25 });

      expect(ids((await request('GET', '/orders?limit=1&offset=0')).body)).toEqual(['ord_1']);
    });

    it.each([
      ['an unknown status', 'status=shipped'],
      ['an empty status', 'status='],
      ['a differently cased status', 'status=PAID'],
      ['a zero limit', 'limit=0'],
      ['a limit over 100', 'limit=101'],
      ['a negative limit', 'limit=-1'],
      ['a fractional limit', 'limit=1.5'],
      ['a non-numeric limit', 'limit=ten'],
      ['an empty limit', 'limit='],
      ['an exponent limit', 'limit=1e1'],
      ['a padded limit', 'limit=%2010'],
      ['a negative offset', 'offset=-1'],
      ['a fractional offset', 'offset=0.5'],
      ['a non-numeric offset', 'offset=abc'],
      ['an empty offset', 'offset='],
    ])('rejects %s with 400', async (_name, query) => {
      const { request } = await start();
      const { status, body } = await request('GET', `/orders?${query}`);
      expect(status).toBe(400);
      expect(body).toEqual({ error: expect.any(String) });
    });

    it('accepts the edges of the allowed ranges', async () => {
      const { request } = await start();
      for (const query of ['limit=1', 'limit=100', 'offset=0', 'status=pending']) {
        expect((await request('GET', `/orders?${query}`)).status).toBe(200);
      }
    });
  });
});
