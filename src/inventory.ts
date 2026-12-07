import { ConflictError, ValidationError } from './errors.ts';

export interface StockLevel {
  sku: string;
  /** Units in the warehouse. */
  onHand: number;
  /** Units held for orders that have not shipped yet. */
  reserved: number;
}

function assertQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new ValidationError('quantity must be a positive whole number');
  }
}

/**
 * Stock per SKU. An order reserves units when it is placed, releases them if cancelled
 * and takes them out of stock when it ships.
 */
export class Inventory {
  #levels = new Map<string, StockLevel>();

  constructor(levels: Array<{ sku: string; onHand: number }> = []) {
    for (const { sku, onHand } of levels) this.#levels.set(sku, { sku, onHand, reserved: 0 });
  }

  /** A copy of `sku`'s level; a SKU never stocked has none of anything. */
  level(sku: string): StockLevel {
    const level = this.#levels.get(sku);
    return level ? { ...level } : { sku, onHand: 0, reserved: 0 };
  }

  levels(): StockLevel[] {
    return [...this.#levels.values()]
      .sort((a, b) => a.sku.localeCompare(b.sku))
      .map((l) => ({ ...l }));
  }

  /** Units that can still be ordered. */
  available(sku: string): number {
    const { onHand, reserved } = this.level(sku);
    return onHand - reserved;
  }

  receive(sku: string, quantity: number): StockLevel {
    assertQuantity(quantity);
    const level = this.#level(sku);
    level.onHand += quantity;
    return { ...level };
  }

  reserve(sku: string, quantity: number): void {
    assertQuantity(quantity);
    if (this.available(sku) < quantity) {
      throw new ConflictError(`not enough stock for ${sku}`);
    }
    this.#level(sku).reserved += quantity;
  }

  release(sku: string, quantity: number): void {
    assertQuantity(quantity);
    const level = this.#level(sku);
    level.reserved = Math.max(0, level.reserved - quantity);
  }

  /** Takes shipped units out of the warehouse: `onHand` and `reserved` both drop. */
  ship(sku: string, quantity: number): StockLevel {
    assertQuantity(quantity);
    const level = this.#level(sku);
    if (level.reserved < quantity) {
      throw new ConflictError(`only ${level.reserved} units of ${sku} are reserved`);
    }
    level.onHand -= quantity;
    level.reserved -= quantity;
    return { ...level };
  }

  #level(sku: string): StockLevel {
    let level = this.#levels.get(sku);
    if (!level) {
      level = { sku, onHand: 0, reserved: 0 };
      this.#levels.set(sku, level);
    }
    return level;
  }
}
