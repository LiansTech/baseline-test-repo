import { ConflictError, NotFoundError, ValidationError } from './errors.ts';
import { assertPrice, type Cents } from './money.ts';

/** One part of a kit: `quantity` units of `sku` go into every kit. */
export interface KitComponent {
  sku: string;
  quantity: number;
}

export interface Product {
  sku: string;
  name: string;
  priceCents: Cents;
  /** Inactive products stay on old orders but can't be ordered again. */
  active: boolean;
  /**
   * Set for a kit: a product sold as a bundle of other products. A kit holds no
   * stock of its own; ordering one draws on its components' stock.
   */
  components?: KitComponent[];
}

export function isKit(product: Product): boolean {
  return product.components !== undefined;
}

/** A copy of `product` that shares nothing with it, components included. */
function copy(product: Product): Product {
  const { components, ...rest } = product;
  return components ? { ...rest, components: components.map((c) => ({ ...c })) } : { ...rest };
}

/** The products on sale, keyed by SKU. Callers get copies, never the stored rows. */
export class Catalog {
  #products = new Map<string, Product>();

  /** Kits are added after the other products, so a seed may list them in any order. */
  constructor(products: Product[] = []) {
    for (const product of products) if (!isKit(product)) this.add(product);
    for (const product of products) if (isKit(product)) this.add(product);
  }

  add(product: Product): Product {
    if (!product.sku.trim()) throw new ValidationError('sku must not be empty');
    if (!product.name.trim()) throw new ValidationError('name must not be empty');
    assertPrice(product.priceCents);
    if (product.components !== undefined) this.#assertComponents(product.sku, product.components);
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

  /** A kit lists one or more distinct products already in the catalog, none of them a kit. */
  #assertComponents(kitSku: string, components: unknown): void {
    if (!Array.isArray(components) || components.length === 0) {
      throw new ValidationError(`kit ${kitSku} must list at least one component`);
    }
    const seen = new Set<string>();
    for (const component of components as Array<Partial<KitComponent> | null>) {
      const sku = component?.sku;
      const quantity = component?.quantity;
      if (typeof sku !== 'string' || !sku.trim()) {
        throw new ValidationError(`every component of kit ${kitSku} needs a sku`);
      }
      if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
        throw new ValidationError(
          `quantity of ${sku} in kit ${kitSku} must be a positive whole number`,
        );
      }
      if (seen.has(sku)) throw new ValidationError(`kit ${kitSku} lists ${sku} more than once`);
      seen.add(sku);
      if (sku === kitSku) throw new ValidationError(`kit ${kitSku} cannot contain itself`);
      const part = this.#products.get(sku);
      if (!part) throw new ValidationError(`component ${sku} of kit ${kitSku} is not in the catalog`);
      if (isKit(part)) throw new ValidationError(`kit ${kitSku} cannot contain kit ${sku}`);
    }
  }

  #stored(sku: string): Product {
    const product = this.#products.get(sku);
    if (!product) throw new NotFoundError(`product ${sku} not found`);
    return product;
  }
}
