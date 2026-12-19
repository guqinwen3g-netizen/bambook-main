import { describe, expect, it } from 'vitest';
import { addToMap, addToMapRounded, addToRecord, mapNumber, recordNumber } from './numericMap';

describe('numericMap', () => {
  it('reads missing map entries as 0 and preserves finite values', () => {
    const map = new Map<string, number>([['a', 42], ['neg', -3.5]]);
    expect(mapNumber(map, 'missing')).toBe(0);
    expect(mapNumber(map, 'a')).toBe(42);
    expect(mapNumber(map, 'neg')).toBe(-3.5);
  });

  it('throws on non-finite map entries or deltas', () => {
    const map = new Map<string, number>([['bad', Number.NaN], ['inf', Number.POSITIVE_INFINITY]]);
    expect(() => mapNumber(map, 'bad')).toThrow(/Invalid numeric map entry/);
    expect(() => mapNumber(map, 'inf')).toThrow(/Invalid numeric map entry/);
    expect(() => addToMap(map, 'ok', Number.NaN)).toThrow(/Invalid numeric map delta/);
    expect(() => addToMap(map, 'bad', 1)).toThrow(/Invalid numeric map entry/);
    expect(() => addToMapRounded(map, 'ok', Number.POSITIVE_INFINITY, 2)).toThrow(/Invalid numeric map delta/);
  });

  it('accumulates map values cleanly with and without rounding', () => {
    const map = new Map<string, number>();
    expect(addToMap(map, 'USD', 100)).toBe(100);
    expect(addToMap(map, 'USD', 25)).toBe(125);
    expect(addToMap(map, 'USD', -25)).toBe(100);

    const qty = new Map<string, number>();
    expect(addToMapRounded(qty, 'pcs', 0.1, 4)).toBe(0.1);
    expect(addToMapRounded(qty, 'pcs', 0.2, 4)).toBe(0.3);
    expect(() => addToMapRounded(qty, 'pcs', 1, -1)).toThrow(/Invalid decimals/);
  });

  it('handles plain records safely without prototype leakage', () => {
    const rec: Record<string, number> = {};
    expect(recordNumber(rec, 'toString')).toBe(0);
    expect(recordNumber(rec, 'missing')).toBe(0);
    expect(addToRecord(rec, 'orders', 1)).toBe(1);
    expect(addToRecord(rec, 'orders', 2)).toBe(3);
    expect(recordNumber(rec, 'orders')).toBe(3);
    expect(() => addToRecord(rec, 'orders', Number.NaN)).toThrow(/Invalid numeric record delta/);
    rec.broken = Number.NaN;
    expect(() => recordNumber(rec, 'broken')).toThrow(/Invalid numeric record entry/);
    expect(() => addToRecord(rec, 'broken', 1)).toThrow(/Invalid numeric record entry/);
  });
});
