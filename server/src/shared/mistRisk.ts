import { addToMapRounded, mapNumber } from './numericMap';
import {notifyMist} from './mistNotifications';
import { isCalendarDay } from './mistBusinessClock';
/**
 * 风险管理与合规（CAP-risks-01/02 · G69）。
 * - 预警（signal）只从真实记录推出：逾期应收、客户授信超限、往来冻结、供应商认证到期 / 未登记 / 暂停、
 *   QC 不通过、生产逾期或风险说明（含交期无法核对）、委外超耗未带入结算、样品逾期未还、客诉已登记未处置、
 *   信用证效期 / 交单期 / 不符点与已收款未登记来证。
 *   预警不改任何来源记录，不自动冻结付款、删单或改 QC / 账务 / 审批；处理回到原记录。
 * - 风险登记：单一主负责人；同一来源预警只允许一条未关闭风险（合并提醒）。
 *   新发现 → 已接手 → 处理中（处置方案）→ 已升级（适用审批人受控授权 / 继续阻断）→ 已关闭（关闭依据，可回读）。
 * - 风险分级权限：业务员只处理来源为本人客户 / 订单的风险（持风险写权限的主管、财务等不受此限）；
 *   低风险（提示 / 警告）由处理人直接关闭；高风险（严重，含来源预警升级后的当前等级）的关闭、豁免、带风险放行
 *   只能提交申请，由申请人所在部门主管在统一审批中答复，结果写回原风险。审批人由服务端按部门路由确定，不能自审。
 */
import { MistCommandError, isActiveMistInvoice, isRecognizedMistInvoice, mistMoneyMinor } from './mistWorkspacePure';
import type { MistContext, MistState } from './mistWorkspace';
import { lcAvailableMinor, lcPresentationDeadline, lcPresentationSourceProblem, lcStatus, readLetterOfCredits } from './mistLetterOfCredit';
import { isServiceSupplier, supplierStatusOn } from './mistSupplierStatus';
import { mistInvoiceCustomerId, mistInvoiceCustomerName } from './mistOpeningBalance';
import { resolveEffectiveReviewers, reviewDecision, type MistReviewTask } from './mistReview';
import { fabricStageBalance, isFabricProcessing } from './mistFabricStage';
import { netShipmentLineQty, shipmentPhysicalReturnQty } from './mistExportRebate';
import { sampleLoanRemaining } from './mistWorkspacePure';

export type RiskType = 'credit' | 'compliance' | 'quality' | 'delivery' | 'other';
export type RiskSourceKind = 'order' | 'invoice' | 'customer' | 'supplier' | 'production' | 'relation';
export type RiskState = 'Open' | 'Acknowledged' | 'InProgress' | 'Escalated' | 'Resolved';
/** 申请动作：关闭 / 豁免 / 带风险放行 / 其他受控授权（原“升级”语义，如额外费用）。 */
export type RiskRequestAction = 'close' | 'waive' | 'release' | 'authorize';
/**
 * 处置申请：带 requesterId / reviewerIds / snapshot，进入统一审批，审批人由服务端按部门主管路由冻结。
 */
export type RiskEscalation = {
  id: string; approver: string; reason: string; requestedBy: string; requestedAt: string; decision: 'pending' | 'approved' | 'rejected' | 'withdrawn'; decisionNote: string; decidedBy: string; decidedAt: string;
  action?: RiskRequestAction; requesterId?: string; reviewerIds?: string[]; level?: 'info' | 'warning' | 'critical'; snapshot?: Array<{ label: string; value: string }>; decidedById?: string;
};
export type RiskRecord = {
  id: string; orderId: string; title: string; level: 'info' | 'warning' | 'critical'; basis: string; owner: string; state: RiskState; resolution: string; createdAt: string;
  /** 负责人本人登记或接手时绑定；自由填写的他人姓名不推断账号。 */
  ownerId?: string;
  type?: RiskType; source?: { kind: RiskSourceKind; id: string; label: string }; signalKey?: string; createdBy?: string;
  acknowledgedAt?: string; plan?: string; planDue?: string; escalations?: RiskEscalation[]; closedAt?: string; closedBy?: string; updatedAt?: string;
  /** 关闭方式：经审批关闭 / 豁免；直接关闭的低风险与早期记录不写。 */
  disposition?: 'closed' | 'waived';
  /** 最近一次获批的带风险放行：风险仍未关闭，继续跟进。 */
  /** 带风险放行（单次）：出运登记时写入 shipmentId 即用掉，下一票须重新申请。 */
  release?: { escalationId: string; approvedBy: string; at: string; note: string; shipmentId?: string; shipmentCode?: string; usedAt?: string };
};
export type RiskSignal = { key: string; type: RiskType; level: RiskRecord['level']; title: string; basis: string; source: { kind: RiskSourceKind; id: string; label: string }; orderId: string; since: string };

export const RISK_TYPES: RiskType[] = ['credit', 'compliance', 'quality', 'delivery', 'other'];
export const RISK_SOURCE_KINDS: RiskSourceKind[] = ['order', 'invoice', 'customer', 'supplier', 'production', 'relation'];
export const CERT_NEAR_DAYS = 30;
export const ORDER_DUE_NEAR_DAYS = 7;
const ORDER_DONE_OR_CLOSED_STATES = new Set(['履约完成', '已完成', '已出运', '已取消', '已作废']);
const r4 = (v: number) => Math.round(v * 10000) / 10000;
const DAY = 86400000;
const toRiskDay = (value: string): string => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) && Number.isFinite(Date.parse(value))) return riskBusinessDay(value);
  return value.slice(0, 10);
};
const days = (from: string, to: string) => Math.round((Date.parse(toRiskDay(to) + 'T00:00:00Z') - Date.parse(toRiskDay(from) + 'T00:00:00Z')) / DAY);
/** 旧记录只有 orderId / Acknowledged / Resolved：按订单来源、其他类型读取，不改写历史。已不在现行类型表里的旧类型同样按其他显示。 */
export function riskType(r: RiskRecord): RiskType { return r.type && RISK_TYPES.includes(r.type) ? r.type : 'other'; }
export function riskSource(state: MistState | null, r: RiskRecord): { kind: RiskSourceKind; id: string; label: string } | null {
  if (r.source) return r.source;
  if (!r.orderId) return null;
  const o = state?.orders.find(x => x.id === r.orderId);
  return { kind: 'order', id: r.orderId, label: o ? o.code + ' · ' + o.customer : r.orderId };
}
export function pendingEscalation(r: RiskRecord) { return (r.escalations || []).find(e => e.decision === 'pending'); }
export const RISK_ACTION_LABEL: Record<RiskRequestAction, string> = { close: '关闭', waive: '豁免', release: '带风险放行', authorize: '其他受控授权' };
export const RISK_ACTIONS: RiskRequestAction[] = ['close', 'waive', 'release', 'authorize'];
const RISK_LEVEL_LABEL: Record<RiskRecord['level'], string> = { critical: '严重', warning: '警告', info: '提示' };
const LEVEL_RANK: Record<RiskRecord['level'], number> = { critical: 0, warning: 1, info: 2 };
/** 高风险 = 严重。提示 / 警告为低风险，由处理人直接关闭。 */
export function isHighRisk(level: RiskRecord['level']) { return level === 'critical'; }
/** 新申请走统一审批；早期自由填写审批人的升级仍按原规则答复。 */
export function isReviewedEscalation(e: RiskEscalation) { return !!e.requesterId && Array.isArray(e.reviewerIds) && e.reviewerIds.length > 0; }
const RISK_SHANGHAI_DAY_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
/** 上海业务日（与平台业务日同口径；此处不反向引用平台模块）。 */
export function riskBusinessDay(instant: string | Date) { const parts = RISK_SHANGHAI_DAY_FORMAT.formatToParts(new Date(instant)); const get = (k: string) => parts.find(p => p.type === k)!.value; return get('year') + '-' + get('month') + '-' + get('day'); }
/** 当前等级：登记等级与来源预警的当前等级取更严重者（例如逾期从 20 天变为 31 天，警告升为严重），不能靠旧等级绕过审批。 */
export function riskEffectiveLevel(state: MistState | null, r: RiskRecord, day: string): RiskRecord['level'] {
  if (!r.signalKey || r.state === 'Resolved') return r.level;
  const live = riskSignals(state, day).find(s => s.key === r.signalKey);
  return live && LEVEL_RANK[live.level] < LEVEL_RANK[r.level] ? live.level : r.level;
}
/**
 * 来源记录的业务负责人：订单 / 发票 / 生产分支取所属订单负责人；客户取客户负责人；组织取所关联客户的负责人；
 * 供应商没有客户主线负责人。domain 指业务员处理该风险还需持有的现有岗位写权限（订单写 / 客户档案写）。
 */
