import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../src/errors.ts";
import { availableUnits } from "../src/kits.ts";
import { KIT_SEED, TEST_SEED } from "./helpers.ts";

function services() {
  const fixed = new Date("2026-01-01T12:00:00.000Z");
  return createApp({ seed: structuredClone(TEST_SEED), now: () => fixed });
}

describe("OrderService.create", () => {
  it("prices the lines and charges tax on the subtotal", () => {
    const { orders } = services();
    const order = orders.create({
      lines: [
        { sku: "A", quantity: 2 },
        { sku: "B", quantity: 1 },
      ],
    });
    expect(order).toMatchObject({
      id: "ord_1",
      status: "pending",
      subtotalCents: 2250,
      taxCents: 182,
      totalCents: 2432,
      createdAt: "2026-01-01T12:00:00.000Z",
    });
    expect(order.lines[0]).toEqual({
      sku: "A",
      name: "Apple",
      quantity: 2,
      unitCents: 1000,
      lineCents: 2000,
    });
  });

  it("adds up the same SKU on two lines", () => {
    const { orders } = services();
    const order = orders.create({
      lines: [
        { sku: "A", quantity: 1 },
        { sku: "A", quantity: 2 },
      ],
    });
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0]?.quantity).toBe(3);
  });

  it("reserves the stock", () => {
    const { orders, inventory } = services();
    orders.create({ lines: [{ sku: "A", quantity: 4 }] });
    expect(inventory.available("A")).toBe(6);
  });

  it("reserves every line or none", () => {
    const { orders, inventory } = services();
    expect(() =>
      orders.create({
        lines: [
          { sku: "A", quantity: 4 },
          { sku: "B", quantity: 9 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(inventory.available("A")).toBe(10);
    expect(orders.list()).toHaveLength(0);
  });

  it("rejects empty orders, bad quantities and products no longer sold", () => {
    const { orders } = services();
    expect(() => orders.create({ lines: [] })).toThrow(ValidationError);
    expect(() => orders.create({ lines: [{ sku: "A", quantity: 0 }] })).toThrow(
      ValidationError,
    );
    expect(() =>
      orders.create({ lines: [{ sku: "OLD", quantity: 1 }] }),
    ).toThrow(ValidationError);
    expect(() =>
      orders.create({ lines: [{ sku: "nope", quantity: 1 }] }),
    ).toThrow(NotFoundError);
  });
});

describe("OrderService lifecycle", () => {
  it("pays a pending order once", () => {
    const { orders } = services();
    const { id } = orders.create({ lines: [{ sku: "A", quantity: 1 }] });
    expect(orders.pay(id).status).toBe("paid");
    expect(() => orders.pay(id)).toThrow(ConflictError);
  });

  it("cancels an order and gives its stock back", () => {
    const { orders, inventory } = services();
    const { id } = orders.create({ lines: [{ sku: "B", quantity: 3 }] });
    expect(inventory.available("B")).toBe(0);
    expect(orders.cancel(id).status).toBe("cancelled");
    expect(inventory.available("B")).toBe(3);
  });

  it("cancels an order once, leaving the stock alone on a repeat", () => {
    const { orders, inventory } = services();
    const { id } = orders.create({ lines: [{ sku: "B", quantity: 2 }] });
    orders.create({ lines: [{ sku: "B", quantity: 1 }] });
    const cancelled = orders.cancel(id);
    expect(() => orders.cancel(id)).toThrow(ConflictError);
    expect(inventory.level("B").reserved).toBe(1);
    expect(orders.get(id)).toEqual(cancelled);
  });

  it("cancels a paid order", () => {
    const { orders, inventory } = services();
    const { id } = orders.create({ lines: [{ sku: "B", quantity: 3 }] });
    orders.pay(id);
    expect(orders.cancel(id).status).toBe("cancelled");
    expect(inventory.available("B")).toBe(3);
  });

  it("lists orders oldest first", () => {
    const { orders } = services();
    orders.create({ lines: [{ sku: "A", quantity: 1 }] });
    orders.create({ lines: [{ sku: "B", quantity: 1 }] });
    expect(orders.list().map((o) => o.id)).toEqual(["ord_1", "ord_2"]);
  });
});

describe("kits", () => {
  function kitServices() {
    return createApp({ seed: structuredClone(KIT_SEED) });
  }
  const stock = ({ inventory }: ReturnType<typeof kitServices>) => ({
    MUG: inventory.available("MUG"),
    STK: inventory.available("STK"),
    PEN: inventory.available("PEN"),
  });

  it("holds no stock of its own", () => {
    const app = kitServices();
    expect(app.inventory.level("GIFT")).toEqual({
      sku: "GIFT",
      onHand: 0,
      reserved: 0,
    });
    expect(() =>
      createApp({
        seed: {
          ...structuredClone(KIT_SEED),
          stock: [{ sku: "GIFT", onHand: 4 }],
        },
      }),
    ).toThrow(ValidationError);
  });

  it("reserves N times each component and prices the line at the kit price", () => {
    const app = kitServices();
    const order = app.orders.create({ lines: [{ sku: "GIFT", quantity: 2 }] });
    expect(order.lines).toEqual([
      {
        sku: "GIFT",
        name: "Gift set",
        quantity: 2,
        unitCents: 2000,
        lineCents: 4000,
        components: [
          { sku: "MUG", quantity: 1 },
          { sku: "STK", quantity: 2 },
        ],
      },
    ]);
    expect(order.subtotalCents).toBe(4000);
    expect(stock(app)).toEqual({ MUG: 3, STK: 3, PEN: 1 });
    expect(app.inventory.level("GIFT").reserved).toBe(0);
  });

  it("refuses a kit its components cannot make up, reserving nothing", () => {
    const app = kitServices();
    expect(() =>
      app.orders.create({
        lines: [
          { sku: "MUG", quantity: 1 },
          { sku: "GIFT", quantity: 4 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(stock(app)).toEqual({ MUG: 5, STK: 7, PEN: 1 });
    expect(app.orders.list()).toHaveLength(0);
  });

  it("rolls back the kit components when another line cannot be reserved", () => {
    const app = kitServices();
    expect(() =>
      app.orders.create({
        lines: [
          { sku: "GIFT", quantity: 1 },
          { sku: "PEN", quantity: 2 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(stock(app)).toEqual({ MUG: 5, STK: 7, PEN: 1 });
  });

  it("draws a kit and one of its components from the same stock", () => {
    const app = kitServices();
    // 3 kits take 6 of the 7 sticker packs, so 2 more packs are one too many.
    expect(() =>
      app.orders.create({
        lines: [
          { sku: "GIFT", quantity: 3 },
          { sku: "STK", quantity: 2 },
        ],
      }),
    ).toThrow(ConflictError);
    expect(stock(app)).toEqual({ MUG: 5, STK: 7, PEN: 1 });

    const order = app.orders.create({
      lines: [
        { sku: "STK", quantity: 1 },
        { sku: "GIFT", quantity: 3 },
      ],
    });
    expect(order.subtotalCents).toBe(399 + 3 * 2000);
    expect(stock(app)).toEqual({ MUG: 2, STK: 0, PEN: 1 });
  });

  it("gives the component units back on cancel", () => {
    const app = kitServices();
    const keep = app.orders.create({ lines: [{ sku: "STK", quantity: 1 }] });
    const { id } = app.orders.create({
      lines: [
        { sku: "GIFT", quantity: 2 },
        { sku: "MUG", quantity: 1 },
      ],
    });
    expect(stock(app)).toEqual({ MUG: 2, STK: 2, PEN: 1 });
    app.orders.cancel(id);
    expect(stock(app)).toEqual({ MUG: 5, STK: 6, PEN: 1 });
    expect(app.inventory.level("STK").reserved).toBe(1);
    expect(app.orders.get(keep.id).status).toBe("pending");
  });

  it("refuses a kit that is no longer sold", () => {
    const app = kitServices();
    app.catalog.deactivate("GIFT");
    expect(() =>
      app.orders.create({ lines: [{ sku: "GIFT", quantity: 1 }] }),
    ).toThrow(ValidationError);
    expect(stock(app)).toEqual({ MUG: 5, STK: 7, PEN: 1 });
  });

  it("refuses a kit with a component that is no longer sold, reserving nothing", () => {
    const app = kitServices();
    app.catalog.deactivate("STK");
    expect(() =>
      app.orders.create({ lines: [{ sku: "GIFT", quantity: 1 }] }),
    ).toThrow(ValidationError);
    expect(stock(app)).toEqual({ MUG: 5, STK: 7, PEN: 1 });
    expect(
      availableUnits(app.catalog.get("GIFT"), app.inventory, app.catalog),
    ).toBe(0);
    expect(
      availableUnits(app.catalog.get("MUG"), app.inventory, app.catalog),
    ).toBe(5);
  });

  it("gives kit component units back only once", () => {
    const app = kitServices();
    app.orders.create({ lines: [{ sku: "STK", quantity: 1 }] });
    const { id } = app.orders.create({ lines: [{ sku: "GIFT", quantity: 2 }] });
    app.orders.cancel(id);
    expect(() => app.orders.cancel(id)).toThrow(ConflictError);
    expect(app.inventory.level("STK").reserved).toBe(1);
    expect(stock(app)).toEqual({ MUG: 5, STK: 6, PEN: 1 });
  });
});
