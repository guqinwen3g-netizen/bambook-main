import { addToRecord } from '../../../../server/src/shared/numericMap';
import { uiText, ui, uiUnit, localizedPageTitle } from '../../../../services/interfaceLanguage';
import { addBusinessDays, isActiveMistInvoice, isPendingFinanceMistInvoice, mistFxLockUsage, mistMoneyMinor, MIST_LOGISTICS_DUTY, pendingEscalation, pendingWeeklyArchive, sampleLoanRemaining } from '../../../../server/src/shared/mistWorkspacePure';
import type { MistState, MistTarget, MistTask } from '../../../../server/src/shared/mistWorkspace';
import type { MistReview } from './reviews';
import { shipmentStage } from './shipmentStage';
import { advanceBalances } from '../../../../server/src/shared/mistOrderFunding';
import { financeReceiptDisplay } from './financeReceiptDisplay';
import { materialDeliveryRows, materialReceiverIds } from '../../../../server/src/shared/mistInternalFabricRead';
import { developmentVersionSamples } from '../../../../server/src/shared/mistDevelopmentSamples';
import { disposalReviewBlocker, financialDisposalViews, type FinancialDisposalView, SETTLEMENT_SCOPES, PAYMENT_REQUEST_SCOPES, settlementReceipts, purchaseRequiresSettlementLink, shortClosureBlocker, purchasePrepaymentReadback, payableBills, billRequestedUnpaidMinor, prepaymentPlans } from '../../../../server/src/shared/mistPayables';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import { safeBusinessDate } from './businessClock';
import { quotationPendingLines } from '../../../../server/src/shared/mistQuotationLineConversion';
import { calendarVisibleTo, expandRepeats } from './derivedCalendar';
import { dueReportSchedules, REPORT_SCHEDULE_KINDS } from '../../../../server/src/shared/mistReportSchedules';
import { readShippingPlans } from '../../../../server/src/shared/mistShippingPlan';
import { isDomesticShipment } from '../../../../server/src/shared/mistDomesticTrade';
import { formatProposalDisplay } from './agentProposalDisplay';
import { collectHiddenTextTokens, isRiskSourceHidden, replaceHiddenCounterpartyNames } from './riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from '../pages/ConfirmationEmailPicker';

type CanRead = (view: string) => boolean;
export type MistWorkSource = 'review' | 'agent' | 'qc' | 'shipping' | 'finance' | 'report' | 'material' | 'task' | 'calendar';
/**
 * 等我处理的一条事项。module 是它计入的侧栏模块（与模块页「待我处理」同一归属）；
 * 其他公司的审批归到 approvals，只进「我的工作」合计。
 */
export type MistWorkItem = { id: string; source: MistWorkSource; sourceLabel: string; title: string; meta: string; when: string; urgent: boolean; at: string; due?: string; target: MistTarget & { detail?: 'full' }; module: string };
export const MIST_WORK_SOURCE_LABEL: Record<MistWorkSource, string> = { review: '待我审批', agent: 'Agent 提议', qc: 'QC', shipping: '出运', finance: '财务', report: '周报', material: '物料', task: '工作事项', calendar: '日程提醒' };
export type MistWorkOptions = {
  financialDisposals?: FinancialDisposalView[];
  canRead: CanRead; me: string; today: string; reviews?: MistReview[];
  /** 当前业务时刻（ISO），用于日程提醒；不传时不出提醒。 */
  now?: string;
  /** 当前账号是否持有某项权限；不传时岗位事项（按权限分派）一律不算我的。 */
  can?: (permission: string) => boolean;
  /** 显式供应商/客户名称读权与采购价格/售后隐藏态；省略时保持兼容默认值，页面运行时由 session/workspace 显式传入。 */
  canReadSuppliers?: boolean;
  canReadCustomers?: boolean;
  canReadProcurementPrice?: boolean;
  canReadEmails?: boolean;
  canReadCost?: boolean;
  canReadProfit?: boolean;
  canReadCompanyBank?: boolean;
  canReadSupplierBank?: boolean;
  claimsHidden?: boolean;
  payablesHidden?: boolean;
  /** 本公司；只有本公司的审批按业务模块归类。 */
  workspaceId?: string;
};
const FINANCE_RETURN_DAYS = 30;
const QUOTE_EXPIRY_NOTICE_DAYS = 7;
function exactNonNegativeMinor(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  const raw = String(value);
  const text = /^\d+(?:\.\d+)?$/.test(raw) ? raw : value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  if (!/^\d+(?:\.\d+)?$/.test(text)) return 0;
  const [whole, frac = ''] = text.split('.');
  const carry = frac.length > 2 && Number(frac[2]) >= 5 ? 1n : 0n;
  const minor = BigInt(whole) * 100n + BigInt(frac.slice(0, 2).padEnd(2, '0')) + carry;
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : 0;
}
const addDays = (day: string, n: number) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(n)) return '';
  const parsed = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(parsed)) return '';
  const next = new Date(parsed + Math.trunc(n) * 86400000);
  return Number.isFinite(next.getTime()) ? next.toISOString().slice(0, 10) : '';
};
/** 不在主导航里的视图归到同组的主模块，保证侧栏数字加起来等于合计。 */
const MODULE_ALIAS: Record<string, string> = { invoices: 'payment-vouchers' };
export const mistWorkModule = (view: string | undefined) => {
  const base = (view || '').split('/')[0] || 'cockpit';
  return Object.prototype.hasOwnProperty.call(MODULE_ALIAS, base) ? MODULE_ALIAS[base] : base;
};

