import { afterEach, describe, expect, it } from 'vitest';
import { KIT_SEED, startApp } from './helpers.ts';

let running: Awaited<ReturnType<typeof startApp>> | undefined;

async function start(options: Parameters<typeof startApp>[0] = {}) {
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

  it('sells kits: availability, ordering, a refused order and cancel', async () => {
    const { request } = await start({ seed: structuredClone(KIT_SEED) });
    const products = (await request('GET', '/products')).body as unknown as Array<{
      sku: string;
      available: number;
    }>;
    expect(products.map((p) => [p.sku, p.available])).toEqual([
      ['GIFT', 3],
      ['MUG', 5],
      ['STK', 7],
      ['TEE', 1],
    ]);
    expect((await request('GET', '/products/GIFT')).body).toMatchObject({
      sku: 'GIFT',
      price: '$19.99',
      available: 3,
      components: [
        { sku: 'MUG', quantity: 1 },
        { sku: 'STK', quantity: 2 },
      ],
    });

    const created = await request('POST', '/orders', { lines: [{ sku: 'GIFT', quantity: 2 }] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ subtotalCents: 3998, lines: [{ unitCents: 1999 }] });
    expect((await request('GET', '/products/GIFT')).body).toMatchObject({ available: 1 });
    expect((await request('GET', '/products/STK')).body).toMatchObject({ available: 3 });

    const refused = await request('POST', '/orders', {
      lines: [
        { sku: 'MUG', quantity: 1 },
        { sku: 'GIFT', quantity: 2 },
      ],
    });
    expect(refused.status).toBe(409);
    expect((await request('GET', '/products/MUG')).body).toMatchObject({ available: 3 });
    expect((await request('GET', '/products/GIFT')).body).toMatchObject({ available: 1 });

    expect((await request('POST', `/orders/${String(created.body.id)}/cancel`)).status).toBe(200);
    expect((await request('GET', '/products/GIFT')).body).toMatchObject({ available: 3 });
    expect((await request('GET', '/products/STK')).body).toMatchObject({ available: 7 });
  });

  it('reports a kit as unavailable once a component is no longer sold', async () => {
    const { app, request } = await start({ seed: structuredClone(KIT_SEED) });
    app.catalog.deactivate('MUG');
    expect((await request('GET', '/products/GIFT')).body).toMatchObject({ available: 0 });
    const products = (await request('GET', '/products')).body as unknown as Array<{
      sku: string;
      available: number;
    }>;
    expect(products.find((p) => p.sku === 'GIFT')).toMatchObject({ available: 0 });
    const refused = await request('POST', '/orders', { lines: [{ sku: 'GIFT', quantity: 1 }] });
    expect(refused.status).toBe(400);
  });
});
