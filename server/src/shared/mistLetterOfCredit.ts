/**
 * 信用证台账（2026-10-18，按 UCP 600 通行做法）。单证员按开证行/通知行来证登记：信用证号、开证行、通知行、是否保兑、
 * 即期/远期、币种与金额（含溢短装 ±%）、开证日、最晚装运日、有效期与到期地点、交单期（缺省 21 天，UCP 600 第 14 条 c 款）、
 * 是否允许分批与转运、单据要求。修改只按受益人已接受的修改书逐条登记，原条款保留在修改记录中。
 * 交单：按出运登记运输单据日（装运日）、交单日、交单金额与单据；系统自动列出“迟装 / 迟交单 / 过有效期 / 不允许分批”不符点，
 * 交单金额不得超过可用余额（金额 ×（1 + 溢装%）− 未被拒付的交单）。银行审单结果：相符、不符（列明不符点，等待申请人接受/拒绝）、
 * 承付（登记承付日与金额，到账另由财务按银行流水核销）、拒付。不代替银行审单，不做 SWIFT 报文。
 */
import { MistCommandError, isRecord, mistAllocationReceiptMinor, mistMoneyMinor, rebateReceiptUsedMinor } from './mistWorkspacePure';
import type { MistContext, MistState } from './mistWorkspace';
import { isCalendarDay, shiftCalendarDay } from './mistBusinessClock';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { claimRecoveryReceiptUsedMinor } from './mistClaimRecoveryReceipts';
import { mistInvoiceCustomerId, mistPayerMatchesInvoice } from './mistOpeningBalance';
import { relationHoldReason } from './mistRelationHold';
import { lcPresentationNonLcBudget, lcReceiptNonLcUsage } from './mistOrderFunding';

export type LcAvailableBy = 'sight' | 'usance';
export type LcPresentationResult = 'pending' | 'complying' | 'discrepant' | 'honoured' | 'refused';
export const LC_RESULT_LABEL: Record<LcPresentationResult, string> = { pending: '待银行审单', complying: '单证相符', discrepant: '存在不符点', honoured: '已承付', refused: '已拒付' };
export type LcAmendChange = { field: LcAmendField; label: string; from: string; to: string };
export type LcAmendField = 'amount' | 'tolerancePct' | 'latestShipmentDate' | 'expiryDate' | 'presentationDays' | 'partialShipment' | 'transhipment' | 'documentsRequired';
export const LC_AMEND_LABEL: Record<LcAmendField, string> = { amount: '金额', tolerancePct: '金额容差 %', latestShipmentDate: '最晚装运日', expiryDate: '有效期', presentationDays: '交单期（天）', partialShipment: '分批装运', transhipment: '转运', documentsRequired: '单据要求' };
export type MistLcAmendment = { no: number; date: string; changes: LcAmendChange[]; note: string; at: string; actor: string };
export type MistLcPresentation = {
  id: string; no: number; shipmentId: string; shipmentCode: string; shipmentDate: string; presentedAt: string; deadline: string; amount: number; documents: string;
  autoDiscrepancies: string[]; discrepancies: string; result: LcPresentationResult;
  /** After a discrepancy notice: applicant waiver, corrected documents re-presented, or switched to documentary collection. */
  discrepancyAction?: { kind: 'waiverRequested' | 'corrected' | 'collection'; at: string; actor: string; note: string; date: string };
  /** Bank receipt(s) that carry the honoured proceeds. */
  receiptIds?: string[]; resultAt?: string; resultNote?: string; honouredAmount?: number; history: Array<{ at: string; actor: string; result: LcPresentationResult; date: string; note: string }>;
  createdAt: string; actor: string;
};
export type MistLetterOfCredit = {
  id: string; code: string; lcNo: string; customerId: string; customer: string; orderIds: string[]; issuingBank: string; advisingBank: string; confirmed: boolean;
  availableBy: LcAvailableBy; usanceDays: number; currency: string; amount: number; tolerancePct: number; issueDate: string; latestShipmentDate: string; expiryDate: string; expiryPlace: string;
  presentationDays: number; partialShipment: boolean; transhipment: boolean; documentsRequired: string; note: string; fileIds: string[];
  amendments: MistLcAmendment[]; presentations: MistLcPresentation[]; createdAt: string; actor: string; cancelled?: { date: string; reason: string; at: string; actor: string };
};
export type LcInput = { lcNo: string; orderIds: string[]; issuingBank: string; advisingBank?: string; confirmed?: boolean; availableBy: LcAvailableBy; usanceDays?: number; currency: string; amount: string | number; tolerancePct?: string | number; issueDate: string; latestShipmentDate: string; expiryDate: string; expiryPlace?: string; presentationDays?: string | number; partialShipment?: boolean; transhipment?: boolean; documentsRequired?: string; note?: string; fileIds?: string[] };
export type LcCommand =
  | { type: 'lc.save'; payload: { input: LcInput } }
  | { type: 'lc.amend'; payload: { id: string; date: string; changes: Partial<Record<LcAmendField, unknown>>; note?: string } }
  | { type: 'lc.present'; payload: { id: string; shipmentId: string; shipmentDate: string; presentedAt: string; amount: string | number; documents: string; discrepancies?: string } }
  | { type: 'lc.presentation.result'; payload: { id: string; presentationId: string; result: Exclude<LcPresentationResult, 'pending'>; date: string; note?: string; discrepancies?: string; honouredAmount?: string | number } }
  | { type: 'lc.cancel'; payload: { id: string; date: string; reason: string } }
  | { type: 'lc.files'; payload: { id: string; fileIds: string[] } }
  | { type: 'lc.discrepancy.action'; payload: { id: string; presentationId: string; kind: 'waiverRequested' | 'corrected' | 'collection'; date: string; note: string } }
  | { type: 'lc.receipt.link'; payload: { id: string; presentationId: string; receiptId: string } };