/** 工作事项是否等我处理：指定给我，或属于我持有权限的岗位。都没写的事项不属于任何人。 */
export function isMyMistTask(task: MistTask, options: Pick<MistWorkOptions, 'me' | 'can' | 'canRead'>, includeCompleted = false) {
  if (task.done && !includeCompleted) return false;
  const mine = (!!options.me && (task.assigneeIds ?? []).includes(options.me)) || (!!task.permission && !!options.can?.(task.permission));
  return mine && options.canRead(mistWorkModule(task.target?.view));
}
/** Split only the generated handover template; free task names and stored facts stay intact. */
export function accountHandoverPresentation(task:Pick<MistTask,'kind'|'title'>|undefined){
  if(task?.kind!=='account-handover')return null;
  const parts=/^接手 (.+) 的业务（([^）]+)）：核对(.+)$/.exec(task.title);
  return parts?{title:uiText('接手业务')+' · '+parts[1],scope:parts[2],checks:parts[3]}:null;
}
export function mistMyTasks(state: MistState | null | undefined, options: Pick<MistWorkOptions, 'me' | 'can' | 'canRead' | 'canReadCustomers' | 'canReadSuppliers'>) {
  const canReadCustomers = options.canReadCustomers ?? true;
  const canReadSuppliers = options.canReadSuppliers ?? true;
  const hiddenSide = hiddenSideContactData(state, canReadCustomers, canReadSuppliers);
  const hiddenNames = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSide.hiddenTerms);
  return (state?.tasks ?? []).map(task=>{
    const handover=accountHandoverPresentation(task);if(handover)return {...task,title:handover.title};
    if(task.kind==='customer-handover'&&task.target.view==='relations'){
      const relation=state?.market.relations.find(row=>row.id===task.target.id),customer=state?.customers.find(row=>row.id===(relation?.customerId||task.target.id));
      if(!canReadCustomers)return {...task,title:localizedPageTitle('接手客户')+' · '+uiText('已隐藏')};
      if(customer)return {...task,title:localizedPageTitle('接手客户')+' · '+customer.name};
    }
    if(task.target.view==='claims'&&(task.kind?.startsWith('claim-verify:')||task.kind?.startsWith('claim-factory:'))){
      const claim=state?.platform.claims.find(row=>row.id===task.target.id);
      if(claim)return {...task,title:localizedPageTitle(task.kind.startsWith('claim-verify:')?'客诉核实':'工厂回复')+' · '+claim.code};
    }
    if(task.kind?.startsWith('claim-repair-qc:')&&task.target.view==='claims'){
      const claim=state?.platform?.claims.find(row=>row.id===task.target.id),job=state?.platform?.claimGoods.filter(row=>row.claimId===claim?.id).flatMap(row=>row.repairs??[]).find(row=>task.kind==='claim-repair-qc:'+row.id);
      if(claim&&job)return {...task,title:localizedPageTitle('返修复检')+' · '+claim.code,permission:`qc:${job.domain}_chain:write`};
    }
    if(task.kind?.startsWith('claim-repair-return:')&&task.target.view==='inventory')return {...task,title:localizedPageTitle(task.title),target:{...task.target,detail:'full' as const}};
    if(task.kind?.startsWith('claim-inventory:')&&task.target.view==='inventory'){
      const receipt=state?.fulfillment.returnReceipts?.find(row=>row.id===task.target.id);
      const goods=state?.platform.claimGoods.find(row=>task.kind==='claim-inventory:'+row.id);
      if(goods?.destination==='Repair'&&goods.receivedQuantity===goods.quantity){
        const outstanding=(state?.fulfillment.receivedRecords||[]).filter(row=>row.goodsId===goods.id&&!row.releasedRepairId&&!row.disposal);
        // A dedicated return task replaces the parent only while every outstanding lot is outside.
        // The persisted parent remains unfinished and returns when local work is available again.
        if(outstanding.length&&outstanding.every(record=>(goods.repairDispatches||[]).some(trip=>trip.receivedEventId===record.id&&!trip.returned&&state?.tasks.some(child=>!child.done&&child.kind==='claim-repair-return:'+trip.id))))return {...task,done:true};
      }
      if(receipt)return {...task,title:localizedPageTitle('退货处理')+' · '+receipt.code,target:{...task.target,section:'claim:'+receipt.claimId},permission:'inventory:write'};
    }
    if(task.kind?.startsWith('claim-recovery:')&&task.target.view==='claims'){
      const claim=state?.platform?.claims.find(row=>row.id===task.target.id),recovery=claim?.coordination?.recoveries.find(row=>task.kind==='claim-recovery:'+row.id);
      if(claim&&recovery?.state==='Agreed')return {...task,title:localizedPageTitle('工厂补偿')+' · '+claim.code,permission:'invoices:reconcile'};
    }
    return hiddenNames.length ? { ...task, title: replaceHiddenCounterpartyNames(task.title, hiddenNames) } : task;
  }).filter(task => {
    if (!isMyMistTask(task, options)) return false;
    const baseView = task.target?.view?.split('/')[0];
    if (baseView === 'emails' && task.target?.id && (!canReadCustomers || !canReadSuppliers)) {
      const msg = state?.email?.messages?.find(m => m.id === task.target.id);
      if (msg) {
        if (messageTouchesHiddenSide(state, msg, canReadCustomers, canReadSuppliers, hiddenSide)) return false;
      } else {
        const isAccountOrTemplate = Boolean(
          (state?.email?.accounts || []).some(a => a.id === task.target.id)
          || (state?.email?.templates || []).some(t => t.id === task.target.id),
        );
        if (!isAccountOrTemplate) return false;
      }
    }
    if (baseView === 'relations' && task.target?.id && task.kind !== 'customer-handover' && task.kind !== 'account-handover' && (!canReadCustomers || !canReadSuppliers)) {
      const rel = state?.market?.relations?.find(r => r.id === task.target.id);
      if (rel) {
        const isSup = Boolean(rel.supplierId || rel.category === 'Supplier');
        const isCust = Boolean(rel.customerId || rel.category === 'Customer');
        if (isSup && !isCust && !canReadSuppliers) return false;
        if (isCust && !isSup && !canReadCustomers) return false;
        if (isSup && isCust && !canReadCustomers && !canReadSuppliers) return false;
      } else {
        return false;
      }
    }
    // Once a request exists, the shipment supplies the actionable handoff; keep the original task fact intact.
    const shipmentHandoff = task.kind === 'shipping' && task.permission === MIST_LOGISTICS_DUTY && task.target.view === 'orders/detail';
    return !(shipmentHandoff && options.can?.(MIST_LOGISTICS_DUTY) && options.canRead('shipments')
      && state?.fulfillment.shipments.some(shipment => !['cancelled','departed'].includes(shipment.state) && shipment.lines?.some(line => line.orderId === task.target.id)));
  });
}

/** 开发确认存于准确版本；订单样品确认存于 QC 任务，不能互相代替。 */
function sampleBusinessFinished(state: MistState, task: MistState['fulfillment']['qcTasks'][number]): boolean {
  if (task.source.kind !== 'version') {
    if (task.businessConfirmation?.result === 'rejected') return true;
    if (task.businessConfirmation?.result !== 'approved') return false;
    const reportId = task.reportIds.at(-1);
    return !!reportId && task.businessContinued?.reportId === reportId;
  }
  const source = task.source;
  const version = state.versions.find(item => item.id === source.versionId && item.devId === source.devId);
  if (!version) return false;
  const confirmations = version.confirmations ?? [], samples = developmentVersionSamples(state, version);
  const sampleIds = task.sampleId ? [task.sampleId] : samples.map(sample => sample.id);
  if (task.sampleId && !samples.some(sample => sample.id === task.sampleId)) return false;
  // 未指定形态的旧确认只在单一实物范围内有效，不能清掉后来追加的形态。
  const covers = (id: string) => confirmations.some(confirmation => confirmation.samples?.length
    ? confirmation.samples.some(sample => sample.sampleId === id)
    : samples.length <= 1);
  return sampleIds.length ? sampleIds.every(covers) : confirmations.some(confirmation => !confirmation.samples?.length);
}

