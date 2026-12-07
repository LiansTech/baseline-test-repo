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

  it('refunds part of a paid order and lists its refunds', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 3 }] });
    await request('POST', '/orders/ord_1/pay');
    expect((await request('GET', '/orders/ord_1')).body).toMatchObject({ refundedCents: 0 });
    expect(await request('GET', '/orders/ord_1/refunds')).toEqual({ status: 200, body: [] });

    const refund = await request('POST', '/orders/ord_1/refunds', {
      lines: [{ sku: 'B', quantity: 1 }],
    });
    expect(refund.status).toBe(201);
    expect(refund.body).toEqual({
      id: 'ref_1',
      orderId: 'ord_1',
      lines: [{ sku: 'B', quantity: 1, lineCents: 250 }],
      subtotalCents: 250,
      taxCents: 20,
      amountCents: 270,
      createdAt: expect.any(String),
    });
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 1 });

    await request('POST', '/orders/ord_1/refunds', { lines: [{ sku: 'B', quantity: 2 }] });
    const refunds = await request('GET', '/orders/ord_1/refunds');
    expect(refunds.status).toBe(200);
    expect((refunds.body as unknown as Array<{ id: string }>).map((r) => r.id)).toEqual([
      'ref_1',
      'ref_2',
    ]);
    expect((await request('GET', '/orders/ord_1')).body).toMatchObject({
      status: 'refunded',
      refundedCents: 811,
    });
    expect((await request('GET', '/products/B')).body).toMatchObject({ available: 3 });
    expect((await request('POST', '/orders/ord_1/cancel')).status).toBe(409);
  });

  it('maps refund refusals to status codes', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
    const refund = (body?: unknown) => request('POST', '/orders/ord_1/refunds', body);
    const one = { lines: [{ sku: 'A', quantity: 1 }] };

    expect(await refund(one)).toEqual({
      status: 409,
      body: { error: 'order ord_1 is pending; only a paid order can be refunded' },
    });
    await request('POST', '/orders/ord_1/pay');
    expect((await refund()).status).toBe(400);
    expect((await refund({ lines: [] })).status).toBe(400);
    expect((await refund({ lines: [{ sku: 'A', quantity: 1.5 }] })).status).toBe(400);
    expect((await refund({ lines: [{ sku: 'B', quantity: 1 }] })).status).toBe(400);
    expect((await refund({ lines: [{ sku: 'A', quantity: 3 }] })).status).toBe(409);
    expect(await request('POST', '/orders/nope/refunds', one)).toEqual({
      status: 404,
      body: { error: 'order nope not found' },
    });
    expect(await request('GET', '/orders/nope/refunds')).toEqual({
      status: 404,
      body: { error: 'order nope not found' },
    });
    expect((await request('GET', '/orders/ord_1/refunds')).body).toEqual([]);
    expect((await request('GET', '/products/A')).body).toMatchObject({ available: 8 });
  });

  it('cancels a paid order after a partial refund, giving back the rest', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 4 }] });
    await request('POST', '/orders/ord_1/pay');
    await request('POST', '/orders/ord_1/refunds', { lines: [{ sku: 'A', quantity: 1 }] });
    expect((await request('GET', '/products/A')).body).toMatchObject({ available: 7 });
    expect((await request('POST', '/orders/ord_1/cancel')).body).toMatchObject({
      status: 'cancelled',
      refundedCents: 1081,
    });
    expect((await request('GET', '/products/A')).body).toMatchObject({ available: 10 });
  });
});
