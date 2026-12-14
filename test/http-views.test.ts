import { afterEach, describe, expect, it } from 'vitest';
import { startApp, TEST_SEED } from './helpers.ts';

let running: Awaited<ReturnType<typeof startApp>> | undefined;

async function start(options: Parameters<typeof startApp>[0] = {}) {
  running = await startApp(options);
  return running;
}

afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Req = Awaited<ReturnType<typeof startApp>>['request'];

async function availableOfA(request: Req) {
  const one = (await request('GET', '/products/A')).body;
  const list = (await request('GET', '/products')).body as unknown as Array<Record<string, unknown>>;
  const fromList = list.find((p) => p.sku === 'A');
  expect(fromList).toBeDefined();
  expect(fromList?.available).toBe(one.available);
  return one.available;
}

describe('HTTP views', () => {
  it('available follows reservations, payment and cancellation', async () => {
    const { request } = await start();
    const first = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 3 }] });
    expect(first.status).toBe(201);
    expect(await availableOfA(request)).toBe(7);

    const paid = await request('POST', `/orders/${String(first.body.id)}/pay`);
    expect(paid.status).toBe(200);
    expect(paid.body.status).toBe('paid');
    expect(await availableOfA(request)).toBe(7);

    const second = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
    expect(second.status).toBe(201);
    expect(await availableOfA(request)).toBe(5);
    const cancelled = await request('POST', `/orders/${String(second.body.id)}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');
    expect(await availableOfA(request)).toBe(7);
  });

  it('adds a formatted total to created and fetched orders', async () => {
    const { request } = await start();
    const created = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ totalCents: 1081, total: '$10.81' });
    const fetched = await request('GET', `/orders/${String(created.body.id)}`);
    expect(fetched.body).toMatchObject({ totalCents: 1081, total: '$10.81' });
  });

  it('shows an inactive product by sku but not in the list', async () => {
    const { request } = await start();
    const old = await request('GET', '/products/OLD');
    expect(old.status).toBe(200);
    expect(old.body).toMatchObject({ sku: 'OLD', active: false, price: '$5.00', available: 5 });
    const list = (await request('GET', '/products')).body as unknown as Array<{ sku: string }>;
    expect(list.map((p) => p.sku)).not.toContain('OLD');
  });

  it('formats a zero price as $0.00', async () => {
    const seed = structuredClone(TEST_SEED);
    seed.products.push({ sku: 'FREE', name: 'Freebie', priceCents: 0, active: true });
    seed.stock.push({ sku: 'FREE', onHand: 1 });
    const { request } = await start({ seed });
    expect((await request('GET', '/products/FREE')).body).toMatchObject({
      price: '$0.00',
      available: 1,
    });
  });
});
