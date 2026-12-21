import type { EmailMessage } from './mistEmail';
import { extractSingleJsonObject } from './jsonExtract';

export const EMAIL_CATEGORIES = [
  '询价', '订单往来', '样品反馈', '生产进度', '出运单证', '收付款', '其他',
] as const;
export type EmailAnalysisField = { id: string; field: string; value: string; source: 'subject' | 'body'; quote: string };
export type EmailAnalysis = {
  id: string; at: string; actor: string; sourceHash: string; category: string; summary: string;
  fields: EmailAnalysisField[]; warnings: string[]; truncated: boolean; attachmentCount: number;
};
export type EmailExtractionReview = {
  id: string; analysisId: string; at: string; actor: string; actorId?: string; category: string;
  fields: Array<EmailAnalysisField & { corrected: boolean }>; note: string;
};
export type EmailReviewInput = { id: string; analysisId: string; category: string; fields: Array<{ id: string; value: string }>; note?: string };

/** Slice by UTF-16 code units without splitting a surrogate pair (emoji etc.). */
export function safeSlice(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  let end = maxUnits;
  if (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return value.slice(0, end);
}

/** Slice from the end by UTF-16 code units without splitting a surrogate pair. */
export function safeSliceTail(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  let start = value.length - maxUnits;
  if (start < value.length) {
    const code = value.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start++;
  }
  return value.slice(start);
}

export const EMAIL_BODY_MAX_CHARS = 12000;
export const EMAIL_BODY_HEAD_CHARS = 9000;
export const EMAIL_BODY_TAIL_CHARS = 3000;
const EMAIL_BODY_TRUNCATE_SEP = '\n…\n';

function sliceEmailBodyHeadTail(body: string): string {
  if (body.length <= EMAIL_BODY_MAX_CHARS) return body;
  const tailBudget = Math.max(0, EMAIL_BODY_TAIL_CHARS - EMAIL_BODY_TRUNCATE_SEP.length);
  const head = safeSlice(body, EMAIL_BODY_HEAD_CHARS);
  const tail = safeSliceTail(body, tailBudget);
  return `${head}${EMAIL_BODY_TRUNCATE_SEP}${tail}`;
}

function normalizeReviewWhitespace(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
}

// Only explicit text is sent. Attachments are not silently represented as read documents.
export function emailAnalysisText(m: Pick<EmailMessage, 'subject' | 'body'>) {
  return { subject: safeSlice(m.subject, 500), body: sliceEmailBodyHeadTail(m.body) };
}
function object(v: unknown): v is Record<string, any> { return !!v && typeof v === 'object' && !Array.isArray(v); }
function text(v: unknown, max: number, empty = false): v is string { return typeof v === 'string' && (empty || !!v.trim()) && v.length <= max; }
/** Reject invented evidence rather than accepting a syntactically valid model response. */
export function parseEmailAnalysis(raw: string, m: Pick<EmailMessage, 'subject' | 'body'>): Pick<EmailAnalysis, 'category' | 'summary' | 'fields' | 'warnings'> {
  let v: unknown;
  const candidate = typeof raw === 'string' ? extractSingleJsonObject(raw) : null;
  if (candidate === null) throw new Error('邮件整理结果格式无效，请重试');
  try { v = JSON.parse(candidate); } catch { throw new Error('邮件整理结果格式无效，请重试'); }
  if (!object(v) || Object.keys(v).some(k => !['category', 'summary', 'fields', 'warnings'].includes(k)) || !EMAIL_CATEGORIES.includes(v.category) || !text(v.summary, 800) || !Array.isArray(v.fields) || v.fields.length > 16 || !Array.isArray(v.warnings) || v.warnings.length > 8 || v.warnings.some((s: unknown) => !text(s, 300))) throw new Error('邮件整理结果格式无效，请重试');
  const source = emailAnalysisText(m);
  const normalizedSource = {
    subject: normalizeReviewWhitespace(source.subject),
    body: normalizeReviewWhitespace(source.body),
  };
  const fields: EmailAnalysisField[] = [], dropped: string[] = [];
  for (const f of v.fields) {
    if (!object(f) || Object.keys(f).some(k => !['field', 'value', 'source', 'quote'].includes(k)) || !text(f.field, 60) || !text(f.value, 500) || !text(f.quote, 1000) || !['subject', 'body'].includes(f.source)) throw new Error('邮件整理结果格式无效，请重试');
    // Fold CRLF and consecutive whitespace during verification while preserving the original quote for display.
    const normalizedQuote = normalizeReviewWhitespace(f.quote);
    const normalizedValue = normalizeReviewWhitespace(f.value);
    if (!normalizedQuote || !normalizedValue || !normalizedSource[f.source as 'subject' | 'body'].includes(normalizedQuote) || !normalizedQuote.includes(normalizedValue)) {
      dropped.push(f.field.trim());
      continue;
    }
    fields.push({ id: 'field-' + (fields.length + 1), field: f.field.trim(), value: f.value.trim(), source: f.source, quote: f.quote });
  }
  if (dropped.length && !fields.length) throw new Error('邮件整理的原文依据无法核实，请重试');
  const cleanedDropped = dropped.map(s => s.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const warnings = dropped.length ? [...v.warnings, safeSlice(`以下条目在原文中找不到一致依据，已略去，请人工核对：${cleanedDropped.join('、')}`, 300)] : v.warnings;
  return { category: v.category, summary: v.summary.trim(), fields, warnings };
}

export function reviewEmailAnalysis(analysis: EmailAnalysis, input: EmailReviewInput): Pick<EmailExtractionReview, 'category' | 'fields' | 'note'> {
  if (!input || Object.keys(input).some(k => !['id', 'analysisId', 'category', 'fields', 'note'].includes(k)) || input.analysisId !== analysis.id || !EMAIL_CATEGORIES.includes(input.category as any) || !Array.isArray(input.fields) || input.fields.length > 16 || !text(input.note ?? '', 1000, true)) throw new Error('复核内容无效，请重新打开');
  const seen = new Set<string>();
  const fields = input.fields.map(f => {
    const original = object(f) && analysis.fields.find(s => s.id === f.id);
    if (!original || Object.keys(f).some(k => !['id', 'value'].includes(k)) || seen.has(f.id) || !text(f.value, 500)) throw new Error('请选择有效条目并填写复核值');
    seen.add(f.id); return { ...original, value: f.value.trim(), corrected: f.value.trim() !== original.value };
  });
  return { category: input.category, fields, note: (input.note ?? '').trim() };
}
