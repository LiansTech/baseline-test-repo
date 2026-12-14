import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { TEST_SEED } from './helpers.ts';

function services() {
  const fixed = new Date('2026-01-01T12:00:00.000Z');
  return createApp({ seed: structuredClone(TEST_SEED), now: () => fixed });
}

const EXPECTED = {
  status: 'pending',
  totalCents: 2432,
  lines: [
    { sku: 'A', quantity: 2 },
    { sku: 'B', quantity: 1 },
  ],
};

function place() {
  const { orders } = services();
  const order = orders.create({
    lines: [
      { sku: 'A', quantity: 2 },
      { sku: 'B', quantity: 1 },
    ],
  });
  return { orders, order };
}

function scribble(order: { status: string; totalCents: number; lines: { sku: string; quantity: number }[] }) {
  order.status = 'cancelled';
  order.totalCents = 1;
  order.lines[0]!.quantity = 99;
  order.lines.push({ ...order.lines[0]!, sku: 'Z' });
}

describe('OrderService hands out copies', () => {
  it('create returns a copy', () => {
    const { orders, order } = place();
    scribble(order);
    const stored = orders.get(order.id);
    expect(stored).toMatchObject(EXPECTED);
    expect(stored.lines).toHaveLength(2);
  });

  it('get returns a fresh copy each time', () => {
    const { orders, order } = place();
    const first = orders.get(order.id);
    const second = orders.get(order.id);
    expect(second).not.toBe(first);
    expect(second.lines).not.toBe(first.lines);
    expect(second).toEqual(first);
    scribble(first);
    const third = orders.get(order.id);
    expect(third).toMatchObject(EXPECTED);
    expect(third.lines).toHaveLength(2);
  });

  it('list returns copies', () => {
    const { orders, order } = place();
    scribble(orders.list()[0]!);
    const stored = orders.get(order.id);
    expect(stored).toMatchObject(EXPECTED);
    expect(stored.lines).toHaveLength(2);
  });

  it('pay returns a copy', () => {
    const { orders, order } = place();
    const paid = orders.pay(order.id);
    scribble(paid);
    const stored = orders.get(order.id);
    expect(stored).toMatchObject({ ...EXPECTED, status: 'paid' });
    expect(stored.lines).toHaveLength(2);
  });

  it('cancel returns a copy', () => {
    const { orders, order } = place();
    const cancelled = orders.cancel(order.id);
    cancelled.status = 'pending';
    cancelled.totalCents = 1;
    cancelled.lines[0]!.quantity = 99;
    cancelled.lines.pop();
    const stored = orders.get(order.id);
    expect(stored).toMatchObject({ ...EXPECTED, status: 'cancelled' });
    expect(stored.lines).toHaveLength(2);
  });
});
