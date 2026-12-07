# orders-service

A small orders and inventory service with a JSON HTTP API. Products live in a
catalog, stock is tracked per SKU, and an order reserves its stock when it is
placed and gives it back when it is cancelled or expires. Everything is in
memory.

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
| `POST /orders/:id/cancel` | Cancels a pending or paid order and releases its stock |
| `POST /orders/expire`     | Expires every pending order that is due: `{ "expired": ["<id>", ...] }`, oldest first |

## Expiry

Every order carries `expiresAt`: its `createdAt` plus a window,
`orderTtlMinutes` passed to `createApp` (30 minutes by default). A pending
order whose `expiresAt` has been reached becomes `expired`, its stock is
released, and its `updatedAt` is set to its `expiresAt`. That happens when a
scheduler calls `POST /orders/expire`, or earlier, when the order is next read,
paid or cancelled; either way its stock is released once. Paying or cancelling
an expired order answers 409. Paid and cancelled orders never expire.

Errors come back as `{ "error": "<message>" }` with 400 for a bad request,
404 for something missing, 409 for a clash with the current state.
