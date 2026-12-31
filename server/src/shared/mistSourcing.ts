import { hasMaterialAtFactory } from './mistInternalFabric';
import { isCalendarDay, nextYearCode } from './mistBusinessClock';
import {assertGarmentProcurement,type MistMaterialKind} from './mistInternalFabric';
/**
 * 供应商询价比价（RFQ，2026-10-18）。采购按订单条目发起询价，邀请至少两家可合作供应商；逐家登记报价（单价、币种、MOQ、承诺交期、付款条件、报价有效期）或谢绝。
 * 重新报价保留原报价为历史。比价按单价折人民币（月末汇率；缺汇率时只在询价币种内比较），同时列出交期是否满足、MOQ 是否超出、供应商最新评级。
 * 定标：选择有效报价；若不是最低价、有效报价不足两家（单一来源）、承诺交期晚于需求交期或 MOQ 超出需求数量，必须写明定标理由。
 * 定标后按中标报价生成采购草稿（数量、单价、币种、交期、付款条件、报价附件），仍需按采购审批流程提交批准后才能对外发出。
 *
 * 在手合同转给其他供应商（sourcing.purchase.transfer）：仅限已批准、尚未收货的合同整单转移（已有收货须按实收结算后对剩余数量另行建单）。
 * 原合同按“未执行即取消”办理（有票据、结算或在途付款申请须先处理；已付预付由原供应商退回），其生产分支随之关闭；
 * 同时按新供应商的单价、币种、交期生成采购草稿，重新走审批、线下发出与供应商确认。两张单互相留痕。
 */
import { MistCommandError, isRecord } from './mistWorkspacePure';
import { assertMistOrderOpen } from './mistOrderGovernance';
import { assertOrderLineOpen } from './mistOrderClosure';
import type { MistContext, MistState } from './mistWorkspace';
import { applyFulfillmentCommand, type FulfillmentPurchase } from './mistFulfillment';
import { toFabricStageTermsInput } from './mistFabricStage';
import { applyPayablesCommand, purchasePrepaymentAvailableMinor } from './mistPayables';
import { supplierBusinessDay, productionSupplierUnavailableReason } from './mistSupplierStatus';
import { relationHoldReason } from './mistRelationHold';
import { fxRateFor } from './mistFxRates';
import { developmentDomain } from './mistDevelopmentDomain';
import { safeSlice } from './mistEmailReview';

export type MistRfqQuote = {
  id: string; supplierId: string; supplier: string; declined: boolean; declineReason: string; price: number; currency: string; moq: number; promisedDue: string; terms: string; validUntil: string;
  note: string; fileIds: string[]; at: string; actor: string; supersededAt?: string;
};
export type MistRfq = {
  /** mar41：开发打样阶段的询价没有订单，挂开发案（orderId / lineId 为空）；定标只记录选定供应商与价格，不生成采购单。 */
  devId?: string;
  id: string; code: string; orderId: string; lineId: string; kind: FulfillmentPurchase['kind']; materialKind?: MistMaterialKind; domain: 'garment' | 'fabric'; description: string; quantity: number; unit: string; currency: string;
  due: string; destination: string; deadline: string; supplierIds: string[]; quotes: MistRfqQuote[]; note: string; state: 'open' | 'awarded' | 'cancelled'; createdAt: string; actor: string;
  award?: { quoteId: string; supplierId: string; supplier: string; reason: string; flags: string[]; purchaseId: string; purchaseCode: string; at: string; actor: string; price?: number; currency?: string };
  cancelled?: { reason: string; at: string; actor: string };
  /** mar42：发出后修改需求、撤销定标与重开都留痕。 */
  changes?: Array<{ kind: 'edit' | 'unaward' | 'reopen'; note: string; at: string; actor: string }>;
  /** 服务端读投影脱敏标记（不落库）。 */
  priceMasked?: boolean;
};
export type RfqInput = { devId?: string; orderId: string; lineId: string; kind: FulfillmentPurchase['kind']; materialKind?: MistMaterialKind; description: string; quantity: string | number; unit: string; currency: string; due: string; destination: string; deadline: string; supplierIds: string[]; note?: string };
export type RfqCommand =
  | { type: 'rfq.save'; payload: { input: RfqInput } }
  | { type: 'rfq.invite'; payload: { id: string; supplierIds: string[] } }
  | { type: 'rfq.quote'; payload: { id: string; supplierId: string; declined?: boolean; declineReason?: string; price?: string | number; currency?: string; moq?: string | number; promisedDue?: string; terms?: string; validUntil?: string; note?: string; fileIds?: string[] } }
  | { type: 'rfq.award'; payload: { id: string; quoteId: string; reason?: string } }
  | { type: 'rfq.cancel'; payload: { id: string; reason: string } }
  | { type: 'rfq.update'; payload: { id: string; quantity: string | number; due: string; deadline: string; reason: string } }
  | { type: 'rfq.unaward'; payload: { id: string; reason: string } }
  | { type: 'rfq.reopen'; payload: { id: string; reason: string; deadline: string; due?: string } }
  | { type: 'sourcing.purchase.transfer'; payload: { purchaseId: string; supplierId: string; price: string | number; currency: string; due: string; terms?: string; reason: string } };
