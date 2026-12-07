import type { Catalog } from './catalog.ts';
import { ConflictError, ValidationError } from './errors.ts';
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

/** An `Idempotency-Key` may be 1 to this many characters long. */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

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
  /** Per idempotency key, the request it came with and the order it placed. */
  #placedByKey = new Map<string, { request: string; orderId: string }>();
  #deps: Required<OrderServiceDeps>;

  constructor(deps: OrderServiceDeps) {
    this.#deps = { now: () => new Date(), ...deps };
  }

  /**
   * Places an order and reserves its stock: every line or none.
   *
   * With an `idempotencyKey`, a repeat of the same request answers the order
   * the first one placed, as it is now, and places nothing. The same key with
   * different lines is a conflict. A request that fails is not remembered.
   */
  create(input: NewOrder, idempotencyKey?: string): Order {
    if (idempotencyKey === undefined) return this.#place(input);
    if (idempotencyKey.length < 1 || idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new ValidationError(
        `an idempotency key must be 1 to ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
      );
    }
    const request = fingerprint(input);
    const seen = this.#placedByKey.get(idempotencyKey);
    if (seen) {
      if (seen.request !== request) {
        throw new ConflictError('this idempotency key was already used for a different order');
      }
      return this.get(seen.orderId);
    }
    const order = this.#place(input);
    this.#placedByKey.set(idempotencyKey, { request, orderId: order.id });
    return order;
  }

  #place(input: NewOrder): Order {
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

  /** Cancels the order and gives its reserved stock back. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    for (const line of order.lines) this.#deps.inventory.release(line.sku, line.quantity);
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

/** The lines of a request, in order, as SKU and quantity: what makes two requests the same. */
function fingerprint(input: NewOrder): string {
  const lines: unknown = (input as Partial<NewOrder> | undefined)?.lines;
  if (!Array.isArray(lines)) return JSON.stringify(lines ?? null);
  return JSON.stringify(
    lines.map((line: Partial<NewOrder['lines'][number]> | null | undefined) => [
      line?.sku ?? null,
      line?.quantity ?? null,
    ]),
  );
}
