# orders-service

A small orders and inventory service with a JSON HTTP API. Products live in a
catalog, stock is tracked per SKU, and an order reserves its stock when it is
placed and gives it back when it is cancelled. Everything is in memory.

A product that lists `components: [{ "sku", "quantity" }]` is a kit, such as a
gift set of one mug and two sticker packs. A kit holds no stock of its own: its
`available` is the number of whole kits its components make up, and ordering
one reserves its components. Once a component is no longer sold, the kit has
none `available` and can't be ordered. Kits are added like any other product,
after the products they are made of; a kit can't contain another kit. Stock is
only accepted for a product already in the catalog that isn't a kit.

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
| `src/kits.ts`      | What a product, or a kit of products, draws from stock     |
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

Errors come back as `{ "error": "<message>" }` with 400 for a bad request,
404 for something missing, 409 for a clash with the current state.
