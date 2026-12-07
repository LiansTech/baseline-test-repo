import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ConflictError, NotFoundError, ValidationError } from '../src/errors.ts';
import type { NewOrder } from '../src/orders.ts';
import { startApp, TEST_SEED } from './helpers.ts';

/** The services on a clock that only moves when told to. */
function services() {
  let clock = new Date('2026-01-01T12:00:00.000Z');
  const app = createApp({ seed: structuredClone(TEST_SEED), now: () => clock });
  const tick = () => {
    clock = new Date(clock.getTime() + 60_000);
  };
  return { ...app, tick };
}

type Services = ReturnType<typeof services>;

/** Runs `change`, expects it to throw `error`, and checks the order and every stock level stayed as they were. */
function expectRefusedUnchanged(
  { orders, inventory, tick }: Services,
  id: string,
  change: () => unknown,
  error: new (message: string) => Error,
) {
  const order = orders.get(id);
  const levels = inventory.levels();
  tick();
  expect(change).toThrow(error);
  expect(orders.get(id)).toEqual(order);
  expect(inventory.levels()).toEqual(levels);
}

describe('OrderService.changeLines', () => {
  it('keeps the price of a SKU already on the order and prices a new one from the catalog', () => {
    const s = services();
    const placed = s.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    s.catalog.setPrice('A', 1200);
    s.catalog.setPrice('B', 300);
    s.tick();

    const changed = s.orders.changeLines(placed.id, {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });

    expect(changed.lines).toEqual([
      { sku: 'A', name: 'Apple', quantity: 2, unitCents: 1000, lineCents: 2000 },
      { sku: 'B', name: 'Banana', quantity: 1, unitCents: 300, lineCents: 300 },
    ]);
    expect(changed).toMatchObject({
      id: placed.id,
      status: 'pending',
      subtotalCents: 2300,
      taxCents: 186,
      totalCents: 2486,
      createdAt: '2026-01-01T12:00:00.000Z',
      updatedAt: '2026-01-01T12:01:00.000Z',
    });
    expect(s.orders.get(placed.id)).toEqual(changed);
  });

  it('prices a SKU removed and later added back as new to the order', () => {
    const s = services();
    const { id } = s.orders.create({
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'B', quantity: 1 },
      ],
    });
    s.orders.changeLines(id, { lines: [{ sku: 'A', quantity: 1 }] });
    s.catalog.setPrice('B', 300);
    const changed = s.orders.changeLines(id, {
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(changed.lines[1]).toMatchObject({ sku: 'B', unitCents: 300 });
  });

  it('reserves more stock for more units', () => {
    const s = services();
    const { id } = s.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    s.orders.changeLines(id, {
      lines: [
        { sku: 'A', quantity: 4 },
        { sku: 'B', quantity: 2 },
      ],
    });
    expect(s.inventory.levels()).toEqual([
      { sku: 'A', onHand: 10, reserved: 4 },
      { sku: 'B', onHand: 3, reserved: 2 },
      { sku: 'C', onHand: 0, reserved: 0 },
      { sku: 'OLD', onHand: 5, reserved: 0 },
    ]);
  });

  it('releases the difference for fewer units and a removed SKU', () => {
    const s = services();
    const { id } = s.orders.create({
      lines: [
        { sku: 'A', quantity: 4 },
        { sku: 'B', quantity: 2 },
      ],
    });
    const changed = s.orders.changeLines(id, { lines: [{ sku: 'A', quantity: 1 }] });
    expect(changed.lines.map((l) => l.sku)).toEqual(['A']);
    expect(changed.subtotalCents).toBe(1000);
    expect(s.inventory.levels()).toEqual([
      { sku: 'A', onHand: 10, reserved: 1 },
      { sku: 'B', onHand: 3, reserved: 0 },
      { sku: 'C', onHand: 0, reserved: 0 },
      { sku: 'OLD', onHand: 5, reserved: 0 },
    ]);
  });

  it('uses all of the stock a change frees on the same SKU', () => {
    const s = services();
    const { id } = s.orders.create({ lines: [{ sku: 'B', quantity: 2 }] });
    s.orders.changeLines(id, { lines: [{ sku: 'B', quantity: 3 }] });
    expect(s.inventory.available('B')).toBe(0);
  });

  it('adds up the same SKU on two lines', () => {
    const s = services();
    const { id } = s.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    const changed = s.orders.changeLines(id, {
      lines: [
        { sku: 'B', quantity: 1 },
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(changed.lines.map((l) => [l.sku, l.quantity])).toEqual([
      ['B', 2],
      ['A', 2],
    ]);
    expect(s.inventory.level('A').reserved).toBe(2);
    expect(s.inventory.level('B').reserved).toBe(2);
  });

  it('keeps or lowers a SKU on the order whose product is no longer sold', () => {
    const s = services();
    const { id } = s.orders.create({
      lines: [
        { sku: 'A', quantity: 1 },
        { sku: 'B', quantity: 3 },
      ],
    });
    s.catalog.deactivate('B');

    const same = s.orders.changeLines(id, {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 3 },
      ],
    });
    expect(same.lines[1]).toMatchObject({ sku: 'B', quantity: 3, unitCents: 250 });
    expect(s.inventory.level('B').reserved).toBe(3);

    const fewer = s.orders.changeLines(id, {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(fewer.lines[1]).toMatchObject({ sku: 'B', quantity: 1, lineCents: 250 });
    expect(s.inventory.level('B').reserved).toBe(1);

    s.orders.changeLines(id, { lines: [{ sku: 'A', quantity: 2 }] });
    expect(s.inventory.level('B').reserved).toBe(0);
  });

  it('accepts a product no longer sold whose two lines add up to no more than before', () => {
    const s = services();
    const { id } = s.orders.create({ lines: [{ sku: 'B', quantity: 3 }] });
    s.catalog.deactivate('B');
    const changed = s.orders.changeLines(id, {
      lines: [
        { sku: 'B', quantity: 1 },
        { sku: 'B', quantity: 2 },
      ],
    });
    expect(changed.lines).toEqual([
      { sku: 'B', name: 'Banana', quantity: 3, unitCents: 250, lineCents: 750 },
    ]);
  });

  describe('refuses, changing nothing', () => {
    function placed() {
      const s = services();
      const { id } = s.orders.create({
        lines: [
          { sku: 'A', quantity: 2 },
          { sku: 'B', quantity: 1 },
        ],
      });
      return { s, id };
    }

    it('an unknown order', () => {
      const { s, id } = placed();
      expectRefusedUnchanged(
        s,
        id,
        () => s.orders.changeLines('nope', { lines: [{ sku: 'A', quantity: 1 }] }),
        NotFoundError,
      );
      expect(() => s.orders.changeLines('nope', { lines: [] })).toThrow('order nope not found');
    });

    it.each([
      ['paid', (s: Services, id: string) => s.orders.pay(id)],
      ['cancelled', (s: Services, id: string) => s.orders.cancel(id)],
    ])('a %s order', (_status, settle) => {
      const { s, id } = placed();
      settle(s, id);
      expectRefusedUnchanged(
        s,
        id,
        () => s.orders.changeLines(id, { lines: [{ sku: 'A', quantity: 1 }] }),
        ConflictError,
      );
    });

    it.each<[string, NewOrder, new (message: string) => Error]>([
      ['an empty list', { lines: [] }, ValidationError],
      ['a zero quantity', { lines: [{ sku: 'A', quantity: 0 }] }, ValidationError],
      ['a negative quantity', { lines: [{ sku: 'A', quantity: -1 }] }, ValidationError],
      ['a fractional quantity', { lines: [{ sku: 'A', quantity: 1.5 }] }, ValidationError],
      [
        'an unknown SKU next to a valid line',
        {
          lines: [
            { sku: 'A', quantity: 5 },
            { sku: 'nope', quantity: 1 },
          ],
        },
        NotFoundError,
      ],
      ['a new SKU no longer sold', { lines: [{ sku: 'OLD', quantity: 1 }] }, ValidationError],
      [
        'stock short on one line while the others could be reserved',
        {
          lines: [
            { sku: 'A', quantity: 5 },
            { sku: 'B', quantity: 4 },
          ],
        },
        ConflictError,
      ],
      [
        'stock short on one line while another releases stock',
        {
          lines: [
            { sku: 'A', quantity: 1 },
            { sku: 'C', quantity: 1 },
          ],
        },
        ConflictError,
      ],
    ])('%s', (_case, input, error) => {
      const { s, id } = placed();
      expectRefusedUnchanged(s, id, () => s.orders.changeLines(id, input), error);
    });

    it('raising a SKU on the order whose product is no longer sold', () => {
      const { s, id } = placed();
      s.catalog.deactivate('B');
      expectRefusedUnchanged(
        s,
        id,
        () =>
          s.orders.changeLines(id, {
            lines: [
              { sku: 'A', quantity: 1 },
              { sku: 'B', quantity: 2 },
            ],
          }),
        ValidationError,
      );
    });
  });
});

describe('PATCH /orders/:id', () => {
  let running: Awaited<ReturnType<typeof startApp>> | undefined;

  async function start() {
    running = await startApp();
    const created = await running.request('POST', '/orders', {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(created.status).toBe(201);
    return running;
  }

  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  it('answers 200 with the changed order, shaped like GET /orders/:id', async () => {
    const { request, app } = await start();
    const changed = await request('PATCH', '/orders/ord_1', {
      lines: [
        { sku: 'A', quantity: 3 },
        { sku: 'A', quantity: 1 },
      ],
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      id: 'ord_1',
      status: 'pending',
      lines: [{ sku: 'A', name: 'Apple', quantity: 4, unitCents: 1000, lineCents: 4000 }],
      subtotalCents: 4000,
      taxCents: 324,
      totalCents: 4324,
      total: '$43.24',
    });
    expect(await request('GET', '/orders/ord_1')).toEqual(changed);
    expect(app.inventory.available('A')).toBe(6);
    expect(app.inventory.available('B')).toBe(3);
  });

  it.each([
    ['an unknown order', '/orders/nope', { lines: [{ sku: 'A', quantity: 1 }] }, 404],
    ['an empty list', '/orders/ord_1', { lines: [] }, 400],
    ['a bad quantity', '/orders/ord_1', { lines: [{ sku: 'A', quantity: 0 }] }, 400],
    ['an unknown SKU', '/orders/ord_1', { lines: [{ sku: 'nope', quantity: 1 }] }, 404],
    ['a SKU no longer sold', '/orders/ord_1', { lines: [{ sku: 'OLD', quantity: 1 }] }, 400],
    [
      'not enough stock',
      '/orders/ord_1',
      {
        lines: [
          { sku: 'A', quantity: 3 },
          { sku: 'C', quantity: 1 },
        ],
      },
      409,
    ],
  ])('refuses %s, changing nothing', async (_case, path, body, status) => {
    const { request, app } = await start();
    const before = await request('GET', '/orders/ord_1');
    const levels = app.inventory.levels();

    const refused = await request('PATCH', path, body);
    expect(refused.status).toBe(status);
    expect(refused.body).toEqual({ error: expect.any(String) });
    expect(await request('GET', '/orders/ord_1')).toEqual(before);
    expect(app.inventory.levels()).toEqual(levels);
  });

  it('refuses a paid order with 409', async () => {
    const { request, app } = await start();
    const paid = await request('POST', '/orders/ord_1/pay');
    const levels = app.inventory.levels();
    const refused = await request('PATCH', '/orders/ord_1', { lines: [{ sku: 'A', quantity: 1 }] });
    expect(refused).toEqual({
      status: 409,
      body: { error: 'order ord_1 is paid; only a pending order can be changed' },
    });
    expect(await request('GET', '/orders/ord_1')).toEqual(paid);
    expect(app.inventory.levels()).toEqual(levels);
  });

  it.each([
    ['GET', '/orders/nope'],
    ['PATCH', '/orders/nope'],
    ['POST', '/orders/nope/pay'],
    ['POST', '/orders/nope/cancel'],
  ])('answers 404 for %s %s', async (method, path) => {
    const { request } = await start();
    const body = method === 'PATCH' ? { lines: [{ sku: 'A', quantity: 1 }] } : undefined;
    expect(await request(method, path, body)).toEqual({
      status: 404,
      body: { error: 'order nope not found' },
    });
  });
});