export type RiskBusinessOwner = { owner: string; /** 负责人的稳定账号；旧资料或指派给他人时为空，不能按姓名认定本人。 */ ownerId: string; domain: 'orders' | 'customers' | null };
export function riskBusinessOwner(state: MistState | null, kind: RiskSourceKind, id: string): RiskBusinessOwner {
  const none = { owner: '', ownerId: '' };
  if (!state) return { ...none, domain: null };
  const of = (row?: { owner: string; ownerId?: string }) => row ? { owner: row.owner || '', ownerId: row.ownerId || '' } : none;
  const order = (orderId: string) => of(state.orders.find(o => o.id === orderId));
  const customer = (customerId: string) => of(state.customers.find(c => c.id === customerId));
  switch (kind) {
    case 'order': return { ...order(id), domain: 'orders' };
    case 'invoice': {
      const i = state.invoices.find(x => x.id === id);
      if (!i) return { ...none, domain: 'orders' };
      if (i.orderId) return { ...order(i.orderId), domain: 'orders' };
      if (i.devId) {
        const dev = (state.devs || []).find(d => d.id === i.devId);
        const resolved = dev?.ownerId || dev?.owner ? of(dev) : customer(mistInvoiceCustomerId(state, i) || '');
        return { ...resolved, domain: 'customers' };
      }
      if (i.sampleRequestId) {
        const req = (state.sampleRequests || []).find(r => r.id === i.sampleRequestId);
        if (req?.orderId) return { ...order(req.orderId), domain: 'orders' };
        if (req?.requesterId || req?.requester) return { owner: req.requester || '', ownerId: req.requesterId || '', domain: 'customers' };
      }
      const customerId = mistInvoiceCustomerId(state, i);
      return { ...(customerId ? customer(customerId) : none), domain: 'customers' };
    }
    case 'production': { const p = state.productions.find(x => x.id === id); return { ...(p ? order(p.orderId) : none), domain: 'orders' }; }
    case 'customer': return { ...customer(id), domain: 'customers' };
    case 'relation': { const r = (state.market?.relations || []).find(x => x.id === id); return { ...(r?.customerId ? customer(r.customerId) : none), domain: 'customers' }; }
    default: return { ...none, domain: null };
  }
}
/**
 * 业务员处理本人来源风险的判定（服务端与界面共用）：来源负责人须已绑定账号且就是当前账号，并持有对应现有写权限。
 * 只比对稳定账号，不比对显示姓名；负责人未绑定账号（旧资料、指派给他人）时明确拒绝，由持风险处理权限的同事办理。
 */
export function riskOwnRefusal(b: RiskBusinessOwner, actorId: string | undefined, rights: { orders: boolean; customers: boolean }): string | false {
  if (!b.domain) return '此来源没有客户或订单负责人，请交持风险处理权限的同事处理';
  if (!b.owner) return '来源记录未指定负责人，请交持风险处理权限的同事处理';
  if (!b.ownerId) return `来源负责人（${b.owner}）尚未绑定账号，无法确认是否为本人；请交持风险处理权限的同事处理，或由负责人本人重新确认订单 / 客户负责人`;
  if (!actorId || b.ownerId !== actorId) return `只有来源负责人（${b.owner}）本人或持风险处理权限的同事可以处理`;
  if (!(b.domain === 'orders' ? rights.orders : rights.customers)) return b.domain === 'orders' ? '需要订单写权限' : '需要客户档案写权限';
  return false;
}

