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

`POST /orders` takes an optional `Idempotency-Key` header (1 to 255
characters) that makes the call safe to retry. Repeating a request with the
same key and the same lines answers 201 with the order the first call placed,
without placing another; the same key with different lines answers 409. An
empty or over-long key answers 400.

Errors come back as `{ "error": "<message>" }` with 400 for a bad request,
404 for something missing, 409 for a clash with the current state.
