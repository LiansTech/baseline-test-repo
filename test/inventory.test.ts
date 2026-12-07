import { describe, expect, it } from 'vitest';
import { ConflictError, ValidationError } from '../src/errors.ts';
import { Inventory } from '../src/inventory.ts';

describe('Inventory', () => {
  it('reserves stock and reports what is still available', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 5 }]);
    inventory.reserve('A', 3);
    expect(inventory.available('A')).toBe(2);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 5, reserved: 3 });
  });

  it('refuses to reserve more than is available', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 2 }]);
    expect(() => inventory.reserve('A', 3)).toThrow(ConflictError);
    expect(inventory.available('A')).toBe(2);
  });

  it('releases a reservation', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 5 }]);
    inventory.reserve('A', 4);
    inventory.release('A', 4);
    expect(inventory.available('A')).toBe(5);
  });

  it('refuses to release more than is reserved and changes nothing', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 5 }]);
    inventory.reserve('A', 2);
    expect(() => inventory.release('A', 3)).toThrow(ConflictError);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 5, reserved: 2 });
  });

  it('refuses to release a SKU it never stocked, without creating it', () => {
    const inventory = new Inventory();
    expect(() => inventory.release('N', 1)).toThrow(ConflictError);
    expect(inventory.levels()).toEqual([]);
  });

  it('receives new stock, also for a SKU it never had', () => {
    const inventory = new Inventory();
    expect(inventory.available('N')).toBe(0);
    inventory.receive('N', 6);
    expect(inventory.available('N')).toBe(6);
  });

  it('only takes positive whole quantities', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 5 }]);
    expect(() => inventory.reserve('A', 0)).toThrow(ValidationError);
    expect(() => inventory.receive('A', 1.5)).toThrow(ValidationError);
  });
});
