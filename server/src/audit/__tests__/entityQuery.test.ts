import { describe, expect, it } from 'vitest';
import { buildAuditLogQuery } from '../entityQuery';

describe('buildAuditLogQuery bounds and date validation', () => {
  it('accepts offset up to 100000 and rejects out-of-range or unsafe offsets', () => {
    const ok = buildAuditLogQuery({ limit: '50', offset: '100000' });
    expect(ok).toMatchObject({ ok: true, limit: 50, offset: 100_000 });

    for (const bad of ['100001', '99999999999999999999', '-1', '1.5', '10abc', '']) {
      const res = buildAuditLogQuery({ offset: bad });
      expect(res, `offset=${bad}`).toMatchObject({ ok: false, status: 400, error: 'INVALID_PAGINATION' });
    }
  });

  it('rejects empty, non-digit, non-string, and out-of-range Invalid Date timestamps', () => {
    const invalidValues: any[] = [
      '',
      '   ',
      '1e12',
      '12.3',
      '-1',
      '2026-01-01',
      '1700000000000abc',
      '9999999999999999',
      ['1700000000000'],
    ];
    for (const bad of invalidValues) {
      expect(buildAuditLogQuery({ createdFrom: bad }), `from=${String(bad)}`)
        .toMatchObject({ ok: false, status: 400, error: 'INVALID_DATE_RANGE' });
      expect(buildAuditLogQuery({ createdTo: bad }), `to=${String(bad)}`)
        .toMatchObject({ ok: false, status: 400, error: 'INVALID_DATE_RANGE' });
    }
  });

  it('accepts valid digit timestamps including 0 and enforces createdFrom <= createdTo', () => {
    const zero = buildAuditLogQuery({ createdFrom: '0', createdTo: '1700000000000' });
    expect(zero.ok).toBe(true);
    if (zero.ok) {
      expect(zero.where.createdAt.gte).toEqual(new Date(0));
      expect(zero.where.createdAt.lte).toEqual(new Date(1700000000000));
    }
    expect(buildAuditLogQuery({ createdFrom: '200', createdTo: '100' }))
      .toMatchObject({ ok: false, status: 400, error: 'INVALID_DATE_RANGE' });
  });
});
