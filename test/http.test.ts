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

  describe('POST /orders/:id/coupon', () => {
    async function placeOrder(request: Awaited<ReturnType<typeof start>>['request']) {
      // 2 x Apple + 1 x Banana: a 2250 cent subtotal.
      const created = await request('POST', '/orders', {
        lines: [
          { sku: 'A', quantity: 2 },
          { sku: 'B', quantity: 1 },
        ],
      });
      return created.body.id as string;
    }

    it('starts every order without a coupon', async () => {
      const { request } = await start();
      const id = await placeOrder(request);
      expect((await request('GET', `/orders/${id}`)).body).toMatchObject({
        couponCode: null,
        discountCents: 0,
      });
    });

    it('applies SAVE10 in any case and answers with the order as GET shows it', async () => {
      const { request } = await start();
      const id = await placeOrder(request);
      const applied = await request('POST', `/orders/${id}/coupon`, { code: 'save10' });
      expect(applied.status).toBe(200);
      expect(applied.body).toMatchObject({
        id,
        status: 'pending',
        couponCode: 'SAVE10',
        subtotalCents: 2250,
        discountCents: 225,
        taxCents: 164,
        totalCents: 2189,
        total: '$21.89',
      });
      expect((await request('GET', `/orders/${id}`)).body).toEqual(applied.body);
    });

    it('applies FIVEOFF from a 2000 cent subtotal', async () => {
      const { request } = await start();
      const id = await placeOrder(request);
      const applied = await request('POST', `/orders/${id}/coupon`, { code: 'FIVEOFF' });
      expect(applied).toMatchObject({
        status: 200,
        body: { couponCode: 'FIVEOFF', discountCents: 500, taxCents: 142, totalCents: 1892 },
      });
    });

    it('answers 400 and changes nothing for an unknown code or a bad body', async () => {
      const { request } = await start();
      const id = await placeOrder(request);
      const before = (await request('GET', `/orders/${id}`)).body;
      for (const body of [{ code: 'SAVE20' }, { code: '' }, { code: 10 }, {}, 'SAVE10', undefined]) {
        const refused = await request('POST', `/orders/${id}/coupon`, body);
        expect(refused.status).toBe(400);
        expect(refused.body.error).toEqual(expect.any(String));
      }
      expect((await request('GET', `/orders/${id}`)).body).toEqual(before);
    });

    it('answers 400 and changes nothing for FIVEOFF under 2000 cents', async () => {
      const { request } = await start();
      // 1 x Apple + 3 x Banana: a 1750 cent subtotal.
      const created = await request('POST', '/orders', {
        lines: [
          { sku: 'A', quantity: 1 },
          { sku: 'B', quantity: 3 },
        ],
      });
      const id = created.body.id as string;
      const refused = await request('POST', `/orders/${id}/coupon`, { code: 'FIVEOFF' });
      expect(refused.status).toBe(400);
      expect((await request('GET', `/orders/${id}`)).body).toEqual(created.body);

      // The refusal leaves the order free to take a coupon that does apply.
      expect((await request('POST', `/orders/${id}/coupon`, { code: 'SAVE10' })).status).toBe(200);
    });

    it('answers 409 and changes nothing for a second coupon', async () => {
      const { request } = await start();
      const id = await placeOrder(request);
      const first = await request('POST', `/orders/${id}/coupon`, { code: 'SAVE10' });
      for (const code of ['FIVEOFF', 'SAVE10', 'save10']) {
        expect((await request('POST', `/orders/${id}/coupon`, { code })).status).toBe(409);
      }
      expect((await request('GET', `/orders/${id}`)).body).toEqual(first.body);
    });

    it('answers 409 and changes nothing for an order that is not pending', async () => {
      const { request } = await start();
      for (const action of ['pay', 'cancel']) {
        const id = await placeOrder(request);
        const settled = await request('POST', `/orders/${id}/${action}`);
        const refused = await request('POST', `/orders/${id}/coupon`, { code: 'SAVE10' });
        expect(refused.status).toBe(409);
        expect((await request('GET', `/orders/${id}`)).body).toEqual(settled.body);
      }
    });
  });

  it('answers 404 for an order id that does not exist', async () => {
    const { request } = await start();
    const attempts = [
      request('GET', '/orders/ord_999'),
      request('POST', '/orders/ord_999/pay'),
      request('POST', '/orders/ord_999/coupon', { code: 'SAVE10' }),
      request('POST', '/orders/ord_999/cancel'),
    ];
    for (const response of await Promise.all(attempts)) {
      expect(response).toMatchObject({ status: 404, body: { error: 'order ord_999 not found' } });
    }
  });
});
