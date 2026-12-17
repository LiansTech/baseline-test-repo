import type { Catalog, Component } from './catalog.ts';
import type { Inventory } from './inventory.ts';

/** A product, or an order line, that may be a kit. */
interface Stocked {
  sku: string;
  components?: Component[];
}

/**
 * The stock `quantity` units of `item` take, per SKU: a plain product takes
 * its own units, a kit takes `quantity` times each of its components.
 */
export function stockDrawn(item: Stocked, quantity: number): Component[] {
  if (!item.components) return [{ sku: item.sku, quantity }];
  return item.components.map((c) => ({ sku: c.sku, quantity: c.quantity * quantity }));
}

/**
 * How many units of `item` can still be ordered: for a kit, the whole kits its
 * components make up — none once any component is no longer sold, since an
 * order for the kit would be refused.
 */
export function available(item: Stocked, inventory: Inventory, catalog: Catalog): number {
  if (!item.components) return inventory.available(item.sku);
  if (item.components.some((c) => !catalog.find(c.sku)?.active)) return 0;
  const kits = item.components.map((c) => Math.floor(inventory.available(c.sku) / c.quantity));
  return Math.max(0, Math.min(...kits));
}
