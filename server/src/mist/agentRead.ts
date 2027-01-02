import { createHash } from 'node:crypto';
import {developmentReferenceReadRows,developmentReferenceCaseReadRecord} from './developmentReferenceReadRecords';
/**
 * 工作助手业务读取（bambook_query / bambook_get / bambook_related）。
 * 只在“按当前执行者权限裁剪后的公司状态”上运行：仓储先按账号权限 ∩ 委托上限投影，这里再按对象类型的读权限复核一次。
 * 列表返回摘要；单对象在响应预算内返回完整结构，超限明确标记不完整；单对象附带它引用且本人可见的附件清单（名称、类型、大小），不返回图片/附件字节。
 */
import type { TokenPayload } from '../auth/service';
import { hasScope } from '../auth/permissionService';
import type { PermissionScope } from '../_shared/rolePermissionMatrix';
import type { MistState } from '../shared/mistWorkspace';
import { mistBusinessDate } from '../shared/mistBusinessClock';
import { emailSendEffectiveStatus, emailSendRecipients, emailVisibleScope } from '../shared/mistEmail';
import { developmentReopenSource } from '../shared/mistDevelopmentLifecycle';
import { quotationNeedsApproval, type MarketQuotation } from '../shared/mistMarket';
import { quotationLegacyConverted } from '../shared/mistQuotationLineConversion';
import { addToMap, mapNumber } from '../shared/numericMap';
import { billAdvanceCreditMinor, billDeductedMinor, billHeld, billPaidMinor, billPrepaymentCreditMinor, roundHalfUpDivBig, supplierPaymentUnallocatedMinor } from '../shared/mistPayables';
import { isActiveMistInvoice, isRecognizedMistInvoice, mistInvoiceBankChargeMinor, mistInvoiceWriteoffMinor, mistMoneyMinor, platformCreditAppliedMinor, safeSumMinor } from '../shared/mistWorkspacePure';
import { getFulfillmentReviews } from '../shared/mistFulfillment';
import { getMarketReviews } from '../shared/mistMarket';
import { getOrderGovernanceReviews } from '../shared/mistOrderGovernance';
import { getPayableReviews } from '../shared/mistPayables';
import { getPlatformReviews } from '../shared/mistPlatform';
import { getProductionIntakeReviews } from '../shared/mistProductionIntake';
import { getQcConcessionReviews } from '../shared/mistQcDisposition';
import type { MistReviewTask } from '../shared/mistReview';
import { getMistReviewTasks } from '../shared/mistReviewTasks';
import { getStockCountReviews } from '../shared/mistStockOperations';
import { buildRiskProjectionContext, calendarVisibleTo, canReadBomCost, canReadFabricCost, canReadProcurementPrice, canReadProductCost, canReadQuotationCost, canReadSupplierBank, canReadTarget, collectCompanyBankMaskHints, collectHiddenPartyNamesForActor, collectPureCustomerRelationIds, collectPureSupplierRelationIds, collectSupplierBankMaskHints, filterSupplierBankHintsForHuman, isAgentPrincipalLike, isPureCustomerRisk, isPureSupplierRisk, maskExplicitFabricCostText, maskExplicitProcurementPriceText, maskExplicitQuotationCostText, maskExplicitSwiftLabels, maskExplicitTaxBaseText, maskFabricCostText, maskInternalSupplyMarkupText, maskKnownBankHintsOnly, maskLabeledBankAccounts, maskProcurementPriceText, maskQuotationCostText, maskQuotationProfitText, maskSharedMailProseForActor, maskSharedMailStructuredForActor, maskSupplierBankSummary, maskSupplierBankTextWithHints, maskTaxBaseText, projectBomRecord, projectReviewTask, projectRiskRowForActor, projectRiskRowWithContext, rebateReceiptIds, redactClaimApprovalSnapshotJson, sanitizeApprovalFabricDetails, sanitizeFabricReviewReasonForMask, sanitizeQuotationFeedbackInputProfit, shouldMaskSharedMailForActor, stripApprovalMarginDetails } from './access';
import { billHasHistoricalVatSpecial, companyBankArchivePdfFileIds, hasTaxAmount, restrictedReviewFileIds, restrictedSensitiveFiles } from './filePrivacy';
import { sanitizeFabricReviewReason } from '../shared/mistFabricCosting';
import {agentCommandSources,unavailableCommandSources,type AgentGetContext,type AgentCommandSources} from './agentReadCommandSources';
import { isAgentActor } from './agentDelegation';
import { canMaintainCompany } from './companyLibrary';
import { MistApiError } from './errors';

type ObjectType = { type: string; label: string; scope: PermissionScope; extraScopes?: readonly PermissionScope[]; path: string[]; view: string; section?: string; linkId?: (row: any) => string | undefined; linkParams?: (row: any) => Record<string, string | undefined> | null; /** Rows that live inside parent records (generated documents) are flattened here instead of walked by `path`. */ flatten?: (state: MistState, actor?: TokenPayload) => any[]; /** Exclude config/member singletons from empty-query overview scans so coldStartHint stays accurate. */ excludeFromOverview?: true };

/** 首批可读对象。view 与前端路由一致，链接由页面用 go(view, id) 打开。 */
export const AGENT_OBJECT_TYPES: ObjectType[] = [
  { type: 'email', label: '邮件', scope: 'emails:read', path: ['email', 'messages'], view: 'emails' },
  { type: 'email_draft', label: '邮件草稿', scope: 'emails:read', path: ['email', 'drafts'], view: 'emails' },
  { type: 'email_send', label: '邮件发送记录', scope: 'emails:read', path: ['email', 'sends'], view: 'emails', linkId:r=>r.supersededById?undefined:r.status==='sent'?r.sentMessageId:r.id },
  { type: 'customer', label: '客户', scope: 'relations:read', path: ['customers'], view: 'crm' },
  { type: 'contact', label: '联系人', scope: 'relations:read', path: ['contacts'], view: 'crm', linkId: r => r.customerId },
  { type: 'relation', label: '关系档案', scope: 'relations:read', path: ['market', 'relations'], view: 'relations' },
  { type: 'order', label: '订单', scope: 'orders:read', path: ['orders'], view: 'orders/detail' },
  { type: 'order_line', label: '订单行', scope: 'orders:read', path: ['orderLines'], view: 'orders/detail', linkId: r => r.orderId },
  { type: 'internal_delivery', label: '内部交付', scope: 'orders:read', path: ['internalDeliveries'], view: 'orders/detail', linkId: r => r.orderId },
  { type: 'development', label: '开发单', scope: 'products:read', path: ['devs'], view: 'development/detail' },
  {type:'development_reference',label:'开发参考实物',scope:'products:read',path:['devs','sampleReferences'],view:'development/detail',section:'references',linkId:r=>r.devId,flatten:developmentReferenceReadRows},
  { type: 'development_draft', label: '开发草稿', scope: 'products:read', path: ['drafts'], view: 'development/new' },
  { type: 'dev_version', label: '开发版本', scope: 'products:read', path: ['versions'], view: 'development/detail', linkId: r => r.devId },
  { type: 'fabric_sourcing', label: '面料寻样', scope: 'products:read', path: ['fabrics'], view: 'development', section: 'sourcing' },
  { type: 'product', label: '产品档案', scope: 'products:read', path: ['market', 'products'], view: 'products' },
  { type: 'sample', label: '样品', scope: 'products:read', path: ['fulfillment', 'samples'], view: 'samples' },
  { type: 'sample_movement', label: '样品流转', scope: 'products:read', path: ['fulfillment', 'sampleMovements'], view: 'samples', linkId:r=>r.sampleId },
  { type: 'quotation', label: '报价', scope: 'quotations:read', path: ['market', 'quotations'], view: 'quotations' },
  { type: 'supplier', label: '供应商', scope: 'suppliers:read', path: ['market', 'suppliers'], view: 'suppliers' },
  { type: 'purchase', label: '采购合同', scope: 'procurement:read', path: ['fulfillment', 'purchases'], view: 'procurement' },
  { type: 'receipt', label: '收货记录', scope: 'procurement:read', path: ['fulfillment', 'receipts'], view: 'procurement', linkId: r => r.purchaseId },
  // 应付链：结算、票据、预付计划、付款申请、供应商付款、核销分配、预付退款/转抵。行级范围已由仓储投影裁剪（业务员只到本人采购），这里按 access.ts 应付分区双权限（invoices:read + vouchers:read）复核。
  { type: 'payable_settlement', label: '采购结算', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['payables', 'settlements'], view: 'payment-vouchers', section: 'payables' },
  { type: 'payable_bill', label: '供应商票据', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['payables', 'bills'], view: 'payment-vouchers', section: 'payables' },
  { type: 'payment_plan', label: '付款计划', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['payables', 'plans'], view: 'payment-vouchers', section: 'payables' },
  { type: 'payment_request', label: '付款申请', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['payables', 'requests'], view: 'payment-vouchers', section: 'payables' },
  { type: 'supplier_payment', label: '供应商付款', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['payables', 'payments'], view: 'payment-vouchers', section: 'payables' },
  { type: 'payment_allocation', label: '付款分配', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['payables', 'allocations'], view: 'payment-vouchers', section: 'payables', linkId: r=>r.supplierPaymentId },
  { type: 'payable_deduction', label: '索赔扣款', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['payables', 'deductions'], view: 'payment-vouchers', section: 'payables', linkId: r=>r.billId },
  { type: 'payable_reversal', label: '应付冲回', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['payables', 'reversals'], view: 'payment-vouchers', section: 'payables', linkId: r=>r.targetId },
  { type: 'prepayment_move', label: '预付退款/转抵', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['payables', 'prepaymentMoves'], view: 'procurement', linkId: r=>r.purchaseId },
  { type: 'production', label: '生产', scope: 'production:read', path: ['productions'], view: 'production-board' },
  // 质检、库存、装箱与报关：与 access.ts 对应读分区一致；行级范围由仓储投影裁剪。
  { type: 'qc_task', label: '质检任务', scope: 'qc:read', path: ['fulfillment', 'qcTasks'], view: 'qc-workbench' },
  { type: 'qc_report', label: '质检报告', scope: 'qc:read', path: ['fulfillment', 'qcReports'], view: 'qc-workbench', linkId: r => r.taskId },
  { type: 'warehouse', label: '仓库', scope: 'inventory:read', path: ['fulfillment', 'warehouses'], view: 'inventory' },
  { type: 'stock', label: '库存批次', scope: 'inventory:read', path: ['fulfillment', 'stock'], view: 'inventory' },
  { type: 'stock_movement', label: '库存流水', scope: 'inventory:read', path: ['fulfillment', 'stockMovements'], view: 'inventory', linkId: r => r.stockId },
  { type: 'stock_transfer', label: '库存调拨', scope: 'inventory:read', path: ['fulfillment', 'stockTransfers'], view: 'inventory' },
  { type: 'stock_count', label: '库存盘点', scope: 'inventory:read', path: ['fulfillment', 'stockCounts'], view: 'inventory' },
  { type: 'shipment', label: '出运', scope: 'shipments:read', path: ['fulfillment', 'shipments'], view: 'shipments' },
  { type: 'packing', label: '装箱单', scope: 'shipments:read', path: ['fulfillment', 'packing'], view: 'shipments', linkId: r => r.shipmentId },
  { type: 'shipping_terms', label: '出运条款', scope: 'shipments:read', path: ['fulfillment', 'shippingTerms'], view: 'shipments', linkId: r => r.orderId || r.id, flatten: state => ((state as any).fulfillment?.shippingTerms ?? []).filter((t: any) => t && (typeof t.id === 'string' || typeof t.orderId === 'string')).map((t: any) => ({ ...t, id: typeof t.id === 'string' ? t.id : t.orderId })) },
  { type: 'shipping_plan', label: '出运计划', scope: 'shipments:read', path: ['fulfillment', 'shippingPlans'], view: 'shipments', section: 'plans' },
  { type: 'customs', label: '报关单', scope: 'customs:read', path: ['fulfillment', 'customs'], view: 'customs' },
  // 出运单据（CI/PL/BL 等）：与报关与单证分区同一读权限；只给元数据与文件编号，不给文件字节，生成快照不入模型。
  { type: 'shipment_document', label: '出运单据', scope: 'customs:read', path: ['fulfillment', 'documents'], view: 'shipments', linkId: r => r.shipmentId },
  { type: 'opportunity', label: '商机', scope: 'crm:read', path: ['crm', 'opportunities'], view: 'crm' },
  // 报价单、PI/SC 生成记录：嵌在报价/订单记录内，按所属记录的读权限展开；只给文件元数据，不给快照与字节。
  { type: 'quotation_document', label: '报价单文件', scope: 'quotations:read', path: ['market', 'quotations'], view: 'quotations', linkId: r => r.quotationId, flatten: state => ((state as any).market?.quotations ?? []).flatMap((q: any) => (q.documents ?? []).map((d: any) => ({ ...d, quotationId: d.quotationId || q.id, code: q.code, kind: 'QUOTATION' }))) },
  { type: 'order_document', label: '订单合同文件', scope: 'orders:read', path: ['orders'], view: 'orders/detail', linkId: r => r.orderId, flatten: state => ((state as any).orders ?? []).flatMap((o: any) => (o.documents ?? []).map((d: any) => ({ ...d, orderId: o.id, code: d.number }))) },
  // 收款与核销链、锁汇结汇、信用证、询价、索样、报表订阅：读权限与 access.ts 读分区一致（收款/冲正/月结须同时具备 invoices:read 与 vouchers:read），路由与前端已注册视图对齐。
  { type: 'receipt_record', label: '客户收款', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['receipts'], view: 'payment-vouchers', section: 'receivables' },
  { type: 'receipt_allocation', label: '收款核销', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['allocations'], view: 'payment-vouchers', section: 'receivables', linkId: r => r.receiptId },
  { type: 'finance_reversal', label: '财务冲正', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['financeReversals'], view: 'payment-vouchers', section: 'receivables' },
  { type: 'customer_statement', label: '客户对账单', scope: 'invoices:read', path: ['customerStatements'], view: 'invoices', linkId: () => undefined, linkParams: r => (typeof r.customerId === 'string' && r.customerId ? { customerId: r.customerId } : null) },
  // 月结：记录以月份为键（无 id），读取时用月份作 id；与 access.ts receipts 分区对齐，要求 invoices:read + vouchers:read 双权限。
  { type: 'period_close', label: '月结', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['periodCloses'], view: 'payment-vouchers', section: 'accounts', flatten: state => ((state as any).periodCloses ?? []).filter((c: any) => c && typeof c.month === 'string').map((c: any) => ({ ...c, id: c.month, code: c.month, status: c.reopened ? 'reopened' : 'closed' })) },
  { type: 'bank_account', label: '公司银行账户', scope: 'vouchers:write', path: ['bankAccounts'], view: 'payment-vouchers', section: 'accounts' },
  { type: 'fx_record', label: '锁汇结汇', scope: 'vouchers:read', path: ['fxRecords'], view: 'payment-vouchers', section: 'accounts' },
  { type: 'letter_of_credit', label: '信用证', scope: 'customs:read', path: ['letterOfCredits'], view: 'customs', section: 'lc' },
  { type: 'rfq', label: '供应商询价', scope: 'procurement:read', path: ['rfqs'], view: 'procurement', section: 'rfq' },
  { type: 'sample_request', label: '客户索样', scope: 'products:read', path: ['sampleRequests'], view: 'samples', section: 'requests' },
  { type: 'report_schedule', label: '报表订阅', scope: 'reports:read', path: ['reportSchedules'], view: 'reports' },
  // 出口退税：嵌在 exportRebate 内，读权限 tax:read；计税基数由仓储投影按 sensitive:tax_base 脱敏（金额置 0，标 taxMasked），这里不另行处理。
  { type: 'rebate_rate', label: '退税率版本', scope: 'tax:read', path: ['exportRebate', 'rates'], view: 'customs', section: 'rebate' },
  { type: 'rebate_claim', label: '出口退税申报', scope: 'tax:read', path: ['exportRebate', 'claims'], view: 'customs', section: 'rebate' },
  { type: 'invoice', label: '发票', scope: 'invoices:read', path: ['invoices'], view: 'invoices' },
  { type: 'risk', label: '风险', scope: 'risk:read', path: ['platform', 'risks'], view: 'risks' },
  { type: 'claim', label: '售后案件', scope: 'aftersales:read', path: ['platform', 'claims'], view: 'claims' },
  // 面料工艺核价标准与原料参考价：有 sensitive:cost 返回完整标准与参考单价；仅具 pricing:read 时返回严格脱敏目录（仅 id/版本/有效标记/fiberKey/后整理及系列 id 名称，严禁泄露单价/工费/毛利/用毛率/保密供应商名）。
  { type: 'fabric_cost_standard', label: '面料核价标准', scope: 'pricing:read', path: ['platform', 'fabricCostStandards'], view: 'pricing' },
  { type: 'fabric_cost_material', label: '面料原料参考价', scope: 'pricing:read', path: ['platform', 'fabricCostMaterials'], view: 'pricing' },
  { type: 'fabric_cost_snapshot', label: '面料核价快照', scope: 'pricing:read', path: ['platform', 'fabricCostSnapshots'], view: 'pricing' },
  { type: 'bom', label: 'BOM 成本核算', scope: 'bom:read', path: ['platform', 'boms'], view: 'bom' },
  { type: 'order_expense', label: '订单费用', scope: 'invoices:read', extraScopes: ['vouchers:read'], path: ['orderCosts', 'expenses'], view: 'payment-vouchers', section: 'costs' },
  { type: 'customer_credit', label: '客户贷项通知单', scope: 'aftersales:read', path: ['platform', 'credits'], view: 'claims' },
  { type: 'customs_classification', label: '商品归类档案', scope: 'customs:read', path: ['fulfillment', 'customsClassifications'], view: 'customs', section: 'classifications' },
  { type: 'crm_followup', label: '客户跟进', scope: 'crm:read', path: ['crm', 'followUps'], view: 'crm', linkId: r => r.customerId },
  { type: 'calendar_event', label: '日程', scope: 'orders:read', path: ['calendar'], view: 'calendar' },
  {
    type: 'pending_review',
    label: '待审批事项',
    scope: 'orders:read',
    path: ['pendingReviews'],
    view: 'approvals',
    flatten: (state, actor) => {
      const isWildcardActor = Boolean(actor && actor.permissions?.includes('*'));
      let reviewTasks: MistReviewTask[];
      const hiddenSupNames = actor && !hasScope(actor, 'suppliers:read')
        ? [...new Set([...collectKnownSupplierNames(state), ...(AGENT_READ_STATE_HINTS.get(state)?.supplierNames ?? [])])].sort((a, b) => b.length - a.length)
        : undefined;
      const hiddenCustNames = actor && !hasScope(actor, 'relations:read')
        ? [...new Set([...collectHiddenPartyNamesForActor(state, actor).customerNames, ...(AGENT_READ_STATE_HINTS.get(state)?.customerNames ?? [])])].sort((a, b) => b.length - a.length)
        : undefined;
      const normalizedState = {
        ...state,
        orders: Array.isArray(state.orders) ? state.orders : [],
        orderLines: Array.isArray(state.orderLines) ? state.orderLines : [],
        productions: Array.isArray(state.productions) ? state.productions : [],
        fulfillment: {
          ...(state.fulfillment ?? {}),
          purchases: Array.isArray(state.fulfillment?.purchases) ? state.fulfillment.purchases : [],
          productionFacts: Array.isArray(state.fulfillment?.productionFacts) ? state.fulfillment.productionFacts : [],
          qcTasks: Array.isArray(state.fulfillment?.qcTasks) ? state.fulfillment.qcTasks : [],
          qcReports: Array.isArray(state.fulfillment?.qcReports) ? state.fulfillment.qcReports : [],
          stockCounts: Array.isArray(state.fulfillment?.stockCounts) ? state.fulfillment.stockCounts : [],
          shipments: Array.isArray(state.fulfillment?.shipments) ? state.fulfillment.shipments : [],
        },
        market: {
          ...(state.market ?? {}),
          quotations: Array.isArray(state.market?.quotations) ? state.market.quotations.map(q => quotationReadRecord(q, actor, hiddenSupNames, state, hiddenCustNames)) : [],
        },
        platform: {
          ...(state.platform ?? {}),
          risks: Array.isArray(state.platform?.risks) ? state.platform.risks : [],
          claims: Array.isArray(state.platform?.claims) ? state.platform.claims : [],
        },
        payables: state.payables
          ? {
              ...state.payables,
              requests: Array.isArray(state.payables.requests) ? state.payables.requests.map(r => paymentRequestReadRecord(r, actor, hiddenSupNames, state, hiddenCustNames)) : [],
            }
          : undefined,
      } as MistState;
      try {
        reviewTasks = getMistReviewTasks(normalizedState);
      } catch {
        reviewTasks = [];
        for (const collect of [
          getOrderGovernanceReviews,
          getFulfillmentReviews,
          getProductionIntakeReviews,
          getQcConcessionReviews,
          getStockCountReviews,
          getMarketReviews,
          getPlatformReviews,
          getPayableReviews,
        ]) {
          try {
            reviewTasks.push(...collect(normalizedState));
          } catch {
            // Isolate partial/malformed domain slices so healthy review sources still return.
          }
        }
      }
      const restrictedFiles = actor ? restrictedReviewFileIds(state, actor) : null;
      return reviewTasks
        .filter(task => task.status === 'pending')
        .flatMap(rawTask => {
          const task = actor ? projectReviewTask(state, rawTask, actor) : rawTask;
          const isReviewer = Boolean(actor && task.reviewerIds.includes(actor.userId) && hasScope(actor, task.requiredPermission as any));
          const isRequester = Boolean(actor && task.requesterId === actor.userId);
          const isSuperAdminObserver = Boolean(
            isWildcardActor
            && actor
            && (!actor.permissionCeiling || actor.permissionCeiling.includes('*') || hasScope(actor, rawTask.requiredPermission as any)),
          );
          if (actor && !isReviewer && !isRequester && !isSuperAdminObserver) return [];
          const visibleFileIds = task.fileIds?.length
            ? (restrictedFiles ? task.fileIds.filter(fid => !restrictedFiles.has(fid)) : task.fileIds)
            : [];
          return [{
            id: task.id,
            kind: task.kind,
            entityId: task.entityId,
            title: task.title,
            status: task.status,
            requesterId: task.requesterId,
            reviewerIds: task.reviewerIds,
            submittedAt: task.submittedAt,
            canReview: isReviewer,
            myRole: isReviewer ? 'reviewer' : isRequester ? 'requester' : 'observer',
            isPrimaryReviewer: isReviewer && task.reviewerIds[0] === actor?.userId,
            ...(task.roundNumber !== undefined ? { roundNumber: task.roundNumber } : {}),
            ...(task.signatureRequired ? { signatureRequired: true } : {}),
            target: task.target,
            details: task.details,
            ...(visibleFileIds.length ? { fileIds: visibleFileIds } : {}),
          }];
        });
    },
  },
  { type: 'todo_task', label: '待办事项', scope: 'orders:read', path: ['tasks'], view: 'cockpit' },
  { type: 'workspace_member', label: '团队成员', scope: 'orders:read', path: ['members'], view: 'settings', section: 'members', excludeFromOverview: true },
  {
    type: 'company_settings_summary',
    label: '公司基础设置',
    scope: 'orders:read',
    path: ['settings'],
    view: 'settings',
    excludeFromOverview: true,
    flatten: (state, actor) => {
      const profile = state.settings?.companyProfile;
      const hasCompanyProfile = Boolean(profile?.legalName?.trim() || profile?.englishName?.trim());
      const canRelations = !actor || hasScope(actor, 'relations:read');
      const canSuppliers = !actor || hasScope(actor, 'suppliers:read');
      const canProducts = !actor || hasScope(actor, 'products:read');
      const canBankAccounts = !actor || hasScope(actor, 'vouchers:write');
      const canEmails = !actor || hasScope(actor, 'emails:read');
      const canInvoices = !actor || hasScope(actor, 'invoices:read');
      const canPayables = !actor || (hasScope(actor, 'invoices:read') && hasScope(actor, 'vouchers:read'));
      const bankAccountCount = Array.isArray(state.bankAccounts) ? state.bankAccounts.length : 0;
      const hasBankAccount = Boolean(profile?.bankName?.trim() || profile?.bankAccount?.trim() || (canBankAccounts && bankAccountCount > 0));
      const reviewerCount = Array.isArray(state.reviewerIds) ? state.reviewerIds.length : 0;
      const sealCount = Array.isArray(state.seals) ? state.seals.length : 0;
      const memberCount = Array.isArray(state.members) ? state.members.length : 0;
      const invoices = Array.isArray(state.invoices) ? state.invoices : [];
      const openingInvoiceCount = invoices.filter((inv: any) => Boolean(inv?.opening)).length;
      const payableBills = Array.isArray(state.payables?.bills) ? state.payables.bills : [];
      const openingPayableBillCount = payableBills.filter((bill: any) => Boolean(bill?.opening)).length;
      const emailAccountCount = Array.isArray(state.email?.accounts) ? state.email.accounts.length : 0;
      const openingLedgerSummary = (canInvoices || canPayables)
        ? {
            ...(canInvoices ? { invoiceCount: invoices.length, openingInvoiceCount } : {}),
            ...(canPayables ? { payableBillCount: payableBills.length, openingPayableBillCount } : {}),
          }
        : undefined;
      return [{
        id: 'company-settings',
        name: profile?.legalName?.trim() || state.settings?.workspaceName || '公司基础设置',
        workspaceName: state.settings?.workspaceName ?? '',
        locale: state.settings?.locale ?? 'zh-CN',
        legalName: profile?.legalName ?? '',
        englishName: profile?.englishName ?? '',
        defaultCurrency: profile?.defaultCurrency ?? '',
        hasCompanyProfile,
        hasTaxId: Boolean(profile?.taxId?.trim()),
        hasCustomsCode: Boolean(profile?.customsCode?.trim()),
        hasBankAccount,
        ...(profile?.bankName?.trim() ? { bankName: profile.bankName.trim() } : {}),
        ...(profile?.bankAccount?.trim() ? { bankAccountMasked: maskAccountNo(profile.bankAccount) } : {}),
        businessClock: state.settings?.businessClock ?? null,
        reviewerCount,
        hasApprovalReviewers: reviewerCount > 0,
        sealCount,
        memberCount,
        ...(canRelations ? { customerCount: (state.customers ?? []).length } : {}),
        ...(canSuppliers ? { supplierCount: (state.market?.suppliers ?? []).length } : {}),
        ...(canProducts ? { productCount: (state.market?.products ?? []).length } : {}),
        ...(canBankAccounts ? { bankAccountCount } : {}),
        ...(canEmails ? { emailAccountCount } : {}),
        ...(openingLedgerSummary ? { openingLedgerSummary } : {}),
      }];
    },
  },
];

const LABEL_FIELDS = ['code', 'sku', 'name', 'title', 'label', 'style', 'subject'];
const TEXT_LIMIT = 300;
const GET_LIMIT = 16_000;
export const QUERY_LIMIT_MAX = 20;
export const MCP_QUERY_LIMIT_MAX = 30;
export const MAX_AGENT_QUERY_OFFSET = 100_000;
export const RELATED_LIMIT = 30;
const QUERY_RESULT_MAX = 20_000; // 留出公司等字段的空间，低于本机 Harness 的 24k 单工具上限。

function deny(code: string, message: string, status = 400): never { throw new MistApiError(code, message, status); }

function collectKnownSupplierNames(state: MistState): string[] {
  const activeCustomerNames = new Set(
    [
      ...(state.customers || []).map(c => (typeof c?.name === 'string' ? c.name.trim() : '')),
      ...(state.market?.relations || [])
        .filter(rel => Boolean(rel?.customerId))
        .flatMap(rel => [rel.name, ...(rel.supplierRelationSource ? (rel.supplierRelationSource.customerAliases || []) : (rel.aliases || []))]),
    ]
      .map(v => (typeof v === 'string' ? v.trim() : ''))
      .filter(Boolean),
  );
  const names = new Set<string>();
  const add = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const t = raw.trim();
    if (t.length >= 2 && !activeCustomerNames.has(t)) names.add(t);
  };
  for (const s of state.market?.suppliers || []) {
    add(s?.name);
    if (typeof s?.address === 'string' && s.address.trim().length >= 6) add(s.address);
  }
  for (const w of state.fulfillment?.warehouses || []) {
    if (w && (w.custodian === 'supplier' || Boolean(w.supplierId))) {
      add(w.name);
      if (typeof w.address === 'string' && w.address.trim().length >= 6) add(w.address);
    }
  }
  for (const r of state.market?.relations || []) {
    if (r && (r.supplierId || r.category === 'Supplier') && !r.customerId) {
      add(r.name);
      for (const a of r.aliases || []) add(a);
    } else if (r && r.customerId && r.supplierRelationSource) {
      add(r.supplierRelationSource.supplierName);
      for (const a of r.supplierRelationSource.relation?.aliases || []) add(a);
    }
  }
  for (const p of state.fulfillment?.purchases || []) {
    add((p as any)?.supplier);
    add((p as any)?.transferredTo?.supplier);
    add((p as any)?.transferredFrom?.supplier);
    for (const rev of (p as any)?.revisionHistory || []) add(rev?.snapshot?.supplier);
  }
  for (const t of state.fulfillment?.qcTasks || []) {
    add((t as any)?.factory);
    for (const d of (t as any)?.dispositions || []) add(d?.factory);
  }
  for (const pr of state.productions || []) add((pr as any)?.factory);
  for (const r of state.rfqs || []) {
    for (const q of (r as any)?.quotes || []) {
      add(q?.supplier);
      add(q?.supplierName);
    }
    add((r as any)?.award?.supplier);
  }
  for (const fs of state.fabrics || []) {
    add((fs as any)?.supplier);
    for (const c of (fs as any)?.candidates || []) add(c?.supplier);
  }
  for (const qItem of state.market?.quotations || []) {
    for (const snap of (qItem as any)?.costingSnapshots || []) add(snap?.supplier?.name);
  }
  for (const v of (state as any).versions || []) add(v?.factory);
  for (const d of state.devs || []) {
    add((d as any)?.factory);
    for (const tt of (d as any)?.trimTasks || []) {
      add(tt?.supplierName);
      add(tt?.supplier);
    }
  }
  const pb = state.payables;
  if (pb) {
    for (const list of [pb.bills, pb.settlements, pb.requests, pb.payments, pb.plans, pb.deductions, pb.prepaymentMoves]) {
      for (const item of list || []) add((item as any)?.supplier);
    }
  }
  for (const c of state.platform?.claims || []) {
    for (const n of c?.coordination?.notices || []) add((n as any)?.supplierName);
    for (const rec of c?.coordination?.recoveries || []) add((rec as any)?.supplierName);
  }
  for (const g of state.platform?.claimGoods || []) {
    for (const d of g?.repairDispatches || []) add((d as any)?.supplierName);
    for (const rp of g?.repairs || []) add((rp as any)?.supplierName);
  }
  for (const rec of state.fulfillment?.receipts || []) {
    add((rec as any)?.materialDelivery?.supplier);
    add((rec as any)?.materialDelivery?.supplierName);
  }
  for (const mv of state.fulfillment?.stockMovements || []) {
    add((mv as any)?.materialDelivery?.supplier);
    add((mv as any)?.materialDelivery?.supplierName);
  }
  for (const c of state.fulfillment?.customs || []) add((c as any)?.broker);
  return [...names].sort((a, b) => b.length - a.length);
}

function collectKnownCustomerNames(state: MistState, excludeActiveSuppliers = false): string[] {
  const activeSupplierNames = new Set<string>();
  if (excludeActiveSuppliers) {
    const addSup = (v: unknown) => {
      const n = typeof v === 'string' ? v.trim().toLowerCase() : '';
      if (n) activeSupplierNames.add(n);
    };
    for (const s of state.market?.suppliers || []) addSup(s?.name);
    for (const r of state.market?.relations || []) {
      if (!r?.supplierId && r?.category !== 'Supplier') continue;
      addSup(r.name);
      addSup((r as any).englishName);
      for (const a of r.aliases || []) addSup(a);
      if (r.supplierRelationSource) {
        addSup(r.supplierRelationSource.supplierName);
        for (const a of r.supplierRelationSource.relation?.aliases || []) addSup(a);
      }
    }
  }
  const names = new Set<string>();
  const add = (value: unknown) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed.length < 2 || trimmed === '已隐藏') return;
    if (excludeActiveSuppliers && activeSupplierNames.has(trimmed.toLowerCase())) return;
    names.add(trimmed);
  };
  for (const c of state.customers || []) add(c?.name);
  for (const r of state.market?.relations || []) {
    if (!r?.customerId && r?.category !== 'Customer') continue;
    if (excludeActiveSuppliers && r?.supplierId) continue;
    add(r.name);
    add((r as any).englishName);
    for (const alias of r.aliases || []) add(alias);
  }
  for (const o of state.orders || []) {
    if ((o as any)?.governance?.contract?.kind === 'internal') continue;
    add(o?.customer);
  }
  for (const q of state.market?.quotations || []) add((q as any)?.customer);
  for (const inv of state.invoices || []) add(inv?.customer);
  for (const sr of state.sampleRequests || []) {
    add(sr?.customer);
    add(sr?.recipient);
  }
  for (const lc of state.letterOfCredits || []) add(lc?.customer);
  for (const sh of state.fulfillment?.shipments || []) {
    add(sh?.customer);
    add((sh as any)?.consignee);
  }
  for (const st of state.fulfillment?.shippingTerms || []) add(st?.consignee);
  for (const sp of state.fulfillment?.shippingPlans || []) {
    add((sp as any)?.customer);
    add((sp as any)?.consignee);
  }
  for (const cs of state.customerStatements || []) add((cs as any)?.customer);
  for (const cr of state.platform?.credits || []) add((cr as any)?.customer);
  for (const dev of state.devs || []) add(dev?.customer);
  return [...names].sort((a, b) => b.length - a.length);
}

const SUPPLIER_TOKEN_ASCII_RE = /^[A-Za-z0-9_-]+$/;
const SUPPLIER_TOKEN_META_RE = /[.*+?^${}()|[\]\\]/g;
function redactSupplierTokens(text: string, supplierNames: readonly string[]): string {
  if (!text || !supplierNames.length) return text;
  const unique = [...new Set(supplierNames.map(n => (typeof n === 'string' ? n.trim() : '')).filter(n => n.length >= 2))]
    .sort((a, b) => b.length - a.length);
  if (!unique.length) return text;
  const patterns = unique.map(name => {
    const escaped = name.replace(SUPPLIER_TOKEN_META_RE, '\\$&');
    if (!SUPPLIER_TOKEN_ASCII_RE.test(name)) return escaped;
    return name.length >= 4
      ? `(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`
      : `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`;
  });
  return text.replace(new RegExp(patterns.join('|'), 'gi'), '已隐藏');
}

const AGENT_READ_STATE_HINTS = new WeakMap<MistState, { customerNames: string[]; supplierNames: string[] }>();
const AGENT_READ_SUPPLIER_BANK_HINTS = new WeakMap<MistState, { accountNos: string[]; swifts: string[] }>();
const AGENT_READ_COMPANY_BANK_HINTS = new WeakMap<MistState, { accountNos: string[]; swifts: string[] }>();

/** 挂载原始未投影态下收集的隐藏客户/供应商名表，供 agentRead 在已投影 workspace.state 上精确补全脱敏。 */
export function registerAgentReadHiddenPartyHints(
  state: MistState | null | undefined,
  hints: { customerNames: readonly string[]; supplierNames: readonly string[] },
): void {
  if (!state) return;
  AGENT_READ_STATE_HINTS.set(state, {
    customerNames: [...hints.customerNames],
    supplierNames: [...hints.supplierNames],
  });
}

/** 挂载原始未投影态下收集的供应商银行账号/SWIFT 提示，防止 aiReadView 剥离后 agentRead 脱敏退化为 No-Op。 */
export function registerAgentReadSupplierBankHints(
  state: MistState | null | undefined,
  hints: { accountNos: readonly string[]; swifts: readonly string[] },
): void {
  if (!state) return;
  AGENT_READ_SUPPLIER_BANK_HINTS.set(state, {
    accountNos: [...hints.accountNos],
    swifts: [...hints.swifts],
  });
}

/** 挂载原始未投影态下收集的公司银行账号/SWIFT 提示，防止 aiReadView 剥离后 Agent 读视图脱敏退化。 */
export function registerAgentReadCompanyBankHints(
  state: MistState | null | undefined,
  hints: { accountNos: readonly string[]; swifts: readonly string[] },
): void {
  if (!state) return;
  AGENT_READ_COMPANY_BANK_HINTS.set(state, {
    accountNos: [...hints.accountNos],
    swifts: [...hints.swifts],
  });
}

function resolveAgentReadSupplierBankHints(state: MistState | undefined): { accountNos: string[]; swifts: string[] } | null {
  if (!state) return null;
  const local = collectSupplierBankMaskHints(state);
  const registered = AGENT_READ_SUPPLIER_BANK_HINTS.get(state);
  if (!registered) return local;
  return {
    accountNos: [...new Set([...local.accountNos, ...registered.accountNos])],
    swifts: [...new Set([...local.swifts, ...registered.swifts])],
  };
}

function resolveAgentReadCompanyBankHints(state: MistState | undefined): { accountNos: string[]; swifts: string[] } | null {
  if (!state) return null;
  const local = collectCompanyBankMaskHints(state);
  const registered = AGENT_READ_COMPANY_BANK_HINTS.get(state);
  if (!registered) return local;
  return {
    accountNos: [...new Set([...local.accountNos, ...registered.accountNos])],
    swifts: [...new Set([...local.swifts, ...registered.swifts])],
  };
}

function rows(state: MistState, type: ObjectType, actor?: TokenPayload): any[] {
  const hasConfiguredEmailAccounts = (state.email?.accounts?.length ?? 0) > 0;
  const emailScope = actor && hasConfiguredEmailAccounts ? emailVisibleScope(state.email, actor.userId) : null;
  const rawHints = AGENT_READ_STATE_HINTS.get(state);
  const hiddenSupplierNames = actor && !hasScope(actor, 'suppliers:read')
    ? [...new Set([...collectKnownSupplierNames(state), ...(rawHints?.supplierNames ?? [])])].sort((a, b) => b.length - a.length)
    : undefined;
  const hiddenCustomerNames = actor && !hasScope(actor, 'relations:read')
    ? [...new Set([...collectKnownCustomerNames(state, hasScope(actor, 'suppliers:read')), ...(rawHints?.customerNames ?? [])])].sort((a, b) => b.length - a.length)
    : undefined;
  const isEmailTargetVisible = (target?: { view?: string; id?: string }): boolean =>
    !(target?.view === 'emails' && target.id && emailScope && !emailScope.entityIds.has(target.id));
  if (type.flatten) return type.flatten(state, actor).filter(r => r && typeof r === 'object' && typeof r.id === 'string').map(row => mailReadRecord(type.type, row, actor, hiddenSupplierNames, state, undefined, hiddenCustomerNames));
  if (type.type === 'workspace_member') {
    const rawMembers = Array.isArray(state.members) ? state.members : [];
    const groupMap = new Map<string, string[]>();
    for (const assignment of state.memberGroups ?? []) {
      if (assignment && typeof assignment.userId === 'string' && Array.isArray(assignment.groups)) {
        groupMap.set(assignment.userId, [...assignment.groups]);
      }
    }
    return rawMembers
      .filter((m: any) => m && typeof m === 'object' && (typeof m.userId === 'string' || typeof m.id === 'string'))
      .map((m: any) => {
        const uid = typeof m.userId === 'string' && m.userId ? m.userId : String(m.id);
        return {
          id: uid,
          userId: uid,
          name: typeof m.name === 'string' ? m.name : uid,
          groups: groupMap.get(uid) ?? [],
        };
      });
  }
  if (type.type === 'todo_task') {
    const rawTasks = Array.isArray(state.tasks) ? state.tasks : [];
    return rawTasks
      .filter((task: any) => {
        if (!task || typeof task !== 'object' || typeof task.id !== 'string') return false;
        if (!actor) return true;
        if (task.target && (!canReadTarget(actor, task.target) || !isEmailTargetVisible(task.target))) return false;
        const assignedDirect = Array.isArray(task.assigneeIds) && task.assigneeIds.includes(actor.userId);
        if (task.kind === 'personal' || task.kind === 'account-handover') return assignedDirect;
        if (task.kind === 'supervision') {
          return assignedDirect || task.nudge?.byId === actor.userId || hasScope(actor, 'relations:admin');
        }
        const assignedByRole = typeof task.permission === 'string' && Boolean(task.permission)
          && !task.permission.endsWith(':read')
          && hasScope(actor, task.permission as PermissionScope);
        const hasSpecificAssignees = Array.isArray(task.assigneeIds) && task.assigneeIds.length > 0;
        if (hasSpecificAssignees) return assignedDirect || assignedByRole;
        return assignedByRole || !task.permission;
      })
      .map((row: any) => mailReadRecord(type.type, row, actor, hiddenSupplierNames, state, undefined, hiddenCustomerNames));
  }
  if (type.type === 'calendar_event') {
    const rawEvents = Array.isArray(state.calendar) ? state.calendar : [];
    return rawEvents
      .filter((ev: any) => {
        if (!ev || typeof ev !== 'object' || typeof ev.id !== 'string') return false;
        if (!actor) return true;
        return calendarVisibleTo(ev, actor.userId)
          && (!ev.target || (canReadTarget(actor, ev.target) && isEmailTargetVisible(ev.target)));
      })
      .map((row: any) => mailReadRecord(type.type, row, actor, hiddenSupplierNames, state, undefined, hiddenCustomerNames));
  }
  if (type.type === 'crm_followup') {
    const rawFollowUps = Array.isArray(state.crm?.followUps) ? state.crm.followUps : [];
    const emailTaskToMsgId = new Map<string, string>();
    for (const task of state.tasks ?? []) {
      if (task?.id && task.target?.view === 'emails' && typeof task.target.id === 'string' && task.target.id) {
        emailTaskToMsgId.set(task.id, task.target.id);
      }
    }
    return rawFollowUps
      .filter((f: any) => {
        if (!f || typeof f !== 'object' || typeof f.id !== 'string') return false;
        if (!actor) return true;
        const srcEmailId = f.sourceEmailId || (f.nextTaskId ? emailTaskToMsgId.get(f.nextTaskId) : undefined);
        if (!srcEmailId) return true;
        if (!hasScope(actor, 'emails:read')) return false;
        if (hasConfiguredEmailAccounts && (!emailScope || !emailScope.entityIds.has(srcEmailId))) return false;
        return true;
      })
      .map((row: any) => mailReadRecord(type.type, row, actor, hiddenSupplierNames, state, undefined, hiddenCustomerNames));
  }
  if ((type.type === 'email' || type.type === 'email_draft' || type.type === 'email_send') && emailScope) {
    const scopedList = type.type === 'email'
      ? emailScope.messages
      : type.type === 'email_draft'
        ? emailScope.drafts
        : emailScope.sends;
    return (scopedList ?? [])
      .filter((r: any) => r && typeof r === 'object' && typeof r.id === 'string')
      .map((row: any) => mailReadRecord(type.type, row, actor, hiddenSupplierNames, state, undefined, hiddenCustomerNames));
  }
  if (type.type === 'shipping_plan') {
    const list = (state.fulfillment as { shippingPlans?: unknown[] } | undefined)?.shippingPlans ?? [];
    return Array.isArray(list) ? list.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string').map(row => mailReadRecord(type.type, row, actor, hiddenSupplierNames, state, undefined, hiddenCustomerNames)) : [];
  }
  let value: any = state;
  for (const key of type.path) value = value?.[key];
  if (!Array.isArray(value)) return [];
  const hiddenRebateReceipts = type.type === 'receipt_record' && actor && !hasScope(actor, 'sensitive:tax_base')
    ? rebateReceiptIds(state)
    : null;
  const hidePureSupplierRelations = type.type === 'relation' && actor && !hasScope(actor, 'suppliers:read');
  const hidePureCustomerRelations = type.type === 'relation' && actor && !hasScope(actor, 'relations:read');
  const pureSupplierRiskRelationIds = type.type === 'risk' && actor && !hasScope(actor, 'suppliers:read')
    ? collectPureSupplierRelationIds(state)
    : null;
  const pureCustomerRiskRelationIds = type.type === 'risk' && actor && !hasScope(actor, 'relations:read')
    ? collectPureCustomerRelationIds(state)
    : null;
  const riskMaskCtx = type.type === 'risk' && actor ? buildRiskProjectionContext(state, actor) : null;
  return value
    .filter(r => r && typeof r === 'object' && typeof r.id === 'string'
      && (!hiddenRebateReceipts || !hiddenRebateReceipts.has(r.id))
      && (!hidePureSupplierRelations || !(r.category === 'Supplier' || (Boolean(r.supplierId) && !r.customerId)))
      && (!hidePureCustomerRelations || !(r.category === 'Customer' || (Boolean(r.customerId) && !r.supplierId)))
      && (!pureSupplierRiskRelationIds || !isPureSupplierRisk(r, pureSupplierRiskRelationIds))
      && (!pureCustomerRiskRelationIds || !isPureCustomerRisk(r, pureCustomerRiskRelationIds)))
    .map(row => mailReadRecord(type.type, row, actor, hiddenSupplierNames, state, riskMaskCtx, hiddenCustomerNames));
}
/** Only public mail facts are model-visible; request keys and the record-level transport response stay internal. */
const DOCUMENT_CONTENT_LIMIT = 2_000;
/** Shipment documents expose facts and file ids only; generated snapshots carry full party/price tables and stay out of the model context. */
function documentReadRecord(row:any,actor?:TokenPayload,state?:MistState,hiddenSupplierNames?:readonly string[],hiddenCustomerNames?:readonly string[]){
  const red=actor?createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames):null;
  const isAgent=Boolean(red?.isAgent);
  const hideCompanyBank=isAgent;
  const hideCustomer=Boolean(red?.hideCustomer);
  const bankPdfIds=hideCompanyBank&&state?companyBankArchivePdfFileIds(state):null;
  const isInternalDoc=Boolean(
    state && (
      (row.orderId && state.orders?.some(o=>o.id===row.orderId&&o.governance?.contract?.kind==='internal')
        && (!row.shipmentId || state.fulfillment?.shipments?.some(sh=>sh.id===row.shipmentId&&sh.lines?.length&&sh.lines.every(l=>state.orders?.some(o=>o.id===l.orderId&&o.governance?.contract?.kind==='internal')))))
      || (!row.orderId && row.shipmentId && state.fulfillment?.shipments?.some(sh=>sh.id===row.shipmentId&&sh.lines?.length&&sh.lines.every(l=>state.orders?.some(o=>o.id===l.orderId&&o.governance?.contract?.kind==='internal'))))
    ),
  );
  const maskDocText=(value:string):string=>red?.active?red.redact(value):value;
  const rawContent=typeof row.content==='string'?row.content:'';
  const safeContent=maskDocText(rawContent);
  const safeTitle=typeof row.title==='string'?maskDocText(row.title):row.title;
  const safeExternalRef=typeof row.externalRef==='string'&&row.externalRef.trim()?maskDocText(row.externalRef):'';
  const safeFileIds=hideCustomer&&!isInternalDoc
    ? (Array.isArray(row.fileIds)?[]:row.fileIds)
    : Array.isArray(row.fileIds)&&bankPdfIds
      ? row.fileIds.filter((fid:string)=>!bankPdfIds.has(fid))
      : row.fileIds;
  return{id:row.id,shipmentId:row.shipmentId,orderId:row.orderId,type:row.type,number:row.number,version:row.version,title:safeTitle,status:row.status,dueDate:row.dueDate,createdAt:row.createdAt,issuedAt:row.issuedAt,invoiceId:row.invoiceId,fileIds:safeFileIds,
    ...(safeExternalRef?{externalRef:safeExternalRef}:{}),
    generated:Array.isArray(row.generated)?row.generated.map((g:any)=>({
      id:g.id,kind:g.kind,number:g.number,
      fileId:(bankPdfIds?.has(g.fileId)||(hideCustomer&&!isInternalDoc))?'':g.fileId,
      fileName:typeof g.fileName==='string'
        ? (hideCustomer&&!isInternalDoc
            ? `${g.number||row.number||g.kind||'DOC'}.pdf`
            : maskDocText(g.fileName))
        : g.fileName,
      sha256:g.sha256,bytes:g.bytes,generatedAt:g.generatedAt,sealed:!!g.sealUseId,
    })):[],
    ...(row.externalIssue?{externalIssue:{issuer:typeof row.externalIssue.issuer==='string'?maskDocText(row.externalIssue.issuer):row.externalIssue.issuer,at:row.externalIssue.at}}:{}),
    ...(row.financeRejection?{financeRejection:{reason:typeof row.financeRejection.reason==='string'?maskDocText(row.financeRejection.reason):row.financeRejection.reason,at:row.financeRejection.at}}:{}),
    content:safeContent.slice(0,DOCUMENT_CONTENT_LIMIT),...(safeContent.length>DOCUMENT_CONTENT_LIMIT?{contentTruncated:true}:{})};
}
/** Generated quotation / order files: file facts only; the stored snapshot holds prices, parties and terms and stays out of the model context. */
function generatedFileReadRecord(row:any,actor?:TokenPayload,state?:MistState,hiddenSupplierNames?:readonly string[],hiddenCustomerNames?:readonly string[]){
  const red=actor?createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames):null;
  const isAgent=Boolean(red?.isAgent);
  const hideCompanyBank=isAgent;
  const hideCustomer=Boolean(red?.hideCustomer);
  const isInternalOrder=Boolean(row.orderId&&state?.orders?.some(o=>o.id===row.orderId&&o.governance?.contract?.kind==='internal'));
  const bankPdfIds=hideCompanyBank&&state?companyBankArchivePdfFileIds(state):null;
  const clearCustomerFile=hideCustomer&&!isInternalOrder&&Boolean(row.orderId||row.quotationId);
  const safeFileId=(bankPdfIds?.has(row.fileId)||clearCustomerFile)?'':row.fileId;
  const redactText=(s:string)=>red?.active?red.redact(s):s;
  const safeFileName=typeof row.fileName==='string'
    ? (hideCustomer&&!isInternalOrder
        ? (row.quotationId
            ? `${row.code||row.number||'QUOT'}-v${row.version??1}.pdf`
            : `${row.number||row.code||row.kind||'DOC'}.pdf`)
        : redactText(row.fileName))
    : row.fileName;
  const safeExternalRef=typeof row.externalRef==='string'&&row.externalRef.trim()?redactText(row.externalRef):'';
  return{id:row.id,...(row.quotationId?{quotationId:row.quotationId}:{}),...(row.orderId?{orderId:row.orderId}:{}),code:row.code,kind:row.kind??row.orderKind,number:row.number,...(safeExternalRef?{externalRef:safeExternalRef}:{}),revision:row.revision,version:row.version,draft:row.draft,fileId:safeFileId,fileName:safeFileName,sha256:row.sha256,bytes:row.bytes,templateVersion:row.templateVersion,generatedAt:row.generatedAt,generatedBy:row.generatedBy,sealed:!!row.sealUseId};
}
/** Bank account numbers are masked to the last four digits (short/masked inputs collapse to ****); everything else stays readable. */
function maskAccountNo(raw:unknown){
  const compact=typeof raw==='string'?raw.replace(/[\s-]+/g,''):'';
  if(!compact)return'';
  if(/^\*+$/.test(compact))return'****';
  return compact.length<=4?'****':'****'+compact.slice(-4);
}
function bankAccountReadRecord(row:any,actor?:TokenPayload,state?:MistState,hiddenSupplierNames?:readonly string[],hiddenCustomerNames?:readonly string[]){
  const hideCustomer=!actor||!hasScope(actor,'relations:read');
  const hideSupplier=!actor||!hasScope(actor,'suppliers:read');
  const bankHints=state?resolveAgentReadCompanyBankHints(state):null;
  const supplierBankHints=state?resolveAgentReadSupplierBankHints(state):null;
  const redact=(s:string)=>{
    let out=s;
    const allAcc=[...(bankHints?.accountNos??[]),...(supplierBankHints?.accountNos??[])];
    const allSw=[...(bankHints?.swifts??[]),...(supplierBankHints?.swifts??[])];
    if(allAcc.length||allSw.length)out=maskSupplierBankTextWithHints(out,allAcc,allSw);
    out=maskSupplierBankSummary(out);
    if(hideCustomer&&hiddenCustomerNames?.length)out=redactSupplierTokens(out,hiddenCustomerNames);
    if(hideSupplier&&hiddenSupplierNames?.length)out=redactSupplierTokens(out,hiddenSupplierNames);
    return out;
  };
  return{
    ...row,
    accountNo:maskAccountNo(row.accountNo),
    ...('swift' in row?{swift:''}:{}),
    ...(typeof row.name==='string'&&row.name?{name:redact(row.name)}:{}),
    ...(typeof row.bankName==='string'&&row.bankName?{bankName:redact(row.bankName)}:{}),
    ...(row.closed&&typeof row.closed==='object'&&typeof row.closed.reason==='string'&&row.closed.reason
      ? {closed:{...row.closed,reason:redact(row.closed.reason)}}
      : {}),
  };
}
/** Supplier bank accounts mask active account numbers to the last four digits, mask swift, and hide historical replaced/disabled account numbers and swift codes. */
function supplierReadRecord(row:any,actor?:TokenPayload,state?:MistState,hiddenSupplierNames?:readonly string[],hiddenCustomerNames?:readonly string[]){
  const red=actor?createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames):null;
  const mask=(v:unknown)=>typeof v==='string'&&v&&red?.active?red.redact(v):v;
  const next:any={
    ...row,
    ...(typeof row.name==='string'&&row.name&&red?.active?{name:mask(row.name)}:{}),
    ...(typeof row.address==='string'&&row.address&&red?.active?{address:mask(row.address)}:{}),
    ...(typeof row.note==='string'&&row.note&&red?.active?{note:mask(row.note)}:{}),
    ...(typeof row.remark==='string'&&row.remark&&red?.active?{remark:mask(row.remark)}:{}),
    ...(typeof row.summary==='string'&&row.summary&&red?.active?{summary:mask(row.summary)}:{}),
    ...(typeof row.contact==='string'&&row.contact&&red?.active?{contact:mask(row.contact)}:{}),
    ...(Array.isArray(row.contacts)&&red?.active?{
      contacts:row.contacts.map((ct:any)=>!ct||typeof ct!=='object'?ct:{
        ...ct,
        ...(typeof ct.name==='string'&&ct.name?{name:mask(ct.name)}:{}),
        ...(typeof ct.role==='string'&&ct.role?{role:mask(ct.role)}:{}),
        ...(typeof ct.note==='string'&&ct.note?{note:mask(ct.note)}:{}),
      }),
    }:{}),
  };
  if(!Array.isArray(row.bankAccounts))return next;
  return{
    ...next,
    bankAccounts:row.bankAccounts.map((account:any)=>{
      if(!account||typeof account!=='object')return account;
      const historical=account.state==='replaced'||account.state==='disabled';
      const {swift,accountNo,verification:_verification,disableReason:_disableReason,...rest}=account;
      const maskedRest=red?.active?{
        ...rest,
        ...(typeof rest.bankName==='string'&&rest.bankName?{bankName:mask(rest.bankName)}:{}),
        ...(typeof rest.accountName==='string'&&rest.accountName?{accountName:mask(rest.accountName)}:{}),
        ...(typeof rest.branch==='string'&&rest.branch?{branch:mask(rest.branch)}:{}),
        ...(typeof rest.note==='string'&&rest.note?{note:mask(rest.note)}:{}),
      }:rest;
      if(historical){
        return{...maskedRest,accountNo:typeof accountNo==='string'&&accountNo.trim()?'****':''};
      }
      return{
        ...maskedRest,
        accountNo:maskAccountNo(accountNo),
        ...(typeof swift==='string'&&swift.trim()?{swift:'****'}:{}),
      };
    }),
  };
}
const SENSITIVE_PAYEE_LABEL_RE=/账户|账号|SWIFT|BIC|Bank\s+Account|IBAN|Account\s+No/i;
const SENSITIVE_PAYEE_VALUE_RE=/(?<![A-Za-z0-9])(?:SWIFT(?:\s*\/\s*BIC|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]+|BIC(?:\s*\/\s*SWIFT|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]{6,15}(?![A-Za-z0-9-]))/i;
const AGENT_SWIFT_OR_BIC_INLINE_RE=/(?<![A-Za-z0-9])(?:SWIFT(?:\s*\/\s*BIC|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]+|BIC(?:\s*\/\s*SWIFT|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]{6,15}(?![A-Za-z0-9-]))/gi;
const AGENT_SWIFT_OR_BIC_SEG_RE=/^(?:SWIFT(?:\s*\/\s*BIC|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]+|BIC(?:\s*\/\s*SWIFT|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]{6,15})$/i;
const MIN_SUBSTRING_SECRET_LEN=6;
const MAX_COMPACT_SECRET_LEN=128;
function escapeRegExp(s:string){return s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}
function maskWithOptionalSpaces(text:string,compactSecret:string,replacement:string){
  const normalized=compactSecret.replace(/[\s-]+/g,'');
  if(!normalized||normalized.length>MAX_COMPACT_SECRET_LEN||/^\*+$/.test(normalized))return text;
  return text.replace(new RegExp([...normalized].map(escapeRegExp).join('[\\s-]*'),'gi'),replacement);
}
/** Linear-time split for a trailing single-level parenthetical note (CN or ASCII) without regex backtracking. */
function splitTrailingNote(value:string):[string,string]{
  let end=value.length;
  while(end>0&&/\s/.test(value[end-1]))end--;
  if(end===0)return[value,''];
  const close=value[end-1];
  const open=close==='）'?'（':close===')'?'(':'';
  if(!open)return[value,''];
  for(let idx=end-2;idx>=0;idx--){
    const ch=value[idx];
    if(ch===close)return[value,''];
    if(ch===open)return[value.slice(0,idx),value.slice(idx)];
  }
  return[value,''];
}
/** Linear-time extraction of prefix before a trailing SWIFT/BIC token without `(.*?)\s+` backtracking. */
function splitInlineSwift(seg:string):string|null{
  let i=seg.length-1;
  if(i<0||!/[A-Za-z0-9-]/.test(seg[i]))return null;
  const codeLast=i;
  while(i>=0&&/[A-Za-z0-9-]/.test(seg[i]))i--;
  const codeLen=codeLast-i;
  const codeEnd=i;
  while(i>=0&&/[:：\s]/.test(seg[i]))i--;
  if(i===codeEnd||i<2)return null;
  const beforeCode=seg.slice(0,i+1);
  const upper=beforeCode.toUpperCase();
  const matchEndToken=(tokens:string[]):number=>{
    for(const tok of tokens){
      if(upper.endsWith(tok))return beforeCode.length-tok.length;
    }
    return -1;
  };
  let kwStart=-1;
  let isBareBic=false;
  const suffixPos=matchEndToken(['CODE','BIC','SWIFT']);
  if(suffixPos>=0){
    const tail=upper.slice(suffixPos);
    if(tail==='CODE'){
      let j=suffixPos-1;
      while(j>=0&&/[\s-]/.test(beforeCode[j]))j--;
      const head=upper.slice(0,j+1);
      if(head.endsWith('SWIFT'))kwStart=j+1-5;
      else if(head.endsWith('BIC')&&codeLen>=6&&codeLen<=15)kwStart=j+1-3;
    }else if(tail==='BIC'){
      let j=suffixPos-1;
      while(j>=0&&/\s/.test(beforeCode[j]))j--;
      if(j>=0&&beforeCode[j]==='/'){
        j--;
        while(j>=0&&/\s/.test(beforeCode[j]))j--;
        if(upper.slice(0,j+1).endsWith('SWIFT'))kwStart=j+1-5;
      }else if(codeLen>=6&&codeLen<=15){
        kwStart=suffixPos;
        isBareBic=true;
      }
    }else if(tail==='SWIFT'){
      let j=suffixPos-1;
      while(j>=0&&/\s/.test(beforeCode[j]))j--;
      if(j>=0&&beforeCode[j]==='/'){
        j--;
        while(j>=0&&/\s/.test(beforeCode[j]))j--;
        if(upper.slice(0,j+1).endsWith('BIC')&&codeLen>=6&&codeLen<=15)kwStart=j+1-3;
        else kwStart=suffixPos;
      }else{
        kwStart=suffixPos;
      }
    }
  }
  if(kwStart<=0||!/\s/.test(seg[kwStart-1]))return null;
  if(isBareBic&&codeLen<6)return null;
  return seg.slice(0,kwStart).trim();
}
export function maskPayeeSnapshotValue(value:string,payee?:{accountName?:unknown;bankName?:unknown;accountNo?:unknown;swift?:unknown}){
  const [body,note]=splitTrailingNote(value);
  const acctCompact=typeof payee?.accountNo==='string'?payee.accountNo.replace(/[\s-]+/g,''):'';
  const swiftCompact=typeof payee?.swift==='string'?payee.swift.replace(/[\s-]+/g,''):'';
  const maskUnsegmented=(text:string)=>{
    let next=text.replace(AGENT_SWIFT_OR_BIC_INLINE_RE,'SWIFT ****');
    if(acctCompact.length>=MIN_SUBSTRING_SECRET_LEN&&!/^\*+$/.test(acctCompact)){
      next=maskWithOptionalSpaces(next,acctCompact,maskAccountNo(acctCompact));
    }
    if(swiftCompact.length>=MIN_SUBSTRING_SECRET_LEN&&!/^\*+$/.test(swiftCompact)){
      next=maskWithOptionalSpaces(next,swiftCompact,'****');
    }
    return next;
  };
  const maskedNote=note?maskUnsegmented(note):'';
  if(!body.includes('·')){
    const trimmed=body.trim(),compact=trimmed.replace(/[\s-]+/g,'');
    if(acctCompact&&compact===acctCompact)return maskAccountNo(trimmed)+maskedNote;
    return maskUnsegmented(trimmed)+maskedNote;
  }
  const rawSegments=body.split('·');
  const outSegments:string[]=[];
  const nonSwiftIndices:number[]=[];
  for(const rawSeg of rawSegments){
    const seg=rawSeg.trim();
    if(!seg)continue;
    if(AGENT_SWIFT_OR_BIC_SEG_RE.test(seg)||(swiftCompact&&seg.toUpperCase()===swiftCompact.toUpperCase())){
      outSegments.push('SWIFT ****');
      continue;
    }
    const inlinePrefix=splitInlineSwift(seg);
    if(inlinePrefix!==null){
      nonSwiftIndices.push(outSegments.length);
      outSegments.push(inlinePrefix);
      outSegments.push('SWIFT ****');
      continue;
    }
    nonSwiftIndices.push(outSegments.length);
    outSegments.push(seg);
  }
  if(nonSwiftIndices.length){
    let targetIdx=-1;
    if(acctCompact){
      for(let i=nonSwiftIndices.length-1;i>=0;i--){
        const segIdx=nonSwiftIndices[i];
        if(outSegments[segIdx].replace(/[\s-]+/g,'')===acctCompact){targetIdx=segIdx;break;}
      }
    }
    if(targetIdx<0){
      const lastIdx=nonSwiftIndices[nonSwiftIndices.length-1];
      const lastSeg=outSegments[lastIdx];
      if(nonSwiftIndices.length>=2&&(/[0-9*]/.test(lastSeg)||!acctCompact)){
        targetIdx=lastIdx;
      }
    }
    if(targetIdx>=0){
      outSegments[targetIdx]=maskAccountNo(outSegments[targetIdx]);
    }
  }
  return outSegments.join(' · ')+maskedNote;
}
function createAgentTextRedactor(
  actor: TokenPayload,
  state: MistState | undefined,
  hiddenSupplierNames?: readonly string[],
  hiddenCustomerNames?: readonly string[],
  options?: { skipSupplierNameMask?: boolean },
) {
  const isAgent = isAgentPrincipalLike(actor);
  const hideCustomer = !hasScope(actor, 'relations:read');
  const hideSupplier = !options?.skipSupplierNameMask && !hasScope(actor, 'suppliers:read');
  const hideCompanyBank = isAgent;
  const hideSupplierBank = isAgent || !canReadSupplierBank(actor);
  const active = hideCustomer || hideSupplier || hideCompanyBank || hideSupplierBank;
  const resolvedSupNames = hideSupplier
    ? (hiddenSupplierNames ?? (state ? [...new Set([...collectKnownSupplierNames(state), ...(AGENT_READ_STATE_HINTS.get(state)?.supplierNames ?? [])])].sort((a, b) => b.length - a.length) : undefined))
    : undefined;
  const resolvedCustNames = hideCustomer
    ? (hiddenCustomerNames ?? (state ? [...new Set([...collectHiddenPartyNamesForActor(state, actor).customerNames, ...(AGENT_READ_STATE_HINTS.get(state)?.customerNames ?? [])])].sort((a, b) => b.length - a.length) : undefined))
    : undefined;
  const companyBankHints = (hideCompanyBank || hideSupplierBank) && state ? resolveAgentReadCompanyBankHints(state) : null;
  const supplierBankHints = hideSupplierBank && state ? resolveAgentReadSupplierBankHints(state) : null;
  const humanSupplierBankHints = !hideCompanyBank && hideSupplierBank && supplierBankHints
    ? filterSupplierBankHintsForHuman(supplierBankHints, companyBankHints)
    : null;
  const redact = (s: string, extraSuppliers?: readonly string[]): string => {
    if (!s) return s;
    let out = s;
    if (hideCompanyBank) {
      const allAcc = [...(companyBankHints?.accountNos ?? []), ...(supplierBankHints?.accountNos ?? [])];
      const allSw = [...(companyBankHints?.swifts ?? []), ...(supplierBankHints?.swifts ?? [])];
      if (allAcc.length || allSw.length) out = maskSupplierBankTextWithHints(out, allAcc, allSw);
      out = maskSupplierBankSummary(out);
    } else if (hideSupplierBank) {
      if (humanSupplierBankHints && (humanSupplierBankHints.accountNos.length || humanSupplierBankHints.swifts.length)) {
        out = maskKnownBankHintsOnly(out, humanSupplierBankHints.accountNos, humanSupplierBankHints.swifts);
      }
      out = maskLabeledBankAccounts(
        maskExplicitSwiftLabels(out, companyBankHints?.swifts ?? []),
        companyBankHints?.accountNos ?? [],
      );
    }
    if (hideSupplier) {
      const sups = extraSuppliers?.length
        ? [...new Set([...(resolvedSupNames ?? []), ...extraSuppliers])].sort((a, b) => b.length - a.length)
        : resolvedSupNames;
      if (sups?.length) out = redactSupplierTokens(out, sups);
    }
    if (hideCustomer && resolvedCustNames?.length) {
      out = redactSupplierTokens(out, resolvedCustNames);
    }
    return out;
  };
  return { isAgent, hideCustomer, hideSupplier, hideCompanyBank, hideSupplierBank, active, redact };
}
function paymentRequestReadRecord(row:any,actor?:TokenPayload,hiddenSupplierNames?:readonly string[],state?:MistState,hiddenCustomerNames?:readonly string[]){
  let next=row;
  const rawPayee=row.payee&&typeof row.payee==='object'?row.payee:undefined;
  if(rawPayee){
    const {swift,accountNo,...rest}=rawPayee;
    next={
      ...next,
      payee:{
        ...rest,
        accountNo:maskAccountNo(accountNo),
        ...(typeof swift==='string'&&swift.trim()?{swift:'****'}:{}),
      },
    };
  }
  if(Array.isArray(row.snapshot)){
    const acctCompact=typeof rawPayee?.accountNo==='string'?rawPayee.accountNo.replace(/[\s-]+/g,''):'';
    const swiftCompact=typeof rawPayee?.swift==='string'?rawPayee.swift.replace(/[\s-]+/g,''):'';
    next={
      ...next,
      snapshot:row.snapshot.map((entry:any)=>{
        if(!entry||typeof entry!=='object'||typeof entry.value!=='string')return entry;
        const label=typeof entry.label==='string'?entry.label:'';
        const valueCompact=entry.value.replace(/[\s-]+/g,'');
        const labelMatches=SENSITIVE_PAYEE_LABEL_RE.test(label);
        const valueMatches=
          SENSITIVE_PAYEE_VALUE_RE.test(entry.value)||
          (acctCompact.length>=MIN_SUBSTRING_SECRET_LEN&&!/^\*+$/.test(acctCompact)&&valueCompact.includes(acctCompact))||
          (swiftCompact.length>=MIN_SUBSTRING_SECRET_LEN&&!/^\*+$/.test(swiftCompact)&&valueCompact.toUpperCase().includes(swiftCompact.toUpperCase()));
        if(!labelMatches&&!valueMatches)return entry;
        let masked=maskPayeeSnapshotValue(entry.value,rawPayee);
        if(/账户|账号|Bank\s+Account|IBAN|Account\s+No/i.test(label)&&!masked.includes('·')){
          const trimmed=masked.trim();
          const digitsOnly=trimmed.replace(/[\s-]/g,'');
          if(!/^\*+$/.test(trimmed)&&!/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?(?: \d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)*$/.test(trimmed)&&/^\d[\d\s-]{5,}$/.test(trimmed)&&digitsOnly.length>=8){
            masked=maskAccountNo(digitsOnly);
          }else{
            if(/IBAN/i.test(label)){
              // Bounded ISO 13616 pattern (linear-time, no nested ambiguity); run before numeric masking so the country prefix is included.
              masked=masked.replace(/(?<![A-Za-z0-9-])[A-Za-z]{2}\d{2}(?:[A-Za-z0-9]{10,30}|(?:[ -][A-Za-z0-9]{4}){2,7}(?:[ -][A-Za-z0-9]{1,3})?)(?![A-Za-z0-9-])/g,match=>{
                const trailingWord=/([ -][A-Za-z]{3,})$/.exec(match);
                let ibanPart=match,suffix='';
                if(trailingWord){
                  const withoutWord=match.slice(0,-trailingWord[1].length);
                  if(withoutWord.replace(/[\s-]/g,'').length>=14){ibanPart=withoutWord;suffix=trailingWord[1];}
                }
                const compact=ibanPart.replace(/[\s-]/g,'');
                return compact.length>=12?maskAccountNo(compact)+suffix:match;
              });
            }
            masked=masked.replace(/(?<![A-Za-z0-9-])(?:\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?|\d[\d -]{6,}\d)(?![A-Za-z0-9-])/g,match=>{
              if(/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(match))return match;
              const digits=match.replace(/[\s-]/g,'');
              return digits.length>=8?maskAccountNo(digits):match;
            });
          }
        }
        if(/SWIFT|\bBIC\b/i.test(label)&&!masked.includes('****')&&/^[A-Za-z0-9\s-]+$/.test(masked.trim())&&masked.trim()){
          masked='****';
        }
        return{...entry,value:masked};
      }),
    };
  }
  const maskReqFreeText=(text:string)=>{
    let out=maskPayeeSnapshotValue(text,rawPayee);
    out=out.replace(/(?<![A-Za-z0-9])(SWIFT(?:\s*(?:\/\s*BIC|代码|号))?\s*[:：=]?\s*|BIC\s*[:：=]?\s*)[A-Z0-9]{4,14}(?![A-Za-z0-9])/gi,(_m,prefix)=>`${prefix}****`);
    out=out.replace(/(?<![A-Za-z0-9-])[A-Za-z]{2}\d{2}(?:[A-Za-z0-9]{10,30}|(?:[ -][A-Za-z0-9]{4}){2,7}(?:[ -][A-Za-z0-9]{1,3})?)(?![A-Za-z0-9-])/g,match=>{
      const compact=match.replace(/[\s-]/g,'');
      return compact.length>=12?maskAccountNo(compact):match;
    });
    out=out.replace(/(?<![A-Za-z0-9-])(?:\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?|\d[\d -]{6,}\d)(?![A-Za-z0-9-])/g,match=>{
      if(/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(match))return match;
      const digits=match.replace(/[\s-]/g,'');
      return digits.length>=8?maskAccountNo(digits):match;
    });
    return out;
  };
  if(typeof next.purpose==='string'&&next.purpose){
    const masked=maskReqFreeText(next.purpose);
    if(masked!==next.purpose)next={...next,purpose:masked};
  }
  if(typeof next.note==='string'&&next.note){
    const masked=maskReqFreeText(next.note);
    if(masked!==next.note)next={...next,note:masked};
  }
  if(typeof next.reason==='string'&&next.reason){
    const masked=maskReqFreeText(next.reason);
    if(masked!==next.reason)next={...next,reason:masked};
  }
  if(next.reversed&&typeof next.reversed==='object'&&typeof next.reversed.reason==='string'&&next.reversed.reason){
    const masked=maskReqFreeText(next.reversed.reason);
    if(masked!==next.reversed.reason)next={...next,reversed:{...next.reversed,reason:masked}};
  }
  if(next.decision&&typeof next.decision.note==='string'&&next.decision.note){
    const masked=maskReqFreeText(next.decision.note);
    if(masked!==next.decision.note)next={...next,decision:{...next.decision,note:masked}};
  }
  if(Array.isArray(next.approvals)){
    let changed=false;
    const maskedApprovals=next.approvals.map((a:any)=>{
      if(!a||typeof a.note!=='string'||!a.note)return a;
      const masked=maskReqFreeText(a.note);
      if(masked===a.note)return a;
      changed=true;
      return{...a,note:masked};
    });
    if(changed)next={...next,approvals:maskedApprovals};
  }
  if(next.cancelled&&typeof next.cancelled.reason==='string'&&next.cancelled.reason){
    const masked=maskReqFreeText(next.cancelled.reason);
    if(masked!==next.cancelled.reason)next={...next,cancelled:{...next.cancelled,reason:masked}};
  }
  if(actor){
    const isAgent=isAgentActor(actor)||(actor as {actorKind?:string}).actorKind==='agent';
    const canReadBank=hasScope(actor,'invoices:write')||hasScope(actor,'vouchers:read')||hasScope(actor,'vouchers:write');
    const canReadPaymentRequestFiles=!isAgent&&(
      canReadBank
      ||hasScope(actor,'finance:payment_request:create' as PermissionScope)
      ||hasScope(actor,'finance:payment_request:approve' as PermissionScope)
    );
    if(!canReadPaymentRequestFiles&&Array.isArray(next.fileIds)){
      next={...next,fileIds:[]};
    }
    const reqRed=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const extraSupTerms=reqRed.hideSupplier?[
      typeof rawPayee?.accountName==='string'?rawPayee.accountName.trim():'',
      typeof row.supplier==='string'?row.supplier.trim():'',
    ].filter(Boolean):undefined;
    const redactReqParty=(val:string)=>reqRed.redact(val,extraSupTerms);
    if(reqRed.active){
      next={
        ...next,
        ...(reqRed.hideSupplier&&'supplier' in next?{supplier:'已隐藏'}:{}),
        ...(reqRed.hideSupplier&&'supplierId' in next?{supplierId:''}:{}),
        ...(typeof next.purpose==='string'&&next.purpose?{purpose:redactReqParty(next.purpose)}:{}),
        ...(typeof next.note==='string'&&next.note?{note:redactReqParty(next.note)}:{}),
        ...(next.reversed&&typeof next.reversed==='object'&&typeof next.reversed.reason==='string'&&next.reversed.reason
          ? {reversed:{...next.reversed,reason:redactReqParty(next.reversed.reason)}}
          : {}),
        ...(typeof next.reason==='string'&&next.reason?{reason:redactReqParty(next.reason)}:{}),
        ...(next.decision&&typeof next.decision==='object'&&typeof next.decision.note==='string'&&next.decision.note
          ? {decision:{...next.decision,note:redactReqParty(next.decision.note)}}
          : {}),
        ...(Array.isArray(next.approvals)
          ? {approvals:next.approvals.map((ap:any)=>ap&&typeof ap==='object'&&typeof ap.note==='string'&&ap.note?{...ap,note:redactReqParty(ap.note)}:ap)}
          : {}),
        ...(next.cancelled&&typeof next.cancelled==='object'&&typeof next.cancelled.reason==='string'&&next.cancelled.reason
          ? {cancelled:{...next.cancelled,reason:redactReqParty(next.cancelled.reason)}}
          : {}),
        ...(reqRed.hideSupplier&&next.payee&&typeof next.payee==='object'?{payee:{...next.payee,accountName:'已隐藏'}}:{}),
        ...(Array.isArray(next.snapshot)
          ? {
              snapshot:next.snapshot.map((entry:any)=>{
                if(!entry||typeof entry!=='object')return entry;
                if(reqRed.hideSupplier&&entry.label==='供应商')return{...entry,value:'已隐藏'};
                if(reqRed.hideCustomer&&entry.label==='客户')return{...entry,value:'已隐藏'};
                if(typeof entry.value==='string'&&entry.value){
                  const maskedVal=redactReqParty(entry.value);
                  if(maskedVal!==entry.value)return{...entry,value:maskedVal};
                }
                return entry;
              }),
            }
          : {}),
      };
    }
  }
  return next;
}
/** 无成本敏感权限时仅保留对外建议汇总（2 位小数）与复核标记，裁剪精确底价、原料单价、用毛率与工费矩阵拆解。 */
export function maskFabricCostCalcResult(
  result: any,
  options?: { includeQuoteComparison?: boolean },
): Record<string, unknown> {
  if (!result || typeof result !== 'object') return { costBreakdownMasked: true };
  const includeQuoteComparison = options?.includeQuoteComparison !== false;
  return {
    ...(result.standardId !== undefined ? { standardId: result.standardId } : {}),
    ...(result.standardVersion !== undefined ? { standardVersion: result.standardVersion } : {}),
    ...(result.finalExFactoryPriceCny !== undefined ? { finalExFactoryPriceCny: result.finalExFactoryPriceCny } : {}),
    ...(result.needsManualReview !== undefined ? { needsManualReview: result.needsManualReview } : {}),
    ...(Array.isArray(result.reviewReasons) ? { reviewReasons: result.reviewReasons.map((r: unknown) => (typeof r === 'string' ? sanitizeFabricReviewReasonForMask(r) : r)) } : {}),
    ...(includeQuoteComparison && result.quoteComparison !== undefined ? { quoteComparison: result.quoteComparison } : {}),
    costBreakdownMasked: true,
  };
}
function fabricCostStandardReadRecord(row: any, actor?: TokenPayload, state?: MistState, hiddenSupplierNames?: readonly string[], hiddenCustomerNames?: readonly string[]) {
  const red = actor ? createAgentTextRedactor(actor, state, hiddenSupplierNames, hiddenCustomerNames) : null;
  const redactAddonName = (name: string) => (red?.active ? red.redact(name) : name);
  if (actor && canReadFabricCost(actor)) {
    const base = (!hasScope(actor, 'suppliers:read') && row?.supplierId)
      ? (({ supplierId: _sid, ...rest }) => rest)(row)
      : row;
    if (!red?.active) return base;
    return {
      ...base,
      ...(typeof base.note === 'string' && base.note ? { note: red.redact(base.note) } : {}),
      ...(Array.isArray(base.seriesAddons)
        ? {
            seriesAddons: base.seriesAddons.map((a: any) => (
              a && typeof a === 'object' && typeof a.name === 'string' && a.name
                ? { ...a, name: redactAddonName(a.name) }
                : a
            )),
          }
        : {}),
      ...(Array.isArray(base.finishAddons)
        ? {
            finishAddons: base.finishAddons.map((a: any) => (
              a && typeof a === 'object' && typeof a.name === 'string' && a.name
                ? { ...a, name: redactAddonName(a.name) }
                : a
            )),
          }
        : {}),
    };
  }
  return {
    id: row.id,
    version: row.version,
    active: Boolean(row.active),
    ...(typeof row.effectiveFrom === 'string' && row.effectiveFrom ? { effectiveFrom: row.effectiveFrom } : {}),
    ...(Array.isArray(row.seriesAddons)
      ? {
          seriesAddons: row.seriesAddons
            .filter((a: any) => a && typeof a === 'object' && typeof a.id === 'string')
            .map((a: any) => ({ id: a.id, ...(typeof a.name === 'string' ? { name: redactAddonName(a.name) } : {}) })),
        }
      : {}),
    ...(Array.isArray(row.finishAddons)
      ? {
          finishAddons: row.finishAddons
            .filter((a: any) => a && typeof a === 'object' && typeof a.id === 'string')
            .map((a: any) => ({
              id: a.id,
              ...(typeof a.name === 'string' ? { name: redactAddonName(a.name) } : {}),
              ...(a.requiresBackingMaterialPrice ? { requiresBackingMaterialPrice: true } : {}),
            })),
        }
      : {}),
    costCatalogRedacted: true,
  };
}
function fabricCostMaterialReadRecord(row: any, actor?: TokenPayload, state?: MistState, hiddenSupplierNames?: readonly string[], hiddenCustomerNames?: readonly string[]) {
  const red = actor ? createAgentTextRedactor(actor, state, hiddenSupplierNames, hiddenCustomerNames) : null;
  const mask = (v: unknown) => (typeof v === 'string' && v && red?.active ? red.redact(v) : v);
  if (actor && canReadFabricCost(actor)) {
    if (!red?.active) return row;
    return {
      ...row,
      ...(typeof row.name === 'string' && row.name ? { name: mask(row.name) } : {}),
      ...(typeof row.spec === 'string' && row.spec ? { spec: mask(row.spec) } : {}),
      ...(typeof row.note === 'string' && row.note ? { note: mask(row.note) } : {}),
    };
  }
  return {
    id: row.id,
    ...(typeof row.name === 'string' && row.name ? { name: mask(row.name) } : {}),
    ...(typeof row.fiberKey === 'string' && row.fiberKey ? { fiberKey: row.fiberKey } : {}),
    ...(typeof row.spec === 'string' && row.spec ? { spec: mask(row.spec) } : {}),
    ...(typeof row.isSpecialFiber === 'boolean' ? { isSpecialFiber: row.isSpecialFiber } : {}),
    costCatalogRedacted: true,
  };
}
function redactFabricCostResultFields(res: any, redact: (s: string) => string, redactStdName?: (s: string) => string): any {
  if (!res || typeof res !== 'object') return res;
  const stdRedact = redactStdName ?? redact;
  return {
    ...res,
    ...(typeof res.standardName === 'string' && res.standardName ? { standardName: stdRedact(res.standardName) } : {}),
    ...(typeof res.seriesAddonName === 'string' && res.seriesAddonName ? { seriesAddonName: redact(res.seriesAddonName) } : {}),
    ...(Array.isArray(res.rawMaterialLines)
      ? {
          rawMaterialLines: res.rawMaterialLines.map((l: any) =>
            l && typeof l === 'object' && typeof l.label === 'string' && l.label ? { ...l, label: redact(l.label) } : l,
          ),
        }
      : {}),
    ...(Array.isArray(res.specialBlendDetails)
      ? {
          specialBlendDetails: res.specialBlendDetails.map((d: any) =>
            d && typeof d === 'object' && typeof d.name === 'string' && d.name ? { ...d, name: redact(d.name) } : d,
          ),
        }
      : {}),
    ...(Array.isArray(res.finishDetails)
      ? {
          finishDetails: res.finishDetails.map((d: any) =>
            d && typeof d === 'object' && typeof d.name === 'string' && d.name ? { ...d, name: redact(d.name) } : d,
          ),
        }
      : {}),
    ...(Array.isArray(res.fixedFinishFees)
      ? {
          fixedFinishFees: res.fixedFinishFees.map((d: any) =>
            d && typeof d === 'object' && typeof d.name === 'string' && d.name ? { ...d, name: redact(d.name) } : d,
          ),
        }
      : {}),
    ...(Array.isArray(res.percentFinishFees)
      ? {
          percentFinishFees: res.percentFinishFees.map((d: any) =>
            d && typeof d === 'object' && typeof d.name === 'string' && d.name ? { ...d, name: redact(d.name) } : d,
          ),
        }
      : {}),
    ...(Array.isArray(res.customSpecialFees)
      ? {
          customSpecialFees: res.customSpecialFees.map((d: any) =>
            d && typeof d === 'object' && typeof d.name === 'string' && d.name ? { ...d, name: redact(d.name) } : d,
          ),
        }
      : {}),
    ...(res.matchedOrderTier && typeof res.matchedOrderTier === 'object' && typeof res.matchedOrderTier.label === 'string' && res.matchedOrderTier.label
      ? { matchedOrderTier: { ...res.matchedOrderTier, label: redact(res.matchedOrderTier.label) } }
      : {}),
    ...(Array.isArray(res.notices)
      ? { notices: res.notices.map((n: any) => (typeof n === 'string' && n ? redact(n) : n)) }
      : {}),
    ...(Array.isArray(res.reviewReasons)
      ? { reviewReasons: res.reviewReasons.map((r: any) => (typeof r === 'string' && r ? redact(r) : r)) }
      : {}),
    ...(res.quoteComparison && typeof res.quoteComparison === 'object' && typeof res.quoteComparison.message === 'string' && res.quoteComparison.message
      ? { quoteComparison: { ...res.quoteComparison, message: redact(res.quoteComparison.message) } }
      : {}),
  };
}
export function redactFabricCostCalcOutput<TStandard extends Record<string, any>, TResult>(
  standard: TStandard,
  result: TResult,
  state: MistState,
  actor: TokenPayload,
  options?: { canViewCost?: boolean; canViewSuppliers?: boolean },
): { standard: TStandard; result: TResult } {
  const red = createAgentTextRedactor(actor, state);
  if (!red.active) return { standard, result };
  const canViewCost = options?.canViewCost ?? canReadFabricCost(actor);
  const canViewSuppliers = options?.canViewSuppliers ?? hasScope(actor, 'suppliers:read');
  // 保留 W58 兼容性：具备核价成本查看权限但无 suppliers:read 的人类保留标准口径名本身，仍脱敏隐藏客户名与银行账号/SWIFT；Agent 全量脱敏。
  const redactStandardName = (raw: string): string => {
    if (red.isAgent || canViewSuppliers || !canViewCost) return red.redact(raw);
    const humanCustRed = createAgentTextRedactor(actor, state, undefined, undefined, { skipSupplierNameMask: true });
    return humanCustRed.redact(raw);
  };
  const nextStandard = (typeof standard.supplierName === 'string' && standard.supplierName
    ? { ...standard, supplierName: redactStandardName(standard.supplierName) }
    : standard) as TStandard;
  const nextResult = redactFabricCostResultFields(result, red.redact, redactStandardName) as TResult;
  return { standard: nextStandard, result: nextResult };
}
export function redactFabricCostErrorMessage(
  message: string,
  state: MistState,
  actor: TokenPayload,
  options?: { canViewCost?: boolean; canViewSuppliers?: boolean },
): string {
  if (!message) return message;
  const red = createAgentTextRedactor(actor, state);
  if (!red.active) return message;
  const canViewCost = options?.canViewCost ?? canReadFabricCost(actor);
  const canViewSuppliers = options?.canViewSuppliers ?? hasScope(actor, 'suppliers:read');
  if (!red.isAgent && canViewCost && !canViewSuppliers) {
    return createAgentTextRedactor(actor, state, undefined, undefined, { skipSupplierNameMask: true }).redact(message);
  }
  return red.redact(message);
}
function fabricCostSnapshotReadRecord(row: any, actor?: TokenPayload, state?: MistState, hiddenSupplierNames?: readonly string[], hiddenCustomerNames?: readonly string[]) {
  const canSeeSupplierQuote = Boolean(actor && hasScope(actor, 'suppliers:read'));
  const red = actor ? createAgentTextRedactor(actor, state, hiddenSupplierNames, hiddenCustomerNames) : null;
  const redactSnap = (obj: any, preserveHumanStandardName: boolean) => {
    if (!red?.active) return obj;
    const redactStdName = (raw: string) => {
      if (!preserveHumanStandardName || red.isAgent || canSeeSupplierQuote) return red.redact(raw);
      const humanCustRed = createAgentTextRedactor(actor!, state, undefined, hiddenCustomerNames, { skipSupplierNameMask: true });
      return humanCustRed.redact(raw);
    };
    const nextInput = obj.input && typeof obj.input === 'object'
      ? {
          ...obj.input,
          ...(Array.isArray(obj.input.compositions)
            ? {
                compositions: obj.input.compositions.map((c: any) =>
                  c && typeof c === 'object' && typeof c.label === 'string' && c.label ? { ...c, label: red.redact(c.label) } : c,
                ),
              }
            : {}),
          ...(Array.isArray(obj.input.customSpecialAddons)
            ? {
                customSpecialAddons: obj.input.customSpecialAddons.map((a: any) =>
                  a && typeof a === 'object' && typeof a.name === 'string' && a.name ? { ...a, name: red.redact(a.name) } : a,
                ),
              }
            : {}),
        }
      : obj.input;
    return {
      ...obj,
      ...(typeof obj.fabricName === 'string' && obj.fabricName ? { fabricName: red.redact(obj.fabricName) } : {}),
      ...(typeof obj.note === 'string' && obj.note ? { note: red.redact(obj.note) } : {}),
      ...(typeof obj.standardName === 'string' && obj.standardName ? { standardName: redactStdName(obj.standardName) } : {}),
      ...(nextInput !== undefined ? { input: nextInput } : {}),
      ...(obj.result !== undefined ? { result: redactFabricCostResultFields(obj.result, red.redact, redactStdName) } : {}),
    };
  };
  if (actor && canReadFabricCost(actor)) {
    const base = canSeeSupplierQuote || !row?.supplierId
      ? row
      : (({ supplierId: _sid, ...meta }) => meta)(row);
    return redactSnap(base, true);
  }
  const rawInput = row.input && typeof row.input === 'object' ? row.input : undefined;
  const maskedInput = rawInput
    ? (() => {
        const {
          backingMaterialPrice: _b,
          finishAddonBackingPrices: _fb,
          compositions,
          customSpecialAddons,
          supplierQuoteCny,
          ...rest
        } = rawInput;
        return {
          ...rest,
          ...(canSeeSupplierQuote && supplierQuoteCny !== undefined ? { supplierQuoteCny } : {}),
          ...(Array.isArray(compositions)
            ? { compositions: compositions.map((c: any) => (c && typeof c === 'object' ? (({ overridePricePerKg: _o, ...cr }) => cr)(c) : c)) }
            : {}),
          ...(Array.isArray(customSpecialAddons)
            ? { customSpecialAddons: customSpecialAddons.map((a: any) => (a && typeof a === 'object' ? { name: typeof a.name === 'string' ? maskFabricCostText(a.name) : a.name } : a)) }
            : {}),
        };
      })()
    : undefined;
  const { supplierId: _sid, standardName: _sn, note: _note, ...meta } = row;
  return redactSnap({
    ...meta,
    ...(maskedInput !== undefined ? { input: maskedInput } : {}),
    ...(row.result !== undefined
      ? { result: maskFabricCostCalcResult(row.result, { includeQuoteComparison: canSeeSupplierQuote }) }
      : {}),
  }, false);
}
function stripLineMarginFloor(line: any) {
  if (!line || typeof line !== 'object') return line;
  const copy: any = { ...line };
  delete copy.marginFloor;
  if (copy.skipped && typeof copy.skipped === 'object' && typeof copy.skipped.reason === 'string' && copy.skipped.reason) {
    copy.skipped = { ...copy.skipped, reason: maskQuotationProfitText(copy.skipped.reason) };
  }
  if (copy.pricingTrialId || copy.costFromPricingTrial) {
    delete copy.pricingTrialId;
    delete copy.costFromPricingTrial;
    copy.cost = '';
    copy.costMasked = true;
  }
  return copy;
}
function sanitizeHistoryEvidenceProfit(ev: any, hideCustomerName = false) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return ev;
  const next: any = { ...ev };
  if (typeof next.reason === 'string' && next.reason) next.reason = maskQuotationProfitText(next.reason);
  if (next.source && typeof next.source === 'object' && !Array.isArray(next.source)) {
    const src: any = { ...next.source };
    if (hideCustomerName && src.customerNameAtCapture) src.customerNameAtCapture = '';
    const lineTrialSensitive = Boolean(src.line?.pricingTrialId || src.line?.costFromPricingTrial || src.line?.costMasked);
    if (src.line && typeof src.line === 'object') src.line = stripLineMarginFloor(src.line);
    if (typeof src.deliveryEvidence === 'string' && src.deliveryEvidence) src.deliveryEvidence = maskQuotationProfitText(src.deliveryEvidence);
    if (typeof src.responseEvidence === 'string' && src.responseEvidence) src.responseEvidence = maskQuotationProfitText(src.responseEvidence);
    if (lineTrialSensitive) {
      src.costing = null;
    } else if (src.costing && typeof src.costing === 'object') {
      const c: any = { ...src.costing };
      delete c.targetPercent; delete c.marginPercent; delete c.profitMargin; delete c.markupPercent;
      delete c.method; delete c.unitDifference; delete c.suggestedPrice; delete c.suggestedQuotePrice;
      if (typeof c.basis === 'string' && c.basis) c.basis = maskQuotationProfitText(c.basis);
      if (typeof c.strategyBasis === 'string' && c.strategyBasis) c.strategyBasis = maskQuotationProfitText(c.strategyBasis);
      src.costing = c;
    }
    if (Array.isArray(src.feedback)) {
      src.feedback = src.feedback.map((entry: any) => {
        if (!entry || typeof entry !== 'object') return entry;
        const maskedInput = entry.input ? sanitizeQuotationFeedbackInputProfit(entry.input) : entry.input;
        return entry.target && typeof entry.target === 'object' && Array.isArray(entry.target.lines)
          ? { ...entry, ...(maskedInput !== undefined ? { input: maskedInput } : {}), target: { ...entry.target, lines: entry.target.lines.map(stripLineMarginFloor) } }
          : maskedInput !== entry.input ? { ...entry, input: maskedInput } : entry;
      });
    }
    next.source = src;
  }
  return next;
}
function stripCostingSnapshotProfit(snapshot: any, hideCustomerName = false) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return snapshot;
  const next: any = { ...snapshot };
  if (snapshot.input && typeof snapshot.input === 'object' && !Array.isArray(snapshot.input)) {
    const { targetPercent: _tp, method: _method, ...restInput } = snapshot.input;
    next.input = {
      ...restInput,
      ...(typeof restInput.basis === 'string' && restInput.basis
        ? { basis: maskQuotationProfitText(restInput.basis) }
        : {}),
      ...(typeof restInput.strategyBasis === 'string' && restInput.strategyBasis
        ? { strategyBasis: maskQuotationProfitText(maskExplicitQuotationCostText(restInput.strategyBasis)) }
        : {}),
      ...(restInput.conversion && typeof restInput.conversion === 'object' && !Array.isArray(restInput.conversion) && typeof restInput.conversion.basis === 'string' && restInput.conversion.basis
        ? { conversion: { ...restInput.conversion, basis: maskQuotationProfitText(restInput.conversion.basis) } }
        : {}),
    };
  }
  if (snapshot.result && typeof snapshot.result === 'object' && !Array.isArray(snapshot.result)) {
    const {
      marginPercent: _mp,
      profitMargin: _pm,
      markupPercent: _mk,
      targetPercent: _rtp,
      unitDifference: _ud,
      suggestedPrice: _sp,
      suggestedQuotePrice: _sqp,
      ...restResult
    } = snapshot.result;
    next.result = restResult;
  }
  if (snapshot.target && typeof snapshot.target === 'object' && snapshot.target.line) {
    next.target = { ...snapshot.target, line: stripLineMarginFloor(snapshot.target.line) };
  }
  if (snapshot.historyEvidence) {
    next.historyEvidence = sanitizeHistoryEvidenceProfit(snapshot.historyEvidence, hideCustomerName);
  }
  return next;
}
function stripCostingSnapshotSupplier(snapshot: any, hiddenSupplierNames?: readonly string[]) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return snapshot;
  const supNames = [...new Set([
    ...(hiddenSupplierNames ?? []),
    typeof snapshot.supplier?.name === 'string' ? snapshot.supplier.name.trim() : '',
  ].filter(Boolean))].sort((a, b) => b.length - a.length);
  const redact = (s: string) => (supNames.length ? redactSupplierTokens(s, supNames) : s);
  const rawInput = snapshot.input && typeof snapshot.input === 'object' && !Array.isArray(snapshot.input) ? snapshot.input : undefined;
  let nextInput = snapshot.input;
  if (rawInput) {
    const { supplierId: _sid, ...restInput } = rawInput;
    nextInput = {
      ...restInput,
      ...(typeof restInput.basis === 'string' ? { basis: redact(restInput.basis) } : {}),
      ...(typeof restInput.sourceTerms === 'string' ? { sourceTerms: redact(restInput.sourceTerms) } : {}),
      ...(typeof restInput.strategyBasis === 'string' ? { strategyBasis: redact(restInput.strategyBasis) } : {}),
      ...(typeof restInput.sourceSpecification === 'string' ? { sourceSpecification: redact(restInput.sourceSpecification) } : {}),
      ...(restInput.conversion && typeof restInput.conversion === 'object' && typeof restInput.conversion.basis === 'string'
        ? { conversion: { ...restInput.conversion, basis: redact(restInput.conversion.basis) } }
        : {}),
      ...(Array.isArray(restInput.components)
        ? {
            components: restInput.components.map((c: any) => !c || typeof c !== 'object' ? c : {
              ...c,
              ...(typeof c.description === 'string' ? { description: redact(c.description) } : {}),
              ...(typeof c.basis === 'string' ? { basis: redact(c.basis) } : {}),
            }),
          }
        : {}),
    };
  }
  const nextResult = snapshot.result && typeof snapshot.result === 'object' && Array.isArray(snapshot.result.components)
    ? {
        ...snapshot.result,
        components: snapshot.result.components.map((c: any) => !c || typeof c !== 'object' ? c : {
          ...c,
          ...(typeof c.description === 'string' ? { description: redact(c.description) } : {}),
          ...(typeof c.basis === 'string' ? { basis: redact(c.basis) } : {}),
        }),
      }
    : snapshot.result;
  const rawTarget = snapshot.target && typeof snapshot.target === 'object' ? snapshot.target : undefined;
  const nextTarget = rawTarget
    ? {
        ...rawTarget,
        ...(typeof rawTarget.deliveryTerms === 'string' ? { deliveryTerms: redact(rawTarget.deliveryTerms) } : {}),
        ...(typeof rawTarget.paymentTerms === 'string' ? { paymentTerms: redact(rawTarget.paymentTerms) } : {}),
        ...(rawTarget.line && typeof rawTarget.line === 'object'
          ? {
              line: {
                ...rawTarget.line,
                ...(typeof rawTarget.line.name === 'string' ? { name: redact(rawTarget.line.name) } : {}),
                ...(typeof rawTarget.line.specification === 'string' ? { specification: redact(rawTarget.line.specification) } : {}),
              },
            }
          : {}),
      }
    : snapshot.target;
  const rawHist = snapshot.historyEvidence && typeof snapshot.historyEvidence === 'object' ? snapshot.historyEvidence : undefined;
  const nextHist = rawHist
    ? {
        ...rawHist,
        ...(typeof rawHist.reason === 'string' ? { reason: redact(rawHist.reason) } : {}),
        ...(rawHist.source && typeof rawHist.source === 'object'
          ? {
              source: {
                ...rawHist.source,
                ...(typeof rawHist.source.deliveryTerms === 'string' ? { deliveryTerms: redact(rawHist.source.deliveryTerms) } : {}),
                ...(typeof rawHist.source.paymentTerms === 'string' ? { paymentTerms: redact(rawHist.source.paymentTerms) } : {}),
                ...(typeof rawHist.source.deliveryEvidence === 'string' ? { deliveryEvidence: redact(rawHist.source.deliveryEvidence) } : {}),
                ...(typeof rawHist.source.responseEvidence === 'string' ? { responseEvidence: redact(rawHist.source.responseEvidence) } : {}),
                ...(rawHist.source.line && typeof rawHist.source.line === 'object'
                  ? {
                      line: {
                        ...rawHist.source.line,
                        ...(typeof rawHist.source.line.name === 'string' ? { name: redact(rawHist.source.line.name) } : {}),
                        ...(typeof rawHist.source.line.specification === 'string' ? { specification: redact(rawHist.source.line.specification) } : {}),
                        ...(rawHist.source.line.skipped && typeof rawHist.source.line.skipped === 'object' && typeof rawHist.source.line.skipped.reason === 'string'
                          ? { skipped: { ...rawHist.source.line.skipped, reason: redact(rawHist.source.line.skipped.reason) } }
                          : {}),
                      },
                    }
                  : {}),
                ...(rawHist.source.costing && typeof rawHist.source.costing === 'object' && typeof rawHist.source.costing.basis === 'string'
                  ? { costing: { ...rawHist.source.costing, basis: redact(rawHist.source.costing.basis) } }
                  : {}),
                ...(Array.isArray(rawHist.source.feedback)
                  ? {
                      feedback: rawHist.source.feedback.map((fb: any) => !fb || typeof fb !== 'object' ? fb : {
                        ...fb,
                        ...(fb.input && typeof fb.input === 'object'
                          ? {
                              input: {
                                ...fb.input,
                                ...(typeof fb.input.evidence === 'string' ? { evidence: redact(fb.input.evidence) } : {}),
                                ...(typeof fb.input.reasonDetail === 'string' ? { reasonDetail: redact(fb.input.reasonDetail) } : {}),
                                ...(typeof fb.input.requestedTerms === 'string' ? { requestedTerms: redact(fb.input.requestedTerms) } : {}),
                                ...(typeof fb.input.correctionReason === 'string' ? { correctionReason: redact(fb.input.correctionReason) } : {}),
                                ...(typeof fb.input.nextAction === 'string' ? { nextAction: redact(fb.input.nextAction) } : {}),
                                ...(Array.isArray(fb.input.lines)
                                  ? {
                                      lines: fb.input.lines.map((fl: any) => fl && typeof fl === 'object' && typeof fl.conditions === 'string'
                                        ? { ...fl, conditions: redact(fl.conditions) }
                                        : fl),
                                    }
                                  : {}),
                              },
                            }
                          : {}),
                        ...(fb.target && typeof fb.target === 'object' && Array.isArray(fb.target.lines)
                          ? {
                              target: {
                                ...fb.target,
                                lines: fb.target.lines.map((tl: any) => !tl || typeof tl !== 'object' ? tl : {
                                  ...tl,
                                  ...(typeof tl.name === 'string' ? { name: redact(tl.name) } : {}),
                                  ...(typeof tl.specification === 'string' ? { specification: redact(tl.specification) } : {}),
                                }),
                              },
                            }
                          : {}),
                      }),
                    }
                  : {}),
              },
            }
          : {}),
      }
    : snapshot.historyEvidence;
  const nextFiles = Array.isArray(snapshot.files)
    ? snapshot.files.map((f: any) => f && typeof f === 'object' && typeof f.name === 'string' ? { ...f, name: redact(f.name) } : f)
    : snapshot.files;
  return {
    ...snapshot,
    supplier: null,
    input: nextInput,
    result: nextResult,
    ...(snapshot.target !== undefined ? { target: nextTarget } : {}),
    ...(snapshot.historyEvidence !== undefined ? { historyEvidence: nextHist } : {}),
    ...(snapshot.files !== undefined ? { files: nextFiles } : {}),
  };
}
function quotationReadRecord(row: any, actor?: TokenPayload, hiddenSupplierNames?: readonly string[], state?: MistState, hiddenCustomerNames?: readonly string[]) {
  const isAgent = Boolean(actor && isAgentActor(actor));
  const hideCustomerName = Boolean(actor && !hasScope(actor, 'relations:read'));
  const hideSupplierEarly = Boolean(actor && !hasScope(actor, 'suppliers:read'));
  const bankPdfIds = isAgent && state ? companyBankArchivePdfFileIds(state) : null;
  const redactQuoteParties = (s: string): string => {
    let out = s;
    if (hideCustomerName && hiddenCustomerNames?.length) out = redactSupplierTokens(out, hiddenCustomerNames);
    if (hideSupplierEarly && hiddenSupplierNames?.length) out = redactSupplierTokens(out, hiddenSupplierNames);
    return out;
  };
  let base = Array.isArray(row.documents)
    ? {
        ...row,
        documents: row.documents.map(({ snapshot: _snapshot, ...document }: any) => ({
          ...document,
          ...((bankPdfIds?.has(document?.fileId) || hideCustomerName) && 'fileId' in document ? { fileId: '' } : {}),
          ...(typeof document?.fileName === 'string'
            ? (hideCustomerName
                ? { fileName: `${row.code || 'QUOT'}-v${document.version ?? 1}.pdf` }
                : hideSupplierEarly
                  ? { fileName: redactQuoteParties(document.fileName) }
                  : {})
            : {}),
        })),
      }
    : row;
  if (hideCustomerName || hideSupplierEarly) {
    base = {
      ...base,
      ...(hideCustomerName && typeof base.customer === 'string' && base.customer ? { customer: '已隐藏' } : {}),
      ...(hideCustomerName && 'customerId' in base ? { customerId: '' } : {}),
      ...(typeof base.note === 'string' && base.note ? { note: redactQuoteParties(base.note) } : {}),
      ...(typeof base.deliveryEvidence === 'string' && base.deliveryEvidence ? { deliveryEvidence: redactQuoteParties(base.deliveryEvidence) } : {}),
      ...(typeof base.responseEvidence === 'string' && base.responseEvidence ? { responseEvidence: redactQuoteParties(base.responseEvidence) } : {}),
    };
  }
  if (actor && ((!canReadQuotationCost(actor) && !hasScope(actor, 'sensitive:profit')) || base.costMasked)) {
    const hasQuoteFiles = Array.isArray(base.fileIds);
    const quoteFileIds = new Set(hasQuoteFiles ? base.fileIds : []);
    const isQuoteCostDetailLabel = (label: unknown) =>
      typeof label === 'string' && /(?:成本|底价|核算|工费|单价依据|cost|costing)/i.test(label);
    const maskApprovalForQuoteCost = (approval: any) => {
      if (!approval || typeof approval !== 'object' || Array.isArray(approval)) return approval;
      const { costingRefs: _costingRefs, pricingTrialRefs: _trialRefs, ...rest } = approval;
      return {
        ...rest,
        ...(typeof rest.note === 'string' && rest.note ? { note: maskQuotationCostText(rest.note) } : {}),
        ...(typeof rest.reason === 'string' && rest.reason ? { reason: maskQuotationCostText(rest.reason) } : {}),
        ...(Array.isArray(rest.details)
          ? {
              details: rest.details
                .filter((d: any) => !isQuoteCostDetailLabel(d?.label))
                .map((d: any) =>
                  d && typeof d === 'object' && typeof d.value === 'string' && d.value
                    ? { ...d, value: maskExplicitQuotationCostText(d.value) }
                    : d,
                ),
            }
          : {}),
        ...(Array.isArray(rest.fileIds) && hasQuoteFiles
          ? { fileIds: rest.fileIds.filter((id: string) => quoteFileIds.has(id)) }
          : {}),
      };
    };
    const safeNeedsApproval = () => {
      if (base.requiresApproval === true) return true;
      try { return quotationNeedsApproval(base); } catch { return false; }
    };
    base = {
      ...base,
      ...(typeof base.note === 'string' && base.note ? { note: maskExplicitQuotationCostText(base.note) } : {}),
      ...(typeof base.deliveryEvidence === 'string' && base.deliveryEvidence ? { deliveryEvidence: maskExplicitQuotationCostText(base.deliveryEvidence) } : {}),
      ...(typeof base.responseEvidence === 'string' && base.responseEvidence ? { responseEvidence: maskExplicitQuotationCostText(base.responseEvidence) } : {}),
      requiresApproval: safeNeedsApproval(),
      costMasked: true,
      ...(Array.isArray(base.lines)
        ? {
            lines: base.lines.map((rawLine: any) => {
              if (!rawLine || typeof rawLine !== 'object') return rawLine;
              const { pricingTrialId: _pt, ...l } = rawLine;
              return {
                ...l,
                cost: '',
                costMasked: true,
                ...(l.skipped?.reason ? { skipped: { ...l.skipped, reason: maskExplicitQuotationCostText(l.skipped.reason) } } : {}),
              };
            }),
          }
        : {}),
      ...(base.costingSnapshots !== undefined ? { costingSnapshots: [] } : {}),
      ...(base.approval ? { approval: maskApprovalForQuoteCost(base.approval) } : {}),
      ...(Array.isArray(base.approvalHistory) && base.approvalHistory.length > 0
        ? { approvalHistory: base.approvalHistory.map(maskApprovalForQuoteCost) }
        : {}),
      ...(Array.isArray(base.feedback) && base.feedback.length > 0
        ? {
            feedback: base.feedback.map((fb: any) => {
              if (!fb || typeof fb !== 'object') return fb;
              return {
                ...fb,
                input: fb.input && typeof fb.input === 'object'
                  ? {
                      ...fb.input,
                      ...(fb.input.evidence ? { evidence: maskQuotationCostText(fb.input.evidence) } : {}),
                      ...(fb.input.reasonDetail ? { reasonDetail: maskQuotationCostText(fb.input.reasonDetail) } : {}),
                      ...(fb.input.requestedTerms ? { requestedTerms: maskQuotationCostText(fb.input.requestedTerms) } : {}),
                      ...(fb.input.correctionReason ? { correctionReason: maskQuotationCostText(fb.input.correctionReason) } : {}),
                      ...(fb.input.nextAction ? { nextAction: maskQuotationCostText(fb.input.nextAction) } : {}),
                      ...(Array.isArray(fb.input.lines)
                        ? {
                            lines: fb.input.lines.map((fl: any) => (
                              fl && typeof fl.conditions === 'string' && fl.conditions
                                ? { ...fl, conditions: maskQuotationCostText(fl.conditions) }
                                : fl
                            )),
                          }
                        : {}),
                    }
                  : fb.input,
                ...(fb.target && typeof fb.target === 'object'
                  ? {
                      target: {
                        ...fb.target,
                        ...(Array.isArray(fb.target.lines)
                          ? {
                              lines: fb.target.lines.map((rawL: any) => {
                                if (!rawL || typeof rawL !== 'object') return rawL;
                                const { pricingTrialId: _pt, ...l } = rawL;
                                return { ...l, cost: '', costMasked: true };
                              }),
                            }
                          : {}),
                        ...(fb.target.costingSnapshotIds !== undefined ? { costingSnapshotIds: [] } : {}),
                      },
                    }
                  : {}),
              };
            }),
          }
        : {}),
    };
  }
  const hideSupplier = Boolean(actor && !hasScope(actor, 'suppliers:read'));
  const hideFabricCost = !actor || !canReadFabricCost(actor);
  if (actor && hasScope(actor, 'sensitive:profit')) {
    const needsSnapshotMask = (hideCustomerName || hideSupplier) && Array.isArray(base.costingSnapshots);
    const needsFabricApprovalMask = hideFabricCost && (Boolean(base.approval) || (Array.isArray(base.approvalHistory) && base.approvalHistory.length > 0));
    if (!needsSnapshotMask && !needsFabricApprovalMask) return base;
    return {
      ...base,
      ...(needsSnapshotMask
        ? {
            costingSnapshots: base.costingSnapshots.map((s: any) => {
              let next = hideSupplier ? stripCostingSnapshotSupplier(s, hiddenSupplierNames) : s;
              if (hideCustomerName && next?.historyEvidence?.source?.customerNameAtCapture) {
                next = { ...next, historyEvidence: { ...next.historyEvidence, source: { ...next.historyEvidence.source, customerNameAtCapture: '' } } };
              }
              return next;
            }),
          }
        : {}),
      ...(hideFabricCost && base.approval ? { approval: sanitizeApprovalFabricDetails(base.approval) } : {}),
      ...(hideFabricCost && Array.isArray(base.approvalHistory)
        ? { approvalHistory: base.approvalHistory.map(sanitizeApprovalFabricDetails) }
        : {}),
    };
  }
  const baseHasTrial = Boolean(
    (Array.isArray(base.lines) && base.lines.some((l: any) => Boolean(l?.pricingTrialId || l?.costFromPricingTrial)))
    || (Array.isArray(base.approval?.pricingTrialRefs) && base.approval.pricingTrialRefs.length > 0),
  );
  const stripOpts = { maskAllCost: true, maskExplicitCost: baseHasTrial };
  const sanitizeApproval = (entry: any) => {
    const stripped = stripApprovalMarginDetails(entry, stripOpts);
    return hideFabricCost ? sanitizeApprovalFabricDetails(stripped) : stripped;
  };
  return {
    ...base,
    ...(typeof base.note === 'string' && base.note ? { note: maskQuotationProfitText(base.note) } : {}),
    ...(typeof base.deliveryEvidence === 'string' && base.deliveryEvidence ? { deliveryEvidence: maskQuotationProfitText(base.deliveryEvidence) } : {}),
    ...(typeof base.responseEvidence === 'string' && base.responseEvidence ? { responseEvidence: maskQuotationProfitText(base.responseEvidence) } : {}),
    ...(Array.isArray(base.lines)
      ? { lines: base.lines.map(stripLineMarginFloor) }
      : {}),
    ...(Array.isArray(base.costingSnapshots)
      ? { costingSnapshots: base.costingSnapshots.map((s: any) => { const next = stripCostingSnapshotProfit(s, hideCustomerName); return hideSupplier ? stripCostingSnapshotSupplier(next, hiddenSupplierNames) : next; }) }
      : {}),
    ...(Array.isArray(base.feedback)
      ? {
          feedback: base.feedback.map((entry: any) => {
            if (!entry || typeof entry !== 'object') return entry;
            const maskedInput = entry.input ? sanitizeQuotationFeedbackInputProfit(entry.input) : entry.input;
            return entry.target && typeof entry.target === 'object' && Array.isArray(entry.target.lines)
              ? { ...entry, ...(maskedInput !== undefined ? { input: maskedInput } : {}), target: { ...entry.target, lines: entry.target.lines.map(stripLineMarginFloor) } }
              : maskedInput !== entry.input ? { ...entry, input: maskedInput } : entry;
          }),
        }
      : {}),
    ...(base.approval ? { approval: sanitizeApproval(base.approval) } : {}),
    ...(Array.isArray(base.approvalHistory)
      ? { approvalHistory: base.approvalHistory.map(sanitizeApproval) }
      : {}),
  };
}
function maskMaterialUsesForActor(uses: unknown, canSuppliers: boolean, canCost: boolean) {
  if (!Array.isArray(uses) || (canSuppliers && canCost)) return uses;
  const canOfferPrice = canSuppliers && canCost;
  return uses.map((u: any) => {
    if (!u || typeof u !== 'object') return u;
    let nextCatalog = u.catalog;
    if (!canSuppliers && nextCatalog && typeof nextCatalog === 'object') {
      const { manufacturerName: _mn, ...catRest } = nextCatalog;
      nextCatalog = { ...catRest, supplierCode: '' };
      if (nextCatalog.profile && typeof nextCatalog.profile === 'object') {
        const tp = { ...nextCatalog.profile, ...(nextCatalog.profile.parameters ? { parameters: { ...nextCatalog.profile.parameters } } : {}) };
        delete tp.manufacturerRelationId;
        if (tp.parameters) delete tp.parameters.supplierInformation;
        nextCatalog.profile = tp;
      }
    }
    let nextOffer = u.offer;
    if (nextOffer && typeof nextOffer === 'object') {
      const { terms: _terms, ...offerRest } = nextOffer;
      const baseOffer = !canOfferPrice ? offerRest : nextOffer;
      nextOffer = {
        ...baseOffer,
        ...(!canOfferPrice ? { price: '', priceMasked: true } : {}),
        ...(!canSuppliers ? { supplierId: '', supplierName: '已隐藏', supplierCode: '', supplierMasked: true } : {}),
      };
    }
    return {
      ...u,
      ...(nextCatalog !== u.catalog ? { catalog: nextCatalog } : {}),
      ...(nextOffer !== u.offer ? { offer: nextOffer } : {}),
    };
  });
}
function mailReadRecord(type:string,row:any,actor?:TokenPayload,hiddenSupplierNames?:readonly string[],state?:MistState,riskMaskCtx?:ReturnType<typeof buildRiskProjectionContext>,hiddenCustomerNames?:readonly string[]){
  if(type==='relation'&&actor){
    const hideSup=!hasScope(actor,'suppliers:read');
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(hideSup||red.active){
      const base=hideSup
        ? (({supplierRelationSource:_srs,...rest})=>({...rest,supplierId:'',...(row.supplierId?{supplierMasked:true}:{})}))(row)
        : {...row};
      if(!red.active)return base;
      return{
        ...base,
        ...(typeof base.name==='string'&&base.name?{name:red.redact(base.name)}:{}),
        ...(typeof base.address==='string'&&base.address?{address:red.redact(base.address)}:{}),
        ...(typeof base.note==='string'&&base.note?{note:red.redact(base.note)}:{}),
        ...(typeof base.remarks==='string'&&base.remarks?{remarks:red.redact(base.remarks)}:{}),
        ...(Array.isArray(base.aliases)?{aliases:base.aliases.map((a:any)=>typeof a==='string'&&a?red.redact(a):a)}:{}),
        ...(base.hold&&typeof base.hold==='object'&&typeof base.hold.reason==='string'&&base.hold.reason
          ? {hold:{...base.hold,reason:red.redact(base.hold.reason)}}
          : {}),
      };
    }
  }
  if(type==='contact'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.name==='string'&&row.name?{name:red.redact(row.name)}:{}),
        ...(typeof row.role==='string'&&row.role?{role:red.redact(row.role)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.remarks==='string'&&row.remarks?{remarks:red.redact(row.remarks)}:{}),
      };
    }
  }
  if(type==='report_schedule'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.name==='string'&&row.name?{name:red.redact(row.name)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.remarks==='string'&&row.remarks?{remarks:red.redact(row.remarks)}:{}),
      };
    }
  }
  if(type==='payment_allocation'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.payerBasis==='string'&&row.payerBasis?{payerBasis:red.redact(row.payerBasis)}:{}),
        ...(typeof row.rateBasis==='string'&&row.rateBasis?{rateBasis:red.redact(row.rateBasis)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.remarks==='string'&&row.remarks?{remarks:red.redact(row.remarks)}:{}),
        ...(typeof row.reason==='string'&&row.reason?{reason:red.redact(row.reason)}:{}),
      };
    }
  }
  if(type==='order_line'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.style==='string'&&row.style?{style:red.redact(row.style)}:{}),
        ...(typeof row.name==='string'&&row.name?{name:red.redact(row.name)}:{}),
        ...(typeof row.specification==='string'&&row.specification?{specification:red.redact(row.specification)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(row.closure&&typeof row.closure==='object'?{
          closure:{
            ...row.closure,
            ...(typeof row.closure.reason==='string'&&row.closure.reason?{reason:red.redact(row.closure.reason)}:{}),
            ...(typeof row.closure.note==='string'&&row.closure.note?{note:red.redact(row.closure.note)}:{}),
          },
        }:{}),
        ...(Array.isArray(row.closures)?{
          closures:row.closures.map((cl:any)=>!cl||typeof cl!=='object'?cl:{
            ...cl,
            ...(typeof cl.reason==='string'&&cl.reason?{reason:red.redact(cl.reason)}:{}),
            ...(typeof cl.note==='string'&&cl.note?{note:red.redact(cl.note)}:{}),
          }),
        }:{}),
        ...(Array.isArray(row.overShips)?{
          overShips:row.overShips.map((os:any)=>!os||typeof os!=='object'?os:{
            ...os,
            ...(typeof os.reason==='string'&&os.reason?{reason:red.redact(os.reason)}:{}),
            ...(typeof os.note==='string'&&os.note?{note:red.redact(os.note)}:{}),
          }),
        }:{}),
      };
    }
  }
  if(type==='internal_delivery'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.style==='string'&&row.style?{style:red.redact(row.style)}:{}),
        ...(typeof row.lineName==='string'&&row.lineName?{lineName:red.redact(row.lineName)}:{}),
        ...(typeof row.location==='string'&&row.location?{location:red.hideSupplier&&row.source?.kind==='receipt'?'已隐藏':red.redact(row.location)}:{}),
        ...(row.created&&typeof row.created==='object'&&typeof row.created.evidence==='string'&&row.created.evidence
          ? {created:{...row.created,evidence:red.redact(row.created.evidence)}}
          : {}),
        ...(Array.isArray(row.checks)?{
          checks:row.checks.map((ck:any)=>!ck||typeof ck!=='object'?ck:{
            ...ck,
            ...(typeof ck.evidence==='string'&&ck.evidence?{evidence:red.redact(ck.evidence)}:{}),
            ...(ck.reversed&&typeof ck.reversed==='object'&&typeof ck.reversed.evidence==='string'&&ck.reversed.evidence
              ? {reversed:{...ck.reversed,evidence:red.redact(ck.reversed.evidence)}}
              : {}),
          }),
        }:{}),
        ...(Array.isArray(row.returns)?{
          returns:row.returns.map((rt:any)=>rt&&typeof rt==='object'&&typeof rt.evidence==='string'&&rt.evidence?{...rt,evidence:red.redact(rt.evidence)}:rt),
        }:{}),
        ...(row.cancelled&&typeof row.cancelled==='object'&&typeof row.cancelled.evidence==='string'&&row.cancelled.evidence
          ? {cancelled:{...row.cancelled,evidence:red.redact(row.cancelled.evidence)}}
          : {}),
      };
    }
  }
  if(type==='development_draft'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const vals=row.values&&typeof row.values==='object'?row.values:null;
    if(red.active&&vals){
      return{
        ...row,
        values:{
          ...vals,
          ...(red.hideCustomer?{
            ...('customerId' in vals?{customerId:''}:{}),
            ...(typeof vals.customer==='string'&&vals.customer?{customer:'已隐藏'}:{}),
            ...(typeof vals.customerName==='string'&&vals.customerName?{customerName:'已隐藏'}:{}),
          }:{}),
          ...(typeof vals.name==='string'&&vals.name?{name:red.redact(vals.name)}:{}),
          ...(typeof vals.style==='string'&&vals.style?{style:red.redact(vals.style)}:{}),
          ...(typeof vals.goal==='string'&&vals.goal?{goal:red.redact(vals.goal)}:{}),
          ...(typeof vals.fabric==='string'&&vals.fabric?{fabric:red.redact(vals.fabric)}:{}),
          ...(typeof vals.note==='string'&&vals.note?{note:red.redact(vals.note)}:{}),
          ...(typeof vals.request==='string'&&vals.request?{request:red.redact(vals.request)}:{}),
          ...(typeof vals.description==='string'&&vals.description?{description:red.redact(vals.description)}:{}),
          ...(red.hideSupplier?{
            ...(Array.isArray(vals.factories)?{factories:[]}:{}),
            ...('factoryId' in vals?{factoryId:''}:{}),
            ...('supplierId' in vals?{supplierId:''}:{}),
            ...(typeof vals.factory==='string'&&vals.factory?{factory:'已隐藏'}:{}),
            ...(typeof vals.supplier==='string'&&vals.supplier?{supplier:'已隐藏'}:{}),
            ...(typeof vals.supplierName==='string'&&vals.supplierName?{supplierName:'已隐藏'}:{}),
            ...(Array.isArray(vals.stages)
              ? {stages:vals.stages.map((st:any)=>!st||typeof st!=='object'?st:{
                  ...st,
                  factoryId:'',
                  ...('supplierId' in st?{supplierId:''}:{}),
                  ...(typeof st.factory==='string'&&st.factory?{factory:'已隐藏'}:{}),
                  ...(typeof st.supplier==='string'&&st.supplier?{supplier:'已隐藏'}:{}),
                  ...(typeof st.supplierName==='string'&&st.supplierName?{supplierName:'已隐藏'}:{}),
                })}
              : {}),
          }:{}),
        },
      };
    }
  }
  if(type==='order_expense'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(red.hideSupplier&&typeof row.vendor==='string'&&row.vendor
          ? {vendor:'已隐藏',supplierMasked:true}
          : typeof row.vendor==='string'&&row.vendor
            ? {vendor:red.redact(row.vendor)}
            : {}),
        ...(typeof row.ref==='string'&&row.ref?{ref:red.redact(row.ref)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(row.voided&&typeof row.voided==='object'&&typeof row.voided.reason==='string'&&row.voided.reason
          ? {voided:{...row.voided,reason:red.redact(row.voided.reason)}}
          : {}),
      };
    }
  }
  if(type==='sample'&&actor){
    const canSup=hasScope(actor,'suppliers:read');
    const canCust=hasScope(actor,'relations:read');
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(!canSup||!canCust||red.active){
      const next={...row};
      const redactSample=(s:string)=>red.redact(s);
      if(typeof next.name==='string'&&next.name)next.name=redactSample(next.name);
      if(typeof next.location==='string'&&next.location)next.location=redactSample(next.location);
      if(typeof next.note==='string'&&next.note)next.note=redactSample(next.note);
      if(Array.isArray(next.positions)){
        next.positions=next.positions.map((pos:any)=>pos&&typeof pos==='object'&&typeof pos.location==='string'?{...pos,location:redactSample(pos.location)}:pos);
      }
      if(!canSup){
        if('supplierId' in next)next.supplierId='';
        if('factoryId' in next)next.factoryId='';
        if(typeof next.supplierName==='string'&&next.supplierName)next.supplierName='已隐藏';
        if(typeof next.factoryName==='string'&&next.factoryName)next.factoryName='已隐藏';
        if(typeof next.supplier==='string'&&next.supplier)next.supplier='已隐藏';
        if(typeof next.factory==='string'&&next.factory)next.factory='已隐藏';
      }
      if(row.manualLinks&&typeof row.manualLinks==='object'){
        next.manualLinks={
          ...row.manualLinks,
          ...(!canSup&&'supplierId' in row.manualLinks?{supplierId:''}:{}),
          ...(!canCust&&'customerId' in row.manualLinks?{customerId:''}:{}),
        };
      }
      if(row.incoming&&typeof row.incoming==='object'){
        const isSupplierIncoming=row.incoming.providerKind==='supplier';
        const canReadDevCustomer=canCust||hasScope(actor,'products:read');
        const maskIncoming=(!canReadDevCustomer&&!isSupplierIncoming)||(!canSup&&isSupplierIncoming);
        if(maskIncoming){
          next.incoming={
            ...row.incoming,
            ...('providerId' in row.incoming?{providerId:''}:{}),
            providerName:row.incoming.providerName?'已隐藏':'',
            contact:'',
          };
        }
      }
      if(row.materialPlan){
        const cleanPlanNode=(node:any):any=>{
          if(typeof node==='string')return redactSample(node);
          if(Array.isArray(node))return node.map(cleanPlanNode);
          if(!node||typeof node!=='object')return node;
          const copy:Record<string,any>={};
          for(const [k,v] of Object.entries(node)){
            if(!canSup&&(k==='supplierId'||k==='factoryId'))copy[k]='';
            else if(!canSup&&(k==='supplier'||k==='factory'||k==='supplierName'||k==='factoryName')&&typeof v==='string'&&v)copy[k]='已隐藏';
            else if(!canCust&&k==='customerId')copy[k]='';
            else if(!canCust&&(k==='customer'||k==='customerName')&&typeof v==='string'&&v)copy[k]='已隐藏';
            else copy[k]=cleanPlanNode(v);
          }
          return copy;
        };
        if(Array.isArray(row.materialPlan)){
          next.materialPlan=cleanPlanNode(row.materialPlan);
        }else if(typeof row.materialPlan==='object'){
          next.materialPlan=cleanPlanNode(row.materialPlan);
        }else if(typeof row.materialPlan==='string'){
          try{
            const parsed=JSON.parse(row.materialPlan);
            next.materialPlan=parsed&&typeof parsed==='object'?JSON.stringify(cleanPlanNode(parsed)):redactSample(row.materialPlan);
          }catch{
            next.materialPlan=!canSup?'已隐藏':redactSample(row.materialPlan);
          }
        }
      }
      return next;
    }
  }
  if(type==='development'){
    const base=developmentReferenceCaseReadRecord(row);
    if(!actor)return base;
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(!red.active)return base;
    const hideSup=red.hideSupplier;
    const hideCust=red.hideCustomer;
    const restBase=hideSup?((({factoryLetters:_fl,...r})=>r)(base)):base;
    const redact=(s:string)=>red.redact(s);
    const nextValues=restBase.values&&typeof restBase.values==='object'
      ? {
          ...restBase.values,
          ...(hideCust&&'customerId' in restBase.values?{customerId:''}:{}),
          ...(hideCust&&typeof restBase.values.customer==='string'&&restBase.values.customer?{customer:'已隐藏'}:{}),
          ...(hideCust&&typeof restBase.values.customerName==='string'&&restBase.values.customerName?{customerName:'已隐藏'}:{}),
          ...(hideCust&&typeof restBase.values.customerCode==='string'&&restBase.values.customerCode?{customerCode:''}:{}),
          ...(typeof restBase.values.name==='string'&&restBase.values.name?{name:redact(restBase.values.name)}:{}),
          ...(typeof restBase.values.style==='string'&&restBase.values.style?{style:redact(restBase.values.style)}:{}),
          ...(typeof restBase.values.fabric==='string'&&restBase.values.fabric?{fabric:redact(restBase.values.fabric)}:{}),
          ...(typeof restBase.values.goal==='string'&&restBase.values.goal?{goal:redact(restBase.values.goal)}:{}),
          ...(typeof restBase.values.requestNote==='string'&&restBase.values.requestNote?{requestNote:redact(restBase.values.requestNote)}:{}),
          ...(typeof restBase.values.note==='string'&&restBase.values.note?{note:redact(restBase.values.note)}:{}),
          ...(hideSup&&Array.isArray(restBase.values.factories)?{factories:[]}:{}),
          ...(hideSup&&'factoryId' in restBase.values?{factoryId:''}:{}),
          ...(hideSup&&'supplierId' in restBase.values?{supplierId:''}:{}),
          ...(hideSup&&typeof restBase.values.factory==='string'&&restBase.values.factory?{factory:'已隐藏'}:{}),
          ...(hideSup&&typeof restBase.values.supplier==='string'&&restBase.values.supplier?{supplier:'已隐藏'}:{}),
          ...(hideSup&&typeof restBase.values.supplierName==='string'&&restBase.values.supplierName?{supplierName:'已隐藏'}:{}),
          ...(hideSup&&Array.isArray(restBase.values.stages)
            ? {stages:restBase.values.stages.map((st:any)=>!st||typeof st!=='object'?st:{
                ...st,
                factoryId:'',
                ...('supplierId' in st?{supplierId:''}:{}),
                ...(typeof st.factory==='string'&&st.factory?{factory:'已隐藏'}:{}),
                ...(typeof st.supplier==='string'&&st.supplier?{supplier:'已隐藏'}:{}),
                ...(typeof st.supplierName==='string'&&st.supplierName?{supplierName:'已隐藏'}:{}),
              })}
            : {}),
        }
      : restBase.values;
    const maskBillingReq=(req:any)=>!req||typeof req!=='object'?req:{
      ...req,
      ...(typeof req.reason==='string'&&req.reason?{reason:redact(req.reason)}:{}),
      ...(Array.isArray(req.lines)
        ? {lines:req.lines.map((line:any)=>!line||typeof line!=='object'?line:{
            ...line,
            ...(typeof line.label==='string'&&line.label?{label:redact(line.label)}:{}),
            ...(typeof line.description==='string'&&line.description?{description:redact(line.description)}:{}),
            ...(typeof line.evidence==='string'&&line.evidence?{evidence:redact(line.evidence)}:{}),
          })}
        : {}),
    };
    const nextBilling=restBase.billing&&typeof restBase.billing==='object'
      ? {
          ...restBase.billing,
          ...(Array.isArray(restBase.billing.expenses)
            ? {expenses:restBase.billing.expenses.map((exp:any)=>!exp||typeof exp!=='object'?exp:{
                ...exp,
                ...(hideSup&&'supplierId' in exp?{supplierId:''}:{}),
                ...(hideSup&&'factoryId' in exp?{factoryId:''}:{}),
                ...(hideSup&&typeof exp.vendor==='string'&&exp.vendor?{vendor:'已隐藏'}:{}),
                ...(hideSup&&typeof exp.supplier==='string'&&exp.supplier?{supplier:'已隐藏'}:{}),
                ...(hideSup&&typeof exp.factory==='string'&&exp.factory?{factory:'已隐藏'}:{}),
                ...(typeof exp.description==='string'&&exp.description?{description:redact(exp.description)}:{}),
                ...(typeof exp.payee==='string'&&exp.payee?{payee:redact(exp.payee)}:{}),
                ...(typeof exp.label==='string'&&exp.label?{label:redact(exp.label)}:{}),
                ...(typeof exp.note==='string'&&exp.note?{note:redact(exp.note)}:{}),
              })}
            : {}),
          ...(Array.isArray(restBase.billing.charges)
            ? {charges:restBase.billing.charges.map((ch:any)=>!ch||typeof ch!=='object'?ch:{
                ...ch,
                ...(typeof ch.description==='string'&&ch.description?{description:redact(ch.description)}:{}),
                ...(typeof ch.evidence==='string'&&ch.evidence?{evidence:redact(ch.evidence)}:{}),
                ...(ch.voided&&typeof ch.voided==='object'&&typeof ch.voided.reason==='string'&&ch.voided.reason
                  ? {voided:{...ch.voided,reason:redact(ch.voided.reason)}}
                  : {}),
              })}
            : {}),
          ...(Array.isArray(restBase.billing.invoices)
            ? {invoices:restBase.billing.invoices.map((inv:any)=>!inv||typeof inv!=='object'?inv:{
                ...inv,
                ...(Array.isArray(inv.lines)
                  ? {lines:inv.lines.map((line:any)=>!line||typeof line!=='object'?line:{
                      ...line,
                      ...(typeof line.description==='string'&&line.description?{description:redact(line.description)}:{}),
                      ...(typeof line.evidence==='string'&&line.evidence?{evidence:redact(line.evidence)}:{}),
                    })}
                  : {}),
              })}
            : {}),
          ...(restBase.billing.request?{request:maskBillingReq(restBase.billing.request)}:{}),
          ...(Array.isArray(restBase.billing.requestHistory)
            ? {requestHistory:restBase.billing.requestHistory.map(maskBillingReq)}
            : {}),
        }
      : restBase.billing;
    return{
      ...restBase,
      ...(hideCust&&'customerId' in restBase?{customerId:''}:{}),
      ...(hideCust&&typeof restBase.customer==='string'&&restBase.customer?{customer:'已隐藏'}:{}),
      ...(typeof restBase.name==='string'&&restBase.name?{name:redact(restBase.name)}:{}),
      ...(typeof restBase.style==='string'&&restBase.style?{style:redact(restBase.style)}:{}),
      ...(typeof restBase.goal==='string'&&restBase.goal?{goal:redact(restBase.goal)}:{}),
      ...(typeof restBase.fabric==='string'&&restBase.fabric?{fabric:redact(restBase.fabric)}:{}),
      ...(typeof restBase.note==='string'&&restBase.note?{note:redact(restBase.note)}:{}),
      ...(hideSup&&restBase.factory?{factory:'已隐藏'}:{}),
      ...(nextValues!==restBase.values?{values:nextValues}:{}),
      ...(nextBilling!==restBase.billing?{billing:nextBilling}:{}),
      ...(Array.isArray(restBase.trimTasks)
        ? {
            trimTasks:restBase.trimTasks.map((t:any)=>!t||typeof t!=='object'?t:{
              ...t,
              ...(hideSup?{supplierId:'',supplierName:t.supplierName?'已隐藏':'',contact:'',supplierMasked:true}:{}),
              ...(hideSup&&Array.isArray(t.fileIds)?{fileIds:[]}:{}),
              ...(typeof t.requirements==='string'&&t.requirements?{requirements:redact(t.requirements)}:{}),
              ...(t.confirmed&&typeof t.confirmed==='object'
                ? {
                    confirmed:{
                      ...t.confirmed,
                      ...(hideSup&&Array.isArray(t.confirmed.fileIds)?{fileIds:[]}:{}),
                      ...(typeof t.confirmed.name==='string'&&t.confirmed.name?{name:redact(t.confirmed.name)}:{}),
                      ...(typeof t.confirmed.specification==='string'&&t.confirmed.specification?{specification:redact(t.confirmed.specification)}:{}),
                      ...(typeof t.confirmed.color==='string'&&t.confirmed.color?{color:redact(t.confirmed.color)}:{}),
                    },
                  }
                : {}),
              ...(Array.isArray(t.notices)
                ? {
                    notices:t.notices.map((n:any)=>!n||typeof n!=='object'?n:{
                      ...n,
                      ...(hideSup?{fileId:''}:{}),
                      ...(n.snapshot&&typeof n.snapshot==='object'?{snapshot:{
                        ...n.snapshot,
                        ...(hideSup?{supplier:'已隐藏',contact:''}:{}),
                        ...(typeof n.snapshot.devName==='string'&&n.snapshot.devName?{devName:redact(n.snapshot.devName)}:{}),
                        ...(typeof n.snapshot.requirements==='string'&&n.snapshot.requirements?{requirements:redact(n.snapshot.requirements)}:{}),
                      }}:{}),
                    }),
                  }
                : {}),
            }),
          }
        : {}),
      ...(restBase.closure&&typeof restBase.closure==='object'&&Array.isArray(restBase.closure.taskResolutions)
        ? {
            closure:{
              ...restBase.closure,
              taskResolutions:restBase.closure.taskResolutions.map((tr:any)=>!tr||typeof tr!=='object'?tr:{
                ...tr,
                ...(hideSup?{factoryId:'',factory:tr.factory?'已隐藏':''}:{}),
                ...(typeof tr.reason==='string'&&tr.reason?{reason:redact(tr.reason)}:{}),
              }),
            },
          }
        : {}),
    };
  }
  if(type==='bank_account')return bankAccountReadRecord(row,actor,state,hiddenSupplierNames,hiddenCustomerNames);
  if(type==='fx_record'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.ref==='string'&&row.ref?{ref:red.redact(row.ref)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.bankName==='string'&&row.bankName?{bankName:red.redact(row.bankName)}:{}),
        ...(row.reversed&&typeof row.reversed==='object'&&typeof row.reversed.reason==='string'&&row.reversed.reason
          ? {reversed:{...row.reversed,reason:red.redact(row.reversed.reason)}}
          : {}),
      };
    }
  }
  if(type==='customer'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.name==='string'&&row.name?{name:red.redact(row.name)}:{}),
        ...(typeof row.address==='string'&&row.address?{address:red.redact(row.address)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.terms==='string'&&row.terms?{terms:red.redact(row.terms)}:{}),
        ...(typeof row.incoterm==='string'&&row.incoterm?{incoterm:red.redact(row.incoterm)}:{}),
        ...(typeof row.remark==='string'&&row.remark?{remark:red.redact(row.remark)}:{}),
        ...(typeof row.bankInfo==='string'&&row.bankInfo?{bankInfo:red.redact(row.bankInfo)}:{}),
        ...(typeof row.billingAddress==='string'&&row.billingAddress?{billingAddress:red.redact(row.billingAddress)}:{}),
        ...(typeof row.shippingAddress==='string'&&row.shippingAddress?{shippingAddress:red.redact(row.shippingAddress)}:{}),
      };
    }
  }
  if(type==='rebate_rate'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.name==='string'&&row.name?{name:red.redact(row.name)}:{}),
        ...(typeof row.description==='string'&&row.description?{description:red.redact(row.description)}:{}),
        ...(typeof row.remark==='string'&&row.remark?{remark:red.redact(row.remark)}:{}),
        ...(typeof row.category==='string'&&row.category?{category:red.redact(row.category)}:{}),
      };
    }
  }
  if(type==='supplier')return supplierReadRecord(row,actor,state,hiddenSupplierNames,hiddenCustomerNames);
  if(type==='payment_request')return paymentRequestReadRecord(row,actor,hiddenSupplierNames,state,hiddenCustomerNames);
  if(type==='fabric_cost_standard')return fabricCostStandardReadRecord(row,actor,state,hiddenSupplierNames,hiddenCustomerNames);
  if(type==='fabric_cost_material')return fabricCostMaterialReadRecord(row,actor,state,hiddenSupplierNames,hiddenCustomerNames);
  if(type==='fabric_cost_snapshot')return fabricCostSnapshotReadRecord(row,actor,state,hiddenSupplierNames,hiddenCustomerNames);
  if(type==='bom'){
    const projected=projectBomRecord(row,actor);
    if(!actor)return projected;
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(!red.active)return projected;
    return{
      ...projected,
      ...(typeof projected.description==='string'&&projected.description?{description:red.redact(projected.description)}:{}),
      ...(typeof (projected as any).note==='string'&&(projected as any).note?{note:red.redact((projected as any).note)}:{}),
      ...(Array.isArray(projected.lines)?{
        lines:projected.lines.map((l:any)=>!l||typeof l!=='object'?l:{
          ...l,
          ...(typeof l.description==='string'&&l.description?{description:red.redact(l.description)}:{}),
          ...(typeof l.note==='string'&&l.note?{note:red.redact(l.note)}:{}),
          ...(typeof l.spec==='string'&&l.spec?{spec:red.redact(l.spec)}:{}),
        }),
      }:{}),
    };
  }
  if(type==='quotation')return quotationReadRecord(row,actor,hiddenSupplierNames,state,hiddenCustomerNames);
  if(type==='product'&&actor){
    const canCost=canReadProductCost(actor)&&!row.costMasked;
    const canSuppliers=hasScope(actor,'suppliers:read');
    const canSourcePrice=canSuppliers&&canReadProductCost(actor)&&!row.costMasked;
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(canCost&&canSuppliers&&canSourcePrice&&!red.active)return row;
    const next={...row};
    if(red.active){
      if(typeof next.name==='string'&&next.name)next.name=red.redact(next.name);
      if(typeof next.nameEn==='string'&&next.nameEn)next.nameEn=red.redact(next.nameEn);
      if(typeof next.composition==='string'&&next.composition)next.composition=red.redact(next.composition);
      if(typeof next.specification==='string'&&next.specification)next.specification=red.redact(next.specification);
      if(typeof next.color==='string'&&next.color)next.color=red.redact(next.color);
      if(typeof next.note==='string'&&next.note)next.note=red.redact(next.note);
      if(red.hideCustomer&&Array.isArray(next.customerCodes))next.customerCodes=[];
    }
    if(!canCost){
      if(/[1-9]/.test(String(row.cost??''))&&Number(row.cost)>0)next.hasApprovedCost=true;
      next.cost='';
      next.costMasked=true;
    }
    if(!canSuppliers){
      next.supplierId='';
      next.supplierCode='';
      next.supplierMasked=true;
      if(next.trimProfile){
        const tp={...next.trimProfile,...(next.trimProfile.parameters?{parameters:{...next.trimProfile.parameters}}:{})};
        delete tp.manufacturerRelationId;
        if(tp.parameters)delete tp.parameters.supplierInformation;
        next.trimProfile=tp;
      }
    }
    if(Array.isArray(row.materialUses)){
      next.materialUses=maskMaterialUsesForActor(row.materialUses,canSuppliers,canCost);
    }
    if((!canSourcePrice||!canSuppliers||red.active)&&Array.isArray(row.sources)){
      next.sources=row.sources.map((rawSrc:any)=>{
        if(!rawSrc||typeof rawSrc!=='object')return rawSrc;
        const {quoteTerms:_terms,...srcRest}=rawSrc;
        const base=!canSourcePrice?srcRest:rawSrc;
        const maskedNote=typeof rawSrc.note==='string'&&rawSrc.note
          ? red.redact(!canSourcePrice?maskProcurementPriceText(rawSrc.note):rawSrc.note)
          : rawSrc.note;
        return{
          ...base,
          ...(typeof rawSrc.note==='string'&&rawSrc.note?{note:maskedNote}:{}),
          ...(!canSourcePrice?{price:'',priceMasked:true}:{}),
          ...(!canSuppliers?{supplierId:'',supplierCode:'',supplierMasked:true}:{}),
        };
      });
    }
    if((!canSourcePrice||!canSuppliers||red.active)&&Array.isArray(row.priceHistory)){
      next.priceHistory=row.priceHistory.map((rawH:any)=>{
        if(!rawH||typeof rawH!=='object')return rawH;
        const {previousTerms:_prev,newTerms:_nextTerms,...hRest}=rawH;
        const base=!canSourcePrice?hRest:rawH;
        const maskedNote=typeof rawH.note==='string'&&rawH.note
          ? red.redact(!canSourcePrice?maskProcurementPriceText(rawH.note):rawH.note)
          : rawH.note;
        return{
          ...base,
          ...(typeof rawH.note==='string'&&rawH.note?{note:maskedNote}:{}),
          ...(!canSourcePrice?{from:rawH.from?'已隐藏':'',to:rawH.to?'已隐藏':''}:{}),
          ...(!canSuppliers?{supplierId:'',supplierMasked:true}:{}),
        };
      });
    }
    return next;
  }
  if(type==='rebate_claim'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const maskTax=!hasScope(actor,'sensitive:tax_base')||Boolean(row.taxMasked);
    const maskSupplier=red.hideSupplier;
    const stripFiles=red.isAgent||maskTax;
    const redactRebateText=(s:string)=>red.redact(s);
    if(maskTax||stripFiles||red.active){
      if(maskTax){
        const {billAllocations:_billAllocations,...restClaim}=row;
        return{
          ...restClaim,
          ...(Array.isArray(row.fileIds)?{fileIds:[]}:{}),
          ...(typeof row.batchRef==='string'&&row.batchRef?{batchRef:redactRebateText(row.batchRef)}:{}),
          taxable:0,
          expected:0,
          taxMasked:true,
          note:'',
          ...(row.approved!==undefined
            ? {
                approved:row.approved&&typeof row.approved==='object'
                  ? {...row.approved,amount:0,reason:''}
                  : 0,
              }
            : {}),
          ...(row.received!==undefined?{received:0}:{}),
          ...(row.withdrawn&&typeof row.withdrawn==='object'?{withdrawn:{...row.withdrawn,reason:''}}:{}),
          ...(row.settled&&typeof row.settled==='object'?{settled:{...row.settled,reason:''}}:{}),
          ...(Array.isArray(row.receipts)
            ? {
                receipts:row.receipts.map((r:any)=>!r||typeof r!=='object'?r:{
                  ...r,
                  receiptId:'',
                  amount:0,
                  ...(r.reversed&&typeof r.reversed==='object'?{reversed:{...r.reversed,reason:''}}:{}),
                }),
              }
            : {}),
          ...(Array.isArray(row.lines)
            ? {
                lines:row.lines.map((l:any)=>{
                  if(!l||typeof l!=='object')return l;
                  const {parts:_parts,inputTaxCap:_cap,excluded:_excluded,taxLimited:_limited,billTotalTaxable:_billTotal,...lineRest}=l;
                  return{
                    ...lineRest,
                    taxable:0,
                    rebate:0,
                    ...(maskSupplier?{supplier:'已隐藏'}:{}),
                  };
                }),
              }
            : {}),
        };
      }
      return{
        ...row,
        ...(stripFiles&&Array.isArray(row.fileIds)?{fileIds:[]}:{}),
        ...(typeof row.batchRef==='string'&&row.batchRef?{batchRef:redactRebateText(row.batchRef)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:redactRebateText(row.note)}:{}),
        ...(row.approved&&typeof row.approved==='object'&&typeof row.approved.reason==='string'&&row.approved.reason
          ? {approved:{...row.approved,reason:redactRebateText(row.approved.reason)}}
          : {}),
        ...(row.withdrawn&&typeof row.withdrawn==='object'&&typeof row.withdrawn.reason==='string'&&row.withdrawn.reason
          ? {withdrawn:{...row.withdrawn,reason:redactRebateText(row.withdrawn.reason)}}
          : {}),
        ...(row.settled&&typeof row.settled==='object'&&typeof row.settled.reason==='string'&&row.settled.reason
          ? {settled:{...row.settled,reason:redactRebateText(row.settled.reason)}}
          : {}),
        ...(Array.isArray(row.receipts)
          ? {
              receipts:row.receipts.map((r:any)=>!r||typeof r!=='object'?r:{
                ...r,
                ...(r.reversed&&typeof r.reversed==='object'&&typeof r.reversed.reason==='string'&&r.reversed.reason
                  ? {reversed:{...r.reversed,reason:redactRebateText(r.reversed.reason)}}
                  : {}),
              }),
            }
          : {}),
        ...(maskSupplier&&Array.isArray(row.lines)
          ? {lines:row.lines.map((l:any)=>!l||typeof l!=='object'?l:{...l,supplier:'已隐藏'})}
          : {}),
      };
    }
  }
  if(type==='payable_bill'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const isAgent=red.isAgent;
    const canReadBank=hasScope(actor,'invoices:write')||hasScope(actor,'vouchers:read')||hasScope(actor,'vouchers:write');
    const canProcPrice=hasScope(actor,'procurement:write')||hasScope(actor,'reports:admin');
    const maskTax=!hasScope(actor,'sensitive:tax_base')||Boolean(row.taxMasked);
    const taxDocument=row.invoiceType==='vat-special'||hasTaxAmount(row.taxAmount)||billHasHistoricalVatSpecial(row);
    const stripFiles=isAgent
      ||(!canProcPrice&&!canReadBank&&!hasScope(actor,'invoices:reconcile')&&!hasScope(actor,'sensitive:tax_base'))
      ||(maskTax&&taxDocument);
    const maskSupplier=red.hideSupplier;
    if(maskTax||stripFiles||maskSupplier||red.active){
      const extraSup=maskSupplier&&typeof row.supplier==='string'&&row.supplier.trim()?[row.supplier.trim()]:undefined;
      const redactBill=(s:string)=>red.redact(s,extraSup);
      return{
        ...row,
        ...(typeof row.note==='string'&&row.note?{note:redactBill(row.note)}:{}),
        ...(typeof row.reason==='string'&&row.reason?{reason:redactBill(row.reason)}:{}),
        ...(row.reversed&&typeof row.reversed==='object'&&typeof row.reversed.reason==='string'&&row.reversed.reason?{reversed:{...row.reversed,reason:redactBill(row.reversed.reason)}}:{}),
        ...(row.voided&&typeof row.voided==='object'&&typeof row.voided.reason==='string'&&row.voided.reason?{voided:{...row.voided,reason:redactBill(row.voided.reason)}}:{}),
        ...(maskTax
          ? {
              taxAmount:0,
              taxRate:'',
              taxMasked:true,
              ...(taxDocument
                ? {
                    note:'',
                    ...(row.voided&&typeof row.voided==='object'?{voided:{...row.voided,reason:''}}:{}),
                  }
                : {}),
            }
          : {}),
        ...(stripFiles&&Array.isArray(row.fileIds)?{fileIds:[]}:{}),
        ...(Array.isArray(row.invoiceTypeHistory)&&((maskTax&&taxDocument)||stripFiles||maskSupplier||red.active)
          ? {
              invoiceTypeHistory:row.invoiceTypeHistory.map((entry:any)=>!entry||typeof entry!=='object'?entry:{
                ...entry,
                ...(typeof entry.reason==='string'&&entry.reason?{reason:redactBill(entry.reason)}:{}),
                ...(maskTax&&taxDocument?{reason:''}:{}),
                ...(stripFiles&&Array.isArray(entry.fileIds)?{fileIds:[]}:{}),
              }),
            }
          : {}),
        ...(maskSupplier?{supplier:'已隐藏',...('supplierId' in row?{supplierId:''}:{})}:{}),
      };
    }
  }

  if(type==='payable_settlement'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const canReadBank=hasScope(actor,'invoices:write')||hasScope(actor,'vouchers:read')||hasScope(actor,'vouchers:write');
    const canProcPrice=hasScope(actor,'procurement:write')||hasScope(actor,'reports:admin');
    const stripFiles=red.isAgent||(!canProcPrice&&!canReadBank&&!hasScope(actor,'invoices:reconcile'));
    if(stripFiles||red.active){
      const extraSup=red.hideSupplier&&typeof row.supplier==='string'&&row.supplier.trim()?[row.supplier.trim()]:undefined;
      const redactSt=(s:string)=>red.redact(s,extraSup);
      return{
        ...row,
        ...(stripFiles&&Array.isArray(row.fileIds)?{fileIds:[]}:{}),
        ...(row.confirmation&&typeof row.confirmation==='object'&&(stripFiles||red.active)
          ? {
              confirmation:{
                ...row.confirmation,
                ...(stripFiles&&Array.isArray(row.confirmation.deductionFileIds)?{deductionFileIds:[]}:{}),
                ...(red.active&&typeof row.confirmation.note==='string'&&row.confirmation.note?{note:redactSt(row.confirmation.note)}:{}),
                ...(red.active&&typeof row.confirmation.adjustReason==='string'&&row.confirmation.adjustReason?{adjustReason:redactSt(row.confirmation.adjustReason)}:{}),
                ...(red.active&&Array.isArray(row.confirmation.disputeDecisions)
                  ? {
                      disputeDecisions:row.confirmation.disputeDecisions.map((dd:any)=>dd&&typeof dd==='object'&&typeof dd.reason==='string'&&dd.reason?{...dd,reason:redactSt(dd.reason)}:dd),
                    }
                  : {}),
              },
            }
          : {}),
        ...(red.active&&Array.isArray(row.disputes)
          ? {
              disputes:row.disputes.map((d:any)=>d&&typeof d==='object'&&typeof d.description==='string'&&d.description?{...d,description:redactSt(d.description)}:d),
            }
          : {}),
        ...(red.hideSupplier?{supplier:'已隐藏',...('supplierId' in row?{supplierId:''}:{})}:{}),
        ...(red.active&&typeof row.note==='string'&&row.note?{note:redactSt(row.note)}:{}),
        ...(red.active&&typeof row.reason==='string'&&row.reason?{reason:redactSt(row.reason)}:{}),
        ...(red.active&&row.returned&&typeof row.returned==='object'&&typeof row.returned.reason==='string'&&row.returned.reason?{returned:{...row.returned,reason:redactSt(row.returned.reason)}}:{}),
        ...(red.active&&row.cancelled&&typeof row.cancelled==='object'&&typeof row.cancelled.reason==='string'&&row.cancelled.reason?{cancelled:{...row.cancelled,reason:redactSt(row.cancelled.reason)}}:{}),
        ...(red.active&&row.reversed&&typeof row.reversed==='object'&&typeof row.reversed.reason==='string'&&row.reversed.reason?{reversed:{...row.reversed,reason:redactSt(row.reversed.reason)}}:{}),
      };
    }
  }
  if((type==='supplier_payment'||type==='payable_payment')&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const canReadBank=hasScope(actor,'invoices:write')||hasScope(actor,'vouchers:read')||hasScope(actor,'vouchers:write');
    const stripFiles=red.isAgent||!canReadBank;
    if(stripFiles||red.active){
      const extraSup=red.hideSupplier&&typeof row.supplier==='string'&&row.supplier.trim()?[row.supplier.trim()]:undefined;
      const redactSp=(s:string)=>red.redact(s,extraSup);
      return{
        ...row,
        ...(stripFiles&&Array.isArray(row.fileIds)?{fileIds:[]}:{}),
        ...(red.hideSupplier?{supplier:'已隐藏',...('supplierId' in row?{supplierId:''}:{})}:{}),
        ...(red.active&&typeof row.reference==='string'&&row.reference?{reference:redactSp(row.reference)}:{}),
        ...(red.active&&typeof row.ref==='string'&&row.ref?{ref:redactSp(row.ref)}:{}),
        ...(red.active&&typeof row.note==='string'&&row.note?{note:redactSp(row.note)}:{}),
        ...(red.active&&typeof row.reason==='string'&&row.reason?{reason:redactSp(row.reason)}:{}),
        ...(red.active&&row.planLinked&&typeof row.planLinked==='object'&&typeof row.planLinked.note==='string'&&row.planLinked.note?{planLinked:{...row.planLinked,note:redactSp(row.planLinked.note)}}:{}),
        ...(red.active&&row.reversed&&typeof row.reversed==='object'&&typeof row.reversed.reason==='string'&&row.reversed.reason?{reversed:{...row.reversed,reason:redactSp(row.reversed.reason)}}:{}),
      };
    }
  }
  if((type==='payment_plan'||type==='payable_deduction'||type==='prepayment_move'||type==='payable_reversal')&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const extraSup=red.hideSupplier&&typeof row.supplier==='string'&&row.supplier.trim()?[row.supplier.trim()]:undefined;
      const redactPay=(s:string)=>red.redact(s,extraSup);
      return{
        ...row,
        ...(red.hideSupplier?{supplier:'已隐藏',...('supplierId' in row?{supplierId:''}:{})}:{}),
        ...(typeof row.reference==='string'&&row.reference?{reference:redactPay(row.reference)}:{}),
        ...(typeof row.ref==='string'&&row.ref?{ref:redactPay(row.ref)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:redactPay(row.note)}:{}),
        ...(typeof row.reason==='string'&&row.reason?{reason:redactPay(row.reason)}:{}),
        ...(typeof row.trigger==='string'&&row.trigger?{trigger:redactPay(row.trigger)}:{}),
        ...(typeof row.basis==='string'&&row.basis?{basis:redactPay(row.basis)}:{}),
        ...(row.cancelled&&typeof row.cancelled==='object'&&typeof row.cancelled.reason==='string'&&row.cancelled.reason?{cancelled:{...row.cancelled,reason:redactPay(row.cancelled.reason)}}:{}),
        ...(row.reversed&&typeof row.reversed==='object'&&typeof row.reversed.reason==='string'&&row.reversed.reason?{reversed:{...row.reversed,reason:redactPay(row.reversed.reason)}}:{}),
      };
    }
  }
  if(type==='claim'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const coord=row.coordination&&typeof row.coordination==='object'?row.coordination:null;
      const claimSupNames=red.hideSupplier?[...new Set([
        ...(Array.isArray(coord?.notices)?coord.notices.map((n:any)=>typeof n?.supplierName==='string'?n.supplierName.trim():''):[]),
        ...(Array.isArray(coord?.recoveries)?coord.recoveries.map((r:any)=>typeof r?.supplierName==='string'?r.supplierName.trim():''):[]),
      ].filter(Boolean))]:undefined;
      const redact=(s:string)=>red.redact(s,claimSupNames);
      return{
        ...row,
        ...(red.hideCustomer&&typeof row.customer==='string'&&row.customer?{customer:'已隐藏'}:{}),
        ...(red.hideCustomer&&'customerId' in row?{customerId:''}:{}),
        ...(red.hideCustomer&&typeof row.contact==='string'&&row.contact?{contact:'已隐藏'}:{}),
        ...(typeof row.problem==='string'&&row.problem?{problem:redact(row.problem)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:redact(row.note)}:{}),
        ...(typeof row.cancelReason==='string'&&row.cancelReason?{cancelReason:redact(row.cancelReason)}:{}),
        ...(Array.isArray(row.dispositions)
          ? {dispositions:row.dispositions.map((d:any)=>!d||typeof d!=='object'?d:{
              ...d,
              ...(typeof d.basis==='string'&&d.basis?{basis:redact(d.basis)}:{}),
              ...(typeof d.decisionNote==='string'&&d.decisionNote?{decisionNote:redact(d.decisionNote)}:{}),
              ...(typeof d.cancelReason==='string'&&d.cancelReason?{cancelReason:redact(d.cancelReason)}:{}),
              ...(typeof d.snapshot==='string'&&d.snapshot?{snapshot:redactClaimApprovalSnapshotJson(d.snapshot,redact,red.hideCustomer)}:{}),
              ...(d.goodsSource&&typeof d.goodsSource==='object'?{goodsSource:{
                ...d.goodsSource,
                ...(red.hideCustomer&&'customerId' in d.goodsSource?{customerId:''}:{}),
                ...(typeof d.goodsSource.name==='string'&&d.goodsSource.name?{name:redact(d.goodsSource.name)}:{}),
                ...(typeof d.goodsSource.style==='string'&&d.goodsSource.style?{style:redact(d.goodsSource.style)}:{}),
              }}:{}),
            })}
          : {}),
        ...(coord
          ? {
              coordination:{
                ...coord,
                ...(Array.isArray(coord.notices)
                  ? {notices:coord.notices.map((n:any)=>!n||typeof n!=='object'?n:{
                      ...n,
                      ...(red.hideSupplier
                        ? {supplierId:'',supplierName:'已隐藏',...(typeof n.factoryChannel==='string'&&n.factoryChannel?{factoryChannel:'已隐藏'}:{})}
                        : (typeof n.factoryChannel==='string'&&n.factoryChannel?{factoryChannel:redact(n.factoryChannel)}:{})),
                      ...(typeof n.note==='string'?{note:redact(n.note)}:{}),
                      ...(typeof n.factoryNote==='string'?{factoryNote:redact(n.factoryNote)}:{}),
                      ...(typeof n.internalNote==='string'?{internalNote:redact(n.internalNote)}:{}),
                    })}
                  : {}),
                ...(Array.isArray(coord.verifications)
                  ? {verifications:coord.verifications.map((v:any)=>!v||typeof v!=='object'?v:{
                      ...v,
                      ...(typeof v.factoryResponse==='string'?{factoryResponse:redact(v.factoryResponse)}:{}),
                      ...(typeof v.scope==='string'?{scope:redact(v.scope)}:{}),
                      ...(typeof v.mitigation==='string'?{mitigation:redact(v.mitigation)}:{}),
                    })}
                  : {}),
                ...(Array.isArray(coord.recoveries)
                  ? {recoveries:coord.recoveries.map((r:any)=>!r||typeof r!=='object'?r:{
                      ...r,
                      ...(red.hideSupplier?{supplierId:'',supplierName:'已隐藏'}:{}),
                      ...(typeof r.basis==='string'?{basis:redact(r.basis)}:{}),
                      ...(typeof r.agreedNote==='string'?{agreedNote:redact(r.agreedNote)}:{}),
                      ...(typeof r.waiveReason==='string'?{waiveReason:redact(r.waiveReason)}:{}),
                      ...(typeof r.settledRef==='string'?{settledRef:redact(r.settledRef)}:{}),
                      ...(Array.isArray(r.settlements)
                        ? {settlements:r.settlements.map((st:any)=>!st||typeof st!=='object'?st:{
                            ...st,
                            ...(typeof st.payerBasis==='string'&&st.payerBasis?{payerBasis:redact(st.payerBasis)}:{}),
                            ...(typeof st.reference==='string'&&st.reference?{reference:redact(st.reference)}:{}),
                            ...(st.reversed&&typeof st.reversed==='object'&&typeof st.reversed.reason==='string'&&st.reversed.reason
                              ? {reversed:{...st.reversed,reason:redact(st.reversed.reason)}}
                              : {}),
                          })}
                        : {}),
                      ...(Array.isArray(r.events)
                        ? {events:r.events.map((ev:any)=>ev&&typeof ev==='object'&&typeof ev.note==='string'?{...ev,note:redact(ev.note)}:ev)}
                        : {}),
                    })}
                  : {}),
              },
            }
          : {}),
      };
    }
  }
  if(type==='warehouse'&&actor){
    if(!hasScope(actor,'suppliers:read')&&(row.custodian==='supplier'||Boolean(row.supplierId))){
      return{
        ...row,
        supplierId:'',
        ...(typeof row.name==='string'&&row.name?{name:'已隐藏'}:{}),
        ...(typeof row.address==='string'&&row.address?{address:'已隐藏'}:{}),
        ...(typeof row.note==='string'&&row.note?{note:'已隐藏'}:{}),
        ...(typeof row.contact==='string'&&row.contact?{contact:'已隐藏'}:{}),
        ...(typeof row.remark==='string'&&row.remark?{remark:'已隐藏'}:{}),
        supplierMasked:true,
      };
    }
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.name==='string'&&row.name?{name:red.redact(row.name)}:{}),
        ...(typeof row.address==='string'&&row.address?{address:red.redact(row.address)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.contact==='string'&&row.contact?{contact:red.redact(row.contact)}:{}),
        ...(typeof row.remark==='string'&&row.remark?{remark:red.redact(row.remark)}:{}),
      };
    }
  }
  if(type==='dev_version'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const canSuppliers=!red.hideSupplier;
    const canCost=canReadProductCost(actor);
    if(red.active||(!canCost&&Array.isArray(row.materialUses))){
      return{
        ...row,
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.fabric==='string'&&row.fabric?{fabric:red.redact(row.fabric)}:{}),
        ...(row.minor&&typeof row.minor==='object'&&typeof row.minor.change==='string'&&row.minor.change
          ? {minor:{...row.minor,change:red.redact(row.minor.change)}}
          : {}),
        ...(row.taskEnd&&typeof row.taskEnd==='object'&&typeof row.taskEnd.reason==='string'&&row.taskEnd.reason
          ? {taskEnd:{...row.taskEnd,reason:red.redact(row.taskEnd.reason)}}
          : {}),
        ...(!canSuppliers
          ? {
              factoryId:'',
              factory:row.factory?'已隐藏':'',
              ...(Array.isArray(row.stages)
                ? {stages:row.stages.map((st:any)=>!st||typeof st!=='object'?st:{...st,factoryId:'',factory:st.factory?'已隐藏':''})}
                : {}),
              ...(Array.isArray(row.stageHandovers)
                ? {stageHandovers:row.stageHandovers.map((sh:any)=>sh&&typeof sh==='object'&&typeof sh.note==='string'&&sh.note?{...sh,note:red.redact(sh.note)}:sh)}
                : {}),
              ...(Array.isArray(row.notices)
                ? {
                    notices:row.notices.map((n:any)=>!n||typeof n!=='object'?n:{
                      ...n,
                      fileId:'',
                      ...(n.snapshot&&typeof n.snapshot==='object'?{snapshot:{...n.snapshot,factory:'已隐藏',...(typeof n.snapshot.stageChain==='string'&&n.snapshot.stageChain?{stageChain:'已隐藏'}:{})}}:{}),
                    }),
                  }
                : {}),
            }
          : {
              ...(Array.isArray(row.stageHandovers)
                ? {stageHandovers:row.stageHandovers.map((sh:any)=>sh&&typeof sh==='object'&&typeof sh.note==='string'&&sh.note?{...sh,note:red.redact(sh.note)}:sh)}
                : {}),
            }),
        ...(Array.isArray(row.materialUses)?{materialUses:maskMaterialUsesForActor(row.materialUses,canSuppliers,canCost)}:{}),
      };
    }
  }
  if(type==='sample_movement'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const extraSup=red.hideSupplier?[
        typeof row.incomingTransfer?.supplierName==='string'?row.incomingTransfer.supplierName.trim():'',
        typeof row.referenceTransfer?.supplierName==='string'?row.referenceTransfer.supplierName.trim():'',
        row.kind==='returnFactory'&&typeof row.person==='string'?row.person.trim():'',
      ].filter(Boolean):undefined;
      const redact=(s:string)=>red.redact(s,extraSup);
      const maskTransfer=(tr:any)=>({
        ...tr,
        ...(red.hideSupplier?{supplierId:'',supplierName:'已隐藏'}:{}),
        ...(tr.delivery&&typeof tr.delivery==='object'
          ? {delivery:{
              ...tr.delivery,
              ...(typeof tr.delivery.recipient==='string'?{recipient:redact(tr.delivery.recipient)}:{}),
              ...(typeof tr.delivery.address==='string'?{address:redact(tr.delivery.address)}:{}),
              ...(typeof tr.delivery.evidence==='string'?{evidence:redact(tr.delivery.evidence)}:{}),
            }}
          : {}),
      });
      return{
        ...row,
        ...(red.hideSupplier&&row.kind==='returnFactory'&&typeof row.person==='string'&&row.person.trim()
          ? {person:'已隐藏'}
          : typeof row.person==='string'?{person:redact(row.person)}:{}),
        ...(typeof row.location==='string'?{location:redact(row.location)}:{}),
        ...(typeof row.sourceLocation==='string'?{sourceLocation:redact(row.sourceLocation)}:{}),
        ...(typeof row.destination==='string'?{destination:redact(row.destination)}:{}),
        ...(typeof row.note==='string'?{note:redact(row.note)}:{}),
        ...(row.commercialReturn&&typeof row.commercialReturn==='object'&&typeof row.commercialReturn.location==='string'
          ? {commercialReturn:{...row.commercialReturn,location:redact(row.commercialReturn.location)}}
          : {}),
        ...(row.incomingTransfer&&typeof row.incomingTransfer==='object'?{incomingTransfer:maskTransfer(row.incomingTransfer)}:{}),
        ...(row.referenceTransfer&&typeof row.referenceTransfer==='object'?{referenceTransfer:maskTransfer(row.referenceTransfer)}:{}),
      };
    }
  }
  if(type==='receipt'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const extraSup=red.hideSupplier&&typeof row.materialDelivery?.supplier==='string'&&row.materialDelivery.supplier.trim()?[row.materialDelivery.supplier.trim()]:undefined;
      const redact=(s:string)=>red.redact(s,extraSup);
      return{
        ...row,
        ...(red.hideSupplier&&row.destination==='supplier'?{location:'已隐藏'}:typeof row.location==='string'?{location:redact(row.location)}:{}),
        ...(typeof row.evidence==='string'?{evidence:redact(row.evidence)}:{}),
        ...(row.reversed&&typeof row.reversed==='object'&&typeof row.reversed.reason==='string'
          ? {reversed:{...row.reversed,reason:redact(row.reversed.reason)}}
          : {}),
        ...(Array.isArray(row.returns)
          ? {returns:row.returns.map((rt:any)=>rt&&typeof rt==='object'&&typeof rt.evidence==='string'?{...rt,evidence:redact(rt.evidence)}:rt)}
          : {}),
        ...(Array.isArray(row.postReceiptRejections)
          ? {postReceiptRejections:row.postReceiptRejections.map((pr:any)=>!pr||typeof pr!=='object'?pr:{
              ...pr,
              ...(typeof pr.location==='string'?{location:redact(pr.location)}:{}),
              ...(typeof pr.evidence==='string'?{evidence:redact(pr.evidence)}:{}),
            })}
          : {}),
        ...(row.materialDelivery&&typeof row.materialDelivery==='object'
          ? {
              materialDelivery:{
                ...row.materialDelivery,
                ...(red.hideSupplier?{supplierId:'',...(typeof row.materialDelivery.supplier==='string'?{supplier:'已隐藏'}:{})}:{}),
                ...(row.materialDelivery.confirmation&&typeof row.materialDelivery.confirmation==='object'&&typeof row.materialDelivery.confirmation.evidence==='string'
                  ? {confirmation:{...row.materialDelivery.confirmation,evidence:redact(row.materialDelivery.confirmation.evidence)}}
                  : {}),
                ...(Array.isArray(row.materialDelivery.receivingChecks)
                  ? {receivingChecks:row.materialDelivery.receivingChecks.map((ck:any)=>ck&&typeof ck==='object'&&typeof ck.evidence==='string'?{...ck,evidence:redact(ck.evidence)}:ck)}
                  : {}),
              },
            }
          : {}),
      };
    }
  }
  if(type==='receipt_record'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.payer==='string'&&row.payer?{payer:(red.hideCustomer||red.hideSupplier)?'已隐藏':red.redact(row.payer)}:{}),
        ...(typeof row.ref==='string'&&row.ref?{ref:red.hideCustomer?'已隐藏':red.redact(row.ref)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
      };
    }
  }
  // 报价、订单与采购记录里内嵌的生成文件都不带快照，和单独读取文件一致（同时避免采购合同快照向无单价权限岗位泄漏价格）。
  if(type==='purchase'){
    let next=Array.isArray(row.documents)?{...row,documents:row.documents.map(({snapshot:_snapshot,...document}:any)=>document)}:row;
    if(actor){
      const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
      const maskPrice=!canReadProcurementPrice(actor)||Boolean(next.priceMasked);
      const maskSupplier=red.hideSupplier;
      if(maskPrice||red.active){
        const poExtraSup=maskSupplier?[
          typeof next.supplier==='string'?next.supplier.trim():'',
          typeof next.transferredTo?.supplier==='string'?next.transferredTo.supplier.trim():'',
          typeof next.transferredFrom?.supplier==='string'?next.transferredFrom.supplier.trim():'',
          typeof next.stageTerms?.deliverToSupplier==='string'?next.stageTerms.deliverToSupplier.trim():'',
        ].filter(Boolean):undefined;
        const redactPo=(s:string)=>red.redact(s,poExtraSup);
        next={
          ...next,
          ...(maskPrice
            ? {
                price:0,
                priceMasked:true,
                fileIds:[],
                ...(next.offlineSend&&typeof next.offlineSend==='object'?{offlineSend:{...next.offlineSend,fileIds:[]}}:{}),
                ...(next.supplierConfirmation&&typeof next.supplierConfirmation==='object'?{supplierConfirmation:{...next.supplierConfirmation,fileIds:[]}}:{}),
              }
            : {}),
          ...(Array.isArray(next.documents)
            ? {
                documents:next.documents.map((doc:any)=>{
                  if(!doc||typeof doc!=='object')return doc;
                  const base=maskPrice?(({fileId:_fid,...rest}:any)=>rest)(doc):{...doc};
                  if(maskSupplier&&typeof base.fileName==='string'&&base.fileName){
                    base.fileName=`${(typeof next.code==='string'&&next.code.trim())||(typeof base.number==='string'&&base.number.trim())||'PO'}${typeof base.revision==='number'&&Number.isFinite(base.revision)&&base.revision>0?`-V${base.revision}`:''}.pdf`;
                  }else if(red.active&&typeof base.fileName==='string'&&base.fileName){
                    base.fileName=redactPo(base.fileName);
                  }
                  return base;
                }),
              }
            : {}),
          ...(red.active
            ? {
                ...(maskSupplier?{supplier:'已隐藏',supplierId:'',supplierMasked:true}:{}),
                ...(typeof next.description==='string'&&next.description?{description:redactPo(next.description)}:{}),
                ...(typeof next.destination==='string'&&next.destination?{destination:redactPo(next.destination)}:{}),
                ...(typeof next.terms==='string'&&next.terms?{terms:redactPo(next.terms)}:{}),
                ...(typeof next.note==='string'&&next.note?{note:redactPo(next.note)}:{}),
                ...(next.decision&&typeof next.decision==='object'&&typeof next.decision.note==='string'&&next.decision.note?{decision:{...next.decision,note:redactPo(next.decision.note)}}:{}),
                ...(next.cancellation&&typeof next.cancellation==='object'&&typeof next.cancellation.reason==='string'&&next.cancellation.reason?{cancellation:{...next.cancellation,reason:redactPo(next.cancellation.reason)}}:{}),
                ...(next.transferredTo&&typeof next.transferredTo==='object'?{transferredTo:{...next.transferredTo,...(maskSupplier?{supplierId:'',supplier:'已隐藏'}:{}),...(typeof next.transferredTo.reason==='string'&&next.transferredTo.reason?{reason:redactPo(next.transferredTo.reason)}:{})}}:{}),
                ...(next.transferredFrom&&typeof next.transferredFrom==='object'?{transferredFrom:{...next.transferredFrom,...(maskSupplier?{supplierId:'',supplier:'已隐藏'}:{}),...(typeof next.transferredFrom.reason==='string'&&next.transferredFrom.reason?{reason:redactPo(next.transferredFrom.reason)}:{})}}:{}),
                ...(Array.isArray(next.dueChanges)?{dueChanges:next.dueChanges.map((dc:any)=>dc&&typeof dc==='object'&&typeof dc.reason==='string'&&dc.reason?{...dc,reason:redactPo(dc.reason)}:dc)}:{}),
                ...(next.offlineSend&&typeof next.offlineSend==='object'?{offlineSend:{...next.offlineSend,...(maskPrice?{fileIds:[]}:{}),...(typeof next.offlineSend.evidence==='string'&&next.offlineSend.evidence?{evidence:redactPo(next.offlineSend.evidence)}:{})}}:{}),
                ...(next.supplierConfirmation&&typeof next.supplierConfirmation==='object'?{supplierConfirmation:{...next.supplierConfirmation,...(maskPrice?{fileIds:[]}:{}),...(typeof next.supplierConfirmation.evidence==='string'&&next.supplierConfirmation.evidence?{evidence:redactPo(next.supplierConfirmation.evidence)}:{})}}:{}),
                ...(maskSupplier&&next.stageTerms&&typeof next.stageTerms==='object'&&(next.stageTerms.deliverToSupplierId||next.stageTerms.deliverToSupplier)
                  ? {
                      stageTerms:{
                        ...next.stageTerms,
                        ...(next.stageTerms.deliverToSupplierId?{deliverToSupplierId:''}:{}),
                        ...(next.stageTerms.deliverToSupplier?{deliverToSupplier:'已隐藏'}:{}),
                      },
                    }
                  : {}),
              }
            : {}),
          ...(Array.isArray(next.revisionHistory)
            ? {
                revisionHistory:next.revisionHistory.map((rev:any)=>{
                  if(!rev||typeof rev!=='object')return rev;
                  const revSup=maskSupplier&&typeof rev.snapshot?.supplier==='string'&&rev.snapshot.supplier.trim()?[...(poExtraSup??[]),rev.snapshot.supplier.trim()]:poExtraSup;
                  const redactRev=(s:string)=>red.redact(s,revSup);
                  return{
                    ...rev,
                    ...(red.active
                      ? {
                          ...(typeof rev.note==='string'&&rev.note?{note:redactRev(rev.note)}:{}),
                          ...(typeof rev.evidence==='string'&&rev.evidence?{evidence:redactRev(rev.evidence)}:{}),
                          ...(typeof rev.reason==='string'&&rev.reason?{reason:redactRev(rev.reason)}:{}),
                        }
                      : {}),
                    ...(rev.snapshot&&typeof rev.snapshot==='object'
                      ? {
                          snapshot:{
                            ...rev.snapshot,
                            ...(maskPrice?{price:0,priceMasked:true,fileIds:[]}:{}),
                            ...(red.active
                              ? {
                                  ...(maskSupplier?{supplier:'已隐藏',supplierId:'',supplierMasked:true}:{}),
                                  ...(typeof rev.snapshot.description==='string'&&rev.snapshot.description?{description:redactRev(rev.snapshot.description)}:{}),
                                  ...(typeof rev.snapshot.destination==='string'&&rev.snapshot.destination?{destination:redactRev(rev.snapshot.destination)}:{}),
                                  ...(typeof rev.snapshot.terms==='string'&&rev.snapshot.terms?{terms:redactRev(rev.snapshot.terms)}:{}),
                                  ...(typeof rev.snapshot.note==='string'&&rev.snapshot.note?{note:redactRev(rev.snapshot.note)}:{}),
                                  ...(maskSupplier&&rev.snapshot.stageTerms&&typeof rev.snapshot.stageTerms==='object'&&(rev.snapshot.stageTerms.deliverToSupplierId||rev.snapshot.stageTerms.deliverToSupplier)
                                    ? {
                                        stageTerms:{
                                          ...rev.snapshot.stageTerms,
                                          ...(rev.snapshot.stageTerms.deliverToSupplierId?{deliverToSupplierId:''}:{}),
                                          ...(rev.snapshot.stageTerms.deliverToSupplier?{deliverToSupplier:'已隐藏'}:{}),
                                        },
                                      }
                                    : {}),
                                }
                              : {}),
                          },
                        }
                      : {}),
                  };
                }),
              }
            : {}),
          ...((maskPrice||red.active)&&Array.isArray(next.amendments)
            ? {
                amendments:next.amendments.map((am:any)=>{
                  if(!am||typeof am!=='object')return am;
                  return{
                    ...am,
                    ...(maskPrice
                      ? {
                          fileIds:[],
                          ...(am.from&&typeof am.from==='object'?{from:{...am.from,price:0}}:{}),
                          ...(am.to&&typeof am.to==='object'?{to:{...am.to,price:0}}:{}),
                        }
                      : {}),
                    ...(red.active
                      ? {
                          ...(typeof am.reason==='string'&&am.reason?{reason:redactPo(am.reason)}:{}),
                          ...(typeof am.evidence==='string'&&am.evidence?{evidence:redactPo(am.evidence)}:{}),
                          ...(typeof am.note==='string'&&am.note?{note:redactPo(am.note)}:{}),
                          ...(am.decision&&typeof am.decision==='object'&&typeof am.decision.note==='string'&&am.decision.note?{decision:{...am.decision,note:redactPo(am.decision.note)}}:{}),
                        }
                      : {}),
                  };
                }),
              }
            : {}),
        };
      }
    }
    return next;
  }
  if(type==='rfq'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const maskPrice=!canReadProcurementPrice(actor);
    const maskSupplier=red.hideSupplier;
    if(maskPrice||red.active){
      const rfqExtraSup=maskSupplier?[
        ...(Array.isArray(row.quotes)?row.quotes.flatMap((q:any)=>[typeof q?.supplier==='string'?q.supplier.trim():'',typeof q?.supplierName==='string'?q.supplierName.trim():'']):[]),
        typeof row.award?.supplier==='string'?row.award.supplier.trim():'',
      ].filter(Boolean):undefined;
      const redactRfq=(s:string)=>red.redact(s,rfqExtraSup);
      return{
        ...row,
        ...(maskSupplier&&Array.isArray(row.supplierIds)?{supplierIds:[]}:{}),
        ...(Array.isArray(row.quotes)
          ? {
              quotes:row.quotes.map((q:any)=>{
                if(!q||typeof q!=='object')return q;
                let noteVal=typeof q.note==='string'?q.note:undefined;
                if(noteVal&&maskPrice)noteVal=maskProcurementPriceText(noteVal);
                if(noteVal&&red.active)noteVal=redactRfq(noteVal);
                return{
                  ...q,
                  ...(maskPrice?{price:0,priceMasked:true,fileIds:[]}:{}),
                  ...(maskSupplier?{supplier:'已隐藏',...(typeof q.supplierName==='string'?{supplierName:'已隐藏'}:{}),supplierId:'',supplierMasked:true}:{}),
                  ...(noteVal!==undefined?{note:noteVal}:{}),
                };
              }),
            }
          : {}),
        ...(row.award&&typeof row.award==='object'
          ? {
              award:{
                ...row.award,
                ...(maskPrice?{price:0,priceMasked:true}:{}),
                ...(maskSupplier?{supplier:'已隐藏',supplierId:'',supplierMasked:true}:{}),
                ...(red.active&&typeof row.award.reason==='string'&&row.award.reason?{reason:redactRfq(row.award.reason)}:{}),
              },
            }
          : {}),
      };
    }
  }
  if(type==='fabric_sourcing'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const maskPrice=!canReadProcurementPrice(actor);
    const maskSupplier=red.hideSupplier;
    if(maskPrice||red.active){
      const fsExtraSup=maskSupplier?[
        typeof row.supplier==='string'?row.supplier.trim():'',
        ...(Array.isArray(row.candidates)?row.candidates.map((c:any)=>typeof c?.supplier==='string'?c.supplier.trim():''):[]),
      ].filter(Boolean):undefined;
      const redactFs=(s:string)=>red.redact(s,fsExtraSup);
      let answerVal=typeof row.answer==='string'?row.answer:undefined;
      if(answerVal&&maskPrice)answerVal=maskProcurementPriceText(answerVal);
      if(answerVal&&red.active)answerVal=redactFs(answerVal);
      let subVal=typeof row.sub==='string'?row.sub:undefined;
      if(subVal&&maskPrice)subVal=maskProcurementPriceText(subVal);
      if(subVal&&red.active)subVal=redactFs(subVal);
      return{
        ...row,
        ...(maskSupplier?{...(typeof row.supplier==='string'&&row.supplier?{supplier:'已隐藏'}:{}),...('supplierId' in row?{supplierId:''}:{})}:{}),
        ...(red.active&&typeof row.name==='string'&&row.name?{name:redactFs(row.name)}:{}),
        ...(red.active&&typeof row.request==='string'&&row.request?{request:redactFs(row.request)}:{}),
        ...(answerVal!==undefined?{answer:answerVal}:{}),
        ...(subVal!==undefined?{sub:subVal}:{}),
        ...(maskPrice&&Array.isArray(row.fileIds)?{fileIds:[]}:{}),
        ...(Array.isArray(row.candidates)
          ? {
              candidates:row.candidates.map((c:any)=>{
                if(!c||typeof c!=='object')return c;
                let noteVal=typeof c.note==='string'?c.note:undefined;
                if(noteVal&&maskPrice)noteVal=maskProcurementPriceText(noteVal);
                if(noteVal&&red.active)noteVal=redactFs(noteVal);
                return{
                  ...c,
                  ...(maskPrice?{price:'',priceMasked:true}:{}),
                  ...(maskSupplier?{supplier:'已隐藏',supplierId:'',supplierMasked:true}:{}),
                  ...(red.active&&typeof c.article==='string'&&c.article?{article:redactFs(c.article)}:{}),
                  ...(noteVal!==undefined?{note:noteVal}:{}),
                };
              }),
            }
          : {}),
      };
    }
  }
  if(type==='production'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const extraSup=red.hideSupplier&&typeof row.factory==='string'&&row.factory.trim()?[row.factory.trim()]:undefined;
      const redactProd=(s:string)=>red.redact(s,extraSup);
      return{
        ...row,
        ...(red.hideSupplier?{factory:'已隐藏',...(row.factoryId!==undefined?{factoryId:''}:{}),...(row.supplierId!==undefined?{supplierId:''}:{})}:{}),
        ...(typeof row.name==='string'&&row.name?{name:redactProd(row.name)}:{}),
        ...(typeof row.risk==='string'&&row.risk?{risk:redactProd(row.risk)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:redactProd(row.note)}:{}),
        ...(row.closed&&typeof row.closed==='object'&&typeof row.closed.reason==='string'&&row.closed.reason
          ? {closed:{...row.closed,reason:redactProd(row.closed.reason)}}
          : {}),
      };
    }
  }
  if(type==='qc_task'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const maskSupplier=red.hideSupplier;
    const maskProcPrice=!canReadProcurementPrice(actor);
    if(red.active||(maskProcPrice&&Array.isArray(row.dispositions))){
      const qcExtraSup=maskSupplier?[
        typeof row.factory==='string'?row.factory.trim():'',
        ...(Array.isArray(row.dispositions)?row.dispositions.map((d:any)=>typeof d?.factory==='string'?d.factory.trim():''):[]),
      ].filter(Boolean):undefined;
      const redactQc=(s:string)=>red.redact(s,qcExtraSup);
      return{
        ...row,
        ...(red.active
          ? {
              ...(maskSupplier?{factory:'已隐藏',contact:''}:{}),
              ...(typeof row.location==='string'&&row.location?{location:maskSupplier&&row.location===row.factory?'已隐藏':redactQc(row.location)}:{}),
              ...(row.businessConfirmation&&typeof row.businessConfirmation==='object'&&typeof row.businessConfirmation.note==='string'
                ? {businessConfirmation:{...row.businessConfirmation,note:redactQc(row.businessConfirmation.note)}}
                : {}),
              ...(row.businessContinued&&typeof row.businessContinued==='object'&&typeof row.businessContinued.note==='string'
                ? {businessContinued:{...row.businessContinued,note:redactQc(row.businessContinued.note)}}
                : {}),
              ...(Array.isArray(row.businessHistory)
                ? {
                    businessHistory:row.businessHistory.map((h:any)=>!h||typeof h!=='object'?h:{
                      ...h,
                      ...(h.confirmation&&typeof h.confirmation==='object'&&typeof h.confirmation.note==='string'
                        ? {confirmation:{...h.confirmation,note:redactQc(h.confirmation.note)}}
                        : {}),
                      ...(h.continued&&typeof h.continued==='object'&&typeof h.continued.note==='string'
                        ? {continued:{...h.continued,note:redactQc(h.continued.note)}}
                        : {}),
                    }),
                  }
                : {}),
            }
          : {}),
        ...(Array.isArray(row.dispositions)&&(maskProcPrice||red.active)
          ? {
              dispositions:row.dispositions.map((d:any)=>{
                if(!d||typeof d!=='object')return d;
                let nextDisp=d;
                if(maskProcPrice&&nextDisp.kind==='chargeback')nextDisp={...nextDisp,amount:0,amountMasked:true,fileIds:[]};
                if(red.active){
                  nextDisp={
                    ...nextDisp,
                    ...(maskSupplier&&typeof nextDisp.factory==='string'?{factory:'已隐藏'}:{}),
                    ...(typeof nextDisp.note==='string'&&nextDisp.note?{note:redactQc(nextDisp.note)}:{}),
                  };
                }
                return nextDisp;
              }),
            }
          : {}),
      };
    }
  }
  if(type==='qc_report'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const redactRep=(s:string)=>red.redact(s);
      return{
        ...row,
        ...(typeof row.location==='string'&&row.location?{location:redactRep(row.location)}:{}),
        ...(typeof row.report==='string'&&row.report?{report:redactRep(row.report)}:{}),
        ...(typeof row.opinion==='string'&&row.opinion?{opinion:redactRep(row.opinion)}:{}),
        ...(typeof row.summary==='string'&&row.summary?{summary:redactRep(row.summary)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:redactRep(row.note)}:{}),
        ...(row.aql&&typeof row.aql==='object'&&typeof row.aql.defects==='string'
          ? {aql:{...row.aql,defects:redactRep(row.aql.defects)}}
          : {}),
        ...(row.garmentChecks&&typeof row.garmentChecks==='object'&&typeof row.garmentChecks.note==='string'
          ? {garmentChecks:{...row.garmentChecks,note:redactRep(row.garmentChecks.note)}}
          : {}),
        ...(row.fabricInspection&&typeof row.fabricInspection==='object'&&row.fabricInspection.lab&&typeof row.fabricInspection.lab==='object'
          ? {
              fabricInspection:{
                ...row.fabricInspection,
                lab:{
                  ...row.fabricInspection.lab,
                  ...(typeof row.fabricInspection.lab.shade==='string'?{shade:redactRep(row.fabricInspection.lab.shade)}:{}),
                  ...(typeof row.fabricInspection.lab.colourfastness==='string'?{colourfastness:redactRep(row.fabricInspection.lab.colourfastness)}:{}),
                },
              },
            }
          : {}),
        ...(Array.isArray(row.sizeChecks)
          ? {sizeChecks:row.sizeChecks.map((sc:any)=>sc&&typeof sc==='object'&&typeof sc.evidence==='string'?{...sc,evidence:redactRep(sc.evidence)}:sc)}
          : {}),
        ...(Array.isArray(row.defects)
          ? {
              defects:row.defects.map((df:any)=>!df||typeof df!=='object'?df:{
                ...df,
                ...(typeof df.location==='string'?{location:redactRep(df.location)}:{}),
                ...(typeof df.note==='string'?{note:redactRep(df.note)}:{}),
                ...(typeof df.description==='string'?{description:redactRep(df.description)}:{}),
              }),
            }
          : {}),
      };
    }
  }
  if(type==='stock'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const maskPrice=!canReadProcurementPrice(actor)&&row.otherReceipt?.unitCost!==undefined;
    const maskCustomer=red.hideCustomer&&(row.ownership==='Transferred'||Boolean(row.ownerCustomerId));
    if(maskPrice||red.active||maskCustomer){
      const redactSt=(s:string)=>red.redact(s);
      let next:any={...row};
      if(maskCustomer){
        next={...next,owner:'客户货权',...('ownerCustomerId' in next?{ownerCustomerId:''}:{})};
      }
      if(maskPrice){
        const {unitCost:_uc,currency:_cc,...restOther}=next.otherReceipt;
        next={...next,otherReceipt:restOther};
      }
      if(red.active){
        if(typeof next.name==='string')next={...next,name:redactSt(next.name)};
        if(typeof next.location==='string')next={...next,location:redactSt(next.location)};
        if(typeof next.note==='string')next={...next,note:redactSt(next.note)};
        if(Array.isArray(next.positions)){
          next={...next,positions:next.positions.map((pos:any)=>pos&&typeof pos==='object'&&typeof pos.location==='string'?{...pos,location:redactSt(pos.location)}:pos)};
        }
        if(next.otherReceipt&&typeof next.otherReceipt==='object'){
          next={
            ...next,
            otherReceipt:{
              ...next.otherReceipt,
              ...(typeof next.otherReceipt.source==='string'?{source:redactSt(next.otherReceipt.source)}:{}),
              ...(typeof next.otherReceipt.evidence==='string'?{evidence:redactSt(next.otherReceipt.evidence)}:{}),
            },
          };
        }
      }
      return next;
    }
  }
  if(type==='stock_movement'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const stripFinanceReviews=!(hasScope(actor,'invoices:read')&&hasScope(actor,'vouchers:read'))&&Boolean(row.quarantineDisposition?.financeReviews);
    const maskProcPrice=!canReadProcurementPrice(actor)&&Boolean(row.quarantineDisposition&&(row.quarantineDisposition.recoveryDecision||row.quarantineDisposition.recoveryHistory?.length));
    if(stripFinanceReviews||maskProcPrice||red.active){
      const redactMv=(s:string)=>red.redact(s);
      let next:any={...row};
      if(next.quarantineDisposition&&typeof next.quarantineDisposition==='object'&&(stripFinanceReviews||maskProcPrice||red.active)){
        let qd:any={...next.quarantineDisposition};
        if(stripFinanceReviews){
          const {financeReviews:_fr,...restDisp}=qd;
          qd=restDisp;
        }
        if(maskProcPrice){
          if(qd.recoveryDecision&&typeof qd.recoveryDecision==='object'){
            qd={...qd,recoveryDecision:{...qd.recoveryDecision,amount:0,amountMasked:true}};
          }
          if(Array.isArray(qd.recoveryHistory)){
            qd={...qd,recoveryHistory:qd.recoveryHistory.map((item:any)=>item&&typeof item==='object'?{...item,amount:0,amountMasked:true}:item)};
          }
        }
        if(red.active){
          if(typeof qd.evidence==='string')qd={...qd,evidence:redactMv(qd.evidence)};
          if(qd.recoveryDecision&&typeof qd.recoveryDecision==='object'&&typeof qd.recoveryDecision.reason==='string'){
            qd={...qd,recoveryDecision:{...qd.recoveryDecision,reason:redactMv(qd.recoveryDecision.reason)}};
          }
          if(Array.isArray(qd.recoveryHistory)){
            qd={
              ...qd,
              recoveryHistory:qd.recoveryHistory.map((item:any)=>item&&typeof item==='object'?{
                ...item,
                ...(typeof item.reason==='string'?{reason:redactMv(item.reason)}:{}),
                ...(typeof item.revokeReason==='string'?{revokeReason:redactMv(item.revokeReason)}:{}),
              }:item),
            };
          }
          if(Array.isArray(qd.financeReviews)){
            qd={
              ...qd,
              financeReviews:qd.financeReviews.map((fr:any)=>fr&&typeof fr==='object'?{
                ...fr,
                ...(typeof fr.evidence==='string'?{evidence:redactMv(fr.evidence)}:{}),
                ...(fr.reversed&&typeof fr.reversed==='object'&&typeof fr.reversed.reason==='string'?{reversed:{...fr.reversed,reason:redactMv(fr.reversed.reason)}}:{}),
                ...(typeof fr.note==='string'?{note:redactMv(fr.note)}:{}),
              }:fr),
            };
          }
        }
        next={...next,quarantineDisposition:qd};
      }
      if(red.active){
        if(typeof next.location==='string')next={...next,location:redactMv(next.location)};
        if(typeof next.sourceLocation==='string')next={...next,sourceLocation:redactMv(next.sourceLocation)};
        if(typeof next.note==='string')next={...next,note:redactMv(next.note)};
        if(red.hideSupplier&&next.materialDelivery&&typeof next.materialDelivery==='object'){
          next={
            ...next,
            materialDelivery:{
              ...next.materialDelivery,
              supplierId:'',
              ...(typeof next.materialDelivery.supplier==='string'?{supplier:'已隐藏'}:{}),
            },
          };
        }
      }
      return next;
    }
  }
  if((type==='stock_transfer'||type==='stock_count')&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const redactInv=(s:string)=>red.redact(s);
      if(type==='stock_transfer'){
        return{
          ...row,
          ...(typeof row.fromLocation==='string'?{fromLocation:redactInv(row.fromLocation)}:{}),
          ...(typeof row.toLocation==='string'?{toLocation:redactInv(row.toLocation)}:{}),
          ...(typeof row.note==='string'?{note:redactInv(row.note)}:{}),
        };
      }
      return{
        ...row,
        ...(typeof row.note==='string'?{note:redactInv(row.note)}:{}),
        ...(Array.isArray(row.lines)
          ? {lines:row.lines.map((line:any)=>line&&typeof line==='object'&&typeof line.location==='string'?{...line,location:redactInv(line.location)}:line)}
          : {}),
        ...(row.decision&&typeof row.decision==='object'&&typeof row.decision.note==='string'
          ? {decision:{...row.decision,note:redactInv(row.decision.note)}}
          : {}),
      };
    }
  }
  if(type==='customs'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const extraSup=red.hideSupplier&&typeof row.broker==='string'&&row.broker.trim()?[row.broker.trim()]:undefined;
      const redact=(s:string)=>red.redact(s,extraSup);
      return{
        ...row,
        ...(red.hideSupplier&&typeof row.broker==='string'&&row.broker?{broker:'已隐藏'}:{}),
        ...(typeof row.origin==='string'&&row.origin?{origin:redact(row.origin)}:{}),
        ...(typeof row.tradeMode==='string'&&row.tradeMode?{tradeMode:redact(row.tradeMode)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:redact(row.note)}:{}),
        ...(typeof row.evidence==='string'&&row.evidence?{evidence:redact(row.evidence)}:{}),
        ...(Array.isArray(row.amendments)
          ? {
              amendments:row.amendments.map((am:any)=>!am||typeof am!=='object'?am:{
                ...am,
                ...(typeof am.reason==='string'&&am.reason?{reason:redact(am.reason)}:{}),
                ...(typeof am.note==='string'&&am.note?{note:redact(am.note)}:{}),
                ...(typeof am.evidence==='string'&&am.evidence?{evidence:redact(am.evidence)}:{}),
              }),
            }
          : {}),
      };
    }
  }
  if(type==='letter_of_credit'){
    const red=actor?createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames):null;
    const isAgent=Boolean(red?.isAgent);
    const hideFiles=!actor||isAgent||!hasScope(actor,'customs:read')||!hasScope(actor,'relations:read');
    const hideCustomer=!actor||Boolean(red?.hideCustomer);
    const redact=(s:string)=>red?.active?red.redact(s):s;
    return{
      ...row,
      ...(hideFiles&&Array.isArray(row.fileIds)?{fileIds:[]}:{}),
      ...(hideCustomer&&typeof row.customer==='string'&&row.customer?{customer:'已隐藏'}:{}),
      ...(hideCustomer&&'customerId' in row?{customerId:''}:{}),
      ...(typeof row.lcNo==='string'&&row.lcNo?{lcNo:redact(row.lcNo)}:{}),
      ...(typeof row.note==='string'&&row.note?{note:redact(row.note)}:{}),
      ...(typeof row.documentsRequired==='string'&&row.documentsRequired?{documentsRequired:redact(row.documentsRequired)}:{}),
      ...(typeof row.expiryPlace==='string'&&row.expiryPlace?{expiryPlace:redact(row.expiryPlace)}:{}),
      ...(typeof row.issuingBank==='string'&&row.issuingBank?{issuingBank:redact(row.issuingBank)}:{}),
      ...(typeof row.advisingBank==='string'&&row.advisingBank?{advisingBank:redact(row.advisingBank)}:{}),
      ...(row.cancelled&&typeof row.cancelled==='object'&&typeof row.cancelled.reason==='string'&&row.cancelled.reason
        ? {cancelled:{...row.cancelled,reason:redact(row.cancelled.reason)}}
        : {}),
      ...(Array.isArray(row.amendments)
        ? {
            amendments:row.amendments.map((am:any)=>!am||typeof am!=='object'?am:{
              ...am,
              ...(typeof am.note==='string'&&am.note?{note:redact(am.note)}:{}),
              ...(Array.isArray(am.changes)
                ? {
                    changes:am.changes.map((ch:any)=>!ch||typeof ch!=='object'?ch:{
                      ...ch,
                      ...(typeof ch.from==='string'&&ch.from?{from:redact(ch.from)}:{}),
                      ...(typeof ch.to==='string'&&ch.to?{to:redact(ch.to)}:{}),
                    }),
                  }
                : {}),
            }),
          }
        : {}),
      ...(Array.isArray(row.presentations)
        ? {
            presentations:row.presentations.map((pr:any)=>!pr||typeof pr!=='object'?pr:{
              ...pr,
              ...(typeof pr.documents==='string'&&pr.documents?{documents:redact(pr.documents)}:{}),
              ...(typeof pr.discrepancies==='string'&&pr.discrepancies?{discrepancies:redact(pr.discrepancies)}:{}),
              ...(typeof pr.resultNote==='string'&&pr.resultNote?{resultNote:redact(pr.resultNote)}:{}),
              ...(pr.discrepancyAction&&typeof pr.discrepancyAction==='object'&&typeof pr.discrepancyAction.note==='string'&&pr.discrepancyAction.note
                ? {discrepancyAction:{...pr.discrepancyAction,note:redact(pr.discrepancyAction.note)}}
                : {}),
              ...(Array.isArray(pr.history)
                ? {
                    history:pr.history.map((h:any)=>h&&typeof h==='object'&&typeof h.note==='string'&&h.note?{...h,note:redact(h.note)}:h),
                  }
                : {}),
            }),
          }
        : {}),
    };
  }
  if(type==='order'){
    const red=actor?createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames):null;
    const isAgent=Boolean(red?.isAgent);
    const hideCustomer=Boolean(red?.hideCustomer);
    const isInternalOrder=row?.governance?.contract?.kind==='internal';
    const bankPdfIds=isAgent&&state?companyBankArchivePdfFileIds(state):null;
    const redactOrderDocText=(s:string)=>red?red.redact(s):s;
    let next:any=Array.isArray(row.documents)
      ? {
          ...row,
          documents:row.documents.map(({snapshot:_snapshot,...document}:any)=>{
            const clearFile=Boolean((bankPdfIds&&document?.fileId&&bankPdfIds.has(document.fileId))||(hideCustomer&&!isInternalOrder));
            const nextFileName=typeof document?.fileName==='string'
              ? (hideCustomer&&!isInternalOrder
                  ? `${document.number||row.code||'DOC'}.pdf`
                  : redactOrderDocText(document.fileName))
              : document?.fileName;
            return {
              ...document,
              ...(clearFile&&'fileId' in document?{fileId:''}:{}),
              ...(typeof document?.fileName==='string'?{fileName:nextFileName}:{}),
              ...(typeof document?.externalRef==='string'&&document.externalRef?{externalRef:redactOrderDocText(document.externalRef)}:{}),
            };
          }),
        }
      : row;
    if(hideCustomer&&!isInternalOrder){
      next={
        ...next,
        ...(typeof next.customer==='string'&&next.customer?{customer:'已隐藏'}:{}),
        ...('customerId' in next?{customerId:''}:{}),
      };
    }
    if(red?.active&&(
      (next.governance&&typeof next.governance==='object')
      ||(typeof next.season==='string'&&next.season)
      ||(Array.isArray(next.checklist)&&next.checklist.length>0)
    )){
      const maskOrderCust=red.hideCustomer&&!isInternalOrder;
      const redactCt=(ct:any)=>!ct||typeof ct!=='object'?ct:{
        ...ct,
        ...(typeof ct.poNumber==='string'&&ct.poNumber?{poNumber:red.redact(ct.poNumber)}:{}),
        ...(typeof ct.paymentNote==='string'&&ct.paymentNote?{paymentNote:red.redact(ct.paymentNote)}:{}),
        ...(typeof ct.deliveryPlace==='string'&&ct.deliveryPlace?{deliveryPlace:red.redact(ct.deliveryPlace)}:{}),
        ...(typeof ct.quantityBasisNote==='string'&&ct.quantityBasisNote?{quantityBasisNote:red.redact(ct.quantityBasisNote)}:{}),
        ...(typeof ct.internalPurpose==='string'&&ct.internalPurpose?{internalPurpose:red.redact(ct.internalPurpose)}:{}),
        ...(typeof ct.receiver==='string'&&ct.receiver?{receiver:red.redact(ct.receiver)}:{}),
      };
      const redactLines=(lines:any[])=>lines.map((ln:any)=>!ln||typeof ln!=='object'?ln:{
        ...ln,
        ...(typeof ln.name==='string'&&ln.name?{name:red.redact(ln.name)}:{}),
        ...(typeof ln.style==='string'&&ln.style?{style:red.redact(ln.style)}:{}),
        ...(typeof ln.nameEn==='string'&&ln.nameEn?{nameEn:red.redact(ln.nameEn)}:{}),
        ...(typeof ln.note==='string'&&ln.note?{note:red.redact(ln.note)}:{}),
      });
      const redactSnap=(sn:any)=>!sn||typeof sn!=='object'?sn:{
        ...sn,
        ...(maskOrderCust?{
          ...(typeof sn.customer==='string'&&sn.customer?{customer:'已隐藏'}:{}),
          ...('customerId' in sn?{customerId:''}:{}),
        }:{}),
        ...(typeof sn.season==='string'&&sn.season?{season:red.redact(sn.season)}:{}),
        ...(sn.contract?{contract:redactCt(sn.contract)}:{}),
        ...(Array.isArray(sn.lines)?{lines:redactLines(sn.lines)}:{}),
      };
      const gov=next.governance&&typeof next.governance==='object'?next.governance:null;
      next={
        ...next,
        ...(typeof next.season==='string'&&next.season?{season:red.redact(next.season)}:{}),
        ...(Array.isArray(next.checklist)?{
          checklist:next.checklist.map((item:any)=>!item||typeof item!=='object'?item:{
            ...item,
            ...(typeof item.label==='string'&&item.label?{label:red.redact(item.label)}:{}),
            ...(typeof item.note==='string'&&item.note?{note:red.redact(item.note)}:{}),
          }),
        }:{}),
        ...(gov?{
          governance:{
            ...gov,
            ...(gov.contract?{contract:redactCt(gov.contract)}:{}),
            ...(gov.approvedSnapshot?{approvedSnapshot:redactSnap(gov.approvedSnapshot)}:{}),
            ...(gov.changeDraft&&typeof gov.changeDraft==='object'?{
              changeDraft:{
                ...gov.changeDraft,
                ...(typeof gov.changeDraft.reason==='string'&&gov.changeDraft.reason?{reason:red.redact(gov.changeDraft.reason)}:{}),
                ...(gov.changeDraft.contract?{contract:redactCt(gov.changeDraft.contract)}:{}),
                ...(gov.changeDraft.orderPatch&&typeof gov.changeDraft.orderPatch==='object'&&typeof gov.changeDraft.orderPatch.season==='string'&&gov.changeDraft.orderPatch.season
                  ? {orderPatch:{...gov.changeDraft.orderPatch,season:red.redact(gov.changeDraft.orderPatch.season)}}
                  : {}),
                ...(Array.isArray(gov.changeDraft.lines)?{lines:redactLines(gov.changeDraft.lines)}:{}),
              },
            }:{}),
            ...(Array.isArray(gov.rounds)?{
              rounds:gov.rounds.map((rd:any)=>!rd||typeof rd!=='object'?rd:{
                ...rd,
                ...(typeof rd.note==='string'&&rd.note?{note:red.redact(rd.note)}:{}),
                ...(typeof rd.reason==='string'&&rd.reason?{reason:red.redact(rd.reason)}:{}),
                ...(rd.snapshot?{snapshot:redactSnap(rd.snapshot)}:{}),
              }),
            }:{}),
            ...(gov.cancellation&&typeof gov.cancellation==='object'
              ? {
                  cancellation:{
                    ...gov.cancellation,
                    ...(typeof gov.cancellation.reason==='string'&&gov.cancellation.reason?{reason:red.redact(gov.cancellation.reason)}:{}),
                    ...(typeof gov.cancellation.note==='string'&&gov.cancellation.note?{note:red.redact(gov.cancellation.note)}:{}),
                  },
                }
              : {}),
            ...(gov.termination&&typeof gov.termination==='object'&&typeof gov.termination.reason==='string'&&gov.termination.reason
              ? {termination:{...gov.termination,reason:red.redact(gov.termination.reason)}}
              : {}),
          },
        }:{}),
      };
    }
    return next;
  }
  if((type==='invoice'||type==='shipment'||type==='shipping_plan'||type==='packing')&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      if(type==='packing'){
        return{
          ...row,
          ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
          ...(typeof row.carton==='string'&&row.carton?{carton:red.redact(row.carton)}:{}),
          ...(typeof row.fabricColor==='string'&&row.fabricColor?{fabricColor:red.redact(row.fabricColor)}:{}),
        };
      }
      if(type==='invoice'){
        return{
          ...row,
          ...(red.hideCustomer&&typeof row.customer==='string'&&row.customer?{customer:'已隐藏'}:{}),
          ...(red.hideCustomer&&'customerId' in row?{customerId:''}:{}),
          ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
          ...(typeof row.externalRef==='string'&&row.externalRef?{externalRef:red.redact(row.externalRef)}:{}),
          ...(typeof row.voidReason==='string'&&row.voidReason?{voidReason:red.redact(row.voidReason)}:{}),
          ...(typeof row.financeRejectReason==='string'&&row.financeRejectReason?{financeRejectReason:red.redact(row.financeRejectReason)}:{}),
          ...(typeof row.domesticNote==='string'&&row.domesticNote?{domesticNote:red.redact(row.domesticNote)}:{}),
          ...(row.opening&&typeof row.opening==='object'&&typeof row.opening.note==='string'&&row.opening.note
            ? {opening:{...row.opening,note:red.redact(row.opening.note)}}
            : {}),
          ...(row.dueConfirmation&&typeof row.dueConfirmation==='object'
            ? {
                dueConfirmation:{
                  ...row.dueConfirmation,
                  ...(typeof row.dueConfirmation.basis==='string'&&row.dueConfirmation.basis?{basis:red.redact(row.dueConfirmation.basis)}:{}),
                  ...(typeof row.dueConfirmation.reason==='string'&&row.dueConfirmation.reason?{reason:red.redact(row.dueConfirmation.reason)}:{}),
                },
              }
            : {}),
          ...(Array.isArray(row.dueHistory)
            ? {
                dueHistory:row.dueHistory.map((dh:any)=>!dh||typeof dh!=='object'?dh:{
                  ...dh,
                  ...(typeof dh.basis==='string'&&dh.basis?{basis:red.redact(dh.basis)}:{}),
                  ...(typeof dh.reason==='string'&&dh.reason?{reason:red.redact(dh.reason)}:{}),
                  ...(typeof dh.replacementReason==='string'&&dh.replacementReason?{replacementReason:red.redact(dh.replacementReason)}:{}),
                }),
              }
            : {}),
          ...(row.voided&&typeof row.voided==='object'&&typeof row.voided.reason==='string'&&row.voided.reason
            ? {voided:{...row.voided,reason:red.redact(row.voided.reason)}}
            : {}),
          ...(Array.isArray(row.bankCharges)
            ? {
                bankCharges:row.bankCharges.map((bc:any)=>!bc||typeof bc!=='object'?bc:{
                  ...bc,
                  ...(typeof bc.reason==='string'&&bc.reason?{reason:red.redact(bc.reason)}:{}),
                  ...(bc.reversed&&typeof bc.reversed==='object'&&typeof bc.reversed.reason==='string'&&bc.reversed.reason?{reversed:{...bc.reversed,reason:red.redact(bc.reversed.reason)}}:{}),
                }),
              }
            : {}),
          ...(Array.isArray(row.writeoffs)
            ? {
                writeoffs:row.writeoffs.map((wo:any)=>!wo||typeof wo!=='object'?wo:{
                  ...wo,
                  ...(typeof wo.reason==='string'&&wo.reason?{reason:red.redact(wo.reason)}:{}),
                  ...(wo.reversed&&typeof wo.reversed==='object'&&typeof wo.reversed.reason==='string'&&wo.reversed.reason?{reversed:{...wo.reversed,reason:red.redact(wo.reversed.reason)}}:{}),
                }),
              }
            : {}),
        };
      }
      const internalOrderIdsForShip=type==='shipment'&&red.hideCustomer&&state
        ? new Set((state.orders||[]).filter(o=>o?.governance?.contract?.kind==='internal').map(o=>o.id))
        : null;
      const isInternalShipment=Boolean(
        type==='shipment'&&internalOrderIdsForShip&&Array.isArray(row.lines)&&row.lines.length>0
        &&row.lines.every((l:any)=>l?.orderId&&internalOrderIdsForShip.has(l.orderId)),
      );
      const maskShipCust=red.hideCustomer&&!isInternalShipment;
      const clearShipmentFiles=type==='shipment'&&maskShipCust;
      const redactShipRet=(rt:any)=>!rt||typeof rt!=='object'?rt:{
        ...rt,
        ...(typeof rt.reason==='string'&&rt.reason?{reason:red.redact(rt.reason)}:{}),
        ...(typeof rt.evidence==='string'&&rt.evidence?{evidence:red.redact(rt.evidence)}:{}),
        ...(typeof rt.note==='string'&&rt.note?{note:red.redact(rt.note)}:{}),
      };
      const redactShipFh=(fh:any)=>!fh||typeof fh!=='object'?fh:{
        ...fh,
        ...(red.hideSupplier&&typeof fh.factory==='string'&&fh.factory?{factory:'已隐藏'}:typeof fh.factory==='string'&&fh.factory?{factory:red.redact(fh.factory)}:{}),
        ...(typeof fh.evidence==='string'&&fh.evidence?{evidence:red.redact(fh.evidence)}:{}),
        ...(typeof fh.note==='string'&&fh.note?{note:red.redact(fh.note)}:{}),
        ...(fh.reversed&&typeof fh.reversed==='object'&&typeof fh.reversed.evidence==='string'&&fh.reversed.evidence
          ? {reversed:{...fh.reversed,evidence:red.redact(fh.reversed.evidence)}}
          : {}),
      };
      return{
        ...row,
        ...(clearShipmentFiles&&Array.isArray(row.fileIds)?{fileIds:[]}:{}),
        ...(maskShipCust&&typeof row.customer==='string'&&row.customer?{customer:'已隐藏'}:{}),
        ...(maskShipCust&&'customerId' in row?{customerId:''}:{}),
        ...(maskShipCust&&typeof row.consignee==='string'&&row.consignee
          ? {consignee:'已隐藏'}
          : typeof row.consignee==='string'&&row.consignee
            ? {consignee:red.redact(row.consignee)}
            : {}),
        ...(maskShipCust&&typeof row.receiver==='string'&&row.receiver?{receiver:'已隐藏'}:{}),
        ...(typeof row.portOfLoading==='string'&&row.portOfLoading?{portOfLoading:red.redact(row.portOfLoading)}:{}),
        ...(typeof row.portOfDischarge==='string'&&row.portOfDischarge?{portOfDischarge:red.redact(row.portOfDischarge)}:{}),
        ...(typeof row.booking==='string'&&row.booking?{booking:red.redact(row.booking)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.departureEvidence==='string'&&row.departureEvidence?{departureEvidence:red.redact(row.departureEvidence)}:{}),
        ...(typeof row.cancelReason==='string'&&row.cancelReason?{cancelReason:red.redact(row.cancelReason)}:{}),
        ...(row.packingDetailEvidence&&typeof row.packingDetailEvidence==='object'&&typeof row.packingDetailEvidence.evidence==='string'&&row.packingDetailEvidence.evidence
          ? {packingDetailEvidence:{...row.packingDetailEvidence,evidence:red.redact(row.packingDetailEvidence.evidence)}}
          : {}),
        ...(row.delivered&&typeof row.delivered==='object'?{
          delivered:{
            ...row.delivered,
            ...(clearShipmentFiles&&Array.isArray(row.delivered.fileIds)?{fileIds:[]}:{}),
            ...(typeof row.delivered.receiver==='string'&&row.delivered.receiver?{receiver:maskShipCust?'已隐藏':red.redact(row.delivered.receiver)}:{}),
            ...(typeof row.delivered.evidence==='string'&&row.delivered.evidence?{evidence:red.redact(row.delivered.evidence)}:{}),
          },
        }:{}),
        ...(Array.isArray(row.reversedDeliveries)?{
          reversedDeliveries:row.reversedDeliveries.map((r:any)=>!r||typeof r!=='object'?r:{
            ...r,
            ...(clearShipmentFiles&&Array.isArray(r.fileIds)?{fileIds:[]}:{}),
            ...(typeof r.receiver==='string'&&r.receiver?{receiver:maskShipCust?'已隐藏':red.redact(r.receiver)}:{}),
            ...(typeof r.evidence==='string'&&r.evidence?{evidence:red.redact(r.evidence)}:{}),
            ...(typeof r.reason==='string'&&r.reason?{reason:red.redact(r.reason)}:{}),
          }),
        }:{}),
        ...(row.arrival&&typeof row.arrival==='object'&&typeof row.arrival.evidence==='string'&&row.arrival.evidence
          ? {arrival:{...row.arrival,evidence:red.redact(row.arrival.evidence)}}
          : {}),
        ...(Array.isArray(row.reversedArrivals)?{
          reversedArrivals:row.reversedArrivals.map((ra:any)=>!ra||typeof ra!=='object'?ra:{
            ...ra,
            ...(typeof ra.evidence==='string'&&ra.evidence?{evidence:red.redact(ra.evidence)}:{}),
            ...(typeof ra.reason==='string'&&ra.reason?{reason:red.redact(ra.reason)}:{}),
          }),
        }:{}),
        ...(row.returned?{returned:redactShipRet(row.returned)}:{}),
        ...(Array.isArray(row.returnHistory)?{returnHistory:row.returnHistory.map(redactShipRet)}:{}),
        ...(row.factoryHandover?{factoryHandover:redactShipFh(row.factoryHandover)}:{}),
        ...(Array.isArray(row.factoryHandoverHistory)?{factoryHandoverHistory:row.factoryHandoverHistory.map(redactShipFh)}:{}),
        ...(row.transport&&typeof row.transport==='object'?{
          transport:{
            ...row.transport,
            ...(red.hideSupplier
              ? {
                  ...(typeof row.transport.forwarder==='string'&&row.transport.forwarder?{forwarder:'已隐藏'}:{}),
                  ...('forwarderRelationId' in row.transport?{forwarderRelationId:''}:{}),
                }
              : typeof row.transport.forwarder==='string'&&row.transport.forwarder
                ? {forwarder:red.redact(row.transport.forwarder)}
                : {}),
            ...(typeof row.transport.mainMark==='string'&&row.transport.mainMark?{mainMark:red.redact(row.transport.mainMark)}:{}),
            ...(typeof row.transport.sideMark==='string'&&row.transport.sideMark?{sideMark:red.redact(row.transport.sideMark)}:{}),
            ...(typeof row.transport.vessel==='string'&&row.transport.vessel?{vessel:red.redact(row.transport.vessel)}:{}),
            ...(typeof row.transport.voyage==='string'&&row.transport.voyage?{voyage:red.redact(row.transport.voyage)}:{}),
          },
        }:{}),
        ...(Array.isArray(row.documentDispatches)?{
          documentDispatches:row.documentDispatches.map((dd:any)=>!dd||typeof dd!=='object'?dd:{
            ...dd,
            ...(typeof dd.recipient==='string'&&dd.recipient?{recipient:maskShipCust?'已隐藏':red.redact(dd.recipient)}:{}),
            ...(typeof dd.channel==='string'&&dd.channel?{channel:red.redact(dd.channel)}:{}),
            ...(typeof dd.evidence==='string'&&dd.evidence?{evidence:red.redact(dd.evidence)}:{}),
          }),
        }:{}),
        ...(Array.isArray(row.bookingChanges)?{
          bookingChanges:row.bookingChanges.map((bc:any)=>!bc||typeof bc!=='object'?bc:{
            ...bc,
            ...(typeof bc.from==='string'&&bc.from?{from:red.redact(bc.from)}:{}),
            ...(typeof bc.to==='string'&&bc.to?{to:red.redact(bc.to)}:{}),
            ...(typeof bc.reason==='string'&&bc.reason?{reason:red.redact(bc.reason)}:{}),
          }),
        }:{}),
        ...(Array.isArray(row.warehouseIssues)?{
          warehouseIssues:row.warehouseIssues.map((wi:any)=>!wi||typeof wi!=='object'?wi:{
            ...wi,
            ...(typeof wi.evidence==='string'&&wi.evidence?{evidence:red.redact(wi.evidence)}:{}),
            ...(wi.reversed&&typeof wi.reversed==='object'&&typeof wi.reversed.evidence==='string'&&wi.reversed.evidence
              ? {reversed:{...wi.reversed,evidence:red.redact(wi.reversed.evidence)}}
              : {}),
          }),
        }:{}),
        ...(type==='shipping_plan'&&Array.isArray(row.lines)?{
          lines:row.lines.map((ln:any)=>ln&&typeof ln==='object'&&typeof ln.note==='string'&&ln.note?{...ln,note:red.redact(ln.note)}:ln),
        }:{}),
      };
    }
  }
  if(type==='calendar_event'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const hideProfit=!hasScope(actor,'sensitive:profit');
    const hideQuoteCost=!canReadQuotationCost(actor);
    const hideFabCost=!canReadFabricCost(actor);
    const hideProcPrice=!canReadProcurementPrice(actor);
    const hideTaxBase=!hasScope(actor,'sensitive:tax_base');
    if(red.active||hideProfit||hideQuoteCost||hideFabCost||hideProcPrice||hideTaxBase){
      const isRebateCal=Boolean(row.target&&(row.target.view==='tax-rebate'||row.target.section==='rebate'));
      const redactCal=(s:string)=>{
        let out=red.redact(s);
        if(hideProfit)out=maskInternalSupplyMarkupText(maskQuotationProfitText(out));
        if(hideQuoteCost)out=maskExplicitQuotationCostText(out);
        if(hideFabCost)out=maskExplicitFabricCostText(out);
        if(hideProcPrice)out=maskExplicitProcurementPriceText(out);
        if(hideTaxBase){
          out=maskExplicitTaxBaseText(out);
          if(isRebateCal||/退税|计税依据|应退税|export\s*rebate|tax\s*rebate/i.test(s))out=maskTaxBaseText(out);
        }
        return out;
      };
      return{
        ...row,
        ...(typeof row.title==='string'&&row.title?{title:redactCal(row.title)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:redactCal(row.note)}:{}),
      };
    }
  }
  if(type==='customer_statement'){
    const{snapshot:_snapshot,...rest}=row;
    const isAgent=Boolean(actor&&(actor as{actorKind?:unknown}).actorKind==='agent');
    const hideFile=!actor||isAgent||!hasScope(actor,'invoices:read')||!hasScope(actor,'relations:read');
    const hideCustomer=!actor||!hasScope(actor,'relations:read');
    return{
      ...rest,
      ...(hideFile&&'fileId' in rest?{fileId:''}:{}),
      ...(hideCustomer&&typeof rest.customer==='string'&&rest.customer?{customer:'已隐藏'}:{}),
      ...(hideCustomer&&'customerId' in rest?{customerId:''}:{}),
      ...(hideCustomer&&typeof rest.fileName==='string'?{fileName:typeof rest.statementNo==='string'&&rest.statementNo?`${rest.statementNo}.pdf`:'已隐藏'}:{}),
    };
  }
  if(type==='customer_credit'){
    const red=actor?createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames):null;
    const isAgent=Boolean(red?.isAgent);
    const hideFile=!actor||isAgent||!hasScope(actor,'aftersales:read')||!hasScope(actor,'relations:read');
    const hideCustomer=!actor||!hasScope(actor,'relations:read');
    const codeStr=typeof row.code==='string'&&row.code?row.code:'';
    const redactCredit=(s:string)=>red?red.redact(s):s;
    return{
      ...row,
      ...(hideCustomer&&typeof row.customer==='string'&&row.customer?{customer:'已隐藏'}:{}),
      ...(hideCustomer&&'customerId' in row?{customerId:''}:{}),
      ...((hideCustomer||red?.active)&&Array.isArray(row.sourceVersions)
        ? {
            sourceVersions:row.sourceVersions.map((sv:any)=>!sv||typeof sv!=='object'?sv:{
              ...sv,
              ...(hideCustomer&&typeof sv.customerName==='string'?{customerName:'已隐藏'}:{}),
              ...(red?.active&&typeof sv.reason==='string'&&sv.reason?{reason:redactCredit(sv.reason)}:{}),
              ...(Array.isArray(sv.lines)
                ? {lines:sv.lines.map((ln:any)=>!ln||typeof ln!=='object'?ln:{
                    ...ln,
                    ...(hideCustomer&&Array.isArray(ln.reviewFileIds)?{reviewFileIds:[]}:{}),
                    ...(red?.active&&typeof ln.basis==='string'&&ln.basis?{basis:redactCredit(ln.basis)}:{}),
                    ...(red?.active&&typeof ln.decisionNote==='string'&&ln.decisionNote?{decisionNote:redactCredit(ln.decisionNote)}:{}),
                    ...(red?.active&&typeof ln.approvalSnapshot==='string'&&ln.approvalSnapshot?{approvalSnapshot:redactClaimApprovalSnapshotJson(ln.approvalSnapshot,redactCredit,hideCustomer)}:{}),
                    ...(ln.goodsSource&&typeof ln.goodsSource==='object'?{goodsSource:{
                      ...ln.goodsSource,
                      ...(hideCustomer&&'customerId' in ln.goodsSource?{customerId:''}:{}),
                      ...(red?.active&&typeof ln.goodsSource.name==='string'&&ln.goodsSource.name?{name:redactCredit(ln.goodsSource.name)}:{}),
                      ...(red?.active&&typeof ln.goodsSource.style==='string'&&ln.goodsSource.style?{style:redactCredit(ln.goodsSource.style)}:{}),
                    }}:{}),
                  })}
                : {}),
            }),
          }
        : {}),
      ...(Array.isArray(row.printVersions)
        ? {
            printVersions:row.printVersions.map(({snapshot:_snapshot,...version}:any)=>({
              ...version,
              ...(hideFile&&'fileId' in version?{fileId:''}:{}),
              ...(hideCustomer&&typeof version.fileName==='string'?{fileName:codeStr?`${codeStr}-v${version.version ?? 1}.pdf`:'已隐藏'}:{}),
            })),
          }
        : {}),
    };
  }
  if(type==='risk'&&actor){
    if (riskMaskCtx && state) return projectRiskRowWithContext(state, row, riskMaskCtx);
    return projectRiskRowForActor(state ?? ({} as MistState), row, actor);
  }
  if(type==='sample_request'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const hideCustomer=red.hideCustomer;
      return{
        ...row,
        ...(hideCustomer&&typeof row.customer==='string'&&row.customer?{customer:'已隐藏'}:{}),
        ...(hideCustomer&&'customerId' in row?{customerId:''}:{}),
        ...(hideCustomer&&typeof row.recipient==='string'&&row.recipient?{recipient:'已隐藏'}:{}),
        ...(hideCustomer&&typeof row.address==='string'&&row.address?{address:'已隐藏'}:{}),
        ...(typeof row.description==='string'&&row.description?{description:red.redact(row.description)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(Array.isArray(row.shipments)
          ? {
              shipments:row.shipments.map((sh:any)=>!sh||typeof sh!=='object'?sh:{
                ...sh,
                ...(hideCustomer&&typeof sh.recipient==='string'&&sh.recipient?{recipient:'已隐藏'}:{}),
                ...(hideCustomer&&typeof sh.address==='string'&&sh.address?{address:'已隐藏'}:{}),
                ...(typeof sh.note==='string'&&sh.note?{note:red.redact(sh.note)}:{}),
              }),
            }
          : {}),
        ...(row.cancelled&&typeof row.cancelled==='object'&&typeof row.cancelled.reason==='string'
          ? {cancelled:{...row.cancelled,reason:red.redact(row.cancelled.reason)}}
          : {}),
      };
    }
  }
  if(type==='shipping_terms'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const hideCustomer=red.hideCustomer;
      return{
        ...row,
        ...(hideCustomer&&typeof row.consignee==='string'&&row.consignee?{consignee:'已隐藏'}:{}),
        ...(typeof row.evidence==='string'&&row.evidence?{evidence:red.redact(row.evidence)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
      };
    }
  }
  if(type==='customs_classification'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.declaredName==='string'&&row.declaredName?{declaredName:red.redact(row.declaredName)}:{}),
        ...(typeof row.description==='string'&&row.description?{description:red.redact(row.description)}:{}),
        ...(typeof row.specification==='string'&&row.specification?{specification:red.redact(row.specification)}:{}),
        ...(Array.isArray(row.elements)?{elements:row.elements.map((el:any)=>typeof el==='string'&&el?red.redact(el):el)}:typeof row.elements==='string'&&row.elements?{elements:red.redact(row.elements)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.remarks==='string'&&row.remarks?{remarks:red.redact(row.remarks)}:{}),
        ...(row.voided&&typeof row.voided==='object'&&typeof row.voided.reason==='string'&&row.voided.reason?{voided:{...row.voided,reason:red.redact(row.voided.reason)}}:{}),
        ...(Array.isArray(row.history)
          ? {
              history:row.history.map((h:any)=>!h||typeof h!=='object'?h:{
                ...h,
                ...(typeof h.note==='string'&&h.note?{note:red.redact(h.note)}:{}),
                ...(typeof h.reason==='string'&&h.reason?{reason:red.redact(h.reason)}:{}),
              }),
            }
          : {}),
      };
    }
  }
  if(type==='period_close'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.note==='string'&&row.note?{note:red.redact(row.note)}:{}),
        ...(typeof row.reason==='string'&&row.reason?{reason:red.redact(row.reason)}:{}),
        ...(typeof row.reopenReason==='string'&&row.reopenReason?{reopenReason:red.redact(row.reopenReason)}:{}),
        ...(row.reopened&&typeof row.reopened==='object'&&typeof row.reopened.reason==='string'&&row.reopened.reason
          ? {reopened:{...row.reopened,reason:red.redact(row.reopened.reason)}}
          : {}),
        ...(Array.isArray(row.history)
          ? {
              history:row.history.map((h:any)=>!h||typeof h!=='object'?h:{
                ...h,
                ...(typeof h.note==='string'&&h.note?{note:red.redact(h.note)}:{}),
                ...(typeof h.reason==='string'&&h.reason?{reason:red.redact(h.reason)}:{}),
              }),
            }
          : {}),
      };
    }
  }
  if((type==='crm_followup'||type==='opportunity')&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      const hideCustomer=red.hideCustomer;
      const redact=(s:string)=>red.redact(s);
      if(type==='crm_followup'){
        return{
          ...row,
          ...(hideCustomer&&'customerId' in row?{customerId:''}:{}),
          ...(hideCustomer&&typeof row.contact==='string'&&row.contact?{contact:'已隐藏'}:{}),
          ...(typeof row.content==='string'&&row.content?{content:redact(row.content)}:{}),
          ...(row.voided&&typeof row.voided==='object'&&typeof (row.voided as any).reason==='string'&&(row.voided as any).reason?{voided:{...(row.voided as any),reason:redact((row.voided as any).reason)}}:{}),
          ...(typeof row.summary==='string'&&row.summary?{summary:redact(row.summary)}:{}),
          ...(typeof row.nextAction==='string'&&row.nextAction?{nextAction:redact(row.nextAction)}:{}),
          ...(typeof row.note==='string'&&row.note?{note:redact(row.note)}:{}),
          ...(typeof row.subject==='string'&&row.subject?{subject:redact(row.subject)}:{}),
        };
      }
      return{
        ...row,
        ...(hideCustomer&&'customerId' in row?{customerId:''}:{}),
        ...(hideCustomer&&typeof row.customer==='string'&&row.customer?{customer:'已隐藏'}:{}),
        ...(typeof row.title==='string'&&row.title?{title:redact(row.title)}:{}),
        ...(typeof row.note==='string'&&row.note?{note:redact(row.note)}:{}),
        ...(typeof row.lossReason==='string'&&row.lossReason?{lossReason:redact(row.lossReason)}:{}),
        ...(typeof row.lostReason==='string'&&row.lostReason?{lostReason:redact(row.lostReason)}:{}),
        ...(Array.isArray(row.history)?{history:row.history.map((h:any)=>h&&typeof h==='object'&&typeof h.note==='string'&&h.note?{...h,note:redact(h.note)}:h)}:{}),
      };
    }
  }
  if(type==='receipt_allocation'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(red.hideCustomer&&typeof row.customer==='string'&&row.customer?{customer:'已隐藏'}:{}),
        ...(red.hideCustomer&&'customerId' in row?{customerId:''}:{}),
        ...(typeof row.payerBasis==='string'&&row.payerBasis?{payerBasis:red.redact(row.payerBasis)}:{}),
        ...(typeof row.rateBasis==='string'&&row.rateBasis?{rateBasis:red.redact(row.rateBasis)}:{}),
      };
    }
  }
  if(type==='finance_reversal'&&actor){
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    if(red.active){
      return{
        ...row,
        ...(typeof row.reason==='string'&&row.reason?{reason:red.redact(row.reason)}:{}),
        ...(row.allocation&&typeof row.allocation==='object'
          ? {
              allocation:{
                ...row.allocation,
                ...(typeof row.allocation.payerBasis==='string'&&row.allocation.payerBasis?{payerBasis:red.redact(row.allocation.payerBasis)}:{}),
                ...(typeof row.allocation.rateBasis==='string'&&row.allocation.rateBasis?{rateBasis:red.redact(row.allocation.rateBasis)}:{}),
              },
            }
          : {}),
      };
    }
  }
  if(type==='shipment_document')return documentReadRecord(row,actor,state,hiddenSupplierNames,hiddenCustomerNames);
  if(type==='quotation_document'||type==='order_document')return generatedFileReadRecord(row,actor,state,hiddenSupplierNames,hiddenCustomerNames);
  if(type==='todo_task'){
    const { permission, ...rest } = row;
    const assignedToMe = Boolean(
      actor && (
        (Array.isArray(row.assigneeIds) && row.assigneeIds.includes(actor.userId))
        || (typeof permission === 'string' && hasScope(actor, permission as any))
      ),
    );
    if(!actor)return { ...rest, assignedToMe };
    const red=createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames);
    const hideProfit=!hasScope(actor,'sensitive:profit');
    const hideQuoteCost=!canReadQuotationCost(actor);
    const hideFabCost=!canReadFabricCost(actor);
    const hideProcPrice=!canReadProcurementPrice(actor);
    const hideTaxBase=!hasScope(actor,'sensitive:tax_base');
    const redactTaskText=(s:string):string=>{
      let out=red.redact(s);
      if(hideProfit)out=maskInternalSupplyMarkupText(maskQuotationProfitText(out));
      if(hideQuoteCost)out=maskExplicitQuotationCostText(out);
      if(hideFabCost)out=maskExplicitFabricCostText(out);
      if(hideProcPrice)out=maskExplicitProcurementPriceText(out);
      if(hideTaxBase)out=maskTaxBaseText(maskExplicitTaxBaseText(out));
      return out;
    };
    return {
      ...rest,
      ...(typeof rest.title==='string'&&rest.title?{title:redactTaskText(rest.title)}:{}),
      ...(typeof rest.note==='string'&&rest.note?{note:redactTaskText(rest.note)}:{}),
      assignedToMe,
    };
  }
  if(!['email','email_draft','email_send'].includes(type))return row;
  const mailRed=actor?createAgentTextRedactor(actor,state,hiddenSupplierNames,hiddenCustomerNames):null;
  const mailAcc=row.accountId?(state?.email?.accounts??[]).find(a=>a.id===row.accountId):undefined;
  const isSharedMailRow=Boolean(
    actor && (
      mailRed?.isAgent
      || !mailAcc
      || mailAcc.kind!=='personal'
      || !mailAcc.ownerId
      || mailAcc.ownerId!==actor.userId
    ),
  );
  const maskMailProse=(s:unknown):unknown=>{
    if(typeof s!=='string'||!s||!actor||!isSharedMailRow)return s;
    let out=shouldMaskSharedMailForActor(actor)?maskSharedMailProseForActor(s,actor,{skipGenericBankNumberMask:!mailRed?.isAgent}):s;
    if(mailRed?.active)out=mailRed.redact(out);
    return out;
  };
  const maskMailStruct=(s:unknown):unknown=>{
    if(typeof s!=='string'||!s||!actor||!isSharedMailRow)return s;
    let out=shouldMaskSharedMailForActor(actor)?maskSharedMailStructuredForActor(s,actor,{skipGenericBankNumberMask:!mailRed?.isAgent}):s;
    if(mailRed?.active)out=mailRed.redact(out);
    return out;
  };
  if(type==='email'){
    if(!actor||!isSharedMailRow)return row;
    const nextSubject=maskMailProse(row.subject);
    const nextBody=maskMailProse(row.body);
    const maskEmailReview=(review:any)=>!review||typeof review!=='object'?review:{
      ...review,
      ...(Array.isArray(review.fields)?{
        fields:review.fields.map((f:any)=>!f||typeof f!=='object'?f:{
          ...f,
          ...(typeof f.value==='string'&&f.value?{value:maskMailStruct(f.value)}:{}),
          ...(typeof f.quote==='string'&&f.quote?{quote:maskMailStruct(f.quote)}:{}),
        }),
      }:{}),
      ...(typeof review.note==='string'&&review.note?{note:maskMailStruct(review.note)}:{}),
    };
    return{
      ...row,
      subject:nextSubject,
      body:nextBody,
      ...(nextSubject!==row.subject||nextBody!==row.body?{contentMasked:true}:{}),
      ...(Array.isArray(row.attachments)?{
        attachments:row.attachments.map((att:any)=>att&&typeof att==='object'&&typeof att.name==='string'&&att.name?{...att,name:maskMailStruct(att.name)}:att),
      }:{}),
      ...(row.analysis&&typeof row.analysis==='object'?{
        analysis:{
          ...row.analysis,
          ...(typeof row.analysis.summary==='string'&&row.analysis.summary?{summary:maskMailStruct(row.analysis.summary)}:{}),
          ...(Array.isArray(row.analysis.fields)?{
            fields:row.analysis.fields.map((f:any)=>!f||typeof f!=='object'?f:{
              ...f,
              ...(typeof f.value==='string'&&f.value?{value:maskMailStruct(f.value)}:{}),
              ...(typeof f.quote==='string'&&f.quote?{quote:maskMailStruct(f.quote)}:{}),
            }),
          }:{}),
          ...(Array.isArray(row.analysis.warnings)?{
            warnings:row.analysis.warnings.map((w:any)=>typeof w==='string'&&w?maskMailStruct(w):w),
          }:{}),
        },
      }:{}),
      ...(row.extractionReview?{extractionReview:maskEmailReview(row.extractionReview)}:{}),
      ...(Array.isArray(row.extracted)?{
        extracted:row.extracted.map((item:any)=>item&&typeof item==='object'&&typeof item.value==='string'&&item.value?{...item,value:maskMailStruct(item.value)}:item),
      }:{}),
      ...(Array.isArray(row.submissions)?{
        submissions:row.submissions.map((sub:any)=>!sub||typeof sub!=='object'?sub:{
          ...sub,
          ...(sub.review?{review:maskEmailReview(sub.review)}:{}),
          ...(sub.resolution&&typeof sub.resolution==='object'&&typeof sub.resolution.note==='string'&&sub.resolution.note
            ? {resolution:{...sub.resolution,note:maskMailStruct(sub.resolution.note)}}
            : {}),
        }),
      }:{}),
    };
  }
  const common={id:row.id,subject:maskMailProse(row.subject),accountId:row.accountId,...(type==='email_send'?{status:row.status,effectiveStatus:emailSendEffectiveStatus(row)}:{}),from:row.from,to:row.to,cc:row.cc,bcc:row.bcc,createdAt:row.createdAt,updatedAt:row.updatedAt,body:maskMailProse(row.body),replyToId:row.replyToId};
  if(type==='email_draft')return{...common,updatedBy:row.updatedBy,template:row.template,links:row.links,fileIds:row.fileIds};
  const recipients=emailSendRecipients(row),recipientCounts={pending:0,accepted:0,rejected:0,failed:0,unknown:0};
  for(const recipient of recipients){const status=Object.prototype.hasOwnProperty.call(recipientCounts,recipient.status)?recipient.status:'unknown';recipientCounts[status]++;}
  const attempts=(row.attempts??[]).map((a:any)=>({at:a.at,actor:a.actor,outcome:a.outcome,code:a.code,message:maskMailProse(a.message),recipients:a.recipients}));
  return{...common,draftId:row.draftId,sentMessageId:row.sentMessageId,forwardOfId:row.forwardOfId,supersededById:row.supersededById,createdBy:row.createdBy,createdById:row.createdById,recipients:recipients.map(r=>({address:r.address,role:r.role,status:r.status,reply:maskMailProse(r.reply),at:r.at})),recipientCounts,attemptCount:attempts.length,latestAttempt:attempts.at(-1)??null,attempts,links:row.links,fileIds:row.fileIds};
}
function hasObjectScopes(actor: TokenPayload, type: ObjectType): boolean {
  if (!hasScope(actor, type.scope)) return false;
  return !type.extraScopes?.length || type.extraScopes.every(scope => hasScope(actor, scope));
}
function readable(actor: TokenPayload,excludeTypes:readonly string[] = []) { return AGENT_OBJECT_TYPES.filter(t => hasObjectScopes(actor, t)&&!excludeTypes.includes(t.type)); }
const TYPE_INPUT_ALIASES: Record<string, string> = { fabric: 'fabric_sourcing' };
function typeOf(name: unknown, actor: TokenPayload): ObjectType {
  const canonical = typeof name === 'string' && Object.prototype.hasOwnProperty.call(TYPE_INPUT_ALIASES, name) ? TYPE_INPUT_ALIASES[name] : name;
  const type = AGENT_OBJECT_TYPES.find(t => t.type === canonical);
  if (!type) deny('INVALID_INPUT', `不支持的对象类型；可用：${AGENT_OBJECT_TYPES.map(t => t.type).join(', ')}`);
  if (!hasObjectScopes(actor, type!)) deny('FORBIDDEN', `当前账号无权读取${type!.label}`, 403);
  return type!;
}
function labelOf(row: any, typeName?: string): string {
  if (typeName === 'internal_delivery') {
    const text = [row.orderCode, row.lineName].filter(v => typeof v === 'string' && v.trim()).join(' · ');
    if (text) return text.slice(0, 120);
  }
  if (typeName === 'fabric_cost_standard') {
    const ver = typeof row.version === 'number' ? `v${row.version}` : '';
    const text = [row.supplierName, ver].filter(v => typeof v === 'string' && v.trim()).join(' ');
    if (text) return (row.supplierName ? text : `核价标准 ${text}`).slice(0, 120);
  }
  if (typeName === 'fabric_cost_snapshot') {
    const text = [row.code, row.fabricName].filter(v => typeof v === 'string' && v.trim()).join(' · ');
    if (text) return text.slice(0, 120);
  }
  if (typeName === 'customs_classification') {
    const text = [row.code, row.hsCode, row.declaredName].filter(v => typeof v === 'string' && v.trim()).join(' · ');
    if (text) return text.slice(0, 120);
  }
  if (typeName === 'crm_followup') {
    const text = typeof row.content === 'string' && row.content.trim() ? row.content.trim() : '';
    if (text) return text.slice(0, 80);
  }
  for (const key of LABEL_FIELDS) if (typeof row[key] === 'string' && row[key].trim()) return row[key].trim().slice(0, 120);
  if (typeName === 'stock_movement') {
    const qty = typeof row.quantity === 'number' ? String(row.quantity) + (typeof row.unit === 'string' ? row.unit : '') : '';
    const text = [typeof row.kind === 'string' ? row.kind : '', qty].filter(Boolean).join(' ');
    if (text) return text.slice(0, 120);
  }
  if (typeName === 'shipping_plan') {
    const text = [row.customer, row.consignee, row.targetDate || row.etd || row.plannedDate || row.shipDate].filter(v => typeof v === 'string' && v.trim()).join(' · ');
    if (text) return text.slice(0, 120);
  }
  return row.id;
}
/** 去掉图片数据、截短长文本；嵌套对象只保留到给定深度。 */
function compact(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return value.startsWith('data:') ? '[图片数据已省略]' : value.length > TEXT_LIMIT ? value.slice(0, TEXT_LIMIT) + '…' : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth <= 0) return Array.isArray(value) ? `[${value.length} 项]` : '[对象]';
  if (Array.isArray(value)) { const head = value.slice(0, 20).map(v => compact(v, depth - 1)); return value.length > 20 ? [...head, `…另有 ${value.length - 20} 项`] : head; }
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'img').map(([k, v]) => [k, compact(v, depth - 1)]));
}
/** A small record must not lose facts merely because its review history is deeply nested. */
function completeDataWithinLimit(row:unknown,limit=GET_LIMIT):Record<string,unknown>|undefined{
  let remaining=limit,nodes=0,complete=true;
  const read=(value:any,depth:number):any=>{
    if(!complete)return;
    if(++nodes>10_000||depth>32){complete=false;return;}
    if(typeof value==='string'){
      if(value.startsWith('data:')||value.length>remaining){complete=false;return;}
      remaining-=JSON.stringify(value).length;
      if(remaining<0){complete=false;return;}return value;
    }
    if(value===null||typeof value==='number'||typeof value==='boolean'){remaining-=JSON.stringify(value).length;if(remaining<0)complete=false;return value;}
    if(value===undefined)return;
    if(typeof value!=='object'){complete=false;return;}
    remaining-=2;
    if(Array.isArray(value)){
      if(value.length>10_000){complete=false;return;}
      const result=[];for(const item of value){if(result.length)remaining--;result.push(read(item,depth+1));if(!complete)break;}return result;
    }
    const entries:Array<[string,unknown]>=[];
    for(const key of Object.keys(value)){
      // Binary image content is outside the business-record read contract, as in compact().
      if(key==='img'||value[key]===undefined)continue;
      remaining-=JSON.stringify(key).length+1+(entries.length?1:0);
      if(remaining<0){complete=false;break;}entries.push([key,read(value[key],depth+1)]);if(!complete)break;
    }
    return Object.fromEntries(entries);
  };
  const data=read(row,0);return complete&&data&&JSON.stringify(data).length<=limit?data:undefined;
}
function parseStrictMoneyMinor(value: unknown): number | null {
  if (typeof value === 'number' || typeof value === 'string') {
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    try { return mistMoneyMinor(value); } catch { return null; }
  }
  return null;
}
const MAX_SAFE_MINOR_BIG = BigInt(Number.MAX_SAFE_INTEGER);
function toSafeMinor(value: bigint, label: string): number {
  if (value < BigInt(0) || value > MAX_SAFE_MINOR_BIG) {
    throw new Error(`${label}超出安全整数范围`);
  }
  return Number(value);
}
function indexFirstById<T extends { id: string }>(list: readonly T[] | undefined): Map<string, T> {
  const map = new Map<string, T>();
  if (!Array.isArray(list)) return map;
  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    if (row && !map.has(row.id)) map.set(row.id, row);
  }
  return map;
}
function pushToGroup<T>(map: Map<string, T[]>, key: string, value: T) {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = [];
    map.set(key, bucket);
  }
  bucket.push(value);
}
type MemoEntry<T> = { ok: true; value: T } | { ok: false; error: unknown };
type PayableIndex = {
  reversedAllocIds: Set<string>;
  reversedPaymentIds: Set<string>;
  activeAllocsByBillId: Map<string, any[]>;
  activeAllocsByPaymentId: Map<string, any[]>;
  activeDeductionsByBillId: Map<string, any[]>;
  settlementsById: Map<string, any>;
  openBillLinesBySettlementId: Map<string, Array<{ billId: string; code: string; orderAt: string; line: any }>>;
  openBillsBySettlementId: Map<string, Array<{ bill: any; orderAt: string; lines: any[] }>>;
  advancePaymentsBySettlementId: Map<string, any[]>;
  settlementCreditsCache: Map<string, MemoEntry<Map<string, number>>>;
  allSettlementAdvanceCreditsCache: MemoEntry<Map<string, Map<string, number>>> | null;
  billsById: Map<string, any>;
  paymentsById: Map<string, any>;
};
type ReceiptInvoiceIndex = {
  allocsByReceiptId: Map<string, any[]>;
  allocsByInvoiceId: Map<string, any[]>;
  receiptsById: Map<string, any>;
  invoicesById: Map<string, any>;
  hasCreditApplications: boolean;
  creditAppsByInvoiceId: Map<string, any[]>;
  reversalOfPaymentIds: Set<string>;
  financeReversedPaymentIds: Set<string>;
  paymentById: Map<string, any>;
  negativePaymentsByRefCode: Map<string, any[]>;
};
type ReadIndex = {
  payables: () => PayableIndex;
  receiptInvoices: () => ReceiptInvoiceIndex;
  customersById: () => Map<string, any>;
  ordersById: () => Map<string, any>;
  claimsById: () => Map<string, any>;
  relationsByCustomerId: () => Map<string, any[]>;
  relationsBySupplierId: () => Map<string, any[]>;
  productionFactsByProductionId: () => Map<string, any>;
};
function createReadIndex(state: MistState): ReadIndex {
  let payablesCache: PayableIndex | undefined;
  let receiptInvoicesCache: ReceiptInvoiceIndex | undefined;
  let customersCache: Map<string, any> | undefined;
  let ordersCache: Map<string, any> | undefined;
  let claimsCache: Map<string, any> | undefined;
  let relationsByCustomerCache: Map<string, any[]> | undefined;
  let relationsBySupplierCache: Map<string, any[]> | undefined;
  let productionFactsCache: Map<string, any> | undefined;
  const ensureRelationIndexes = () => {
    if (relationsByCustomerCache && relationsBySupplierCache) return;
    relationsByCustomerCache = new Map();
    relationsBySupplierCache = new Map();
    for (const rel of state.market?.relations ?? []) {
      if (!rel || typeof rel !== 'object') continue;
      if (typeof rel.customerId === 'string' && rel.customerId) pushToGroup(relationsByCustomerCache, rel.customerId, rel);
      if (typeof rel.supplierId === 'string' && rel.supplierId) pushToGroup(relationsBySupplierCache, rel.supplierId, rel);
    }
  };
  return {
    payables() {
      if (payablesCache) return payablesCache;
      const p = state.payables;
      const reversals = p?.reversals || [];
      const reversedAllocIds = new Set<string>();
      const reversedPaymentIds = new Set<string>();
      for (let i = 0; i < reversals.length; i++) {
        const r = reversals[i];
        if (r.kind === 'allocation') reversedAllocIds.add(r.targetId);
        else if (r.kind === 'payment') reversedPaymentIds.add(r.targetId);
      }
      const activeAllocsByBillId = new Map<string, any[]>();
      const activeAllocsByPaymentId = new Map<string, any[]>();
      for (const a of p?.allocations || []) {
        if (reversedAllocIds.has(a.id)) continue;
        pushToGroup(activeAllocsByBillId, a.billId, a);
        pushToGroup(activeAllocsByPaymentId, a.supplierPaymentId, a);
      }
      const activeDeductionsByBillId = new Map<string, any[]>();
      for (const d of p?.deductions || []) {
        if (!d.reversed) pushToGroup(activeDeductionsByBillId, d.billId, d);
      }
      const bills = p?.bills || [];
      const openBillLinesBySettlementId = new Map<string, Array<{ billId: string; code: string; orderAt: string; line: any }>>();
      const openBillsBySettlementId = new Map<string, Array<{ bill: any; orderAt: string; lines: any[] }>>();
      for (let i = 0; i < bills.length; i++) {
        const b = bills[i];
        if (!b || b.state !== 'open' || !Array.isArray(b.lines)) continue;
        let bySid: Map<string, { orderTimes: string[]; lines: any[] }> | undefined;
        for (let j = 0; j < b.lines.length; j++) {
          const l = b.lines[j];
          const sid = l?.settlementId;
          if (!sid) continue;
          const orderAt = l.linkedAt || b.registeredAt || '';
          pushToGroup(openBillLinesBySettlementId, sid, { billId: b.id, code: b.code ?? '', orderAt, line: l });
          if (!bySid) bySid = new Map();
          let entry = bySid.get(sid);
          if (!entry) {
            entry = { orderTimes: [], lines: [] };
            bySid.set(sid, entry);
          }
          entry.orderTimes.push(orderAt);
          entry.lines.push(l);
        }
        if (bySid) {
          for (const [sid, entry] of bySid) {
            const sortedTimes = entry.orderTimes.sort();
            const orderAt = sortedTimes[sortedTimes.length - 1] || b.registeredAt || '';
            pushToGroup(openBillsBySettlementId, sid, { bill: b, orderAt, lines: entry.lines });
          }
        }
      }
      const advancePaymentsBySettlementId = new Map<string, any[]>();
      for (const pay of p?.payments || []) {
        if (pay.purpose === 'settlement' && pay.settlementId && !reversedPaymentIds.has(pay.id)) {
          pushToGroup(advancePaymentsBySettlementId, pay.settlementId, pay);
        }
      }
      payablesCache = {
        reversedAllocIds,
        reversedPaymentIds,
        activeAllocsByBillId,
        activeAllocsByPaymentId,
        activeDeductionsByBillId,
        settlementsById: indexFirstById(p?.settlements),
        openBillLinesBySettlementId,
        openBillsBySettlementId,
        advancePaymentsBySettlementId,
        settlementCreditsCache: new Map(),
        allSettlementAdvanceCreditsCache: null,
        billsById: indexFirstById(bills),
        paymentsById: indexFirstById(p?.payments),
      };
      return payablesCache;
    },
    receiptInvoices() {
      if (receiptInvoicesCache) return receiptInvoicesCache;
      const allocsByReceiptId = new Map<string, any[]>();
      const allocsByInvoiceId = new Map<string, any[]>();
      for (const a of state.allocations || []) {
        pushToGroup(allocsByReceiptId, a.receiptId, a);
        pushToGroup(allocsByInvoiceId, a.invoiceId, a);
      }
      const hasCreditApplications = Array.isArray(state.platform?.creditApplications);
      const creditAppsByInvoiceId = new Map<string, any[]>();
      if (hasCreditApplications) {
        for (const app of state.platform.creditApplications) {
          if (app.invoiceId) pushToGroup(creditAppsByInvoiceId, app.invoiceId, app);
        }
      }
      const payments = state.payments ?? [];
      const reversalOfPaymentIds = new Set<string>();
      const negativePaymentsByRefCode = new Map<string, any[]>();
      for (let i = 0; i < payments.length; i++) {
        const pay = payments[i];
        if (pay.reversalOf) reversalOfPaymentIds.add(pay.reversalOf);
        if (pay.amount < 0) {
          const hit = /^冲回 (\S+)/.exec(pay.ref || '');
          if (hit) pushToGroup(negativePaymentsByRefCode, hit[1], pay);
        }
      }
      const financeReversedPaymentIds = new Set<string>();
      for (const rev of state.financeReversals ?? []) {
        if (rev.kind === 'payment') financeReversedPaymentIds.add(rev.targetId);
      }
      receiptInvoicesCache = {
        allocsByReceiptId,
        allocsByInvoiceId,
        receiptsById: indexFirstById(state.receipts),
        invoicesById: indexFirstById(state.invoices),
        hasCreditApplications,
        creditAppsByInvoiceId,
        reversalOfPaymentIds,
        financeReversedPaymentIds,
        paymentById: indexFirstById(payments),
        negativePaymentsByRefCode,
      };
      return receiptInvoicesCache;
    },
    customersById: () => (customersCache ??= indexFirstById(state.customers)),
    ordersById: () => (ordersCache ??= indexFirstById(state.orders)),
    claimsById: () => (claimsCache ??= indexFirstById(state.platform?.claims)),
    relationsByCustomerId: () => { ensureRelationIndexes(); return relationsByCustomerCache!; },
    relationsBySupplierId: () => { ensureRelationIndexes(); return relationsBySupplierCache!; },
    productionFactsByProductionId: () => {
      if (!productionFactsCache) {
        productionFactsCache = new Map();
        for (const fact of state.fulfillment?.productionFacts ?? []) {
          if (fact && typeof fact.productionId === 'string' && !productionFactsCache.has(fact.productionId)) {
            productionFactsCache.set(fact.productionId, fact);
          }
        }
      }
      return productionFactsCache;
    },
  };
}
type RelationHoldSummary = { frozen: false } | { frozen: true; reason: string; at: string };
function relationHoldInfo(relations: readonly any[] | undefined): RelationHoldSummary {
  if (!relations?.length) return { frozen: false };
  const held = relations.find(r => r?.hold && typeof r.hold === 'object');
  if (!held?.hold) return { frozen: false };
  const reason = typeof held.hold.reason === 'string' ? (compact(held.hold.reason, 0) as string) : '';
  const at = typeof held.hold.at === 'string' ? held.hold.at : '';
  return { frozen: true, reason, at };
}
function indexedSettlementCreditsMinor(px: PayableIndex, settlementId: string): Map<string, number> {
  const cached = px.settlementCreditsCache.get(settlementId);
  if (cached) {
    if (cached.ok) return cached.value;
    throw cached.error;
  }
  try {
    const st = px.settlementsById.get(settlementId);
    const out = new Map<string, number>();
    if (!st || st.state !== 'confirmed') {
      px.settlementCreditsCache.set(settlementId, { ok: true, value: out });
      return out;
    }
    if (!st.confirmation || typeof st.confirmation.prepaymentApplied !== 'number' || !Number.isFinite(st.confirmation.prepaymentApplied)) {
      throw new Error('已确认结算缺少有效的预付抵扣金额');
    }
    const applied = mistMoneyMinor(st.confirmation.prepaymentApplied);
    if (typeof st.amount !== 'number' || !Number.isFinite(st.amount)) {
      throw new Error('结算金额无效');
    }
    const gross = mistMoneyMinor(st.amount);
    const rawDed = st.confirmation?.deductionAmount;
    const ded = rawDed === undefined
      ? 0
      : (() => {
          if (typeof rawDed !== 'number' || !Number.isFinite(rawDed)) throw new Error('结算确认扣款金额无效');
          return mistMoneyMinor(rawDed);
        })();
    const total = Math.max(0, gross - ded);
    if (!applied || !total) {
      px.settlementCreditsCache.set(settlementId, { ok: true, value: out });
      return out;
    }
    const lines = (px.openBillLinesBySettlementId.get(settlementId) || [])
      .map(x => ({ billId: x.billId, code: x.code, orderAt: x.orderAt, amount: mistMoneyMinor(x.line.amount) }))
      .sort((a, b) => a.orderAt.localeCompare(b.orderAt) || a.code.localeCompare(b.code) || a.billId.localeCompare(b.billId));
    const appliedBig = BigInt(applied), totalBig = BigInt(total);
    if (appliedBig < BigInt(0) || totalBig <= BigInt(0)) throw new Error('预付抵扣或结算金额无效');
    let cumulative = BigInt(0), credited = BigInt(0);
    for (const l of lines) {
      const amountBig = BigInt(l.amount);
      if (amountBig < BigInt(0)) throw new Error('关联票据金额不能为负数');
      cumulative += amountBig;
      const targetBig = cumulative >= totalBig ? appliedBig : roundHalfUpDivBig(appliedBig * cumulative, totalBig);
      const creditBig = targetBig - credited;
      if (creditBig < BigInt(0) || creditBig > MAX_SAFE_MINOR_BIG) throw new Error('预付抵扣分摊计算超出有效范围');
      credited += creditBig;
      addToMap(out, l.billId, Number(creditBig));
    }
    px.settlementCreditsCache.set(settlementId, { ok: true, value: out });
    return out;
  } catch (error) {
    px.settlementCreditsCache.set(settlementId, { ok: false, error });
    throw error;
  }
}
const EMPTY_MINOR_MAP = new Map<string, number>();
function indexedAllSettlementAdvanceCreditsMinor(px: PayableIndex): Map<string, Map<string, number>> {
  const cached = px.allSettlementAdvanceCreditsCache;
  if (cached) {
    if (cached.ok) return cached.value;
    throw cached.error;
  }
  try {
    const bySettlement = new Map<string, Map<string, number>>();
    const pools = new Map<string, number>();
    for (const [sid, rawPayments] of px.advancePaymentsBySettlementId) {
      if (!rawPayments.length) continue;
      const sortedPayments = [...rawPayments].sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
      const pool = safeSumMinor(sortedPayments.map(pay => mistMoneyMinor(pay.amount)), '按结算先付金额');
      if (pool > 0) pools.set(sid, pool);
    }
    if (!pools.size) {
      px.allSettlementAdvanceCreditsCache = { ok: true, value: bySettlement };
      return bySettlement;
    }
    const orderedSettlementIds = [...pools.keys()].sort((aId, bId) => {
      const a = px.settlementsById.get(aId), b = px.settlementsById.get(bId);
      const aAt = a?.confirmation?.at || a?.submittedAt || '';
      const bAt = b?.confirmation?.at || b?.submittedAt || '';
      return aAt.localeCompare(bAt) || (a?.code ?? '').localeCompare(b?.code ?? '') || aId.localeCompare(bId);
    });
    const billBaseRemaining = new Map<string, number>();
    const baseRemainingFor = (b: any) => {
      let rem = billBaseRemaining.get(b.id);
      if (rem === undefined) {
        rem = Math.max(
          0,
          mistMoneyMinor(b.amount)
            - indexedBillPaidMinor(px, b.id)
            - indexedBillDeductedMinor(px, b.id)
            - indexedBillPrepaymentCreditMinor(px, b),
        );
        billBaseRemaining.set(b.id, rem);
      }
      return rem;
    };
    const usedAdvanceByBill = new Map<string, number>();
    for (const settlementId of orderedSettlementIds) {
      let pool = pools.get(settlementId) || 0;
      if (!pool) continue;
      const out = new Map<string, number>();
      const prepay = indexedSettlementCreditsMinor(px, settlementId);
      const rawBills = px.openBillsBySettlementId.get(settlementId) || [];
      const sortedBills = [...rawBills].sort((a, b) => a.orderAt.localeCompare(b.orderAt) || (a.bill.code ?? '').localeCompare(b.bill.code ?? '') || a.bill.id.localeCompare(b.bill.id));
      for (const entry of sortedBills) {
        if (!pool) break;
        const billSettlementMinor = safeSumMinor(entry.lines.map(l => mistMoneyMinor(l.amount)), '票据关联结算金额');
        const lineCap = Math.max(0, billSettlementMinor - mapNumber(prepay, entry.bill.id));
        const remainingOnBill = Math.max(0, baseRemainingFor(entry.bill) - mapNumber(usedAdvanceByBill, entry.bill.id));
        const credit = Math.min(pool, lineCap, remainingOnBill);
        if (credit <= 0) continue;
        addToMap(out, entry.bill.id, credit);
        addToMap(usedAdvanceByBill, entry.bill.id, credit);
        pool -= credit;
      }
      if (out.size) bySettlement.set(settlementId, out);
    }
    px.allSettlementAdvanceCreditsCache = { ok: true, value: bySettlement };
    return bySettlement;
  } catch (error) {
    px.allSettlementAdvanceCreditsCache = { ok: false, error };
    throw error;
  }
}
function indexedSettlementAdvanceCreditsMinor(px: PayableIndex, settlementId: string): Map<string, number> {
  return indexedAllSettlementAdvanceCreditsMinor(px).get(settlementId) ?? EMPTY_MINOR_MAP;
}
function indexedBillSettlementIds(bill: any): string[] {
  const seen = new Set<string>();
  for (let i = 0; i < bill.lines.length; i++) {
    const sid = bill.lines[i]?.settlementId;
    if (sid) seen.add(sid);
  }
  return [...seen];
}
function indexedBillPaidMinor(px: PayableIndex, billId: string): number {
  const allocs = px.activeAllocsByBillId.get(billId);
  if (!allocs || !allocs.length) return 0;
  return safeSumMinor(allocs.map(a => mistMoneyMinor(a.amount)), '票据累计已付金额');
}
function indexedBillDeductedMinor(px: PayableIndex, billId: string): number {
  const deductions = px.activeDeductionsByBillId.get(billId);
  if (!deductions || !deductions.length) return 0;
  return safeSumMinor(deductions.map(d => mistMoneyMinor(d.amount)), '票据累计扣款金额');
}
function indexedBillPrepaymentCreditMinor(px: PayableIndex, bill: any): number {
  if (bill.state === 'void') return 0;
  const sids = indexedBillSettlementIds(bill);
  if (!sids.length) return 0;
  return safeSumMinor(sids.map(id => mapNumber(indexedSettlementCreditsMinor(px, id), bill.id)), '票据预付抵扣合计');
}
function indexedBillAdvanceCreditMinor(px: PayableIndex, bill: any): number {
  if (bill.state === 'void') return 0;
  const sids = indexedBillSettlementIds(bill);
  if (!sids.length) return 0;
  return safeSumMinor(sids.map(id => mapNumber(indexedSettlementAdvanceCreditsMinor(px, id), bill.id)), '票据先付抵扣合计');
}
function indexedCreditAppActive(rix: ReceiptInvoiceIndex, app: any): boolean {
  if (!app.paymentId) return true;
  if (rix.reversalOfPaymentIds.has(app.paymentId)) return false;
  if (rix.financeReversedPaymentIds.has(app.paymentId)) return false;
  const orig = rix.paymentById.get(app.paymentId);
  if (orig?.code) {
    const origMinor = typeof orig.amount === 'number' && Number.isFinite(orig.amount) && orig.amount > 0 ? Math.round(orig.amount * 100) : null;
    const negs = rix.negativePaymentsByRefCode.get(orig.code);
    if (negs?.some(p => p.id !== orig.id && (!orig.currency || !p.currency || p.currency === orig.currency) && (origMinor === null || Math.round(Math.abs(p.amount) * 100) === origMinor))) {
      return false;
    }
  }
  return true;
}
function indexedPlatformCreditAppliedMinor(rix: ReceiptInvoiceIndex, invoiceId: string): number {
  if (!rix.hasCreditApplications) return 0;
  const apps = rix.creditAppsByInvoiceId.get(invoiceId);
  if (!apps || !apps.length) return 0;
  let sum = 0;
  for (let i = 0; i < apps.length; i++) {
    const app = apps[i];
    if (indexedCreditAppActive(rix, app)) sum += mistMoneyMinor(app.amount);
  }
  return sum;
}
/** 财务派生余额（不改原记录 data，保持任务来源指纹契约）：避免模型只看原始票面 amount 误判应付/应收未结金额。 */
function financialReadBalance(state: MistState, typeName: string, row: any, index?: ReadIndex): Record<string, unknown> {
  if (typeName === 'payable_bill' && typeof row.amount === 'number' && Array.isArray(row.lines)) {
    try {
      const px = index?.payables();
      const paidMinor = px ? indexedBillPaidMinor(px, row.id) : billPaidMinor(state, row.id);
      const prepaymentCreditMinor = px ? indexedBillPrepaymentCreditMinor(px, row) : billPrepaymentCreditMinor(state, row);
      const advanceCreditMinor = px ? indexedBillAdvanceCreditMinor(px, row) : billAdvanceCreditMinor(state, row);
      const deductedMinor = px ? indexedBillDeductedMinor(px, row.id) : billDeductedMinor(state, row.id);
      let openMinor = 0;
      if (row.state !== 'void') {
        const openBig = BigInt(mistMoneyMinor(row.amount))
          - BigInt(paidMinor)
          - BigInt(prepaymentCreditMinor)
          - BigInt(advanceCreditMinor)
          - BigInt(deductedMinor);
        openMinor = openBig > BigInt(0) ? toSafeMinor(openBig, '票据未付余额') : 0;
      }
      const paid = paidMinor / 100;
      const prepaymentCredit = prepaymentCreditMinor / 100;
      const advanceCredit = advanceCreditMinor / 100;
      const deducted = deductedMinor / 100;
      const open = openMinor / 100;
      const held = billHeld(row);
      const status = row.state === 'void' ? 'void' : held ? 'held' : open <= 0 ? 'paid' : paid > 0 || prepaymentCredit > 0 || advanceCredit > 0 || deducted > 0 ? 'partial' : 'unpaid';
      return { balance: { amount: row.amount, paid, prepaymentCredit, advanceCredit, deducted, open, status, held } };
    } catch {
      return { balance: { amount: row.amount, paid: null, prepaymentCredit: null, advanceCredit: null, deducted: null, open: null, status: 'unavailable', held: billHeld(row), balanceUnavailable: true } };
    }
  }
  if (typeName === 'supplier_payment' && typeof row.amount === 'number') {
    const px = index?.payables();
    const isPaymentReversed = px
      ? px.reversedPaymentIds.has(row.id)
      : (state.payables?.reversals || []).some(r => r.kind === 'payment' && r.targetId === row.id);
    try {
      let allocatedMinor = 0;
      const parsedMinors: number[] = [];
      if (!isPaymentReversed) {
        const allocs = px
          ? px.activeAllocsByPaymentId.get(row.id) || []
          : (() => {
              const reversedAllocIds = new Set((state.payables?.reversals || []).filter(r => r.kind === 'allocation').map(r => r.targetId));
              return (state.payables?.allocations || []).filter(x => x.supplierPaymentId === row.id && !reversedAllocIds.has(x.id));
            })();
        for (const a of allocs) {
          const parsed = parseStrictMoneyMinor(a.amount);
          if (parsed === null) return { balance: { amount: row.amount, allocated: null, unallocated: null, balanceUnavailable: true } };
          parsedMinors.push(parsed);
          allocatedMinor += parsed;
        }
      }
      let unallocatedMinor = 0;
      if (px) {
        if (!isPaymentReversed && row.purpose !== 'prepayment' && row.purpose !== 'settlement') {
          const left = BigInt(mistMoneyMinor(row.amount)) - BigInt(safeSumMinor(parsedMinors, '付款已分配金额'));
          unallocatedMinor = toSafeMinor(left < BigInt(0) ? BigInt(0) : left, '付款未分配金额');
        }
      } else {
        unallocatedMinor = supplierPaymentUnallocatedMinor(state, row);
      }
      return { balance: { amount: row.amount, allocated: allocatedMinor / 100, unallocated: unallocatedMinor / 100 } };
    } catch {
      return { balance: { amount: row.amount, allocated: null, unallocated: null, balanceUnavailable: true } };
    }
  }
  if (typeName === 'receipt_record' && typeof row.amount === 'number') {
    const amountMinor = parseStrictMoneyMinor(row.amount);
    if (amountMinor === null) return { balance: { amount: row.amount, allocated: null, remaining: null, balanceUnavailable: true } };
    let allocatedMinor = 0;
    const allocs = index ? index.receiptInvoices().allocsByReceiptId.get(row.id) || [] : (state.allocations || []).filter(x => x.receiptId === row.id);
    for (const a of allocs) {
      const parsed = parseStrictMoneyMinor((a as any).receiptAmount ?? a.amount);
      if (parsed === null) return { balance: { amount: row.amount, allocated: null, remaining: null, balanceUnavailable: true } };
      allocatedMinor += parsed;
    }
    const remaining = typeof row.remaining === 'number' && Number.isFinite(row.remaining)
      ? row.remaining
      : row.remaining !== undefined
        ? null
        : Math.max(0, amountMinor - allocatedMinor) / 100;
    if (remaining === null) return { balance: { amount: row.amount, allocated: allocatedMinor / 100, remaining: null, balanceUnavailable: true } };
    return { balance: { amount: row.amount, allocated: allocatedMinor / 100, remaining } };
  }
  if (typeName === 'invoice' && typeof row.amount === 'number') {
    const rix = index?.receiptInvoices();
    const amountMinor = parseStrictMoneyMinor(row.amount);
    const financeStatus = row.financeStatus ?? 'confirmed';
    const voided = !isActiveMistInvoice(row);
    let allocatedMinor = 0;
    const allocs = rix ? rix.allocsByInvoiceId.get(row.id) || [] : (state.allocations || []).filter(x => x.invoiceId === row.id);
    for (const a of allocs) {
      const parsed = parseStrictMoneyMinor(a.amount);
      if (parsed === null) {
        return { balance: { amount: row.amount, allocated: null, credited: null, bankCharges: null, writtenOff: null, open: null, financeStatus, voided, balanceUnavailable: true } };
      }
      allocatedMinor += parsed;
    }
    if (amountMinor === null) {
      return { balance: { amount: row.amount, allocated: allocatedMinor / 100, credited: null, bankCharges: null, writtenOff: null, open: null, financeStatus, voided, balanceUnavailable: true } };
    }
    try {
      const creditedMinor = rix
        ? indexedPlatformCreditAppliedMinor(rix, row.id)
        : Array.isArray(state.platform?.creditApplications)
          ? platformCreditAppliedMinor(state, row.id)
          : 0;
      const bankChargesMinor = mistInvoiceBankChargeMinor(row);
      const writtenOffMinor = mistInvoiceWriteoffMinor(row);
      const open = !isRecognizedMistInvoice(row)
        ? 0
        : typeof row.open === 'number' && Number.isFinite(row.open)
          ? row.open
          : row.open !== undefined
            ? null
            : Math.max(0, amountMinor - allocatedMinor - creditedMinor - bankChargesMinor - writtenOffMinor) / 100;
      if (open === null) {
        return { balance: { amount: row.amount, allocated: allocatedMinor / 100, credited: creditedMinor / 100, bankCharges: bankChargesMinor / 100, writtenOff: writtenOffMinor / 100, open: null, financeStatus, voided, balanceUnavailable: true } };
      }
      return {
        balance: {
          amount: row.amount,
          allocated: allocatedMinor / 100,
          credited: creditedMinor / 100,
          bankCharges: bankChargesMinor / 100,
          writtenOff: writtenOffMinor / 100,
          open,
          financeStatus,
          voided,
        },
      };
    } catch {
      return { balance: { amount: row.amount, allocated: allocatedMinor / 100, credited: null, bankCharges: null, writtenOff: null, open: null, financeStatus, voided, balanceUnavailable: true } };
    }
  }
  return {};
}
function summary(row: any, type?: ObjectType, state?: MistState, index?: ReadIndex, actor?: TokenPayload) {
  const summaryRedact = (() => {
    if (!actor || !state) return (s: string) => s;
    const hints = AGENT_READ_STATE_HINTS.get(state);
    const party = collectHiddenPartyNamesForActor(state, actor);
    const hiddenSup = !hasScope(actor, 'suppliers:read')
      ? [...new Set([...party.supplierNames, ...(hints?.supplierNames ?? [])])].sort((a, b) => b.length - a.length)
      : undefined;
    const hiddenCust = !hasScope(actor, 'relations:read')
      ? [...new Set([...party.customerNames, ...(hints?.customerNames ?? [])])].sort((a, b) => b.length - a.length)
      : undefined;
    const red = createAgentTextRedactor(actor, state, hiddenSup, hiddenCust);
    return red.active ? (s: string) => red.redact(s) : (s: string) => s;
  })();
  // Draft values stay nested in detail reads so task source fingerprints still match storage.
  if(type?.type==='development_draft'){
    const hideCust=Boolean(actor&&!hasScope(actor,'relations:read'));
    return Object.fromEntries(Object.entries({id:row.id,name:typeof row.values?.name==='string'?summaryRedact(row.values.name):row.values?.name,customer:hideCust?(row.values?.customer?'已隐藏':undefined):row.values?.customer,style:row.values?.style,domain:row.values?.domain,updatedAt:row.updatedAt}).filter(([,v])=>v!==undefined).map(([k,v])=>[k,compact(v,0)]));
  }
  const base = Object.fromEntries(Object.entries(row).filter(([k, v]) => k !== 'img' && (v === null || ['string', 'number', 'boolean'].includes(typeof v))).slice(0, 14).map(([k, v]) => [k, compact(v, 0)]));
  if (!type) return base;
  if (type.type === 'relation') {
    const hold = relationHoldInfo([row]);
    const safeHold = hold.frozen && hold.reason ? { ...hold, reason: summaryRedact(hold.reason) } : hold;
    return safeHold.frozen
      ? { ...base, frozen: true, holdReason: safeHold.reason, holdAt: safeHold.at, hold: safeHold }
      : { ...base, frozen: false, hold: safeHold };
  }
  if (type.type === 'fabric_cost_standard') {
    const extra: Record<string, unknown> = {};
    if (Array.isArray(row.seriesAddons) && row.seriesAddons.length) {
      extra.seriesAddons = row.seriesAddons.slice(0, 20).map((a: any) => ({ id: a.id, ...(typeof a.name === 'string' ? { name: summaryRedact(a.name) } : {}) }));
    }
    if (Array.isArray(row.finishAddons) && row.finishAddons.length) {
      extra.finishAddons = row.finishAddons.slice(0, 20).map((a: any) => ({
        id: a.id,
        ...(typeof a.name === 'string' ? { name: summaryRedact(a.name) } : {}),
        ...(a.requiresBackingMaterialPrice ? { requiresBackingMaterialPrice: true } : {}),
      }));
    }
    return Object.keys(extra).length ? { ...base, ...extra } : base;
  }
  if (type.type === 'company_settings_summary') {
    return {
      ...base,
      ...(row.bankAccountCount !== undefined ? { bankAccountCount: row.bankAccountCount } : {}),
      ...(row.emailAccountCount !== undefined ? { emailAccountCount: row.emailAccountCount } : {}),
      ...(row.openingLedgerSummary !== undefined ? { openingLedgerSummary: row.openingLedgerSummary } : {}),
    };
  }
  if (type.type === 'order') {
    const orderDate = typeof row.orderDate === 'string' && row.orderDate.trim() ? compact(row.orderDate, 0) : undefined;
    return orderDate !== undefined ? { ...base, orderDate } : base;
  }
  if (type.type === 'order_line') {
    const extra: Record<string, unknown> = {};
    if (typeof row.due === 'string' && row.due.trim()) extra.due = compact(row.due, 0);
    if (typeof row.note === 'string' && row.note.trim()) extra.note = compact(row.note, 0);
    return Object.keys(extra).length ? { ...base, ...extra } : base;
  }
  if (type.type === 'invoice') {
    const externalRef = typeof row.externalRef === 'string' && row.externalRef.trim() ? compact(row.externalRef, 0) : undefined;
    const withRef = externalRef !== undefined ? { ...base, externalRef } : base;
    if (!state) return withRef;
    const b = (financialReadBalance(state, 'invoice', row, index) as any).balance;
    if (!b) return withRef;
    return {
      ...withRef,
      allocated: b.allocated,
      credited: b.credited,
      bankCharges: b.bankCharges,
      writtenOff: b.writtenOff,
      open: b.open,
      financeStatus: b.financeStatus,
      voided: b.voided,
    };
  }
  if (type.type === 'shipment_document' || type.type === 'order_document' || type.type === 'quotation_document') {
    const externalRef = typeof row.externalRef === 'string' && row.externalRef.trim() ? compact(row.externalRef, 0) : undefined;
    return externalRef !== undefined ? { ...base, externalRef } : base;
  }
  if (type.type === 'shipping_plan') {
    const extra: Record<string, unknown> = {};
    for (const key of ['code', 'customerId', 'customer', 'consignee', 'receiver', 'destination', 'targetDate', 'plannedDate', 'etd', 'shipDate', 'due', 'status', 'state', 'shipmentId', 'orderId', 'note'] as const) {
      if (typeof row[key] === 'string' && row[key].trim() || typeof row[key] === 'number' || typeof row[key] === 'boolean') extra[key] = compact(row[key], 0);
    }
    if (!extra.customer && state && typeof row.customerId === 'string' && (!actor || hasScope(actor, 'relations:read'))) {
      const customerName = index
        ? index.customersById().get(row.customerId)?.name
        : (state.customers || []).find(c => c.id === row.customerId)?.name;
      if (customerName) extra.customer = compact(customerName, 0);
    }
    if (state) {
      const linkedOrderIds = new Set<string>();
      if (typeof row.orderId === 'string' && row.orderId) linkedOrderIds.add(row.orderId);
      if (Array.isArray(row.orderIds)) for (const id of row.orderIds) if (typeof id === 'string' && id) linkedOrderIds.add(id);
      for (const list of [row.lines, row.items]) {
        if (Array.isArray(list)) for (const item of list) if (item && typeof item === 'object' && typeof item.orderId === 'string' && item.orderId) linkedOrderIds.add(item.orderId);
      }
      if (linkedOrderIds.size) {
        const ordersById = index?.ordersById();
        const orderCodes = [...linkedOrderIds]
          .map(id => (ordersById ? ordersById.get(id)?.code : (state.orders || []).find(o => o.id === id)?.code))
          .filter((v): v is string => !!v);
        if (orderCodes.length) extra.orderCodes = orderCodes.slice(0, 10).join(', ');
      }
    }
    return { ...base, ...extra };
  }
  if (!state) return base;
  if (type.type === 'customer') {
    if (actor && !hasScope(actor, 'relations:read')) return base;
    const rels = index
      ? index.relationsByCustomerId().get(row.id)
      : (state.market?.relations ?? []).filter(r => r.customerId === row.id);
    const hold = relationHoldInfo(rels);
    const safeHold = hold.frozen && hold.reason ? { ...hold, reason: summaryRedact(hold.reason) } : hold;
    return safeHold.frozen
      ? { ...base, frozen: true, holdReason: safeHold.reason, holdAt: safeHold.at, hold: safeHold }
      : { ...base, frozen: false, hold: safeHold };
  }
  if (type.type === 'supplier') {
    if (actor && !hasScope(actor, 'relations:read')) return base;
    const rels = index
      ? index.relationsBySupplierId().get(row.id)
      : (state.market?.relations ?? []).filter(r => r.supplierId === row.id);
    const hold = relationHoldInfo(rels);
    const safeHold = hold.frozen && hold.reason ? { ...hold, reason: summaryRedact(hold.reason) } : hold;
    return safeHold.frozen
      ? { ...base, frozen: true, holdReason: safeHold.reason, holdAt: safeHold.at, hold: safeHold }
      : { ...base, frozen: false, hold: safeHold };
  }
  if (type.type === 'production') {
    const fact = index ? index.productionFactsByProductionId().get(row.id) : (state.fulfillment?.productionFacts ?? []).find(f => f.productionId === row.id);
    const extra: Record<string, unknown> = {
      onHold: Boolean(fact?.hold),
      released: Boolean(fact?.release),
      completed: Boolean(fact?.completion),
      customerAccepted: Boolean(fact?.customerAcceptance),
      closed: Boolean(row.closed),
    };
    if (fact?.hold) {
      extra.holdCategory = fact.hold.category;
      extra.holdReason = compact(typeof fact.hold.reason === 'string' ? summaryRedact(fact.hold.reason) : fact.hold.reason, 0);
      extra.holdAt = fact.hold.at;
      extra.holdActor = fact.hold.actor;
    }
    if (fact?.completion) {
      extra.completedQty = fact.completion.quantity;
      extra.completedDate = fact.completion.date;
    }
    return { ...base, ...extra };
  }
  if (type.type === 'payable_bill') {
    const b = (financialReadBalance(state, 'payable_bill', row, index) as any).balance;
    if (b) return { ...base, paid: b.paid, deducted: b.deducted, ...(b.prepaymentCredit ? { prepaymentCredit: b.prepaymentCredit } : {}), ...(b.advanceCredit ? { advanceCredit: b.advanceCredit } : {}), open: b.open, balanceStatus: b.status };
  }
  if (type.type === 'supplier_payment') {
    const b = (financialReadBalance(state, 'supplier_payment', row, index) as any).balance;
    if (b) return { ...base, allocated: b.allocated, unallocated: b.unallocated };
  }
  if (type.type === 'receipt_allocation') {
    const rix = index?.receiptInvoices();
    const receiptCode = rix ? rix.receiptsById.get(row.receiptId)?.code : (state.receipts || []).find(r => r.id === row.receiptId)?.code;
    const invoiceCode = rix ? rix.invoicesById.get(row.invoiceId)?.code : (state.invoices || []).find(i => i.id === row.invoiceId)?.code;
    return { ...base, ...(receiptCode ? { receiptCode } : {}), ...(invoiceCode ? { invoiceCode } : {}) };
  }
  if (type.type === 'payment_allocation') {
    const px = index?.payables();
    const paymentCode = px ? px.paymentsById.get(row.supplierPaymentId)?.code : (state.payables?.payments || []).find(p => p.id === row.supplierPaymentId)?.code;
    const billCode = px ? px.billsById.get(row.billId)?.code : (state.payables?.bills || []).find(b => b.id === row.billId)?.code;
    return { ...base, ...(paymentCode ? { paymentCode } : {}), ...(billCode ? { billCode } : {}) };
  }
  if (type.type === 'payable_deduction') {
    const billCode = row.billCode || (index ? index.payables().billsById.get(row.billId)?.code : (state.payables?.bills || []).find(b => b.id === row.billId)?.code);
    const claimCode = row.claimCode || (index ? index.claimsById().get(row.claimId)?.code : (state.platform?.claims || []).find(c => c.id === row.claimId)?.code);
    return { ...base, ...(billCode ? { billCode } : {}), ...(claimCode ? { claimCode } : {}) };
  }
  return base;
}
function link(type: ObjectType, row: any) {
  const id = type.linkId ? type.linkId(row) : row.id;
  if (typeof id === 'string' && id) {
    return `bambook://open?${new URLSearchParams({
      view: type.view,
      id,
      ...(type.section ? { section: type.section } : {}),
      ...(type.type === 'dev_version' ? { versionId: row.id } : {}),
      ...(type.type === 'development_reference' ? { section: 'reference:' + row.id } : {}),
      ...(type.type === 'order_line' ? { orderLineId: row.id } : {}),
    })}`;
  }
  const extra = type.linkParams?.(row);
  if (!extra) return null;
  const params = Object.fromEntries(
    Object.entries(extra).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0),
  );
  if (!Object.keys(params).length) return null;
  return `bambook://open?${new URLSearchParams({
    view: type.view,
    ...(type.section ? { section: type.section } : {}),
    ...params,
  })}`;
}
function ref(type: ObjectType, row: any) { return { type: type.type, id: row.id as string, label: labelOf(type.type==='development_draft'?{id:row.id,name:row.values?.name}:row, type.type), link: link(type, row) }; }

export function agentCatalog(actor: TokenPayload) {
  return readable(actor).map(t => ({ type: t.type, label: t.label }));
}

const GENERIC_QUERY_TERMS = new Set(['业务', '全部', '所有', '列表', '清单', '汇总', '总览', '当前', '现在', '有哪些', '情况', '概览', 'all', 'list', 'overview', 'business']);
const TYPE_QUERY_ALIASES: Record<string, readonly string[]> = {
  order: ['订单', '销售订单', '单子', 'order', 'orders'],
  order_line: ['订单行', '订单条目', '明细'],
  internal_delivery: ['内部交付', '内部发料', '内部点收', '内供交付', 'internal_delivery'],
  customer: ['客户', '买家', 'customer', 'customers'],
  relation: ['关系档案', '客户冻结', '供应商冻结', '冻结', 'relation', 'relations', 'hold', 'frozen'],
  supplier: ['供应商', '工厂', '面辅料商', 'supplier', 'suppliers'],
  purchase: ['采购', '采购单', '采购合同', '委外', 'po', 'purchase', 'purchases'],
  production: ['生产', '生产单', '生产进度', '排产', 'production', 'productions'],
  development: ['开发', '开发单', '开发案', '打样', 'development', 'developments'],
  fabric_sourcing: ['面料寻样', '寻样', '找布', 'fabric', 'fabrics', 'fabric_sourcing'],
  quotation: ['报价', '报价单', 'quotation', 'quotations'],
  sample: ['样品', '样衣', '先锋样', '产前样', 'sample', 'samples'],
  shipment: ['出运', '发运', '订舱', 'shipment', 'shipments'],
  shipping_plan: ['出运计划', '船期计划', '发运计划', '排船', 'shipping_plan', 'shipping_plans'],
  packing: ['装箱', '装箱单', 'packing'],
  customs: ['报关', '报关单', 'customs'],
  qc_task: ['质检', '验货', 'qc', 'inspection'],
  qc_report: ['质检报告', '验货报告'],
  stock: ['库存', '仓存', 'stock', 'inventory'],
  stock_movement: ['库存流水', '出入库', '出库', '入库', '发料记录', '退料记录', 'stock_movement'],
  stock_transfer: ['调拨', '移库', 'transfer'],
  stock_count: ['盘点', '库存盘点'],
  invoice: ['发票', '应收', '账单', 'invoice', 'invoices'],
  receipt_record: ['收款', '回款', '到账', '客户收款'],
  receipt_allocation: ['收款核销', '回款核销', '核销'],
  payable_bill: ['应付', '应付票据', '供应商票据', 'ap'],
  payable_deduction: ['扣款', '索赔扣款', '应付扣款'],
  supplier_payment: ['付款', '供应商付款', '实付'],
  payment_allocation: ['付款分配', '付款核销'],
  opportunity: ['商机', '线索商机', 'opportunity'],
  risk: ['风险', '预警', 'risk', 'risks'],
  claim: ['售后', '客诉', '索赔', 'claim', 'claims'],
  fabric_cost_standard: ['面料核价标准', '核价标准', '工费标准', 'fabric_cost_standard'],
  fabric_cost_material: ['原料参考价', '面料原料', '纤维单价', 'fabric_cost_material'],
  fabric_cost_snapshot: ['面料核价快照', '核价快照', '核价记录', 'fabric_cost_snapshot'],
  bom: ['bom', '成本核算', '物料清单', '单耗'],
  order_expense: ['订单费用', '费用分摊', '海运费', '港杂费', 'order_expense', 'expenses'],
  customer_credit: ['贷项', '贷项通知单', '客户贷项', 'credit_note', 'customer_credit'],
  customs_classification: ['商品归类', '归类档案', 'hs编码', '税号', 'customs_classification'],
  crm_followup: ['客户跟进', '跟进记录', '催收记录', 'followup', 'followups', 'crm_followup'],
  calendar_event: ['日程', '日历', '排期提醒', 'calendar', 'calendar_event'],
  pending_review: ['审批', '待审批', '待我审批', '审核', '待审', 'review', 'reviews', 'approval', 'approvals', 'pending_review'],
  todo_task: ['待办', '待办事项', '任务清单', 'todo', 'todos', 'todo_task'],
  workspace_member: ['成员', '同事', '团队成员', '员工名单', 'member', 'members', 'workspace_member'],
  company_settings_summary: ['公司设置', '基础抬头', '公司抬头', '公司资料', '配置缺口', 'settings', 'company_settings', 'company_settings_summary'],
};
const CORE_OVERVIEW_PRIORITY = ['order', 'customer', 'purchase', 'production', 'development', 'quotation', 'shipment', 'invoice', 'supplier', 'sample', 'risk', 'claim'];

function buildColdStartHint(state: MistState, actor: TokenPayload, readableTypes: readonly ObjectType[]) {
  const readableSet = new Set(readableTypes.map(t => t.type));
  const readOnlyAgent = isAgentActor(actor) && actor.agentMode !== 'operate';
  const canWrite = (scope: PermissionScope) => !readOnlyAgent && hasScope(actor, scope);
  const canMaintainSettings = !readOnlyAgent && canMaintainCompany(actor);
  const missingBaselines: Array<{ key: string; label: string; commandPrefix?: string; recommendedCommand?: string }> = [];
  const profile = state.settings?.companyProfile;
  const hasCompanyProfile = Boolean(
    (typeof profile?.legalName === 'string' && profile.legalName.trim().length > 0)
    || (typeof profile?.englishName === 'string' && profile.englishName.trim().length > 0),
  );
  const missingCompanySettings = readableSet.size > 0 && !hasCompanyProfile;
  if (missingCompanySettings) {
    missingBaselines.push({
      key: 'company_settings',
      label: '公司基础资料与默认币种',
      ...(canMaintainSettings ? { commandPrefix: 'settings.', recommendedCommand: 'settings.update' } : {}),
    });
  }
  if (readableSet.has('customer')) {
    missingBaselines.push({
      key: 'customer',
      label: '客户档案',
      ...(canWrite('relations:write') ? { commandPrefix: 'market.', recommendedCommand: 'market.customer.create' } : {}),
    });
  }
  if (readableSet.has('supplier')) {
    missingBaselines.push({
      key: 'supplier',
      label: '供应商档案',
      ...(canWrite('suppliers:write') ? { commandPrefix: 'market.', recommendedCommand: 'market.supplier.save' } : {}),
    });
  }
  if (readableSet.has('product')) {
    missingBaselines.push({
      key: 'product',
      label: '产品档案',
      ...(canWrite('products:write') ? { commandPrefix: 'market.', recommendedCommand: 'market.product.save' } : {}),
    });
  }
  if (readableSet.has('bank_account')) {
    missingBaselines.push({
      key: 'bank_account',
      label: '公司收款与银行账户',
      ...(canWrite('vouchers:write') ? { commandPrefix: 'finance.', recommendedCommand: 'finance.account.save' } : {}),
    });
  }
  const canWriteOpening = (readableSet.has('invoice') || readableSet.has('payable_bill')) && canWrite('invoices:write');
  const recommendedPrefixes = [...new Set([
    ...missingBaselines.flatMap(item => item.commandPrefix ? [item.commandPrefix] : []),
    ...(canWriteOpening ? ['opening.'] : []),
  ])];
  const writableBaselines = missingBaselines.filter(item => Boolean(item.recommendedCommand));
  const needsAdminForCompanySettings = missingCompanySettings && !canMaintainSettings;
  const readonlyOtherBaselines = missingBaselines.filter(item => !item.recommendedCommand && item.key !== 'company_settings');
  let summary: string;
  if (missingBaselines.length || recommendedPrefixes.length) {
    const parts: string[] = ['当前公司暂无可见业务记录'];
    if (needsAdminForCompanySettings) {
      parts.push('请联系公司管理员完成公司资料与抬头初始化');
    }
    if (writableBaselines.length) {
      parts.push(
        `建议先按顺序核对或建立${writableBaselines.map(item => item.label).join('、')}，可先调用 bambook_commands 按前缀（${recommendedPrefixes.join('、')}）查询建档命令后再发起业务单据`,
      );
    } else if (recommendedPrefixes.length) {
      parts.push(
        `可先调用 bambook_commands 按前缀（${recommendedPrefixes.join('、')}）查询期初台账建档命令后再发起业务单据`,
      );
    }
    if (readonlyOtherBaselines.length) {
      parts.push(
        `${readonlyOtherBaselines.map(item => item.label).join('、')}当前仅可查看，需由对应维护岗位完成建档`,
      );
    }
    if (!recommendedPrefixes.length) {
      parts.push('如需了解业务建档或界面操作步骤，可调用 bambook_manual');
    }
    summary = `${parts.join('；')}。`;
  } else {
    summary = '当前账号视野内暂无业务记录；如需了解业务建档或界面操作步骤，可调用 bambook_manual 或联系公司管理员确认业务范围。';
  }
  return {
    emptyWorkspace: true,
    missingBaselines,
    recommendedPrefixes,
    summary,
  };
}

const QUERY_SORT_BY_FIELDS = new Set(['due', 'updatedAt', 'createdAt', 'amount', 'open'] as const);
type QuerySortBy = 'due' | 'updatedAt' | 'createdAt' | 'amount' | 'open';
type QuerySortOrder = 'asc' | 'desc';

const CLOSED_STATUS_VALUES = new Set([
  'closed', 'cancelled', 'canceled', 'void', 'voided', 'archived', 'completed', 'done',
  'paid', 'settled', 'delivered', 'shipped', 'resolved', 'rejected', 'expired', 'converted',
  'superseded', 'inactive', 'released',
  '已完成', '已关闭', '已取消', '已作废', '已归档', '已结清', '已付款', '已收款',
  '已发货', '已出运', '已解决', '已驳回', '已拒绝', '已转单', '已失效',
]);

function businessTodayDate(state: MistState): string {
  const clock = state.settings?.businessClock as { mode?: unknown; at?: unknown; date?: unknown } | undefined;
  if (clock?.mode === 'fixed' && typeof clock.at === 'string' && Number.isFinite(Date.parse(clock.at))) {
    return mistBusinessDate(clock.at);
  }
  if (typeof clock?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(clock.date)) return clock.date;
  return mistBusinessDate(new Date());
}

function extractIsoDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return match ? match[1] : null;
}

function dueDateOf(row: any): string | null {
  for (const key of ['dueDate', 'due', 'deliveryDate', 'expectedDate', 'targetDate', 'plannedDate', 'etd', 'shipDate', 'validUntil', 'nextDate', 'deadline'] as const) {
    const day = extractIsoDay(row?.[key]);
    if (day) return day;
  }
  return null;
}

function parseFiniteNumeric(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/,/g, '');
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function rowStatusCandidates(row: any, rowSummary?: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const raw of [
    row?.status,
    row?.state,
    row?.effectiveStatus,
    row?.stage,
    rowSummary?.balanceStatus,
    rowSummary?.financeStatus,
  ]) {
    if (typeof raw === 'string' && raw.trim()) out.push(raw.trim().toLowerCase());
  }
  return out;
}

function isRowOpen(state: MistState, type: ObjectType, row: any, index: ReadIndex, rowSummary?: Record<string, unknown>): boolean {
  if (row?.closed === true || row?.archived === true || row?.voided === true) return false;
  if (type.type === 'invoice') {
    const b = (financialReadBalance(state, 'invoice', row, index) as any).balance;
    if (b) return !b.voided && typeof b.open === 'number' && b.open > 0;
  }
  if (type.type === 'payable_bill') {
    const b = (financialReadBalance(state, 'payable_bill', row, index) as any).balance;
    if (b) return b.status !== 'void' && typeof b.open === 'number' && b.open > 0;
  }
  if (type.type === 'receipt_record') {
    const b = (financialReadBalance(state, 'receipt_record', row, index) as any).balance;
    if (b) return typeof b.remaining === 'number' && b.remaining > 0;
  }
  if (type.type === 'supplier_payment') {
    const b = (financialReadBalance(state, 'supplier_payment', row, index) as any).balance;
    if (b) return typeof b.unallocated === 'number' && b.unallocated > 0;
  }
  if (type.type === 'production') {
    const fact = index.productionFactsByProductionId().get(row.id);
    if (fact?.completion) return false;
  }
  const statuses = rowStatusCandidates(row, rowSummary);
  if (statuses.some(s => CLOSED_STATUS_VALUES.has(s))) return false;
  return true;
}

function isNumericSortMaskedForActor(type: ObjectType, row: any, actor?: TokenPayload, rowSummary?: Record<string, unknown>): boolean {
  if (row?.priceMasked || row?.amountMasked || rowSummary?.priceMasked) {
    return true;
  }
  if ((row?.taxMasked || rowSummary?.taxMasked) && type.type === 'rebate_claim') {
    return true;
  }
  if ((row?.costMasked || rowSummary?.costMasked) && type.type !== 'quotation') {
    return true;
  }
  if (!actor) return false;
  switch (type.type) {
    case 'purchase':
    case 'rfq':
    case 'fabric_sourcing':
    case 'stock':
    case 'stock_movement':
      return !canReadProcurementPrice(actor);
    case 'bom':
      return !canReadBomCost(actor);
    case 'product':
      return !canReadProductCost(actor);
    case 'rebate_claim':
      return !hasScope(actor, 'sensitive:tax_base');
    case 'fabric_cost_material':
      return !canReadFabricCost(actor);
    case 'pricing':
    case 'fabric_cost_snapshot':
    case 'fabric_cost_standard':
    case 'margin_floor':
      return !canReadFabricCost(actor) || !hasScope(actor, 'sensitive:profit');
    default:
      return false;
  }
}

function extractSortKey(
  state: MistState,
  type: ObjectType,
  row: any,
  sortBy: QuerySortBy,
  index: ReadIndex,
  actor?: TokenPayload,
  rowSummary?: Record<string, unknown>,
): string | number | null {
  if (sortBy === 'due') return dueDateOf(row);
  if (sortBy === 'updatedAt') {
    for (const key of ['updatedAt', 'modifiedAt', 'at', 'createdAt'] as const) {
      if (typeof row?.[key] === 'string' && row[key].trim()) return row[key].trim();
    }
    return null;
  }
  if (sortBy === 'createdAt') {
    for (const key of ['createdAt', 'orderDate', 'registeredAt', 'submittedAt', 'date', 'at'] as const) {
      if (typeof row?.[key] === 'string' && row[key].trim()) return row[key].trim();
    }
    return null;
  }
  if (sortBy === 'amount') {
    if (isNumericSortMaskedForActor(type, row, actor, rowSummary)) return null;
    for (const key of ['amount', 'total', 'totalAmount', 'grandTotal', 'value', 'price'] as const) {
      const n = parseFiniteNumeric(row?.[key]);
      if (n !== null) return n;
    }
    return null;
  }
  if (sortBy === 'open') {
    if (isNumericSortMaskedForActor(type, row, actor, rowSummary)) return null;
    if (type.type === 'invoice' || type.type === 'payable_bill' || type.type === 'receipt_record' || type.type === 'supplier_payment') {
      const b = (financialReadBalance(state, type.type, row, index) as any).balance;
      const n = parseFiniteNumeric(b?.open ?? b?.remaining ?? b?.unallocated);
      if (n !== null) return n;
    }
    const direct = parseFiniteNumeric(rowSummary?.open ?? row?.open ?? row?.remaining ?? row?.unallocated);
    return direct;
  }
  return null;
}

function parseOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  deny('INVALID_INPUT', `${field} 须为布尔值`);
}

function parseOptionalStatusFilter(value: unknown): Set<string> | undefined {
  if (value === undefined) return undefined;
  const rawList = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null;
  if (!rawList || rawList.length === 0 || rawList.length > 20) {
    deny('INVALID_INPUT', 'status 须为非空字符串或最多 20 项的字符串数组');
  }
  const out = new Set<string>();
  for (const item of rawList) {
    if (typeof item !== 'string') deny('INVALID_INPUT', 'status 须为非空字符串或字符串数组');
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 64) deny('INVALID_INPUT', 'status 每项须为 1–64 字符的非空字符串');
    out.add(trimmed.toLowerCase());
  }
  return out;
}

export function agentQuery(
  state: MistState,
  actor: TokenPayload,
  input: {
    type?: unknown;
    q?: unknown;
    status?: unknown;
    onlyOpen?: unknown;
    overdueOnly?: unknown;
    sortBy?: unknown;
    sortOrder?: unknown;
    limit?: unknown;
    offset?: unknown;
  },
  options: { excludeTypes?: readonly string[]; maxLimit?: number } = {},
) {
  if (input.q !== undefined && typeof input.q !== 'string') deny('INVALID_INPUT', 'q 须为查询文字');
  const q = typeof input.q === 'string' ? input.q.trim().toLowerCase().slice(0, 200) : '';
  const statusFilter = parseOptionalStatusFilter(input.status);
  const onlyOpen = parseOptionalBoolean(input.onlyOpen, 'onlyOpen');
  const overdueOnly = parseOptionalBoolean(input.overdueOnly, 'overdueOnly');
  let sortBy: QuerySortBy | undefined;
  if (input.sortBy !== undefined && input.sortBy !== '') {
    if (typeof input.sortBy !== 'string' || !QUERY_SORT_BY_FIELDS.has(input.sortBy as QuerySortBy)) {
      deny('INVALID_INPUT', 'sortBy 仅支持 due、updatedAt、createdAt、amount、open');
    }
    sortBy = input.sortBy as QuerySortBy;
  }
  let sortOrder: QuerySortOrder | undefined;
  if (input.sortOrder !== undefined && input.sortOrder !== '') {
    if (input.sortOrder !== 'asc' && input.sortOrder !== 'desc') {
      deny('INVALID_INPUT', 'sortOrder 仅支持 asc 或 desc');
    }
    sortOrder = input.sortOrder;
  }
  const effectiveSortOrder: QuerySortOrder = sortOrder ?? (sortBy === 'due' ? 'asc' : 'desc');
  if (input.limit !== undefined && typeof input.limit !== 'number' && typeof input.limit !== 'string') deny('INVALID_INPUT', 'limit 须为正整数');
  const limitStr = typeof input.limit === 'string' ? input.limit.trim() : undefined;
  if (limitStr !== undefined && !/^\d+$/.test(limitStr)) deny('INVALID_INPUT', 'limit 须为正整数');
  const limitRaw = input.limit === undefined ? 10 : Number(limitStr ?? input.limit);
  if (!Number.isInteger(limitRaw) || limitRaw < 1) deny('INVALID_INPUT', 'limit 须为正整数');
  const maxLimit = typeof options.maxLimit === 'number' && Number.isInteger(options.maxLimit) && options.maxLimit >= 1
    ? options.maxLimit
    : QUERY_LIMIT_MAX;
  const limit = Math.min(limitRaw, maxLimit);
  if (input.offset !== undefined && typeof input.offset !== 'number' && typeof input.offset !== 'string') deny('INVALID_INPUT', 'offset 须为非负整数');
  const offsetStr = typeof input.offset === 'string' ? input.offset.trim() : undefined;
  if (offsetStr !== undefined && !/^\d+$/.test(offsetStr)) deny('INVALID_INPUT', 'offset 须为非负整数');
  const offsetRaw = input.offset === undefined ? 0 : Number(offsetStr ?? input.offset);
  if (!Number.isSafeInteger(offsetRaw) || offsetRaw < 0) deny('INVALID_INPUT', 'offset 须为非负整数');
  if (offsetRaw > MAX_AGENT_QUERY_OFFSET) deny('INVALID_INPUT', `offset 超出最大允许上限（${MAX_AGENT_QUERY_OFFSET}）`);
  const offset = offsetRaw;
  const explicitType = input.type !== undefined && input.type !== '';
  let types = explicitType ? [typeOf(input.type, actor)] : readable(actor, options.excludeTypes);
  const rawTerms = q.split(/\s+/).filter(Boolean);
  let terms = rawTerms;
  if (explicitType) {
    const aliases = new Set(TYPE_QUERY_ALIASES[types[0].type] ?? []);
    terms = rawTerms.filter(t => !GENERIC_QUERY_TERMS.has(t) && !aliases.has(t));
  } else if (rawTerms.length) {
    const matchedTypes = new Set<string>();
    const remaining: string[] = [];
    for (const t of rawTerms) {
      if (GENERIC_QUERY_TERMS.has(t)) continue;
      const hit = Object.entries(TYPE_QUERY_ALIASES).filter(([, aliases]) => aliases.includes(t)).map(([k]) => k);
      if (hit.length) { for (const k of hit) matchedTypes.add(k); }
      else remaining.push(t);
    }
    if (matchedTypes.size) {
      const scoped = types.filter(t => matchedTypes.has(t.type));
      if (scoped.length) types = scoped;
    }
    terms = remaining;
  }
  const hasFilters = Boolean(statusFilter || onlyOpen || overdueOnly);
  const overview = !explicitType && terms.length === 0 && !hasFilters && !sortBy;
  const scanTypes = overview
    ? types.filter(t => !t.excludeFromOverview).sort((a, b) => {
        const ra = CORE_OVERVIEW_PRIORITY.indexOf(a.type), rb = CORE_OVERVIEW_PRIORITY.indexOf(b.type);
        return (ra < 0 ? 999 : ra) - (rb < 0 ? 999 : rb);
      })
    : types;
  const countsByType: Record<string, number> = {};
  const matches: Array<ReturnType<typeof ref> & { summary: Record<string, unknown> }> = [];
  const readIndex = createReadIndex(state);
  const today = overdueOnly ? businessTodayDate(state) : '';
  const rowMatches = (type: ObjectType, row: any): { ok: boolean; rowSummary?: Record<string, unknown> } => {
    let rowSummary: Record<string, unknown> | undefined;
    const ensureSummary = () => (rowSummary ??= summary(row, type, state, readIndex, actor));
    if (terms.length) {
      const s = ensureSummary();
      const hay = Object.values(s)
        .filter(v => v === null || ['string', 'number', 'boolean'].includes(typeof v))
        .map(v => (v === null ? '' : String(v)).toLowerCase())
        .join('\n');
      if (!terms.every(term => hay.includes(term))) return { ok: false };
    }
    if (statusFilter) {
      const s = type.type === 'invoice' || type.type === 'payable_bill' ? ensureSummary() : rowSummary;
      const statuses = rowStatusCandidates(row, s);
      if (!statuses.some(st => statusFilter.has(st))) return { ok: false };
    }
    if (onlyOpen) {
      const s = type.type === 'invoice' || type.type === 'payable_bill' ? ensureSummary() : rowSummary;
      if (!isRowOpen(state, type, row, readIndex, s)) return { ok: false };
    }
    if (overdueOnly) {
      const due = dueDateOf(row);
      if (!due || due >= today) return { ok: false };
      const s = type.type === 'invoice' || type.type === 'payable_bill' ? ensureSummary() : rowSummary;
      if (!isRowOpen(state, type, row, readIndex, s)) return { ok: false };
    }
    return { ok: true, rowSummary };
  };

  let total = 0, size = 0, budgetFull = false, totalApproximate = false;
  if (sortBy) {
    const collected: Array<{ type: ObjectType; row: any; rowSummary?: Record<string, unknown>; key: string | number | null; order: number }> = [];
    let seq = 0;
    for (const type of scanTypes) {
      const list = rows(state, type, actor);
      for (const row of list) {
        const matched = rowMatches(type, row);
        if (!matched.ok) continue;
        const key = extractSortKey(state, type, row, sortBy, readIndex, actor, matched.rowSummary);
        collected.push({ type, row, rowSummary: matched.rowSummary, key, order: seq++ });
      }
    }
    const dir = effectiveSortOrder === 'asc' ? 1 : -1;
    collected.sort((a, b) => {
      if (a.key === null && b.key === null) return a.order - b.order;
      if (a.key === null) return 1;
      if (b.key === null) return -1;
      let cmp = 0;
      if (typeof a.key === 'number' && typeof b.key === 'number') {
        cmp = a.key - b.key;
      } else {
        cmp = String(a.key).localeCompare(String(b.key));
      }
      return cmp !== 0 ? cmp * dir : a.order - b.order;
    });
    total = collected.length;
    for (let i = offset; i < collected.length && matches.length < limit && !budgetFull; i++) {
      const entry = collected[i];
      const result = { ...ref(entry.type, entry.row), summary: entry.rowSummary ?? summary(entry.row, entry.type, state, readIndex, actor) };
      const length = JSON.stringify(result).length + 1;
      if (size + length <= QUERY_RESULT_MAX) { matches.push(result); size += length; }
      else { budgetFull = true; }
    }
  } else {
    outer: for (const type of scanTypes) {
      const list = rows(state, type, actor);
      if (overview && list.length > 0) countsByType[type.type] = list.length;
      for (const row of list) {
        const matched = rowMatches(type, row);
        if (!matched.ok) continue;
        total++;
        if (total > offset && !budgetFull && matches.length < limit) {
          const result = { ...ref(type, row), summary: matched.rowSummary ?? summary(row, type, state, readIndex, actor) }, length = JSON.stringify(result).length + 1;
          if (size + length <= QUERY_RESULT_MAX) { matches.push(result); size += length; }
          else { budgetFull = true; }
        }
        // Once terms are present and we know truncation happened (budget full or one overflow match past offset+limit), stop scanning summaries; terms.length === 0 preserves exact totals.
        if (terms.length > 0 && (budgetFull || total > offset + matches.length)) {
          totalApproximate = true;
          break outer;
        }
      }
    }
  }
  const hasMore = total > offset + matches.length;
  return {
    results: matches,
    total,
    ...(offset > 0 ? { offset } : {}),
    ...(hasMore ? { nextOffset: offset + matches.length } : {}),
    truncated: hasMore,
    ...(totalApproximate ? { totalApproximate: true } : {}),
    readableTypes: types.map(t => t.type),
    ...(overview ? { countsByType } : {}),
    ...(overview && total === 0 ? { coldStartHint: buildColdStartHint(state, actor, types) } : {}),
  };
}

function find(state: MistState, actor: TokenPayload, typeName: unknown, id: unknown) {
  const type = typeOf(typeName, actor);
  if (typeof id !== 'string' || !id || id.length > 200) deny('INVALID_INPUT', '对象编号无效');
  const list = rows(state, type, actor);
  const exact = list.find(r => r.id === id);
  if (exact) return { type, row: exact };
  const matched = list.filter(r => r.code === id || r.sku === id || (typeof r.externalRef === 'string' && r.externalRef === id));
  if (matched.length > 1) deny('AMBIGUOUS_ID', `${type.label}编号“${id}”匹配到 ${matched.length} 条记录，请改用精确 id 读取`, 409);
  const row = matched[0];
  if (!row) deny('NOT_FOUND', `${type.label}不存在或当前账号不可见`, 404);
  return { type, row };
}

const FILE_KEY = /^(fileId|fileIds|[a-z][A-Za-z]*FileIds?)$/;
const ATTACHMENTS_MAX = 30;
type MistFileRow = NonNullable<MistState['files']>[number];
function buildFilesById(list: MistFileRow[]): Map<string, MistFileRow> {
  const files = new Map<string, MistFileRow>();
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    files.set(f.id, f);
  }
  return files;
}
function lookupFilesById(list: MistFileRow[], ids: Set<string>): Map<string, MistFileRow> {
  if (ids.size <= 4) {
    const hits = new Map<string, MistFileRow>();
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (ids.has(f.id)) hits.set(f.id, f);
    }
    return hits;
  }
  return buildFilesById(list);
}
/** 对象（含明细、确认、邮件附件等嵌套记录）引用、且当前账号可见的附件；与 bambook_file_text 同一可见范围。 */
function attachmentsOf(state: MistState, row: unknown, filesById?: Map<string, MistFileRow>, actor?: TokenPayload) {
  const ids = new Set<string>(); let nodes = 0;
  const walk = (value: any, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 6 || ++nodes > 5_000) return;
    if (Array.isArray(value)) { for (const item of value) walk(item, depth + 1); return; }
    for (const [key, v] of Object.entries(value)) {
      if (FILE_KEY.test(key)) { if (typeof v === 'string' && v) ids.add(v); else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && x) ids.add(x); }
      else if (v && typeof v === 'object') walk(v, depth + 1);
    }
  };
  walk(row, 0);
  if (!ids.size) return {};
  const list = state.files ?? [];
  if (!list.length) return {};
  const safeNameById = new Map<string, string>();
  if (actor && !hasScope(actor, 'suppliers:read')) {
    for (const po of state.fulfillment?.purchases || []) {
      for (const doc of po?.documents || []) {
        if (doc?.fileId && ids.has(doc.fileId)) {
          safeNameById.set(doc.fileId, `${(po.code || (doc as any).number || 'PO').trim()}${typeof doc.revision === 'number' && Number.isFinite(doc.revision) && doc.revision > 0 ? `-V${doc.revision}` : ''}.pdf`);
        }
      }
    }
  }
  if (actor && !hasScope(actor, 'relations:read')) {
    for (const st of state.customerStatements || []) {
      if (st?.fileId && ids.has(st.fileId)) safeNameById.set(st.fileId, st.statementNo ? `${st.statementNo}.pdf` : '已隐藏');
    }
    for (const c of state.platform?.credits || []) {
      for (const v of c?.printVersions || []) {
        if (v?.fileId && ids.has(v.fileId)) safeNameById.set(v.fileId, c.code ? `${c.code}-v${v.version}.pdf` : '已隐藏');
      }
    }
    for (const lc of state.letterOfCredits || []) {
      (lc?.fileIds || []).forEach((fid, idx) => {
        if (fid && ids.has(fid)) safeNameById.set(fid, lc.code ? `${lc.code}-${idx + 1}.pdf` : '已隐藏');
      });
    }
  }
  const files = filesById ?? lookupFilesById(list, ids);
  const attRed = actor ? createAgentTextRedactor(actor, state) : null;
  const needSharedMailMask = Boolean(actor && shouldMaskSharedMailForActor(actor));
  const sharedMailFileIds = needSharedMailMask && state.email
    ? (() => {
        const personalAccIds = new Set(
          (state.email.accounts || [])
            .filter(a => !attRed?.isAgent && a.kind === 'personal' && Boolean(a.ownerId) && a.ownerId === actor!.userId)
            .map(a => a.id),
        );
        const set = new Set<string>();
        for (const m of state.email.messages || []) {
          if (attRed?.isAgent || !m.accountId || !personalAccIds.has(m.accountId)) {
            for (const att of m.attachments || []) if (att?.fileId && ids.has(att.fileId)) set.add(att.fileId);
          }
        }
        for (const d of state.email.drafts || []) {
          if (attRed?.isAgent || !d.accountId || !personalAccIds.has(d.accountId)) {
            for (const fid of d.fileIds || []) if (fid && ids.has(fid)) set.add(fid);
          }
        }
        for (const s of state.email.sends || []) {
          if (attRed?.isAgent || !s.accountId || !personalAccIds.has(s.accountId)) {
            for (const fid of s.fileIds || []) if (fid && ids.has(fid)) set.add(fid);
          }
        }
        return set;
      })()
    : null;
  const found: Array<{ fileId: string; name: string; mimeType: string; size: number }> = [];
  for (const id of ids) {
    const f = files.get(id);
    if (!f) continue;
    let displayName = safeNameById.get(f.id) ?? f.name;
    if (!safeNameById.has(f.id) && typeof displayName === 'string' && displayName) {
      if (sharedMailFileIds?.has(f.id) && actor) {
        displayName = maskSharedMailStructuredForActor(displayName, actor, { skipGenericBankNumberMask: !attRed?.isAgent });
      }
      if (attRed?.active) {
        displayName = attRed.redact(displayName);
      }
    }
    found.push({ fileId: f.id, name: displayName, mimeType: f.mimeType, size: f.size });
  }
  return found.length > ATTACHMENTS_MAX ? { attachments: found.slice(0, ATTACHMENTS_MAX), attachmentsTotal: found.length } : found.length ? { attachments: found } : {};
}

/** Opaque command source IDs only; events stay outside the machine-readable object catalog. */
function developmentReadMetadata(state:MistState,row:any):{reopenSource:{closureId:string;expectedVersionId:string|null}|null}{
  const source=developmentReopenSource(state,row),exact=(value:unknown):value is string=>typeof value==='string'&&!!value&&value===value.trim()&&value.length<=200&&!value.startsWith('data:');
  return{reopenSource:source&&exact(source.closureId)&&(source.expectedVersionId===null||exact(source.expectedVersionId))?{closureId:source.closureId,expectedVersionId:source.expectedVersionId}:null};
}
function productionReadFact(state: MistState, productionId: string, actor?: TokenPayload) {
  const fact = (state.fulfillment?.productionFacts ?? []).find(f => f.productionId === productionId);
  if (!fact) return undefined;
  const maskSupplier = Boolean(actor && !hasScope(actor, 'suppliers:read'));
  const red = actor ? createAgentTextRedactor(actor, state) : null;
  const redactText = (raw: unknown): string => (typeof raw === 'string' && raw && red?.active ? red.redact(raw) : (typeof raw === 'string' ? raw : ''));
  const redactObjFields = (obj: any, fields: readonly string[]) => {
    if (!obj || typeof obj !== 'object' || !red?.active) return obj;
    const copy: Record<string, any> = { ...obj };
    for (const key of fields) {
      if (typeof copy[key] === 'string' && copy[key]) copy[key] = redactText(copy[key]);
    }
    return copy;
  };
  const intakes = fact.intakes?.length
    ? fact.intakes.map(it => {
        let nextIt: any = it;
        if (maskSupplier && it?.scope && typeof it.scope === 'object') {
          nextIt = {
            ...it,
            scope: {
              ...it.scope,
              ...(typeof it.scope.factory === 'string' ? { factory: '已隐藏' } : {}),
              ...('factoryId' in it.scope ? { factoryId: '' } : {}),
              ...('supplierId' in it.scope ? { supplierId: '' } : {}),
            },
          };
        }
        return red?.active ? redactObjFields(nextIt, ['note', 'reason', 'remark', 'remarks']) : nextIt;
      })
    : undefined;
  const hold = fact.hold ? redactObjFields(fact.hold, ['reason', 'note']) : undefined;
  const latestHoldResume = fact.holdLog?.length ? redactObjFields(fact.holdLog.at(-1), ['reason', 'resumeReason', 'note']) : undefined;
  const release = fact.release ? redactObjFields(fact.release, ['reason', 'note']) : undefined;
  const completion = fact.completion ? redactObjFields(fact.completion, ['reason', 'note']) : undefined;
  const customerAcceptance = fact.customerAcceptance
    ? {
        ...redactObjFields(fact.customerAcceptance, ['reason', 'note', 'basis', 'confirmer', 'organization']),
        ...(red?.hideCustomer && typeof (fact.customerAcceptance as any).customer === 'string' && (fact.customerAcceptance as any).customer ? { customer: '已隐藏' } : {}),
      }
    : undefined;
  const observations = fact.observations?.length
    ? fact.observations.map((obs: any) => {
        if (!obs || typeof obs !== 'object') return obs;
        const base = red?.active ? redactObjFields(obs, ['note', 'text', 'summary', 'reason', 'detail', 'factory']) : obs;
        if (maskSupplier && typeof base.factory === 'string' && base.factory) return { ...base, factory: '已隐藏' };
        return base;
      })
    : undefined;
  return {
    revision: fact.revision,
    onHold: Boolean(fact.hold),
    ...(hold ? { hold } : {}),
    ...(latestHoldResume ? { holdLogCount: fact.holdLog!.length, latestHoldResume } : {}),
    released: Boolean(fact.release),
    ...(release ? { release } : {}),
    completed: Boolean(fact.completion),
    ...(completion ? { completion } : {}),
    customerAccepted: Boolean(fact.customerAcceptance),
    ...(customerAcceptance ? { customerAcceptance } : {}),
    ...(fact.sizes?.length ? { sizes: fact.sizes } : {}),
    ...(intakes?.length ? { intakes } : {}),
    ...(observations?.length ? { observations } : {}),
  };
}
export function agentGet(state: MistState, actor: TokenPayload, typeName: unknown, id: unknown,context:AgentGetContext={}):ReturnType<typeof ref>&AgentCommandSources&{data:Record<string,unknown>;truncated:boolean;readHint?:string;attachments?:Array<{fileId:string;name:string;mimeType:string;size:number}>;attachmentsTotal?:number;reopenSource?:{closureId:string;expectedVersionId:string|null}|null;balance?:Record<string,unknown>;productionFact?:Record<string,unknown>;hold?:RelationHoldSummary} {
  const { type, row } = find(state, actor, typeName, id);
  const rawProductionFact = type.type === 'production' ? (state.fulfillment?.productionFacts ?? []).find(f => f.productionId === row.id) : undefined;
  const files=attachmentsOf(state, rawProductionFact ? [row, rawProductionFact] : row, undefined, actor);
  // Keep computed IDs outside data and preserve its existing source-fingerprint contract.
  // Computed identity consumes the existing record budget instead of enlarging it.
  const prodFact = type.type === 'production' ? productionReadFact(state, row.id, actor) : undefined;
  const rawPartyHold = hasScope(actor, 'relations:read')
    ? (type.type === 'customer'
        ? relationHoldInfo((state.market?.relations ?? []).filter(r => r.customerId === row.id))
        : type.type === 'supplier'
          ? relationHoldInfo((state.market?.relations ?? []).filter(r => r.supplierId === row.id))
          : undefined)
    : undefined;
  const partyHold = rawPartyHold && rawPartyHold.frozen && rawPartyHold.reason
    ? (() => {
        const red = createAgentTextRedactor(actor, state);
        return red.active ? { ...rawPartyHold, reason: red.redact(rawPartyHold.reason) } : rawPartyHold;
      })()
    : rawPartyHold;
  const existing={...(type.type==='development'?developmentReadMetadata(state,row):{}),...financialReadBalance(state,type.type,row),...(prodFact?{productionFact:prodFact}:{}),...(partyHold?{hold:partyHold}:{})};
  const commandSources=agentCommandSources(state,actor,type.type,row,context);
  const totalAttachments = files.attachmentsTotal ?? files.attachments?.length ?? 0;
  const trimHint = '超出单次读取范围；当前结果不完整，请读取关联明细或交本人核对。';
  const baseRef = ref(type, row);
  type AgentFiles = { attachments?: Array<{ fileId: string; name: string; mimeType: string; size: number }>; attachmentsTotal?: number };
  const fitsMinEnvelope = (meta: Record<string, unknown>, f: AgentFiles) =>
    JSON.stringify({ ...baseRef, ...meta, data: { id: row.id }, truncated: true, readHint: trimHint, ...f }).length <= GET_LIMIT;
  let effectiveFiles: AgentFiles = files;
  let filesTrimmed = false;
  let metadata={...existing,...commandSources},metadataIncomplete=false;
  if(!fitsMinEnvelope(metadata,effectiveFiles)){metadata={...existing,...unavailableCommandSources(commandSources)};metadataIncomplete=true;}
  if(!fitsMinEnvelope(metadata,effectiveFiles)&&effectiveFiles.attachments?.length){
    const kept=[...effectiveFiles.attachments];
    while(kept.length>0&&!fitsMinEnvelope(metadata,{attachments:kept,attachmentsTotal:totalAttachments}))kept.pop();
    effectiveFiles=kept.length>0?{attachments:kept,attachmentsTotal:totalAttachments}:{attachmentsTotal:totalAttachments};
    if(!fitsMinEnvelope(metadata,effectiveFiles))effectiveFiles={};
    filesTrimmed=true;
    metadataIncomplete=true;
  }
  const dataLimit=Math.max(0,GET_LIMIT-(JSON.stringify({...baseRef,...metadata,data:null,truncated:true,readHint:trimHint,...effectiveFiles}).length-4));
  const complete=completeDataWithinLimit(row,dataLimit);
  if(complete)return{...baseRef,...metadata,data:complete,truncated:metadataIncomplete,...(metadataIncomplete?{readHint:filesTrimmed?trimHint:'命令来源资料超出单次读取范围；当前结果不完整，请交本人核对。'}:{}),...effectiveFiles};
  const mail=['email','email_draft','email_send'].includes(type.type);
  let data = compact(row, mail ? 5 : 3) as Record<string, unknown>;
  if(mail&&typeof row.body==='string')data.body=row.body.slice(0,10_000);
  let text = JSON.stringify(data);
  if (text.length > dataLimit) {
    data = compact(row, 1) as Record<string, unknown>;
    if(type.type==='email_send'){Object.assign(data,{recipientCounts:row.recipientCounts,attemptCount:row.attemptCount,latestAttempt:compact(row.latestAttempt,3)});data.recipients=compact(row.recipients,3);}
    text = JSON.stringify(data);
  }
  if (text.length > dataLimit) { data = summary(row, type, state, undefined, actor);if(type.type==='email_send')Object.assign(data,{recipientCounts:row.recipientCounts,attemptCount:row.attemptCount,latestAttempt:compact(row.latestAttempt,3)}); }
  if(JSON.stringify(data).length>dataLimit)data=JSON.stringify({id:row.id}).length<=dataLimit?{id:row.id}:{};
  return { ...baseRef, ...metadata, data, truncated:true,readHint:trimHint,...effectiveFiles };
}

/** Report-only read. The quote and target order must both be visible in the current projection. */
export function agentGetQuotationForOrder(
  state: MistState, actor: TokenPayload, id: unknown, orderId: unknown, inputOffset: unknown,
  continuation: { workspaceId?: string; sourceHash?: unknown } = {},
) {
  const { type: quoteType, row } = find(state, actor, 'quotation', id);
  const { type: orderType, row: order } = find(state, actor, 'order', orderId);
  const quote = row as MarketQuotation;
  const offset = inputOffset === undefined ? 0 : inputOffset;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) deny('INVALID_INPUT', '条目偏移须为非负整数');
  const source = continuation.sourceHash;
  if ((offset > 0 || source !== undefined) && (typeof source !== 'string' || !/^[a-f0-9]{64}$/.test(source))) {
    deny('INVALID_INPUT', '报价续读缺少有效的来源校验值，请重读首段');
  }

  const legacy = quote.convertedOrderId === order.id && quotationLegacyConverted(quote);
  const matched = quote.lines.flatMap((line, index) => legacy || line.conversion?.orderId === order.id ? [{
    lineNumber: index + 1, quotationLineId: line.id, name: line.name, style: line.style,
    quantity: line.qty, unit: line.unit, unitPrice: line.price, quotationLineAmount: line.amount,
  }] : []);
  const data = { id: quote.id, code: quote.code, currency: quote.currency, total: quote.total, paymentTerms: quote.paymentTerms };
  const quoteRef = ref(quoteType, quote), orderRef = ref(orderType, order);
  const relation = legacy ? 'legacy_whole_quotation' : 'recorded_line_conversion';
  // Hash exactly the authorized evidence shared by the pages. Workspace-wide edits do not invalidate it.
  const sourceHash = createHash('sha256').update(JSON.stringify([
    'quotation-order-lines-v1', continuation.workspaceId, quoteRef, orderRef, data, relation, matched,
  ])).digest('hex');
  if (source !== undefined && source !== sourceHash) {
    deny('QUOTATION_LINES_SOURCE_CHANGED', '报价或订单的转单依据已变化，请重读首段', 409);
  }
  if (!matched.length) deny('NOT_FOUND', '未找到该报价与订单的转单条目', 404);
  if (offset >= matched.length) deny('INVALID_INPUT', '条目偏移超出该订单的转单范围');
  const scope = { order: orderRef, relation, matchingLineCount: matched.length, offset, sourceHash };
  const lines = [];
  const response = {
    ...quoteRef, data, truncated: true,
    readHint: '仅返回该订单的转单条目；total 是整份报价总额，本次读取不算完整报价回源。',
  };
  // Leave room for the result envelope, continuation offset, and explanation.
  let remaining = GET_LIMIT - 300 - JSON.stringify({ ...response, orderConversion: scope }).length;
  for (const item of matched.slice(offset)) {
    const size = JSON.stringify(item).length + 1;
    if (size > remaining) break;
    lines.push(item);
    remaining -= size;
  }
  if (!lines.length) deny('INVALID_INPUT', '转单条目超过单次读取范围，请打开原报价核对', 422);
  const next = offset + lines.length;
  const truncated = next < matched.length;
  return {
    ...response,
    orderConversion: { ...scope, lines, truncated, ...(truncated ? { nextOffset: next } : {}) },
  };
}

const hasOwn = Object.prototype.hasOwnProperty;
const isRefKey = (k: string) => k.endsWith('Id') || k.endsWith('Ids');
const isPlainRecord = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v);
function collectObjRefs(obj: Record<string, any>, out: Set<string>) {
  for (const k in obj) {
    if (!hasOwn.call(obj, k) || !isRefKey(k)) continue;
    const v = obj[k];
    if (typeof v === 'string') {
      if (v) out.add(v);
    } else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const x = v[i];
        if (typeof x === 'string') out.add(x);
      }
    }
  }
}
function objHasRef(obj: Record<string, any>, targetId: string): boolean {
  if (!targetId) return false;
  for (const k in obj) {
    if (!hasOwn.call(obj, k) || !isRefKey(k)) continue;
    const v = obj[k];
    if (typeof v === 'string') {
      if (v && v === targetId) return true;
    } else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        if (v[i] === targetId) return true;
      }
    }
  }
  return false;
}
// 明细行里的引用也算（如票据 lines[].purchaseId、付款申请 lines[].billId），只展开一层。
function collectRowRefs(typeName: string, r: any): Set<string> {
  const out = new Set<string>();
  collectObjRefs(r, out);
  if (isPlainRecord(r.source)) collectObjRefs(r.source, out);
  if (typeName === 'internal_delivery' && typeof r.source?.id === 'string' && r.source.id) out.add(r.source.id);
  if (typeName === 'crm_followup' && typeof r.link?.id === 'string' && r.link.id) out.add(r.link.id);
  if (r.source?.kind === 'developmentIncoming' && typeof r.source.devId === 'string') out.add(r.source.devId);
  if (typeof r.referenceTransfer?.referenceId === 'string') out.add(r.referenceTransfer.referenceId);
  if (isPlainRecord(r.materialDelivery)) collectObjRefs(r.materialDelivery, out);
  if (isPlainRecord(r.shipmentLink)) collectObjRefs(r.shipmentLink, out);
  if (isPlainRecord(r.quarantineDisposition)) collectObjRefs(r.quarantineDisposition, out);
  if (isPlainRecord(r.sampleLoan)) collectObjRefs(r.sampleLoan, out);
  for (const k in r) {
    if (!hasOwn.call(r, k)) continue;
    const value = r[k];
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (isPlainRecord(item)) collectObjRefs(item, out);
      }
    }
  }
  // The header is already covered by collectObjRefs. Collect later orders directly from converted lines.
  if (typeName === 'quotation' && Array.isArray(r.lines)) {
    for (let i = 0; i < r.lines.length; i++) {
      const orderId = r.lines[i]?.conversion?.orderId;
      if (typeof orderId === 'string' && orderId) out.add(orderId);
    }
  }
  return out;
}
export function rowReferencesId(typeName: string, r: any, targetId: string): boolean {
  if (!targetId) return false;
  if (objHasRef(r, targetId)) return true;
  if (isPlainRecord(r.source) && objHasRef(r.source, targetId)) return true;
  if (typeName === 'internal_delivery' && r.source?.id === targetId) return true;
  if (typeName === 'crm_followup' && r.link?.id === targetId) return true;
  if (r.source?.kind === 'developmentIncoming' && r.source.devId === targetId) return true;
  if (r.referenceTransfer?.referenceId === targetId) return true;
  if (isPlainRecord(r.materialDelivery) && objHasRef(r.materialDelivery, targetId)) return true;
  if (isPlainRecord(r.shipmentLink) && objHasRef(r.shipmentLink, targetId)) return true;
  if (isPlainRecord(r.quarantineDisposition) && objHasRef(r.quarantineDisposition, targetId)) return true;
  if (isPlainRecord(r.sampleLoan) && objHasRef(r.sampleLoan, targetId)) return true;
  for (const k in r) {
    if (!hasOwn.call(r, k)) continue;
    const value = r[k];
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (isPlainRecord(item) && objHasRef(item, targetId)) return true;
      }
    }
  }
  if (typeName === 'quotation' && Array.isArray(r.lines)) {
    for (let i = 0; i < r.lines.length; i++) {
      if (r.lines[i]?.conversion?.orderId === targetId) return true;
    }
  }
  return false;
}
const RELATED_DEFAULT_SKIP_TYPES = new Set(['pending_review', 'company_settings_summary']);
/** 关联对象：本对象字段直接引用的对象，以及字段引用了本对象的其它对象（均限当前可读类型）。 */
export function agentRelated(state: MistState, actor: TokenPayload, typeName: unknown, id: unknown, options: { excludeTypes?: readonly string[]; relatedType?: unknown } = {}) {
  const { type, row } = find(state, actor, typeName, id);
  const relatedType = options.relatedType === undefined ? undefined : typeOf(options.relatedType, actor);
  const candidates = readable(actor, options.excludeTypes).filter(candidate =>
    relatedType !== undefined
      ? candidate === relatedType
      : !RELATED_DEFAULT_SKIP_TYPES.has(candidate.type),
  );
  const own = collectRowRefs(type.type, row);
  const rowId = row.id;
  const results: Array<ReturnType<typeof ref> & { relation: 'references' | 'referenced_by' }> = [];
  let total = 0;
  for (const other of candidates) {
    const otherType = other.type;
    const list = rows(state, other, actor);
    for (let i = 0; i < list.length; i++) {
      const candidate = list[i];
      if (other === type && candidate.id === rowId) continue;
      const relation = own.has(candidate.id) ? 'references' : rowReferencesId(otherType, candidate, rowId) ? 'referenced_by' : null;
      if (!relation) continue;
      total++;
      if (results.length < RELATED_LIMIT) results.push({ ...ref(other, candidate), relation });
    }
  }
  return { ...ref(type, row), related: results, total, truncated: total > results.length };
}
