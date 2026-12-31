/** 客户关系切片：跟进记录与商机。只记录业务员实际登记的事实；商机金额按原币种保存，不跨币种汇总。 */
import { mistInvoiceCustomerId } from './mistOpeningBalance';
import { isCalendarDay, mistBusinessDate, parseStrictBusinessInstant } from './mistBusinessClock';
import { MistCommandError, isRecognizedMistInvoice } from './mistWorkspacePure';
import type { MistContext, MistState } from './mistWorkspace';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { ownerChangeText, resolveMember } from './mistAccounts';
import { creditDocumentFingerprint } from './mistCreditDocuments';
import { relationHoldReason } from './mistRelationHold';

export type CrmFollowUpMethod = 'call' | 'email' | 'meeting' | 'visit' | 'im' | 'other';
export type CrmLinkKind = 'development' | 'quotation' | 'order' | 'opportunity' | 'invoice';
/**
 * 催收（2026-10-18）：业务员对回款负责，催收登记为关联应收票据的客户跟进。level 1 到期提醒、2 逾期催收、3 最后通知；
 * 客户承诺付款时记承诺日与金额（不超过当时未收），承诺日已过而此后实际核销不足承诺金额即为“承诺未兑现”。
 */
export type CrmCollectionLevel = 1 | 2 | 3;
export const CRM_COLLECTION_LEVEL_LABEL: Record<CrmCollectionLevel, string> = { 1: '到期提醒', 2: '逾期催收', 3: '最后通知' };
export type CrmCollection = {
  level: CrmCollectionLevel; promisedDate: string; promisedAmount: string; currency: string; openAtLog: number;
  /** Allocations already present at the same instant precede this promise. */
  priorSameInstantAllocations?: string[];
};
type PromiseState = 'pending' | 'kept' | 'broken' | 'settled' | 'voided' | 'needsReview';
const allocationKey = (invoiceId: string, allocationId: string) => creditDocumentFingerprint([invoiceId, allocationId]);
export type CrmLink = { kind: CrmLinkKind; id: string };
/** voided：作废的跟进保留原文与原因，不计入统计。 */
export type CrmFollowUp = { id: string; customerId: string; method: CrmFollowUpMethod; content: string; at: string; nextDate: string; nextTaskId: string; link: CrmLink | null; actor: string; actorId?: string; createdAt: string; collection?: CrmCollection; voided?: { reason: string; at: string; actor: string }; sourceEmailId?: string; sourceEmailAccountId?: string };
export type CrmStage = 'intent' | 'sampling' | 'quoting' | 'won' | 'lost';
export type CrmOpportunity = { id: string; customerId: string; title: string; domain: 'garment' | 'fabric'; stage: CrmStage; amount: string; currency: string; expectedDate: string; /** 负责人显示名快照；ownerId 为负责人账号。 */ owner: string; ownerId: string; note: string; lossReason: string; devIds: string[]; quotationIds: string[]; orderIds: string[]; history: Array<{ at: string; actor: string; from: CrmStage | null; to: CrmStage; note: string }>; createdAt: string; updatedAt: string };
export type CrmState = { followUps: CrmFollowUp[]; opportunities: CrmOpportunity[] };
export type CrmOpportunityInput = { customerId: string; title: string; domain: 'garment' | 'fabric'; amount: string; currency: string; expectedDate: string; ownerId: string; note: string; devIds?: string[]; quotationIds?: string[]; orderIds?: string[] };
export type CrmCommand =
  | { type: 'crm.followUp.save'; payload: { customerId: string; method: CrmFollowUpMethod; content: string; at: string; nextDate: string; link: CrmLink | null; collection?: { level: CrmCollectionLevel; promisedDate?: string; promisedAmount?: string } } }
  | { type: 'crm.opportunity.save'; payload: { id?: string; input: CrmOpportunityInput } }
  | { type: 'crm.opportunity.stage'; payload: { id: string; stage: CrmStage; note: string } }
  | { type: 'crm.followUp.void'; payload: { id: string; reason: string } }
  | { type: 'crm.opportunity.reopen'; payload: { id: string; stage: Exclude<CrmStage, 'won' | 'lost'>; note: string } };

