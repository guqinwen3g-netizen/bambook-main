import { businessDateKey, isValidLocalDateKey } from './businessClock';

/**
 * 统一日期展示格式：YYYY-MM-DD（按业务时区 Asia/Shanghai，不随负偏移浏览器漂移）。
 * 规避 toLocaleDateString / 原生 date input 随系统区域在 MM/DD/YYYY 与
 * 「月/日/年」之间漂移的问题，全应用日期文本一律走这里。
 */
export function formatYmd(input: number | string | Date | null | undefined): string {
  if (input === null || input === undefined || input === '') return '';
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return '';
    if (isValidLocalDateKey(trimmed)) return trimmed;
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  return businessDateKey(d);
}
