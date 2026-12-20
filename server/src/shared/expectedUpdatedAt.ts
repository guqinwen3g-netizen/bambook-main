const EXPECTED_UPDATED_AT_ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/;

/**
 * Parse an optional strict ISO-8601 `expectedUpdatedAt` timestamp.
 * - `undefined` is treated as omitted (`{ ok: true, date: undefined }`).
 * - `null`, empty string, non-strings, strings without explicit timezone offset,
 *   and calendar rollovers (e.g. `2026-02-31T00:00:00Z`) are rejected.
 */
export function parseOptionalExpectedUpdatedAt(
  value: unknown,
): { ok: true; date: Date | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, date: undefined };
  if (typeof value !== 'string') return { ok: false };
  const match = EXPECTED_UPDATED_AT_ISO_RE.exec(value);
  if (!match) return { ok: false };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (year < 100 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return { ok: false };
  }
  if (match[7] !== undefined && (Number(match[7]) > 23 || Number(match[8]) > 59)) {
    return { ok: false };
  }
  const calendarCheck = new Date(0);
  calendarCheck.setUTCFullYear(year, month - 1, day);
  calendarCheck.setUTCHours(0, 0, 0, 0);
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return { ok: false };
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return { ok: false };
  return { ok: true, date: parsed };
}