/** 当前预警。day = 业务日（上海）。只读，不写入任何记录。 */
export function riskSignals(state: MistState | null, day: string): RiskSignal[] {
  if (!state) return [];
  const out: RiskSignal[] = [];
  const ordersById = new Map((state.orders || []).map(o => [o.id, o]));
  const customersById = new Map((state.customers || []).map(c => [c.id, c]));
  const devsById = new Map((state.devs || []).map(d => [d.id, d]));
  const invoiceCustomerId = (inv: MistState['invoices'][number]): string | undefined => {
    if (inv.customerId) return inv.customerId;
    if (inv.devId) return devsById.get(inv.devId)?.customerId || undefined;
    return ordersById.get(inv.orderId)?.customerId;
  };
  const invoiceCustomerName = (inv: MistState['invoices'][number]): string => {
    const id = invoiceCustomerId(inv);
    return (id && customersById.get(id)?.name) || inv.customer;
  };
  for (const i of state.invoices) {
    if (!isRecognizedMistInvoice(i) || !(i.open > 0) || !i.due || toRiskDay(i.due) >= day) continue;
    const late = days(i.due, day);
    out.push({ key: 'invoice-overdue:' + i.id, type: 'credit', level: late > 30 ? 'critical' : 'warning', title: `${invoiceCustomerName(i)} 应收逾期 ${late} 天`, basis: `${i.code} 到期 ${i.due}，未收 ${i.currency} ${i.open.toFixed(2)}（原币，未换算）。`, source: { kind: 'invoice', id: i.id, label: i.code + ' · ' + i.customer }, orderId: i.orderId, since: i.due });
  }
  // fin40：合规筛查到期未复查、或结论命中 / 待复核时进预警。
  for (const r of state.market?.relations || []) {
    if (r.status === 'archived') continue;
    const latest = new Map<string, NonNullable<typeof r.screenings>[number]>();
    for (const s of r.screenings || []) { const prev = latest.get(s.kind); if (!prev || s.screenedOn >= prev.screenedOn) latest.set(s.kind, s); }
    for (const s of latest.values()) {
      const label = ({ sanctions: '制裁名单', export_control: '出口管制', annual: '年度合规检查', other: '合规筛查' } as Record<string, string>)[s.kind];
      if (s.result !== 'clear') out.push({ key: `screening-${s.result}:${r.id}:${s.kind}`, type: 'compliance', level: s.result === 'hit' ? 'critical' : 'warning', title: `${r.name} ${label}${s.result === 'hit' ? '命中' : '待复核'}`, basis: `${s.screenedOn} 筛查：${s.basis}`, source: { kind: 'relation', id: r.id, label: r.name }, orderId: '', since: s.screenedOn });
      else if (s.nextReview <= day) out.push({ key: `screening-due:${r.id}:${s.kind}`, type: 'compliance', level: 'warning', title: `${r.name} ${label}到期复查`, basis: `上次 ${s.screenedOn} 筛查未命中，复查日 ${s.nextReview}。`, source: { kind: 'relation', id: r.id, label: r.name }, orderId: '', since: s.nextReview });
    }
  }
  for (const r of state.market?.relations || []) {
    if (!r.hold || r.status === 'archived') continue;
    out.push({ key: 'relation-hold:' + r.id, type: 'credit', level: 'warning', title: `${r.name} 往来已冻结`, basis: `冻结原因：${r.hold.reason}（${r.hold.actor} · ${riskBusinessDay(r.hold.at)}）。新报价、订单与采购会被拦截，已有业务需逐项确认。`, source: { kind: 'relation', id: r.id, label: r.name }, orderId: '', since: riskBusinessDay(r.hold.at) });
  }
  const supplierPurchaseStats = new Map<string, { open: number; received: number }>();
  for (const p of state.fulfillment?.purchases || []) {
    if (p.state === 'rejected' || p.state === 'cancelled') continue;
    let stat = supplierPurchaseStats.get(p.supplierId);
    if (!stat) { stat = { open: 0, received: 0 }; supplierPurchaseStats.set(p.supplierId, stat); }
    if (p.received < p.quantity) stat.open += 1;
    if (p.received > 0) stat.received += 1;
  }
  for (const s of state.market?.suppliers || []) {
    for (const c of s.certificates || []) {
      const left = days(day, c.validUntil);
      if (left < 0) out.push({ key: `cert-expired:${s.id}:${c.id}`, type: 'compliance', level: 'critical', title: `${s.name} · ${c.name} 已过期 ${-left} 天`, basis: `证书 ${c.number || '未填编号'}（${c.issuer || '未填发证机构'}）有效至 ${c.validUntil}。`, source: { kind: 'supplier', id: s.id, label: s.name }, orderId: '', since: c.validUntil });
      else if (left <= CERT_NEAR_DAYS) out.push({ key: `cert-expiring:${s.id}:${c.id}`, type: 'compliance', level: 'warning', title: `${s.name} · ${c.name} ${left} 天后到期`, basis: `证书 ${c.number || '未填编号'} 有效至 ${c.validUntil}，请供应商提供续期文件。`, source: { kind: 'supplier', id: s.id, label: s.name }, orderId: '', since: day });
    }
    const now = supplierStatusOn(s, day);
    const stat = supplierPurchaseStats.get(s.id);
    if (now !== 'active') {
      const open = stat?.open || 0;
      if (open) out.push({ key: `supplier-${now}:${s.id}`, type: 'compliance', level: now === 'blocked' ? 'critical' : 'warning', title: `${s.name} 已${now === 'blocked' ? '停用' : '暂停'}，仍有 ${open} 张在途采购`, basis: `${s.blockReason || '未填原因'}${s.statusFrom ? `（${s.statusFrom} 起）` : ''}。在途采购需逐张确认继续或转厂。`, source: { kind: 'supplier', id: s.id, label: s.name }, orderId: '', since: s.statusFrom || day });
    }
    // M14：合作中却没有任何认证记录时，认证到期规则永远无从触发；未登记本身必须可见。服务商不做货物 / 加工采购，不适用。
    else if (!isServiceSupplier(s) && !(s.certificates || []).length) {
      const open = stat?.open || 0, received = stat?.received || 0;
      out.push({ key: 'cert-missing:' + s.id, type: 'compliance', level: open || received ? 'warning' : 'info', title: `${s.name} 未登记任何认证`, basis: open || received ? `合作中，未登记任何资质 / 认证；在手采购 ${open} 张、已收货合同 ${received} 张。请索取并登记认证后再继续下单。` : '合作中，未登记任何资质 / 认证；当前没有在手采购与收货，下单前请先登记。', source: { kind: 'supplier', id: s.id, label: s.name }, orderId: '', since: day });
    }
  }
  for (const p of state.productions) {
    if (p.closed) continue;
    const order = ordersById.get(p.orderId), label = p.code + ' · ' + (order?.code || p.order);
    if (p.risk?.startsWith('QC 不通过')) { out.push({ key: 'qc-nok:' + p.id, type: 'quality', level: 'critical', title: `${p.name} QC 不通过`, basis: p.risk, source: { kind: 'production', id: p.id, label }, orderId: p.orderId, since: day }); continue; }
    if (p.col === 'done') continue;
    const note: RiskSignal | null = p.risk?.trim() ? { key: 'production-risk:' + p.id, type: 'delivery', level: 'info', title: `${p.name} 生产风险说明`, basis: `${p.factory} · 交期 ${p.due} · ${p.risk}`, source: { kind: 'production', id: p.id, label }, orderId: p.orderId, since: day } : null;
    if (!isCalendarDay(p.due)) {
      // 交期不是有效日期时不能静默当作未逾期：交期预警无法计算，须明确提示去生产分支更正。
      out.push({ key: 'production-due-invalid:' + p.id, type: 'delivery', level: 'warning', title: `${p.name} 交期无法核对`, basis: `${p.factory} · 交期「${p.due || '未填写'}」不是有效日期（YYYY-MM-DD），无法判断是否逾期；请在生产分支更正交期。`, source: { kind: 'production', id: p.id, label }, orderId: p.orderId, since: day });
      if (note) out.push(note);
      continue;
    }
    const late = days(p.due, day);
    if (late > 0) {
      const progressText = Number.isFinite(p.pct) ? (p.pct >= 100 ? `进度已达 ${p.pct}%，待尾检/待完工确认` : `进度 ${p.pct}%`) : '进度未记录';
      out.push({ key: 'production-late:' + p.id, type: 'delivery', level: late > 7 ? 'critical' : 'warning', title: `${p.name} 超过工厂交期 ${late} 天`, basis: `${p.factory} · 交期 ${p.due} · ${progressText}${p.risk ? ' · ' + p.risk : ''}`, source: { kind: 'production', id: p.id, label }, orderId: p.orderId, since: p.due });
    }
    else if (note) out.push(note);
  }
  // 客户授信超限：只比同币种、已确认（不含待财务确认 / 已驳回 / 已作废）的应收余额，跨币种不换算；额度为 0 表示未授信。
  {
    const safeMinor = (value: unknown): bigint | null => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      try { return BigInt(mistMoneyMinor(value)); } catch { return null; }
    };
    const fmtMinor = (minor: bigint) => `${minor / BigInt(100)}.${(minor % BigInt(100)).toString().padStart(2, '0')}`;
    const currencyOf = new Map(state.customers.map(c => [c.id, c.currency])), exposure = new Map<string, { cents: bigint; count: number }>();
    for (const i of state.invoices) {
      if (!isRecognizedMistInvoice(i) || !(i.open > 0)) continue;
      const customerId = invoiceCustomerId(i);
      if (!customerId || currencyOf.get(customerId) !== i.currency) continue;
      const openMinor = safeMinor(i.open);
      if (openMinor === null) continue;
      const row = exposure.get(customerId) || { cents: BigInt(0), count: 0 };
      row.cents += openMinor; row.count += 1; exposure.set(customerId, row);
    }
    for (const c of state.customers) {
      const limit = safeMinor(c.creditLimit), open = exposure.get(c.id);
      if (limit === null || !(limit > BigInt(0)) || !open || open.cents <= limit) continue;
      out.push({ key: 'credit-over:' + c.id, type: 'credit', level: 'warning', title: `${c.name} 应收超出授信额度`, basis: `已确认应收 ${c.currency} ${fmtMinor(open.cents)}（${open.count} 张票据），授信额度 ${c.currency} ${fmtMinor(limit)}，超出 ${fmtMinor(open.cents - limit)}；只计同币种已确认应收，未换算。`, source: { kind: 'customer', id: c.id, label: c.name }, orderId: '', since: day });
    }
  }
  // 委外超耗：与采购详情、结算复核同一口径（fabricStageBalance）。已带入待复核 / 已确认结算的超耗争议由财务在结算复核逐笔决策，这里不再重复报警。
  const overLossDisputedPurchaseIds = new Set<string>();
  for (const x of state.payables?.settlements || []) {
    if ((x.state === 'pending' || x.state === 'confirmed') && (x.disputes || []).some(d => d.overLoss)) {
      overLossDisputedPurchaseIds.add(x.purchaseId);
    }
  }
  for (const po of state.fulfillment?.purchases || []) {
    if (!isFabricProcessing(po) || po.state === 'rejected' || po.state === 'cancelled') continue;
    if (overLossDisputedPurchaseIds.has(po.id)) continue;
    const b = fabricStageBalance(state, po.id);
    if (!b?.lossCost || !(b.lossCost.overAmount > 0)) continue;
    out.push({ key: 'over-loss:' + po.id, type: 'quality', level: 'warning', title: `${po.code} 加工损耗 ${b.lossPercent}% 超出约定 ${b.agreedLossPercent}%`, basis: `超出 ${b.lossCost.overQuantity} ${b.unit}，建议扣款 ${b.lossCost.currency} ${b.lossCost.overAmount.toFixed(2)}；尚未带入任何结算，提交结算时须带出超耗争议由财务逐笔决策。`, source: { kind: 'supplier', id: po.supplierId, label: po.supplier }, orderId: po.orderId, since: day });
  }
  // 样品逾期未还：借出时登记的预计归还日已过且仍有未还量；只有订单来源的样品能登记为订单风险。
  const samplesById = new Map((state.fulfillment?.samples || []).map(s => [s.id, s]));
  const returnedByLoanId = new Map<string, number>();
  for (const m of state.fulfillment?.sampleMovements || []) {
    if (m.kind === 'return' && m.loanId) {
      addToMapRounded(returnedByLoanId, m.loanId, m.quantity, 4);
    }
  }
  for (const m of state.fulfillment?.sampleMovements || []) {
    if (m.kind !== 'lend' || !isCalendarDay(m.expectedReturn) || m.expectedReturn >= day) continue;
    const left = r4(m.quantity - mapNumber(returnedByLoanId, m.id));
    if (!(left > 0)) continue;
    const sample = samplesById.get(m.sampleId), src = sample?.source;
    if (!sample || !src || src.kind !== 'orderLine') continue;
    const order = ordersById.get(src.orderId);
    if (!order) continue;
    out.push({ key: 'sample-overdue:' + m.id, type: 'other', level: 'warning', title: `${sample.name} 样品逾期未还 ${days(m.expectedReturn, day)} 天`, basis: `${riskBusinessDay(m.at)} 借出 ${m.quantity} ${sample.unit} 给 ${m.person}，预计归还日 ${m.expectedReturn}，仍有 ${left} ${sample.unit} 未还。`, source: { kind: 'order', id: order.id, label: order.code + ' · ' + order.customer }, orderId: order.id, since: m.expectedReturn });
  }
  // 客诉已登记但尚无任何处置：客户问题已成立而我方未给出折让 / 退货退款 / 换货补发 / 返修方案。
  for (const claim of state.platform?.claims || []) {
    if (claim.state !== 'Registered' || claim.dispositions.length) continue;
    const order = ordersById.get(claim.orderId);
    if (!order) continue;
    const problem = claim.problem.length > 200 ? claim.problem.slice(0, 200) + '…' : claim.problem, since = riskBusinessDay(claim.createdAt);
    out.push({ key: 'claim-unhandled:' + claim.id, type: 'other', level: 'warning', title: `${claim.code} 客诉已登记但尚无处置`, basis: `${since} 登记：${problem}。尚未形成任何处置方案。`, source: { kind: 'order', id: order.id, label: order.code + ' · ' + order.customer }, orderId: order.id, since });
  }
  // 多交期订单条目交期预警：对未履约完成、未取消/作废的订单，检查所有未结案且尚未全部离港出清的条目。
  // 仅当存在独立设定交期（line.due）的未出清条目时启用，按最早未出清有效交期判定临近/逾期，避免“表头交期未到但早交期明细已逾期”漏报；
  // 既有订单无 line.due 时 100% 保留原有行为。
  {
    const departedByLine = new Map<string, number>();
    for (const shipment of state.fulfillment?.shipments || []) {
      if (shipment.state !== 'departed') continue;
      for (const sl of shipment.lines || []) {
        if (!sl.lineId || typeof sl.quantity !== 'number' || !Number.isFinite(sl.quantity)) continue;
        addToMapRounded(departedByLine, sl.lineId, sl.quantity, 4);
      }
    }
    const linesByOrder = new Map<string, MistState['orderLines']>();
    for (const line of state.orderLines || []) {
      const bucket = linesByOrder.get(line.orderId) || [];
      bucket.push(line);
      linesByOrder.set(line.orderId, bucket);
    }
    for (const order of state.orders || []) {
      if (ORDER_DONE_OR_CLOSED_STATES.has(order.state)) continue;
      const govStatus = order.governance?.status;
      if (govStatus === 'cancelled' || govStatus === 'void') continue;
      const orderLines = linesByOrder.get(order.id) || [];
      if (!orderLines.length) continue;
      const openLines: Array<{ line: MistState['orderLines'][number]; ownDue: string; effectiveDue: string; remaining: number }> = [];
      let hasOwnDue = false;
      for (const line of orderLines) {
        const closed = (line as { closure?: { status?: string } }).closure?.status === 'closed';
        if (closed) continue;
        const departed = mapNumber(departedByLine, line.id);
        const remaining = r4(line.qty - departed);
        if (!(remaining > 0)) continue;
        const rawDue = (line as { due?: unknown }).due;
        const ownDue = typeof rawDue === 'string' && isCalendarDay(rawDue.trim()) ? rawDue.trim() : '';
        if (ownDue) hasOwnDue = true;
        const effectiveDue = ownDue || (isCalendarDay(order.due) ? order.due : '');
        if (!effectiveDue) continue;
        openLines.push({ line, ownDue, effectiveDue, remaining });
      }
      if (!hasOwnDue || !openLines.length) continue;
      let earliestDue = openLines[0].effectiveDue;
      for (const item of openLines) {
        if (item.effectiveDue < earliestDue) earliestDue = item.effectiveDue;
      }
      const left = days(day, earliestDue);
      if (left > ORDER_DUE_NEAR_DAYS) continue;
      const earliestItems = openLines.filter(item => item.effectiveDue === earliestDue);
      const formatItem = ({ line, remaining }: typeof earliestItems[number]) =>
        `${line.style ? `${line.style} · ` : ''}${line.name}（未离港 ${remaining}/${line.qty} ${line.unit}）`;
      const listed = earliestItems.slice(0, 3).map(formatItem).join('、') + (earliestItems.length > 3 ? ` 等 ${earliestItems.length} 条` : '');
      const headerDiff = order.due && earliestDue !== order.due ? `（表头交期 ${order.due}）` : '';
      const source = { kind: 'order' as const, id: order.id, label: `${order.code} · ${order.customer}` };
      if (left < 0) {
        const late = -left;
        out.push({
          key: 'order-line-due-overdue:' + order.id,
          type: 'delivery',
          level: late > 7 ? 'critical' : 'warning',
          title: `${order.code} 订单条目交期逾期 ${late} 天`,
          basis: `条目 ${listed} 有效交期 ${earliestDue}${headerDiff}，已逾期 ${late} 天且尚未全部离港出清。`,
          source,
          orderId: order.id,
          since: earliestDue,
        });
      } else {
        out.push({
          key: 'order-line-due-near:' + order.id,
          type: 'delivery',
          level: 'warning',
          title: left === 0 ? `${order.code} 订单条目今日到期` : `${order.code} 订单条目距交期 ${left} 天`,
          basis: `条目 ${listed} 有效交期 ${earliestDue}${headerDiff}，${left === 0 ? '今日到期' : `距交期 ${left} 天`}且尚未全部离港出清。`,
          source,
          orderId: order.id,
          since: day,
        });
      }
    }
  }
  // 出口退税申报后发生售后实物退货：未撤回的退税申报对应出运若存在申报后新增的实物退货或未扣减退货，发出严重合规预警。
  {
    const shipmentsById = new Map((state.fulfillment?.shipments || []).map(s => [s.id, s]));
    const customsById = new Map((state.fulfillment?.customs || []).map(c => [c.id, c]));
    const purchasesById = new Map((state.fulfillment?.purchases || []).map(p => [p.id, p]));
    const billsById = new Map((state.payables?.bills || []).map(b => [b.id, b]));
    const returnReceipts = (state.fulfillment as (typeof state.fulfillment & { returnReceipts?: Array<{ id: string; createdAt?: string }> }) | undefined)?.returnReceipts || [];
    const returnReceiptsById = new Map(returnReceipts.map(r => [r.id, r]));
    const claimsById = new Map((state.platform?.claims || []).map(c => [c.id, c]));
    for (const rc of state.exportRebate?.claims || []) {
      if (rc.state === 'withdrawn') continue;
      const shipmentId = rc.shipmentId || (rc.customsId ? customsById.get(rc.customsId)?.shipmentId : '') || '';
      if (!shipmentId) continue;
      const retInfo = shipmentPhysicalReturnQty(state, shipmentId);
      if (!(retInfo.returned > 0) && !retInfo.unattributed) continue;
      const shipment = shipmentsById.get(shipmentId);
      const hasFiledReturnBaseline = (rc.lines || []).some(l => typeof l.returnedQuantity === 'number' && l.returnedQuantity > 0)
        || (rc.billAllocations || []).some(a => typeof a.returnedQuantity === 'number' && a.returnedQuantity > 0);
      let affectedAfterFiling = !hasFiledReturnBaseline || retInfo.unattributed;
      if (!affectedAfterFiling && shipment) {
        const allocations = rc.billAllocations?.length ? rc.billAllocations : rc.lines;
        for (const alloc of allocations || []) {
          if (typeof alloc.allocatedQuantity !== 'number' || !Number.isFinite(alloc.allocatedQuantity) || !(alloc.allocatedQuantity > 0)) continue;
          const bill = billsById.get(alloc.billId);
          if (!bill) continue;
          const coveredLineIds = [...new Set(
            (bill.lines || [])
              .map(bl => purchasesById.get(bl.purchaseId)?.lineId)
              .filter((lid): lid is string => Boolean(lid) && shipment.lines.some(sl => sl.lineId === lid)),
          )];
          if (!coveredLineIds.length) continue;
          const currentNet = r4(coveredLineIds.reduce((sum, lid) => sum + netShipmentLineQty(state, shipment, lid), 0));
          if (currentNet + 1e-6 < alloc.allocatedQuantity) {
            affectedAfterFiling = true;
            break;
          }
        }
      }
      if (!affectedAfterFiling && rc.createdAt) {
        for (const goods of state.platform?.claimGoods || []) {
          if (goods.source?.shipmentId !== shipmentId) continue;
          const claim = claimsById.get(goods.claimId);
          if (claim?.state === 'Cancelled') continue;
          const disp = claim?.dispositions.find(d => d.id === goods.dispositionId);
          if (disp && (disp.state === 'Cancelled' || disp.state === 'rejected')) continue;
          const isExportReturn = disp ? (disp.kind === 'ReturnRefund' || disp.kind === 'Replace') : goods.destination !== 'Repair';
          if (!isExportReturn) continue;
          const receiptAt = goods.returnReceiptId ? returnReceiptsById.get(goods.returnReceiptId)?.createdAt : '';
          const returnAt = receiptAt || disp?.decidedAt || '';
          if (returnAt && returnAt > rc.createdAt) {
            affectedAfterFiling = true;
            break;
          }
        }
      }
      if (!affectedAfterFiling) continue;
      const anchorOrder = (rc.orderIds || []).map(id => ordersById.get(id)).find(Boolean)
        || (shipment?.lines || []).map(l => ordersById.get(l.orderId)).find(Boolean);
      if (!anchorOrder) continue;
      out.push({
        key: 'rebate-post-return:' + rc.id,
        type: 'compliance',
        level: 'critical',
        title: `出口退税 ${rc.code} 关联出运已发生售后退货`,
        basis: `出运 ${rc.shipmentCode || shipment?.code || shipmentId} 存在售后实物退货（累计退货 ${retInfo.returned}${retInfo.unattributed ? '，含未归属明细' : ''}），可能影响已申报退税 ${rc.code}，请财务核对并撤回或更正退税申报。`,
        source: { kind: 'order', id: anchorOrder.id, label: `${anchorOrder.code} · ${anchorOrder.customer}` },
        orderId: anchorOrder.id,
        since: rc.filedAt || day,
      });
    }
  }
  out.push(...letterOfCreditSignals(state, day));
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level] || a.since.localeCompare(b.since));
}

