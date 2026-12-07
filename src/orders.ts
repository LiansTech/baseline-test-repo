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

function line(sku: string, name: string, quantity: number, unitCents: Cents): OrderLine {
  return { sku, name, quantity, unitCents, lineCents: unitCents * quantity };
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
    const lines = [...this.#quantities(input)].map(([sku, quantity]): OrderLine => {
      const product = this.#deps.catalog.get(sku);
      if (!product.active) throw new ValidationError(`product ${sku} is no longer sold`);
      return line(sku, product.name, quantity, product.priceCents);
    });
    this.#adjustStock(lines.map(({ sku, quantity }) => ({ sku, change: quantity })));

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

  /**
   * Replaces a pending order's lines and reserves or releases the difference in
   * stock: all of it or none. A SKU already on the order keeps the name and price
   * it was ordered at, and may stay at the same or a smaller quantity once it is
   * no longer sold; a SKU new to the order is priced from today's catalog.
   */
  changeLines(id: string, input: NewOrder): Order {
    const order = this.#stored(id);
    if (order.status !== 'pending') {
      throw new ConflictError(
        `order ${id} is ${order.status}; only a pending order can be changed`,
      );
    }
    const before = new Map(order.lines.map((l) => [l.sku, l]));
    const lines = [...this.#quantities(input)].map(([sku, quantity]): OrderLine => {
      const product = this.#deps.catalog.get(sku);
      const kept = before.get(sku);
      if (!product.active && (!kept || quantity > kept.quantity)) {
        throw new ValidationError(
          kept
            ? `product ${sku} is no longer sold; its quantity can only stay at ${kept.quantity} or go down`
            : `product ${sku} is no longer sold`,
        );
      }
      return kept
        ? line(sku, kept.name, quantity, kept.unitCents)
        : line(sku, product.name, quantity, product.priceCents);
    });

    const after = new Map(lines.map((l) => [l.sku, l.quantity]));
    const skus = new Set([...before.keys(), ...after.keys()]);
    this.#adjustStock(
      [...skus].map((sku) => ({
        sku,
        change: (after.get(sku) ?? 0) - (before.get(sku)?.quantity ?? 0),
      })),
    );

    return this.#update(order, { lines, ...totals(lines, this.#deps.taxRateBasisPoints) });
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

  /** Cancels the order and gives its reserved stock back. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    for (const line of order.lines) this.#deps.inventory.release(line.sku, line.quantity);
    return this.#update(order, { status: 'cancelled' });
  }

  /**
   * Checks an order's lines and adds up repeated SKUs: each SKU's quantity, in the
   * order the SKUs first appear.
   */
  #quantities(input: NewOrder): Map<string, number> {
    if (input.lines.length === 0) throw new ValidationError('an order needs at least one line');
    // The same SKU twice is one line with the quantities added up.
    const quantities = new Map<string, number>();
    for (const { sku, quantity } of input.lines) {
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new ValidationError(`quantity for ${sku} must be a positive whole number`);
      }
      quantities.set(sku, (quantities.get(sku) ?? 0) + quantity);
    }
    return quantities;
  }

  /**
   * Reserves the positive changes and releases the negative ones: every change or
   * none. Reservations go first, since only they can be refused for lack of stock.
   */
  #adjustStock(changes: Array<{ sku: string; change: number }>): void {
    const { inventory } = this.#deps;
    const ordered = [
      ...changes.filter(({ change }) => change > 0),
      ...changes.filter(({ change }) => change < 0),
    ];
    const done: Array<{ sku: string; change: number }> = [];
    try {
      for (const step of ordered) {
        if (step.change > 0) inventory.reserve(step.sku, step.change);
        else inventory.release(step.sku, -step.change);
        done.push(step);
      }
    } catch (err) {
      for (const { sku, change } of done.reverse()) {
        if (change > 0) inventory.release(sku, change);
        else inventory.reserve(sku, -change);
      }
      throw err;
    }
  }

  #stored(id: string): Order {
    const order = this.#orders.get(id);
    if (!order) throw new NotFoundError(`order ${id} not found`);
    return order;
  }

  #update(order: Order, patch: Partial<Order>): Order {
    Object.assign(order, patch, { updatedAt: this.#deps.now().toISOString() });
    return structuredClone(order);
  }
}
