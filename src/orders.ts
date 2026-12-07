import type { Catalog } from './catalog.ts';
import { ConflictError, NotFoundError, ValidationError } from './errors.ts';
import type { Inventory } from './inventory.ts';
import type { Cents } from './money.ts';
import { totals, type Totals } from './pricing.ts';

export type OrderStatus = 'pending' | 'paid' | 'cancelled';

export interface OrderLine {
  sku: string;
  /** The product's name and price when the order was placed. */
  name: string;
  quantity: number;
  unitCents: Cents;
  lineCents: Cents;
}

export interface Order extends Totals {
  id: string;
  status: OrderStatus;
  lines: OrderLine[];
  createdAt: string;
  updatedAt: string;
}

export interface NewOrder {
  lines: Array<{ sku: string; quantity: number }>;
}

export interface OrderServiceDeps {
  catalog: Catalog;
  inventory: Inventory;
  taxRateBasisPoints: number;
  now?: () => Date;
}

/**
 * Checks an order's lines and merges them by SKU: the same SKU twice is one
 * line with the quantities added up. Throws `ValidationError` for a missing
 * or empty list, a line without a SKU, or a quantity that isn't a positive
 * whole number.
 */
function quantitiesBySku(input: NewOrder | undefined): Map<string, number> {
  const lines: unknown = input?.lines;
  if (!Array.isArray(lines)) throw new ValidationError('lines must be a list');
  if (lines.length === 0) throw new ValidationError('an order needs at least one line');
  const quantities = new Map<string, number>();
  for (const line of lines as Array<Partial<NewOrder['lines'][number]> | null>) {
    const sku = line?.sku;
    const quantity = line?.quantity;
    if (typeof sku !== 'string' || sku.length === 0) {
      throw new ValidationError('every line needs a sku');
    }
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError(`quantity for ${sku} must be a positive whole number`);
    }
    quantities.set(sku, (quantities.get(sku) ?? 0) + quantity);
  }
  return quantities;
}

/** Places orders and moves them through their lifecycle. Callers get copies. */
export class OrderService {
  #orders = new Map<string, Order>();
  #nextId = 1;
  #deps: Required<OrderServiceDeps>;

  constructor(deps: OrderServiceDeps) {
    this.#deps = { now: () => new Date(), ...deps };
  }

  /** Places an order and reserves its stock: every line or none. */
  create(input: NewOrder): Order {
    const lines = [...quantitiesBySku(input)].map(([sku, quantity]) =>
      this.#priceNewLine(sku, quantity),
    );

    this.#reserveAll(lines.map(({ sku, quantity }) => [sku, quantity]));

    const now = this.#deps.now().toISOString();
    const order: Order = {
      id: `ord_${this.#nextId++}`,
      status: 'pending',
      lines,
      ...totals(lines, this.#deps.taxRateBasisPoints),
      createdAt: now,
      updatedAt: now,
    };
    this.#orders.set(order.id, order);
    return structuredClone(order);
  }

  get(id: string): Order {
    return structuredClone(this.#stored(id));
  }

  /** Every order, oldest first. */
  list(): Order[] {
    return [...this.#orders.values()].map((order) => structuredClone(order));
  }

  pay(id: string): Order {
    const order = this.#stored(id);
    if (order.status !== 'pending') {
      throw new ConflictError(`order ${id} is ${order.status}; only a pending order can be paid`);
    }
    return this.#update(order, { status: 'paid' });
  }

  /**
   * Replaces a pending order's lines. A SKU already on the order keeps the
   * name and price it was ordered at; a new one is priced from the catalog.
   * Stock moves by the difference only. Refused changes leave the order and
   * every stock level as they were.
   */
  update(id: string, input: NewOrder): Order {
    const order = this.#stored(id);
    if (order.status !== 'pending') {
      throw new ConflictError(
        `order ${id} is ${order.status}; only a pending order can be changed`,
      );
    }
    const quantities = quantitiesBySku(input);
    const previous = new Map(order.lines.map((line) => [line.sku, line]));

    const lines = [...quantities].map(([sku, quantity]): OrderLine => {
      const kept = previous.get(sku);
      if (kept) {
        // A product no longer sold may stay on the order, but not grow.
        if (quantity > kept.quantity && !this.#deps.catalog.find(sku)?.active) {
          throw new ValidationError(`product ${sku} is no longer sold; its quantity can't go up`);
        }
        return { ...kept, quantity, lineCents: kept.unitCents * quantity };
      }
      return this.#priceNewLine(sku, quantity);
    });

    // Stock follows the difference, per SKU, across old and new lines.
    const toReserve: Array<[string, number]> = [];
    const toRelease: Array<[string, number]> = [];
    for (const sku of new Set([...previous.keys(), ...quantities.keys()])) {
      const delta = (quantities.get(sku) ?? 0) - (previous.get(sku)?.quantity ?? 0);
      if (delta > 0) toReserve.push([sku, delta]);
      if (delta < 0) toRelease.push([sku, -delta]);
    }
    this.#reserveAll(toReserve);
    for (const [sku, quantity] of toRelease) this.#deps.inventory.release(sku, quantity);

    return this.#update(order, { lines, ...totals(lines, this.#deps.taxRateBasisPoints) });
  }

  /** Cancels a pending or paid order and gives its reserved stock back. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    // Checked before releasing: a second cancel would hand back units that
    // other orders now hold.
    if (order.status !== 'pending' && order.status !== 'paid') {
      throw new ConflictError(`order ${id} is ${order.status}; it can't be cancelled`);
    }
    for (const line of order.lines) this.#deps.inventory.release(line.sku, line.quantity);
    return this.#update(order, { status: 'cancelled' });
  }

  #stored(id: string): Order {
    const order = this.#orders.get(id);
    if (!order) throw new NotFoundError(`order ${id} not found`);
    return order;
  }

  /** A line at today's catalog price; the product must still be sold. */
  #priceNewLine(sku: string, quantity: number): OrderLine {
    const product = this.#deps.catalog.get(sku);
    if (!product.active) throw new ValidationError(`product ${sku} is no longer sold`);
    return {
      sku,
      name: product.name,
      quantity,
      unitCents: product.priceCents,
      lineCents: product.priceCents * quantity,
    };
  }

  /** Reserves every `[sku, quantity]` or none: names every SKU short of stock. */
  #reserveAll(wanted: Array<[string, number]>): void {
    const { inventory } = this.#deps;
    const short = wanted.filter(([sku, quantity]) => inventory.available(sku) < quantity);
    if (short.length > 0) {
      throw new ConflictError(`not enough stock for ${short.map(([sku]) => sku).join(', ')}`);
    }
    const reserved: Array<[string, number]> = [];
    try {
      for (const [sku, quantity] of wanted) {
        inventory.reserve(sku, quantity);
        reserved.push([sku, quantity]);
      }
    } catch (err) {
      for (const [sku, quantity] of reserved) inventory.release(sku, quantity);
      throw err;
    }
  }

  #update(order: Order, patch: Partial<Order>): Order {
    Object.assign(order, patch, { updatedAt: this.#deps.now().toISOString() });
    return structuredClone(order);
  }
}
