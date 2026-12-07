import type { PriceUpdate } from './catalog.ts';
import { ValidationError } from './errors.ts';
import { assertPrice } from './money.ts';

/**
 * Checks that a request body is a list of `{ sku, priceCents }` objects.
 * Duplicates and unknown SKUs are the catalog's to judge.
 */
export function parsePriceUpdates(body: unknown): PriceUpdate[] {
  if (!Array.isArray(body)) {
    throw new ValidationError('body must be a list of { sku, priceCents } objects');
  }
  return body.map((item: unknown, i): PriceUpdate => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new ValidationError(`item ${i} must be an object with sku and priceCents`);
    }
    const { sku, priceCents } = item as Record<string, unknown>;
    if (typeof sku !== 'string' || !sku.trim()) {
      throw new ValidationError(`item ${i} needs a non-empty sku`);
    }
    return { sku, priceCents: assertPrice(priceCents, `item ${i} price`) };
  });
}