type Root = MistState & { letterOfCredits?: MistLetterOfCredit[] };

const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const text = (v: unknown, label: string, required = false, max = 200) => { const s = typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim(); if (required && !s) fail(`请填写${label}`); if (s.length > max) fail(`${label}过长`); return s; };
const day = (v: unknown, label: string, required = true) => { const s = text(v, label, required, 10); if (s && (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !isCalendarDay(s))) fail(`${label}格式无效`); return s; };
const money = (v: unknown, label: string) => { const s = text(v, label, true, 20); if (!/^\d{1,12}(\.\d{1,2})?$/.test(s) || !(Number(s) > 0)) fail(`${label}须为大于零、最多两位小数的金额`); return Number(s); };
const int = (v: unknown, label: string, min: number, max: number, fallback: number) => {
  if (v === undefined || v === null || v === '') return fallback;
  return requiredInt(v, label, min, max);
};
const requiredInt = (v: unknown, label: string, min: number, max: number) => {
  if (typeof v === 'number') {
    if (!Number.isInteger(v) || v < min || v > max) fail(`${label}须为 ${min}–${max} 的整数`);
    return v;
  }
  if (typeof v === 'string') {
    const s = v.trim();
    if (!/^\d+$/.test(s)) fail(`${label}须为 ${min}–${max} 的整数`);
    const n = Number(s);
    if (!Number.isInteger(n) || n < min || n > max) fail(`${label}须为 ${min}–${max} 的整数`);
    return n;
  }
  return fail(`${label}须为 ${min}–${max} 的整数`);
};
const addDays = (d: string, n: number) => shiftCalendarDay(d, n);
const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const readLetterOfCredits = (root: Pick<Root, 'letterOfCredits'>) => root.letterOfCredits || [];
/**
 * 查询某笔到账流水是否已关联至任一有效信用证交单（排除被拒付的交单；已注销信用证仅保留已承付记录）。
 * 纯只读查询函数，不依赖 mistWorkspace 值导入。
 */
export function lcReceiptLinkedTo(
  root: Pick<Root, 'letterOfCredits'>,
  receiptId: string,
): { lc: MistLetterOfCredit; presentation: MistLcPresentation } | undefined {
  if (!receiptId) return undefined;
  for (const lc of readLetterOfCredits(root)) {
    for (const presentation of lc.presentations || []) {
      if (presentation.result === 'refused') continue;
      if (lc.cancelled && presentation.result !== 'honoured') continue;
      if ((presentation.receiptIds || []).includes(receiptId)) {
        return { lc, presentation };
      }
    }
  }
  return undefined;
}
/** 返回当前所有有效信用证交单已关联的到账流水 ID 集合。 */
export function lcLinkedReceiptIds(root: Pick<Root, 'letterOfCredits'>): Set<string> {
  const ids = new Set<string>();
  for (const lc of readLetterOfCredits(root)) {
    for (const presentation of lc.presentations || []) {
      if (presentation.result === 'refused') continue;
      if (lc.cancelled && presentation.result !== 'honoured') continue;
      for (const rid of presentation.receiptIds || []) {
        if (rid) ids.add(rid);
      }
    }
  }
  return ids;
}
const find = (root: Root, id: unknown) => readLetterOfCredits(root).find(l => l.id === id) || fail('信用证不存在', 'NOT_FOUND');
/** 可支取上限 = 金额 ×（1 + 溢装%）。 */
export const lcCeilingMinor = (lc: Pick<MistLetterOfCredit, 'amount' | 'tolerancePct'>) => {
  const base = BigInt(mistMoneyMinor(lc.amount));
  const tol = lc.tolerancePct;
  if (!Number.isSafeInteger(tol) || tol < 0) fail('金额容差比例无效');
  const cents = (base * (BigInt(100) + BigInt(tol)) + BigInt(50)) / BigInt(100);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) fail('信用证上限金额超出支持范围');
  return Number(cents);
};
/** 已占用 = 未被拒付的交单金额（承付按承付金额）。 */
export const lcDrawnMinor = (lc: Pick<MistLetterOfCredit, 'presentations'>, exceptId = '') => {
  const total = lc.presentations
    .filter(p => p.id !== exceptId && p.result !== 'refused')
    .reduce((n, p) => n + BigInt(mistMoneyMinor(p.result === 'honoured' && p.honouredAmount !== undefined ? p.honouredAmount : p.amount)), BigInt(0));
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) fail('信用证已占用金额超出支持范围');
  return Number(total);
};
export const lcAvailableMinor = (lc: MistLetterOfCredit, exceptId = '') => Math.max(0, lcCeilingMinor(lc) - lcDrawnMinor(lc, exceptId));
export type LcStatus = 'active' | 'expired' | 'drawn' | 'cancelled';
export const LC_STATUS_LABEL: Record<LcStatus, string> = { active: '有效', expired: '已过有效期', drawn: '已用完', cancelled: '已注销' };
export function lcStatus(lc: MistLetterOfCredit, today: string): LcStatus {
  if (lc.cancelled) return 'cancelled';
  if (lcAvailableMinor(lc) <= 0) return 'drawn';
  return lc.expiryDate < today ? 'expired' : 'active';
}
/** Open bank discrepancies remain actionable even when presentations occupy the full credit. */
export function lcAlerts(lc: MistLetterOfCredit, today: string): string[] {
  const status = lcStatus(lc, today);
  if (status === 'cancelled') return [];
  const out: string[] = [], diff = (d: string) => Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
  if (status === 'active') {
    const ship = diff(lc.latestShipmentDate), exp = diff(lc.expiryDate);
    if (ship < 0) out.push(`已过最晚装运日 ${lc.latestShipmentDate}`); else if (ship <= 7) out.push(`距最晚装运日 ${ship} 天`);
    if (exp <= 7) out.push(`距有效期 ${exp} 天`);
  }
  for (const p of lc.presentations) if (p.result === 'discrepant') out.push(`第 ${p.no} 次交单有不符点`);
  return out;
}
/** The credit may modify the UCP 600 default of 21 days (articles 1/14c); expiry still caps presentation.
 * 1–365 is this input's engineering bound, not an ICC maximum. */
