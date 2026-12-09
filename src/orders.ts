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

/** Places orders and moves them through their lifecycle. Callers get copies. */
export class OrderService {
  #orders = new Map<string, Order>();
  /** Per order, the most units of each SKU it has held; see changeLines. */
  #peaks = new Map<string, Map<string, number>>();
  #nextId = 1;
  #deps: Required<OrderServiceDeps>;

  constructor(deps: OrderServiceDeps) {
    this.#deps = { now: () => new Date(), ...deps };
  }

  /** Places an order and reserves its stock: every line or none. */
  create(input: NewOrder): Order {
    const lines = [...this.#quantities(input)].map(([sku, quantity]) =>
      this.#priced(sku, quantity),
    );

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
    this.#peaks.delete(id); // only a pending order can change, so peaks are done
    return this.#update(order, { status: 'paid' });
  }

  /** Cancels the order and gives its reserved stock back. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    for (const line of order.lines) this.#deps.inventory.release(line.sku, line.quantity);
    this.#peaks.delete(id);
    return this.#update(order, { status: 'cancelled' });
  }

  /**
   * Replaces a pending order's lines and moves its stock by the difference:
   * every change or none. A SKU already on the order keeps the name and price
   * it was ordered at; a new SKU is priced from today's catalog.
   */
  changeLines(id: string, input: NewOrder): Order {
    const order = this.#stored(id);
    if (order.status !== 'pending') {
      throw new ConflictError(
        `order ${id} is ${order.status}; only a pending order can be changed`,
      );
    }
    const quantities = this.#quantities(input);
    const kept = new Map(order.lines.map((line) => [line.sku, line]));
    const peaks = this.#peaks.get(id) ?? new Map<string, number>();
    const peak = (sku: string) => Math.max(peaks.get(sku) ?? 0, kept.get(sku)?.quantity ?? 0);

    const lines = [...quantities].map(([sku, quantity]): OrderLine => {
      const before = kept.get(sku);
      if (!before) return this.#priced(sku, quantity);
      // A product no longer sold may stay on the order, but never above the
      // most units the order has held of it, so a cut can still be undone.
      if (quantity > peak(sku) && !this.#deps.catalog.find(sku)?.active) {
        throw new ValidationError(
          `product ${sku} is no longer sold; its quantity can't go above ${peak(sku)}`,
        );
      }
      return { ...before, quantity, lineCents: before.unitCents * quantity };
    });

    // How many more units each SKU needs; negative gives units back.
    const deltas = new Map<string, number>();
    for (const line of order.lines) deltas.set(line.sku, -line.quantity);
    for (const [sku, quantity] of quantities) deltas.set(sku, (deltas.get(sku) ?? 0) + quantity);

    // Check every SKU before touching any, so a refusal leaves stock as it was.
    const short = [...deltas].filter(
      ([sku, delta]) => delta > 0 && this.#deps.inventory.available(sku) < delta,
    );
    if (short.length > 0) {
      throw new ConflictError(`not enough stock for ${short.map(([sku]) => sku).join(', ')}`);
    }
    for (const [sku, delta] of deltas) {
      if (delta > 0) this.#deps.inventory.reserve(sku, delta);
      else if (delta < 0) this.#deps.inventory.release(sku, -delta);
    }

    // Keep the peak of a SKU taken off the order too: the cap is the most the
    // order has ever held, even if the SKU is later added back.
    const nextPeaks = new Map(peaks);
    for (const line of [...order.lines, ...lines]) {
      nextPeaks.set(line.sku, Math.max(nextPeaks.get(line.sku) ?? 0, line.quantity));
    }
    this.#peaks.set(id, nextPeaks);
    return this.#update(order, { lines, ...totals(lines, this.#deps.taxRateBasisPoints) });
  }

  /**
   * The quantity per SKU that `input` asks for, in the order the SKUs first
   * appear. The same SKU twice is one line with the quantities added up.
   */
  #quantities(input: NewOrder): Map<string, number> {
    // The HTTP body arrives unchecked, so don't trust the type.
    const lines: unknown = (input as { lines?: unknown } | null | undefined)?.lines;
    if (!Array.isArray(lines))
      throw new ValidationError('lines must be a list of { sku, quantity }');
    if (lines.length === 0) throw new ValidationError('an order needs at least one line');
    const quantities = new Map<string, number>();
    for (const line of lines as unknown[]) {
      if (typeof line !== 'object' || line === null) {
        throw new ValidationError('each line must be an object with a sku and a quantity');
      }
      const { sku, quantity } = line as Record<string, unknown>;
      if (typeof sku !== 'string') throw new ValidationError('each line needs a sku');
      if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
        throw new ValidationError(`quantity for ${sku} must be a positive whole number`);
      }
      quantities.set(sku, (quantities.get(sku) ?? 0) + quantity);
    }
    return quantities;
  }

  /** A line for `sku` at today's catalog name and price; the product must be on sale. */
  #priced(sku: string, quantity: number): OrderLine {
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
