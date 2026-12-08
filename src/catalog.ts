import { ConflictError, NotFoundError, ValidationError } from './errors.ts';
import { assertPrice, type Cents } from './money.ts';

export interface Product {
  sku: string;
  name: string;
  priceCents: Cents;
  /** Inactive products stay on old orders but can't be ordered again. */
  active: boolean;
  /**
   * Set on a kit: the products one kit is made of. A kit holds no stock of its
   * own; ordering one reserves its components. A kit can only be ordered while
   * it and every one of its components are active.
   */
  components?: Component[];
}

/** `quantity` units of `sku` go into one kit. */
export interface Component {
  sku: string;
  quantity: number;
}

function copy(product: Product): Product {
  const { components, ...rest } = product;
  return components ? { ...rest, components: components.map((c) => ({ ...c })) } : rest;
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
    if (product.components !== undefined) this.#assertComponents(product.components);
    if (this.#products.has(product.sku)) {
      throw new ConflictError(`product ${product.sku} already exists`);
    }
    this.#products.set(product.sku, copy(product));
    return copy(product);
  }

  find(sku: string): Product | undefined {
    const product = this.#products.get(sku);
    return product ? copy(product) : undefined;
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
      .map(copy);
  }

  setPrice(sku: string, priceCents: Cents): Product {
    assertPrice(priceCents);
    const product = this.#stored(sku);
    product.priceCents = priceCents;
    return copy(product);
  }

  deactivate(sku: string): Product {
    const product = this.#stored(sku);
    product.active = false;
    return copy(product);
  }

  /** A kit is made of products already in the catalog, each listed once, none of them a kit. */
  #assertComponents(components: Component[]): void {
    if (!Array.isArray(components) || components.length === 0) {
      throw new ValidationError('a kit needs at least one component');
    }
    const seen = new Set<string>();
    for (const { sku, quantity } of components) {
      const part = this.#products.get(sku);
      if (!part) throw new ValidationError(`component ${sku} is not in the catalog`);
      if (part.components) throw new ValidationError(`component ${sku} is a kit itself`);
      if (seen.has(sku)) throw new ValidationError(`component ${sku} is listed twice`);
      seen.add(sku);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new ValidationError(`quantity of component ${sku} must be a positive whole number`);
      }
    }
  }

  #stored(sku: string): Product {
    const product = this.#products.get(sku);
    if (!product) throw new NotFoundError(`product ${sku} not found`);
    return product;
  }
}
