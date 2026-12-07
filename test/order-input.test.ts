import { describe, expect, it } from 'vitest';
import { ValidationError } from '../src/errors.ts';
import { parseNewOrder } from '../src/order-input.ts';

function issues(body: unknown) {
  try {
    parseNewOrder(body);
  } catch (err) {
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).message).toBe('invalid order');
    return (err as ValidationError).details?.map((d) => d.path);
  }
  throw new Error('expected the body to be rejected');
}

describe('parseNewOrder', () => {
  it('accepts a well-formed order unchanged', () => {
    const body = { lines: [{ sku: 'A', quantity: 2 }] };
    expect(parseNewOrder(body)).toBe(body);
  });

  it.each([undefined, null, 'lines', 5, [{ sku: 'A', quantity: 1 }]])(
    'reports body when it is %j',
    (body) => {
      expect(issues(body)).toEqual(['body']);
    },
  );

  it.each([{}, { lines: 5 }, { lines: 'A' }, { lines: {} }, { lines: [] }])(
    'reports lines for %j',
    (body) => {
      expect(issues(body)).toEqual(['lines']);
    },
  );

  it.each([5, '', null, undefined])('reports a sku of %j', (sku) => {
    expect(issues({ lines: [{ sku, quantity: 1 }] })).toEqual(['lines[0].sku']);
  });

  it.each([0, -1, 1.5, '2', null, undefined, Number.NaN])('reports a quantity of %j', (quantity) => {
    expect(issues({ lines: [{ sku: 'A', quantity }] })).toEqual(['lines[0].quantity']);
  });

  it.each(['B', 5, null, [1]])('reports both fields of a line that is %j', (line) => {
    expect(issues({ lines: [{ sku: 'A', quantity: 1 }, line] })).toEqual([
      'lines[1].sku',
      'lines[1].quantity',
    ]);
  });

  it('reports every bad line and field', () => {
    expect(
      issues({
        lines: [
          { sku: 'A', quantity: 0 },
          { sku: 5, quantity: 1 },
          { sku: 'B', quantity: 1 },
          { quantity: 'x' },
        ],
      }),
    ).toEqual(['lines[0].quantity', 'lines[1].sku', 'lines[3].sku', 'lines[3].quantity']);
  });
});
