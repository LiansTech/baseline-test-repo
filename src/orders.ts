import type { Catalog } from './catalog.ts';
import { ConflictError, NotFoundError, ValidationError } from './errors.ts';
import type { Inventory } from './inventory.ts';
import { percentOf, type Cents } from './money.ts';
import { totals, type Totals } from './pricing.ts';

/** `refunded` is a paid order whose every unit has been refunded. */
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
  /** `quantity` times the order line's `unitCents`. */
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

  /** Cancels the order and gives back the reserved stock that hasn't been refunded already. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    if (order.status === 'refunded' || order.status === 'cancelled') {
      throw new ConflictError(`order ${id} is ${order.status}; it can't be cancelled`);
    }
    const refunded = this.#refundedQuantities(id);
    for (const line of order.lines) {
      const left = line.quantity - (refunded.get(line.sku) ?? 0);
      if (left > 0) this.#deps.inventory.release(line.sku, left);
    }
    return this.#update(order, { status: 'cancelled' });
  }

  /**
   * Refunds some units of a paid order and gives them back to stock. The tax refunded is
   * the tax on everything refunded so far minus the tax refunded before, so refunding
   * every unit, however split up, gives back exactly the order's total.
   */
  refund(id: string, input: NewRefund): Refund {
    const order = this.#stored(id);
    if (order.status !== 'paid') {
      throw new ConflictError(`order ${id} is ${order.status}; only a paid order can be refunded`);
    }
    const quantities = refundQuantities(input);
    const refunded = this.#refundedQuantities(id);
    const onOrder = new Map(order.lines.map((line) => [line.sku, line]));
    for (const sku of quantities.keys()) {
      if (!onOrder.has(sku)) throw new ValidationError(`${sku} is not on order ${id}`);
    }
    const lines = [...quantities].map(([sku, quantity]): RefundLine => {
      const line = onOrder.get(sku)!;
      const left = line.quantity - (refunded.get(sku) ?? 0);
      if (quantity > left) {
        throw new ConflictError(
          `can't refund ${quantity} of ${sku} on order ${id}; ${left} left to refund`,
        );
      }
      return { sku, quantity, lineCents: line.unitCents * quantity };
    });

    const previous = this.#refunds.get(id) ?? [];
    const subtotalCents = lines.reduce((sum, line) => sum + line.lineCents, 0);
    const refundedSubtotal = previous.reduce((sum, r) => sum + r.subtotalCents, 0);
    const refundedTax = previous.reduce((sum, r) => sum + r.taxCents, 0);
    const taxCents =
      percentOf(refundedSubtotal + subtotalCents, this.#deps.taxRateBasisPoints) - refundedTax;

    const released: RefundLine[] = [];
    try {
      for (const line of lines) {
        this.#deps.inventory.release(line.sku, line.quantity);
        released.push(line);
      }
    } catch (err) {
      for (const line of released) this.#deps.inventory.reserve(line.sku, line.quantity);
      throw err;
    }

    const now = this.#deps.now().toISOString();
    const refund: Refund = {
      id: `ref_${this.#nextRefundId++}`,
      orderId: id,
      lines,
      subtotalCents,
      taxCents,
      amountCents: subtotalCents + taxCents,
      createdAt: now,
    };
    this.#refunds.set(id, [...previous, refund]);
    const allRefunded = order.lines.every(
      (line) => line.quantity === (refunded.get(line.sku) ?? 0) + (quantities.get(line.sku) ?? 0),
    );
    order.refundedCents += refund.amountCents;
    if (allRefunded) order.status = 'refunded';
    order.updatedAt = now;
    return structuredClone(refund);
  }

  /** The order's refunds, oldest first. */
  refunds(id: string): Refund[] {
    this.#stored(id);
    return structuredClone(this.#refunds.get(id) ?? []);
  }

  /** Units refunded so far from order `id`, per SKU. */
  #refundedQuantities(id: string): Map<string, number> {
    const refunded = new Map<string, number>();
    for (const refund of this.#refunds.get(id) ?? []) {
      for (const { sku, quantity } of refund.lines) {
        refunded.set(sku, (refunded.get(sku) ?? 0) + quantity);
      }
    }
    return refunded;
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

/**
 * The units a refund asks for, per SKU. The same SKU twice is one line with the quantities
 * added up. The body comes straight off the wire, so its shape is checked here.
 */
function refundQuantities(input: NewRefund): Map<string, number> {
  const lines: unknown = (input as Partial<NewRefund> | undefined)?.lines;
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new ValidationError('a refund needs at least one line');
  }
  const quantities = new Map<string, number>();
  for (const line of lines as unknown[]) {
    if (typeof line !== 'object' || line === null) {
      throw new ValidationError('each refund line needs a sku and a quantity');
    }
    const { sku, quantity } = line as { sku?: unknown; quantity?: unknown };
    if (typeof sku !== 'string') throw new ValidationError('each refund line needs a sku');
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError(`quantity for ${sku} must be a positive whole number`);
    }
    quantities.set(sku, (quantities.get(sku) ?? 0) + quantity);
  }
  return quantities;
}