/** 信用证临期窗口（天），与信用证台账的条款提示同一口径。 */
const LC_NEAR_DAYS = 7;
const lcMoney = (minor: number) => (minor / 100).toFixed(2);
/**
 * 信用证（单证）类预警：只从已登记来证、交单记录与核销记录推出，不代替银行审单。
 * - 已过有效期 / 距有效期 ≤ 7 天；已实际出运但未登记交单，交单截止已过 / ≤ 7 天；交单存在不符点；
 * - 合同约定信用证付款、已有核销到账，却没有任何未注销来证覆盖该订单：效期、交单期与不符点因此无监控。
 * 来源统一挂订单（来证必对应订单），处理回到原记录：登记来证、登记交单或按不符点处理。
 */
function letterOfCreditSignals(state: MistState, day: string): RiskSignal[] {
  const out: RiskSignal[] = [];
  const orders = new Map(state.orders.map(o => [o.id, o]));
  const lcs = readLetterOfCredits(state);
  const anchor = (orderIds: string[]) => {
    const order = orderIds.map(id => orders.get(id)).find(Boolean);
    return order ? { source: { kind: 'order' as const, id: order.id, label: `${order.code} · ${order.customer}` }, orderId: order.id } : null;
  };
  for (const lc of lcs) {
    if (lc.cancelled) continue;
    const at = anchor(lc.orderIds);
    if (!at) continue; // 来证对应订单不在可见范围：不生成回不到原记录的预警
    const status = lcStatus(lc, day), available = `${lcMoney(lcAvailableMinor(lc))} ${lc.currency}`;
    if (status === 'expired') out.push({ key: `lc-expired:${lc.id}`, type: 'compliance', level: 'critical', title: `信用证 ${lc.lcNo} 已过有效期`, basis: `有效期 ${lc.expiryDate}，未用余额 ${available}；过期后不能按本证交单收款，请确认是否已改证或另行收款。`, ...at, since: lc.expiryDate });
    else if (status === 'active') {
      const left = days(day, lc.expiryDate);
      if (left <= LC_NEAR_DAYS) out.push({ key: `lc-expiring:${lc.id}`, type: 'compliance', level: 'warning', title: `信用证 ${lc.lcNo} 距有效期 ${left} 天`, basis: `有效期 ${lc.expiryDate}，可用余额 ${available}；请确认能否在有效期内完成交单。`, ...at, since: day });
      for (const shipment of state.fulfillment?.shipments || []) {
        if (lcPresentationSourceProblem(lc, shipment, lcs)) continue;
        const shippedOn = shipment.departedAt ? riskBusinessDay(shipment.departedAt) : '';
        if (!shippedOn) continue;
        const deadline = lcPresentationDeadline(lc, shippedOn), leftDays = days(day, deadline);
        const basis = `按实际出运 ${shippedOn} 推算交单截止 ${deadline}（装运后 ${lc.presentationDays} 天，且不晚于有效期 ${lc.expiryDate}）；该批次尚未登记交单。`;
        if (leftDays < 0) out.push({ key: `lc-presentation-overdue:${lc.id}:${shipment.id}`, type: 'compliance', level: 'critical', title: `信用证 ${lc.lcNo} · ${shipment.code} 交单逾期 ${-leftDays} 天`, basis, ...at, since: deadline });
        else if (leftDays <= LC_NEAR_DAYS) out.push({ key: `lc-presentation-due:${lc.id}:${shipment.id}`, type: 'compliance', level: 'warning', title: `信用证 ${lc.lcNo} · ${shipment.code} 距交单截止 ${leftDays} 天`, basis, ...at, since: day });
      }
    }
    for (const p of lc.presentations) {
      if (p.result !== 'discrepant') continue;
      out.push({ key: `lc-discrepant:${lc.id}:${p.id}`, type: 'compliance', level: 'warning', title: `信用证 ${lc.lcNo} 第 ${p.no} 次交单存在不符点`, basis: `${p.shipmentCode} · 交单 ${p.presentedAt} · ${p.amount.toFixed(2)} ${lc.currency}；不符点：${p.discrepancies || '未填写'}${p.autoDiscrepancies.length ? `；系统识别：${p.autoDiscrepancies.join('；')}` : ''}。等待申请人接受、更正重交或改为托收。`, ...at, since: p.resultAt || p.presentedAt });
    }
  }
  // 合同约定信用证付款、已有核销到账，却没有任何未注销（或曾实际承付后注销结清）来证覆盖。
  const covered = new Set<string>();
  for (const lc of lcs) if (!lc.cancelled || lc.presentations.some(p => p.result === 'honoured')) for (const id of lc.orderIds) covered.add(id);
  for (const partial of state.partialLettersOfCredit || []) if (!partial.cancelled) for (const id of partial.orderIds) covered.add(id);
  const received = new Map<string, { orderId: string; amount: number; currency: string; invoices: Set<string>; since: string }>();
  const invoicesById = new Map((state.invoices || []).map(i => [i.id, i]));
  const receiptsById = new Map((state.receipts || []).map(r => [r.id, r]));
  for (const a of state.allocations) {
    const invoice = invoicesById.get(a.invoiceId);
    if (!invoice || !isRecognizedMistInvoice(invoice) || !invoice.orderId) continue;
    // 核销金额按发票币种记；同一订单不同币种的发票分开累计，不混算。
    const key = `${invoice.orderId}|${invoice.currency}`;
    const row = received.get(key) || { orderId: invoice.orderId, amount: 0, currency: invoice.currency, invoices: new Set<string>(), since: '' };
    row.amount += a.amount; row.invoices.add(invoice.code);
    const receiptDay = receiptsById.get(a.receiptId)?.date || '';
    if (receiptDay && (!row.since || receiptDay < row.since)) row.since = receiptDay;
    received.set(key, row);
  }
  for (const row of received.values()) {
    const order = orders.get(row.orderId);
    if (!order || order.governance?.contract?.paymentMethod !== 'LC' || covered.has(order.id) || !(row.amount > 0)) continue;
    out.push({ key: `lc-unregistered-received:${order.id}:${row.currency}`, type: 'compliance', level: 'warning', title: `${order.code} 已收款但未登记信用证`, basis: `合同约定信用证付款，已核销到账 ${row.amount.toFixed(2)} ${row.currency}（发票 ${[...row.invoices].join('、')}），系统内没有对应来证；效期、交单期与不符点无监控，请按来证补登信用证并登记交单与到账关联。`, source: { kind: 'order', id: order.id, label: `${order.code} · ${order.customer}` }, orderId: order.id, since: row.since || day });
  }
  return out;
}

