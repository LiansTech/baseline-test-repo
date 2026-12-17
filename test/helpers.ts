import type { AddressInfo } from 'node:net';
import { createApp, type AppOptions, type Seed } from '../src/app.ts';

export const TEST_SEED: Seed = {
  products: [
    { sku: 'A', name: 'Apple', priceCents: 1000, active: true },
    { sku: 'B', name: 'Banana', priceCents: 250, active: true },
    { sku: 'C', name: 'Cherry', priceCents: 1999, active: true },
    { sku: 'OLD', name: 'Discontinued', priceCents: 500, active: false },
  ],
  stock: [
    { sku: 'A', onHand: 10 },
    { sku: 'B', onHand: 3 },
    { sku: 'C', onHand: 0 },
    { sku: 'OLD', onHand: 5 },
  ],
};

/** A gift set of one mug and two sticker packs; stock for exactly three of them. */
export const KIT_SEED: Seed = {
  products: [
    { sku: 'MUG', name: 'Mug', priceCents: 1450, active: true },
    { sku: 'STK', name: 'Sticker pack', priceCents: 399, active: true },
    { sku: 'TEE', name: 'T-shirt', priceCents: 2500, active: true },
    {
      sku: 'GIFT',
      name: 'Gift set',
      priceCents: 1999,
      active: true,
      components: [
        { sku: 'MUG', quantity: 1 },
        { sku: 'STK', quantity: 2 },
      ],
    },
  ],
  stock: [
    { sku: 'MUG', onHand: 5 },
    { sku: 'STK', onHand: 7 },
    { sku: 'TEE', onHand: 1 },
  ],
};

/** The app on a free port, with a JSON client for it. */
export async function startApp(options: AppOptions = {}) {
  const app = createApp({ seed: structuredClone(TEST_SEED), ...options });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address() as AddressInfo;

  async function request(method: string, path: string, body?: unknown) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  const close = () => new Promise<void>((resolve) => app.server.close(() => resolve()));
  return { app, port, request, close };
}
