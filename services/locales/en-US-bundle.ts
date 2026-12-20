import english from './en-US.json';
import { reviewedEnglish } from './en-US-reviewed';

export type EnglishPattern = { expression: RegExp; value: string; slots: number[]; anchor?: string };
export type EnglishBundle = { catalogue: Record<string, string>; patterns: EnglishPattern[] };

let compiled: EnglishBundle | null = null;

/**
 * Explicit `ui\`...\`` template keys kept in `catalogue` for tagged-template
 * lookups, but excluded from `patterns` so `uiText(...)` never uses them as
 * overly broad fallback regexes that hijack unrelated Chinese copy.
 */
export const TEMPLATE_ONLY_PATTERN_KEYS: ReadonlySet<string> = new Set([
  '请填写{0}',
  '{0}无效',
  '{0}金额',
  '{0}：{1}',
  '{0}权限',
  '已转 {0}',
  '{0} 张',
  '{0} 份',
  '确认{0}',
  '{0} 家',
  '{0} 条',
  '{0} 天',
  '{0} 个',
  '{0} 笔',
  '{0} 项',
  '{0} 人',
  '{0}受阻',
  '每{0}',
  '条目{0}{1}',
  '成本{0}{1}',
  '{0} 单',
  '{0} 年',
  '{0} 秒',
  '{0} 章',
  '{0} 倍',
  '致 {0}',
  '{0}格式不正确',
]);

/** Build and cache the English dictionary + interpolation regex table on first demand. */
export function getEnglishBundle(): EnglishBundle {
  if (compiled) return compiled;
  const catalogue: Record<string, string> = { ...english, ...reviewedEnglish };
  const patterns: EnglishPattern[] = Object.entries(catalogue)
    .filter(([key]) => /\{\d+\}/.test(key) && !TEMPLATE_ONLY_PATTERN_KEYS.has(key))
    .sort(([a], [b]) => b.replace(/\{\d+\}/g, '').length - a.replace(/\{\d+\}/g, '').length)
    .map(([key, value]) => {
      const slots: number[] = [];
      let anchor = '';
      const expression = key.split(/(\{\d+\})/).map(part => {
        if (/^\{\d+\}$/.test(part)) { slots.push(Number(part.slice(1, -1))); return '([\\s\\S]*?)'; }
        if (part.length > anchor.length) anchor = part;
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }).join('');
      return { expression: new RegExp('^' + expression + '$'), value, slots, anchor };
    });
  compiled = { catalogue, patterns };
  return compiled;
}
