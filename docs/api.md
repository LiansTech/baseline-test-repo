# HTTP API

Every response is JSON. Errors have the shape `{ "error": "<message>" }`.
Amounts ending in `Cents` are whole cents; `price` and `total` are the same
amounts formatted for display. Examples use the demo data from `pnpm start`.

Besides the statuses listed per route, an unknown path answers 404, and a known
path called with the wrong method answers 405.

## GET /health

Says the service is up.

Response:

```json
{
  "ok": true
}
```

| Status | When |
| ------ | ---- |
| 200 | Always, for a well-formed request |
| 400 | The request carries a body that is not valid JSON |

## GET /products

Active products, ordered by SKU. The example shows one entry.

Response:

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
| ------ | ---- |
| 200 | Success |
| 400 | The request carries a body that is not valid JSON |

## GET /products/:sku

One product. Inactive products are returned too, with `"active": false`.

Response:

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
| ------ | ---- |
| 200 | Success |
| 400 | The request carries a body that is not valid JSON |
| 404 | No product has that SKU |
| 500 | The path has malformed percent-encoding |

## GET /inventory/low-stock

Active products with at most `threshold` units available, scarcest first, then by SKU. `threshold` is optional (default 5) and must be digits only.

Request:

```http
GET /inventory/low-stock?threshold=12
```

Response:

```json
[
  {
    "sku": "CAP-01",
    "name": "Cap",
    "available": 3
  },
  {
    "sku": "TEE-01",
    "name": "Logo T-shirt",
    "available": 12
  }
]
```

| Status | When |
| ------ | ---- |
| 200 | Success; `[]` if nothing is low |
| 400 | `threshold` is not a whole number of 0 or more |
| 400 | The request carries a body that is not valid JSON |

## POST /orders

Places a `pending` order and reserves stock for every line, or for none. Lines with the same SKU are merged. Tax is 8.1% by default.

Request:

```http
POST /orders
content-type: application/json

{ "lines": [{ "sku": "MUG-01", "quantity": 2 }] }
```

Response:

```json
{
  "id": "ord_1",
  "status": "pending",
  "lines": [
    {
      "sku": "MUG-01",
      "name": "Enamel mug",
      "quantity": 2,
      "unitCents": 1450,
      "lineCents": 2900
    }
  ],
  "subtotalCents": 2900,
  "taxCents": 235,
  "totalCents": 3135,
  "createdAt": "2026-01-15T10:00:00.000Z",
  "updatedAt": "2026-01-15T10:00:00.000Z",
  "total": "$31.35"
}
```

| Status | When |
| ------ | ---- |
| 201 | Order placed |
| 400 | Invalid JSON, empty `lines`, a quantity that is not a positive whole number, or a product no longer sold |
| 404 | A SKU does not exist |
| 409 | Not enough stock |
| 500 | No body, or one without a usable `lines` array (for example `{}`) |

## GET /orders/:id

One order. `status` is `pending`, `paid` or `cancelled`.

Response:

```json
{
  "id": "ord_1",
  "status": "pending",
  "lines": [
    {
      "sku": "MUG-01",
      "name": "Enamel mug",
      "quantity": 2,
      "unitCents": 1450,
      "lineCents": 2900
    }
  ],
  "subtotalCents": 2900,
  "taxCents": 235,
  "totalCents": 3135,
  "createdAt": "2026-01-15T10:00:00.000Z",
  "updatedAt": "2026-01-15T10:00:00.000Z",
  "total": "$31.35"
}
```

| Status | When |
| ------ | ---- |
| 200 | Success |
| 400 | The request carries a body that is not valid JSON |
| 500 | No order has that id (not a 404), or the path has malformed percent-encoding, body `{ "error": "internal error" }` |

## POST /orders/:id/pay

Marks a pending order paid. Takes no body.

Response:

```json
{
  "id": "ord_1",
  "status": "paid",
  "lines": [
    {
      "sku": "MUG-01",
      "name": "Enamel mug",
      "quantity": 2,
      "unitCents": 1450,
      "lineCents": 2900
    }
  ],
  "subtotalCents": 2900,
  "taxCents": 235,
  "totalCents": 3135,
  "createdAt": "2026-01-15T10:00:00.000Z",
  "updatedAt": "2026-01-15T10:05:00.000Z",
  "total": "$31.35"
}
```

| Status | When |
| ------ | ---- |
| 200 | Order paid |
| 400 | The request carries a body that is not valid JSON |
| 409 | The order is not `pending` |
| 500 | No order has that id (not a 404), or the path has malformed percent-encoding, body `{ "error": "internal error" }` |

## POST /orders/:id/cancel

Cancels an order and releases its reserved stock. Takes no body.

**Caution:** the current status is not checked. Paid orders can be cancelled, and cancelling an already cancelled order answers 200 and releases the quantities again, which can free stock reserved by other orders. Do not retry blindly.

Response:

```json
{
  "id": "ord_1",
  "status": "cancelled",
  "lines": [
    {
      "sku": "MUG-01",
      "name": "Enamel mug",
      "quantity": 2,
      "unitCents": 1450,
      "lineCents": 2900
    }
  ],
  "subtotalCents": 2900,
  "taxCents": 235,
  "totalCents": 3135,
  "createdAt": "2026-01-15T10:00:00.000Z",
  "updatedAt": "2026-01-15T10:05:00.000Z",
  "total": "$31.35"
}
```

| Status | When |
| ------ | ---- |
| 200 | Order cancelled, whatever its previous status |
| 400 | The request carries a body that is not valid JSON |
| 500 | No order has that id (not a 404), or the path has malformed percent-encoding, body `{ "error": "internal error" }` |
