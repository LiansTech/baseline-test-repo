import type { Catalog, Component } from './catalog.ts';
import { ConflictError, ValidationError } from './errors.ts';
import type { Inventory } from './inventory.ts';
import { stockDrawn } from './kits.ts';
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
  /** Set when the line is a kit: what one kit was made of when the order was placed. */
  components?: Component[];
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
        ...(product.components ? { components: product.components } : {}),
      };
    });

    // A kit can't sell stock of a product that is no longer sold on its own. The
    // kit itself is still for sale, so this is a clash of state, like no stock.
    for (const { sku, components } of lines) {
      for (const part of components ?? []) {
        if (!this.#deps.catalog.get(part.sku).active) {
          throw new ConflictError(`product ${sku} contains ${part.sku}, which is no longer sold`);
        }
      }
    }

    // A kit and its components on the same order draw on the same stock.
    const needed = new Map<string, number>();
    for (const line of lines) {
      for (const { sku, quantity } of stockDrawn(line, line.quantity)) {
        needed.set(sku, (needed.get(sku) ?? 0) + quantity);
      }
    }
    const reserved: Array<[string, number]> = [];
    try {
      for (const [sku, quantity] of needed) {
        this.#deps.inventory.reserve(sku, quantity);
        reserved.push([sku, quantity]);
      }
    } catch (err) {
      for (const [sku, quantity] of reserved) this.#deps.inventory.release(sku, quantity);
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

  /** Cancels a pending or paid order and gives its reserved stock back. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    if (order.status !== 'pending' && order.status !== 'paid') {
      throw new ConflictError(
        `order ${id} is ${order.status}; only a pending or paid order can be cancelled`,
      );
    }
    for (const line of order.lines) {
      for (const { sku, quantity } of stockDrawn(line, line.quantity)) {
        this.#deps.inventory.release(sku, quantity);
      }
    }
    return this.#update(order, { status: 'cancelled' });
  }

  #stored(id: string): Order {
    const order = this.#orders.get(id);
    if (!order) throw new Error(`order ${id} not found`);
    return order;
  }

  #update(order: Order, patch: Partial<Order>): Order {
    Object.assign(order, patch, { updatedAt: this.#deps.now().toISOString() });
    return structuredClone(order);
  }
}
