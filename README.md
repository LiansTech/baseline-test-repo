# orders-service

A small orders and inventory service with a JSON HTTP API. Products live in a
catalog, stock is tracked per SKU, and an order reserves its stock when it is
placed and gives it back when it is cancelled. Everything is in memory.

```sh
pnpm install
pnpm start          # http://localhost:3000, seeded with a few demo products
pnpm check          # typecheck, lint and tests
```

Node 23.6 or later runs the TypeScript sources directly.

## Layout

| File               | What it holds                                              |
| ------------------ | ---------------------------------------------------------- |
| `src/money.ts`     | Money as whole cents, formatting and percentages           |
| `src/catalog.ts`   | Products by SKU                                            |
| `src/inventory.ts` | Stock on hand and reserved per SKU                         |
| `src/pricing.ts`   | Order totals and tax                                       |
| `src/orders.ts`    | Placing orders and moving them through their lifecycle     |
| `src/http.ts`      | The routes, and how errors map to status codes             |
| `src/app.ts`       | Wires the services and the server together; the demo seed |

## API

| Method and path           | Does                                       |
| ------------------------- | ------------------------------------------ |
| `GET /health`             | `{ "ok": true }`                           |
| `GET /products`           | Active products with price and stock       |
| `GET /products/:sku`      | One product                                |
| `POST /orders`            | Places an order: `{ "lines": [{ "sku", "quantity" }] }` |
| `GET /orders/:id`         | One order                                  |
| `POST /orders/:id/pay`    | Marks a pending order paid                 |
| `POST /orders/:id/cancel` | Cancels an order and releases its stock    |
| `POST /orders/:id/refunds` | Refunds units of a paid order and puts them back in stock: `{ "lines": [{ "sku", "quantity" }] }` |
| `GET /orders/:id/refunds` | An order's refunds, oldest first           |

A refund's tax is the tax on everything refunded from the order so far, less
the tax already refunded, so refunding every unit returns exactly the order's
total however the refunds are split. `GET /orders/:id` shows `refundedCents`;
once every unit is refunded the order is `refunded`. Cancelling a partly
refunded order releases only the units not refunded yet.

Errors come back as `{ "error": "<message>" }` with 400 for a bad request,
404 for something missing, 409 for a clash with the current state.
