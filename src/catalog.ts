import { ConflictError, NotFoundError, ValidationError } from './errors.ts';
import { assertPrice, type Cents } from './money.ts';

export interface Product {
  sku: string;
  name: string;
  priceCents: Cents;
  /** Inactive products stay on old orders but can't be ordered again. */
  active: boolean;
}

export interface PriceUpdate {
  sku: string;
  priceCents: Cents;
}

/** The products on sale, keyed by SKU. Callers get copies, never the stored rows. */
export class Catalog {
  #products = new Map<string, Product>();

  constructor(products: Product[] = []) {
    for (const product of products) this.add(product);
  }

  add(product: Product): Product {
    if (!product.sku.trim()) throw new ValidationError('sku must not be empty');
    if (!product.name.trim()) throw new ValidationError('name must not be empty');
    assertPrice(product.priceCents);
    if (this.#products.has(product.sku)) {
      throw new ConflictError(`product ${product.sku} already exists`);
    }
    this.#products.set(product.sku, { ...product });
    return { ...product };
  }

  find(sku: string): Product | undefined {
    const product = this.#products.get(sku);
    return product ? { ...product } : undefined;
  }

  get(sku: string): Product {
    const product = this.find(sku);
    if (!product) throw new NotFoundError(`product ${sku} not found`);
    return product;
  }

  list({ includeInactive = false }: { includeInactive?: boolean } = {}): Product[] {
    return [...this.#products.values()]
      .filter((p) => includeInactive || p.active)
      .sort((a, b) => a.sku.localeCompare(b.sku))
      .map((p) => ({ ...p }));
  }

  setPrice(sku: string, priceCents: Cents): Product {
    assertPrice(priceCents);
    const product = this.#stored(sku);
    product.priceCents = priceCents;
    return { ...product };
  }

  /**
   * Changes several prices at once, every one or none. The whole batch is
   * checked first (400 for a bad list, entry or price, or a repeated SKU;
   * 404 for an unknown SKU) before any price changes. Orders already placed
   * keep the prices they were placed at. Returns the products in input order.
   */
  setPrices(updates: unknown): Product[] {
    if (!Array.isArray(updates)) {
      throw new ValidationError('body must be a list of { sku, priceCents }');
    }
    if (updates.length === 0) throw new ValidationError('the list of prices must not be empty');
    const seen = new Set<string>();
    const checked = updates.map((entry: unknown, i): PriceUpdate => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        throw new ValidationError(`[${i}] must be an object with sku and priceCents`);
      }
      const { sku, priceCents } = entry as Record<string, unknown>;
      if (typeof sku !== 'string' || !sku.trim()) {
        throw new ValidationError(`[${i}].sku must be a non-empty string`);
      }
      assertPrice(priceCents, `[${i}].priceCents`);
      if (seen.has(sku)) throw new ValidationError(`product ${sku} appears more than once`);
      seen.add(sku);
      return { sku, priceCents: priceCents as Cents };
    });
    // Look every SKU up before touching any, so an unknown one changes nothing.
    const targets = checked.map(({ sku, priceCents }) => ({ product: this.#stored(sku), priceCents }));
    return targets.map(({ product, priceCents }) => {
      product.priceCents = priceCents;
      return { ...product };
    });
  }

  deactivate(sku: string): Product {
    const product = this.#stored(sku);
    product.active = false;
    return { ...product };
  }

  #stored(sku: string): Product {
    const product = this.#products.get(sku);
    if (!product) throw new NotFoundError(`product ${sku} not found`);
    return product;
  }
}