export const CRM_METHOD_LABEL: Record<CrmFollowUpMethod, string> = { call: '电话', email: '邮件', meeting: '会议', visit: '拜访', im: '即时通讯', other: '其他' };
export const CRM_STAGE_LABEL: Record<CrmStage, string> = { intent: '意向', sampling: '打样', quoting: '报价', won: '已下单', lost: '已流失' };
export const CRM_STAGES: CrmStage[] = ['intent', 'sampling', 'quoting', 'won', 'lost'];
export const CRM_LINK_LABEL: Record<CrmLinkKind, string> = { development: '开发案', quotation: '报价', order: '订单', opportunity: '商机', invoice: '应收票据' };
const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const text = (value: unknown, label: string, required = false, max = 2000) => { const v = typeof value === 'string' ? value.trim() : ''; if (required && !v) fail(`请填写${label}`); if (v.length > max) fail(`${label}过长`); return v; };
const day = (value: unknown, label: string, required = false) => { const v = text(value, label, required, 10); if (v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !isCalendarDay(v))) fail(`${label}格式无效`); return v; };

export function createCrmState(_context: MistContext, _root: unknown): CrmState { return { followUps: [], opportunities: [] }; }
export function crmCommandPermission(_command: CrmCommand) { return 'relations:write'; }

/** 关联对象必须属于同一客户。 */
export function crmLinkTarget(root: MistState, customerId: string, link: CrmLink): { label: string; view: string; id: string } | null {
  if (link.kind === 'development') { const row = root.devs.find(item => item.id === link.id && item.customerId === customerId); return row ? { label: `${row.code} · ${row.name}`, view: 'development/detail', id: row.id } : null; }
  if (link.kind === 'quotation') { const row = root.market.quotations.find(item => item.id === link.id && item.customerId === customerId); return row ? { label: row.code, view: 'quotations', id: row.id } : null; }
  if (link.kind === 'invoice') {
    const inv = root.invoices.find(item => item.id === link.id && isRecognizedMistInvoice(item));
    const owner = inv && mistInvoiceCustomerId(root, inv);
    return inv && owner === customerId ? { label: `${inv.code} · ${inv.currency} ${inv.amount.toFixed(2)}`, view: 'invoices', id: inv.id } : null;
  }
  if (link.kind === 'order') { const row = root.orders.find(item => item.id === link.id && item.customerId === customerId); return row ? { label: row.code, view: 'orders/detail', id: row.id } : null; }
  const row = root.crm.opportunities.find(item => item.id === link.id && item.customerId === customerId); return row ? { label: row.title, view: 'crm', id: customerId } : null;
}
function customer(root: MistState, id: unknown) { return root.customers.find(row => row.id === id) || fail('客户不存在', 'NOT_FOUND'); }
/** 应收票据的催收概况：次数、最近一次、最近一次承诺及是否兑现（承诺之后登记的核销合计 ≥ 承诺金额）。 */
export function invoiceCollectionStatus(root: MistState, invoiceId: string, today: string) {
  const rows = (root.crm?.followUps || []).filter(f => !f.voided && f.link?.kind === 'invoice' && f.link.id === invoiceId && f.collection).sort((a, b) => b.at.localeCompare(a.at));
  const promised = rows.find(f => f.collection!.promisedDate);
  let promise: { date: string; amount: string; currency: string; paidSince: number; state: PromiseState } | undefined;
  if (promised) {
    const c = promised.collection!;
    const prior = new Set(c.priorSameInstantAllocations);
    let paid = 0;
    let hasUnorderedCash = false;
    const promisedAt = Date.parse(promised.createdAt);
    for (const a of root.allocations || []) {
      if (a.invoiceId !== invoiceId || a.currency !== c.currency) continue;
      const paidAt = Date.parse(a.createdAt);
      if (!Number.isFinite(paidAt) || !Number.isFinite(promisedAt) || paidAt < promisedAt) continue;
      if (paidAt === promisedAt) {
        // Older records did not distinguish which allocations already existed at this timestamp.
        if (!c.priorSameInstantAllocations) { hasUnorderedCash = true; continue; }
        if (prior.size && prior.has(allocationKey(invoiceId, a.id))) continue;
      }
      paid += Math.round(a.amount * 100);
    }
    const inv = root.invoices.find(i => i.id === invoiceId);
    let state: PromiseState = 'pending';
    if (inv?.voidedAt) state = 'voided';
    else if (paid >= Math.round(Number(c.promisedAmount) * 100)) state = 'kept';
    else if (hasUnorderedCash) state = 'needsReview';
    else if (inv?.open === 0) state = 'settled';
    else if (c.promisedDate < today) state = 'broken';
    promise = { date: c.promisedDate, amount: c.promisedAmount, currency: c.currency, paidSince: paid / 100, state };
  }
  return { count: rows.length, last: rows[0], level: rows[0]?.collection?.level, promise };
}
function ids(root: MistState, customerId: string, kind: Exclude<CrmLinkKind, 'opportunity' | 'invoice'>, value: unknown) {
  if (value !== undefined && !Array.isArray(value)) fail('关联对象格式无效');
  const list = [...new Set(((value as unknown[]) || []).map(String))];
  for (const id of list) if (!crmLinkTarget(root, customerId, { kind, id })) fail(`关联的${CRM_LINK_LABEL[kind]}不属于该客户`, 'NOT_FOUND');
  return list;
}
/** Keep the customer timeline anchor, but authorize business activity by its concrete source record. */
function log(root: MistState, context: MistContext, entityId: string, value: string, businessRef: { kind: 'opportunity' | 'followUp'; id: string }) { root.events.unshift({ id: context.id(), entityType: 'customer', entityId, actor: context.actorName, at: context.now, text: value, fileIds: [], businessRef }); }