type Root = MistState & { rfqs?: MistRfq[] };
export const RFQ_STATE_LABEL: Record<MistRfq['state'], string> = { open: '询价中', awarded: '已定标', cancelled: '已取消' };

const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const text = (v: unknown, label: string, required = true, max = 500) => { const s = typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim(); if (required && !s) fail(`请填写${label}`); if (s.length > max) fail(`${label}过长`); return s; };
const day = (v: unknown, label: string) => { const s = text(v, label, true, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !isCalendarDay(s)) fail(`${label}格式无效`); return s; };
const positive = (v: unknown, label: string, decimals = 4) => { const s = text(v, label, true, 20); if (!new RegExp(`^\\d{1,12}(\\.\\d{1,${decimals}})?$`).test(s) || !(Number(s) > 0)) fail(`${label}须为大于零的数字（最多 ${decimals} 位小数）`); return Number(s); };
const currencyOf = (v: unknown) => { const c = text(v, '币种', true, 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(c)) fail('币种须为三位英文字母'); return c; };
const idList = (raw: unknown, label: string, max: number): string[] => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return fail(`${label}须为数组`);
  if (raw.length > max) return fail(`${label}最多 ${max} 个`);
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string' || !entry.trim()) return fail(`${label}包含无效项`);
    out.push(entry.trim());
  }
  return [...new Set(out)];
};
const files = (root: Root, raw: unknown, max = 50): string[] => {
  const ids = idList(raw, '附件', max);
  for (const id of ids) if (!root.files.some(f => f.id === id)) fail('附件不存在', 'NOT_FOUND');
  return ids;
};

