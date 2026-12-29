/**
 * P1-4 production NOK handling (backlog sup33 / sup34). After a production QC fails, the order owner records one of:
 * - rework: the factory reworks by a deadline; the task goes back to QC for re-inspection (existing re-report path).
 * - concession: the customer accepts the defect in writing; the order reviewer must approve before the gate opens.
 * - chargeback: a supplier deduction for the defect; the next settlement of that purchase carries it as a dispute line for finance.
 * Each disposition is append-only on the task; earlier reports and decisions are never rewritten.
 */
import { MistCommandError, isRecord, mistMoneyMinor, purchaseLineAmountMinor } from './mistWorkspacePure';
import { assertMistOrderOpen } from './mistOrderGovernance';
import { assertOrderLineOpen } from './mistOrderClosure';
import type { MistContext, MistState, MistCommandResult } from './mistWorkspace';
import { resolveEffectiveReviewers, reviewDecision, type MistReviewTask } from './mistReview';
import { notifyMist } from './mistNotifications';
import { releaseProcessingReturnStock, type FulfillmentQcTask } from './mistFulfillment';
import { isCalendarDay, mistBusinessDate as platformBusinessDate } from './mistBusinessClock';

export type QcDispositionKind = 'rework' | 'concession' | 'chargeback';
export const QC_DISPOSITION_LABEL: Record<QcDispositionKind, string> = { rework: '返工', concession: '让步接收', chargeback: '工厂扣款' };
export type QcDisposition = {
  id: string; kind: QcDispositionKind; reportId: string; note: string; fileIds: string[];
  requesterId: string; requester: string; at: string;
  /** rework */ factory?: string; due?: string;
  /** concession: what is accepted and the customer's written acceptance */ scope?: string; customerEvidence?: string;
  /** chargeback */ purchaseId?: string; purchaseCode?: string; amount?: number; amountMasked?: boolean; currency?: string;
  status: 'open' | 'pending' | 'approved' | 'rejected';
  reviewerIds?: string[];
  decision?: { actorId: string; actor: string; at: string; decision: 'approved' | 'rejected'; note: string };
};
export type QcDispositionCommand =
  | { type: 'fulfillment.qc.dispose'; payload: { id: string; kind: QcDispositionKind; note: string; fileIds?: string[]; factory?: string; due?: string; scope?: string; customerEvidence?: string; purchaseId?: string; amount?: number } }
  | { type: 'fulfillment.qc.concession.decide'; payload: { id: string; decision: 'approved' | 'rejected'; note: string } };
export const QC_DISPOSITION_COMMANDS = ['fulfillment.qc.dispose', 'fulfillment.qc.concession.decide'] as const;

const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const text = (value: unknown, label: string, max = 2000) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : fail(`${label}未填写或格式无效`);
const day = (value: unknown, label: string) => isCalendarDay(value) ? value : fail(`${label}格式无效`);
const money = (value: unknown, label: string) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1e9 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6 ? Math.round(value * 100) / 100 : fail(`${label}须为大于零的金额，最多两位小数`);
const reviewersFor = (root: MistState, task: FulfillmentQcTask, context: MistContext) => {
  const domain = task.source.kind === 'orderLine' ? root.orders.find(o => o.id === (task.source as { orderId: string }).orderId)?.type : undefined;
  return [...new Set(domain ? context.authority?.orderReviewerIds?.[domain] || [] : [])].filter(id => typeof id === 'string' && id && id !== context.actorId);
};
export const qcDispositions = (task: Pick<FulfillmentQcTask, 'dispositions'>) => task.dispositions || [];
/** Quality decisions keep their identity when a separate financial chargeback is appended. */
export function currentQcDisposition(task: FulfillmentQcTask): QcDisposition | undefined {
  const report = task.reportIds.at(-1);
  const rows = qcDispositions(task).filter(d => d.reportId === report);
  return rows.filter(d => d.kind !== 'chargeback').at(-1) || rows.at(-1);
}
/** Approved concessions release the production gate for the exact failed report they were granted on. */
export const qcConcessionReleases = (task: FulfillmentQcTask): boolean => {
  const d = currentQcDisposition(task);
  return d?.kind === 'concession' && d.status === 'approved';
};
/** Supplier deductions for a purchase not yet carried by a pending or confirmed settlement (cancelled or returned ones release them again). */
export function openQcChargebacks(root: MistState, purchaseId: string): QcDisposition[] {
  const carried = new Set((root.payables?.settlements || []).filter(s => s.purchaseId === purchaseId && (s.state === 'pending' || s.state === 'confirmed')).flatMap(s => s.disputes.map(d => d.qcDispositionId).filter(Boolean)));
  return (root.fulfillment?.qcTasks || []).flatMap(qcDispositions).filter(d => d.kind === 'chargeback' && d.purchaseId === purchaseId && !carried.has(d.id));
}

