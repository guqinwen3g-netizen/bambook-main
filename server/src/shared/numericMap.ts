/**
 * Explicit numeric aggregation helpers for Maps and plain Records.
 *
 * Empty-bucket semantics: an absent key (`undefined`) represents zero items
 * accumulated so far, whereas non-finite values (`NaN`, `±Infinity`) throw
 * immediately instead of being coerced into 0.
 */

export function mapNumber<K>(map: ReadonlyMap<K, number>, key: K): number {
  const value = map.get(key);
  if (value === undefined) return 0;
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric map entry for key "${String(key)}"`);
  }
  return value;
}

export function addToMap<K>(map: Map<K, number>, key: K, delta: number): number {
  if (!Number.isFinite(delta)) {
    throw new Error(`Invalid numeric map delta for key "${String(key)}"`);
  }
  const current = map.get(key);
  if (current !== undefined && !Number.isFinite(current)) {
    throw new Error(`Invalid numeric map entry for key "${String(key)}"`);
  }
  const next = current === undefined ? delta : current + delta;
  if (!Number.isFinite(next)) {
    throw new Error(`Numeric map overflow for key "${String(key)}"`);
  }
  map.set(key, next);
  return next;
}

export function addToMapRounded<K>(
  map: Map<K, number>,
  key: K,
  delta: number,
  decimals: number,
): number {
  if (!Number.isFinite(delta)) {
    throw new Error(`Invalid numeric map delta for key "${String(key)}"`);
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) {
    throw new Error(`Invalid decimals "${String(decimals)}"`);
  }
  const current = map.get(key);
  if (current !== undefined && !Number.isFinite(current)) {
    throw new Error(`Invalid numeric map entry for key "${String(key)}"`);
  }
  const factor = 10 ** decimals;
  const raw = current === undefined ? delta : current + delta;
  const next = Math.round(raw * factor) / factor;
  if (!Number.isFinite(next)) {
    throw new Error(`Numeric map overflow for key "${String(key)}"`);
  }
  map.set(key, next);
  return next;
}

export function recordNumber(
  rec: Readonly<Record<string, number | undefined>>,
  key: string,
): number {
  const value = Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined;
  if (value === undefined) return 0;
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric record entry for key "${key}"`);
  }
  return value;
}

export function addToRecord(
  rec: Record<string, number>,
  key: string,
  delta: number,
): number {
  if (!Number.isFinite(delta)) {
    throw new Error(`Invalid numeric record delta for key "${key}"`);
  }
  const current = Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined;
  if (current !== undefined && !Number.isFinite(current)) {
    throw new Error(`Invalid numeric record entry for key "${key}"`);
  }
  const next = current === undefined ? delta : current + delta;
  if (!Number.isFinite(next)) {
    throw new Error(`Numeric record overflow for key "${key}"`);
  }
  rec[key] = next;
  return next;
}
