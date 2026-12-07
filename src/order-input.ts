import { ValidationError, type ValidationDetail } from './errors.ts';
import type { NewOrder } from './orders.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Checks the shape of a `POST /orders` body and reports every problem at once.
 * Whether the SKUs exist or are in stock is left to the order service.
 */
export function parseNewOrder(body: unknown): NewOrder {
  const details: ValidationDetail[] = [];
  if (!isRecord(body)) {
    details.push({ path: 'body', message: 'must be a JSON object' });
  } else if (!Array.isArray(body.lines)) {
    details.push({ path: 'lines', message: 'must be a list of order lines' });
  } else if (body.lines.length === 0) {
    details.push({ path: 'lines', message: 'must have at least one line' });
  } else {
    body.lines.forEach((entry: unknown, i) => {
      // A line that is not an object has neither field, so both are reported.
      const line: Record<string, unknown> = isRecord(entry) ? entry : {};
      if (typeof line.sku !== 'string' || line.sku.length === 0) {
        details.push({ path: `lines[${i}].sku`, message: 'must be a non-empty string' });
      }
      if (typeof line.quantity !== 'number' || !Number.isInteger(line.quantity) || line.quantity <= 0) {
        details.push({ path: `lines[${i}].quantity`, message: 'must be a positive whole number' });
      }
    });
  }
  if (details.length > 0) throw new ValidationError('invalid order', details);
  return body as unknown as NewOrder;
}
