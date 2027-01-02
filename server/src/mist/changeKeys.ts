/**
 * 纯无依赖的 Mist 状态写入变更键与版本标记常量真源。
 * 供 `server/src/mist/repository.ts` 与 `server/src/platform/companySettings.ts` 共用，
 * 避免前端 `import type` 公司设置类型时把整个后端仓库依赖树拉入前端 `tsconfig.mist.json`。
 */

/** 服务端内部回执前缀：数字版本标记与私有 Agent 审计；客户端不得使用。 */
export const REVISION_MARKER_PREFIX = 'mist-revision:';
export const REVISION_MARKER_HASH = 'mist-revision-change-keys:v1';

const MAX_CHANGE_KEYS = 2000;

/** 部分集合使用自然业务键而非 id；periodCloses 故意保持整表串行安全护栏（避免跨月并发结账/反结账破坏连续月份不变量）。 */
const COLLECTION_NATURAL_KEY: Record<string, string> = {
  'k:teamScopes': 'teamId',
  'k:fulfillment/k:productionFacts': 'productionId',
  'k:fulfillment/k:shippingTerms': 'orderId',
  'k:memberGroups': 'userId',
  'k:members': 'userId',
};

export function plainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/** 零分配短路 JSON 深度等价对比：与 canonical(a) === canonical(b) 语义等价（键序无关、忽略 undefined 属性、-0 === +0）。 */
export function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqualJson(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  if (!plainRecord(a) || !plainRecord(b)) return false;
  let countA = 0;
  for (const key in a) {
    if (!Object.prototype.hasOwnProperty.call(a, key)) continue;
    const valA = a[key];
    if (valA === undefined) continue;
    countA++;
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    const valB = b[key];
    if (valB === undefined || !deepEqualJson(valA, valB)) return false;
  }
  let countB = 0;
  for (const key in b) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) continue;
    if (b[key] !== undefined) countB++;
  }
  return countA === countB;
}

function keyedById(list: unknown[], path: string[]): Map<string, unknown> | null {
  const keyField = COLLECTION_NATURAL_KEY[path.join('/')] ?? 'id';
  const map = new Map<string, unknown>();
  for (const item of list) {
    if (!plainRecord(item)) return null;
    const key = item[keyField];
    if (typeof key !== 'string' || !key || map.has(key)) return null;
    map.set(key, item);
  }
  return map;
}

/**
 * 本次命令实际写入的位置：对象逐字段下钻，带唯一 id（或自然业务键）的记录数组按记录（整条记录为最小单位）比较，
 * 未初始化可选集合按 [] 对齐 diff 以避免首写整表冲突；其余数组或值整体比较。返回 null 表示写入范围过大，无法作为安全合并依据。
 */
