import { ValidationError, type ValidationIssue } from './errors.ts';
import type { NewOrder } from './orders.ts';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks an untrusted request body against the shape of a `NewOrder`.
 * Throws one `ValidationError` naming every problem found; otherwise returns
 * the body unchanged. Whether the SKUs exist or are in stock is the order
 * service's business, not this check's.
 */
export function parseNewOrder(body: unknown): NewOrder {
  const issues: ValidationIssue[] = [];
  if (!isObject(body)) {
    issues.push({ path: 'body', message: 'must be a JSON object' });
  } else if (!Array.isArray(body.lines)) {
    issues.push({ path: 'lines', message: 'must be a list of order lines' });
  } else if (body.lines.length === 0) {
    issues.push({ path: 'lines', message: 'must have at least one line' });
  } else {
    body.lines.forEach((raw: unknown, i) => {
      const at = `lines[${i}]`;
      // A line that is not an object has neither field, so it is reported
      // field by field like any other line missing its sku and quantity.
      const line = isObject(raw) ? raw : {};
      if (typeof line.sku !== 'string' || line.sku.length === 0) {
        issues.push({ path: `${at}.sku`, message: 'must be a non-empty string' });
      }
      if (typeof line.quantity !== 'number' || !Number.isInteger(line.quantity) || line.quantity <= 0) {
        issues.push({ path: `${at}.quantity`, message: 'must be a positive whole number' });
      }
    });
  }
  if (issues.length > 0) throw new ValidationError('invalid order', issues);
  return body as NewOrder;
}
