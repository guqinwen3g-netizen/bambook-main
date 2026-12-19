import english from './en-US.json';
import { reviewedEnglish } from './en-US-reviewed';

export type EnglishPattern = { expression: RegExp; value: string; slots: number[]; anchor?: string };
export type EnglishBundle = { catalogue: Record<string, string>; patterns: EnglishPattern[] };

let compiled: EnglishBundle | null = null;

/** Build and cache the English dictionary + interpolation regex table on first demand. */
export function getEnglishBundle(): EnglishBundle {
  if (compiled) return compiled;
  const catalogue: Record<string, string> = { ...english, ...reviewedEnglish };
  const patterns: EnglishPattern[] = Object.entries(catalogue)
    .filter(([key]) => /\{\d+\}/.test(key))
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
