import type { Catalog, KitComponent } from "./catalog.ts";
import { ConflictError, ValidationError } from "./errors.ts";
import type { Inventory } from "./inventory.ts";
import { stockNeeded } from "./kits.ts";
import type { Cents } from "./money.ts";
import { totals, type Totals } from "./pricing.ts";

export type OrderStatus = "pending" | "paid" | "cancelled";

export interface OrderLine {
  sku: string;
  /** The product's name and price when the order was placed. */
  name: string;
  quantity: number;
  unitCents: Cents;
  lineCents: Cents;
  /** For a kit, what one kit was made of when the order was placed. */
  components?: KitComponent[];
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
    if (input.lines.length === 0)
      throw new ValidationError("an order needs at least one line");
    // The same SKU twice is one line with the quantities added up.
    const quantities = new Map<string, number>();
    for (const { sku, quantity } of input.lines) {
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new ValidationError(
          `quantity for ${sku} must be a positive whole number`,
        );
      }
      quantities.set(sku, (quantities.get(sku) ?? 0) + quantity);
    }
    const lines = [...quantities].map(([sku, quantity]): OrderLine => {
      const product = this.#deps.catalog.get(sku);
      if (!product.active)
        throw new ValidationError(`product ${sku} is no longer sold`);
      // A kit is only sold while every product it is made of is.
      for (const component of product.components ?? []) {
        if (!this.#deps.catalog.get(component.sku).active) {
          throw new ValidationError(
            `product ${sku} is no longer sold: ${component.sku} is not`,
          );
        }
      }
      return {
        sku,
        name: product.name,
        quantity,
        unitCents: product.priceCents,
        lineCents: product.priceCents * quantity,
        ...(product.components ? { components: product.components } : {}),
      };
    });

    // A kit reserves its components' stock. Lines are added up per SKU first, so a kit
    // and one of its components in the same order draw on the same stock.
    const reserved: Array<[string, number]> = [];
    try {
      for (const [sku, quantity] of stockNeeded(lines)) {
        this.#deps.inventory.reserve(sku, quantity);
        reserved.push([sku, quantity]);
      }
    } catch (err) {
      for (const [sku, quantity] of reserved)
        this.#deps.inventory.release(sku, quantity);
      throw err;
    }

    const now = this.#deps.now().toISOString();
    const order: Order = {
      id: `ord_${this.#nextId++}`,
      status: "pending",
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
    if (order.status !== "pending") {
      throw new ConflictError(
        `order ${id} is ${order.status}; only a pending order can be paid`,
      );
    }
    return this.#update(order, { status: "paid" });
  }

  /** Cancels the order and gives its reserved stock back. */
  cancel(id: string): Order {
    const order = this.#stored(id);
    // Only an order that still holds its reservation can give it back.
    if (order.status !== "pending" && order.status !== "paid") {
      throw new ConflictError(
        `order ${id} is ${order.status}; only a pending or paid order can be cancelled`,
      );
    }
    for (const [sku, quantity] of stockNeeded(order.lines)) {
      this.#deps.inventory.release(sku, quantity);
    }
    return this.#update(order, { status: "cancelled" });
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