export function applyQcDispositionCommand(root: MistState, command: QcDispositionCommand, context: MistContext): MistCommandResult {
  if (!context.actorId) fail('请使用当前在职账号办理', 'FORBIDDEN');
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
  const f = root.fulfillment;
  if (command.type === 'fulfillment.qc.concession.decide') {
    const task = f.qcTasks.find(t => qcDispositions(t).some(d => d.id === command.payload.id));
    const row = task && qcDispositions(task).find(d => d.id === command.payload.id);
    if (!task || !row || row.kind !== 'concession') return fail('让步接收申请不存在', 'NOT_FOUND');
    if (task.source.kind === 'orderLine' && command.payload.decision === 'approved') {
      const orderSource = task.source;
      assertMistOrderOpen(root, orderSource.orderId);
      const line = root.orderLines.find(l => l.id === orderSource.lineId && l.orderId === orderSource.orderId);
      if (line) assertOrderLineOpen(line);
      const productionId = orderSource.productionId;
      const concessionBranch = productionId ? root.productions.find(job => job.id === productionId) : undefined;
      if (concessionBranch?.closed) fail('生产分支已关闭，不能继续办理让步接收审批', 'CONFLICT');
    }
    if (row.status !== 'pending' || row !== currentQcDisposition(task)) fail('该申请已处理或已有新的QC报告', 'CONFLICT');
    const effective = resolveEffectiveReviewers(row.reviewerIds || [], reviewersFor(root, task, { ...context, actorId: row.requesterId }), { excludedIds: [row.requesterId] });
    if (context.actorId === row.requesterId || !effective.reviewerIds.includes(context.actorId!)) fail('当前账号不在本次及当前有效审批名单', 'FORBIDDEN');
    if (!['approved', 'rejected'].includes(command.payload.decision)) fail('请选择审批结论');
    if (effective.fallbackActive && !(row.reviewerIds || []).includes(context.actorId!)) row.reviewerIds = [...(row.reviewerIds || []), context.actorId!];
    row.status = command.payload.decision;
    row.decision = { actorId: context.actorId!, actor: context.actorName, at: context.now, decision: command.payload.decision, note: text(command.payload.note, '审批意见') };
    // An approved concession lets production continue with the accepted defect; a rejection keeps the gate shut.
    if (row.status === 'approved') {
      task.state = 'reported';
      task.businessContinued = { reportId: row.reportId, actor: context.actorName, at: context.now, note: `让步接收：${row.scope}` };
      if (task.source.kind === 'orderLine' && task.source.productionId) {
        const prodId = task.source.productionId;
        const branch = root.productions.find(job => job.id === prodId);
        if (branch) {
          if (branch.risk?.startsWith('QC 不通过：')) branch.risk = '';
          releaseProcessingReturnStock(root, branch.id, context);
        }
      }
    }
    root.events.unshift({ id: context.id(), entityType: 'qc', entityId: task.id, actor: context.actorName, at: context.now, text: `让步接收${row.status === 'approved' ? '已批准' : '已退回'}：${row.decision.note}`, fileIds: [] });
    notifyMist(root, context, { title: `${task.code} 让步接收审批${row.status === 'approved' ? '已批准' : '已退回'}`, detail: `${context.actorName}：${row.decision.note}`, target: { view: 'qc-workbench', id: task.id }, category: 'general' }, [row.requesterId]);
    return { id: task.id };
  }
  const p = command.payload, task = f.qcTasks.find(t => t.id === p.id);
  if (!task) return fail('QC任务不存在', 'NOT_FOUND');
  if ((task.kind !== 'production' && task.kind !== 'patrol') || task.source.kind !== 'orderLine') return fail('只有生产检验或巡检不通过后才能选择处置方式');
  const source = task.source;
  assertMistOrderOpen(root, source.orderId);
  const report = f.qcReports.find(r => r.id === task.reportIds.at(-1));
  const existing = currentQcDisposition(task), chargeback = p.kind === 'chargeback';
  if (!chargeback) {
    const line = root.orderLines.find(l => l.id === source.lineId && l.orderId === source.orderId);
    if (line) assertOrderLineOpen(line);
  }
  // Approved concessions close the quality decision; their supplier costs may be recorded afterwards.
  if (report?.result !== 'reject' || task.state !== 'blocked' && !(chargeback && task.state === 'reported' && qcConcessionReleases(task))) fail('当前QC任务没有待处置的不通过报告', 'PRECONDITION');
  const order = root.orders.find(o => o.id === source.orderId);
  if (order?.ownerId && order.ownerId !== context.actorId) fail('由订单负责人选择不合格处置', 'FORBIDDEN');
  if (!['rework', 'concession', 'chargeback'].includes(p.kind)) fail('处置方式无效');
  const branch = root.productions.find(job => job.id === source.productionId);
  if (branch?.closed && p.kind !== 'chargeback') fail('生产分支已关闭，不能再办理返工或让步接收', 'CONFLICT');
  if (!chargeback && existing && existing.kind !== 'chargeback' && existing.status !== 'rejected') fail(`本次不通过已选择${QC_DISPOSITION_LABEL[existing.kind]}`, 'CONFLICT');
  const fileIds = Array.isArray(p.fileIds) ? [...new Set(p.fileIds)] : [];
  if (fileIds.length > 50 || fileIds.some(id => typeof id !== 'string' || !root.files.some(file => file.id === id))) fail('附件不存在或不属于当前公司');
  const row: QcDisposition = { id: context.id(), kind: p.kind, reportId: report!.id, note: text(p.note, '处置说明'), fileIds, requesterId: context.actorId!, requester: context.actorName, at: context.now, status: 'open' };
  if (p.kind === 'rework') {
    row.factory = text(p.factory || task.factory, '返工工厂', 200);
    row.due = day(p.due, '返工完成日');
    if (row.due < platformBusinessDate(context.now)) fail('返工完成日不能早于今天');
    // The task stays blocked until QC files a passing re-inspection; the factory and deadline are scheduled on it.
    task.due = row.due;
  } else if (p.kind === 'concession') {
    row.scope = text(p.scope, '让步范围', 1000);
    row.customerEvidence = text(p.customerEvidence, '客户书面同意依据', 1000);
    if (!fileIds.length) fail('请附上客户书面同意的邮件或文件');
    const reviewers = reviewersFor(root, task, context);
    if (!reviewers.length) fail('尚无除申请人外的有效订单审批人', 'PRECONDITION');
    row.status = 'pending'; row.reviewerIds = reviewers;
  } else {
    if (context.can && !context.can('procurement:write') && !context.can('reports:admin')) {
      throw new MistCommandError('FORBIDDEN', '登记工厂质量扣款需要采购编辑或报表管理权限', 403);
    }
    const purchase = f.purchases.find(x => x.id === (p.purchaseId || branch?.sourcePurchaseId));
    if (!purchase || purchase.state !== 'approved' || purchase.orderId !== source.orderId || purchase.lineId !== source.lineId) fail('请选择本条目已批准的工厂合同');
    if ((root.payables?.settlements || []).some(s => s.purchaseId === purchase!.id && s.state === 'confirmed' && s.final)) fail(`${purchase!.code} 已最终结算，扣款请走售后索赔`);
    const amount = money(p.amount, '扣款金额');
    const contractMinor = purchaseLineAmountMinor(purchase!.quantity, purchase!.price);
    const amountMinor = mistMoneyMinor(amount);
    if (amountMinor > contractMinor) fail(`扣款金额不能超过采购合同 ${purchase!.code} 金额（${(contractMinor / 100).toFixed(2)} ${purchase!.currency}）`);
    const openChargebacks = openQcChargebacks(root, purchase!.id);
    if (openChargebacks.length >= 20) fail(`采购合同 ${purchase!.code} 待结算质量扣款已达上限（20 条），请先合并结算后再登记`, 'PRECONDITION');
    const existingChargebacksMinor = (root.fulfillment?.qcTasks || [])
      .flatMap(qcDispositions)
      .filter(d => d.kind === 'chargeback' && d.purchaseId === purchase!.id && d.status !== 'rejected')
      .reduce((sum, d) => sum + (typeof d.amount === 'number' && Number.isFinite(d.amount) ? mistMoneyMinor(d.amount) : 0), 0);
    if (existingChargebacksMinor + amountMinor > contractMinor) {
      fail(`采购合同 ${purchase!.code} 累计质量扣款（已登记 ${(existingChargebacksMinor / 100).toFixed(2)} + 本次 ${(amountMinor / 100).toFixed(2)}）不能超过合同金额（${(contractMinor / 100).toFixed(2)} ${purchase!.currency}）`);
    }
    row.purchaseId = purchase!.id; row.purchaseCode = purchase!.code; row.amount = amount; row.currency = purchase!.currency;
  }
  if ((task.dispositions?.length || 0) >= 200) fail('本 QC 任务不合格处置记录已达上限（最多 200 条），请联系管理员处理', 'LIMIT_EXCEEDED');
  (task.dispositions ||= []).push(row);
  const label = QC_DISPOSITION_LABEL[p.kind];
  root.events.unshift({ id: context.id(), entityType: 'qc', entityId: task.id, actor: context.actorName, at: context.now,
    text: `不合格处置：${label}${row.kind === 'rework' ? `（${row.factory}，${row.due} 前完成）` : row.kind === 'chargeback' ? `（${row.purchaseCode} ${row.amount} ${row.currency}）` : '，待审批'} · ${row.note}`, fileIds: [...fileIds] });
  return { id: task.id, dispositionId: row.id };
}

export function getQcConcessionReviews(root: MistState): MistReviewTask[] {
  return (root.fulfillment?.qcTasks || []).flatMap(task => qcDispositions(task).filter(d => d.kind === 'concession' && d.status !== 'open').map(d => ({
    id: `qc-concession:${d.id}`, kind: 'qcConcession' as const, entityId: d.id, title: `${task.code} 让步接收`, requesterId: d.requesterId, reviewerIds: d.reviewerIds || [],
    status: d.status === 'pending' ? 'pending' as const : d.status === 'approved' ? 'approved' as const : 'rejected' as const, submittedAt: d.at, decision: reviewDecision(d.decision?.actor, d.decision?.at, d.decision?.note), requiredPermission: 'orders:write',
    fileIds: [...d.fileIds], target: { view: 'qc-workbench', id: task.id },
    details: [{ label: '工厂', value: task.factory }, ...(d.scope?.trim() ? [{ label: '让步范围', value: d.scope.trim() }] : []), ...(d.customerEvidence?.trim() ? [{ label: '客户书面同意', value: d.customerEvidence.trim() }] : []), { label: '处置说明', value: d.note }],
  })));
}
