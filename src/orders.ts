import type { Catalog } from './catalog.ts';
import { ConflictError, NotFoundError, ValidationError } from './errors.ts';
import type { Inventory } from './inventory.ts';
import type { Cents } from './money.ts';
import { totals, type Totals } from './pricing.ts';

export type OrderStatus = 'pending' | 'paid' | 'shipped' | 'cancelled';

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
  /** When the order shipped (ISO 8601); null until it ships. */
  shippedAt: string | null;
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
    if (input.lines.length === 0) throw new ValidationError('an order needs at least one line');
    // The same SKU twice is one line with the quantities added up.
    const quantities = new Map<string, number>();
    for (const { sku, quantity } of input.lines) {
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new ValidationError(`quantity for ${sku} must be a positive whole number`);
      }
      quantities.set(sku, (quantities.get(sku) ?? 0) + quantity);
    }
    const lines = [...quantities].map(([sku, quantity]): OrderLine => {
      const product = this.#deps.catalog.get(sku);
      if (!product.active) throw new ValidationError(`product ${sku} is no longer sold`);
      return {
        sku,
        name: product.name,
        quantity,
        unitCents: product.priceCents,
        lineCents: product.priceCents * quantity,
      };
    });

    const reserved: OrderLine[] = [];
    try {
      for (const line of lines) {
        this.#deps.inventory.reserve(line.sku, line.quantity);
        reserved.push(line);
      }
    } catch (err) {
      for (const line of reserved) this.#deps.inventory.release(line.sku, line.quantity);
      throw err;
    }

    const now = this.#deps.now().toISOString();
    const order: Order = {
      id: `ord_${this.#nextId++}`,
      status: 'pending',
      lines,
      ...totals(lines, this.#deps.taxRateBasisPoints),
      createdAt: now,
      updatedAt: now,
      shippedAt: null,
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

  /** Ships a paid order and takes its units out of stock. */
  ship(id: string): Order {
    const order = this.#stored(id);
    if (order.status !== 'paid') {
      throw new ConflictError(`order ${id} is ${order.status}; only a paid order can be shipped`);
    }
    // Check every line before touching stock, so a refusal changes nothing.
    for (const line of order.lines) {
      const { onHand, reserved } = this.#deps.inventory.level(line.sku);
      if (reserved < line.quantity || onHand < line.quantity) {
        throw new ConflictError(`stock for ${line.sku} no longer covers order ${id}`);
      }
    }
    for (const line of order.lines) this.#deps.inventory.ship(line.sku, line.quantity);
    const now = this.#deps.now().toISOString();
    return this.#update(order, { status: 'shipped', shippedAt: now }, now);
  }

  /** Cancels the order and gives its reserved stock back. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    if (order.status === 'shipped') {
      throw new ConflictError(`order ${id} has shipped and can no longer be cancelled`);
    }
    if (order.status !== 'pending' && order.status !== 'paid') {
      throw new ConflictError(`order ${id} is ${order.status}; only a pending or paid order can be cancelled`);
    }
    for (const line of order.lines) this.#deps.inventory.release(line.sku, line.quantity);
    return this.#update(order, { status: 'cancelled' });
  }

  #stored(id: string): Order {
    const order = this.#orders.get(id);
    if (!order) throw new NotFoundError(`order ${id} not found`);
    return order;
  }

  /** Applies `patch` and stamps `updatedAt`; pass `now` when the patch carries the same moment. */
  #update(order: Order, patch: Partial<Order>, now = this.#deps.now().toISOString()): Order {
    Object.assign(order, patch, { updatedAt: now });
    return structuredClone(order);
  }
}
