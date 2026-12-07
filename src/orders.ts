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
  /** When a pending order expires and its stock is released: `createdAt` plus the window. */
  expiresAt: string;
}

export interface NewOrder {
  lines: Array<{ sku: string; quantity: number }>;
}

/**
 * The longest expiry window accepted: half the ±8.64e15 ms a Date can hold,
 * so `now + window` stays a valid timestamp for any clock reading before
 * roughly the year 138,000. A longer window would make every create throw.
 */
export const MAX_ORDER_TTL_MINUTES = 8.64e15 / 2 / 60_000;

export interface OrderServiceDeps {
  catalog: Catalog;
  inventory: Inventory;
  taxRateBasisPoints: number;
  /** How long a pending order holds its stock before it expires. */
  orderTtlMinutes: number;
  now?: () => Date;
}

/**
 * Places orders and moves them through their lifecycle. Callers get copies.
 *
 * A pending order expires once the clock reaches its `expiresAt`. Expiry is
 * applied by `expireDue` (the sweep) and also whenever an order is read or
 * acted on, so a due order never looks pending even if the sweep is late.
 * Placing an order sweeps first, so stock a due order held is free for it.
 */
export class OrderService {
  #orders = new Map<string, Order>();
  #nextId = 1;
  #deps: Required<OrderServiceDeps>;

  constructor(deps: OrderServiceDeps) {
    const ttl = deps.orderTtlMinutes;
    if (!Number.isFinite(ttl) || ttl <= 0 || ttl > MAX_ORDER_TTL_MINUTES) {
      throw new RangeError(
        `orderTtlMinutes must be a positive number up to ${MAX_ORDER_TTL_MINUTES}, got ${ttl}`,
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

    // One instant for the sweep and the new order's timestamps.
    const now = this.#deps.now();
    for (const order of this.#orders.values()) this.#expireIfDue(order, now);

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

    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + this.#deps.orderTtlMinutes * 60_000).toISOString();
    const order: Order = {
      id: `ord_${this.#nextId++}`,
      status: 'pending',
      lines,
      ...totals(lines, this.#deps.taxRateBasisPoints),
      createdAt,
      updatedAt: createdAt,
      expiresAt,
    };
    this.#orders.set(order.id, order);
    return structuredClone(order);
  }

  get(id: string): Order {
    return structuredClone(this.#current(id, this.#deps.now()));
  }

  /** Every order, oldest first. */
  list(): Order[] {
    const now = this.#deps.now();
    return [...this.#orders.values()].map((order) => {
      this.#expireIfDue(order, now);
      return structuredClone(order);
    });
  }

  pay(id: string): Order {
    const now = this.#deps.now();
    const order = this.#current(id, now);
    if (order.status !== 'pending') {
      throw new ConflictError(`order ${id} is ${order.status}; only a pending order can be paid`);
    }
    return this.#update(order, { status: 'paid' }, now);
  }

  /** Cancels the order and gives its reserved stock back. */
  cancel(id: string): Order {
    const now = this.#deps.now();
    const order = this.#current(id, now);
    if (order.status === 'cancelled' || order.status === 'expired') {
      throw new ConflictError(
        `order ${id} is ${order.status}; only a pending or paid order can be cancelled`,
      );
    }
    this.#release(order);
    return this.#update(order, { status: 'cancelled' }, now);
  }

  /**
   * The sweep: expires every pending order that is due and returns them,
   * oldest first. Orders that already expired (on a read, say) are not
   * returned again and release nothing more.
   */
  expireDue(): Order[] {
    const now = this.#deps.now();
    const expired: Order[] = [];
    for (const order of this.#orders.values()) {
      if (this.#expireIfDue(order, now)) expired.push(structuredClone(order));
    }
    return expired;
  }

  #stored(id: string): Order {
    const order = this.#orders.get(id);
    if (!order) throw new NotFoundError(`order ${id} not found`);
    return order;
  }

  /** The stored order, expired first if it is due at `now`. */
  #current(id: string, now: Date): Order {
    const order = this.#stored(id);
    this.#expireIfDue(order, now);
    return order;
  }

  /**
   * Expires `order` if it is pending and `now` has reached its `expiresAt`.
   * It is stamped with `expiresAt`, not `now`: that is when it expired, however
   * late it is noticed. Returns whether it expired just now.
   */
  #expireIfDue(order: Order, now: Date): boolean {
    if (order.status !== 'pending' || now.getTime() < Date.parse(order.expiresAt)) return false;
    this.#release(order);
    Object.assign(order, { status: 'expired', updatedAt: order.expiresAt });
    return true;
  }

  /** Gives back the stock `order` holds: every line or, if one fails, none. */
  #release(order: Order): void {
    const released: OrderLine[] = [];
    try {
      for (const line of order.lines) {
        this.#deps.inventory.release(line.sku, line.quantity);
        released.push(line);
      }
    } catch (err) {
      for (const line of released) this.#deps.inventory.reserve(line.sku, line.quantity);
      throw err;
    }
  }

  #update(order: Order, patch: Partial<Order>, now: Date): Order {
    Object.assign(order, patch, { updatedAt: now.toISOString() });
    return structuredClone(order);
  }
}
