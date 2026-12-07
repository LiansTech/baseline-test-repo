import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Services } from './app.ts';
import type { Product } from './catalog.ts';
import { DomainError, NotFoundError, ValidationError } from './errors.ts';
import { formatCents } from './money.ts';
import { ORDER_STATUSES, type NewOrder, type Order, type OrderStatus } from './orders.ts';

interface Request {
  /** A path parameter, such as `id` in `/orders/:id`. */
  param: (name: string) => string;
  query: URLSearchParams;
  /** The parsed JSON body; undefined when there is none. */
  body: unknown;
}

interface Reply {
  status?: number;
  body: unknown;
}

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: (req: Request) => Reply;
}

function route(method: string, path: string, handler: Route['handler']): Route {
  const keys: string[] = [];
  const source = path.replace(/:(\w+)/g, (_match, key: string) => {
    keys.push(key);
    return '([^/]+)';
  });
  return { method, pattern: new RegExp(`^${source}$`), keys, handler };
}

function routes({ catalog, inventory, orders }: Services): Route[] {
  const productView = (product: Product) => ({
    ...product,
    price: formatCents(product.priceCents),
    available: inventory.available(product.sku),
  });
  const orderView = (order: Order) => ({ ...order, total: formatCents(order.totalCents) });

  return [
    route('GET', '/health', () => ({ body: { ok: true } })),
    route('GET', '/products', () => ({ body: catalog.list().map(productView) })),
    route('GET', '/products/:sku', ({ param }) => ({
      body: productView(catalog.get(param('sku'))),
    })),
    route('POST', '/orders', ({ body }) => ({
      status: 201,
      body: orderView(orders.create(body as NewOrder)),
    })),
    route('GET', '/orders', ({ query }) => {
      const { status, limit, offset } = parseOrderQuery(query);
      const matching = orders.list().filter((order) => !status || order.status === status);
      return {
        body: {
          orders: matching.slice(offset, offset + limit).map(orderView),
          count: matching.length,
        },
      };
    }),
    route('GET', '/orders/:id', ({ param }) => ({ body: orderView(orders.get(param('id'))) })),
    route('POST', '/orders/:id/pay', ({ param }) => ({
      body: orderView(orders.pay(param('id'))),
    })),
    route('POST', '/orders/:id/cancel', ({ param }) => ({
      body: orderView(orders.cancel(param('id'))),
    })),
  ];
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** Reads `status`, `limit` and `offset` for `GET /orders`; a bad value is a 400. */
function parseOrderQuery(query: URLSearchParams): {
  status: OrderStatus | undefined;
  limit: number;
  offset: number;
} {
  const status = query.get('status');
  if (status !== null && !(ORDER_STATUSES as readonly string[]).includes(status)) {
    throw new ValidationError(`status must be one of ${ORDER_STATUSES.join(', ')}`);
  }
  const limit = wholeNumber(query, 'limit', DEFAULT_LIMIT);
  if (limit < 1 || limit > MAX_LIMIT) {
    throw new ValidationError(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
  }
  const offset = wholeNumber(query, 'offset', 0);
  return { status: (status ?? undefined) as OrderStatus | undefined, limit, offset };
}

/** A query parameter of plain digits, or `fallback` when it is absent. */
function wholeNumber(query: URLSearchParams, name: string, fallback: number): number {
  const raw = query.get(name);
  if (raw === null) return fallback;
  if (!/^\d+$/.test(raw)) throw new ValidationError(`${name} must be a whole number`);
  return Number(raw);
}

/** The JSON API over `services`. Not listening yet: the caller picks the port. */
export function createHttpServer(services: Services): Server {
  const table = routes(services);
  return createServer((req, res) => {
    void handle(table, req, res);
  });
}

async function handle(table: Route[], req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const onPath = table.filter((r) => r.pattern.test(url.pathname));
    if (onPath.length === 0) throw new NotFoundError(`no route for ${url.pathname}`);
    const match = onPath.find((r) => r.method === req.method);
    if (!match) {
      send(res, 405, { error: `${req.method} is not allowed on ${url.pathname}` });
      return;
    }
    const groups = match.pattern.exec(url.pathname) ?? [];
    const params = new Map(match.keys.map((key, i) => [key, decodeURIComponent(groups[i + 1] ?? '')]));
    const reply = match.handler({
      param: (name) => params.get(name) ?? '',
      query: url.searchParams,
      body: await readJson(req),
    });
    send(res, reply.status ?? 200, reply.body);
  } catch (err) {
    if (err instanceof DomainError) {
      send(res, err.status, { error: err.message });
      return;
    }
    console.error(err);
    send(res, 500, { error: 'internal error' });
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError('body is not valid JSON');
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
