import type { Catalog } from './catalog.ts';
import { ConflictError, NotFoundError, ValidationError } from './errors.ts';
import type { Inventory } from './inventory.ts';
import { percentOf, type Cents } from './money.ts';
import { totals, type Totals } from './pricing.ts';

export type OrderStatus = 'pending' | 'paid' | 'cancelled' | 'refunded';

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
  /** The sum of the order's refunds; 0 before any. */
  refundedCents: Cents;
  createdAt: string;
  updatedAt: string;
}

export interface NewOrder {
  lines: Array<{ sku: string; quantity: number }>;
}

export interface RefundLine {
  sku: string;
  quantity: number;
  /** `quantity` times the line's `unitCents` on the order. */
  lineCents: Cents;
}

/** Money and units given back from a paid order. */
export interface Refund {
  id: string;
  orderId: string;
  lines: RefundLine[];
  subtotalCents: Cents;
  taxCents: Cents;
  /** `subtotalCents + taxCents`. */
  amountCents: Cents;
  createdAt: string;
}

export interface NewRefund {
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
  /** Each order's refunds, oldest first, keyed by order id. */
  #refunds = new Map<string, Refund[]>();
  #nextRefundId = 1;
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
      refundedCents: 0,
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

  /** Cancels the order and gives back the reserved stock it has not refunded yet. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    if (order.status !== 'pending' && order.status !== 'paid') {
      throw new ConflictError(`order ${id} is ${order.status}; it can no longer be cancelled`);
    }
    const refunded = this.#refundedQuantities(id);
    for (const line of order.lines) {
      const remaining = line.quantity - (refunded.get(line.sku) ?? 0);
      if (remaining > 0) this.#deps.inventory.release(line.sku, remaining);
    }
    return this.#update(order, { status: 'cancelled' });
  }

  /**
   * Refunds some units of a paid order and gives them back to stock.
   *
   * Tax is worked out on everything refunded so far, so the refunds of every
   * unit add up to exactly the order's `totalCents`, however they are split.
   * A refusal records nothing and moves no stock.
   */
  refund(id: string, input: NewRefund): Refund {
    const order = this.#stored(id);
    if (order.status !== 'paid') {
      throw new ConflictError(`order ${id} is ${order.status}; only a paid order can be refunded`);
    }
    const wanted = refundQuantities(input);

    // Every SKU must be on the order (a bad request) before any count is weighed (a clash).
    const ordered = new Map(order.lines.map((line) => [line.sku, line]));
    for (const sku of wanted.keys()) {
      if (!ordered.has(sku)) throw new ValidationError(`${sku} is not on order ${id}`);
    }
    const refunded = this.#refundedQuantities(id);
    const lines: RefundLine[] = [];
    for (const [sku, quantity] of wanted) {
      const line = ordered.get(sku);
      if (!line) throw new ValidationError(`${sku} is not on order ${id}`);
      const left = line.quantity - (refunded.get(sku) ?? 0);
      if (quantity > left) {
        throw new ConflictError(
          `cannot refund ${quantity} of ${sku} on order ${id}: only ${left} left to refund`,
        );
      }
      lines.push({ sku, quantity, lineCents: line.unitCents * quantity });
    }
    // The units are still reserved for the order; check them all before releasing any.
    for (const { sku, quantity } of lines) {
      const { reserved } = this.#deps.inventory.level(sku);
      if (reserved < quantity) {
        throw new ConflictError(`cannot refund ${quantity} of ${sku}: only ${reserved} reserved`);
      }
    }

    const earlier = this.#refunds.get(id) ?? [];
    const subtotalCents = lines.reduce((sum, line) => sum + line.lineCents, 0);
    const refundedSubtotal = earlier.reduce((sum, r) => sum + r.subtotalCents, 0);
    const refundedTax = earlier.reduce((sum, r) => sum + r.taxCents, 0);
    const taxCents =
      percentOf(refundedSubtotal + subtotalCents, this.#deps.taxRateBasisPoints) - refundedTax;

    const now = this.#deps.now().toISOString();
    for (const { sku, quantity } of lines) this.#deps.inventory.release(sku, quantity);
    const refund: Refund = {
      id: `ref_${this.#nextRefundId++}`,
      orderId: id,
      lines,
      subtotalCents,
      taxCents,
      amountCents: subtotalCents + taxCents,
      createdAt: now,
    };
    this.#refunds.set(id, [...earlier, refund]);

    const everyUnit = order.lines.every(
      (line) => (refunded.get(line.sku) ?? 0) + (wanted.get(line.sku) ?? 0) === line.quantity,
    );
    this.#update(
      order,
      {
        refundedCents: order.refundedCents + refund.amountCents,
        ...(everyUnit ? { status: 'refunded' as const } : {}),
      },
      now,
    );
    return structuredClone(refund);
  }

  /** The order's refunds, oldest first. */
  refunds(id: string): Refund[] {
    this.#stored(id);
    return structuredClone(this.#refunds.get(id) ?? []);
  }

  #stored(id: string): Order {
    const order = this.#orders.get(id);
    if (!order) throw new NotFoundError(`order ${id} not found`);
    return order;
  }

  /** Units refunded so far per SKU. */
  #refundedQuantities(id: string): Map<string, number> {
    const quantities = new Map<string, number>();
    for (const refund of this.#refunds.get(id) ?? []) {
      for (const { sku, quantity } of refund.lines) {
        quantities.set(sku, (quantities.get(sku) ?? 0) + quantity);
      }
    }
    return quantities;
  }

  /** Pass `now` when the caller stamps other records in the same change, so they agree. */
  #update(order: Order, patch: Partial<Order>, now = this.#deps.now().toISOString()): Order {
    Object.assign(order, patch, { updatedAt: now });
    return structuredClone(order);
  }
}

/**
 * The units a refund asks for, per SKU. The body comes straight from the
 * caller, so its shape is checked here; the same SKU twice is one line.
 */
function refundQuantities(input: unknown): Map<string, number> {
  const lines = (input as { lines?: unknown } | null | undefined)?.lines;
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new ValidationError('a refund needs a non-empty lines array');
  }
  const quantities = new Map<string, number>();
  lines.forEach((line: unknown, i) => {
    const { sku, quantity } = (line ?? {}) as { sku?: unknown; quantity?: unknown };
    if (typeof sku !== 'string' || !sku.trim()) {
      throw new ValidationError(`lines[${i}].sku must be a non-empty string`);
    }
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError(`quantity for ${sku} must be a positive whole number`);
    }
    quantities.set(sku, (quantities.get(sku) ?? 0) + quantity);
  });
  return quantities;
}