export const MAX_CRM_FOLLOWUPS = 10000;
export const MAX_CRM_OPPORTUNITIES = 5000;
const MAX_CRM_CALENDAR_EVENTS = 5000;

/** Shared by manual follow-ups and imported lead history; historical overdue dates remain actionable. */
export function scheduleCrmFollowUp(
  root: MistState,
  context: MistContext,
  input: { title: string; content: string; nextDate: string; target: import('./mistWorkspace').MistTarget },
  options?: { skipCalendarWhenFull?: boolean },
) {
  const calendarFull = (root.calendar || []).length >= MAX_CRM_CALENDAR_EVENTS;
  if (calendarFull && !options?.skipCalendarWhenFull) {
    fail(`公司日程已达上限（${MAX_CRM_CALENDAR_EVENTS} 条），请先清理过期日程后再试`, 'LIMIT_EXCEEDED');
  }
  const id = context.id();
  root.tasks.unshift({ id, title: input.title, due: input.nextDate, done: false, kind: 'crm-follow-up', target: input.target, assigneeIds: context.actorId ? [context.actorId] : [] });
  if (!calendarFull) {
    root.calendar.push({ id: context.id(), sourceTaskId: id, title: input.title, date: input.nextDate, time: '09:00', note: input.content.slice(0, 200), target: input.target, ...(context.actorId ? { ownerId: context.actorId, owner: context.actorName } : {}) });
  }
  return id;
}

