import type { Catalog, KitComponent, Product } from "./catalog.ts";
import type { Inventory } from "./inventory.ts";

/** The stock one unit of `product` draws on: a kit's components, or else the product itself. */
export function stockPerUnit(
  product: Pick<Product, "sku" | "components">,
): KitComponent[] {
  return product.components
    ? product.components.map((c) => ({ ...c }))
    : [{ sku: product.sku, quantity: 1 }];
}

/** The stock `quantity` units of each item draw on, per SKU. Shared SKUs are added up. */
export function stockNeeded(
  items: Array<{ sku: string; quantity: number; components?: KitComponent[] }>,
): Map<string, number> {
  const needed = new Map<string, number>();
  for (const item of items) {
    for (const part of stockPerUnit(item)) {
      needed.set(
        part.sku,
        (needed.get(part.sku) ?? 0) + part.quantity * item.quantity,
      );
    }
  }
  return needed;
}

/**
 * Units of `product` that can still be ordered: for a kit, the whole kits its components make
 * up. A kit with a component that is no longer sold can't be ordered, so it has none.
 */
export function availableUnits(
  product: Product,
  inventory: Inventory,
  catalog: Pick<Catalog, "get">,
): number {
  if (product.components?.some((c) => !catalog.get(c.sku).active)) return 0;
  return Math.min(
    ...stockPerUnit(product).map((part) =>
      Math.floor(inventory.available(part.sku) / part.quantity),
    ),
  );
}
