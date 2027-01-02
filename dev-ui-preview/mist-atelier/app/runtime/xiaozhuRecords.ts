/** 小竹回答里的编号、客户名自动链到对应记录：只匹配当前账号已读到的记录，不猜。 */
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { collectHiddenTextTokens, isRiskSourceHidden, replaceHiddenCounterpartyNames } from './riskPrivacy';
import { hiddenSideContactData } from '../pages/ConfirmationEmailPicker';

export type RecordRef = { text: string; view: string; id: string; section?: string };
export function recordIndex(
  state: MistState | null | undefined,
  canOpen?: (ref: RecordRef) => boolean,
  vis?: { canReadCustomers?: boolean; canReadSuppliers?: boolean },
): RecordRef[] {
  if (!state) return [];
  const s: any = state, out: RecordRef[] = [], seen = new Set<string>();
  const canReadCustomers = vis?.canReadCustomers ?? (!canOpen || canOpen({ text: '____', view: 'crm', id: '_' }));
  const canReadSuppliers = vis?.canReadSuppliers ?? (!canOpen || canOpen({ text: '____', view: 'suppliers', id: '_' }));
  const hiddenTokens = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms);
  const hasHiddenText = (raw: unknown): boolean => {
    if (typeof raw !== 'string' || !raw.trim()) return false;
    return hiddenTokens.length > 0 && replaceHiddenCounterpartyNames(raw, hiddenTokens) !== raw;
  };
  const add = (text: unknown, view: string, id: unknown, section?: string) => {
    if (typeof text !== 'string' || typeof id !== 'string') return;
    const t = text.trim();
    if (t.length < 4) return;
    const entry: RecordRef = { text: t, view, id, ...(section ? { section } : {}) };
    if (canOpen && !canOpen(entry)) return;
    if (seen.has(t)) return;
    seen.add(t);
    out.push(entry);
  };
  for (const o of s.orders ?? []) add(o.code, 'orders/detail', o.id);
  for (const d of s.devs ?? []) add(d.code, 'development/detail', d.id);
  if (canReadCustomers) {
    for (const c of s.customers ?? []) { add(c.code, 'crm', c.id); add(c.name, 'crm', c.id); }
    for (const op of s.crm?.opportunities ?? []) if (op.customerId) {
      add(op.code, 'crm', op.customerId, 'opportunities');
      if (!hasHiddenText(op.title)) add(op.title, 'crm', op.customerId, 'opportunities');
    }
  }
  for (const pr of s.market?.products ?? []) add(pr.sku, 'products', pr.id);
  for (const pd of s.productions ?? []) add(pd.code, 'production-board', pd.id);
  for (const p of s.fulfillment?.purchases ?? []) add(p.code, 'procurement', p.id);
  for (const r of s.rfqs ?? []) add(r.code, 'procurement', r.id, 'rfq');
  for (const st of s.fulfillment?.stock ?? []) add(st.batchNumber, 'inventory', st.id);
  for (const sp of s.fulfillment?.shippingPlans ?? []) add(sp.code, 'shipments', sp.id, 'plans');
  for (const x of s.fulfillment?.shipments ?? []) add(x.code, 'shipments', x.id);
  for (const c of s.fulfillment?.customs ?? []) add(c.code, 'customs', c.id);
  for (const lc of s.letterOfCredits ?? []) add(lc.code, 'customs', lc.id, 'lc');
  for (const rb of s.exportRebate?.claims ?? []) add(rb.code, 'customs', rb.id, 'rebate');
  for (const qc of s.fulfillment?.qcTasks ?? []) add(qc.code, 'qc-workbench', qc.id);
  for (const smp of s.fulfillment?.samples ?? []) add(smp.code, 'samples', smp.id);
  for (const sr of s.sampleRequests ?? []) add(sr.code, 'samples', sr.id, 'requests');
  for (const i of s.invoices ?? []) add(i.code, 'invoices', i.id);
  for (const rc of s.receipts ?? []) add(rc.code, 'payment-vouchers', rc.id, 'receivables');
  for (const b of s.payables?.bills ?? []) add(b.code, 'payment-vouchers', b.id, 'payables');
  for (const st of s.payables?.settlements ?? []) add(st.code, 'payment-vouchers', st.id, 'payables');
  for (const rq of s.payables?.requests ?? []) add(rq.code, 'payment-vouchers', rq.id, 'payables');
  for (const pl of s.payables?.plans ?? []) add(pl.code, 'payment-vouchers', pl.id, 'payables');
  for (const pay of s.payables?.payments ?? []) add(pay.code, 'payment-vouchers', pay.id, 'payables');
  for (const dd of s.payables?.deductions ?? []) add(dd.code, 'payment-vouchers', dd.billId, 'payables');
  for (const pm of s.payables?.prepaymentMoves ?? []) {
    if (canOpen && !canOpen({ text: typeof pm.code === 'string' ? pm.code.trim() : '', view: 'payment-vouchers', id: typeof pm.id === 'string' ? pm.id : '', section: 'payables' })) continue;
    add(pm.code, 'procurement', pm.purchaseId ?? pm.id);
  }
  for (const bm of s.platform?.boms ?? []) add(bm.code, 'bom', bm.id);
  for (const cl of s.platform?.claims ?? []) add(cl.code, 'claims', cl.id);
  for (const rk of s.platform?.risks ?? []) {
    if (isRiskSourceHidden(state, rk.source, { canReadCustomers, canReadSuppliers }, rk.signalKey)) continue;
    add(rk.code, 'risks', rk.id);
  }
  for (const q of s.market?.quotations ?? []) add(q.code, 'quotations', q.id);
  if (canReadSuppliers) {
    for (const sp of s.market?.suppliers ?? []) { add(sp.code, 'suppliers', sp.id); add(sp.name, 'suppliers', sp.id); }
  }
  return out.sort((a, b) => b.text.length - a.text.length);
}
export const escapeSourceLabel = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type CompiledRecordLinks = {
  pattern: RegExp | null;
  at: Map<string, number>;
  filenames: ReadonlySet<string>;
};

