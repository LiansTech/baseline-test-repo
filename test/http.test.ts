import { afterEach, describe, expect, it } from 'vitest';
import { KIT_SEED, startApp } from './helpers.ts';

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

describe('HTTP API with kits', () => {
  async function startKits() {
    running = await startApp({ seed: structuredClone(KIT_SEED) });
    return running;
  }
  const availability = async (request: (m: string, p: string) => Promise<{ body: unknown }>) =>
    Object.fromEntries(
      ((await request('GET', '/products')).body as Array<{ sku: string; available: number }>).map(
        (p) => [p.sku, p.available],
      ),
    );

  it('reports how many whole kits the components make up', async () => {
    const { request } = await startKits();
    expect(await availability(request)).toEqual({ GIFT: 3, MUG: 5, PEN: 1, STK: 7 });
    expect((await request('GET', '/products/GIFT')).body).toEqual({
      sku: 'GIFT',
      name: 'Gift set',
      priceCents: 2000,
      active: true,
      components: [
        { sku: 'MUG', quantity: 1 },
        { sku: 'STK', quantity: 2 },
      ],
      price: '$20.00',
      available: 3,
    });
  });

  it('orders kits, refuses one too many, and gives the units back on cancel', async () => {
    const { request } = await startKits();
    const created = await request('POST', '/orders', { lines: [{ sku: 'GIFT', quantity: 2 }] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ subtotalCents: 4000, total: '$43.24' });
    expect(await availability(request)).toEqual({ GIFT: 1, MUG: 3, PEN: 1, STK: 3 });

    const refused = await request('POST', '/orders', {
      lines: [
        { sku: 'MUG', quantity: 1 },
        { sku: 'GIFT', quantity: 2 },
      ],
    });
    expect(refused.status).toBe(409);
    expect(await availability(request)).toEqual({ GIFT: 1, MUG: 3, PEN: 1, STK: 3 });

    const id = created.body.id as string;
    expect((await request('POST', `/orders/${id}/cancel`)).status).toBe(200);
    expect(await availability(request)).toEqual({ GIFT: 3, MUG: 5, PEN: 1, STK: 7 });
  });
});
