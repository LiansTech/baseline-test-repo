import { describe, expect, it } from 'vitest';
import { ConflictError, ValidationError } from '../src/errors.ts';
import { Inventory } from '../src/inventory.ts';

describe('Inventory levels, unknown SKUs and copies', () => {
  it('lists levels sorted by SKU with nothing reserved', () => {
    const levels = new Inventory([
      { sku: 'B', onHand: 1 },
      { sku: 'A', onHand: 2 },
    ]).levels();
    expect(levels).toEqual([
      { sku: 'A', onHand: 2, reserved: 0 },
      { sku: 'B', onHand: 1, reserved: 0 },
    ]);
  });

  it('reads a never-stocked SKU as empty without creating it', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 1 }]);
    expect(inventory.level('Z')).toEqual({ sku: 'Z', onHand: 0, reserved: 0 });
    expect(inventory.available('Z')).toBe(0);
    expect(inventory.levels().map((l) => l.sku)).toEqual(['A']);
  });

  it('refuses to reserve a never-stocked SKU and creates nothing', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 1 }]);
    expect(() => inventory.reserve('Z', 1)).toThrow(ConflictError);
    expect(inventory.levels().map((l) => l.sku)).toEqual(['A']);
  });

  it('reserves exactly what is available, then refuses one more', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 3 }]);
    inventory.reserve('A', 3);
    expect(inventory.available('A')).toBe(0);
    expect(() => inventory.reserve('A', 1)).toThrow(ConflictError);
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 3, reserved: 3 });
  });

  it('receive adds to onHand and keeps reservations', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 5 }]);
    inventory.reserve('A', 3);
    expect(inventory.receive('A', 2)).toEqual({ sku: 'A', onHand: 7, reserved: 3 });
  });

  it('hands out copies from level(), levels() and receive()', () => {
    const inventory = new Inventory([{ sku: 'A', onHand: 5 }]);
    inventory.level('A').onHand = 99;
    inventory.levels()[0]!.reserved = 99;
    inventory.receive('A', 1).onHand = 99;
    expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 6, reserved: 0 });
  });

  for (const op of ['receive', 'reserve', 'release'] as const) {
    for (const quantity of [0, -1, 1.5, Number.NaN]) {
      it(`${op} rejects quantity ${quantity} and changes nothing`, () => {
        const inventory = new Inventory([{ sku: 'A', onHand: 5 }]);
        inventory.reserve('A', 2);
        expect(() => inventory[op]('A', quantity)).toThrow(ValidationError);
        expect(inventory.level('A')).toEqual({ sku: 'A', onHand: 5, reserved: 2 });
      });
    }
  }
});
