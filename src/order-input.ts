import { ValidationError, type ValidationDetail } from './errors.ts';
import type { NewOrder } from './orders.ts';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks the shape of a `POST /orders` body and returns it as a `NewOrder`.
 * Reports every problem at once, each with the path to the bad value.
 * Whether the SKUs exist and are in stock is the service's business.
 */
export function parseNewOrder(body: unknown): NewOrder {
  const details: ValidationDetail[] = [];
  if (!isObject(body)) {
    details.push({ path: 'body', message: 'must be a JSON object' });
  } else if (!Array.isArray(body.lines)) {
    details.push({ path: 'lines', message: 'must be a list of order lines' });
  } else if (body.lines.length === 0) {
    details.push({ path: 'lines', message: 'must have at least one line' });
  } else {
    body.lines.forEach((line: unknown, i) => {
      const at = `lines[${i}]`;
      // A line that is not an object has neither field: report both.
      const { sku, quantity } = isObject(line) ? line : {};
      // Blank after trimming can never be a catalog SKU (see Catalog.add).
      if (typeof sku !== 'string' || sku.trim().length === 0) {
        details.push({ path: `${at}.sku`, message: 'must be a non-empty string' });
      }
      if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
        details.push({ path: `${at}.quantity`, message: 'must be a positive whole number' });
      }
    });
  }
  if (details.length > 0) throw new ValidationError('invalid order', details);
  return body as NewOrder;
}
