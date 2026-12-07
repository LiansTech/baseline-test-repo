import type { Server } from 'node:http';
import { Catalog, isKit, type Product } from './catalog.ts';
import { ValidationError } from './errors.ts';
import { createHttpServer } from './http.ts';
import { Inventory } from './inventory.ts';
import { OrderService } from './orders.ts';

export interface Services {
  catalog: Catalog;
  inventory: Inventory;
  orders: OrderService;
}

export interface App extends Services {
  server: Server;
}

export interface Seed {
  products: Product[];
  stock: Array<{ sku: string; onHand: number }>;
}

export interface AppOptions {
  seed?: Seed;
  /** Tax charged on every order, in basis points. Defaults to 8.1%. */
  taxRateBasisPoints?: number;
  now?: () => Date;
}

export const DEFAULT_TAX_RATE_BASIS_POINTS = 810;

/** What `pnpm start` sells. */
export const DEMO_SEED: Seed = {
  products: [
    { sku: 'MUG-01', name: 'Enamel mug', priceCents: 1450, active: true },
    { sku: 'TEE-01', name: 'Logo T-shirt', priceCents: 2500, active: true },
    { sku: 'CAP-01', name: 'Cap', priceCents: 1900, active: true },
    { sku: 'STK-01', name: 'Sticker pack', priceCents: 399, active: true },
    { sku: 'PIN-01', name: 'Enamel pin', priceCents: 800, active: false },
  ],
  stock: [
    { sku: 'MUG-01', onHand: 40 },
    { sku: 'TEE-01', onHand: 12 },
    { sku: 'CAP-01', onHand: 3 },
    { sku: 'STK-01', onHand: 250 },
    { sku: 'PIN-01', onHand: 7 },
  ],
};

export function createApp(options: AppOptions = {}): App {
  const seed = options.seed ?? { products: [], stock: [] };
  const catalog = new Catalog(seed.products);
  for (const { sku } of seed.stock) {
    const product = catalog.find(sku);
    if (product && isKit(product)) {
      throw new ValidationError(`kit ${sku} holds no stock of its own; stock its components`);
    }
  }
  const inventory = new Inventory(seed.stock);
  const orders = new OrderService({
    catalog,
    inventory,
    taxRateBasisPoints: options.taxRateBasisPoints ?? DEFAULT_TAX_RATE_BASIS_POINTS,
    ...(options.now ? { now: options.now } : {}),
  });
  const services = { catalog, inventory, orders };
  return { ...services, server: createHttpServer(services) };
}
