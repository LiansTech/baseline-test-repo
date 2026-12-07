import { ValidationError, type FieldProblem } from './errors.ts';
import type { NewOrder } from './orders.ts';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks the shape of a `POST /orders` body and hands it back typed. Throws one
 * `ValidationError` listing every problem found, each with the field's path.
 * Whether the SKUs exist and are in stock is left to `OrderService.create`.
 */
export function parseNewOrder(body: unknown): NewOrder {
  const problems: FieldProblem[] = [];
  if (!isObject(body)) {
    problems.push({ path: 'body', message: 'must be a JSON object' });
  } else if (!Array.isArray(body.lines)) {
    problems.push({ path: 'lines', message: 'must be a list of order lines' });
  } else if (body.lines.length === 0) {
    problems.push({ path: 'lines', message: 'must have at least one line' });
  } else {
    body.lines.forEach((line: unknown, i) => {
      const at = `lines[${i}]`;
      if (!isObject(line)) {
        problems.push({ path: at, message: 'must be an object with sku and quantity' });
        return;
      }
      if (typeof line.sku !== 'string' || line.sku.length === 0) {
        problems.push({ path: `${at}.sku`, message: 'must be a non-empty string' });
      }
      if (typeof line.quantity !== 'number' || !Number.isInteger(line.quantity) || line.quantity <= 0) {
        problems.push({ path: `${at}.quantity`, message: 'must be a positive whole number' });
      }
    });
  }
  if (problems.length > 0) throw new ValidationError('invalid order', problems);
  return body as unknown as NewOrder;
}