function fail(message: string, code = 'VALIDATION'): never { throw new MistCommandError(code, message); }
function text(v: unknown, label: string, required = true, max = 4000) { if (typeof v !== 'string' || v.length > max || (required && !v.trim())) fail(label + '未填写或格式无效'); return (v as string).trim(); }
function optionalDay(v: unknown, label: string) { if (v === undefined || v === '') return ''; const s = text(v, label); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !isCalendarDay(s)) fail(label + '无效'); return s; }
function find(rows: RiskRecord[], id: string) { const r = rows.find(x => x.id === id); if (!r) fail('风险不存在', 'NOT_FOUND'); return r!; }
/** 处理权（前后端同口径）：持风险写权限者（主管、财务等）不限来源；其他账号只能处理来源为本人客户 / 订单、且持有对应现有写权限的风险。 */
export type RiskHandleAccess = { all?: boolean; orders?: boolean; customers?: boolean };
function standaloneCustomerInvoiceContext(root: MistState | null, kind: RiskSourceKind | undefined, id: string | undefined) {
  const standaloneInvoice = kind === 'invoice' && id && root ? (root.invoices || []).find(x => x.id === id) : undefined;
  const standaloneSampleOrderId = standaloneInvoice?.sampleRequestId && root
    ? (root.sampleRequests || []).find(r => r.id === standaloneInvoice.sampleRequestId)?.orderId
    : undefined;
  const isStandaloneCustomerInvoice = Boolean(standaloneInvoice && !standaloneInvoice.orderId && !standaloneInvoice.devId && !standaloneSampleOrderId);
  const standaloneCustomer = isStandaloneCustomerInvoice && root
    ? (() => {
        const cid = mistInvoiceCustomerId(root, standaloneInvoice!);
        return cid ? (root.customers || []).find(x => x.id === cid) : undefined;
      })()
    : undefined;
  return { standaloneInvoice, isStandaloneCustomerInvoice, standaloneCustomer };
}
function handleRefusal(root: MistState, c: MistContext, kind: RiskSourceKind, id: string): string | false {
  const a = c.authority?.risk; if (!a) return '当前账号没有风险处理权限'; if (a.all) return false;
  const { standaloneInvoice, isStandaloneCustomerInvoice, standaloneCustomer } = standaloneCustomerInvoiceContext(root, kind, id);
  if (isStandaloneCustomerInvoice && standaloneInvoice?.sampleRequestId && standaloneCustomer?.ownerId) {
    return riskOwnRefusal({ domain: 'customers', ownerId: standaloneCustomer.ownerId, owner: standaloneCustomer.owner || '' }, c.actorId, a);
  }
  return riskOwnRefusal(riskBusinessOwner(root, kind, id), c.actorId, a);
}
export function riskHandleBlocker(root: MistState | null, row: RiskRecord, actorId: string | undefined, access: RiskHandleAccess | undefined): string | false {
  const src = riskSource(root, row);
  const why = !src ? '风险来源未记录' : !access ? '当前账号没有风险处理权限' : access.all ? false : riskOwnRefusal(riskBusinessOwner(root, src.kind, src.id), actorId, { orders: Boolean(access.orders), customers: Boolean(access.customers) });
  const { standaloneInvoice, isStandaloneCustomerInvoice, standaloneCustomer } = standaloneCustomerInvoiceContext(root, src?.kind, src?.id);
  if (!why) {
    // 已闭环的收费索样单保留历史申请人，但客户与风险均已移交他人后，原申请人不能再凭历史 requesterId 操作。
    if (!access?.all && isStandaloneCustomerInvoice && standaloneInvoice?.sampleRequestId
      && row.ownerId && actorId && row.ownerId !== actorId
      && standaloneCustomer?.ownerId && standaloneCustomer.ownerId !== actorId) {
      return `只有来源负责人（${standaloneCustomer.owner}）本人或持风险处理权限的同事可以处理`;
    }
    return false;
  }
  // 已闭环收费索样单保留历史 requesterId；交接后其未结样品费发票的逾期风险已移交新客户负责人时，
  // 若当前账号同时是风险现负责人、发票所属客户现负责人且持有客户写权限，则允许处理/撤回。
  if (Boolean(row.ownerId && actorId && row.ownerId === actorId) && isStandaloneCustomerInvoice
    && Boolean(access?.customers) && standaloneCustomer?.ownerId && standaloneCustomer.ownerId === actorId) {
    return false;
  }
  return why;
}
function assertHandle(root: MistState, c: MistContext, row: RiskRecord) {
  const blocker = riskHandleBlocker(root, row, c.actorId, c.authority?.risk);
  if (!blocker) return;
  fail('只能处理本人负责的客户或订单上的风险；其他风险由其负责人或持风险处理权限的同事办理。' + blocker, 'FORBIDDEN');
}
function emit(root: MistState, c: MistContext, id: string, message: string) { root.events.unshift({ id: c.id(), entityType: 'risk', entityId: id, at: c.now, actor: c.actorName, text: message, fileIds: [] }); }
function sourceOf(root: MistState, kind: RiskSourceKind, id: string): { label: string; orderId: string } {
  const miss = (l: string): never => fail(l + '不存在', 'NOT_FOUND');
  switch (kind) {
    case 'order': { const o = root.orders.find(x => x.id === id) || miss('来源订单'); return { label: o.code + ' · ' + o.customer, orderId: o.id }; }
    case 'invoice': { const i = root.invoices.find(x => x.id === id) || miss('来源发票'); return { label: i.code + ' · ' + i.customer, orderId: i.orderId }; }
    case 'customer': { const x = root.customers.find(c => c.id === id) || miss('来源客户'); return { label: x.name, orderId: '' }; }
    case 'supplier': { const x = (root.market?.suppliers || []).find(s => s.id === id) || miss('来源供应商'); return { label: x.name, orderId: '' }; }
    case 'relation': { const x = (root.market?.relations || []).find(s => s.id === id) || miss('来源组织'); return { label: x.name, orderId: '' }; }
    case 'production': { const p = root.productions.find(x => x.id === id) || miss('来源生产分支'); const o = root.orders.find(x => x.id === p.orderId); return { label: p.code + ' · ' + (o?.code || p.order), orderId: p.orderId }; }
  }
  return fail('来源类型无效');
}
const LABEL: Record<RiskState, string> = { Open: '新发现', Acknowledged: '已接手', InProgress: '处理中', Escalated: '已升级', Resolved: '已关闭' };
export const RISK_STATE_LABEL = LABEL;