export function mistChangeKeys(before: unknown, after: unknown): string[][] | null {
  const out = new Map<string, string[]>();
  const add = (path: string[]) => { out.set(JSON.stringify(path), path); };
  const walk = (a: unknown, b: unknown, path: string[]) => {
    if (out.size > MAX_CHANGE_KEYS || Object.is(a, b)) return;
    const leftArr = a === undefined && Array.isArray(b) ? [] : a;
    const rightArr = b === undefined && Array.isArray(a) ? [] : b;
    if (Array.isArray(leftArr) && Array.isArray(rightArr)) {
      const left = keyedById(leftArr, path), right = keyedById(rightArr, path);
      if (left && right) {
        const pathKey = path.join('/');
        const trackBankAccountLedger = path.length === 1 && (path[0] === 'k:receipts' || path[0] === 'k:payments');
        const trackTopPayments = path.length === 1 && path[0] === 'k:payments';
        const trackFxLedger = pathKey === 'k:fxRecords';
        const trackFundingAssignments = pathKey === 'k:orderFunding/k:assignments';
        const trackPayableSubLedger = path.length === 2 && path[0] === 'k:payables' && (
          path[1] === 'k:requests' || path[1] === 'k:plans' || path[1] === 'k:payments' || path[1] === 'k:deductions' || path[1] === 'k:prepaymentMoves' || path[1] === 'k:allocations' || path[1] === 'k:bills' || path[1] === 'k:settlements' || path[1] === 'k:reversals'
        );
        const trackInvoices = pathKey === 'k:invoices';
        const trackRebateClaims = pathKey === 'k:exportRebate/k:claims';
        const trackFinanceReversals = pathKey === 'k:financeReversals';
        const trackAllocations = pathKey === 'k:allocations';
        const trackCreditApplications = pathKey === 'k:platform/k:creditApplications';
        const trackLetterOfCredits = pathKey === 'k:letterOfCredits';
        const trackShippingPlans = pathKey === 'k:fulfillment/k:shippingPlans';
        const trackShipments = pathKey === 'k:fulfillment/k:shipments';
        const trackPurchases = pathKey === 'k:fulfillment/k:purchases';
        const trackFulfillmentReceipts = pathKey === 'k:fulfillment/k:receipts';
        const trackPacking = pathKey === 'k:fulfillment/k:packing';
        const trackCustoms = pathKey === 'k:fulfillment/k:customs';
        const trackDocuments = pathKey === 'k:fulfillment/k:documents';
        const trackStock = pathKey === 'k:fulfillment/k:stock';
        const trackReturnReceipts = pathKey === 'k:fulfillment/k:returnReceipts';
        const trackReceivedRecords = pathKey === 'k:fulfillment/k:receivedRecords';
        const trackQcTasks = pathKey === 'k:fulfillment/k:qcTasks';
        const trackQcReports = pathKey === 'k:fulfillment/k:qcReports';
        const trackSamples = pathKey === 'k:fulfillment/k:samples';
        const trackSampleMovements = pathKey === 'k:fulfillment/k:sampleMovements';
        const trackProductions = pathKey === 'k:productions';
        const trackOrderLines = pathKey === 'k:orderLines';
        const trackSampleRequests = pathKey === 'k:sampleRequests';
        const trackBoms = pathKey === 'k:platform/k:boms';
        const trackPricing = pathKey === 'k:platform/k:pricing';
        const trackInvoiceDrafts = pathKey === 'k:platform/k:invoiceDrafts';
        const trackQuotations = pathKey === 'k:market/k:quotations';
        const trackStockMovements = pathKey === 'k:fulfillment/k:stockMovements';
        const trackStockTransfers = pathKey === 'k:fulfillment/k:stockTransfers';
        const trackStockCounts = pathKey === 'k:fulfillment/k:stockCounts';
        const trackInternalFabricAllocations = pathKey === 'k:internalFabricAllocations';
        const trackInternalDeliveries = pathKey === 'k:internalDeliveries';
        const trackCredits = pathKey === 'k:platform/k:credits';
        const trackClaimGoods = pathKey === 'k:platform/k:claimGoods';
        const trackOrderExpenses = pathKey === 'k:orderCosts/k:expenses';
        const trackClaims = pathKey === 'k:platform/k:claims';
        const trackOrders = pathKey === 'k:orders';
        const trackDevs = pathKey === 'k:devs';
        const trackVersions = pathKey === 'k:versions';
        const trackRounds = pathKey === 'k:rounds';
        const trackRfqs = pathKey === 'k:rfqs';
        const trackFabrics = pathKey === 'k:fabrics';
        const trackCustomerStatements = pathKey === 'k:customerStatements';
        const trackRisks = pathKey === 'k:platform/k:risks';
        const trackFabricCostSnapshots = pathKey === 'k:platform/k:fabricCostSnapshots';
        const trackOpportunities = pathKey === 'k:crm/k:opportunities';
        const trackFollowUps = pathKey === 'k:crm/k:followUps';
        const trackLeads = pathKey === 'k:market/k:leads';
        const trackLookbooks = pathKey === 'k:market/k:lookbooks';
        const trackShippingTerms = pathKey === 'k:fulfillment/k:shippingTerms';
        const trackEmailDrafts = pathKey === 'k:email/k:drafts';
        const trackEmailSends = pathKey === 'k:email/k:sends';
        const trackProductionFacts = pathKey === 'k:fulfillment/k:productionFacts';
        const trackSealUses = pathKey === 'k:sealUses';
        const trackDecisionSignatures = pathKey === 'k:decisionSignatures';
        const trackRelations = pathKey === 'k:market/k:relations';
        const trackContacts = pathKey === 'k:contacts';
        const trackEmailMessages = pathKey === 'k:email/k:messages';
        const trackFabricCostStandards = pathKey === 'k:platform/k:fabricCostStandards';
        const trackWarehouses = pathKey === 'k:fulfillment/k:warehouses';
        const trackAssistantDrafts = pathKey === 'k:platform/k:assistantDrafts';
        const emitParent = (record: unknown) => {
          if (!plainRecord(record)) return;
          if (trackTopPayments) {
            if (typeof record.reversalOf === 'string' && record.reversalOf) add(['k:payments', 'i:' + record.reversalOf]);
          } else if (trackFxLedger) {
            if (typeof record.fromAccountId === 'string' && record.fromAccountId) add(['k:bankAccounts', 'i:' + record.fromAccountId]);
            if (typeof record.toAccountId === 'string' && record.toAccountId) add(['k:bankAccounts', 'i:' + record.toAccountId]);
            if (typeof record.lockId === 'string' && record.lockId) add(['k:fxRecords', 'i:' + record.lockId]);
            if (Array.isArray(record.receipts)) {
              for (const link of record.receipts) {
                if (plainRecord(link) && typeof link.receiptId === 'string' && link.receiptId) add(['k:receipts', 'i:' + link.receiptId]);
              }
            }
          } else if (trackFundingAssignments) {
            if (typeof record.receiptId === 'string' && record.receiptId) add(['k:receipts', 'i:' + record.receiptId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
          } else if (trackPayableSubLedger) {
            if (path[1] === 'k:reversals') {
              if (typeof record.targetId === 'string' && record.targetId) {
                if (record.kind === 'payment') add(['k:payables', 'k:payments', 'i:' + record.targetId]);
                else if (record.kind === 'allocation') add(['k:payables', 'k:allocations', 'i:' + record.targetId]);
              }
              if (typeof record.parentId === 'string' && record.parentId) {
                add(['k:payables', 'k:payments', 'i:' + record.parentId]);
                add(['k:payables', 'k:bills', 'i:' + record.parentId]);
              }
            }
            if (typeof record.billId === 'string' && record.billId) add(['k:payables', 'k:bills', 'i:' + record.billId]);
            if (typeof record.settlementId === 'string' && record.settlementId) add(['k:payables', 'k:settlements', 'i:' + record.settlementId]);
            if (typeof record.planId === 'string' && record.planId) add(['k:payables', 'k:plans', 'i:' + record.planId]);
            if (typeof record.requestId === 'string' && record.requestId) add(['k:payables', 'k:requests', 'i:' + record.requestId]);
            if (typeof record.paymentId === 'string' && record.paymentId) add(['k:payables', 'k:payments', 'i:' + record.paymentId]);
            if (typeof record.supplierPaymentId === 'string' && record.supplierPaymentId) add(['k:payables', 'k:payments', 'i:' + record.supplierPaymentId]);
            if (typeof record.accountId === 'string' && record.accountId) add(['k:bankAccounts', 'i:' + record.accountId]);
            if (typeof record.purchaseId === 'string' && record.purchaseId) add(['k:fulfillment', 'k:purchases', 'i:' + record.purchaseId]);
            if (typeof record.targetPurchaseId === 'string' && record.targetPurchaseId) add(['k:fulfillment', 'k:purchases', 'i:' + record.targetPurchaseId]);
            if (Array.isArray(record.lines)) {
              for (const line of record.lines) {
                if (!plainRecord(line)) continue;
                if (typeof line.billId === 'string' && line.billId) add(['k:payables', 'k:bills', 'i:' + line.billId]);
                if (typeof line.settlementId === 'string' && line.settlementId) add(['k:payables', 'k:settlements', 'i:' + line.settlementId]);
                if (typeof line.purchaseId === 'string' && line.purchaseId) add(['k:fulfillment', 'k:purchases', 'i:' + line.purchaseId]);
              }
            }
          } else if (trackInvoices) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
          } else if (trackRebateClaims) {
            if (typeof record.customsId === 'string' && record.customsId) add(['k:fulfillment', 'k:customs', 'i:' + record.customsId]);
            if (typeof record.shipmentId === 'string' && record.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.shipmentId]);
            if (Array.isArray(record.orderIds)) {
              for (const oid of record.orderIds) {
                if (typeof oid === 'string' && oid) add(['k:orders', 'i:' + oid]);
              }
            }
            if (Array.isArray(record.lines)) {
              for (const line of record.lines) {
                if (plainRecord(line) && typeof line.billId === 'string' && line.billId) add(['k:payables', 'k:bills', 'i:' + line.billId]);
              }
            }
            if (Array.isArray(record.receipts)) {
              for (const rec of record.receipts) {
                if (plainRecord(rec) && typeof rec.receiptId === 'string' && rec.receiptId) add(['k:receipts', 'i:' + rec.receiptId]);
              }
            }
          } else if (trackFinanceReversals) {
            if (typeof record.targetId === 'string' && record.targetId) {
              if (record.kind === 'payment') add(['k:payments', 'i:' + record.targetId]);
              else if (record.kind === 'allocation') add(['k:allocations', 'i:' + record.targetId]);
            }
            if (typeof record.voucherId === 'string' && record.voucherId) add(['k:payments', 'i:' + record.voucherId]);
            if (typeof record.receiptId === 'string' && record.receiptId) add(['k:receipts', 'i:' + record.receiptId]);
            if (typeof record.invoiceId === 'string' && record.invoiceId) add(['k:invoices', 'i:' + record.invoiceId]);
            if (typeof record.paymentId === 'string' && record.paymentId) add(['k:payments', 'i:' + record.paymentId]);
            if (typeof record.allocationId === 'string' && record.allocationId) add(['k:allocations', 'i:' + record.allocationId]);
            if (typeof record.creditId === 'string' && record.creditId) add(['k:platform', 'k:credits', 'i:' + record.creditId]);
            if (typeof record.applicationId === 'string' && record.applicationId) add(['k:platform', 'k:creditApplications', 'i:' + record.applicationId]);
            if (typeof record.accountId === 'string' && record.accountId) add(['k:bankAccounts', 'i:' + record.accountId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (plainRecord(record.allocation)) {
              if (typeof record.allocation.receiptId === 'string' && record.allocation.receiptId) add(['k:receipts', 'i:' + record.allocation.receiptId]);
              if (typeof record.allocation.invoiceId === 'string' && record.allocation.invoiceId) add(['k:invoices', 'i:' + record.allocation.invoiceId]);
              if (typeof record.allocation.orderId === 'string' && record.allocation.orderId) add(['k:orders', 'i:' + record.allocation.orderId]);
            }
          } else if (trackAllocations) {
            if (typeof record.receiptId === 'string' && record.receiptId) add(['k:receipts', 'i:' + record.receiptId]);
            if (typeof record.invoiceId === 'string' && record.invoiceId) add(['k:invoices', 'i:' + record.invoiceId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
          } else if (trackCreditApplications) {
            if (typeof record.creditId === 'string' && record.creditId) add(['k:platform', 'k:credits', 'i:' + record.creditId]);
            if (typeof record.invoiceId === 'string' && record.invoiceId) add(['k:invoices', 'i:' + record.invoiceId]);
            if (typeof record.paymentId === 'string' && record.paymentId) add(['k:payments', 'i:' + record.paymentId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
          } else if (trackLetterOfCredits) {
            if (Array.isArray(record.orderIds)) {
              for (const oid of record.orderIds) {
                if (typeof oid === 'string' && oid) add(['k:orders', 'i:' + oid]);
              }
            }
            if (Array.isArray(record.presentations)) {
              for (const p of record.presentations) {
                if (!plainRecord(p)) continue;
                if (typeof p.shipmentId === 'string' && p.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + p.shipmentId]);
                if (Array.isArray(p.receiptIds)) {
                  for (const rid of p.receiptIds) {
                    if (typeof rid === 'string' && rid) add(['k:receipts', 'i:' + rid]);
                  }
                }
              }
            }
          } else if (trackShippingPlans) {
            if (Array.isArray(record.lines)) {
              for (const line of record.lines) {
                if (!plainRecord(line)) continue;
                if (typeof line.orderId === 'string' && line.orderId) add(['k:orders', 'i:' + line.orderId]);
                if (typeof line.lineId === 'string' && line.lineId) add(['k:orderLines', 'i:' + line.lineId]);
              }
            }
          } else if (trackShipments) {
            if (typeof record.shippingPlanId === 'string' && record.shippingPlanId) add(['k:fulfillment', 'k:shippingPlans', 'i:' + record.shippingPlanId]);
            if (Array.isArray(record.lines)) {
              for (const line of record.lines) {
                if (!plainRecord(line)) continue;
                if (typeof line.orderId === 'string' && line.orderId) add(['k:orders', 'i:' + line.orderId]);
                if (typeof line.lineId === 'string' && line.lineId) add(['k:orderLines', 'i:' + line.lineId]);
                if (typeof line.productionId === 'string' && line.productionId) add(['k:productions', 'i:' + line.productionId]);
                if (Array.isArray(line.sources)) {
                  for (const src of line.sources) {
                    if (plainRecord(src) && typeof src.stockId === 'string' && src.stockId) add(['k:fulfillment', 'k:stock', 'i:' + src.stockId]);
                  }
                }
              }
            }
            if (Array.isArray(record.warehouseIssues)) {
              for (const wi of record.warehouseIssues) {
                if (plainRecord(wi) && typeof wi.stockId === 'string' && wi.stockId) add(['k:fulfillment', 'k:stock', 'i:' + wi.stockId]);
              }
            }
          } else if (trackOrderExpenses) {
            if (typeof record.shipmentId === 'string' && record.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.shipmentId]);
            if (typeof record.payableBillId === 'string' && record.payableBillId) add(['k:payables', 'k:bills', 'i:' + record.payableBillId]);
            if (Array.isArray(record.shares)) {
              for (const share of record.shares) {
                if (plainRecord(share) && typeof share.orderId === 'string' && share.orderId) add(['k:orders', 'i:' + share.orderId]);
              }
            }
          } else if (trackClaims) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.invoiceId === 'string' && record.invoiceId) add(['k:invoices', 'i:' + record.invoiceId]);
            if (Array.isArray(record.dispositions)) {
              for (const disp of record.dispositions) {
                if (!plainRecord(disp)) continue;
                if (typeof disp.creditNoteId === 'string' && disp.creditNoteId) add(['k:platform', 'k:credits', 'i:' + disp.creditNoteId]);
                if (typeof disp.goodsId === 'string' && disp.goodsId) add(['k:platform', 'k:claimGoods', 'i:' + disp.goodsId]);
                if (typeof disp.replacementOrderId === 'string' && disp.replacementOrderId) add(['k:orders', 'i:' + disp.replacementOrderId]);
                if (typeof disp.sourceLineId === 'string' && disp.sourceLineId) add(['k:orderLines', 'i:' + disp.sourceLineId]);
                if (typeof disp.sourceProductionId === 'string' && disp.sourceProductionId) add(['k:productions', 'i:' + disp.sourceProductionId]);
              }
            }
            if (plainRecord(record.coordination) && Array.isArray(record.coordination.recoveries)) {
              for (const rec of record.coordination.recoveries) {
                if (!plainRecord(rec) || !Array.isArray(rec.settlements)) continue;
                for (const s of rec.settlements) {
                  if (plainRecord(s) && typeof s.receiptId === 'string' && s.receiptId) add(['k:receipts', 'i:' + s.receiptId]);
                }
              }
            }
          } else if (trackPurchases) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.rfqId === 'string' && record.rfqId) add(['k:rfqs', 'i:' + record.rfqId]);
            if (plainRecord(record.transferredTo) && typeof record.transferredTo.purchaseId === 'string' && record.transferredTo.purchaseId) {
              add(['k:fulfillment', 'k:purchases', 'i:' + record.transferredTo.purchaseId]);
            }
            if (plainRecord(record.transferredFrom) && typeof record.transferredFrom.purchaseId === 'string' && record.transferredFrom.purchaseId) {
              add(['k:fulfillment', 'k:purchases', 'i:' + record.transferredFrom.purchaseId]);
            }
            if (plainRecord(record.cancellation) && typeof record.cancellation.targetPurchaseId === 'string' && record.cancellation.targetPurchaseId) {
              add(['k:fulfillment', 'k:purchases', 'i:' + record.cancellation.targetPurchaseId]);
            }
            if (Array.isArray(record.warehouseTransfers)) {
              for (const wt of record.warehouseTransfers) {
                if (plainRecord(wt) && typeof wt.warehouseId === 'string' && wt.warehouseId) add(['k:fulfillment', 'k:warehouses', 'i:' + wt.warehouseId]);
              }
            }
          } else if (trackFulfillmentReceipts) {
            if (typeof record.purchaseId === 'string' && record.purchaseId) add(['k:fulfillment', 'k:purchases', 'i:' + record.purchaseId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (plainRecord(record.reversed) && typeof record.reversed.stockMovementId === 'string' && record.reversed.stockMovementId) {
              add(['k:fulfillment', 'k:stockMovements', 'i:' + record.reversed.stockMovementId]);
            }
            if (Array.isArray(record.postReceiptRejections)) {
              for (const rej of record.postReceiptRejections) {
                if (plainRecord(rej) && typeof rej.stockMovementId === 'string' && rej.stockMovementId) {
                  add(['k:fulfillment', 'k:stockMovements', 'i:' + rej.stockMovementId]);
                }
              }
            }
            if (plainRecord(record.materialDelivery) && typeof record.materialDelivery.allocationId === 'string' && record.materialDelivery.allocationId) {
              add(['k:internalFabricAllocations', 'i:' + record.materialDelivery.allocationId]);
            }
          } else if (trackPacking) {
            if (typeof record.shipmentId === 'string' && record.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.shipmentId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.productionId === 'string' && record.productionId) add(['k:productions', 'i:' + record.productionId]);
          } else if (trackCustoms) {
            if (typeof record.shipmentId === 'string' && record.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.shipmentId]);
          } else if (trackDocuments) {
            if (typeof record.shipmentId === 'string' && record.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.shipmentId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.invoiceId === 'string' && record.invoiceId) add(['k:invoices', 'i:' + record.invoiceId]);
            if (plainRecord(record.financeRejection) && typeof record.financeRejection.invoiceId === 'string' && record.financeRejection.invoiceId) {
              add(['k:invoices', 'i:' + record.financeRejection.invoiceId]);
            }
          } else if (trackStockMovements) {
            if (typeof record.stockId === 'string' && record.stockId) add(['k:fulfillment', 'k:stock', 'i:' + record.stockId]);
            if (typeof record.warehouseId === 'string' && record.warehouseId) add(['k:fulfillment', 'k:warehouses', 'i:' + record.warehouseId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.shipmentId === 'string' && record.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.shipmentId]);
            if (typeof record.purchaseId === 'string' && record.purchaseId) add(['k:fulfillment', 'k:purchases', 'i:' + record.purchaseId]);
            if (typeof record.countId === 'string' && record.countId) add(['k:fulfillment', 'k:stockCounts', 'i:' + record.countId]);
            if (typeof record.transferId === 'string' && record.transferId) add(['k:fulfillment', 'k:stockTransfers', 'i:' + record.transferId]);
            if (typeof record.goodsId === 'string' && record.goodsId) add(['k:platform', 'k:claimGoods', 'i:' + record.goodsId]);
            if (typeof record.issueId === 'string' && record.issueId) add(['k:fulfillment', 'k:stockMovements', 'i:' + record.issueId]);
            if (plainRecord(record.sampleLoan) && typeof record.sampleLoan.sampleId === 'string' && record.sampleLoan.sampleId) {
              add(['k:fulfillment', 'k:samples', 'i:' + record.sampleLoan.sampleId]);
            }
          } else if (trackStockTransfers) {
            if (typeof record.stockId === 'string' && record.stockId) add(['k:fulfillment', 'k:stock', 'i:' + record.stockId]);
            if (typeof record.fromWarehouseId === 'string' && record.fromWarehouseId) add(['k:fulfillment', 'k:warehouses', 'i:' + record.fromWarehouseId]);
            if (typeof record.toWarehouseId === 'string' && record.toWarehouseId) add(['k:fulfillment', 'k:warehouses', 'i:' + record.toWarehouseId]);
          } else if (trackStockCounts) {
            if (typeof record.warehouseId === 'string' && record.warehouseId) add(['k:fulfillment', 'k:warehouses', 'i:' + record.warehouseId]);
            if (Array.isArray(record.lines)) {
              for (const line of record.lines) {
                if (plainRecord(line) && typeof line.stockId === 'string' && line.stockId) add(['k:fulfillment', 'k:stock', 'i:' + line.stockId]);
              }
            }
          } else if (trackInternalFabricAllocations) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.fabricOrderId === 'string' && record.fabricOrderId) add(['k:orders', 'i:' + record.fabricOrderId]);
            if (typeof record.fabricLineId === 'string' && record.fabricLineId) add(['k:orderLines', 'i:' + record.fabricLineId]);
          } else if (trackInternalDeliveries) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.productionId === 'string' && record.productionId) add(['k:productions', 'i:' + record.productionId]);
            if (plainRecord(record.source) && typeof record.source.id === 'string' && record.source.id) {
              if (record.source.kind === 'receipt') add(['k:fulfillment', 'k:receipts', 'i:' + record.source.id]);
              else if (record.source.kind === 'stockIssue') add(['k:fulfillment', 'k:stockMovements', 'i:' + record.source.id]);
            }
          } else if (trackCredits) {
            if (typeof record.claimId === 'string' && record.claimId) add(['k:platform', 'k:claims', 'i:' + record.claimId]);
            if (typeof record.sourceInvoiceId === 'string' && record.sourceInvoiceId) add(['k:invoices', 'i:' + record.sourceInvoiceId]);
            if (Array.isArray(record.sourceVersions)) {
              for (const sv of record.sourceVersions) {
                if (!plainRecord(sv)) continue;
                if (typeof sv.orderId === 'string' && sv.orderId) add(['k:orders', 'i:' + sv.orderId]);
                if (typeof sv.invoiceId === 'string' && sv.invoiceId) add(['k:invoices', 'i:' + sv.invoiceId]);
                if (typeof sv.claimId === 'string' && sv.claimId) add(['k:platform', 'k:claims', 'i:' + sv.claimId]);
              }
            }
          } else if (trackClaimGoods) {
            if (typeof record.claimId === 'string' && record.claimId) add(['k:platform', 'k:claims', 'i:' + record.claimId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.returnReceiptId === 'string' && record.returnReceiptId) add(['k:fulfillment', 'k:returnReceipts', 'i:' + record.returnReceiptId]);
            if (plainRecord(record.source)) {
              if (typeof record.source.lineId === 'string' && record.source.lineId) add(['k:orderLines', 'i:' + record.source.lineId]);
              if (typeof record.source.shipmentId === 'string' && record.source.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.source.shipmentId]);
              if (typeof record.source.productionId === 'string' && record.source.productionId) add(['k:productions', 'i:' + record.source.productionId]);
              if (typeof record.source.invoiceId === 'string' && record.source.invoiceId) add(['k:invoices', 'i:' + record.source.invoiceId]);
              if (typeof record.source.documentId === 'string' && record.source.documentId) add(['k:fulfillment', 'k:documents', 'i:' + record.source.documentId]);
            }
          } else if (trackStock) {
            if (typeof record.warehouseId === 'string' && record.warehouseId) add(['k:fulfillment', 'k:warehouses', 'i:' + record.warehouseId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.purchaseId === 'string' && record.purchaseId) add(['k:fulfillment', 'k:purchases', 'i:' + record.purchaseId]);
            if (typeof record.receiptId === 'string' && record.receiptId) add(['k:fulfillment', 'k:receipts', 'i:' + record.receiptId]);
            if (typeof record.productionId === 'string' && record.productionId) add(['k:productions', 'i:' + record.productionId]);
            if (typeof record.ownerCustomerId === 'string' && record.ownerCustomerId) add(['k:customers', 'i:' + record.ownerCustomerId]);
          } else if (trackReturnReceipts) {
            if (typeof record.claimId === 'string' && record.claimId) add(['k:platform', 'k:claims', 'i:' + record.claimId]);
            if (typeof record.warehouseId === 'string' && record.warehouseId) add(['k:fulfillment', 'k:warehouses', 'i:' + record.warehouseId]);
            if (Array.isArray(record.goodsIds)) {
              for (const gid of record.goodsIds) {
                if (typeof gid === 'string' && gid) add(['k:platform', 'k:claimGoods', 'i:' + gid]);
              }
            }
          } else if (trackReceivedRecords) {
            if (typeof record.returnReceiptId === 'string' && record.returnReceiptId) add(['k:fulfillment', 'k:returnReceipts', 'i:' + record.returnReceiptId]);
            if (typeof record.goodsId === 'string' && record.goodsId) add(['k:platform', 'k:claimGoods', 'i:' + record.goodsId]);
            if (typeof record.stockId === 'string' && record.stockId) add(['k:fulfillment', 'k:stock', 'i:' + record.stockId]);
            if (typeof record.warehouseId === 'string' && record.warehouseId) add(['k:fulfillment', 'k:warehouses', 'i:' + record.warehouseId]);
            if (typeof record.ownerCustomerId === 'string' && record.ownerCustomerId) add(['k:customers', 'i:' + record.ownerCustomerId]);
            if (typeof record.inboundMovementId === 'string' && record.inboundMovementId) add(['k:fulfillment', 'k:stockMovements', 'i:' + record.inboundMovementId]);
            if (typeof record.holdMovementId === 'string' && record.holdMovementId) add(['k:fulfillment', 'k:stockMovements', 'i:' + record.holdMovementId]);
            if (plainRecord(record.disposal)) {
              if (typeof record.disposal.unlockMovementId === 'string' && record.disposal.unlockMovementId) add(['k:fulfillment', 'k:stockMovements', 'i:' + record.disposal.unlockMovementId]);
              if (typeof record.disposal.outboundMovementId === 'string' && record.disposal.outboundMovementId) add(['k:fulfillment', 'k:stockMovements', 'i:' + record.disposal.outboundMovementId]);
            }
            if (plainRecord(record.source)) {
              if (typeof record.source.claimId === 'string' && record.source.claimId) add(['k:platform', 'k:claims', 'i:' + record.source.claimId]);
              if (typeof record.source.orderId === 'string' && record.source.orderId) add(['k:orders', 'i:' + record.source.orderId]);
              if (typeof record.source.lineId === 'string' && record.source.lineId) add(['k:orderLines', 'i:' + record.source.lineId]);
              if (typeof record.source.shipmentId === 'string' && record.source.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.source.shipmentId]);
              if (typeof record.source.productionId === 'string' && record.source.productionId) add(['k:productions', 'i:' + record.source.productionId]);
              if (typeof record.source.invoiceId === 'string' && record.source.invoiceId) add(['k:invoices', 'i:' + record.source.invoiceId]);
              if (typeof record.source.documentId === 'string' && record.source.documentId) add(['k:fulfillment', 'k:documents', 'i:' + record.source.documentId]);
            }
          } else if (trackQcTasks) {
            if (typeof record.sampleId === 'string' && record.sampleId) add(['k:fulfillment', 'k:samples', 'i:' + record.sampleId]);
            if (plainRecord(record.incoming)) {
              if (typeof record.incoming.receiptId === 'string' && record.incoming.receiptId) add(['k:fulfillment', 'k:receipts', 'i:' + record.incoming.receiptId]);
              if (typeof record.incoming.stockId === 'string' && record.incoming.stockId) add(['k:fulfillment', 'k:stock', 'i:' + record.incoming.stockId]);
            }
            if (plainRecord(record.quarantine)) {
              if (typeof record.quarantine.returnId === 'string' && record.quarantine.returnId) add(['k:fulfillment', 'k:stockMovements', 'i:' + record.quarantine.returnId]);
              if (typeof record.quarantine.stockId === 'string' && record.quarantine.stockId) add(['k:fulfillment', 'k:stock', 'i:' + record.quarantine.stockId]);
            }
            if (plainRecord(record.source)) {
              if (typeof record.source.orderId === 'string' && record.source.orderId) add(['k:orders', 'i:' + record.source.orderId]);
              if (typeof record.source.lineId === 'string' && record.source.lineId) add(['k:orderLines', 'i:' + record.source.lineId]);
              if (typeof record.source.productionId === 'string' && record.source.productionId) add(['k:productions', 'i:' + record.source.productionId]);
              if (typeof record.source.devId === 'string' && record.source.devId) add(['k:devs', 'i:' + record.source.devId]);
              if (typeof record.source.versionId === 'string' && record.source.versionId) add(['k:versions', 'i:' + record.source.versionId]);
              if (typeof record.source.purchaseId === 'string' && record.source.purchaseId) add(['k:fulfillment', 'k:purchases', 'i:' + record.source.purchaseId]);
              if (typeof record.source.receiptId === 'string' && record.source.receiptId) add(['k:fulfillment', 'k:receipts', 'i:' + record.source.receiptId]);
              if (typeof record.source.sampleId === 'string' && record.source.sampleId) add(['k:fulfillment', 'k:samples', 'i:' + record.source.sampleId]);
            }
            if (Array.isArray(record.reportIds)) {
              for (const rid of record.reportIds) {
                if (typeof rid === 'string' && rid) add(['k:fulfillment', 'k:qcReports', 'i:' + rid]);
              }
            }
          } else if (trackQcReports) {
            if (typeof record.taskId === 'string' && record.taskId) add(['k:fulfillment', 'k:qcTasks', 'i:' + record.taskId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.productionId === 'string' && record.productionId) add(['k:productions', 'i:' + record.productionId]);
            if (typeof record.devId === 'string' && record.devId) add(['k:devs', 'i:' + record.devId]);
            if (typeof record.versionId === 'string' && record.versionId) add(['k:versions', 'i:' + record.versionId]);
          } else if (trackSamples) {
            if (typeof record.warehouseId === 'string' && record.warehouseId) add(['k:fulfillment', 'k:warehouses', 'i:' + record.warehouseId]);
            if (plainRecord(record.source)) {
              if (typeof record.source.orderId === 'string' && record.source.orderId) add(['k:orders', 'i:' + record.source.orderId]);
              if (typeof record.source.lineId === 'string' && record.source.lineId) add(['k:orderLines', 'i:' + record.source.lineId]);
              if (typeof record.source.productionId === 'string' && record.source.productionId) add(['k:productions', 'i:' + record.source.productionId]);
              if (typeof record.source.devId === 'string' && record.source.devId) add(['k:devs', 'i:' + record.source.devId]);
              if (typeof record.source.versionId === 'string' && record.source.versionId) add(['k:versions', 'i:' + record.source.versionId]);
              if (typeof record.source.sampleRequestId === 'string' && record.source.sampleRequestId) add(['k:sampleRequests', 'i:' + record.source.sampleRequestId]);
              if (typeof record.source.productId === 'string' && record.source.productId) add(['k:market', 'k:products', 'i:' + record.source.productId]);
            }
          } else if (trackSampleMovements) {
            if (typeof record.sampleId === 'string' && record.sampleId) add(['k:fulfillment', 'k:samples', 'i:' + record.sampleId]);
            if (typeof record.requestId === 'string' && record.requestId) add(['k:sampleRequests', 'i:' + record.requestId]);
            if (typeof record.sampleRequestId === 'string' && record.sampleRequestId) add(['k:sampleRequests', 'i:' + record.sampleRequestId]);
            if (typeof record.devId === 'string' && record.devId) add(['k:devs', 'i:' + record.devId]);
            if (typeof record.versionId === 'string' && record.versionId) add(['k:versions', 'i:' + record.versionId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.shipmentId === 'string' && record.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.shipmentId]);
            if (plainRecord(record.development)) {
              if (typeof record.development.devId === 'string' && record.development.devId) add(['k:devs', 'i:' + record.development.devId]);
              if (typeof record.development.versionId === 'string' && record.development.versionId) add(['k:versions', 'i:' + record.development.versionId]);
            }
            if (plainRecord(record.shipmentLink) && typeof record.shipmentLink.shipmentId === 'string' && record.shipmentLink.shipmentId) {
              add(['k:fulfillment', 'k:shipments', 'i:' + record.shipmentLink.shipmentId]);
            }
            if (plainRecord(record.fee) && typeof record.fee.expenseId === 'string' && record.fee.expenseId) {
              add(['k:orderCosts', 'k:expenses', 'i:' + record.fee.expenseId]);
            }
            if (plainRecord(record.commercialLoan)) {
              if (typeof record.commercialLoan.stockId === 'string' && record.commercialLoan.stockId) add(['k:fulfillment', 'k:stock', 'i:' + record.commercialLoan.stockId]);
              if (typeof record.commercialLoan.movementId === 'string' && record.commercialLoan.movementId) add(['k:fulfillment', 'k:stockMovements', 'i:' + record.commercialLoan.movementId]);
              if (Array.isArray(record.commercialLoan.holds)) {
                for (const hold of record.commercialLoan.holds) {
                  if (plainRecord(hold) && typeof hold.stockId === 'string' && hold.stockId) add(['k:fulfillment', 'k:stock', 'i:' + hold.stockId]);
                }
              }
            }
          } else if (trackProductions) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.sourcePurchaseId === 'string' && record.sourcePurchaseId) add(['k:fulfillment', 'k:purchases', 'i:' + record.sourcePurchaseId]);
          } else if (trackOrderLines) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.productId === 'string' && record.productId) add(['k:market', 'k:products', 'i:' + record.productId]);
            if (typeof record.devId === 'string' && record.devId) add(['k:devs', 'i:' + record.devId]);
            if (typeof record.versionId === 'string' && record.versionId) add(['k:versions', 'i:' + record.versionId]);
            if (typeof record.quotationId === 'string' && record.quotationId) add(['k:market', 'k:quotations', 'i:' + record.quotationId]);
          } else if (trackSampleRequests) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (typeof record.devId === 'string' && record.devId) add(['k:devs', 'i:' + record.devId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.productId === 'string' && record.productId) add(['k:market', 'k:products', 'i:' + record.productId]);
            if (Array.isArray(record.sampleIds)) {
              for (const sid of record.sampleIds) {
                if (typeof sid === 'string' && sid) add(['k:fulfillment', 'k:samples', 'i:' + sid]);
              }
            }
            if (Array.isArray(record.shipments)) {
              for (const sh of record.shipments) {
                if (plainRecord(sh) && typeof sh.sampleId === 'string' && sh.sampleId) add(['k:fulfillment', 'k:samples', 'i:' + sh.sampleId]);
              }
            }
          } else if (trackBoms) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.productId === 'string' && record.productId) add(['k:market', 'k:products', 'i:' + record.productId]);
            if (typeof record.devId === 'string' && record.devId) add(['k:devs', 'i:' + record.devId]);
            if (typeof record.versionId === 'string' && record.versionId) add(['k:versions', 'i:' + record.versionId]);
          } else if (trackPricing) {
            if (typeof record.quotationId === 'string' && record.quotationId) add(['k:market', 'k:quotations', 'i:' + record.quotationId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.productId === 'string' && record.productId) add(['k:market', 'k:products', 'i:' + record.productId]);
            if (typeof record.bomId === 'string' && record.bomId) add(['k:platform', 'k:boms', 'i:' + record.bomId]);
            if (typeof record.fabricCostSnapshotId === 'string' && record.fabricCostSnapshotId) add(['k:platform', 'k:fabricCostSnapshots', 'i:' + record.fabricCostSnapshotId]);
          } else if (trackInvoiceDrafts) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.shipmentId === 'string' && record.shipmentId) add(['k:fulfillment', 'k:shipments', 'i:' + record.shipmentId]);
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (typeof record.invoiceId === 'string' && record.invoiceId) add(['k:invoices', 'i:' + record.invoiceId]);
          } else if (trackQuotations) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (typeof record.opportunityId === 'string' && record.opportunityId) add(['k:crm', 'k:opportunities', 'i:' + record.opportunityId]);
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.convertedOrderId === 'string' && record.convertedOrderId) add(['k:orders', 'i:' + record.convertedOrderId]);
            if (typeof record.previousId === 'string' && record.previousId) add(['k:market', 'k:quotations', 'i:' + record.previousId]);
            if (typeof record.rootId === 'string' && record.rootId) add(['k:market', 'k:quotations', 'i:' + record.rootId]);
            if (Array.isArray(record.lines)) {
              for (const line of record.lines) {
                if (!plainRecord(line)) continue;
                if (typeof line.productId === 'string' && line.productId) add(['k:market', 'k:products', 'i:' + line.productId]);
                if (typeof line.devId === 'string' && line.devId) add(['k:devs', 'i:' + line.devId]);
                if (typeof line.sourceDevId === 'string' && line.sourceDevId) add(['k:devs', 'i:' + line.sourceDevId]);
                if (typeof line.sourceVersionId === 'string' && line.sourceVersionId) add(['k:versions', 'i:' + line.sourceVersionId]);
                if (typeof line.pricingTrialId === 'string' && line.pricingTrialId) add(['k:platform', 'k:pricing', 'i:' + line.pricingTrialId]);
              }
            }
          } else if (trackOrders) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (typeof record.quotationId === 'string' && record.quotationId) add(['k:market', 'k:quotations', 'i:' + record.quotationId]);
            if (typeof record.originOrderId === 'string' && record.originOrderId) add(['k:orders', 'i:' + record.originOrderId]);
            if (plainRecord(record.replacementSource)) {
              if (typeof record.replacementSource.sourceOrderId === 'string' && record.replacementSource.sourceOrderId) add(['k:orders', 'i:' + record.replacementSource.sourceOrderId]);
              if (typeof record.replacementSource.sourceLineId === 'string' && record.replacementSource.sourceLineId) add(['k:orderLines', 'i:' + record.replacementSource.sourceLineId]);
              if (typeof record.replacementSource.goodsId === 'string' && record.replacementSource.goodsId) add(['k:platform', 'k:claimGoods', 'i:' + record.replacementSource.goodsId]);
              if (typeof record.replacementSource.claimId === 'string' && record.replacementSource.claimId) add(['k:platform', 'k:claims', 'i:' + record.replacementSource.claimId]);
            }
          } else if (trackDevs) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (plainRecord(record.values)) {
              if (typeof record.values.sourceProductId === 'string' && record.values.sourceProductId) add(['k:market', 'k:products', 'i:' + record.values.sourceProductId]);
              if (typeof record.values.sourceDevId === 'string' && record.values.sourceDevId) add(['k:devs', 'i:' + record.values.sourceDevId]);
              if (typeof record.values.sourceVersionId === 'string' && record.values.sourceVersionId) add(['k:versions', 'i:' + record.values.sourceVersionId]);
            }
            if (plainRecord(record.billing) && Array.isArray(record.billing.invoices)) {
              for (const inv of record.billing.invoices) {
                if (plainRecord(inv) && typeof inv.invoiceId === 'string' && inv.invoiceId) add(['k:invoices', 'i:' + inv.invoiceId]);
              }
            }
          } else if (trackVersions) {
            if (typeof record.devId === 'string' && record.devId) add(['k:devs', 'i:' + record.devId]);
            if (typeof record.roundId === 'string' && record.roundId) add(['k:rounds', 'i:' + record.roundId]);
          } else if (trackRounds) {
            if (typeof record.devId === 'string' && record.devId) add(['k:devs', 'i:' + record.devId]);
          } else if (trackRfqs) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (typeof record.lineId === 'string' && record.lineId) add(['k:orderLines', 'i:' + record.lineId]);
            if (typeof record.devId === 'string' && record.devId) add(['k:devs', 'i:' + record.devId]);
            if (plainRecord(record.award) && typeof record.award.purchaseId === 'string' && record.award.purchaseId) {
              add(['k:fulfillment', 'k:purchases', 'i:' + record.award.purchaseId]);
            }
          } else if (trackFabrics) {
            if (Array.isArray(record.candidates)) {
              for (const cand of record.candidates) {
                if (!plainRecord(cand)) continue;
                if (typeof cand.supplierId === 'string' && cand.supplierId) add(['k:market', 'k:suppliers', 'i:' + cand.supplierId]);
                if (typeof cand.productId === 'string' && cand.productId) add(['k:market', 'k:products', 'i:' + cand.productId]);
              }
            }
          } else if (trackCustomerStatements) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
          } else if (trackRisks) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
            if (plainRecord(record.source) && typeof record.source.id === 'string' && record.source.id) {
              const sk = record.source.kind;
              const sid = record.source.id;
              if (sk === 'order') add(['k:orders', 'i:' + sid]);
              else if (sk === 'invoice') add(['k:invoices', 'i:' + sid]);
              else if (sk === 'customer') add(['k:customers', 'i:' + sid]);
              else if (sk === 'supplier') add(['k:market', 'k:suppliers', 'i:' + sid]);
              else if (sk === 'relation') add(['k:market', 'k:relations', 'i:' + sid]);
              else if (sk === 'production') add(['k:productions', 'i:' + sid]);
            }
          } else if (trackFabricCostSnapshots) {
            if (typeof record.standardId === 'string' && record.standardId) add(['k:platform', 'k:fabricCostStandards', 'i:' + record.standardId]);
            if (typeof record.supplierId === 'string' && record.supplierId) add(['k:market', 'k:suppliers', 'i:' + record.supplierId]);
          } else if (trackOpportunities) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (Array.isArray(record.devIds)) {
              for (const did of record.devIds) if (typeof did === 'string' && did) add(['k:devs', 'i:' + did]);
            }
            if (Array.isArray(record.quotationIds)) {
              for (const qid of record.quotationIds) if (typeof qid === 'string' && qid) add(['k:market', 'k:quotations', 'i:' + qid]);
            }
            if (Array.isArray(record.orderIds)) {
              for (const oid of record.orderIds) if (typeof oid === 'string' && oid) add(['k:orders', 'i:' + oid]);
            }
          } else if (trackFollowUps) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (plainRecord(record.link) && typeof record.link.id === 'string' && record.link.id) {
              const lk = record.link.kind;
              const lid = record.link.id;
              if (lk === 'development') add(['k:devs', 'i:' + lid]);
              else if (lk === 'quotation') add(['k:market', 'k:quotations', 'i:' + lid]);
              else if (lk === 'order') add(['k:orders', 'i:' + lid]);
              else if (lk === 'opportunity') add(['k:crm', 'k:opportunities', 'i:' + lid]);
              else if (lk === 'invoice') add(['k:invoices', 'i:' + lid]);
            }
            if (typeof record.sourceEmailId === 'string' && record.sourceEmailId) add(['k:email', 'k:messages', 'i:' + record.sourceEmailId]);
            if (typeof record.nextTaskId === 'string' && record.nextTaskId) add(['k:tasks', 'i:' + record.nextTaskId]);
          } else if (trackLeads) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (typeof record.opportunityId === 'string' && record.opportunityId) add(['k:crm', 'k:opportunities', 'i:' + record.opportunityId]);
          } else if (trackLookbooks) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (Array.isArray(record.productIds)) {
              for (const pid of record.productIds) if (typeof pid === 'string' && pid) add(['k:market', 'k:products', 'i:' + pid]);
            }
          } else if (trackShippingTerms) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
          } else if (trackEmailDrafts) {
            if (typeof record.accountId === 'string' && record.accountId) add(['k:email', 'k:accounts', 'i:' + record.accountId]);
            if (typeof record.replyToId === 'string' && record.replyToId) add(['k:email', 'k:messages', 'i:' + record.replyToId]);
          } else if (trackEmailSends) {
            if (typeof record.accountId === 'string' && record.accountId) add(['k:email', 'k:accounts', 'i:' + record.accountId]);
            if (typeof record.draftId === 'string' && record.draftId) add(['k:email', 'k:drafts', 'i:' + record.draftId]);
            if (typeof record.sentMessageId === 'string' && record.sentMessageId) add(['k:email', 'k:messages', 'i:' + record.sentMessageId]);
            if (typeof record.replyToId === 'string' && record.replyToId) add(['k:email', 'k:messages', 'i:' + record.replyToId]);
            if (typeof record.forwardOfId === 'string' && record.forwardOfId) add(['k:email', 'k:messages', 'i:' + record.forwardOfId]);
            if (typeof record.supersededById === 'string' && record.supersededById) add(['k:email', 'k:sends', 'i:' + record.supersededById]);
          } else if (trackProductionFacts) {
            if (typeof record.productionId === 'string' && record.productionId) add(['k:productions', 'i:' + record.productionId]);
          } else if (trackSealUses) {
            if (typeof record.sealId === 'string' && record.sealId) add(['k:seals', 'i:' + record.sealId]);
            if (typeof record.documentId === 'string' && record.documentId) add(['k:fulfillment', 'k:documents', 'i:' + record.documentId]);
          } else if (trackDecisionSignatures) {
            const eid = typeof record.entityId === 'string' ? record.entityId : '';
            const ctype = typeof record.commandType === 'string' ? record.commandType : '';
            if (eid) {
              if (ctype === 'order.governance.decide') {
                const oid = eid.split('#')[0];
                if (oid) add(['k:orders', 'i:' + oid]);
              } else if (ctype === 'fulfillment.procurement.decide') {
                add(['k:fulfillment', 'k:purchases', 'i:' + eid]);
              } else if (ctype === 'fulfillment.procurement.amend.decide') {
                let matchedPurchase = false;
                for (const root of [before, after]) {
                  const purchases = plainRecord(root) && plainRecord(root.fulfillment) && Array.isArray(root.fulfillment.purchases)
                    ? root.fulfillment.purchases
                    : [];
                  for (const p of purchases) {
                    if (plainRecord(p) && typeof p.id === 'string' && p.id && Array.isArray(p.amendments)
                      && p.amendments.some(am => plainRecord(am) && am.id === eid)) {
                      add(['k:fulfillment', 'k:purchases', 'i:' + p.id]);
                      matchedPurchase = true;
                    }
                  }
                }
                if (!matchedPurchase) add(['k:fulfillment', 'k:purchases']);
              } else if (ctype === 'fulfillment.stock.count.decide') {
                add(['k:fulfillment', 'k:stockCounts', 'i:' + eid]);
              } else if (ctype === 'payable.request.decide') {
                add(['k:payables', 'k:requests', 'i:' + eid]);
              } else if (ctype === 'payable.settlement.confirm') {
                add(['k:payables', 'k:settlements', 'i:' + eid]);
              } else if (ctype === 'finance.receivable.writeoff') {
                add(['k:invoices', 'i:' + eid]);
              } else if (ctype === 'rebate.claim.approve') {
                add(['k:exportRebate', 'k:claims', 'i:' + eid]);
              }
            }
          } else if (trackRelations) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
            if (typeof record.supplierId === 'string' && record.supplierId) add(['k:market', 'k:suppliers', 'i:' + record.supplierId]);
          } else if (trackContacts) {
            if (typeof record.customerId === 'string' && record.customerId) add(['k:customers', 'i:' + record.customerId]);
          } else if (trackEmailMessages) {
            if (typeof record.accountId === 'string' && record.accountId) add(['k:email', 'k:accounts', 'i:' + record.accountId]);
            if (typeof record.sendId === 'string' && record.sendId) add(['k:email', 'k:sends', 'i:' + record.sendId]);
          } else if (trackFabricCostStandards) {
            if (typeof record.supplierId === 'string' && record.supplierId) add(['k:market', 'k:suppliers', 'i:' + record.supplierId]);
          } else if (trackWarehouses) {
            if (typeof record.supplierId === 'string' && record.supplierId) add(['k:market', 'k:suppliers', 'i:' + record.supplierId]);
          } else if (trackAssistantDrafts) {
            if (typeof record.orderId === 'string' && record.orderId) add(['k:orders', 'i:' + record.orderId]);
          }
        };
        for (const id of new Set([...left.keys(), ...right.keys()])) {
          if (out.size > MAX_CHANGE_KEYS) return;
          const x = left.get(id), y = right.get(id);
          const changedRecord = x === undefined || y === undefined || !deepEqualJson(x, y);
          if (x === undefined || y === undefined) add([...path, 'i:' + id]);
          else if (path.length === 2 && path[0] === 'k:email' && path[1] === 'k:messages') walk(x, y, [...path, 'i:' + id]);
          else if (changedRecord) add([...path, 'i:' + id]);
          if (trackBankAccountLedger && changedRecord) {
            const oldAid = plainRecord(x) && typeof x.accountId === 'string' ? x.accountId : '';
            const newAid = plainRecord(y) && typeof y.accountId === 'string' ? y.accountId : '';
            if (oldAid) add(['k:bankAccounts', 'i:' + oldAid]);
            if (newAid) add(['k:bankAccounts', 'i:' + newAid]);
          }
          if (trackEmailMessages && (x === undefined || y === undefined)) {
            emitParent(x);
            emitParent(y);
          }
          if (changedRecord && (trackTopPayments || trackFxLedger || trackFundingAssignments || trackPayableSubLedger || trackInvoices || trackRebateClaims || trackFinanceReversals || trackAllocations || trackCreditApplications || trackLetterOfCredits || trackShippingPlans || trackShipments || trackPurchases || trackFulfillmentReceipts || trackPacking || trackCustoms || trackDocuments || trackStock || trackReturnReceipts || trackReceivedRecords || trackQcTasks || trackQcReports || trackSamples || trackSampleMovements || trackProductions || trackOrderLines || trackSampleRequests || trackBoms || trackPricing || trackInvoiceDrafts || trackQuotations || trackStockMovements || trackStockTransfers || trackStockCounts || trackInternalFabricAllocations || trackInternalDeliveries || trackCredits || trackClaimGoods || trackOrderExpenses || trackClaims || trackOrders || trackDevs || trackVersions || trackRounds || trackRfqs || trackFabrics || trackCustomerStatements || trackRisks || trackFabricCostSnapshots || trackOpportunities || trackFollowUps || trackLeads || trackLookbooks || trackShippingTerms || trackEmailDrafts || trackEmailSends || trackProductionFacts || trackSealUses || trackDecisionSignatures || trackRelations || trackContacts || trackFabricCostStandards || trackWarehouses || trackAssistantDrafts)) {
            emitParent(x);
            emitParent(y);
          }
        }
        return;
      }
    } else if (plainRecord(a) && plainRecord(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[key], b[key], [...path, 'k:' + key]);
      return;
    }
    if (a === undefined || b === undefined || !deepEqualJson(a, b)) add(path);
  };
  walk(before, after, []);
  out.delete(JSON.stringify(['k:reviewerIds'])); // 由最新状态重新派生，不代表业务写入。
  return out.size > MAX_CHANGE_KEYS ? null : [...out.values()];
}