export const readRfqs = (root: Pick<Root, 'rfqs'>) => root.rfqs || [];
export const rfqCommandPermission = (_c: RfqCommand) => 'procurement:write';
/** 整单转移的前置条件；返回空字符串表示可以转移。 */
/** 加工合同交付地点就是原加工厂本身时（料送到厂里加工），换厂后改为新加工厂；其他地点（仓库、下道工厂）保持不变。 */
export function transferDestination(po: Pick<FulfillmentPurchase, 'kind' | 'supplier' | 'destination'>, nextSupplier: string): string {
  return po.kind === 'processing' && po.destination.trim() === po.supplier.trim() ? nextSupplier : po.destination;
}
export function purchaseTransferBlocker(root: MistState, po: FulfillmentPurchase): string {
  if (hasMaterialAtFactory(root, po.id)) return '已有物料交给该加工分支，请先按原交接退回';
  if (po.state !== 'approved') return po.state === 'cancelled' ? `${po.code} 已取消` : `${po.code} 尚未批准；草稿或退回的单据直接改供应商后重新提交即可`;
  if ((root.fulfillment?.receipts || []).some(r => r.purchaseId === po.id && !r.reversed)) return `${po.code} 已有收货，不能整单转移；请按实收结算，剩余数量另行询价建单`;
  const branchIds = new Set(root.productions.filter(branch => branch.sourcePurchaseId === po.id).map(branch => branch.id));
  if ((root.fulfillment?.productionFacts || []).some(fact => branchIds.has(fact.productionId) && fact.completion)) return `${po.code} 已有最终完工记录，不能整单转移`;
  if ((root.fulfillment?.productionFacts || []).some(fact => branchIds.has(fact.productionId) && fact.intakes?.some(r => r.status === 'pending'))) return `${po.code} 关联的生产分支有待审批的在制承接，请先处理后再转移`;
  if (branchIds.size > 0 && (root.fulfillment?.shippingPlans || []).some(sp => sp.state === 'planned' && sp.lines.some(l => !!l.productionId && branchIds.has(l.productionId)))) return `${po.code} 关联的生产分支已有待转出运计划，请先调整或取消后再转移`;
  if (branchIds.size > 0 && (root.fulfillment?.shipments || []).some(sh => sh.state !== 'cancelled' && sh.lines.some(l => !!l.productionId && branchIds.has(l.productionId)))) return `${po.code} 关联的生产分支已有未取消出运单，不能整单转移`;
  if ((root.fulfillment?.qcTasks || []).some(t => (t.dispositions || []).some(d => d.kind === 'chargeback' && d.purchaseId === po.id) && !(root.payables?.settlements || []).some(st => st.state === 'confirmed' && st.disputes.some(dis => dis.qcDispositionId && (t.dispositions || []).some(d => d.id === dis.qcDispositionId && d.purchaseId === po.id))))) return `${po.code} 有未结 QC 质量扣款，请先完成结算或处置后再转移`;
  return '';
}
const find = (root: Root, id: unknown) => readRfqs(root).find(r => r.id === id) || fail('询价单不存在', 'NOT_FOUND');
const open = (r: MistRfq) => { if (r.state !== 'open') fail(`询价单${RFQ_STATE_LABEL[r.state]}，不能再操作`, 'PRECONDITION'); };
function assertRfqSourceOpen(root: Root, r: MistRfq) {
  if (r.devId) {
    const dev = root.devs.find(d => d.id === r.devId) || fail('开发案不存在', 'NOT_FOUND');
    if (dev.closure) fail('开发案已结案，不能再询价', 'PRECONDITION');
  }
  if (r.orderId) {
    assertMistOrderOpen(root, r.orderId);
    if (r.lineId) {
      const line = root.orderLines.find(l => l.id === r.lineId && l.orderId === r.orderId) || fail('订单条目不存在', 'NOT_FOUND');
      assertOrderLineOpen(line);
    }
  }
}
function supplierOk(root: Root, id: string, today: string) {
  const s = root.market.suppliers.find(x => x.id === id) || fail('供应商不存在', 'NOT_FOUND');
  if ((root.market?.relations || []).some(rel => rel.supplierId === s.id && rel.status === 'archived')) {
    fail(`${s.name}：供应商关系已归档，不可参与询价或报价`, 'PRECONDITION');
  }
  const blocked = productionSupplierUnavailableReason(s, today) || relationHoldReason(root, { supplierId: s.id });
  if (blocked) fail(`${s.name}：${blocked}`);
  return s;
}
export const rfqCurrentQuotes = (r: Pick<MistRfq, 'quotes'>) => r.quotes.filter(q => !q.supersededAt);