/**
 * 由业务记录派生、等我处理的事项（不写入公司，原记录状态变化后自动消失）：
 * 待我审批；QC 待认领/处理中（QC 岗）与结果待业务确认（业务岗）；出运承接、单证准备、对客交单及实际出运；
 * 未认领收款、待确认发票（财务岗）；我提交后被退回的付款申请。
 */
export function mistWorkQueue(state: MistState | null | undefined, options: MistWorkOptions): MistWorkItem[] {
  const { canRead, me, reviews = [], today, workspaceId } = options, can = options.can ?? (() => false), items: MistWorkItem[] = [];
  const canReadSuppliers = options.canReadSuppliers ?? true;
  const canReadCustomers = options.canReadCustomers ?? true;
  const canReadProcurementPrice = options.canReadProcurementPrice ?? true;
  const hasExplicitVis = options.canReadSuppliers !== undefined || options.canReadCustomers !== undefined || options.canReadProcurementPrice !== undefined;
  const canReadEmails = options.canReadEmails ?? (hasExplicitVis && options.can ? options.can('emails:read') : true);
  const canReadCost = options.canReadCost ?? (hasExplicitVis && options.can ? (options.can('sensitive:cost') || options.can('pricing:read') || options.can('pricing:admin') || options.can('reports:admin') || options.can('quotations:approve')) : true);
  const canReadFabricCost = hasExplicitVis && options.can ? (options.can('sensitive:cost') || options.can('pricing:admin')) : canReadCost;
  const canReadBomCost = hasExplicitVis && options.can ? (options.can('sensitive:cost') || options.can('bom:write') || options.can('bom:admin') || options.can('reports:admin')) : canReadCost;
  const canReadProfit = options.canReadProfit ?? (hasExplicitVis && options.can ? options.can('sensitive:profit') : true);
  const canReadCompanyBank = options.canReadCompanyBank ?? (hasExplicitVis && options.can ? options.can('vouchers:write') : true);
  const canReadSupplierBank = options.canReadSupplierBank ?? (hasExplicitVis && options.can ? (options.can('invoices:write') || options.can('vouchers:read') || options.can('vouchers:write')) : true);
  const claimsHidden = options.claimsHidden ?? false;
  const hiddenSideQueue = hiddenSideContactData(state, canReadCustomers, canReadSuppliers);
  const hiddenCounterpartyNames = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideQueue.hiddenTerms);
  const maskFreeText = (value?: string) => (value ? replaceHiddenCounterpartyNames(value, hiddenCounterpartyNames) : '');
  const maskSup = (name?: string) => (canReadSuppliers ? (name || '') : (name ? uiText('已隐藏') : ''));
  const maskCust = (name?: string) => (canReadCustomers ? (name || '') : (name ? uiText('已隐藏') : ''));
  const fullProposalVis = canReadCustomers && canReadSuppliers && canReadProcurementPrice && canReadEmails && canReadCost && canReadFabricCost && canReadBomCost && canReadProfit && canReadCompanyBank && canReadSupplierBank;
  const push = (item: Omit<MistWorkItem, 'sourceLabel' | 'module'> & { module?: string }) => items.push({ ...item, sourceLabel: uiText(MIST_WORK_SOURCE_LABEL[item.source]), when: uiText(item.when), module: item.module ?? mistWorkModule(item.target.view) });
  for (const review of reviews.filter(row => row.status === 'pending' && row.canDecide && row.queueRole !== 'higher_standby')) {
    const local = !!workspaceId && review.workspaceId === workspaceId, module = mistWorkModule(review.target?.view);
    push({ id: `review:${review.workspaceId}|${review.id}`, source: 'review', title: maskFreeText(localizedPageTitle(review.title)), meta: [review.workspaceName, safeBusinessDate(review.submittedAt)].filter(Boolean).join(' · '), when: '待审批', urgent: true, at: review.submittedAt,
      target: { view: 'approvals', id: `${review.workspaceId}|${review.id}`, section: 'mine' } as MistTarget, module: local && canRead(module) ? module : 'approvals' });
  }
  if (!state) return items;
  // Agent 提议：只给提议所属账号本人，由本人在首页确认或拒绝。
  for (const proposal of state.agentProposals || []) {
    if (proposal.state !== 'pending' || !me || proposal.ownerId !== me) continue;
    const display = fullProposalVis
      ? null
      : formatProposalDisplay(proposal, state, { canReadCustomers, canReadSuppliers, canReadProcurementPrice, canReadEmails, canReadCost, canReadFabricCost, canReadBomCost, canReadProfit, canReadCompanyBank, canReadSupplierBank });
    push({
      id: `agent-proposal:${proposal.id}`,
      source: 'agent',
      title: display ? display.title : (proposal.summary[0] || proposal.command.type),
      meta: display ? display.subtitleLines.join(' · ') : proposal.summary.slice(1).join(' · '),
      when: '待确认', urgent: true, at: proposal.createdAt, target: { view: 'cockpit', id: proposal.id, section: 'agent-proposal' } as MistTarget, module: 'cockpit',
    });
  }
  // 风险按绑定账号派给负责人；审批中的工作已交主管，不重复催办负责人。
  if (me && canRead('risks')) for (const risk of state.platform?.risks || []) {
    if (risk.ownerId !== me || risk.state === 'Resolved' || risk.state === 'Escalated' || pendingEscalation(risk)) continue;
    if (isRiskSourceHidden(state, risk.source, { canReadCustomers, canReadSuppliers }, risk.signalKey)) continue;
    const overdue = risk.state === 'InProgress' && !!risk.planDue && risk.planDue < today;
    const when = risk.state === 'Open' ? '待接手'
      : risk.state === 'Acknowledged' && !risk.plan?.trim() ? '待制定方案'
      : overdue ? '已逾期' : '待处理';
    push({ id: `risk:${risk.id}`, source: 'task', title: maskFreeText(risk.title), meta: maskFreeText(risk.source?.label || ''), when, urgent: overdue,
      at: risk.updatedAt || risk.createdAt, due: risk.planDue || undefined, target: { view: 'risks', id: risk.id, section: 'ledger', detail: 'full' } });
  }
  if (me && canRead('quotations')) {
    for (const quote of state.market?.quotations || []) {
      const customerRow=state.customers.find(row=>row.id===quote.customerId),customer=maskCust(customerRow?.name);
      if (quote.status === 'Draft' && can('quotations:write')) {
        const returned = quote.approval?.status === 'rejected' ? quote.approval
          : !quote.approval && quote.requiresApproval ? quote.approvalHistory?.at(-1) : undefined;
        if (returned?.status === 'rejected' && returned.requesterId === me) {
          push({ id: `quote-return:${quote.id}`, source: 'task', title: `${quote.code} 报价`,
            meta: [customer, maskFreeText(returned.note)].filter(Boolean).join(' · '),
            when: quote.approval ? '退回修改' : '待重新提交', urgent: true, at: returned.decidedAt || returned.submittedAt,
            target: { view: 'quotations', id: quote.id, detail: 'full' } });
        } else if (quote.approval?.status === 'approved' && quote.approval.requesterId === me) {
          push({id:`quote-issue:${quote.id}`,source:'task',title:`${quote.code} 报价`,meta:[customer,maskFreeText(quote.approval.note)].filter(Boolean).join(' · '),when:'待发送',urgent:true,at:quote.approval.decidedAt||quote.approval.submittedAt,target:{view:'quotations',id:quote.id,detail:'full'}});
        }
      } else if (quote.status === 'Sent' && can('quotations:write') && (quote.approval?.requesterId || customerRow?.ownerId) === me && !!quote.validUntil && quote.validUntil <= addDays(options.today, QUOTE_EXPIRY_NOTICE_DAYS)) {
        // ord25：已发送报价到期前 7 天提醒负责人跟进客户；过期后提醒登记失效或出新版本。
        const expired = quote.validUntil < options.today;
        push({ id: `quote-expiry:${quote.id}`, source: 'task', title: `${quote.code} 报价`, meta: [customer, `有效期至 ${quote.validUntil}`].filter(Boolean).join(' · '), when: expired ? '已过有效期' : '即将到期', urgent: expired, at: quote.updatedAt, due: quote.validUntil, target: { view: 'quotations', id: quote.id, detail: 'full' } });
      } else if (quote.status === 'Accepted' && (!quote.approval || quote.approval.status === 'approved') && (!quote.requiresApproval || quote.approval?.status === 'approved') && (quote.approval?.requesterId || customerRow?.ownerId) === me && canRead('orders') && can('orders:write')) {
        const remaining=quotationPendingLines(quote).length;
        if(remaining)push({id:`quote-convert:${quote.id}`,source:'task',title:`${quote.code} 报价`,meta:[customer,`${remaining} 个待转条目`].filter(Boolean).join(' · '),when:'待转订单',urgent:true,at:quote.updatedAt,target:{view:'quotations',id:quote.id,detail:'full'}});
      }
    }
  }
  const f = state.fulfillment;
  if (me && canRead('procurement') && can('orders:write') && f.stock && f.stockMovements && f.receipts && f.purchases) {
    // Receiving authority follows the same current-owner rule as the server; no manual task completion.
    for (const row of materialDeliveryRows(state)) {
      if (row.pending === '0' || !materialReceiverIds(state, row).includes(me)) continue;
      const branch = row.delivery.productionId ? state.productions.find(item => item.id === row.delivery.productionId && !item.closed) : undefined;
      const contractId = row.delivery.contractId ?? branch?.sourcePurchaseId;
      const contract = f.purchases.find(item => item.id === contractId && item.kind === 'processing' && item.state === 'approved');
      const source = f.purchases.find(item => item.id === row.purchaseId);
      if (!contract || !source) continue;
      push({ id: `material:${row.kind}:${row.id}`, source: 'material', title: `${contract.code} · ${uiText('物料接收')}`,
        meta: [source.code, `${row.pending} ${uiUnit(row.unit)}`, maskSup(row.delivery.supplier)].filter(Boolean).join(' · '), when: '待接收', urgent: false, at: row.at,
        target: { view: 'procurement', id: contract.id, detail: 'full', section: 'order:' + row.delivery.orderId, orderLineId: row.delivery.lineId } });
    }
  }
  // Physical disposal and recovery decisions belong to the warehouse/manager, not QC.
  if (canRead('inventory')) for (const row of f.stockMovements || []) {
    if (!row.quarantinedQuantity) continue;
    const stock = f.stock.find(stock => stock.id === row.stockId), disposition = row.quarantineDisposition;
    if (!stock) continue;
    const task = f.qcTasks.find(task => task.id === row.quarantineTaskId);
    const report = task && f.qcReports.find(report => report.id === task.reportIds.at(-1));
    const inspect = !disposition && !row.quarantineTaskId && can('inventory:write');
    const failed = row.quarantineAction === 'dispose' || task?.state === 'blocked' && report?.result === 'reject';
    const passed = row.quarantineAction === 'release' || task?.state === 'reported' && report?.result === 'pass';
    const dispose = !disposition && can('inventory:write') && (failed || passed);
    const decide = disposition && disposition.decision !== 'release' && !disposition.noRecoveryDecision && !disposition.recoveryDecision && can('aftersales:approve');
    if (!inspect && !dispose && !decide) continue;
    const action = inspect ? '待送复检' : decide ? '待追偿决定' : passed ? '待恢复可用' : '待处置';
    push({ id:'quarantine:'+row.id, source:'material', title:`${f.purchases.find(purchase => purchase.id === stock.purchaseId)?.code || stock.id} · ${uiText(action)}`, meta:[maskFreeText(stock.name),`${row.quarantinedQuantity} ${uiUnit(stock.unit)}`].join(' · '), when:action, urgent:!!dispose && failed, at:disposition?.at || row.at,
      target:{view:'inventory',id:stock.id,detail:'full'} });
  }
  if (!options.payablesHidden && canRead('payment-vouchers') && canRead('procurement') && can('invoices:read') && can('vouchers:read') && can('procurement:read') && can(MIST_FINANCE_SCOPES.reconcile)) {
    let disposals: ReturnType<typeof financialDisposalViews> = [];
    try {
      disposals = options.financialDisposals ?? financialDisposalViews(state, new Set((f.purchases || []).map(row => row.id)));
    } catch { /* ignore malformed disposal records so shell nav counts never crash */ }
    for (const row of disposals) {
      const decision=row.recovery || row.noRecovery;
      if (!decision || row.review || !me || decision.actorId === me) continue;
      let blocker: ReturnType<typeof disposalReviewBlocker> = '';
      try { blocker = disposalReviewBlocker(state, row); } catch { continue; }
      push({ id:'disposal-review:'+row.returnId, source:'finance', title:`${row.purchaseCode} · ${uiText('退料核对')}`, meta:[maskSup(row.supplier),blocker && uiText(blocker)].filter(Boolean).join(' · '), when:blocker || '待核对', urgent:false, at:decision.at || row.disposedAt || '',
        target:{view:'payment-vouchers',id:blocker ? row.purchaseId : row.returnId,section:'payables'} });
    }
  }
  if (canRead('payment-vouchers') && can('vouchers:read') && can(MIST_FINANCE_SCOPES.voucher)) for (const lock of state.fxRecords || []) {
    if (lock.kind !== 'lock' || lock.reversed) continue;
    let remaining = 0;
    try { remaining = mistFxLockUsage(state, lock.id).remaining; } catch { continue; }
    if (!(remaining > 0)) continue;
    push({id:'fx-lock:'+lock.id,source:'finance',title:`${lock.ref} · ${remaining.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})} ${lock.currency}`,meta:lock.bankName,when:lock.settleBy || '',urgent:!!lock.settleBy && lock.settleBy <= addDays(today,3),at:lock.createdAt,due:lock.settleBy,target:{view:'payment-vouchers',id:lock.id,section:'accounts'}});
  }
  if (me && canRead('samples')) for (const loan of f.sampleMovements || []) {
    if (loan.kind !== 'lend' || sampleLoanRemaining(state, loan.id) <= 0) continue;
    // Legacy name-only loans are matched only when the company member list is unambiguous.
    const members = (state.members || []).filter(member => member.name === loan.person);
    const borrowerId = loan.borrowerId ?? (members.length === 1 ? members[0].userId : '');
    if (borrowerId !== me) continue;
    const sample = f.samples.find(sample => sample.id === loan.sampleId);
    if (!sample) continue;
    push({ id: 'sample-return:' + loan.id, source: 'task', title: maskFreeText(sample.name), meta: [`${sampleLoanRemaining(state, loan.id)} ${uiUnit(sample.unit)}`, loan.expectedReturn && `${uiText('应还')} ${loan.expectedReturn}`].filter(Boolean).join(' · '), when: '待归还', urgent: !!loan.expectedReturn && loan.expectedReturn < today,
      at: loan.at, due: loan.expectedReturn, target: { view: 'samples', id: sample.id, detail: 'full' } });
  }
  if (canRead('qc-workbench')) for (const task of state.fulfillment.qcTasks) {
    // 待认领/检验中只给专业 QC（qc:inspect，且有该业务线登记权）；业务主管虽有登记权但不是检验岗。
    const qcRole = can('qc:inspect') && can(`qc:${task.domain}_chain:write`), business = can('orders:write');
    const open = qcRole && task.state === 'pending', working = qcRole && task.state === 'working' && !!me && task.assigneeId === me;
    const source = task.source;
    const version = source.kind === 'version' ? state.versions.find(version => version.id === source.versionId && version.devId === source.devId) : undefined;
    const dev = source.kind === 'version' ? state.devs.find(dev => dev.id === source.devId) : undefined;
    const rejectedSample = business && !!me && task.kind === 'sample' && source.kind === 'version' && task.state === 'blocked'
      && state.fulfillment.qcReports.some(report => report.id === task.reportIds.at(-1) && report.result === 'reject')
      && !!version && !version.qcDecision && !version.archivedAt && !!dev && !dev.closure && dev.ownerId === me && canRead('development');
    const sampleBack = rejectedSample || business && task.kind === 'sample' && task.state === 'reported' && !sampleBusinessFinished(state, task)
      && (task.source.kind !== 'version' || canRead('development'));
    const productionBack = business && (task.kind === 'production' || task.kind === 'patrol') && (task.state === 'awaiting_business' || task.state === 'blocked');
    // A reported incoming lot waits for the warehouse to release or reject it.
    const incomingBack = can('inventory:write') && task.kind === 'incoming' && !!task.incoming && !task.incoming.releasedAt && (task.state === 'reported' || task.state === 'blocked');
    if (!open && !working && !sampleBack && !productionBack && !incomingBack) continue;
    const what = open ? '待认领' : working ? '检验中' : rejectedSample ? '检验不通过，待业务决定' : incomingBack ? (task.state === 'blocked' ? '来料不合格，待登记拒收' : '来料待放行入库') : task.kind === 'sample' ? task.source.kind === 'orderLine' && task.businessConfirmation?.result === 'approved' ? '待业务确认' : task.source.kind === 'orderLine' && state.orders.find(order => order.id === (task.source as { orderId: string }).orderId)?.governance?.contract.kind === 'external' ? '待客户确认' : '待需求方确认' : task.state === 'blocked' ? '检验不通过，待业务决定' : '检验结果待业务确认';
    push({ id: 'qc:' + task.id, source: 'qc', title: `${task.code} · ${uiText(what)}`, meta: [maskSup(task.factory), task.requestedBy && uiText('发起人') + ' ' + task.requestedBy].filter(Boolean).join(' · '),
      when: task.state === 'blocked' ? '已阻断' : open ? '待认领' : working ? '处理中' : '待确认', urgent: task.state === 'blocked' || (!!task.due && task.due <= today), at: task.due || task.createdAt, due: task.due || undefined,
      target: sampleBack && task.source.kind === 'version' ? { view: 'development/detail', id: task.source.devId, versionId: task.source.versionId } : { view: 'qc-workbench', id: task.id, detail: 'full' } });
  }
  if (me && canRead('shipments') && can('orders:write')) for (const plan of readShippingPlans(state)) {
    if (plan.state !== 'planned') continue;
    const customer = state.customers.find(row => row.id === plan.customerId);
    const belongsToMe = plan.ownerId === me
      || customer?.ownerId === me
      || plan.lines.some(line => state.orders.find(order => order.id === line.orderId)?.ownerId === me);
    if (!belongsToMe) continue;
    push({
      id: 'shipping-plan:' + plan.id,
      source: 'shipping',
      title: `${plan.code} · ${uiText('待转正式出运')}`,
      meta: [maskCust(plan.customer), plan.targetDate].filter(Boolean).join(' · '),
      when: '待转正式出运',
      urgent: !!plan.targetDate && plan.targetDate <= today,
      at: plan.targetDate || plan.createdAt,
      due: plan.targetDate || undefined,
      target: { view: 'shipments', section: 'plans', id: plan.id },
    });
  }
  if (canRead('shipments')) for (const shipment of state.fulfillment.shipments) {
    const domestic = isDomesticShipment(state, shipment);
    const stage = shipmentStage(state, shipment), logisticsDuty = can(MIST_LOGISTICS_DUTY);
    const intake = stage === 'intake' && logisticsDuty, preparing = stage === 'logistics' && logisticsDuty, departure = stage === 'departure' && logisticsDuty;
    const returned = stage === 'returned' && can('orders:write');
    const business = stage === 'business' && can('orders:write'), unsent = !domestic && stage === 'departed' && !shipment.documentsSentAt && can('orders:write');
    if (!intake && !returned && !preparing && !departure && !business && !unsent) continue;
    const action = intake ? '待物流接手' : returned ? '后勤已退回，待核对重提' : preparing ? (domestic ? '发货准备' : '单证准备') : departure ? (domestic ? '待发货' : shipment.mode === 'air' ? '待起飞' : '待离港') : business ? '待对客交单' : '单据待补交';
    const when = intake ? '待接手' : returned ? '已退回' : preparing ? '处理中' : departure ? (domestic ? '待发货' : shipment.mode === 'air' ? '待起飞' : '待离港') : '待交单';
    push({ id: 'shipping:' + shipment.id, source: 'shipping', title: `${shipment.code} · ${uiText(action)}`, meta: [maskCust(shipment.customer), returned && shipment.returned?.reason ? maskFreeText(shipment.returned.reason) : (unsent ? safeBusinessDate(shipment.departedAt) : shipment.plannedDate?.slice(0, 10))].filter(Boolean).join(' · '),
      when, urgent: returned || (!unsent && !!shipment.plannedDate && shipment.plannedDate <= today), at: (returned ? shipment.returned?.at : unsent ? shipment.departedAt : shipment.plannedDate) || '', due: unsent ? undefined : shipment.plannedDate || undefined,
      target: { view: 'shipments', id: shipment.id, detail: 'full' } });
  }
  if (canRead('payment-vouchers')) {
    const payablesAllowed = !options.payablesHidden;
    const requests = state.payables?.requests ?? [], since = addDays(today, -FINANCE_RETURN_DAYS);
    if(payablesAllowed&&me&&canRead('procurement')&&can(PAYMENT_REQUEST_SCOPES.create)&&Array.isArray(state.payables?.bills)&&Array.isArray(f.purchases)){
      const contracts=new Map(f.purchases.map(purchase=>[purchase.id,purchase]));
      let openBills: ReturnType<typeof payableBills> = [];
      try { openBills = payableBills(state, today); } catch { /* ignore malformed payable bills */ }
      for(const bill of openBills){
        if(bill.status==='void'||bill.held||bill.open<=0||!bill.lines.length)continue;
        // Only unambiguous source ownership yields a personal work item. This
        // reminder never assigns a mixed invoice, creates a request or pays it.
        if(bill.lines.some(line=>{const purchase=contracts.get(line.purchaseId);return !purchase||purchase.requesterId!==me||purchase.supplierId!==bill.supplierId||purchase.currency!==bill.currency;}))continue;
        if(requests.some(request=>request.purpose==='bill'&&request.requesterId===me&&request.state==='rejected'&&safeBusinessDate(request.decision?.at)>=since&&request.lines.some(line=>line.billId===bill.id)))continue;
        let available = 0;
        try { available = Math.max(0, exactNonNegativeMinor(bill.open) - billRequestedUnpaidMinor(state, bill.id)); } catch { continue; }
        if(!available)continue;
        const linkedAt=bill.lines.flatMap(line=>[line.linkedAt,state.payables?.settlements?.find(row=>row.id===line.settlementId)?.confirmation?.at]);
        const cancelledAt=requests.filter(request=>request.state==='cancelled'&&request.lines.some(line=>line.billId===bill.id)).map(request=>request.cancelled?.at);
        const readyAt=[bill.registeredAt,...linkedAt,...cancelledAt].filter((value):value is string=>!!value).sort().at(-1)||bill.invoiceDate||today;
        push({id:'bill-request:'+bill.id,source:'finance',title:`${bill.code} · ${uiText('待申请付款')}`,meta:[maskSup(bill.supplier),`${bill.currency} ${(available/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`].filter(Boolean).join(' · '),when:bill.overdue?'已逾期':'待申请',urgent:bill.overdue,at:readyAt,due:bill.due,target:{view:'payment-vouchers',id:bill.id,section:'payables'}});
      }
      // 预付款计划待申请：只提醒合同经办人；到计划付款日仍未申请即为逾期，避免供应商因未收到预付而不排产 / 不发货。
      let plans: ReturnType<typeof prepaymentPlans> = [];
      try { plans = prepaymentPlans(state); } catch { /* ignore malformed prepayment plans */ }
      for(const plan of plans){
        if(plan.state!=='active'||plan.stage!=='prepayment'||plan.available<=0||contracts.get(plan.purchaseId)?.requesterId!==me)continue;
        if(requests.some(request=>request.planId===plan.id&&request.state==='pending'))continue;
        const overdue=!!plan.due&&plan.due<today;
        push({id:'plan-request:'+plan.id,source:'finance',title:`${plan.code} · ${uiText('待申请预付款')}`,meta:[plan.purchaseCode,maskSup(plan.supplier),`${plan.currency} ${plan.available.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`].filter(Boolean).join(' · '),
          when:overdue?'已逾期':'待申请',urgent:overdue,at:plan.registeredAt||plan.due||today,...(plan.due?{due:plan.due}:{}),target:{view:'payment-vouchers',id:plan.id,section:'payables'}});
      }
    }
    const settlementFacts = state.payables?.settlements;
    if (payablesAllowed && me && canRead('procurement') && can(SETTLEMENT_SCOPES.submit) && Array.isArray(settlementFacts) && f.purchases && f.receipts) {
      for (const purchase of f.purchases) {
        if (purchase.state !== 'approved' || purchase.requesterId !== me) continue;
        const heldInvoice=state.payables?.bills.some(bill=>bill.state==='open'&&bill.lines.some(line=>line.purchaseId===purchase.id&&line.awaitingSettlement&&!line.settlementId));
        const formalFollowup=settlementFacts.some(row=>row.purchaseId===purchase.id&&['returned','reversed'].includes(row.state));
        let requiresSettlement = false;
        try { requiresSettlement = purchaseRequiresSettlementLink(state, purchase.id); } catch { continue; }
        if(!requiresSettlement&&!heldInvoice&&!formalFollowup)continue;
        if (settlementFacts.some(row => row.purchaseId === purchase.id && (row.state === 'pending' || row.state === 'confirmed' && row.final))) continue;
        let receipts: ReturnType<typeof settlementReceipts> = [];
        try { receipts = settlementReceipts(state, purchase.id).filter(row => !row.settled && row.receipt.quantity > 0); } catch { continue; }
        // 供应商已确认不再补发、实收已全部结算：提醒经办人提交最终结算结案，否则剩余预付无法退款或转抵。
        let closureBlocker: ReturnType<typeof shortClosureBlocker> = '';
        try { closureBlocker = shortClosureBlocker(state, purchase.id); } catch { continue; }
        if (!receipts.length && f.receipts.some(row => row.purchaseId === purchase.id && !row.reversed && (row.returns || []).some(back => !back.reversed && back.disposition === 'noReplace')) && !closureBlocker) {
          push({ id: 'settlement-close:' + purchase.id, source: 'finance', title: `${purchase.code} · ${uiText('待最终结算')}`, meta: [maskSup(purchase.supplier), uiText('供应商不再补发')].filter(Boolean).join(' · '),
            when: '待结算', urgent: false, at: f.receipts.filter(row => row.purchaseId === purchase.id && !row.reversed).flatMap(row => (row.returns || []).filter(back => !back.reversed && back.disposition === 'noReplace').map(back => back.date)).sort().at(-1) || '',
            target: { view: 'payment-vouchers', id: purchase.id, section: 'payables' } });
          continue;
        }
        if (!receipts.length) continue;
        const quantity = receipts.reduce((sum, row) => sum + row.receipt.quantity, 0);
        // Reuse the current receipt/settlement facts; this reminder never marks
        // goods accepted, creates a settlement or changes the contract due date.
        push({ id: 'settlement-submit:' + purchase.id, source: 'finance', title: `${purchase.code} · ${uiText('待结算')}`,
          meta: [maskSup(purchase.supplier), `${quantity.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${uiUnit(purchase.unit)}`].filter(Boolean).join(' · '),
          when: '待结算', urgent: false, at: receipts.map(row => row.receipt.date).sort().at(-1) || '',
          target: { view: 'payment-vouchers', id: purchase.id, section: 'payables' } });
      }
    }
    // 最终结算后仍有剩余预付（短交、结案）：提醒财务与供应商确认退款或转抵到其他合同。
    if (payablesAllowed && can('invoices:reconcile')) for (const settlement of state.payables?.settlements ?? []) {
      if (settlement.state !== 'confirmed' || !settlement.final) continue;
      let residual: ReturnType<typeof purchasePrepaymentReadback>;
      try { residual = purchasePrepaymentReadback(state, settlement.purchaseId); } catch { continue; }
      if (!(residual.residualAfterFinal > 0)) continue;
      push({ id: 'prepayment-residual:' + settlement.purchaseId, source: 'finance', title: `${settlement.purchaseCode} · ${uiText('剩余预付待处理')}`,
        meta: [maskSup(settlement.supplier), `${settlement.currency} ${residual.residualAfterFinal.toLocaleString('en-US', {minimumFractionDigits:2,maximumFractionDigits:2})}`].filter(Boolean).join(' · '),
        when: '待处理', urgent: false, at: settlement.confirmation?.at || settlement.submittedAt, target: {view:'payment-vouchers',id:settlement.id,section:'payables'} });
    }
    if (payablesAllowed && can(SETTLEMENT_SCOPES.confirm)) for (const settlement of state.payables?.settlements ?? []) {
      if (settlement.state !== 'pending') continue;
      const amountText = Number.isFinite(settlement.amount) ? `${settlement.currency} ${settlement.amount.toLocaleString('en-US', {minimumFractionDigits:2,maximumFractionDigits:2})}` : '';
      push({ id: 'settlement:' + settlement.id, source: 'finance', title: `${settlement.code} · ${uiText('待财务复核')}`,
        meta: [maskSup(settlement.supplier), settlement.purchaseCode, amountText].filter(Boolean).join(' · '),
        when: '待复核', urgent: false, at: settlement.submittedAt, target: {view:'payment-vouchers',id:settlement.id,section:'payables'} });
    }
    if (can('invoices:reconcile')) {
      const safeMinor = (value: unknown): number | null => {
        try { return mistMoneyMinor(value as number); } catch { return null; }
      };
      const reservedByReceipt = new Map<string, number>();
      try {
        for (const row of advanceBalances(state)) {
          const minor = safeMinor(row.remaining);
          if (minor === null) continue;
          const k = `${row.receiptId}\0${row.currency}`;
          reservedByReceipt.set(k, (reservedByReceipt.get(k) ?? 0) + minor);
        }
      } catch { /* ignore malformed advance balance so shell nav counts never crash */ }
      const customerLinkedReceiptIds = new Set<string>([
        ...(state.orderFunding?.assignments ?? []).filter(a => a.state === 'active').map(a => a.receiptId),
        ...(state.allocations ?? []).map(a => a.receiptId),
      ]);
      const factoryRecoveryReceiptIds = new Set<string>();
      for (const claim of state.platform?.claims ?? []) {
        for (const rec of claim.coordination?.recoveries ?? []) {
          for (const entry of rec.settlements ?? []) {
            if (entry.kind === 'receipt' && entry.receiptId) factoryRecoveryReceiptIds.add(entry.receiptId);
          }
        }
      }
      const maskReceiptPayer = (receipt: NonNullable<MistState['receipts']>[number]) => {
        if (!receipt.payer) return '';
        if (factoryRecoveryReceiptIds.has(receipt.id)) {
          return canReadSuppliers && !claimsHidden ? receipt.payer : uiText('已隐藏');
        }
        if (!canReadCustomers) return uiText('已隐藏');
        if (!customerLinkedReceiptIds.has(receipt.id) && (!canReadSuppliers || claimsHidden)) {
          return uiText('已隐藏');
        }
        return receipt.payer;
      };
      for (const receipt of state.receipts ?? []) {
        const receiptMinor = safeMinor(receipt.remaining);
        if (receiptMinor === null) continue;
        const display = financeReceiptDisplay(receipt, state.orderFunding?.assignments ?? [], state.allocations ?? []);
        const reserved = reservedByReceipt.get(`${receipt.id}\0${receipt.currency}`) ?? 0;
        const remaining = receiptMinor - reserved;
        if (remaining <= 0 || !['未认领', '匹配建议', '部分核销'].includes(display.label)) continue;
        push({ id: 'receipt:' + receipt.id, source: 'finance', title: `${maskReceiptPayer(receipt) || uiText('到账')} · ${display.label === '部分核销' ? `${receipt.currency} ${(remaining / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : uiText(display.label === '未认领' ? '到账未认领' : '匹配建议待确认')}`, meta: [`${receipt.currency} ${receipt.remaining.toLocaleString('en-US')}`, receipt.date].filter(Boolean).join(' · '),
          when: display.label, urgent: display.label === '未认领', at: receipt.date || '', target: { view: 'payment-vouchers', id: receipt.id } });
      }
    }
    if (canRead('invoices')&&can('invoices:write')) for (const invoice of (state.invoices ?? []).filter(isPendingFinanceMistInvoice))
      push({ id: 'invoice:' + invoice.id, source: 'finance', title: ui`${invoice.code} · 发票待财务确认`, meta: [maskCust(invoice.customer), invoice.order].filter(Boolean).join(' · '), when: '待确认', urgent: false, at: invoice.due || '',
        due: invoice.due || undefined, target: { view: 'invoices', section: 'pending', id: invoice.id } as MistTarget });
    if (payablesAllowed && can(MIST_FINANCE_SCOPES.voucher)) for (const request of requests) {
      if (request.state !== 'approved' || !(request.amount > 0) || request.purpose === 'bill' && !can(MIST_FINANCE_SCOPES.reconcile)) continue;
      // Approval returns to the original full request after a reversal; historical payment IDs are not a live balance.
      push({id:'payment-request:'+request.id,source:'finance',title:`${request.code} · ${uiText('待付款')}`,
        meta:[maskSup(request.supplier),`${request.currency} ${request.amount.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`].filter(Boolean).join(' · '),
        when:'待付款',urgent:false,at:request.decision?.at||request.submittedAt,target:{view:'payment-vouchers',id:request.id,section:'payables'}});
    }
    if (payablesAllowed) for (const request of requests.filter(item => item.state === 'rejected' && item.requesterId === me && safeBusinessDate(item.decision?.at) >= since)) {
      const resubmitted = requests.some(other => other.id !== request.id && other.submittedAt > request.submittedAt && other.state !== 'cancelled' && other.supplierId === request.supplierId && other.purpose === request.purpose
        && (other.purchaseId ?? other.settlementId ?? other.planId ?? '') === (request.purchaseId ?? request.settlementId ?? request.planId ?? ''));
      if (resubmitted) continue;
      push({ id: 'finance:' + request.id, source: 'finance', title: ui`${request.code} · 付款申请被退回`, meta: [maskSup(request.supplier), request.decision?.actor && '退回人 ' + request.decision.actor, maskFreeText(request.decision?.note)].filter(Boolean).join(' · '), when: '被退回', urgent: true, at: request.decision?.at || request.submittedAt, target: { view: 'payment-vouchers', id: request.id, section: 'payables' } });
    }
  }
    if (!canRead('payment-vouchers')&&canRead('invoices')&&can('invoices:write')) for (const invoice of (state.invoices ?? []).filter(isPendingFinanceMistInvoice))
      push({ id: 'invoice:' + invoice.id, source: 'finance', title: ui`${invoice.code} · 发票待财务确认`, meta: [maskCust(invoice.customer), invoice.order].filter(Boolean).join(' · '), when: '待确认', urgent: false, at: invoice.due || '',
        due: invoice.due || undefined, target: { view: 'invoices', section: 'pending', id: invoice.id } as MistTarget });
    if(canRead('invoices')&&can('invoices:write'))for(const invoice of state.invoices||[]){
      if(!isActiveMistInvoice(invoice)||invoice.receivableDueCondition?.kind!=='deliveryAcceptance'||invoice.dueConfirmation)continue;
      const document=state.fulfillment.documents.find(d=>d.id===invoice.sourceDocumentId&&d.invoiceId===invoice.id&&d.status==='issued'),shipment=state.fulfillment.shipments.find(s=>s.id===document?.shipmentId);
      const deliveryAt=invoice.receivableDueSource?(invoice.receivableDueSource.sourceCurrent?invoice.receivableDueSource.deliveryAt:undefined):shipment?.delivered?.at;if(!deliveryAt)continue;
      push({id:'invoice-due:'+invoice.id,source:'finance',title:ui`${invoice.code} · 待核对验收账期`,meta:[maskCust(invoice.customer),invoice.order].filter(Boolean).join(' · '),when:'待核对',urgent:false,at:deliveryAt,target:{view:'invoices',id:invoice.id}});
    }
  // fin63：报表订阅到期，提醒本人生成并发送（降级失去 reports:admin 时排除资金月报与订单毛利；缺少 sensitive:profit 时同样排除订单毛利）。
  if (me && canRead('reports')) for (const due of dueReportSchedules(state, me, today, can('reports:admin'), can('sensitive:profit'))) {
    push({ id: `report-schedule:${due.schedule.id}:${due.period}`, source: 'report', title: ui`发送${uiText(REPORT_SCHEDULE_KINDS[due.schedule.kind])}`, meta: due.schedule.to, when: '待发送', urgent: due.due < today, at: due.due, due: due.due, target: { view: 'reports', section: due.schedule.kind } as MistTarget });
  }
  // mar60：设了提醒的日程，按最大提前分钟数向前看（兼容提前 1 天/跨零点提醒），进入提醒窗口后列为待我处理，开始时刻过后自动消失。
  if (me && options.now && state.calendar) {
    const now = Date.parse(options.now);
    if (Number.isFinite(now)) {
      const maxRemindMinutes = state.calendar.reduce((max, ev) => {
        const m = typeof ev.remindMinutes === 'number' && Number.isFinite(ev.remindMinutes) && ev.remindMinutes > 0 ? ev.remindMinutes : 0;
        return m > max ? m : max;
      }, 0);
      const lookaheadDays = Math.min(31, Math.max(1, Math.ceil(maxRemindMinutes / 1440)));
      const rangeEnd = addDays(today, lookaheadDays);
      for (const event of expandRepeats(state.calendar, { rangeEnd })) {
        if (!event.remindMinutes || event.date < today || !calendarVisibleTo(event, me) || !/^\d{2}:\d{2}$/.test(event.time)) continue;
        const start = Date.parse(`${event.date}T${event.time}:00+08:00`);
        if (!Number.isFinite(start) || now < start - event.remindMinutes * 60000 || now > start) continue;
        const timeLabel = event.date === today ? event.time : `${event.date.slice(5)} ${event.time}`;
        push({ id: 'calendar:' + event.id, source: 'calendar', title: maskFreeText(event.title), meta: [timeLabel, event.participants?.length ? ui`${event.participants.length + 1} 人参加` : ''].filter(Boolean).join(' · '), when: '即将开始', urgent: true, at: `${event.date}T${event.time}`, due: event.date, target: { view: 'calendar', section: event.date } as MistTarget, module: 'calendar' });
      }
    }
  }
  // 每周一起：主管把上周团队周报生成并存档（服务端冻结此刻数据）；存档后自动消失。
  const weekly = canRead('dashboard') && can('relations:admin') ? pendingWeeklyArchive(state, me, today) : null;
  if (weekly) push({ id: 'report:' + weekly, source: 'report', title: ui`生成上周团队周报（${weekly.slice(5)} 至 ${addBusinessDays(weekly, 6).slice(5)}）`, meta: uiText('冻结上周数据存档，可复制或导出后自行发送'), when: '本周', urgent: false, at: addBusinessDays(weekly, 7),
    target: { view: 'dashboard', section: 'team-weekly' } as MistTarget });
  return items;
}

/** 我的全部待处理：派生事项 + 指定给我或我岗位的工作事项。侧栏、首页、模块页「待我处理」共用这一份。 */
export function mistMyWork(state: MistState | null | undefined, options: MistWorkOptions): MistWorkItem[] {
  const today = options.today;
  return [...mistWorkQueue(state, options), ...mistMyTasks(state, options).map(task => ({ id: 'task:' + task.id, source: 'task' as const, sourceLabel: MIST_WORK_SOURCE_LABEL.task, title: task.title, meta: task.due ? '期限 ' + task.due : '未定期限',
    when: !task.due ? '未定期限' : task.due < today ? '已逾期' : task.due === today ? '今天' : task.due.slice(5), urgent: !!task.due && task.due <= today, at: task.due, due: task.due || undefined, target: task.target, module: mistWorkModule(task.target?.view) }))];
}

/** 由邮件生成的跟进事项（任务本身已保存在公司）。 */
export function mistEmailFollowUpTaskIds(state: MistState | null | undefined) {
  return new Set((state?.email?.messages ?? []).flatMap(message => message.followUpTaskIds ?? []));
}

/**
 * 侧栏数字 = 各模块等我处理的条数（与模块页「待我处理」一致）；「我的工作」= 全部合计（含其他公司的审批）。
 * 存量、总数不计入；没有待办不显示。
 */
export function mistNavCounts(state: MistState | null | undefined, options: MistWorkOptions): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of mistMyWork(state, options)) { if (item.module !== 'cockpit') addToRecord(counts, item.module, 1); addToRecord(counts, 'cockpit', 1); }
  return counts;
}
