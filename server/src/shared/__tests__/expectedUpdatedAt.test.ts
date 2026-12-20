import { describe, expect, it } from 'vitest';
import { parseOptionalExpectedUpdatedAt } from '../expectedUpdatedAt';

describe('parseOptionalExpectedUpdatedAt', () => {
  it('allows omitted undefined and valid strict ISO-8601 timestamps', () => {
    expect(parseOptionalExpectedUpdatedAt(undefined)).toEqual({ ok: true, date: undefined });

    const leap = parseOptionalExpectedUpdatedAt('2024-02-29T00:00:00Z');
    expect(leap.ok).toBe(true);
    if (leap.ok) expect(leap.date?.toISOString()).toBe('2024-02-29T00:00:00.000Z');

    const offset = parseOptionalExpectedUpdatedAt('2026-11-15T08:00:00+08:00');
    expect(offset.ok).toBe(true);
    if (offset.ok) expect(offset.date?.toISOString()).toBe('2026-11-15T00:00:00.000Z');

    const micros = parseOptionalExpectedUpdatedAt('2026-11-15T00:00:00.123456Z');
    expect(micros.ok).toBe(true);
    if (micros.ok) expect(micros.date?.toISOString()).toBe('2026-11-15T00:00:00.123Z');
  });

  it('rejects null, empty/whitespace strings, non-strings, year < 100, calendar rollovers, and missing/invalid tz', () => {
    const invalidInputs: unknown[] = [
      null,
      '',
      ' ',
      '   \t  ',
      ' 2026-11-15T00:00:00Z ',
      123,
      {},
      [],
      true,
      new Date('2026-11-15T00:00:00Z'),
      'invalid',
      '2026-02-31T00:00:00Z',
      '2026-02-29T00:00:00Z',
      '2026-04-31T00:00:00Z',
      '0099-01-01T00:00:00Z',
      '0000-01-01T00:00:00Z',
      '2026-11-15',
      '2026-11-15T00:00:00',
      '2026-13-01T00:00:00Z',
      '2026-11-15T24:00:00Z',
      '2026-11-15T00:60:00Z',
      '2026-11-15T00:00:60Z',
      '2026-11-15T00:00:00+24:00',
      '2026-11-15T00:00:00+08:60',
      '2026-11-15T00:00:00.1234567890Z',
    ];

    for (const value of invalidInputs) {
      expect(parseOptionalExpectedUpdatedAt(value), `expected reject for ${JSON.stringify(value)}`).toEqual({ ok: false });
    }
  });
});