export const lcPresentationDeadline = (lc: Pick<MistLetterOfCredit, 'presentationDays' | 'expiryDate'>, shipmentDate: string) => { const d = addDays(shipmentDate, lc.presentationDays); return d < lc.expiryDate ? d : lc.expiryDate; };
/** 按信用证条款自动识别的不符点（不代替银行审单）。 */
export function lcAutoDiscrepancies(lc: MistLetterOfCredit, shipmentDate: string, presentedAt: string): string[] {
  const out: string[] = [], deadline = lcPresentationDeadline(lc, shipmentDate);
  if (shipmentDate > lc.latestShipmentDate) out.push(`迟装：装运日 ${shipmentDate} 晚于最晚装运日 ${lc.latestShipmentDate}`);
  if (presentedAt > lc.expiryDate) out.push(`信用证过期：交单日 ${presentedAt} 晚于有效期 ${lc.expiryDate}`);
  else if (presentedAt > deadline) out.push(`迟交单：交单日 ${presentedAt} 晚于交单期截止 ${deadline}（装运后 ${lc.presentationDays} 天）`);
  if (!lc.partialShipment && lc.presentations.some(p => p.result !== 'refused')) out.push('不允许分批装运，但已有交单');
  return out;
}

export function lcCommandPermission(command: LcCommand) { return command.type === 'lc.receipt.link' ? 'invoices:reconcile' : 'customs:write'; }

export function lcPresentationSourceProblem(
  credit: Pick<MistLetterOfCredit, 'orderIds' | 'presentations'> & { id?: string },
  shipment: Pick<MistState['fulfillment']['shipments'][number], 'id' | 'state' | 'lines'>,
  allCredits?: ReadonlyArray<Pick<MistLetterOfCredit, 'id' | 'lcNo' | 'orderIds' | 'presentations' | 'cancelled'>>,
) {
  if (shipment.state === 'cancelled') return { message: '已取消的出运不能交单', code: 'PRECONDITION' } as const;
  if (shipment.state !== 'departed') return { message: '该批次尚未实际出运，不能登记交单', code: 'PRECONDITION' } as const;
  const coveredOrderIds = [...new Set(shipment.lines.filter(line => credit.orderIds.includes(line.orderId)).map(line => line.orderId))];
  if (!coveredOrderIds.length) return { message: '该出运不含本信用证对应订单的货物', code: 'VALIDATION' } as const;
  if (credit.presentations.some(row => row.shipmentId === shipment.id && row.result !== 'refused')) return { message: '该出运已在本信用证下交单', code: 'CONFLICT' } as const;
  if (allCredits) {
    const duplicate = allCredits.find(other =>
      other.id !== credit.id
      && other.presentations.some(row => row.shipmentId === shipment.id && (other.cancelled ? row.result === 'honoured' : row.result !== 'refused'))
      && coveredOrderIds.some(orderId => other.orderIds.includes(orderId)),
    );
    if (duplicate) return { message: '该出运已在其他信用证下交单，不能重复交单', code: 'CONFLICT' } as const;
  }
  return null;
}