export type RfqComparisonRow = { quote: MistRfqQuote; grade: string; valid: boolean; late: boolean; moqOver: boolean; cnyUnit: number | null; rateLabel: string; comparable: boolean; lowest: boolean; rank: number | null };
/** 比价：有效报价（未谢绝、未过有效期）按单价折人民币排名；缺汇率时只在询价币种内比较。 */
export function rfqComparison(root: MistState, r: MistRfq, today: string): { rows: RfqComparisonRow[]; basis: 'cny' | 'currency'; comparableCount: number } {
  const month = today.slice(0, 7);
  const base = rfqCurrentQuotes(r).map(q => {
    const s = root.market.suppliers.find(x => x.id === q.supplierId), grade = [...(s?.ratings || [])].sort((a, b) => b.period.localeCompare(a.period))[0]?.grade || '未评级';
    const fx = q.declined ? undefined : fxRateFor(root, q.currency, 'period', { month, asOf: today });
    return { quote: q, grade, valid: !q.declined && q.validUntil >= today, late: !q.declined && q.promisedDue > r.due, moqOver: !q.declined && q.moq > r.quantity, cnyUnit: fx ? q.price * fx.rate : null, rateLabel: fx?.label || '' };
  });
  const valid = base.filter(x => x.valid), basis: 'cny' | 'currency' = valid.every(x => x.cnyUnit !== null) ? 'cny' : 'currency';
  const comparable = valid.filter(x => basis === 'cny' || x.quote.currency === r.currency), key = (x: typeof base[number]) => basis === 'cny' ? x.cnyUnit! : x.quote.price;
  const ranked = [...comparable].sort((a, b) => key(a) - key(b)), min = ranked.length ? key(ranked[0]) : null;
  const rows = base.map(x => { const i = ranked.indexOf(x); return { ...x, comparable: i >= 0, lowest: i >= 0 && min !== null && Math.abs(key(x) - min) < 1e-9, rank: i >= 0 ? i + 1 : null }; })
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || Number(a.quote.declined) - Number(b.quote.declined));
  return { rows, basis, comparableCount: comparable.length };
}
/** 定标需说明理由的情形。 */
export function rfqAwardFlags(root: MistState, r: MistRfq, quoteId: string, today: string): string[] {
  const cmp = rfqComparison(root, r, today), row = cmp.rows.find(x => x.quote.id === quoteId);
  if (!row) return [];
  const out: string[] = [];
  if (cmp.comparableCount < 2) out.push('有效可比报价不足两家（单一来源）');
  else if (!row.comparable) out.push('该报价缺少月末汇率，未参与比价');
  else if (!row.lowest) out.push(`非最低价（排名第 ${row.rank}）`);
  if (row.late) out.push(`承诺交期 ${row.quote.promisedDue} 晚于需求交期 ${r.due}`);
  if (row.moqOver) out.push(`MOQ ${row.quote.moq} ${r.unit} 超出需求数量 ${r.quantity} ${r.unit}`);
  return out;
}
function event(root: Root, c: MistContext, r: MistRfq, value: string) { root.events.unshift({ id: c.id(), entityType: 'procurement', entityId: r.id, actor: c.actorName, at: c.now, text: value, fileIds: [] }); }