export type RiskCommand =
  | { type: 'platform.risk.save'; payload: { orderId?: string; title: string; level: RiskRecord['level']; basis: string; owner: string; type?: RiskType; source?: { kind: RiskSourceKind; id: string }; signalKey?: string } }
  | { type: 'platform.risk.transition'; payload: { id: string; state: 'Acknowledged' | 'Resolved'; resolution: string } }
  | { type: 'platform.risk.plan'; payload: { id: string; plan: string; planDue?: string } }
  | { type: 'platform.risk.escalate'; payload: { id: string; action: RiskRequestAction; reason: string } }
  | { type: 'platform.risk.withdraw'; payload: { id: string; escalationId: string; reason?: string } }
  | { type: 'platform.risk.decide'; payload: { id: string; escalationId: string; decision: 'approved' | 'rejected'; note: string } };

/**
 * 入口门槛：答复与统一审批中心同一门槛（RISK_REVIEW_PERMISSION），命令内再只认冻结且此刻仍有效的部门主管、不能自审；
 * 本人在审批页办理、或确认 Agent 提议后经命令办理，校验完全一致。
 * 其余命令以风险读权限进入，再在命令内按来源负责人与服务端重建的岗位权限核验处理权。
 */
export const RISK_REVIEW_PERMISSION = 'risk:write';
export function riskCommandPermission(command: RiskCommand) { return command.type === 'platform.risk.decide' ? RISK_REVIEW_PERMISSION : 'risk:read'; }

