import { afterEach, describe, expect, it } from 'vitest';
import type { AppOptions } from '../src/app.ts';
import { startApp } from './helpers.ts';

let running: Awaited<ReturnType<typeof startApp>> | undefined;

async function start(options: AppOptions = {}) {
  running = await startApp(options);
  return running;
}

afterEach(async () => {
  await running?.close();
  running = undefined;
});

describe('router path matching', () => {
  it('decodes an escaped path parameter', async () => {
    const { request } = await start({
      seed: {
        products: [{ sku: 'A B', name: 'Spaced', priceCents: 100, active: true }],
        stock: [{ sku: 'A B', onHand: 2 }],
      },
    });
    const { status, body } = await request('GET', '/products/A%20B');
    expect(status).toBe(200);
    expect(body).toMatchObject({ sku: 'A B', name: 'Spaced', available: 2 });
  });

  it('does not match a parameter segment that is empty', async () => {
    const { request } = await start();
    expect(await request('GET', '/products/')).toEqual({
      status: 404,
      body: { error: 'no route for /products/' },
    });
  });

  it('does not let a parameter span more than one segment', async () => {
    const { request } = await start();
    expect(await request('GET', '/products/A/extra')).toEqual({
      status: 404,
      body: { error: 'no route for /products/A/extra' },
    });
  });

  it('ignores the query string when matching', async () => {
    const { request } = await start();
    expect(await request('GET', '/health?verbose=1')).toEqual({
      status: 200,
      body: { ok: true },
    });
  });
});

describe('router 404 and 405', () => {
  it('answers 404 naming the path when no route has it', async () => {
    const { request } = await start();
    expect(await request('GET', '/nowhere')).toEqual({
      status: 404,
      body: { error: 'no route for /nowhere' },
    });
  });

  it('answers 405 naming the method and path when the path is known', async () => {
    const { request } = await start();
    expect(await request('DELETE', '/products/A')).toEqual({
      status: 405,
      body: { error: 'DELETE is not allowed on /products/A' },
    });
    expect(await request('POST', '/health')).toEqual({
      status: 405,
      body: { error: 'POST is not allowed on /health' },
    });
  });

  it('sends JSON on a 200, a 404 and a 405', async () => {
    const { port } = await start();
    const base = `http://127.0.0.1:${port}`;
    const cases: Array<[string, string, number]> = [
      ['GET', '/health', 200],
      ['GET', '/nowhere', 404],
      ['POST', '/health', 405],
    ];
    for (const [method, path, status] of cases) {
      const res = await fetch(`${base}${path}`, { method });
      expect(res.status).toBe(status);
      expect(res.headers.get('content-type')).toBe('application/json');
      await res.json();
    }
  });
});
