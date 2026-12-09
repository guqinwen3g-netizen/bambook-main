/** 小竹回答里的编号、客户名自动链到对应记录：只匹配当前账号已读到的记录，不猜。 */
import type { MistState } from '../../../../server/src/shared/mistWorkspace';

export type RecordRef = { text: string; view: string; id: string; section?: string };
export function recordIndex(state: MistState | null | undefined): RecordRef[] {
  if (!state) return [];
  const s: any = state, out: RecordRef[] = [], seen = new Set<string>();
  const add = (text: unknown, view: string, id: unknown, section?: string) => { if (typeof text !== 'string' || typeof id !== 'string') return; const t = text.trim(); if (t.length < 4 || seen.has(t)) return; seen.add(t); out.push({ text: t, view, id, ...(section ? { section } : {}) }); };
  for (const o of s.orders ?? []) add(o.code, 'orders/detail', o.id);
  for (const d of s.devs ?? []) add(d.code, 'development/detail', d.id);
  for (const c of s.customers ?? []) { add(c.code, 'crm', c.id); add(c.name, 'crm', c.id); }
  for (const p of s.fulfillment?.purchases ?? []) add(p.code, 'procurement', p.id);
  for (const r of s.rfqs ?? []) add(r.code, 'procurement', r.id, 'rfq');
  for (const x of s.fulfillment?.shipments ?? []) add(x.code, 'shipments', x.id);
  for (const c of s.fulfillment?.customs ?? []) add(c.code, 'customs', c.id);
  for (const lc of s.letterOfCredits ?? []) add(lc.code, 'customs', lc.id, 'lc');
  for (const rb of s.exportRebate?.claims ?? []) add(rb.code, 'customs', rb.id, 'rebate');
  for (const qc of s.fulfillment?.qcTasks ?? []) add(qc.code, 'qc-workbench', qc.id);
  for (const smp of s.fulfillment?.samples ?? []) add(smp.code, 'samples', smp.id);
  for (const i of s.invoices ?? []) add(i.code, 'invoices', i.id);
  for (const rc of s.receipts ?? []) add(rc.code, 'payment-vouchers', rc.id, 'receivables');
  for (const b of s.payables?.bills ?? []) add(b.code, 'payment-vouchers', b.id, 'payables');
  for (const st of s.payables?.settlements ?? []) add(st.code, 'payment-vouchers', st.id, 'payables');
  for (const pay of s.payables?.payments ?? []) add(pay.code, 'payment-vouchers', pay.id, 'payables');
  for (const dd of s.payables?.deductions ?? []) add(dd.code, 'payment-vouchers', dd.billId, 'payables');
  for (const cl of s.platform?.claims ?? []) add(cl.code, 'claims', cl.id);
  for (const rk of s.platform?.risks ?? []) add(rk.code, 'risks', rk.id);
  for (const q of s.market?.quotations ?? []) add(q.code, 'quotations', q.id);
  for (const sp of s.market?.suppliers ?? []) { add(sp.code, 'suppliers', sp.id); add(sp.name, 'suppliers', sp.id); }
  return out.sort((a, b) => b.text.length - a.text.length);
}
export const escapeSourceLabel = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 把已知编号改写成 bambook://r/<序号> 链接；代码片段和已有链接里的不动。 */
export function linkRecords(text: string, index: RecordRef[], attachmentNames: readonly string[] = []): string {
  if (!index.length || !text) return text;
  const filenames = new Set(attachmentNames);
  const names = [...new Set([...index.map(r => r.text), ...filenames])].sort((a, b) => b.length - a.length);
  const pattern = new RegExp('(?<![\\w-])(' + names.map(escapeSourceLabel).join('|') + ')(?![\\w-])', 'g');
  const at = new Map(index.map((r, i) => [r.text, i]));
  let fenced = false;
  return text.split('\n').map(line => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return line; }
    if (fenced) return line;
    return line.split(/(`[^`]*`|\[[^\]]*\]\([^)]*\))/).map((part, i) => i % 2 ? part : part.replace(pattern, m => filenames.has(m) ? m : `[${m}](bambook://r/${at.get(m)})`)).join('');
  }).join('\n');
}