function orderSet(root: Root, raw: unknown, currency: string) {
  const rawList: unknown[] = Array.isArray(raw) && raw.length ? raw : fail('请选择信用证对应的订单');
  if (rawList.length > 100) fail('单张信用证最多关联 100 张订单');
  const ids = [...new Set(rawList.map(String))], orders = ids.map(id => root.orders.find(o => o.id === id) || fail('订单不存在', 'NOT_FOUND'));
  if (new Set(orders.map(o => o.customerId)).size > 1) fail('一张信用证只能对应同一客户的订单');
  for (const o of orders) {
    if (o.governance?.contract?.kind === 'internal') fail(`内部订单 ${o.code} 不能登记对外信用证`, 'PRECONDITION');
    if (o.replacementSource) fail(`补发订单 ${o.code} 不能登记信用证`, 'PRECONDITION');
    if (o.governance?.status !== 'approved') fail(`订单 ${o.code} 尚未批准或已终止，不能登记信用证`, 'PRECONDITION');
    if (o.governance?.cancellation?.status === 'pending') fail(`订单 ${o.code} 正在取消审批中，不能登记信用证`, 'PRECONDITION');
    if ((o as { governance?: { contract?: { paymentMethod?: string } } }).governance?.contract?.paymentMethod !== 'LC') fail(`订单 ${o.code} 合同付款方式不是信用证`);
    if ((o.currency || '').toUpperCase() !== currency) fail(`订单 ${o.code} 币种 ${o.currency} 与信用证币种 ${currency} 不同`);
  }
  return orders;
}
function event(root: Root, c: MistContext, lc: MistLetterOfCredit, value: string) { root.events.unshift({ id: c.id(), entityType: 'letterOfCredit', entityId: lc.id, actor: c.actorName, at: c.now, text: value, fileIds: [] }); }