/** 统一审批：只给提交时冻结的申请快照；撤回的申请不再出现。 */
export function getRiskReviews(root: MistState): MistReviewTask[] {
  return (root.platform?.risks || []).flatMap(r => (r.escalations || []).filter(e => isReviewedEscalation(e) && e.decision !== 'withdrawn').map(e => ({
    id: 'risk:' + e.id, kind: 'risk' as const, entityId: e.id, title: `风险${RISK_ACTION_LABEL[e.action || 'authorize']}审批 · ${r.title}`,
    requesterId: e.requesterId!, reviewerIds: [...e.reviewerIds!], status: e.decision as 'pending' | 'approved' | 'rejected', submittedAt: e.requestedAt, decision: reviewDecision(e.decidedBy, e.decidedAt, e.decisionNote),
    requiredPermission: RISK_REVIEW_PERMISSION, target: { view: 'risks', id: r.id }, details: (e.snapshot || []).map(d => ({ ...d })),
  })));
}

export function applyRiskCommand(root: MistState, risks: RiskRecord[], command: RiskCommand, c: MistContext): { id: string } {
  if (!command || typeof command.type !== 'string' || !command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) fail('请求参数格式无效');
  const v: any = command.payload;
  switch (command.type) {
    case 'platform.risk.save': {
      const level = ['info', 'warning', 'critical'].includes(v.level) ? v.level : fail('风险级别无效');
      const type: RiskType = v.type === undefined ? 'other' : RISK_TYPES.includes(v.type) ? v.type : fail('风险类型无效');
      let src: RiskRecord['source'], orderId = '';
      if (v.source) { if (!RISK_SOURCE_KINDS.includes(v.source.kind)) fail('来源类型无效'); const s = sourceOf(root, v.source.kind, text(v.source.id, '来源')); src = { kind: v.source.kind, id: v.source.id, label: s.label }; orderId = s.orderId; }
      else { if (!v.orderId) fail('请选择风险来源记录'); sourceOf(root, 'order', text(v.orderId, '来源订单')); orderId = v.orderId; }
      const kind: RiskSourceKind = src ? src.kind : 'order', sourceId = src ? src.id : orderId;
      const why = handleRefusal(root, c, kind, sourceId);
      if (why) fail('只能登记本人负责的客户或订单上的风险；其他来源请交其负责人或持风险处理权限的同事登记。' + why, 'FORBIDDEN');
      const owner = text(v.owner, '负责人', true, 100);
      if (!c.authority?.risk?.all && owner !== c.actorName) fail('登记本人客户或订单的风险时，负责人须为本人；需要交给他人请由主管转交', 'FORBIDDEN');
      const signalKey = v.signalKey === undefined ? undefined : text(v.signalKey, '预警标识', true, 200);
      if (signalKey) { const dup = risks.find(r => r.signalKey === signalKey && r.state !== 'Resolved'); if (dup) fail(`这条预警已登记为「${dup.title}」（${LABEL[dup.state]}），请在原风险继续处理`, 'CONFLICT'); }
      if (signalKey) {
        // 预警仍存在时，以服务端当前推导为准：来源必须一致，等级不能低于预警等级（防止把严重预警登记成低风险绕过审批）。
        const live = riskSignals(root, riskBusinessDay(c.now)).find(x => x.key === signalKey);
        if (live && (live.source.kind !== kind || live.source.id !== sourceId)) fail('预警来源与登记来源不一致，请从预警重新登记', 'CONFLICT');
        if (live && LEVEL_RANK[level as RiskRecord['level']] > LEVEL_RANK[live.level]) fail(`风险等级不能低于预警等级（${RISK_LEVEL_LABEL[live.level]}）`);
      }
      if (risks.length >= 5000) fail('风险记录已达上限（5000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      const row: RiskRecord = { id: c.id(), orderId, title: text(v.title, '风险标题', true, 200), basis: text(v.basis, '风险依据'), owner, ownerId: owner === c.actorName ? c.actorId : undefined, level, state: 'Open', resolution: '', createdAt: c.now, type, source: src, signalKey, createdBy: c.actorName, escalations: [], updatedAt: c.now };
      risks.unshift(row); emit(root, c, row.id, `登记风险 ${row.title} · 负责人 ${row.owner}`); return { id: row.id };
    }
    case 'platform.risk.transition': {
      const row = find(risks, v.id);
      if (!['Acknowledged', 'Resolved'].includes(v.state)) fail('状态无效');
      if (row.state === 'Resolved') fail('风险已关闭', 'CONFLICT');
      assertHandle(root, c, row);
      if (v.state === 'Acknowledged') {
        if (row.state !== 'Open') fail('风险已被接手', 'CONFLICT');
        const note = text(v.resolution, '接手说明', false);
        row.state = 'Acknowledged'; row.acknowledgedAt = c.now; row.ownerId = c.actorId; if (row.owner !== c.actorName) { emit(root, c, row.id, `负责人由 ${row.owner} 变更为 ${c.actorName}`); row.owner = c.actorName; }
        row.updatedAt = c.now; emit(root, c, row.id, '接手风险' + (note ? '：' + note : '')); return { id: row.id };
      }
      if (row.state === 'Open') fail('请先确认接手风险，再记录关闭依据');
      if (pendingEscalation(row)) fail('升级审批尚未答复，不能关闭', 'CONFLICT');
      const now = riskEffectiveLevel(root, row, riskBusinessDay(c.now));
      if (isHighRisk(now)) fail(`当前为高风险（${RISK_LEVEL_LABEL[now]}），关闭须提交申请，由部门主管审批`, 'PRECONDITION');
      const resolution = text(v.resolution, '关闭依据');
      row.state = 'Resolved'; row.resolution = resolution; row.closedAt = c.now; row.closedBy = c.actorName; row.updatedAt = c.now;
      emit(root, c, row.id, '关闭风险：' + row.resolution); return { id: row.id };
    }
    case 'platform.risk.plan': {
      const row = find(risks, v.id);
      assertHandle(root, c, row);
      if (row.state === 'Open') fail('请先接手风险');
      if (row.state === 'Resolved') fail('风险已关闭', 'CONFLICT');
      if (row.state === 'Escalated') fail('升级审批中，答复后再调整处置方案', 'CONFLICT');
      const before = row.plan, plan = text(v.plan, '处置方案'), planDue = optionalDay(v.planDue, '计划完成日');
      row.plan = plan; row.planDue = planDue; row.state = 'InProgress'; row.updatedAt = c.now;
      emit(root, c, row.id, (before ? '更新处置方案：' : '制定处置方案：') + row.plan + (row.planDue ? `（计划 ${row.planDue} 完成）` : '')); return { id: row.id };
    }
    case 'platform.risk.escalate': {
      const row = find(risks, v.id);
      assertHandle(root, c, row);
      if (row.state !== 'InProgress') fail(row.state === 'Escalated' ? '已在升级审批中' : '先制定处置方案，再申请升级', 'CONFLICT');
      if (v.approver !== undefined || v.reviewerIds !== undefined) fail('审批人由系统按申请人所在部门主管确定，不能在申请中指定', 'FORBIDDEN');
      const action: RiskRequestAction = RISK_ACTIONS.includes(v.action) ? v.action : fail('请选择申请事项');
      if (!c.actorId) fail('无法识别申请人', 'FORBIDDEN');
      const reviewerIds = [...new Set((c.authority?.riskReviewerIds || []).filter(id => typeof id === 'string' && id && id !== c.actorId))];
      if (!reviewerIds.length) fail('当前没有可审批风险的部门主管，请联系管理员配置部门主管', 'PRECONDITION');
      const reason = text(v.reason, action === 'close' ? '关闭依据' : action === 'waive' ? '豁免理由' : action === 'release' ? '放行理由与范围' : '申请理由');
      if (action !== 'close' && action !== 'waive' && (row.escalations?.length || 0) >= 200) fail('单条风险升级审批记录已达上限（最多 200 条），请直接关闭或豁免处理', 'LIMIT_EXCEEDED');
      const level = riskEffectiveLevel(root, row, riskBusinessDay(c.now)), src = riskSource(root, row);
      const snapshot = [
        { label: '申请事项', value: RISK_ACTION_LABEL[action] }, { label: '风险', value: row.title }, { label: '当前等级', value: RISK_LEVEL_LABEL[level] + (isHighRisk(level) ? '（高风险）' : '') },
        { label: '来源', value: src ? src.label : '未记录' }, { label: '负责人', value: row.owner }, { label: '事实与依据', value: row.basis },
        { label: '处置方案', value: row.plan ? row.plan + (row.planDue ? `（计划 ${row.planDue}）` : '') : '未制定' }, { label: action === 'close' ? '关闭依据' : '申请理由', value: reason },
      ];
      const e: RiskEscalation = { id: c.id(), approver: '部门主管', reason, requestedBy: c.actorName, requestedAt: c.now, decision: 'pending', decisionNote: '', decidedBy: '', decidedAt: '', action, requesterId: c.actorId, reviewerIds, level, snapshot };
      row.escalations = [...(row.escalations || []), e]; row.state = 'Escalated'; row.updatedAt = c.now;
      emit(root, c, row.id, `申请${RISK_ACTION_LABEL[action]}，待部门主管审批：${reason}`); return { id: row.id };
    }
    case 'platform.risk.withdraw': {
      const row = find(risks, v.id), e = pendingEscalation(row);
      if (!e || e.id !== v.escalationId) fail('这次申请已答复或已变化，请刷新后查看', 'CONFLICT');
      const isRequester = e!.requesterId ? e!.requesterId === c.actorId : e!.requestedBy === c.actorName;
      const isCurrentOwner = Boolean(row.ownerId && c.actorId && row.ownerId === c.actorId);
      if (!isRequester && !isCurrentOwner) fail('只有申请人或当前风险负责人可以撤回申请', 'FORBIDDEN');
      // A frozen requester identity does not preserve handling rights after
      // permission revocation or transfer of the source business record.
      assertHandle(root, c, row);
      const reason = text(v.reason ?? '', '撤回原因', false, 500);
      e!.decision = 'withdrawn'; e!.decisionNote = reason; e!.decidedBy = c.actorName; e!.decidedById = c.actorId; e!.decidedAt = c.now; row.state = 'InProgress'; row.updatedAt = c.now;
      for (const t of root.tasks) if (t.kind === 'risk-escalation:' + e!.id) t.done = true;
      emit(root, c, row.id, `撤回${RISK_ACTION_LABEL[e!.action || 'authorize']}申请${reason ? '：' + reason : ''}`); return { id: row.id };
    }
    case 'platform.risk.decide': {
      const row = find(risks, v.id), e = pendingEscalation(row);
      if (!e || e.id !== v.escalationId) fail('这次升级已答复或已变化，请刷新后查看', 'CONFLICT');
      if (!['approved', 'rejected'].includes(v.decision)) fail('审批结果无效');
      if (!isReviewedEscalation(e!)) fail('这次申请缺少系统确定的审批主管，请撤回后重新申请', 'CONFLICT');
      // 优先认提交时冻结且此刻仍有效的审批主管；仅当冻结名单全员失活时启用当前实时接替审批主管（严禁自审）。
      const effective = resolveEffectiveReviewers(e!.reviewerIds!, c.authority?.riskReviewerIds || [], { excludedIds: [e!.requesterId] });
      if (!c.actorId || c.actorId === e!.requesterId || !effective.reviewerIds.includes(c.actorId)) fail('当前账号不是本次风险申请的有效审批主管', 'FORBIDDEN');
      const note = text(v.note, '审批意见'), action = e!.action || 'authorize', approved = v.decision === 'approved';
      if (effective.fallbackActive && !e!.reviewerIds!.includes(c.actorId)) e!.reviewerIds = [...e!.reviewerIds!, c.actorId];
      e!.decision = v.decision; e!.decisionNote = note; e!.decidedBy = c.actorName; e!.decidedById = c.actorId; e!.decidedAt = c.now; row.state = 'InProgress'; row.updatedAt = c.now;
      if (approved && (action === 'close' || action === 'waive')) { row.state = 'Resolved'; row.disposition = action === 'close' ? 'closed' : 'waived'; row.resolution = (action === 'waive' ? '豁免：' : '') + e!.reason; row.closedAt = c.now; row.closedBy = c.actorName; }
      if (approved && action === 'release') row.release = { escalationId: e!.id, approvedBy: c.actorName, at: c.now, note };
      for (const t of root.tasks) if (t.kind === 'risk-escalation:' + e!.id) t.done = true;
      const label = `${RISK_ACTION_LABEL[action]}申请${approved ? '已批准' : '已驳回，继续按原规则处理'}`;
      notifyMist(root,c,{ title: `${row.title} · ${label}`, detail: `${c.actorName}：${note}`, target: { view: 'risks', id: row.id }, category: 'general' },[e!.requesterId]);
      const text2 = `${approved ? '批准' : '驳回'}${RISK_ACTION_LABEL[action]}申请${approved && row.state === 'Resolved' ? '（风险已' + (action === 'waive' ? '豁免关闭' : '关闭') + '）' : approved && action === 'release' ? '（带风险放行，风险继续跟进）' : ''}：${note}`;
      emit(root, c, row.id, text2); return { id: row.id };
    }
  }
  return fail('未知风险操作');
}
