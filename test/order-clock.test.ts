import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ConflictError, ValidationError } from '../src/errors.ts';
import { TEST_SEED } from './helpers.ts';

const START = '2026-01-01T12:00:00.000Z';
const FIVE_MINUTES_LATER = '2026-01-01T12:05:00.000Z';
const TEN_MINUTES_LATER = '2026-01-01T12:10:00.000Z';

/** An app whose clock only moves when the test says so. */
function appWithClock() {
  let t = new Date(START);
  const app = createApp({ seed: structuredClone(TEST_SEED), now: () => t });
  const setClock = (iso: string) => {
    t = new Date(iso);
  };
  return { app, setClock };
}

describe('OrderService timestamps under an injected clock', () => {
  it('stamps a new order with the clock time for both createdAt and updatedAt', () => {
    const { app } = appWithClock();
    const order = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(order).toMatchObject({ createdAt: START, updatedAt: START });
    expect(app.orders.get(order.id)).toMatchObject({ createdAt: START, updatedAt: START });
  });

  it('moves updatedAt but not createdAt when the order is paid', () => {
    const { app, setClock } = appWithClock();
    const { id } = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    setClock(FIVE_MINUTES_LATER);
    const paid = app.orders.pay(id);
    expect(paid).toMatchObject({ status: 'paid', createdAt: START, updatedAt: FIVE_MINUTES_LATER });
    expect(app.orders.get(id)).toMatchObject({ createdAt: START, updatedAt: FIVE_MINUTES_LATER });
  });

  it('moves updatedAt but not createdAt when the order is cancelled', () => {
    const { app, setClock } = appWithClock();
    const { id } = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    setClock(FIVE_MINUTES_LATER);
    const cancelled = app.orders.cancel(id);
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      createdAt: START,
      updatedAt: FIVE_MINUTES_LATER,
    });
    expect(app.orders.get(id)).toMatchObject({ createdAt: START, updatedAt: FIVE_MINUTES_LATER });
  });

  it('leaves updatedAt alone when paying an already-paid order is refused', () => {
    const { app, setClock } = appWithClock();
    const { id } = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    setClock(FIVE_MINUTES_LATER);
    app.orders.pay(id);
    setClock(TEN_MINUTES_LATER);
    expect(() => app.orders.pay(id)).toThrow(ConflictError);
    expect(app.orders.get(id)).toMatchObject({
      status: 'paid',
      createdAt: START,
      updatedAt: FIVE_MINUTES_LATER,
    });
  });

  it('uses the real clock when no now is given', () => {
    const app = createApp({ seed: structuredClone(TEST_SEED) });
    const before = Date.now();
    const order = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    const after = Date.now();

    const created = Date.parse(order.createdAt);
    expect(new Date(created).toISOString()).toBe(order.createdAt);
    expect(created).toBeGreaterThanOrEqual(before);
    expect(created).toBeLessThanOrEqual(after);
    expect(order).toMatchObject({ updatedAt: order.createdAt });
  });

  it('reads the clock exactly once per create, pay and cancel', () => {
    // Every read moves the clock forward a second, so two reads within one
    // operation would show up as mismatched timestamps and an extra call.
    let calls = 0;
    const now = () => new Date(Date.parse(START) + 1000 * calls++);
    const app = createApp({ seed: structuredClone(TEST_SEED), now });

    const order = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(calls).toBe(1);
    expect(order).toMatchObject({ createdAt: START, updatedAt: START });

    const paid = app.orders.pay(order.id);
    expect(calls).toBe(2);
    expect(paid).toMatchObject({ createdAt: START, updatedAt: '2026-01-01T12:00:01.000Z' });

    const other = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    expect(calls).toBe(3);
    expect(other).toMatchObject({
      createdAt: '2026-01-01T12:00:02.000Z',
      updatedAt: '2026-01-01T12:00:02.000Z',
    });

    const cancelled = app.orders.cancel(other.id);
    expect(calls).toBe(4);
    expect(cancelled).toMatchObject({
      createdAt: '2026-01-01T12:00:02.000Z',
      updatedAt: '2026-01-01T12:00:03.000Z',
    });
  });
});

describe('OrderService ids', () => {
  it('numbers successful orders ord_1, ord_2', () => {
    const { app } = appWithClock();
    const first = app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    const second = app.orders.create({ lines: [{ sku: 'B', quantity: 1 }] });
    expect(first).toMatchObject({ id: 'ord_1' });
    expect(second).toMatchObject({ id: 'ord_2' });
  });

  it('does not use up an id on a refused order', () => {
    const { app } = appWithClock();
    expect(app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] })).toMatchObject({
      id: 'ord_1',
    });
    // C has no stock: the reservation fails.
    expect(() => app.orders.create({ lines: [{ sku: 'C', quantity: 1 }] })).toThrow(ConflictError);
    expect(() => app.orders.create({ lines: [] })).toThrow(ValidationError);
    expect(app.orders.create({ lines: [{ sku: 'A', quantity: 1 }] })).toMatchObject({
      id: 'ord_2',
    });
    expect(app.orders.list().map((o) => o.id)).toEqual(['ord_1', 'ord_2']);
  });

  it('numbers orders per app: a second app starts at ord_1 again', () => {
    const { app: first } = appWithClock();
    first.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });
    first.orders.create({ lines: [{ sku: 'A', quantity: 1 }] });

    const { app: second } = appWithClock();
    expect(second.orders.create({ lines: [{ sku: 'A', quantity: 1 }] })).toMatchObject({
      id: 'ord_1',
    });
  });
});