export function applyRfqCommand(root: Root, command: RfqCommand, c: MistContext): { id: string; purchaseId?: string; quoteId?: string } {
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
  if (command.type === 'rfq.save' && command.payload.input !== undefined && !isRecord(command.payload.input)) fail('询价内容格式无效');
  const existingList = root.rfqs || [], today = supplierBusinessDay(c.now), p = command.payload as Record<string, unknown>;
  switch (command.type) {
    case 'rfq.save': {
      if (existingList.length >= 5000) throw new MistCommandError('LIMIT_EXCEEDED', '询价单数量已达上限（5000）', 409);
      const i = (p.input || {}) as RfqInput;
      const dev = i.devId ? root.devs.find(d => d.id === i.devId) || fail('开发案不存在', 'NOT_FOUND') : undefined;
      if (dev?.closure) fail('开发案已结案，不能再询价', 'PRECONDITION');
      const order = dev ? undefined : root.orders.find(o => o.id === i.orderId) || fail('订单不存在', 'NOT_FOUND');
      if (order) assertMistOrderOpen(root, order.id);
      const line = order ? root.orderLines.find(l => l.id === i.lineId && l.orderId === order.id) || fail('订单条目不存在', 'NOT_FOUND') : undefined;
      if (line) assertOrderLineOpen(line);
      if (!['material', 'finished', 'processing'].includes(i.kind)) fail('采购类型无效');
      const due = day(i.due, '需求交期'), deadline = day(i.deadline, '报价截止日');
      if (deadline < today) fail('报价截止日不能早于今天');
      if (deadline > due) fail('报价截止日不能晚于需求交期');
      const ids = idList(i.supplierIds, '供应商名单', 100);
      if (ids.length < 2) fail('请至少邀请两家供应商报价');
      ids.forEach(id => supplierOk(root, id, today));
      const code = nextYearCode('RFQ', existingList.map(r => r.code), c.now, 3);
      let devMaterialKind: MistMaterialKind | undefined;
      const rawMaterialKind: unknown = i.materialKind;
      if (!order && rawMaterialKind !== undefined && rawMaterialKind !== '') {
        if (i.kind !== 'material' || typeof rawMaterialKind !== 'string' || !['fabric', 'greige', 'trims', 'packaging', 'other'].includes(rawMaterialKind)) {
          fail('物料类别无效');
        }
        devMaterialKind = rawMaterialKind as MistMaterialKind;
      }
      const r: MistRfq = { id: c.id(), code, ...(dev ? { devId: dev.id } : {}), orderId: order?.id || '', lineId: line?.id || '', kind: i.kind, ...(order && line ? (assertGarmentProcurement(order,line,i.kind,i.materialKind,root)?{materialKind:i.materialKind}:{}) : devMaterialKind ? { materialKind: devMaterialKind } : {}), domain: order ? order.type : developmentDomain(dev!.values), description: text(i.description, '询价内容', true, 500), quantity: positive(i.quantity, '需求数量'), unit: text(i.unit, '单位', true, 20), currency: currencyOf(i.currency),
        due, destination: text(i.destination, '交付地点', true, 200), deadline, supplierIds: ids, quotes: [], note: text(i.note, '备注', false, 2000), state: 'open', createdAt: c.now, actor: c.actorName };
      (root.rfqs ||= []).unshift(r);
      event(root, c, r, `发起询价 ${r.code}：${r.description} ${r.quantity} ${r.unit}，邀请 ${ids.map(id => root.market.suppliers.find(s => s.id === id)!.name).join('、')}，${deadline} 截止报价`);
      return { id: r.id };
    }
    case 'rfq.invite': {
      const r = find(root, p.id); open(r); assertRfqSourceOpen(root, r);
      const ids = idList(p.supplierIds, '供应商名单', 100).filter(id => !r.supplierIds.includes(id));
      if (!ids.length) fail('请选择尚未邀请的供应商');
      if (r.supplierIds.length + ids.length > 100) fail('供应商名单最多 100 个');
      const names = ids.map(id => supplierOk(root, id, today).name);
      r.supplierIds.push(...ids); event(root, c, r, `追加邀请 ${names.join('、')}`);
      return { id: r.id };
    }
    case 'rfq.quote': {
      const r = find(root, p.id); open(r); assertRfqSourceOpen(root, r);
      if (r.quotes.length >= 200) throw new MistCommandError('LIMIT_EXCEEDED', '单张询价单报价历史已达上限（200）', 409);
      const supplierId = typeof p.supplierId === 'string' ? p.supplierId.trim() : ''; if (!r.supplierIds.includes(supplierId)) fail('该供应商不在本次询价邀请名单中');
      const s = root.market.suppliers.find(x => x.id === supplierId) || fail('供应商不存在', 'NOT_FOUND');
      const declined = p.declined === true;
      if (!declined) supplierOk(root, supplierId, today);
      const q: MistRfqQuote = declined
        ? { id: c.id(), supplierId, supplier: s.name, declined: true, declineReason: text(p.declineReason, '谢绝原因', true, 1000), price: 0, currency: r.currency, moq: 0, promisedDue: '', terms: '', validUntil: '', note: '', fileIds: [], at: c.now, actor: c.actorName }
        : { id: c.id(), supplierId, supplier: s.name, declined: false, declineReason: '', price: positive(p.price, '报价单价'), currency: currencyOf(p.currency), moq: p.moq === undefined || p.moq === '' ? 0 : positive(p.moq, 'MOQ', 4), promisedDue: day(p.promisedDue, '承诺交期'),
            terms: text(p.terms, '付款条件', true, 200), validUntil: day(p.validUntil, '报价有效期'), note: text(p.note, '备注', false, 2000), fileIds: [], at: c.now, actor: c.actorName };
      if (!declined) {
        if (q.validUntil < today) fail('报价有效期不能早于今天');
        if (q.promisedDue < today) fail('承诺交期不能早于今天');
      }
      const ids = files(root, p.fileIds, 50);
      q.fileIds = ids;
      const prev = rfqCurrentQuotes(r).find(x => x.supplierId === supplierId); if (prev) prev.supersededAt = c.now;
      r.quotes.push(q);
      event(root, c, r, declined ? `${s.name} 谢绝报价：${q.declineReason}` : `${prev ? '更新' : '登记'} ${s.name} 报价：${q.price} ${q.currency}/${r.unit}，MOQ ${q.moq || '无'}，承诺交期 ${q.promisedDue}，有效至 ${q.validUntil}`);
      return { id: r.id, quoteId: q.id };
    }
    case 'rfq.award': {
      const r = find(root, p.id); open(r); assertRfqSourceOpen(root, r);
      if ((r.changes || []).filter(ch => ch.kind === 'unaward').length >= 100) fail('单张询价单撤销定标循环次数已达上限（最多 100 次），请新建询价单后再定标', 'LIMIT_EXCEEDED');
      const q = rfqCurrentQuotes(r).find(x => x.id === p.quoteId) || fail('报价不存在或已被更新', 'NOT_FOUND');
      if (q.declined) fail('供应商已谢绝，不能定标');
      if (q.validUntil < today) fail('报价已过有效期，请供应商重新报价');
      supplierOk(root, q.supplierId, today);
      const flags = rfqAwardFlags(root, r, q.id, today), reason = text(p.reason, '定标理由', false, 2000);
      if (flags.length && !reason) fail(`请写明定标理由：${flags.join('；')}`);
      if (r.devId) {
        // 开发阶段定标：记录选定的供应商与价格，下单时按订单另行建采购。
        r.state = 'awarded'; r.award = { quoteId: q.id, supplierId: q.supplierId, supplier: q.supplier, reason, flags, purchaseId: '', purchaseCode: '', at: c.now, actor: c.actorName, price: q.price, currency: q.currency };
        event(root, c, r, `开发询价定标 ${q.supplier}（${q.price} ${q.currency}/${r.unit}）${flags.length ? `；${flags.join('；')}；理由：${reason}` : ''}`);
        root.events.unshift({ id: c.id(), entityType: 'development', entityId: r.devId, actor: c.actorName, at: c.now, text: `询价 ${r.code} 定标 ${q.supplier}：${q.price} ${q.currency}/${r.unit}`, fileIds: [] });
        return { id: r.id };
      }
      const saved = applyFulfillmentCommand(root, { type: 'fulfillment.procurement.save', payload: { orderId: r.orderId, lineId: r.lineId, kind: r.kind, ...(r.materialKind?{materialKind:r.materialKind}:{}), supplierId: q.supplierId, supplier: q.supplier, description: r.description, quantity: r.quantity, unit: r.unit, price: q.price, currency: q.currency, due: q.promisedDue, terms: q.terms, destination: r.destination,
        note: [r.note, q.note && `报价备注：${q.note}`, `询价 ${r.code} 定标（${rfqCurrentQuotes(r).filter(x => !x.declined).length} 家报价）${reason ? '：' + reason : ''}`].filter(note => note?.trim()).join('\n\n'), fileIds: q.fileIds } }, c) as { id: string };
      const purchase = root.fulfillment.purchases.find(x => x.id === saved.id)!;
      r.state = 'awarded'; r.award = { quoteId: q.id, supplierId: q.supplierId, supplier: q.supplier, reason, flags, purchaseId: purchase.id, purchaseCode: purchase.code, at: c.now, actor: c.actorName };
      event(root, c, r, `定标 ${q.supplier}（${q.price} ${q.currency}/${r.unit}），生成采购草稿 ${purchase.code}${flags.length ? `；${flags.join('；')}；理由：${reason}` : ''}`);
      return { id: r.id, purchaseId: purchase.id };
    }
    case 'rfq.cancel': {
      const r = find(root, p.id); open(r);
      const reason = text(p.reason, '取消原因', true, 2000);
      r.state = 'cancelled'; r.cancelled = { reason, at: c.now, actor: c.actorName };
      event(root, c, r, `取消询价：${r.cancelled.reason}`);
      return { id: r.id };
    }
    case 'rfq.update': {
      // mar42：询价中可改数量、需求交期与报价截止日，写原因；已收到的报价保留，供应商可按新需求重新报价。
      const r = find(root, p.id); open(r); assertRfqSourceOpen(root, r);
      const quantity = positive(p.quantity, '需求数量'), due = day(p.due, '需求交期'), deadline = day(p.deadline, '报价截止日'), reason = text(p.reason, '修改原因', true, 1000);
      if (deadline < today) fail('报价截止日不能早于今天');
      if (deadline > due) fail('报价截止日不能晚于需求交期');
      const note = [quantity !== r.quantity && `数量 ${r.quantity} → ${quantity}`, due !== r.due && `交期 ${r.due} → ${due}`, deadline !== r.deadline && `截止 ${r.deadline} → ${deadline}`].filter(Boolean).join('；');
      if (!note) fail('需求没有变化');
      if ((r.changes?.length || 0) >= 200) fail('询价变更记录已达上限（最多 200 条），请联系管理员处理', 'LIMIT_EXCEEDED');
      r.quantity = quantity; r.due = due; r.deadline = deadline;
      (r.changes ||= []).push({ kind: 'edit', note: `${note}：${reason}`, at: c.now, actor: c.actorName });
      event(root, c, r, `修改询价需求：${note}（${reason}）`);
      return { id: r.id };
    }
    case 'rfq.unaward': {
      // 定标后生成的采购草稿尚未提交审批时可撤销定标：草稿作废，询价回到询价中。
      const r = find(root, p.id);
      if (r.state !== 'awarded' || !r.award) fail('询价单未定标', 'PRECONDITION');
      assertRfqSourceOpen(root, r);
      const po = root.fulfillment.purchases.find(x => x.id === r.award!.purchaseId);
      if (po && po.state !== 'draft' && po.state !== 'rejected' && po.state !== 'cancelled') fail(`采购单 ${po.code} 已提交审批或已批准，不能撤销定标`, 'PRECONDITION');
      const reason = text(p.reason, '撤销原因', true, 1000);
      if (po && po.state !== 'cancelled') {
        applyPayablesCommand(root, { type: 'payable.purchase.cancel', payload: { purchaseId: po.id, reason: safeSlice(`撤销询价 ${r.code} 定标：${reason}`, 1000) } }, c);
      }
      (r.changes ||= []).push({ kind: 'unaward', note: `撤销定标 ${r.award!.supplier}：${reason}`, at: c.now, actor: c.actorName });
      delete r.award; r.state = 'open';
      event(root, c, r, `撤销定标：${reason}`);
      return { id: r.id };
    }
    case 'rfq.reopen': {
      const r = find(root, p.id);
      if (r.state !== 'cancelled') fail('只有已取消的询价可以重开', 'PRECONDITION');
      const reason = text(p.reason, '重开原因', true, 1000), deadline = day(p.deadline, '报价截止日');
      const hasDue = p.due !== undefined && p.due !== null && (typeof p.due !== 'string' || p.due.trim() !== '');
      const due = hasDue ? day(p.due, '需求交期') : r.due;
      if (deadline < today) fail('报价截止日不能早于今天');
      if (deadline > due) fail('报价截止日不能晚于需求交期');
      assertRfqSourceOpen(root, r);
      const dueNote = due !== r.due ? `；交期 ${r.due} → ${due}` : '';
      if ((r.changes?.length || 0) >= 200) fail('询价变更记录已达上限（最多 200 条），请联系管理员处理', 'LIMIT_EXCEEDED');
      (r.changes ||= []).push({ kind: 'reopen', note: `${reason}${dueNote}（原取消原因：${r.cancelled?.reason || ''}）`, at: c.now, actor: c.actorName });
      delete r.cancelled; r.state = 'open'; r.deadline = deadline; r.due = due;
      event(root, c, r, `重开询价：${reason}${dueNote}`);
      return { id: r.id };
    }
    case 'sourcing.purchase.transfer': {
      const po = (root.fulfillment?.purchases || []).find(x => x.id === p.purchaseId) || fail('采购合同不存在', 'NOT_FOUND');
      const blocker = purchaseTransferBlocker(root, po);
      if (blocker) fail(blocker, 'PRECONDITION');
      const target = supplierOk(root, text(p.supplierId, '新供应商'), today);
      if (target.id === po.supplierId) fail('新供应商须与原供应商不同');
      const reason = text(p.reason, '转移原因', true, 1000), due = day(p.due, '新供应商交期');
      const existingFileIds = new Set(root.files.map(f => f.id));
      const carriedFileIds = [...new Set(
        (Array.isArray(po.fileIds) ? po.fileIds : [])
          .filter((id): id is string => typeof id === 'string')
          .map(id => id.trim())
          .filter(id => Boolean(id) && existingFileIds.has(id)),
      )].slice(0, 100);
      const cancelReason = safeSlice(`转给 ${target.name}：${reason}`, 1000);
      const nextPrice = positive(p.price, '新单价');
      const nextCurrency = currencyOf(p.currency);
      const nextTerms = text(p.terms, '付款条件', false, 200) || po.terms;
      const nextDestination = transferDestination(po, target.name);
      const transferredStageTerms = toFabricStageTermsInput(po.stageTerms);
      const prepaid = purchasePrepaymentAvailableMinor(root, po.id);
      const prevPurchases = structuredClone(root.fulfillment.purchases);
      const prevProductions = structuredClone(root.productions);
      const prevProductionFacts = structuredClone(root.fulfillment.productionFacts);
      const prevQcTasks = root.fulfillment.qcTasks ? structuredClone(root.fulfillment.qcTasks) : undefined;
      const prevPayables = root.payables ? structuredClone(root.payables) : undefined;
      const prevPayments = structuredClone(root.payments);
      const prevReceipts = structuredClone(root.receipts);
      const prevEvents = structuredClone(root.events);
      const prevNotifications = root.notifications ? structuredClone(root.notifications) : undefined;
      const prevTasks = structuredClone(root.tasks);
      try {
        applyPayablesCommand(root, { type: 'payable.purchase.cancel', payload: { purchaseId: po.id, reason: cancelReason, ...(prepaid > 0 ? { prepayment: 'refund' as const } : {}) } }, c);
        const saved = applyFulfillmentCommand(root, { type: 'fulfillment.procurement.save', payload: { orderId: po.orderId, lineId: po.lineId, kind: po.kind, ...(po.materialKind?{materialKind:po.materialKind}:{}), ...(transferredStageTerms?{stageTerms:transferredStageTerms}:{}), ...(po.iqcRequired?{iqcRequired:true}:{}), supplierId: target.id, supplier: target.name, description: po.description, quantity: po.quantity, unit: po.unit, price: nextPrice, currency: nextCurrency, due, terms: nextTerms, destination: nextDestination,
          note: po.note, fileIds: carriedFileIds } }, c) as { id: string };
        const next = root.fulfillment.purchases.find(x => x.id === saved.id)!;
        next.transferredFrom = { purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier, reason };
        po.transferredTo = { purchaseId: next.id, purchaseCode: next.code, supplierId: target.id, supplier: target.name, reason, at: c.now, actor: c.actorName };
        root.events.unshift({ id: c.id(), entityType: 'procurement', entityId: next.id, at: c.now, actor: c.actorName, text: `由 ${po.code}（${po.supplier}）转入 ${target.name}，待提交审批：${reason}`, fileIds: [] });
        return { id: next.id, purchaseId: next.id };
      } catch (err) {
        root.fulfillment.purchases = prevPurchases;
        root.productions = prevProductions;
        root.fulfillment.productionFacts = prevProductionFacts;
        if (prevQcTasks !== undefined) root.fulfillment.qcTasks = prevQcTasks; else delete (root.fulfillment as Partial<MistState['fulfillment']>).qcTasks;
        if (prevPayables !== undefined) root.payables = prevPayables; else delete (root as Partial<MistState>).payables;
        root.payments = prevPayments;
        root.receipts = prevReceipts;
        root.events = prevEvents;
        if (prevNotifications !== undefined) root.notifications = prevNotifications; else delete (root as Partial<MistState>).notifications;
        root.tasks = prevTasks;
        throw err;
      }
    }
  }
  return fail('未知询价操作');
}