type RecordLinkCacheEntry = {
  at: Map<string, number>;
  base?: CompiledRecordLinks;
  withAttachments?: Map<string, CompiledRecordLinks>;
};

const RECORD_LINK_CACHE = new WeakMap<readonly RecordRef[], RecordLinkCacheEntry>();
const MAX_ATTACHMENT_VARIANT_CACHE = 32;

function compileRecordPattern(index: readonly RecordRef[], filenames: ReadonlySet<string>): RegExp | null {
  const names = [...new Set([...index.map(r => r.text), ...filenames])].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!names.length) return null;
  return new RegExp('(?<![\\w-])(' + names.map(escapeSourceLabel).join('|') + ')(?![\\w-])', 'g');
}

function resolveCompiledRecordLinks(index: readonly RecordRef[], attachmentNames: readonly string[]): CompiledRecordLinks {
  let entry = RECORD_LINK_CACHE.get(index);
  if (!entry) {
    entry = { at: new Map(index.map((r, i) => [r.text, i])) };
    RECORD_LINK_CACHE.set(index, entry);
  }
  if (!attachmentNames.length) {
    if (!entry.base) {
      const filenames = new Set<string>();
      entry.base = { pattern: compileRecordPattern(index, filenames), at: entry.at, filenames };
    }
    return entry.base;
  }
  const uniqueFiles = [...new Set(attachmentNames)].sort();
  const key = JSON.stringify(uniqueFiles);
  let variants = entry.withAttachments;
  if (!variants) {
    variants = new Map();
    entry.withAttachments = variants;
  }
  const cached = variants.get(key);
  if (cached) return cached;
  const filenames = new Set(uniqueFiles);
  const compiled: CompiledRecordLinks = { pattern: compileRecordPattern(index, filenames), at: entry.at, filenames };
  if (variants.size >= MAX_ATTACHMENT_VARIANT_CACHE) {
    const oldest = variants.keys().next().value;
    if (oldest !== undefined) variants.delete(oldest);
  }
  variants.set(key, compiled);
  return compiled;
}

const PROTECTED_SEGMENT = /(`[^`]*(?:`|$)|\[[^[\]]*(?:\]\([^)]*(?:\)|$)|$)|https?:\/\/[^\s<>()[\]{}"'，。！？；：、（）【】《》\u4e00-\u9fff]+)/;

/** 把已知编号改写成 bambook://r/<序号> 链接；代码片段、已有链接、未闭合括号及 URL 段保守跳过。 */
export function linkRecords(text: string, index: RecordRef[], attachmentNames: readonly string[] = []): string {
  if (!index.length || !text) return text;
  const { pattern, at, filenames } = resolveCompiledRecordLinks(index, attachmentNames);
  if (!pattern) return text;
  pattern.lastIndex = 0;
  let fence: { char: '`' | '~'; len: number } | null = null;
  return text.split('\n').map(line => {
    const trimmed = line.trimStart();
    if (!fence) {
      const open = /^(?:(`{3,})|(~{3,}))/.exec(trimmed);
      if (open) {
        const marker = open[1] ?? open[2];
        fence = { char: marker[0] as '`' | '~', len: marker.length };
        return line;
      }
    } else {
      const closeRe = fence.char === '`' ? new RegExp('^`{' + fence.len + ',}\\s*$') : new RegExp('^~{' + fence.len + ',}\\s*$');
      if (closeRe.test(trimmed)) {
        fence = null;
      }
      return line;
    }
    return line.split(PROTECTED_SEGMENT).map((part, i) => i % 2 ? part : part.replace(pattern, m => {
      if (filenames.has(m)) return m;
      const label = m.replace(/[[\]]/g, '\\$&');
      return `[${label}](bambook://r/${at.get(m)})`;
    })).join('');
  }).join('\n');
}
