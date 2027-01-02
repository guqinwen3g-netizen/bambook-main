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
            if (Array.isArray(record.lines)) {
              for (const line of record.lines) {
                if (plainRecord(line) && typeof line.billId === 'string' && line.billId) add(['k:payables', 'k:bills', 'i:' + line.billId]);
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
          if (changedRecord && (trackTopPayments || trackFxLedger || trackFundingAssignments || trackPayableSubLedger || trackInvoices || trackRebateClaims || trackFinanceReversals || trackAllocations || trackCreditApplications)) {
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
