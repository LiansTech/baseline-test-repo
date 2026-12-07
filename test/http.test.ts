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

  describe('POST /orders with a malformed body', () => {
    async function rejects(body: unknown) {
      const { port } = running ?? (await start());
      const res = await fetch(`http://127.0.0.1:${port}/orders`, {
        method: 'POST',
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string; details: unknown };
      expect(json.error).toBe('invalid order');
      return json.details;
    }

    it.each([
      ['missing', undefined],
      ['null', null],
      ['a list', [{ sku: 'A', quantity: 1 }]],
      ['a string', 'lines'],
      ['a number', 5],
    ])('reports body when the body is %s', async (_label, body) => {
      expect(await rejects(body)).toEqual([{ path: 'body', message: 'must be a JSON object' }]);
    });

    it.each([
      ['missing', {}],
      ['not a list', { lines: 5 }],
      ['an object', { lines: { sku: 'A', quantity: 1 } }],
    ])('reports lines when lines is %s', async (_label, body) => {
      expect(await rejects(body)).toEqual([
        { path: 'lines', message: 'must be a list of order lines' },
      ]);
    });

    it('reports lines when lines is empty', async () => {
      expect(await rejects({ lines: [] })).toEqual([
        { path: 'lines', message: 'must have at least one line' },
      ]);
    });

    it('reports a sku that is not a non-empty string', async () => {
      const details = await rejects({
        lines: [
          { sku: 'A', quantity: 1 },
          { sku: 5, quantity: 1 },
          { sku: '', quantity: 1 },
          { quantity: 1 },
        ],
      });
      expect(details).toEqual([
        { path: 'lines[1].sku', message: 'must be a non-empty string' },
        { path: 'lines[2].sku', message: 'must be a non-empty string' },
        { path: 'lines[3].sku', message: 'must be a non-empty string' },
      ]);
    });

    it('reports a quantity that is not a positive whole number', async () => {
      const details = await rejects({
        lines: [
          { sku: 'A', quantity: 0 },
          { sku: 'A', quantity: -1 },
          { sku: 'A', quantity: 1.5 },
          { sku: 'A', quantity: '2' },
          { sku: 'A' },
          { sku: 'A', quantity: 1 },
        ],
      });
      expect(details).toEqual(
        [0, 1, 2, 3, 4].map((i) => ({
          path: `lines[${i}].quantity`,
          message: 'must be a positive whole number',
        })),
      );
    });

    it('reports every problem on every bad line', async () => {
      const details = await rejects({
        lines: [{ sku: 5, quantity: 0 }, 'A', { sku: 'B', quantity: 1 }, { sku: null }],
      });
      expect(details).toEqual([
        { path: 'lines[0].sku', message: 'must be a non-empty string' },
        { path: 'lines[0].quantity', message: 'must be a positive whole number' },
        { path: 'lines[1].sku', message: 'must be a non-empty string' },
        { path: 'lines[1].quantity', message: 'must be a positive whole number' },
        { path: 'lines[3].sku', message: 'must be a non-empty string' },
        { path: 'lines[3].quantity', message: 'must be a positive whole number' },
      ]);
    });

    it('reserves nothing when the body is rejected', async () => {
      const { request } = await start();
      await rejects({ lines: [{ sku: 'B', quantity: 3 }, { sku: 'A', quantity: 0 }] });
      expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
    });

    it('still answers 404 for an unknown SKU and 409 for too little stock', async () => {
      const { request } = await start();
      const unknown = await request('POST', '/orders', { lines: [{ sku: 'nope', quantity: 1 }] });
      expect(unknown).toEqual({ status: 404, body: { error: 'product nope not found' } });
      const short = await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 4 }] });
      expect(short.status).toBe(409);
      expect(short.body).not.toHaveProperty('details');
    });
  });
});
