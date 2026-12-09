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
| `PATCH /orders/:id`       | Replaces a pending order's lines: `{ "lines": [...] }` as on `POST /orders` |
| `POST /orders/:id/pay`    | Marks a pending order paid                 |
| `POST /orders/:id/cancel` | Cancels an order and releases its stock    |

Changing an order keeps the price of every SKU already on it and prices new
SKUs from today's catalog. Stock moves by the difference: more units reserve
more, fewer or removed units are released. A product no longer sold can stay
on an order at a smaller quantity and be raised again up to the most units the
order has held of it, but no higher, and it can't be added.
A change that can't be made in full changes nothing.

Errors come back as `{ "error": "<message>" }` with 400 for a bad request,
404 for something missing, 409 for a clash with the current state.
