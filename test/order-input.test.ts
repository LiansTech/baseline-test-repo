import { describe, expect, it } from 'vitest';
import { ValidationError } from '../src/errors.ts';
import { parseNewOrder } from '../src/order-input.ts';

function problems(body: unknown) {
  try {
    parseNewOrder(body);
  } catch (err) {
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).message).toBe('invalid order');
    return (err as ValidationError).details?.map((d) => d.path);
  }
  throw new Error('expected parseNewOrder to throw');
}

describe('parseNewOrder', () => {
  it('passes a valid body through', () => {
    const body = { lines: [{ sku: 'A', quantity: 2 }] };
    expect(parseNewOrder(body)).toEqual(body);
  });

  it.each([undefined, null, 'lines', 5, [{ sku: 'A', quantity: 1 }]])(
    'reports body when it is %j',
    (body) => {
      expect(problems(body)).toEqual(['body']);
    },
  );

  it.each([{}, { lines: 5 }, { lines: 'A' }, { lines: {} }, { lines: [] }])(
    'reports lines for %j',
    (body) => {
      expect(problems(body)).toEqual(['lines']);
    },
  );

  it.each([5, '', '   ', undefined, null, ['A']])('reports a sku of %j', (sku) => {
    expect(problems({ lines: [{ sku, quantity: 1 }] })).toEqual(['lines[0].sku']);
  });

  it.each([0, -1, 1.5, '2', undefined, null, Number.NaN])('reports a quantity of %j', (quantity) => {
    expect(problems({ lines: [{ sku: 'A', quantity }] })).toEqual(['lines[0].quantity']);
  });

  it('reports a line that is not an object', () => {
    expect(problems({ lines: ['A', null] })).toEqual([
      'lines[0].sku',
      'lines[0].quantity',
      'lines[1].sku',
      'lines[1].quantity',
    ]);
  });

  it('reports every bad line, not only the first', () => {
    expect(
      problems({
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
