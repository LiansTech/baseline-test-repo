import type { Catalog } from './catalog.ts';
import { ValidationError } from './errors.ts';
import type { Inventory } from './inventory.ts';

export const DEFAULT_LOW_STOCK_THRESHOLD = 5;

export interface LowStockItem {
  sku: string;
  name: string;
  available: number;
}

/** The threshold as given in a query string; null means it was not given. */
export function parseThreshold(raw: string | null): number {
  if (raw === null) return DEFAULT_LOW_STOCK_THRESHOLD;
  // Digits only: Number() alone would take '', ' ', '1e3' and '0x10'.
  if (!/^\d+$/.test(raw)) {
    throw new ValidationError('threshold must be a whole number, 0 or more');
  }
  return Number(raw);
}

/** Active products with at most `threshold` units available, scarcest first, then by SKU. */
export function lowStock(catalog: Catalog, inventory: Inventory, threshold: number): LowStockItem[] {
  return catalog
    .list()
    .map(({ sku, name }) => ({ sku, name, available: inventory.available(sku) }))
    .filter((item) => item.available <= threshold)
    .sort((a, b) => a.available - b.available || a.sku.localeCompare(b.sku));
}
