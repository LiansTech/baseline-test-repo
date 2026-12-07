# HTTP API

All responses are JSON. Money fields ending in `Cents` are whole cents; `price`
and `total` are the same amounts formatted for display.

Errors have the body `{ "error": "<message>" }`. Besides the statuses listed per
route:

- A path no route serves answers 404.
- A known path with the wrong method answers 405.
- An unexpected failure answers 500 with `{ "error": "internal error" }`. A path
  parameter with malformed percent-encoding (such as `%`) does this.

## GET /health

```json
{ "ok": true }
```

| Status | When |
| --- | --- |
| 200 | The server is up |
| 400 | A body is sent and it is not valid JSON |

## GET /products

Active products, ordered by SKU. `available` is stock on hand minus reserved.

```json
[
  {
    "sku": "MUG-01",
    "name": "Enamel mug",
    "priceCents": 1450,
    "active": true,
    "price": "$14.50",
    "available": 40
  }
]
```

| Status | When |
| --- | --- |
| 200 | Always, possibly with an empty array |
| 400 | A body is sent and it is not valid JSON |

## GET /products/:sku

One product, including an inactive one.

```json
{
  "sku": "MUG-01",
  "name": "Enamel mug",
  "priceCents": 1450,
  "active": true,
  "price": "$14.50",
  "available": 40
}
```

| Status | When |
| --- | --- |
| 200 | Found |
| 400 | A body is sent and it is not valid JSON |
| 404 | No product has this SKU |

## GET /inventory/low-stock

Active products whose `available` is at or below `threshold`, lowest first, ties
by SKU. `threshold` is optional (default 5) and must be written in digits only.

```http
GET /inventory/low-stock?threshold=5
```

```json
[
  { "sku": "CAP-01", "name": "Cap", "available": 3 }
]
```

| Status | When |
| --- | --- |
| 200 | Valid request, possibly with an empty array |
| 400 | `threshold` is not a whole number of 0 or more, or the body is not valid JSON |

## POST /orders

Places a pending order and reserves its stock, every line or none. Lines with the
same SKU are combined.

```http
POST /orders
Content-Type: application/json

{ "lines": [{ "sku": "MUG-01", "quantity": 2 }] }
```

```json
{
  "id": "ord_1",
  "status": "pending",
  "lines": [
    { "sku": "MUG-01", "name": "Enamel mug", "quantity": 2, "unitCents": 1450, "lineCents": 2900 }
  ],
  "subtotalCents": 2900,
  "taxCents": 235,
  "totalCents": 3135,
  "createdAt": "2026-12-07T16:00:00.000Z",
  "updatedAt": "2026-12-07T16:00:00.000Z",
  "total": "$31.35"
}
```

| Status | When |
| --- | --- |
| 201 | Order placed |
| 400 | The body is not valid JSON, `lines` is empty, a `quantity` is not a positive whole number, or a product is no longer sold |
| 404 | A SKU does not exist |
| 409 | Not enough stock |
| 500 | The body is missing, or is not shaped like the example (for instance `{}`) |

## GET /orders/:id

`status` is `pending`, `paid` or `cancelled`.

```json
{
  "id": "ord_1",
  "status": "pending",
  "lines": [
    { "sku": "MUG-01", "name": "Enamel mug", "quantity": 2, "unitCents": 1450, "lineCents": 2900 }
  ],
  "subtotalCents": 2900,
  "taxCents": 235,
  "totalCents": 3135,
  "createdAt": "2026-12-07T16:00:00.000Z",
  "updatedAt": "2026-12-07T16:00:00.000Z",
  "total": "$31.35"
}
```

| Status | When |
| --- | --- |
| 200 | Found |
| 400 | A body is sent and it is not valid JSON |
| 500 | No order has this id. The body is `{ "error": "internal error" }`, not a 404 |

## POST /orders/:id/pay

Marks a pending order paid. Takes no body.

```json
{
  "id": "ord_1",
  "status": "paid",
  "lines": [
    { "sku": "MUG-01", "name": "Enamel mug", "quantity": 2, "unitCents": 1450, "lineCents": 2900 }
  ],
  "subtotalCents": 2900,
  "taxCents": 235,
  "totalCents": 3135,
  "createdAt": "2026-12-07T16:00:00.000Z",
  "updatedAt": "2026-12-07T16:05:00.000Z",
  "total": "$31.35"
}
```

| Status | When |
| --- | --- |
| 200 | Order paid |
| 400 | A body is sent and it is not valid JSON |
| 409 | The order is not pending |
| 500 | No order has this id. The body is `{ "error": "internal error" }`, not a 404 |

## POST /orders/:id/cancel

Cancels an order and releases its reserved stock. Takes no body.

The order's status is not checked: a paid order can be cancelled, and cancelling
an already cancelled order answers 200 and releases its quantities again, which
can free stock reserved by other orders. Do not retry this request blindly.

```json
{
  "id": "ord_1",
  "status": "cancelled",
  "lines": [
    { "sku": "MUG-01", "name": "Enamel mug", "quantity": 2, "unitCents": 1450, "lineCents": 2900 }
  ],
  "subtotalCents": 2900,
  "taxCents": 235,
  "totalCents": 3135,
  "createdAt": "2026-12-07T16:00:00.000Z",
  "updatedAt": "2026-12-07T16:05:00.000Z",
  "total": "$31.35"
}
```

| Status | When |
| --- | --- |
| 200 | Order cancelled, including one already cancelled |
| 400 | A body is sent and it is not valid JSON |
| 500 | No order has this id. The body is `{ "error": "internal error" }`, not a 404 |