export function applyLcCommand(root: Root, command: LcCommand, c: MistContext): { id: string; presentationId?: string } {
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
  if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
  const list = root.letterOfCredits || [], today = platformBusinessDate(c.now), p = command.payload as Record<string, unknown>;
  switch (command.type) {
    case 'lc.save': {
      if (p.input !== undefined && !isRecord(p.input)) fail('信用证资料格式无效');
      const i = (p.input || {}) as LcInput;
      if (i.fileIds !== undefined && !Array.isArray(i.fileIds)) fail('附件列表无效');
      if (i.fileIds && i.fileIds.length > 100) fail('单次最多关联 100 个附件');
      const lcNo = text(i.lcNo, '信用证号', true, 40).toUpperCase(), issuingBank = text(i.issuingBank, '开证行', true, 200), currency = text(i.currency, '币种', true, 3).toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) fail('币种无效');
      if (list.some(l => l.lcNo === lcNo && l.issuingBank.toLowerCase() === issuingBank.toLowerCase())) fail(`信用证 ${lcNo} 已登记`, 'CONFLICT');
      const orders = orderSet(root, i.orderIds, currency);
      if ((root.market?.relations || []).some(r => r.customerId === orders[0].customerId && r.status === 'archived')) {
        fail('客户已停用，不能登记信用证', 'PRECONDITION');
      }
      const held = relationHoldReason(root, { customerId: orders[0].customerId });
      if (held) fail(held, 'PRECONDITION');
      if (i.availableBy !== 'sight' && i.availableBy !== 'usance') fail('请选择即期或远期');
      const usanceDays = i.availableBy === 'usance' ? int(i.usanceDays, '远期天数', 1, 360, 0) || fail('远期信用证须填写远期天数') : 0;
      const issueDate = day(i.issueDate, '开证日'), latestShipmentDate = day(i.latestShipmentDate, '最晚装运日'), expiryDate = day(i.expiryDate, '有效期');
      if (issueDate > today) fail('开证日不能晚于今天');
      if (latestShipmentDate < issueDate || expiryDate < latestShipmentDate) fail('日期须满足：开证日 ≤ 最晚装运日 ≤ 有效期');
      if (list.length >= 5000) fail('信用证台账已达上限（最多 5000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      const code = (() => { const head = 'LC-' + today.slice(0, 4) + '-'; let n = list.filter(l => l.code.startsWith(head)).length + 1; while (list.some(l => l.code === head + String(n).padStart(4, '0'))) n++; return head + String(n).padStart(4, '0'); })();
      const lc: MistLetterOfCredit = {
        id: c.id(), code, lcNo, customerId: orders[0].customerId, customer: orders[0].customer, orderIds: orders.map(o => o.id), issuingBank, advisingBank: text(i.advisingBank, '通知行', false, 200), confirmed: i.confirmed === true,
        availableBy: i.availableBy, usanceDays, currency, amount: money(i.amount, '信用证金额'), tolerancePct: int(i.tolerancePct, '金额容差比例', 0, 10, 0), issueDate, latestShipmentDate, expiryDate, expiryPlace: text(i.expiryPlace, '到期地点', false, 120),
        presentationDays: int(i.presentationDays, '交单期', 1, 365, 21), partialShipment: i.partialShipment === true, transhipment: i.transhipment === true, documentsRequired: text(i.documentsRequired, '单据要求', false, 4000), note: text(i.note, '备注', false, 2000),
        fileIds: [...new Set((i.fileIds || []).map(String))].filter(id => root.files.some(f => f.id === id) || fail('附件不存在', 'NOT_FOUND')), amendments: [], presentations: [], createdAt: c.now, actor: c.actorName,
      };
      (root.letterOfCredits ||= []).unshift(lc); event(root, c, lc, `登记信用证 ${lc.lcNo}（${lc.issuingBank}，${fmt(lc.amount)} ${lc.currency}，最晚装运 ${lc.latestShipmentDate}，有效期 ${lc.expiryDate}）`);
      return { id: lc.id };
    }
    case 'lc.amend': {
      const lc = find(root, p.id); if (lc.cancelled) fail('已注销的信用证不能修改', 'PRECONDITION');
      if ((root.market?.relations || []).some(r => r.customerId === lc.customerId && r.status === 'archived')) {
        fail('客户已停用，不能修改信用证', 'PRECONDITION');
      }
      const amendHeld = relationHoldReason(root, { customerId: lc.customerId });
      if (amendHeld) fail(amendHeld, 'PRECONDITION');
      const date = day(p.date, '修改书日期'); if (date > today || date < lc.issueDate) fail('修改书日期须在开证日与今天之间');
      const prevAmendDate = lc.amendments.reduce((latest, a) => (a.date > latest ? a.date : latest), '');
      if (prevAmendDate && date < prevAmendDate) fail(`修改书日期不能早于前次修改书日期 ${prevAmendDate}`);
      if (p.changes !== undefined && !isRecord(p.changes)) fail('修改内容格式无效');
      const raw = (p.changes || {}) as Record<string, unknown>, keys = Object.keys(raw).filter(k => raw[k] !== undefined) as LcAmendField[];
      if (!keys.length) fail('请至少填写一项修改');
      const next = { ...lc }, changes: LcAmendChange[] = [];
      const show = (f: LcAmendField, v: unknown) => typeof v === 'boolean' ? (v ? '允许' : '不允许') : f === 'amount' ? fmt(Number(v)) : String(v);
      for (const f of keys) {
        if (!Object.prototype.hasOwnProperty.call(LC_AMEND_LABEL, f)) fail('修改项目无效');
        const v = raw[f];
        const value = f === 'amount' ? money(v, '修改后金额') : f === 'tolerancePct' ? requiredInt(v, '金额容差比例', 0, 10) : f === 'presentationDays' ? requiredInt(v, '交单期', 1, 365) : f === 'partialShipment' || f === 'transhipment' ? (typeof v === 'boolean' ? v : fail('请明确是否允许')) : f === 'documentsRequired' ? text(v, '单据要求', true, 4000) : day(v, LC_AMEND_LABEL[f]);
        if ((lc as Record<string, unknown>)[f] === value) continue;
        changes.push({ field: f, label: LC_AMEND_LABEL[f], from: show(f, (lc as Record<string, unknown>)[f]), to: show(f, value) }); (next as Record<string, unknown>)[f] = value;
      }
      if (!changes.length) fail('修改内容与现行条款相同');
      if (next.latestShipmentDate < lc.issueDate || next.expiryDate < next.latestShipmentDate) fail('日期须满足：开证日 ≤ 最晚装运日 ≤ 有效期');
      if (lcCeilingMinor(next) < lcDrawnMinor(lc)) fail('修改后的可支取上限低于已交单金额');
      if (lc.amendments.length >= 200) fail('单张信用证修改记录已达上限（最多 200 条）', 'LIMIT_EXCEEDED');
      const note = text(p.note, '说明', false, 2000);
      Object.assign(lc, next);
      lc.amendments.push({ no: lc.amendments.length + 1, date, changes, note, at: c.now, actor: c.actorName });
      event(root, c, lc, `登记信用证 ${lc.lcNo} 第 ${lc.amendments.length} 次修改：${changes.map(x => `${x.label} ${x.from} → ${x.to}`).join('；')}`);
      return { id: lc.id };
    }
    case 'lc.present': {
      const lc = find(root, p.id); if (lc.cancelled) fail('已注销的信用证不能交单', 'PRECONDITION');
      if ((root.market?.relations || []).some(r => r.customerId === lc.customerId && r.status === 'archived')) {
        fail('客户已停用，不能办理信用证交单', 'PRECONDITION');
      }
      const presentHeld = relationHoldReason(root, { customerId: lc.customerId });
      if (presentHeld) fail(presentHeld, 'PRECONDITION');
      const s = (root.fulfillment?.shipments || []).find(x => x.id === p.shipmentId) || fail('出运不存在', 'NOT_FOUND');
      const sourceProblem = lcPresentationSourceProblem(lc, s, list);
      if (sourceProblem) fail(sourceProblem.message, sourceProblem.code);
      const shipmentDate = day(p.shipmentDate, '装运日（运输单据日）'), presentedAt = day(p.presentedAt, '交单日');
      if (shipmentDate > today || presentedAt > today) fail('装运日与交单日须为已发生日期');
      if (presentedAt < shipmentDate) fail('交单日不能早于装运日');
      const amount = money(p.amount, '交单金额'), available = lcAvailableMinor(lc);
      if (mistMoneyMinor(amount) > available) fail(`交单金额超过信用证可用余额 ${fmt(available / 100)} ${lc.currency}`);
      if (lc.presentations.length >= 200) fail('单张信用证交单记录已达上限（最多 200 条）', 'LIMIT_EXCEEDED');
      const auto = lcAutoDiscrepancies(lc, shipmentDate, presentedAt), no = lc.presentations.length + 1;
      const row: MistLcPresentation = { id: c.id(), no, shipmentId: s.id, shipmentCode: s.code, shipmentDate, presentedAt, deadline: lcPresentationDeadline(lc, shipmentDate), amount, documents: text(p.documents, '提交单据', true, 4000), autoDiscrepancies: auto, discrepancies: text(p.discrepancies, '已知不符点', false, 4000), result: 'pending', history: [], createdAt: c.now, actor: c.actorName };
      lc.presentations.push(row);
      event(root, c, lc, `信用证 ${lc.lcNo} 第 ${no} 次交单：${s.code}，${fmt(amount)} ${lc.currency}${auto.length ? `；系统识别不符点：${auto.join('；')}` : ''}`);
      return { id: lc.id, presentationId: row.id };
    }
    case 'lc.presentation.result': {
      const lc = find(root, p.id);
      if (lc.cancelled) fail('信用证已注销', 'PRECONDITION');
      const row = lc.presentations.find(x => x.id === p.presentationId) || fail('交单记录不存在', 'NOT_FOUND');
      const result = p.result as LcPresentationResult, date = day(p.date, '银行通知日');
      if (!['complying', 'discrepant', 'honoured', 'refused'].includes(result)) fail('审单结果无效');
      if (row.result === 'honoured' || row.result === 'refused') fail('该交单已承付或拒付，不能再改结果', 'PRECONDITION');
      if (date > today || date < row.presentedAt) fail('银行通知日须在交单日与今天之间');
      const earliestPriorDate = [row.resultAt || '', row.discrepancyAction?.date || ''].filter(Boolean).sort().at(-1) || '';
      if (earliestPriorDate && date < earliestPriorDate) fail(`银行通知日不能早于前序审单或不符点处理日期 ${earliestPriorDate}`);
      const note = text(p.note, '说明', false, 2000);
      const nextDiscrepancies = result === 'discrepant' ? text(p.discrepancies, '不符点', true, 4000) : undefined;
      if (result === 'refused' && !note) fail('拒付须写明银行拒付理由');
      let nextHonouredAmount: number | undefined;
      if (result === 'honoured') {
        const amount = p.honouredAmount === undefined || p.honouredAmount === '' ? row.amount : money(p.honouredAmount, '承付金额');
        if (mistMoneyMinor(amount) > mistMoneyMinor(row.amount)) fail('承付金额不能超过交单金额');
        nextHonouredAmount = amount;
      }
      if (result !== 'honoured' && result !== 'refused' && row.history.length >= 200) fail('该交单审单历史已达上限（最多 200 条），请联系管理员处理', 'LIMIT_EXCEEDED');
      if (nextDiscrepancies !== undefined) row.discrepancies = nextDiscrepancies;
      if (nextHonouredAmount !== undefined) row.honouredAmount = nextHonouredAmount;
      row.result = result; row.resultAt = date; row.resultNote = note; row.history.push({ at: c.now, actor: c.actorName, result, date, note });
      event(root, c, lc, `信用证 ${lc.lcNo} 第 ${row.no} 次交单：${LC_RESULT_LABEL[result]}${result === 'honoured' ? ` ${fmt(row.honouredAmount!)} ${lc.currency}` : ''}${note ? `（${note}）` : ''}`);
      return { id: lc.id, presentationId: row.id };
    }
    case 'lc.discrepancy.action': {
      // UCP 600 art. 16: on a discrepancy notice the beneficiary may ask the applicant to waive, re-present corrected documents
      // within expiry and presentation period, or let the documents go forward as a collection outside the credit.
      const lc = find(root, p.id);
      if (lc.cancelled) fail('信用证已注销', 'PRECONDITION');
      const row = lc.presentations.find(x => x.id === p.presentationId) || fail('交单记录不存在', 'NOT_FOUND');
      if (row.result !== 'discrepant') fail('只有存在不符点的交单可以登记后续处理', 'PRECONDITION');
      const kind = p.kind as 'waiverRequested' | 'corrected' | 'collection'; if (!['waiverRequested', 'corrected', 'collection'].includes(kind)) fail('处理方式无效');
      const date = day(p.date, '处理日'); if (date > today) fail('处理日不能晚于今天');
      const earliest = row.resultAt || row.presentedAt;
      if (earliest && date < earliest) fail(`处理日不能早于不符点通知日 ${earliest}`);
      if (kind === 'corrected') {
        if (date > lc.expiryDate) fail('信用证已过有效期，不能重新交单');
        if (row.deadline && date > row.deadline) fail(`已过交单期截止 ${row.deadline}，不能更正重交`);
      }
      if (kind !== 'collection' && row.history.length >= 200) fail('该交单审单历史已达上限（最多 200 条），请联系管理员处理', 'LIMIT_EXCEEDED');
      row.discrepancyAction = { kind, date, at: c.now, actor: c.actorName, note: text(p.note, '处理说明', true, 2000) };
      row.history.push({ at: c.now, actor: c.actorName, result: row.result, date, note: `${{ waiverRequested: '请申请人接受不符点', corrected: '更正单据重新交单', collection: '改为托收' }[kind]}：${row.discrepancyAction.note}` });
      event(root, c, lc, `信用证 ${lc.lcNo} 第 ${row.no} 次交单不符点：${{ waiverRequested: '已请申请人接受', corrected: '已更正单据重新交单', collection: '改为托收' }[kind]}`);
      return { id: lc.id, presentationId: row.id };
    }
    case 'lc.receipt.link': {
      const lc = find(root, p.id), row = lc.presentations.find(x => x.id === p.presentationId) || fail('交单记录不存在', 'NOT_FOUND');
      if (row.result !== 'honoured') fail('承付后才能关联到账', 'PRECONDITION');
      const receipt = root.receipts.find(r => r.id === p.receiptId) || fail('到账流水不存在', 'NOT_FOUND');
      if (rebateReceiptUsedMinor(root, receipt.id) > 0) {
        fail(c.can?.('sensitive:tax_base') ? '该到账已用于出口退税，不能关联信用证承付' : '该到账不能关联信用证承付', 'PRECONDITION');
      }
      if (claimRecoveryReceiptUsedMinor(root, receipt.id) > 0) fail('该到账已用于工厂补偿，不能关联信用证承付', 'PRECONDITION');
      if ((row.receiptIds || []).includes(receipt.id)) return { id: lc.id, presentationId: row.id };
      const existingLink = lcReceiptLinkedTo(root, receipt.id);
      if (existingLink) {
        if (existingLink.lc.id === lc.id) {
          fail(`该到账已关联本信用证第 ${existingLink.presentation.no} 次交单，不能重复关联`, 'CONFLICT');
        }
        fail('该到账已关联其他信用证交单，不能重复关联', 'CONFLICT');
      }
      if ((receipt.currency || '').toUpperCase() !== (lc.currency || '').toUpperCase()) fail('到账币种与信用证不同');
      const lcOrders = new Set(lc.orderIds);
      const allocs = (root.allocations || []).filter(a => a.receiptId === receipt.id);
      if (allocs.length) {
        for (const a of allocs) {
          const inv = root.invoices.find(x => x.id === a.invoiceId);
          if (inv && mistInvoiceCustomerId(root, inv) !== lc.customerId) fail('该到账已核销到其他客户应收，与信用证客户不一致', 'PRECONDITION');
        }
        const orderAllocs = allocs.map(a => root.invoices.find(x => x.id === a.invoiceId)).filter((inv): inv is NonNullable<typeof inv> => !!inv && !!inv.orderId);
        if (orderAllocs.length && !orderAllocs.some(inv => lcOrders.has(inv.orderId))) fail('该到账已核销到其他订单，与本信用证订单不一致', 'PRECONDITION');
      }
      const assignments = (root.orderFunding?.assignments || []).filter(a => a.receiptId === receipt.id && a.state === 'active');
      if (assignments.some(a => a.customerId !== lc.customerId)) fail('该到账已归属其他客户，与信用证客户不一致', 'PRECONDITION');
      const orderAssignments = assignments.filter(a => !!a.orderId);
      if (orderAssignments.length && !orderAssignments.some(a => lcOrders.has(a.orderId!))) fail('该到账已归属其他订单，与本信用证订单不一致', 'PRECONDITION');
      if (!allocs.length && !assignments.length) {
        const payerNorm = (receipt.payer || '').trim().toLowerCase();
        const matchesBank = [lc.issuingBank, lc.advisingBank].some(b => {
          const bn = (b || '').trim().toLowerCase();
          return !!bn && !!payerNorm && (payerNorm.includes(bn) || bn.includes(payerNorm));
        });
        const matchesOwnCustomer = mistPayerMatchesInvoice(root, { customerId: lc.customerId, customer: lc.customer, orderId: '' }, receipt.payer);
        if (!matchesBank && !matchesOwnCustomer) {
          const otherCustomer = (root.customers || []).find(cust => cust.id !== lc.customerId && mistPayerMatchesInvoice(root, { customerId: cust.id, customer: cust.name, orderId: '' }, receipt.payer));
          if (otherCustomer) fail('该到账付款方属于其他客户，与本信用证客户不一致', 'PRECONDITION');
          if (receipt.suggest) {
            const suggested = root.invoices.find(x => x.id === receipt.suggest)
              || root.invoices.find(x => x.code === receipt.suggest && !x.voidedAt)
              || root.invoices.find(x => x.code === receipt.suggest);
            if (suggested && mistInvoiceCustomerId(root, suggested) && mistInvoiceCustomerId(root, suggested) !== lc.customerId) fail('该到账对应其他客户应收，与本信用证客户不一致', 'PRECONDITION');
          }
        }
      }
      const receiptNetLcMinor = (receiptId: string): bigint => {
        const r = root.receipts.find(x => x.id === receiptId);
        if (!r) return BigInt(0);
        const receiptMinor = BigInt(mistMoneyMinor(r.amount));
        const { nonLcUsed } = lcReceiptNonLcUsage(root, r, lc.customerId, lcOrders);
        return receiptMinor > nonLcUsed ? receiptMinor - nonLcUsed : BigInt(0);
      };
      const honouredMinor = mistMoneyMinor(row.honouredAmount ?? row.amount);
      const existingLinkedMinor = (row.receiptIds || []).reduce((sum, rid) => sum + receiptNetLcMinor(rid), BigInt(0));
      const addingMinor = receiptNetLcMinor(receipt.id);
      if (addingMinor <= BigInt(0)) fail('该到账已用于非本信用证业务，剩余金额不足以覆盖信用证承付额度', 'PRECONDITION');
      if (!(existingLinkedMinor + addingMinor <= BigInt(honouredMinor))) fail(`关联到账累计金额超过承付金额 ${fmt(honouredMinor / 100)} ${lc.currency}`);
      const settlesHonoured = existingLinkedMinor + addingMinor === BigInt(honouredMinor);
      if (!settlesHonoured && (row.receiptIds?.length || 0) >= 200) fail('单次交单关联到账记录已达上限（最多 200 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      const candidateReceiptIds = [...(row.receiptIds || []), receipt.id];
      const beforeBudget = lcPresentationNonLcBudget(root, lc, row);
      const afterBudget = lcPresentationNonLcBudget(root, lc, { ...row, receiptIds: candidateReceiptIds });
      const incomingNonLc = afterBudget.totalNonLc - beforeBudget.totalNonLc;
      if (incomingNonLc > BigInt(0) && afterBudget.totalLinkedMinor >= afterBudget.honouredMinor && afterBudget.totalNonLc > afterBudget.maxNonLc) {
        fail('该到账已用于非本信用证业务，剩余金额不足以覆盖信用证承付额度', 'PRECONDITION');
      }
      row.receiptIds = candidateReceiptIds;
      event(root, c, lc, `信用证 ${lc.lcNo} 第 ${row.no} 次交单关联到账 ${receipt.code}（${fmt(receipt.amount)} ${receipt.currency}）`);
      return { id: lc.id, presentationId: row.id };
    }
    case 'lc.files': {
      const lc = find(root, p.id);
      if (lc.cancelled) fail('已注销的信用证不能追加附件', 'PRECONDITION');
      const rawFileIds: unknown[] = Array.isArray(p.fileIds) ? p.fileIds : fail('附件列表无效');
      if (rawFileIds.length > 100) fail('单张信用证最多关联 100 个附件');
      const ids = [...new Set(rawFileIds.map(String))];
      const idSet = new Set(ids);
      const existingSet = new Set(lc.fileIds);
      if (lc.fileIds.some(id => !idSet.has(id))) fail('信用证原件与修改书附件只能追加，不能移除', 'PRECONDITION');
      const added = ids.filter(id => !existingSet.has(id));
      if (!added.length) fail('没有新增附件');
      const knownFileIds = new Set(root.files.map(f => f.id));
      for (const id of added) if (!knownFileIds.has(id)) fail('附件不存在', 'NOT_FOUND');
      lc.fileIds = ids; event(root, c, lc, `信用证 ${lc.lcNo} 追加附件 ${added.length} 个`);
      return { id: lc.id };
    }
    case 'lc.cancel': {
      const lc = find(root, p.id); if (lc.cancelled) fail('信用证已注销', 'PRECONDITION');
      if (lc.presentations.some(x => x.result === 'pending' || x.result === 'complying' || x.result === 'discrepant')) fail('还有未承付或未拒付的交单，不能注销', 'PRECONDITION');
      const date = day(p.date, '注销日'); if (date > today) fail('注销日不能晚于今天');
      const earliestCancelDate = [
        lc.issueDate,
        ...lc.amendments.map(a => a.date),
        ...lc.presentations.flatMap(x => [x.presentedAt, x.resultAt || '', x.discrepancyAction?.date || '']),
      ].filter(Boolean).sort().at(-1)!;
      if (date < earliestCancelDate) fail(`注销日不能早于 ${earliestCancelDate}`);
      lc.cancelled = { date, reason: text(p.reason, '注销原因', true, 2000), at: c.now, actor: c.actorName };
      event(root, c, lc, `注销信用证 ${lc.lcNo}：${lc.cancelled.reason}`);
      return { id: lc.id };
    }
  }
  return fail('未知信用证操作');
}
