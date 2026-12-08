import type { Catalog } from './catalog.ts';
import { ConflictError, NotFoundError, ValidationError } from './errors.ts';
import type { Inventory } from './inventory.ts';
import type { Cents } from './money.ts';
import { totals, type Totals } from './pricing.ts';

export type OrderStatus = 'pending' | 'paid' | 'cancelled' | 'expired';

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
  /** When a still-pending order expires and gives its stock back: `createdAt` plus the window. */
  expiresAt: string;
}

export interface NewOrder {
  lines: Array<{ sku: string; quantity: number }>;
}

export interface OrderServiceDeps {
  catalog: Catalog;
  inventory: Inventory;
  taxRateBasisPoints: number;
  /** How long an order may stay pending before it expires. */
  orderTtlMinutes: number;
  now?: () => Date;
}

/**
 * The longest pending window an order may have. A JavaScript date tops out at
 * 8.64e15 ms past the epoch; capping the window at half of that leaves the
 * other half for the clock, so `createdAt + window` is a valid date for any
 * clock before roughly the year 138,000. That is still "never expires" for
 * every practical purpose.
 */
export const MAX_ORDER_TTL_MINUTES = 8.64e15 / 2 / 60_000;

/**
 * Places orders and moves them through their lifecycle. Callers get copies.
 *
 * A pending order expires once the clock reaches its `expiresAt`. Expiry is
 * applied lazily, whenever the order is read or acted on, before a new order
 * reserves stock, and by `expireDue` (which the product routes call before
 * reporting availability), so an overdue order never shows up as pending or
 * holds stock a new order needs.
 */
export class OrderService {
  #orders = new Map<string, Order>();
  #nextId = 1;
  #deps: Required<OrderServiceDeps>;

  constructor(deps: OrderServiceDeps) {
    const ttl = deps.orderTtlMinutes;
    if (!Number.isFinite(ttl) || ttl <= 0 || ttl > MAX_ORDER_TTL_MINUTES) {
      throw new RangeError(
        `orderTtlMinutes must be a positive number no larger than ${MAX_ORDER_TTL_MINUTES}, not ${ttl}`,
      );
    }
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

    // Overdue orders give their stock back first, so it is free for this one.
    const now = this.#deps.now();
    this.#expireAllDue(now);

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

    const expiresAt = new Date(now.getTime() + this.#deps.orderTtlMinutes * 60_000);
    const order: Order = {
      id: `ord_${this.#nextId++}`,
      status: 'pending',
      lines,
      ...totals(lines, this.#deps.taxRateBasisPoints),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
    this.#orders.set(order.id, order);
    return structuredClone(order);
  }

  get(id: string): Order {
    return structuredClone(this.#stored(id));
  }

  /** Every order, oldest first. */
  list(): Order[] {
    const now = this.#deps.now();
    return [...this.#orders.values()].map((order) => {
      this.#expireIfDue(order, now);
      return structuredClone(order);
    });
  }

  /** Expires every pending order that is due; returns their ids, oldest first. */
  expireDue(): string[] {
    return this.#expireAllDue(this.#deps.now());
  }

  #expireAllDue(now: Date): string[] {
    const expired: string[] = [];
    for (const order of this.#orders.values()) {
      if (this.#expireIfDue(order, now)) expired.push(order.id);
    }
    return expired;
  }

  pay(id: string): Order {
    const order = this.#stored(id);
    if (order.status !== 'pending') {
      throw new ConflictError(`order ${id} is ${order.status}; only a pending order can be paid`);
    }
    return this.#update(order, { status: 'paid' });
  }

  /** Cancels the order and gives its reserved stock back. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    // Only an order still holding its reservation can be cancelled.
    if (order.status !== 'pending' && order.status !== 'paid') {
      throw new ConflictError(`order ${id} is ${order.status}; only a pending or paid order can be cancelled`);
    }
    for (const line of order.lines) this.#deps.inventory.release(line.sku, line.quantity);
    return this.#update(order, { status: 'cancelled' });
  }

  /** The stored order, expired first if it is due. */
  #stored(id: string): Order {
    const order = this.#orders.get(id);
    if (!order) throw new NotFoundError(`order ${id} not found`);
    this.#expireIfDue(order, this.#deps.now());
    return order;
  }

  /**
   * Expires `order` if it is pending and `now` has reached its `expiresAt`,
   * releasing its stock. Only a pending order can expire, so its stock is
   * released once however many times this runs. Returns whether it expired.
   */
  #expireIfDue(order: Order, now: Date): boolean {
    if (order.status !== 'pending' || now.getTime() < Date.parse(order.expiresAt)) return false;
    for (const line of order.lines) this.#deps.inventory.release(line.sku, line.quantity);
    // However late it is noticed, the order expired at its expiresAt.
    Object.assign(order, { status: 'expired', updatedAt: order.expiresAt });
    return true;
  }

  #update(order: Order, patch: Partial<Order>): Order {
    Object.assign(order, patch, { updatedAt: this.#deps.now().toISOString() });
    return structuredClone(order);
  }
}