export function applyCrmCommand(root: MistState, command: CrmCommand, context: MistContext): { id: string } {
  if (!command || typeof command.type !== 'string' || !command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) fail('请求参数格式无效');
  switch (command.type) {
    case 'crm.followUp.save': {
      if (root.crm.followUps.length >= MAX_CRM_FOLLOWUPS) fail(`跟进记录已达上限（${MAX_CRM_FOLLOWUPS} 条），请联系管理员归档后再建`, 'LIMIT_EXCEEDED');
      const p = command.payload, c = customer(root, p.customerId);
      if (p.link !== undefined && p.link !== null && (typeof p.link !== 'object' || Array.isArray(p.link))) fail('关联对象格式无效', 'VALIDATION');
      if (p.collection !== undefined && p.collection !== null && (typeof p.collection !== 'object' || Array.isArray(p.collection))) fail('催收参数格式无效', 'VALIDATION');
      const isCollection = p.collection !== undefined && p.collection !== null;
      if (!isCollection) {
        if ((root.market?.relations || []).some(r => r.customerId === c.id && r.status === 'archived')) fail('客户已停用，不能登记销售跟进', 'PRECONDITION');
      }
      if (!Object.keys(CRM_METHOD_LABEL).includes(p.method)) fail('跟进方式无效');
      const content = text(p.content, '跟进内容', true, 4000), at = text(p.at, '跟进时间', true, 40);
      // 严格白名单解析；下界对齐上海业务日 2000-01-01 00:00+08:00（1999-12-31T16:00:00.000Z）。
      const stamp = parseStrictBusinessInstant(at) ?? fail('跟进时间格式无效');
      if (stamp > Date.parse(context.now) + 60000) fail('跟进时间须为已发生的实际时间');
      const nextDate = day(p.nextDate, '下次跟进日');
      if (nextDate && nextDate < mistBusinessDate(context.now)) fail('下次跟进日不能早于今天');
      let link: CrmLink | null = null;
      if (p.link) { if (!Object.keys(CRM_LINK_LABEL).includes(p.link.kind)) fail('关联对象类型无效'); link = { kind: p.link.kind, id: text(p.link.id, '关联对象', true, 200) }; if (!crmLinkTarget(root, c.id, link)) fail('关联对象不属于该客户', 'NOT_FOUND'); }
      let collection: CrmCollection | undefined;
      if (p.collection !== undefined && p.collection !== null) {
        if (link?.kind !== 'invoice') fail('催收须关联应收票据');
        const inv = root.invoices.find(i => i.id === link!.id)!;
        if (!(inv.open > 0)) fail('该应收已结清，无需催收', 'PRECONDITION');
        const level = p.collection.level; if (level !== 1 && level !== 2 && level !== 3) fail('催收级别无效');
        const today = platformBusinessDate(context.now), promisedDate = day(p.collection.promisedDate, '承诺付款日'), promisedAmount = text(p.collection.promisedAmount, '承诺金额', false, 20);
        if (promisedDate && promisedDate < today) fail('承诺付款日不能早于今天');
        if (!!promisedDate !== !!promisedAmount) fail('客户承诺付款须同时填写承诺付款日与承诺金额');
        if (promisedAmount && (!/^\d{1,12}(\.\d{1,2})?$/.test(promisedAmount) || !(Number(promisedAmount) > 0))) fail('承诺金额须为大于零、最多两位小数的金额');
        if (promisedAmount && Math.round(Number(promisedAmount) * 100) > Math.round(inv.open * 100)) fail(`承诺金额不能超过当前未收 ${inv.open.toFixed(2)} ${inv.currency}`);
        collection = { level, promisedDate, promisedAmount, currency: inv.currency, openAtLog: inv.open };
        if (promisedDate) {
          const recordedAt = Date.parse(context.now);
          const coincident = (root.allocations || []).filter(a => a.invoiceId === inv.id && Date.parse(a.createdAt) === recordedAt);
          collection.priorSameInstantAllocations = coincident.map(a => allocationKey(inv.id, a.id));
        }
      }
      const id = context.id(); let nextTaskId = '';
      const inv = link?.kind === 'invoice' ? root.invoices.find(i => i.id === link!.id) : undefined;
      if (nextDate) nextTaskId = scheduleCrmFollowUp(root, context, { title: collection && inv ? `催收 ${inv.code}：${c.name}` : `跟进客户：${c.name}`, content, nextDate, target: collection && inv ? { view: 'invoices', id: inv.id } : { view: 'crm', id: c.id, customerId: c.id } });
      root.crm.followUps.unshift({ id, customerId: c.id, method: p.method, content, at: new Date(stamp).toISOString(), nextDate, nextTaskId, link, actor: context.actorName, ...(context.actorId ? { actorId: context.actorId } : {}), createdAt: context.now, ...(collection ? { collection } : {}) });
      const what = collection && inv ? `${CRM_COLLECTION_LEVEL_LABEL[collection.level]} ${inv.code}${collection.promisedDate ? `，客户承诺 ${collection.promisedDate} 付 ${collection.promisedAmount} ${collection.currency}` : ''}` : '';
      log(root, context, c.id, `记录${CRM_METHOD_LABEL[p.method]}${what ? '催收：' + what : '跟进'}${nextDate ? `，下次跟进 ${nextDate}` : ''}`, { kind: 'followUp', id });
      if (collection && inv) root.events.unshift({ id: context.id(), entityType: 'invoice', entityId: inv.id, actor: context.actorName, at: context.now, text: `${CRM_METHOD_LABEL[p.method]}${what}`, fileIds: [] });
      return { id };
    }
    case 'crm.opportunity.save': {
      const rawInput = command.payload.input as unknown;
      if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) fail('商机参数格式无效', 'VALIDATION');
      const input = rawInput as CrmOpportunityInput, old = command.payload.id ? root.crm.opportunities.find(row => row.id === command.payload.id) || fail('商机不存在', 'NOT_FOUND') : undefined;
      const c = customer(root, input.customerId); if (old && old.customerId !== c.id) fail('商机不能改到其他客户');
      if (!old && root.crm.opportunities.length >= MAX_CRM_OPPORTUNITIES) fail(`商机记录已达上限（${MAX_CRM_OPPORTUNITIES} 条），请联系管理员归档后再建`, 'LIMIT_EXCEEDED');
      if ((root.market?.relations || []).some(r => r.customerId === c.id && r.status === 'archived')) fail(old ? '客户已停用，请先恢复客户档案再编辑商机' : '客户已停用，不能建立商机', 'PRECONDITION');
      if (old && (old.stage === 'won' || old.stage === 'lost')) fail('已结束的商机不能修改', 'PRECONDITION');
      if (!['garment', 'fabric'].includes(input.domain)) fail('业务板块无效');
      const amount = text(input.amount, '预计金额', true, 20); if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount)) fail('预计金额须为最多两位小数的非负数');
      const currency = text(input.currency, '币种', true, 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(currency)) fail('币种格式无效');
      if ((input as Record<string, unknown>).owner !== undefined) fail('负责人须按账号选择');
      const owner = old && input.ownerId === old.ownerId ? { id: old.ownerId, name: old.owner } : resolveMember(context, input.ownerId, '商机负责人');
      const row: CrmOpportunity = { id: old?.id || context.id(), customerId: c.id, title: text(input.title, '商机名称', true, 160), domain: input.domain, stage: old?.stage || 'intent', amount, currency, expectedDate: day(input.expectedDate, '预计成交日', true), owner: owner.name, ownerId: owner.id, note: text(input.note, '说明', false, 2000), lossReason: old?.lossReason || '', devIds: input.devIds === undefined ? [...(old?.devIds || [])] : ids(root, c.id, 'development', input.devIds), quotationIds: input.quotationIds === undefined ? [...(old?.quotationIds || [])] : ids(root, c.id, 'quotation', input.quotationIds), orderIds: input.orderIds === undefined ? [...(old?.orderIds || [])] : ids(root, c.id, 'order', input.orderIds), history: old?.history || [{ at: context.now, actor: context.actorName, from: null, to: 'intent', note: '建立商机' }], createdAt: old?.createdAt || context.now, updatedAt: context.now };
      const ownerText = old && old.ownerId !== row.ownerId ? ' · ' + ownerChangeText('负责人', old.owner, owner.name) : '';
      if (old) Object.assign(old, row); else root.crm.opportunities.unshift(row);
      log(root, context, c.id, `${old ? '更新' : '建立'}商机 ${row.title}${ownerText}`, { kind: 'opportunity', id: row.id }); return { id: row.id };
    }
    case 'crm.opportunity.stage': {
      const row = root.crm.opportunities.find(item => item.id === command.payload.id) || fail('商机不存在', 'NOT_FOUND'), stage = command.payload.stage, note = text(command.payload.note, '说明', false, 1000);
      if (!CRM_STAGES.includes(stage)) fail('商机阶段无效');
      if (row.stage === 'won' || row.stage === 'lost') fail('商机已结束', 'PRECONDITION');
      if (row.stage === stage) return { id: row.id };
      if (stage !== 'lost' && (root.market?.relations || []).some(r => r.customerId === row.customerId && r.status === 'archived')) {
        fail('客户已停用，请先恢复客户档案再推进商机', 'PRECONDITION');
      }
      if (stage === 'won') {
        const held = relationHoldReason(root, { customerId: row.customerId });
        if (held) fail(held, 'PRECONDITION');
      }
      if (stage === 'lost' && !note) fail('请填写流失原因');
      if (stage === 'won') {
        if (!row.orderIds.length) fail('请先关联实际订单，再标记为已下单', 'PRECONDITION');
        const hasApprovedOrder = row.orderIds.some(orderId => {
          const order = root.orders.find(o => o.id === orderId && o.customerId === row.customerId);
          return !!order && order.governance?.status === 'approved' && order.governance.cancellation?.status !== 'pending' && order.state !== '已取消' && order.state !== '已作废';
        });
        if (!hasApprovedOrder) fail('关联订单须存在至少一笔有效且已批准的订单，才能标记为已下单', 'PRECONDITION');
      }
      if (stage === 'quoting' && !row.quotationIds.length && !note) fail('请关联报价，或说明报价依据');
      if (stage !== 'won' && stage !== 'lost' && row.history.length >= 500) fail('商机阶段记录已达上限（最多 500 条），请推进成交或结束商机', 'LIMIT_EXCEEDED');
      row.history.push({ at: context.now, actor: context.actorName, from: row.stage, to: stage, note }); row.stage = stage; if (stage === 'lost') row.lossReason = note; row.updatedAt = context.now;
      log(root, context, row.customerId, `商机 ${row.title} 推进到${CRM_STAGE_LABEL[stage]}`, { kind: 'opportunity', id: row.id }); return { id: row.id };
    }
    case 'crm.followUp.void': {
      // mar19：写错的跟进作废，保留原文；关联的下次跟进待办一并关闭。
      const row = root.crm.followUps.find(item => item.id === command.payload.id) || fail('跟进记录不存在', 'NOT_FOUND');
      if (row.voided) fail('该跟进已作废', 'PRECONDITION');
      if (row.collection && row.link?.kind === 'invoice') {
        const invoice = root.invoices.find(item => item.id === row.link!.id);
        const hasActiveBadDebt = Boolean(invoice && (invoice.writeoffs || []).some(w => !w.reversed && w.kind === 'badDebt'));
        if (hasActiveBadDebt) {
          const hasReceiptAllocation = root.allocations.some(a => a.invoiceId === invoice!.id && a.amount > 0 && a.currency === invoice!.currency);
          const hasOtherCollection = root.crm.followUps.some(f => f.id !== row.id && !f.voided && f.collection && f.link?.kind === 'invoice' && f.link.id === invoice!.id);
          if (!hasReceiptAllocation && !hasOtherCollection) {
            fail('该催收记录是已生效坏账核销的唯一依据，不能作废；请先补录有效催收记录或由财务冲回坏账核销', 'PRECONDITION');
          }
        }
      }
      row.voided = { reason: text(command.payload.reason, '作废原因', true, 500), at: context.now, actor: context.actorName };
      for (const task of root.tasks) if (task.id === row.nextTaskId && !task.done) task.done = true;
      log(root, context, row.customerId, `作废跟进记录：${row.voided.reason}`, { kind: 'followUp', id: row.id }); return { id: row.id };
    }
    case 'crm.opportunity.reopen': {
      // mar20：已下单 / 已流失的商机客户回头再谈时重开，阶段记录保留。
      const row = root.crm.opportunities.find(item => item.id === command.payload.id) || fail('商机不存在', 'NOT_FOUND'), stage = command.payload.stage;
      if ((root.market?.relations || []).some(r => r.customerId === row.customerId && r.status === 'archived')) fail('客户已停用，请先恢复客户档案再重开商机', 'PRECONDITION');
      {
        const held = relationHoldReason(root, { customerId: row.customerId });
        if (held) fail(held, 'PRECONDITION');
      }
      if (row.stage !== 'won' && row.stage !== 'lost') fail('商机未结束，无需重开', 'PRECONDITION');
      if (!['intent', 'sampling', 'quoting'].includes(stage)) fail('请选择重开后的阶段');
      const note = text(command.payload.note, '重开原因', true, 1000);
      if (row.history.length >= 500) fail('商机阶段记录已达上限（最多 500 条），请新建商机', 'LIMIT_EXCEEDED');
      row.history.push({ at: context.now, actor: context.actorName, from: row.stage, to: stage, note: '重开：' + note }); row.stage = stage; row.lossReason = ''; row.updatedAt = context.now;
      log(root, context, row.customerId, `重开商机 ${row.title}：${note}`, { kind: 'opportunity', id: row.id }); return { id: row.id };
    }
  }
  return fail('未知客户关系操作');
}
