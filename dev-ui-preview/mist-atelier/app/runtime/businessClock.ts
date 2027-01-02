import {mistBusinessDate,mistBusinessInstant,parseStrictBusinessInstant,type MistBusinessClock} from '../../../../server/src/shared/mistBusinessClock';
let frozen: MistBusinessClock|undefined;
/** Bound only from the currently authenticated workspace response; never changes the system clock. */
export function bindBusinessClock(clock: MistBusinessClock|undefined) { frozen=clock; }
export function businessNow(): Date { return new Date(mistBusinessInstant({settings:{businessClock:frozen}},new Date().toISOString())); }
export const businessDate = mistBusinessDate;
/** 业务日（Asia/Shanghai YYYY-MM-DD）；空值/非字符串返回空串，先 trim 再解析，纯日历日原样返回，非法时间不抛错（历史 MM/DD 简写保持既有行为不在此转换）。 */
export function safeBusinessDate(raw?: string | Date | null): string {
  if (raw == null || raw === '') return '';
  if (raw instanceof Date) {
    if (!Number.isFinite(raw.getTime())) return '';
    try { return mistBusinessDate(raw); } catch { return ''; }
  }
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  try {
    return Number.isFinite(Date.parse(value)) ? mistBusinessDate(value) : value.slice(0, 10);
  } catch {
    return value.slice(0, 10);
  }
}
/** Date-only defaults must use the server business day, never truncate a UTC timestamp. */
export function businessToday(): string { return businessDate(businessNow()); }
/** datetime-local 输入框的值按业务时区（北京时间，无夏令时）显示与回读，不随电脑时区漂移。 */
export function businessInputValue(date: Date = businessNow()): string {
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 16);
}
export function businessInputInstant(value: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) throw new Error('日期时间不能为空');
  let normalized = trimmed;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    normalized = `${trimmed}:00+08:00`;
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(trimmed)) {
    normalized = `${trimmed}+08:00`;
  }
  const ms = parseStrictBusinessInstant(normalized);
  if (ms === null) throw new Error('日期时间格式无效');
  return new Date(ms).toISOString();
}
