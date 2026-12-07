import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Services } from './app.ts';
import type { Product } from './catalog.ts';
import { DomainError, NotFoundError, ValidationError } from './errors.ts';
import { formatCents } from './money.ts';
import { isOrderStatus, ORDER_STATUSES, type NewOrder, type Order } from './orders.ts';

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
    route('GET', '/orders', ({ query }) => {
      const { status, limit, offset } = listQuery(query);
      const matching = orders.list().filter((order) => status === undefined || order.status === status);
      return {
        body: {
          orders: matching.slice(offset, offset + limit).map(orderView),
          count: matching.length,
        },
      };
    }),
    route('POST', '/orders', ({ body }) => ({
      status: 201,
      body: orderView(orders.create(body as NewOrder)),
    })),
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

/** The `status`, `limit` and `offset` of `GET /orders`, checked. */
function listQuery(query: URLSearchParams): { status?: Order['status']; limit: number; offset: number } {
  const status = single(query, 'status');
  if (status !== undefined && !isOrderStatus(status)) {
    throw new ValidationError(`status must be one of ${ORDER_STATUSES.join(', ')}`);
  }
  const limit = wholeNumber(query, 'limit', DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = wholeNumber(query, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
  return { status, limit, offset };
}

/** A query parameter given at most once; undefined when absent. */
function single(query: URLSearchParams, name: string): string | undefined {
  const values = query.getAll(name);
  if (values.length > 1) throw new ValidationError(`${name} may be given only once`);
  return values[0];
}

/**
 * A query parameter written as plain digits (`20`, not `20.0`, `2e1` or `0x14`)
 * within `min`..`max`; `fallback` when absent.
 */
function wholeNumber(
  query: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = single(query, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < min || value > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? `of ${min} or more` : `from ${min} to ${max}`;
    throw new ValidationError(`${name} must be a whole number ${range}`);
  }
  return value;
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
