import { ConflictError, NotFoundError, ValidationError } from './errors.ts';
import { assertPrice, type Cents } from './money.ts';

export interface PriceUpdate {
  sku: string;
  priceCents: Cents;
}

export interface Product {
  sku: string;
  name: string;
  priceCents: Cents;
  /** Inactive products stay on old orders but can't be ordered again. */
  active: boolean;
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
   * Sets several prices at once, all or nothing: every update is checked
   * before any price changes. Returns the updated products in input order.
   */
  setPrices(updates: PriceUpdate[]): Product[] {
    if (updates.length === 0) throw new ValidationError('give at least one price to change');
    const seen = new Set<string>();
    for (const { sku, priceCents } of updates) {
      assertPrice(priceCents, `price for ${sku}`);
      if (seen.has(sku)) throw new ValidationError(`product ${sku} is listed more than once`);
      seen.add(sku);
    }
    const changes = updates.map(({ sku, priceCents }) => ({ product: this.#stored(sku), priceCents }));
    for (const { product, priceCents } of changes) product.priceCents = priceCents;
    return changes.map(({ product }) => ({ ...product }));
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
