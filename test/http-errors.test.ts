import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ValidationError,
} from '../src/errors.ts';
import { startApp } from './helpers.ts';

type Running = Awaited<ReturnType<typeof startApp>>;

describe('router error mapping', () => {
  let running: Running;

  beforeEach(async () => {
    running = await startApp();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await running.close();
  });

  function throwFromCatalogGet(err: Error) {
    vi.spyOn(running.app.catalog, 'get').mockImplementation(() => {
      throw err;
    });
  }

  it.each([
    ['NotFoundError', new NotFoundError('gone'), 404, 'gone'],
    ['ValidationError', new ValidationError('bad sku'), 400, 'bad sku'],
    ['ConflictError', new ConflictError('clash'), 409, 'clash'],
    ['a plain DomainError', new DomainError('teapot', 418), 418, 'teapot'],
  ])('sends %s with its status and message', async (_name, err, status, message) => {
    throwFromCatalogGet(err);

    const res = await running.request('GET', '/products/A');

    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: message });
  });

  it('answers any other error with a bare 500, logs it, and keeps serving', async () => {
    const err = new Error('secret detail');
    throwFromCatalogGet(err);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await fetch(`http://127.0.0.1:${running.port}/products/A`);
    const text = await res.text();

    expect(res.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: 'internal error' });
    expect(text).not.toContain('secret');
    expect(log).toHaveBeenCalledWith(err);

    const health = await running.request('GET', '/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ ok: true });
  });
});

describe('request bodies', () => {
  let running: Running;

  beforeEach(async () => {
    running = await startApp();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await running.close();
  });

  it('rejects a body that is not JSON before the handler runs', async () => {
    const pay = vi.spyOn(running.app.orders, 'pay');

    const res = await fetch(`http://127.0.0.1:${running.port}/orders/ord_1/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{nope',
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'body is not valid JSON' });
    expect(pay).not.toHaveBeenCalled();
  });

  it('accepts a request with no body', async () => {
    const created = await running.request('POST', '/orders', {
      lines: [{ sku: 'A', quantity: 1 }],
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    const res = await fetch(`http://127.0.0.1:${running.port}/orders/${id}/pay`, {
      method: 'POST',
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, status: 'paid' });
  });
});
