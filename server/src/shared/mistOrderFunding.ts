import { MIST_FINANCE_SCOPES } from './mistFinancePermissions';
import { lcReceiptLinkedTo, type MistLcPresentation, type MistLetterOfCredit } from './mistLetterOfCredit';
import { mistInvoiceCustomerId } from './mistOpeningBalance';
import {
  MistCommandError,
  isCreditApplicationActive,
  isRecognizedMistInvoice,
  isRecord,
  mistAllocationReceiptMinor,
  mistInvoiceBankChargeMinor,
  mistInvoiceWriteoffMinor,
  mistMoneyMinor,
  platformCreditAppliedMinor,
} from './mistWorkspacePure';
import type { MistState, MistContext, MistCommandResult } from './mistWorkspace';

export type OrderFundingAssignment = {
  id:string; receiptId:string; customerId:string; orderId:string|null; amount:number; currency:string;
  note:string; state:'active'|'released'; createdAt:string; updatedAt:string; actor:string;
  history:Array<{at:string;actor:string;orderId:string|null;amount:number;note:string;state:'active'|'released'}>;
};
export type OrderFundingState={assignments:OrderFundingAssignment[]};
export type OrderFundingCommand=
 | {type:'funding.assign';payload:{id?:string;receiptId:string;customerId:string;orderId?:string|null;amount:number;note:string}}
 | {type:'funding.release';payload:{id:string;note:string}};
type Root=MistState&{orderFunding?:OrderFundingState};
function fail(message:string,code='VALIDATION'):never{throw new MistCommandError(code,message);}
const text=(value:unknown,label:string)=>typeof value==='string'&&value.trim()&&value.length<=4000?value.trim():fail(label+'未填写或格式无效');
const cents=(value:number)=>{const result=mistMoneyMinor(value);if(result<=0)fail('归属金额必须大于零');return result;};
const active=(root:Root)=>(root.orderFunding?.assignments||[]).filter(row=>row.state==='active');
const currencyConflicts=(expected?:string,actual?:string)=>Boolean(expected&&actual&&actual!==expected);
export const createOrderFundingState=(_context?:MistContext,_root?:unknown):OrderFundingState=>({assignments:[]});
export function orderFundingCommandPermission(command:OrderFundingCommand){if(command.type==='funding.assign'||command.type==='funding.release')return MIST_FINANCE_SCOPES.reconcile;return fail('未知资金归属操作');}

export interface OrderFundingIndex {
  readonly receiptById: ReadonlyMap<string, Root['receipts'][number]>;
  readonly allReceiptIds: ReadonlySet<string>;
  readonly customerIds: ReadonlySet<string>;
  readonly orderById: ReadonlyMap<string, Root['orders'][number]>;
  readonly invoiceById: ReadonlyMap<string, Root['invoices'][number]>;
  readonly invoicesByOrder: ReadonlyMap<string, Root['invoices'][number][]>;
  readonly devCustomerById: ReadonlyMap<string, string | undefined>;
  readonly activeAssignmentsByReceipt: ReadonlyMap<string, OrderFundingAssignment[]>;
  readonly activeAssignmentsByOrder: ReadonlyMap<string, OrderFundingAssignment[]>;
  readonly allocationsByReceipt: ReadonlyMap<string, Root['allocations'][number][]>;
  readonly allocationsByOrder: ReadonlyMap<string, Root['allocations'][number][]>;
  readonly rebateReceiptsByReceipt: ReadonlyMap<string, Array<{ amount: number }>>;
  readonly claimRecoveryByReceipt: ReadonlyMap<string, Array<{ amount: number }>>;
  readonly lcLinkByReceipt: ReadonlyMap<string, { lc: MistLetterOfCredit; presentation: MistLcPresentation }>;
  readonly lcPresentationNonLcCache: Map<string, { maxNonLc: bigint; totalNonLc: bigint; totalLinkedMinor: bigint; honouredMinor: bigint }>;
  readonly receiptUseCache: Map<string, { customers: Map<string, CustomerFundingUse>; reserved: bigint }>;
  readonly orderCoveredCache: Map<string, number>;
  readonly orderCollectibleCache: Map<string, number>;
  readonly creditAppliedByInvoice: ReadonlyMap<string, bigint>;
  readonly orderNetCollectibleCache: Map<string, { grossCap: bigint; nonCash: bigint; netCap: bigint }>;
  readonly orderAllocatedCache: Map<string, bigint>;
}

/** Build a read-only linear snapshot index for batch order-funding queries over an immutable MistState. */
export function createOrderFundingIndex(root: Root): OrderFundingIndex {
  const receiptById = new Map<string, Root['receipts'][number]>();
  const allReceiptIds = new Set<string>();
  for (const row of root.receipts) {
    if (!receiptById.has(row.id)) receiptById.set(row.id, row);
    allReceiptIds.add(row.id);
  }
  for (const partial of root.partialReceipts ?? []) allReceiptIds.add(partial.id);

  const customerIds = new Set<string>();
  for (const customer of root.customers) customerIds.add(customer.id);

  const orderById = new Map<string, Root['orders'][number]>();
  for (const order of root.orders) if (!orderById.has(order.id)) orderById.set(order.id, order);

  const invoiceById = new Map<string, Root['invoices'][number]>();
  const invoicesByOrder = new Map<string, Root['invoices'][number][]>();
  const invoiceOrderIds = new Map<string, string[]>();
  for (const invoice of root.invoices) {
    if (!invoiceById.has(invoice.id)) invoiceById.set(invoice.id, invoice);
    if (invoice.orderId) {
      const orderInvoices = invoicesByOrder.get(invoice.orderId);
      if (orderInvoices) orderInvoices.push(invoice); else invoicesByOrder.set(invoice.orderId, [invoice]);
      const orderIds = invoiceOrderIds.get(invoice.id);
      if (orderIds) { if (!orderIds.includes(invoice.orderId)) orderIds.push(invoice.orderId); }
      else invoiceOrderIds.set(invoice.id, [invoice.orderId]);
    }
  }

  const devCustomerById = new Map<string, string | undefined>();
  for (const dev of root.devs ?? []) if (!devCustomerById.has(dev.id)) devCustomerById.set(dev.id, dev.customerId);

  const activeAssignmentsByReceipt = new Map<string, OrderFundingAssignment[]>();
  const activeAssignmentsByOrder = new Map<string, OrderFundingAssignment[]>();
  for (const row of root.orderFunding?.assignments || []) {
    if (row.state !== 'active') continue;
    const byReceipt = activeAssignmentsByReceipt.get(row.receiptId);
    if (byReceipt) byReceipt.push(row); else activeAssignmentsByReceipt.set(row.receiptId, [row]);
    if (row.orderId && allReceiptIds.has(row.receiptId)) {
      const byOrder = activeAssignmentsByOrder.get(row.orderId);
      if (byOrder) byOrder.push(row); else activeAssignmentsByOrder.set(row.orderId, [row]);
    }
  }

  const allocationsByReceipt = new Map<string, Root['allocations'][number][]>();
  const allocationsByOrder = new Map<string, Root['allocations'][number][]>();
  for (const allocation of root.allocations) {
    const byReceipt = allocationsByReceipt.get(allocation.receiptId);
    if (byReceipt) byReceipt.push(allocation); else allocationsByReceipt.set(allocation.receiptId, [allocation]);
    if (allReceiptIds.has(allocation.receiptId)) {
      const orderIds = invoiceOrderIds.get(allocation.invoiceId);
      if (orderIds) {
        for (const orderId of orderIds) {
          const byOrder = allocationsByOrder.get(orderId);
          if (byOrder) byOrder.push(allocation); else allocationsByOrder.set(orderId, [allocation]);
        }
      }
    }
  }

  const rebateReceiptsByReceipt = new Map<string, Array<{ amount: number }>>();
  for (const claim of root.exportRebate?.claims || []) {
    for (const row of claim.receipts || []) {
      if (row.reversed) continue;
      const list = rebateReceiptsByReceipt.get(row.receiptId);
      if (list) list.push(row); else rebateReceiptsByReceipt.set(row.receiptId, [row]);
    }
  }

  const claimRecoveryByReceipt = new Map<string, Array<{ amount: number }>>();
  for (const claim of root.platform?.claims ?? []) {
    for (const recovery of claim.coordination?.recoveries ?? []) {
      for (const settlement of recovery.settlements ?? []) {
        if (settlement.kind !== 'receipt' || settlement.reversed || !settlement.receiptId) continue;
        const list = claimRecoveryByReceipt.get(settlement.receiptId);
        if (list) list.push(settlement); else claimRecoveryByReceipt.set(settlement.receiptId, [settlement]);
      }
    }
  }

  const lcLinkByReceipt = new Map<string, { lc: MistLetterOfCredit; presentation: MistLcPresentation }>();
  for (const lc of root.letterOfCredits || []) {
    for (const presentation of lc.presentations || []) {
      if (presentation.result === 'refused') continue;
      if (lc.cancelled && presentation.result !== 'honoured') continue;
      for (const rid of presentation.receiptIds || []) {
        if (rid && !lcLinkByReceipt.has(rid)) lcLinkByReceipt.set(rid, { lc, presentation });
      }
    }
  }

  const creditAppliedByInvoice = new Map<string, bigint>();
  for (const app of root.platform?.creditApplications ?? []) {
    if (!app.invoiceId || !isCreditApplicationActive(root, app)) continue;
    creditAppliedByInvoice.set(app.invoiceId, (creditAppliedByInvoice.get(app.invoiceId) ?? BigInt(0)) + BigInt(mistMoneyMinor(app.amount)));
  }

  return {
    receiptById,
    allReceiptIds,
    customerIds,
    orderById,
    invoiceById,
    invoicesByOrder,
    devCustomerById,
    activeAssignmentsByReceipt,
    activeAssignmentsByOrder,
    allocationsByReceipt,
    allocationsByOrder,
    rebateReceiptsByReceipt,
    claimRecoveryByReceipt,
    lcLinkByReceipt,
    lcPresentationNonLcCache: new Map(),
    receiptUseCache: new Map(),
    orderCoveredCache: new Map(),
    orderCollectibleCache: new Map(),
    creditAppliedByInvoice,
    orderNetCollectibleCache: new Map(),
    orderAllocatedCache: new Map(),
  };
}

function indexedInvoiceCustomerId(
  index: OrderFundingIndex,
  invoice: Pick<Root['invoices'][number], 'orderId'> & { devId?: string; customerId?: string },
): string | undefined {
  if (invoice.customerId) return invoice.customerId;
  if (invoice.devId) return index.devCustomerById.get(invoice.devId) || undefined;
  return index.orderById.get(invoice.orderId)?.customerId;
}

function rebateReceiptUsedMinorBig(root: Root, receiptId: string): bigint {
  let sum = BigInt(0);
  for (const claim of root.exportRebate?.claims || []) {
    for (const row of claim.receipts || []) {
      if (!row.reversed && row.receiptId === receiptId) sum += BigInt(mistMoneyMinor(row.amount));
    }
  }
  return sum;
}
function claimRecoveryReceiptUsedMinorBig(root: Root, receiptId: string): bigint {
  let sum = BigInt(0);
  for (const claim of root.platform?.claims ?? []) {
    for (const recovery of claim.coordination?.recoveries ?? []) {
      for (const settlement of recovery.settlements ?? []) {
        if (settlement.kind === 'receipt' && !settlement.reversed && settlement.receiptId === receiptId) {
          sum += BigInt(mistMoneyMinor(settlement.amount));
        }
      }
    }
  }
  return sum;
}

/** Customer balances can fund that customer's invoices; order deposits cannot be spent on another order. */
function receiptFundingUse(root: Root, receipt: Root['receipts'][number], index?: OrderFundingIndex) {
  if (index) {
    const cached = index.receiptUseCache.get(receipt.id);
    if (cached) return cached;
  }
  const customers = new Map<string, CustomerFundingUse>();
  const group = (id: string) => { if (!customers.has(id)) customers.set(id, { unassigned: BigInt(0), nonOrderAllocated: BigInt(0), orders: new Map() }); return customers.get(id)!; };
  const orderBucket = (customerId: string, orderId: string) => { const customer = group(customerId); if (!customer.orders.has(orderId)) customer.orders.set(orderId, { assigned: BigInt(0), allocated: BigInt(0) }); return customer.orders.get(orderId)!; };

  const receiptAssignments = index ? (index.activeAssignmentsByReceipt.get(receipt.id) ?? []) : active(root).filter(row => row.receiptId === receipt.id);
  const receiptAllocations = index ? (index.allocationsByReceipt.get(receipt.id) ?? []) : root.allocations.filter(a => a.receiptId === receipt.id);

  let localCustomerIds: Set<string> | undefined;
  let localOrderById: Map<string, Root['orders'][number]> | undefined;
  let localInvoiceById: Map<string, Root['invoices'][number]> | undefined;
  let localDevCustomerById: Map<string, string | undefined> | undefined;
  const useLocalMaps = !index && receiptAssignments.length + receiptAllocations.length > 1;
  const hasCustomer = (id: string) => {
    if (index) return index.customerIds.has(id);
    if (useLocalMaps) {
      if (!localCustomerIds) localCustomerIds = new Set(root.customers.map(c => c.id));
      return localCustomerIds.has(id);
    }
    return root.customers.some(c => c.id === id);
  };
  const findOrder = (id?: string) => {
    if (id === undefined) return undefined;
    if (index) return index.orderById.get(id);
    if (useLocalMaps) {
      if (!localOrderById) {
        localOrderById = new Map();
        for (const o of root.orders) if (!localOrderById.has(o.id)) localOrderById.set(o.id, o);
      }
      return localOrderById.get(id);
    }
    return root.orders.find(o => o.id === id);
  };
  const findInvoice = (id: string) => {
    if (index) return index.invoiceById.get(id);
    if (useLocalMaps) {
      if (!localInvoiceById) {
        localInvoiceById = new Map();
        for (const inv of root.invoices) if (!localInvoiceById.has(inv.id)) localInvoiceById.set(inv.id, inv);
      }
      return localInvoiceById.get(id);
    }
    return root.invoices.find(i => i.id === id);
  };

  const resolveInvoiceCustomerId = (invoice: Pick<Root['invoices'][number], 'orderId'> & { devId?: string; customerId?: string }): string | undefined => {
    if (index) return indexedInvoiceCustomerId(index, invoice);
    if (!useLocalMaps) return mistInvoiceCustomerId(root, invoice);
    if (invoice.customerId) return invoice.customerId;
    if (invoice.devId) {
      if (!localDevCustomerById) {
        localDevCustomerById = new Map();
        for (const dev of root.devs ?? []) if (!localDevCustomerById.has(dev.id)) localDevCustomerById.set(dev.id, dev.customerId);
      }
      return localDevCustomerById.get(invoice.devId) || undefined;
    }
    return findOrder(invoice.orderId)?.customerId;
  };

  for (const row of receiptAssignments) {
    if (row.currency !== receipt.currency || !hasCustomer(row.customerId)) fail('资金归属客户或币种与到账来源不一致');
    const amount = BigInt(cents(row.amount));
    if (row.orderId) {
      const order = findOrder(row.orderId);
      if (!order || order.customerId !== row.customerId || order.currency !== row.currency) fail('资金归属订单、客户或币种不一致');
      orderBucket(row.customerId, row.orderId).assigned += amount;
    } else group(row.customerId).unassigned += amount;
  }
  let unattributed = BigInt(0);
  for (const allocation of receiptAllocations) {
    const invoice = findInvoice(allocation.invoiceId);
    const crossCurrency = allocation.receiptAmount !== undefined && allocation.receiptCurrency === receipt.currency;
    if (invoice && ((invoice as { devId?: string }).devId || (invoice as { sampleRequestId?: string }).sampleRequestId || (invoice as { opening?: unknown }).opening || crossCurrency)) {
      if (invoice.currency !== allocation.currency || !crossCurrency && allocation.currency !== receipt.currency) fail('核销来源或币种不一致');
      const customerId = resolveInvoiceCustomerId(invoice);
      const used = BigInt(mistAllocationReceiptMinor(allocation));
      if (customerId && hasCustomer(customerId)) group(customerId).nonOrderAllocated += used;
      else unattributed += used;
      continue;
    }
    const order = invoice ? findOrder(invoice.orderId) : undefined;
    if (!invoice || !order || invoice.currency !== receipt.currency || allocation.currency !== receipt.currency) fail('核销来源或币种不一致');
    orderBucket(order.customerId, order.id).allocated += BigInt(mistMoneyMinor(allocation.amount));
  }
  // Non-order invoices can consume that customer's generic balance, while
  // specific order earmarks and other customers' balances remain reserved.
  const rebateUsed = index
    ? (index.rebateReceiptsByReceipt.get(receipt.id) ?? []).reduce((sum, row) => sum + BigInt(mistMoneyMinor(row.amount)), BigInt(0))
    : rebateReceiptUsedMinorBig(root, receipt.id);
  const claimRecoveryUsed = index
    ? (index.claimRecoveryByReceipt.get(receipt.id) ?? []).reduce((sum, row) => sum + BigInt(mistMoneyMinor(row.amount)), BigInt(0))
    : claimRecoveryReceiptUsedMinorBig(root, receipt.id);
  let reserved = unattributed + rebateUsed + claimRecoveryUsed;
  for (const customer of customers.values()) {
    const { assigned, held } = customerFundingTotals(customer);
    reserved += assigned > held ? assigned : held;
  }
  const result = { customers, reserved };
  if (index) index.receiptUseCache.set(receipt.id, result);
  return result;
}
type CustomerFundingUse={unassigned:bigint;nonOrderAllocated:bigint;orders:Map<string,{assigned:bigint;allocated:bigint}>};
function customerFundingTotals(customer?:CustomerFundingUse){
 const orders=[...(customer?.orders.values()??[])],nonOrder=customer?.nonOrderAllocated??BigInt(0);
 return {
  assigned:(customer?.unassigned??BigInt(0))+orders.reduce((n,o)=>n+o.assigned,BigInt(0)),
  held:nonOrder+orders.reduce((n,o)=>n+(o.assigned>o.allocated?o.assigned:o.allocated),BigInt(0)),
  allocated:nonOrder+orders.reduce((n,o)=>n+o.allocated,BigInt(0)),
 };
}
function lookupLcLink(root: Root, receiptId: string, index?: OrderFundingIndex) {
  return index ? index.lcLinkByReceipt.get(receiptId) : lcReceiptLinkedTo(root, receiptId);
}

/** 统计单笔已关联 L/C 交单的到账流水中，被非本信用证订单/非订单应收/其他用途占用的金额（单位：分，BigInt 精确累加）。 */
function lcReceiptNonLcUsage(
  root: Root,
  receipt: Root['receipts'][number],
  lcCustomerId: string,
  lcOrders: ReadonlySet<string>,
  index?: OrderFundingIndex,
): { nonLcUsed: bigint; nonLcOrders: Map<string, { assigned: bigint; allocated: bigint }> } {
  const receiptAssignments = index
    ? (index.activeAssignmentsByReceipt.get(receipt.id) ?? [])
    : active(root).filter(row => row.receiptId === receipt.id);
  const receiptAllocations = index
    ? (index.allocationsByReceipt.get(receipt.id) ?? [])
    : root.allocations.filter(a => a.receiptId === receipt.id);

  let nonOrderOrForeign = BigInt(0);
  const nonLcOrders = new Map<string, { assigned: bigint; allocated: bigint }>();
  const bucket = (orderId: string) => {
    let entry = nonLcOrders.get(orderId);
    if (!entry) {
      entry = { assigned: BigInt(0), allocated: BigInt(0) };
      nonLcOrders.set(orderId, entry);
    }
    return entry;
  };

  for (const row of receiptAssignments) {
    const amount = BigInt(mistMoneyMinor(row.amount));
    if (row.customerId !== lcCustomerId) {
      nonOrderOrForeign += amount;
      continue;
    }
    if (row.orderId && !lcOrders.has(row.orderId)) {
      bucket(row.orderId).assigned += amount;
    }
  }

  for (const allocation of receiptAllocations) {
    const invoice = index
      ? index.invoiceById.get(allocation.invoiceId)
      : root.invoices.find(i => i.id === allocation.invoiceId);
    const customerId = invoice
      ? (index ? indexedInvoiceCustomerId(index, invoice) : mistInvoiceCustomerId(root, invoice))
      : undefined;
    const used = BigInt(mistAllocationReceiptMinor(allocation));
    if (customerId !== lcCustomerId) {
      nonOrderOrForeign += used;
      continue;
    }
    if (invoice?.orderId && lcOrders.has(invoice.orderId)) continue;
    if (invoice?.orderId) {
      bucket(invoice.orderId).allocated += used;
    } else {
      nonOrderOrForeign += used;
    }
  }

  const rebateUsed = index
    ? (index.rebateReceiptsByReceipt.get(receipt.id) ?? []).reduce((sum, row) => sum + BigInt(mistMoneyMinor(row.amount)), BigInt(0))
    : rebateReceiptUsedMinorBig(root, receipt.id);
  const claimRecoveryUsed = index
    ? (index.claimRecoveryByReceipt.get(receipt.id) ?? []).reduce((sum, row) => sum + BigInt(mistMoneyMinor(row.amount)), BigInt(0))
    : claimRecoveryReceiptUsedMinorBig(root, receipt.id);

  let nonLcUsed = nonOrderOrForeign + rebateUsed + claimRecoveryUsed;
  for (const entry of nonLcOrders.values()) {
    nonLcUsed += entry.assigned > entry.allocated ? entry.assigned : entry.allocated;
  }
  return { nonLcUsed, nonLcOrders };
}

/** 计算单次 L/C 交单关联的全部到账流水中，超出承付承诺额的可供非本证使用的上限与当前非本证占用（BigInt 精确累加）。 */
export function lcPresentationNonLcBudget(
  root: Root,
  lc: MistLetterOfCredit,
  presentation: MistLcPresentation,
  index?: OrderFundingIndex,
): { maxNonLc: bigint; totalNonLc: bigint; totalLinkedMinor: bigint; honouredMinor: bigint } {
  const cacheKey = `${lc.id}\0${presentation.id}`;
  if (index) {
    const cached = index.lcPresentationNonLcCache.get(cacheKey);
    if (cached) return cached;
  }
  const lcOrders = new Set(lc.orderIds);
  const honouredMinor = BigInt(mistMoneyMinor(presentation.honouredAmount ?? presentation.amount));
  let totalLinkedMinor = BigInt(0);
  let totalNonLc = BigInt(0);
  for (const rid of new Set(presentation.receiptIds || [])) {
    const receipt = index ? index.receiptById.get(rid) : root.receipts.find(r => r.id === rid);
    if (!receipt || currencyConflicts(lc.currency, receipt.currency)) continue;
    totalLinkedMinor += BigInt(mistMoneyMinor(receipt.amount));
    totalNonLc += lcReceiptNonLcUsage(root, receipt, lc.customerId, lcOrders, index).nonLcUsed;
  }
  const result = {
    maxNonLc: totalLinkedMinor > honouredMinor ? totalLinkedMinor - honouredMinor : BigInt(0),
    totalNonLc,
    totalLinkedMinor,
    honouredMinor,
  };
  if (index) index.lcPresentationNonLcCache.set(cacheKey, result);
  return result;
}

/**
 * L/C 承付专款核销校验：已关联有效信用证交单的到账禁止核销给其他客户应收，
 * 且核销给同客户非本证订单/非订单应收的金额不得侵占交单承付额度。
 */
export function lcReceiptReconciliationProblem(
  root: Root,
  receiptId: string,
  invoice: Pick<Root['invoices'][number], 'orderId'> & { devId?: string; customerId?: string },
  receiptCents?: number,
  index?: OrderFundingIndex,
): string | null {
  const link = lookupLcLink(root, receiptId, index);
  if (!link) return null;
  const { lc, presentation } = link;
  const customerId = index ? indexedInvoiceCustomerId(index, invoice) : mistInvoiceCustomerId(root, invoice);
  if (customerId !== lc.customerId) {
    return '该到账已关联信用证交单，不能核销其他客户应收';
  }
  if (invoice.orderId && lc.orderIds.includes(invoice.orderId)) return null;
  if (receiptCents === undefined) return null;
  if (!Number.isSafeInteger(receiptCents) || receiptCents < 0) {
    fail('核销金额须为非负整数分', 'VALIDATION');
  }
  const receipt = index ? index.receiptById.get(receiptId) : root.receipts.find(r => r.id === receiptId);
  if (!receipt) return null;
  const lcOrders = new Set(lc.orderIds);
  const receiptCentsBig = BigInt(receiptCents);
  const { maxNonLc, totalNonLc } = lcPresentationNonLcBudget(root, lc, presentation, index);
  let delta = receiptCentsBig;
  if (invoice.orderId) {
    const { nonLcOrders } = lcReceiptNonLcUsage(root, receipt, lc.customerId, lcOrders, index);
    const bucket = nonLcOrders.get(invoice.orderId);
    const before = bucket ? (bucket.assigned > bucket.allocated ? bucket.assigned : bucket.allocated) : BigInt(0);
    const afterAlloc = (bucket ? bucket.allocated : BigInt(0)) + receiptCentsBig;
    const after = bucket ? (bucket.assigned > afterAlloc ? bucket.assigned : afterAlloc) : receiptCentsBig;
    delta = after - before;
  }
  if (totalNonLc + delta > maxNonLc) {
    return '该到账已关联信用证交单，核销非本信用证应收金额不得侵占信用证承付额度';
  }
  return null;
}

/** Unapplied ownership in receipt currency. Named-payer fallback may use only genuinely unreserved cash. */
export function customerReceiptUnappliedMinor(root:Root,receiptId:string,customerId:string,includeUnassigned=false,index?:OrderFundingIndex):number{
 const receipt=index?index.receiptById.get(receiptId):root.receipts.find(row=>row.id===receiptId);if(!receipt||receipt.remaining<=0)return 0;
 const lcLink=lookupLcLink(root,receipt.id,index);if(lcLink&&lcLink.lc.customerId!==customerId)return 0;
 const {customers,reserved}=receiptFundingUse(root,receipt,index),amount=BigInt(mistMoneyMinor(receipt.amount));
 if(reserved>amount)fail('到账资金归属与核销不一致，不能计算客户余额','PRECONDITION');
 const {assigned,held,allocated}=customerFundingTotals(customers.get(customerId));
 const owned=(assigned>held?assigned:held)-allocated,free=includeUnassigned?amount-reserved:BigInt(0);
 const remaining=BigInt(mistMoneyMinor(receipt.remaining)),candidate=owned+free;
 const bounded=remaining<candidate?remaining:candidate;
 return bounded>BigInt(0)?Number(bounded):0;
}
/**
 * 订单可收款总上限与有效可收净上限（严格 BigInt 整数分）：
 * - grossCap：max(合同金额, 已确认同币种发票合计)；待确认、已驳回或已作废的 CI 不抬高上限。
 * - nonCash：已确认同币种发票上的非现金冲减（有效客户贷项抵扣 + 未冲回红冲更正/坏账/尾差核销 + 未冲回银行扣费），单票不超过票面金额。
 * - netCap：max(0, grossCap - nonCash)，用于拦截超额新增/调增预收归属与标记套牢预收。
 */
function orderCollectibleBreakdownBigInt(root:Root,order:Root['orders'][number],except?:string,index?:OrderFundingIndex):{grossCap:bigint;nonCash:bigint;netCap:bigint}{
 if(index&&!except){
  const cached=index.orderNetCollectibleCache.get(order.id);
  if(cached)return cached;
 }
 const contract=BigInt(mistMoneyMinor(order.amount));
 const sourceInvoices=index?(index.invoicesByOrder.get(order.id)??[]):root.invoices;
 let invoiceSum=BigInt(0);
 let nonCash=BigInt(0);
 for(const i of sourceInvoices){
  if(i.orderId!==order.id||i.id===except||i.currency!==order.currency||!isRecognizedMistInvoice(i))continue;
  const invAmount=BigInt(mistMoneyMinor(i.amount));
  invoiceSum+=invAmount;
  const credit=index?(index.creditAppliedByInvoice.get(i.id)??BigInt(0)):BigInt(platformCreditAppliedMinor(root,i.id));
  const writeoff=BigInt(mistInvoiceWriteoffMinor(i));
  const bankCharge=BigInt(mistInvoiceBankChargeMinor(i));
  const invNonCash=credit+writeoff+bankCharge;
  nonCash+=invNonCash>invAmount?invAmount:invNonCash;
 }
 const grossCap=contract>invoiceSum?contract:invoiceSum;
 const netCap=grossCap>nonCash?grossCap-nonCash:BigInt(0);
 const result={grossCap,nonCash,netCap};
 if(index&&!except)index.orderNetCollectibleCache.set(order.id,result);
 return result;
}
const MAX_SAFE_MINOR=BigInt(Number.MAX_SAFE_INTEGER);
function safeMinorNumber(value:bigint,label='金额'):number{
 if(value<BigInt(0)||value>MAX_SAFE_MINOR)fail(`${label}超出支持范围`,'VALIDATION');
 return Number(value);
}
const addBig=(map:Map<string,bigint>,key:string,value:bigint)=>map.set(key,(map.get(key)??BigInt(0))+value);
const mapBig=(map:Map<string,bigint>,key:string)=>map.get(key)??BigInt(0);
function orderCollectibleMinor(root:Root,order:Root['orders'][number],except?:string,index?:OrderFundingIndex){
 if(index&&!except){
  const cached=index.orderCollectibleCache.get(order.id);
  if(cached!==undefined)return cached;
 }
 const cap=safeMinorNumber(orderCollectibleBreakdownBigInt(root,order,except,index).grossCap,'订单可收款上限');
 if(index&&!except)index.orderCollectibleCache.set(order.id,cap);
 return cap;
}
/** 订单扣除有效客户贷项抵扣、红冲更正/坏账/尾差及银行扣费后的有效可收净上限（单位：分）。 */
export function orderNetCollectibleMinor(root:Root,orderId:string,index?:OrderFundingIndex):number{
 const order=index?index.orderById.get(orderId):root.orders.find(o=>o.id===orderId);
 if(!order)return 0;
 return safeMinorNumber(orderCollectibleBreakdownBigInt(root,order,undefined,index).netCap,'订单有效可收净上限');
}
const moneyText=(minor:number,currency:string)=>(minor/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+currency;
const moneyTextBig=(minor:bigint,currency:string)=>{
 if(minor<=BigInt(Number.MAX_SAFE_INTEGER))return moneyText(Number(minor),currency);
 const whole=minor/BigInt(100),frac=String(minor%BigInt(100)).padStart(2,'0');
 return `${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g,',')}.${frac} ${currency}`;
};
export function assertOrderFundingIntegrity(root:Root){
 const index=createOrderFundingIndex(root);
 for(const receipt of root.receipts){
  const {reserved}=receiptFundingUse(root,receipt,index);
  const receiptAmountBig=BigInt(mistMoneyMinor(receipt.amount));
  if(reserved>receiptAmountBig){fail('存在到账的归属与核销合计超出到账金额，不能重复计入，请核对资金归属记录','PRECONDITION');}
 }

 for(const row of active(root))if(!index.receiptById.has(row.receiptId))fail('归属的到账来源不存在');
 // 报错不回显他单单号与具体超额金额，避免跨单信息泄露。
 for(const order of root.orders){const covered=orderFundingCoveredMinor(root,order.id,index),contract=mistMoneyMinor(order.amount);if(covered<=contract)continue;const cap=orderCollectibleMinor(root,order,undefined,index);if(covered>cap)fail(`存在订单已归属与核销超过合同金额${cap>contract?'及已确认发票合计':''}，请先将超额部分改登为客户余额`,'PRECONDITION');}
}
/** 作废或驳回销售发票前调用：发票撤出后若本订单有效归属超过新的可收上限，须先释放或改登客户余额。 */
export function assertOrderFundingAfterInvoiceRemoval(root:Root,invoiceId:string){
 const invoice=root.invoices.find(i=>i.id===invoiceId),order=invoice?root.orders.find(o=>o.id===invoice.orderId):undefined;if(!order)return;
 const before=orderCollectibleMinor(root,order),after=orderCollectibleMinor(root,order,invoiceId);if(after>=before)return;
 const covered=mistMoneyMinor(orderFundingCoveredAmount(root,order.id));
 if(covered>after)fail(`订单 ${order.code} 已归属与核销 ${moneyText(covered,order.currency)}，作废后可收上限 ${moneyText(after,order.currency)}，请先把超出的 ${moneyText(covered-after,order.currency)} 改登为客户余额`,'PRECONDITION');
}
/** Read-only headroom for the reconciliation picker. Earmarks and allocations overlap only within their existing customer/order buckets. */
export function orderFundingReconciliationLimit(root:Root,receiptId:string,invoiceId:string,index?:OrderFundingIndex):number{
 const receipt=index?index.receiptById.get(receiptId):root.receipts.find(r=>r.id===receiptId),invoice=index?index.invoiceById.get(invoiceId):root.invoices.find(i=>i.id===invoiceId);
 if(!receipt||!invoice||receipt.currency!==invoice.currency||receipt.remaining<=0||invoice.open<=0)return 0;
 const {customers,reserved}=receiptFundingUse(root,receipt,index);
 const free=BigInt(mistMoneyMinor(receipt.amount))-reserved;
 let allowed=free;
 if((invoice as {devId?:string;opening?:unknown}).devId||(invoice as {sampleRequestId?:string}).sampleRequestId||(invoice as {opening?:unknown}).opening){
  const customerId=index?indexedInvoiceCustomerId(index,invoice):mistInvoiceCustomerId(root,invoice),customer=customerId?customers.get(customerId):undefined;
  const {assigned,held}=customerFundingTotals(customer);
  if(assigned>held)allowed+=assigned-held;
 }else{
  const order=index?index.orderById.get(invoice.orderId):root.orders.find(o=>o.id===invoice.orderId);if(!order)return 0;
  const customer=customers.get(order.customerId),bucket=customer?.orders.get(order.id);
  const assignedRoom=bucket&&bucket.assigned>bucket.allocated?bucket.assigned-bucket.allocated:BigInt(0);
  const {assigned:customerAssigned,held:customerUsed}=customerFundingTotals(customer);
  const customerFree=customerAssigned>customerUsed?customerAssigned-customerUsed:BigInt(0);
  const byReceipt=free+customerFree+assignedRoom;
  const byOrder=BigInt(orderCollectibleMinor(root,order,undefined,index)-orderFundingCoveredMinor(root,order.id,index))+assignedRoom;
  allowed=byReceipt<byOrder?byReceipt:byOrder;
 }
 const lcLink=lookupLcLink(root,receipt.id,index);
 if(lcLink){
  const {lc,presentation}=lcLink;
  const invCustomerId=index?indexedInvoiceCustomerId(index,invoice):mistInvoiceCustomerId(root,invoice);
  if(invCustomerId!==lc.customerId)return 0;
  if(!(invoice.orderId&&lc.orderIds.includes(invoice.orderId))){
   const {maxNonLc,totalNonLc}=lcPresentationNonLcBudget(root,lc,presentation,index);
   if(totalNonLc>maxNonLc)return 0;
   let lcAllowedBig=maxNonLc-totalNonLc;
   if(invoice.orderId){
    const bucket=lcReceiptNonLcUsage(root,receipt,lc.customerId,new Set(lc.orderIds),index).nonLcOrders.get(invoice.orderId);
    if(bucket&&bucket.assigned>bucket.allocated)lcAllowedBig+=bucket.assigned-bucket.allocated;
   }
   if(lcAllowedBig<allowed)allowed=lcAllowedBig;
  }
 }
 const receiptRem=BigInt(mistMoneyMinor(receipt.remaining)),invoiceOpen=BigInt(mistMoneyMinor(invoice.open));
 let finalLimit=receiptRem<invoiceOpen?receiptRem:invoiceOpen;
 if(allowed<finalLimit)finalLimit=allowed;
 return finalLimit>BigInt(0)?Number(finalLimit)/100:0;
}
/** Money already reserved for customers cannot be spent on a supplier or tax receipt. */
export function orderFundingNonCustomerReceiptLimit(root:Root,receiptId:string,index?:OrderFundingIndex){
 const receipt=index?index.receiptById.get(receiptId):root.receipts.find(row=>row.id===receiptId);if(!receipt)return 0;
 const free=BigInt(mistMoneyMinor(receipt.amount))-receiptFundingUse(root,receipt,index).reserved;
 const remaining=BigInt(mistMoneyMinor(receipt.remaining));
 const bounded=remaining<free?remaining:free;
 return bounded>BigInt(0)?Number(bounded)/100:0;
}
function orderFundingCoveredMinor(root:Root,orderId:string,index?:OrderFundingIndex):number{
 if(index){
  const cached=index.orderCoveredCache.get(orderId);
  if(cached!==undefined)return cached;
  const assignedRows=index.activeAssignmentsByOrder.get(orderId);
  const allocatedRows=index.allocationsByOrder.get(orderId);
  if(!assignedRows?.length&&!allocatedRows?.length){
   index.orderCoveredCache.set(orderId,0);
   return 0;
  }
  const assignedByReceipt=new Map<string,bigint>();
  const allocatedByReceipt=new Map<string,bigint>();
  const touchedReceipts=new Set<string>();
  const order=index.orderById.get(orderId);
  if(assignedRows){
   for(const row of assignedRows){
    if(order&&currencyConflicts(order.currency,row.currency))continue;
    touchedReceipts.add(row.receiptId);
    addBig(assignedByReceipt,row.receiptId,BigInt(mistMoneyMinor(row.amount)));
   }
  }
  if(allocatedRows){
   for(const allocation of allocatedRows){
    const invoice=index.invoiceById.get(allocation.invoiceId);
    if(order&&(currencyConflicts(order.currency,invoice?.currency)||currencyConflicts(order.currency,allocation.currency)))continue;
    touchedReceipts.add(allocation.receiptId);
    addBig(allocatedByReceipt,allocation.receiptId,BigInt(mistMoneyMinor(allocation.amount)));
   }
  }
  let covered=BigInt(0);
  for(const receiptId of touchedReceipts){
   const a=mapBig(assignedByReceipt,receiptId),b=mapBig(allocatedByReceipt,receiptId);
   covered+=a>b?a:b;
  }
  const result=safeMinorNumber(covered,'订单已归属与核销金额');
  index.orderCoveredCache.set(orderId,result);
  return result;
 }
 const receiptIds=new Set<string>();
 for(const row of root.receipts)receiptIds.add(row.id);
 for(const partial of root.partialReceipts??[])receiptIds.add(partial.id);
 if(receiptIds.size===0)return 0;
 const order=root.orders.find(o=>o.id===orderId);
 const orderInvoiceIds=new Set<string>();
 for(const invoice of root.invoices)if(invoice.orderId===orderId&&(!order||!currencyConflicts(order.currency,invoice.currency)))orderInvoiceIds.add(invoice.id);
 const assignedByReceipt=new Map<string,bigint>();
 const allocatedByReceipt=new Map<string,bigint>();
 const touchedReceipts=new Set<string>();
 for(const row of root.orderFunding?.assignments||[]){
  if(row.state==='active'&&row.orderId===orderId&&receiptIds.has(row.receiptId)&&(!order||!currencyConflicts(order.currency,row.currency))){
   touchedReceipts.add(row.receiptId);
   addBig(assignedByReceipt,row.receiptId,BigInt(mistMoneyMinor(row.amount)));
  }
 }
 if(orderInvoiceIds.size>0){
  for(const allocation of root.allocations){
   if(orderInvoiceIds.has(allocation.invoiceId)&&receiptIds.has(allocation.receiptId)&&(!order||!currencyConflicts(order.currency,allocation.currency))){
    touchedReceipts.add(allocation.receiptId);
    addBig(allocatedByReceipt,allocation.receiptId,BigInt(mistMoneyMinor(allocation.amount)));
   }
  }
 }
 let covered=BigInt(0);
 for(const receiptId of touchedReceipts){
  const a=mapBig(assignedByReceipt,receiptId),b=mapBig(allocatedByReceipt,receiptId);
  covered+=a>b?a:b;
 }
 return safeMinorNumber(covered,'订单已归属与核销金额');
}
export function orderFundingCoveredAmount(root:Root,orderId:string,index?:OrderFundingIndex){
 return orderFundingCoveredMinor(root,orderId,index)/100;
}
export function orderDepositCoverage(root:Root,orderId:string,index?:OrderFundingIndex){
 const order=index?index.orderById.get(orderId):root.orders.find(o=>o.id===orderId);if(!order)return fail('来源订单不存在','NOT_FOUND');
 const contract=(order as typeof order&{governance?:{contract?:{paymentMethod?:string;depositPercent?:number|null}}}).governance?.contract;
 const receivedMinor=orderFundingCoveredMinor(root,orderId,index),received=receivedMinor/100,percent=contract?.depositPercent;
 if(!contract?.paymentMethod)return {status:'unconfigured' as const,required:null,received,percent:null};
 if(contract.paymentMethod!=='TT')return {status:'not_required' as const,required:0,received,percent:null};
 let rateMinor:number;try{if(typeof percent!=='number'||!Number.isFinite(percent)||percent<0||percent>100)throw new Error('rate');rateMinor=mistMoneyMinor(percent);}catch{return {status:'unconfigured' as const,required:null,received,percent:null};}
 const requiredBig=(BigInt(mistMoneyMinor(order.amount))*BigInt(rateMinor)+BigInt(5000))/BigInt(10000);
 if(requiredBig>BigInt(Number.MAX_SAFE_INTEGER))fail('订单定金金额超出支持范围','VALIDATION');
 const requiredMinor=Number(requiredBig);
 return {status:receivedMinor>=requiredMinor?'covered' as const:'insufficient' as const,required:requiredMinor/100,received,percent};
}
/** Read-only coverage also works with scoped receipt summaries; writes still validate the complete ledger below. */
export function orderDepositBlocker(root:Root,orderId:string):string|undefined{
 const coverage=orderDepositCoverage(root,orderId);
 if(coverage.status==='unconfigured')return '请先明确合同付款方式及T/T定金比例，不能按未配置视为已收定金';
 if(coverage.status==='insufficient')return `订单定金尚不足：要求 ${coverage.required}，已确认归属 ${coverage.received}`;
}
export function assertOrderDepositCovered(root:Root,orderId:string){const blocker=orderDepositBlocker(root,orderId);if(blocker)fail(blocker,'PRECONDITION');assertOrderFundingIntegrity(root);return orderDepositCoverage(root,orderId);}

/** Explicit T/T cumulative order percentage; other settlement methods do not impose a cash percentage. */
export function orderShipmentPaymentCoverage(root:Root,orderId:string){
 const order=root.orders.find(o=>o.id===orderId);if(!order)return fail('来源订单不存在','NOT_FOUND');
 const contract=order.governance?.contract,receivedMinor=orderFundingCoveredMinor(root,orderId),received=receivedMinor/100;
 // The contract editor exposes this percentage only for T/T. A previous T/T
 // value must not turn L/C presentation or agreed credit into advance cash.
 if(contract&&['LC','OA','OTHER'].includes(contract.paymentMethod))return {status:'not_required' as const,required:0,received,percent:null,shortage:0};
 const percent=contract?.preShipmentPercent;
 if(typeof percent!=='number'||!Number.isFinite(percent)||percent<0||percent>100)return {status:'unconfigured' as const,required:null,received,percent:null,shortage:null};
 let rate:number;try{rate=mistMoneyMinor(percent);}catch{return {status:'unconfigured' as const,required:null,received,percent:null,shortage:null};}
 const requiredBig=(BigInt(mistMoneyMinor(order.amount))*BigInt(rate)+BigInt(5000))/BigInt(10000);
 if(requiredBig>BigInt(Number.MAX_SAFE_INTEGER))fail('订单出运前收款金额超出支持范围','VALIDATION');
 const requiredMinor=Number(requiredBig);
 const shortageMinor=Math.max(0,requiredMinor-receivedMinor);
 return {status:shortageMinor?'insufficient' as const:'covered' as const,required:requiredMinor/100,received,percent,shortage:shortageMinor/100};
}
export function orderShipmentPaymentBlocker(root:Root,orderId:string):string|undefined{
 const order=root.orders.find(o=>o.id===orderId);if(!order)return '来源订单不存在';
 const coverage=orderShipmentPaymentCoverage(root,orderId);
 if(coverage.status==='unconfigured')return `${order.code}：请确认合同出运前累计收款比例`;
 if(coverage.status==='insufficient')return `${order.code}：出运前收款不足，尚差 ${coverage.shortage!.toFixed(2)} ${order.currency}`;
}
export function assertOrderShipmentPaymentCovered(root:Root,orderId:string){
 const blocker=orderShipmentPaymentBlocker(root,orderId);if(blocker)fail(blocker,'PRECONDITION');
 assertOrderFundingIntegrity(root);return orderShipmentPaymentCoverage(root,orderId);
}

 export function applyOrderFundingCommand(root:Root,command:OrderFundingCommand,context:MistContext):MistCommandResult{
 if(!command||typeof command.type!=='string'||!isRecord(command.payload))fail('操作格式无效');
 orderFundingCommandPermission(command);if(!context.actorId?.trim())fail('资金归属需要真实操作账号','FORBIDDEN');
 const assignments=structuredClone(root.orderFunding?.assignments||[]);let row:OrderFundingAssignment;
 let previousAssignment:OrderFundingAssignment|undefined;
 let targetOrder:Root['orders'][number]|null=null;
 let targetReceipt:Root['receipts'][number]|undefined;
 if(command.type==='funding.assign'){
  const p=command.payload,receipt=root.receipts.find(r=>r.id===p.receiptId);if(!receipt)fail('到账来源不存在','NOT_FOUND');
  targetReceipt=receipt;
  // 已勾稽到退税申报的国库到账：金额即退税到账额。不持计税依据时返回不带金额的通用错误，不能借超额提示取数。
  if(!context.can?.('sensitive:tax_base')&&rebateReceiptUsedMinorBig(root,receipt!.id)>BigInt(0))fail('该到账不能用于客户资金归属','PRECONDITION');
  if(!root.customers.some(c=>c.id===p.customerId))fail('归属客户不存在','NOT_FOUND');cents(p.amount);const note=text(p.note,'资金归属依据');
  const orderId=p.orderId||null,order=orderId?root.orders.find(o=>o.id===orderId):null;if(orderId&&(!order||order.customerId!==p.customerId||order.currency!==receipt!.currency))fail('请选择同客户同币种订单');
  targetOrder=order||null;
  const old=p.id?assignments.find(r=>r.id===p.id):undefined;if(p.id&&!old)fail('资金归属记录不存在','NOT_FOUND');if(old?.state==='released')fail('已释放的归属不能覆盖，请另建记录');if(old&&old.receiptId!==p.receiptId)fail('不能更换原到账来源');
  previousAssignment=old;
  if(assignments.some(row=>row.state==='active'&&row.id!==old?.id&&row.receiptId===p.receiptId&&row.customerId===p.customerId&&row.orderId===orderId))fail('此到账已存在相同归属，请调整原记录，不能重复登记');
  row={id:old?.id||context.id(),receiptId:receipt!.id,customerId:p.customerId,orderId,amount:p.amount,currency:receipt!.currency,note,state:'active',createdAt:old?.createdAt||context.now,updatedAt:context.now,actor:context.actorName,history:[...(old?.history||[]),{at:context.now,actor:context.actorName,orderId,amount:p.amount,note,state:'active'}]};
  if(old)assignments[assignments.indexOf(old)]=row;else assignments.push(row);
 }else{const old=assignments.find(r=>r.id===command.payload.id);if(!old)fail('资金归属记录不存在','NOT_FOUND');if(old!.state==='released')return{id:old!.id};const note=text(command.payload.note,'释放依据');row={...old!,state:'released',note,updatedAt:context.now,actor:context.actorName,history:[...old!.history,{at:context.now,actor:context.actorName,orderId:old!.orderId,amount:old!.amount,note,state:'released'}]};assignments[assignments.indexOf(old!)]=row;}
 const next={...root,orderFunding:{assignments}};
 if(command.type==='funding.assign'){
  const lcLink=lcReceiptLinkedTo(next,row!.receiptId);
  if(lcLink){
   const {lc,presentation}=lcLink;
   if(row!.customerId!==lc.customerId)fail('该到账已关联信用证交单，不能归属给其他客户','PRECONDITION');
   if(row!.orderId&&!lc.orderIds.includes(row!.orderId)){
    const {maxNonLc,totalNonLc}=lcPresentationNonLcBudget(next,lc,presentation);
    if(totalNonLc>maxNonLc)fail('该到账已关联信用证交单，归属非本信用证订单金额不得侵占信用证承付额度','PRECONDITION');
   }
  }
  if(targetReceipt){
   const {customers,reserved}=receiptFundingUse(next,targetReceipt);
   const receiptAmountBig=BigInt(mistMoneyMinor(targetReceipt.amount));
   if(reserved>receiptAmountBig){
    const canTaxBase=Boolean(context.can?.('sensitive:tax_base'));
    const orderIds=new Set(root.orders.map(o=>o.id));
    const customerIds=new Set(root.customers.map(c=>c.id));
    const hasForeignCustomer=[...customers.keys()].some(cid=>cid!==row!.customerId);
    const hasRebate=!canTaxBase&&rebateReceiptUsedMinorBig(next,targetReceipt.id)>BigInt(0);
    const hasClaimRecovery=claimRecoveryReceiptUsedMinorBig(next,targetReceipt.id)>BigInt(0);
    const hasUnattributedOrHidden=next.allocations.some(a=>{
     if(a.receiptId!==targetReceipt!.id)return false;
     const inv=next.invoices.find(i=>i.id===a.invoiceId);
     if(!inv)return true;
     const crossCurrency=a.receiptAmount!==undefined&&a.receiptCurrency===targetReceipt!.currency;
     if((inv as {devId?:string}).devId||(inv as {sampleRequestId?:string}).sampleRequestId||(inv as {opening?:unknown}).opening||crossCurrency){
      const cid=mistInvoiceCustomerId(next,inv);
      return !cid||!customerIds.has(cid)||cid!==row!.customerId;
     }
     return !inv.orderId||!orderIds.has(inv.orderId);
    })||(next.orderFunding?.assignments||[]).some(a=>a.state==='active'&&a.receiptId===targetReceipt!.id&&!!a.orderId&&!orderIds.has(a.orderId));
    if(hasForeignCustomer||hasRebate||hasClaimRecovery||hasUnattributedOrHidden){
     fail('此到账可用金额不足，归属与核销合计超出到账金额，请核对资金归属记录','PRECONDITION');
    }
    fail(`此到账金额 ${moneyTextBig(receiptAmountBig,targetReceipt!.currency)}，归属与核销合计将达 ${moneyTextBig(reserved,targetReceipt!.currency)}，超出到账金额，不能重复计入；请核对本次金额或该到账已有的归属`,'PRECONDITION');
   }
  }
  // 新增或调增订单归属时严守有效可收净上限（扣除贷项抵扣、红冲更正/坏账/银行扣费等非现金冲减）；
  // 调减归属、改登回客户余额或释放归属不受此限，assertOrderFundingIntegrity 亦不阻塞正当售后贷项/红冲。
  if(row!.orderId&&targetOrder){
   const isOrderIncrease=!previousAssignment||previousAssignment.orderId!==row!.orderId||BigInt(mistMoneyMinor(row!.amount))>BigInt(mistMoneyMinor(previousAssignment.amount));
   if(isOrderIncrease){
    const beforeCovered=BigInt(orderFundingCoveredMinor(root,row!.orderId));
    const afterCovered=BigInt(orderFundingCoveredMinor(next,row!.orderId));
    const {nonCash,netCap}=orderCollectibleBreakdownBigInt(next,targetOrder);
    if(nonCash>BigInt(0)&&afterCovered>netCap){
     const canTaxBase=Boolean(context.can?.('sensitive:tax_base'));
     const receiptIds=new Set(root.receipts.map(r=>r.id));
     const touchedReceiptIds=new Set<string>();
     for(const a of next.orderFunding?.assignments||[])if(a.state==='active'&&a.orderId===row!.orderId)touchedReceiptIds.add(a.receiptId);
     const orderInvoices=next.invoices.filter(i=>i.orderId===row!.orderId);
     const orderInvoiceIds=new Set(orderInvoices.map(i=>i.id));
     for(const al of next.allocations)if(orderInvoiceIds.has(al.invoiceId))touchedReceiptIds.add(al.receiptId);
     for(const inv of orderInvoices)for(const bc of inv.bankCharges||[])if(!bc.reversed&&bc.receiptId)touchedReceiptIds.add(bc.receiptId);
     const hasForeignOrderAssignment=(next.orderFunding?.assignments||[]).some(a=>a.state==='active'&&a.orderId===row!.orderId&&a.customerId!==targetOrder!.customerId);
     const hasRestrictedReceipt=[...touchedReceiptIds].some(rid=>{
      if(!receiptIds.has(rid))return true;
      if(!canTaxBase&&rebateReceiptUsedMinorBig(next,rid)>BigInt(0))return true;
      if(claimRecoveryReceiptUsedMinorBig(next,rid)>BigInt(0))return true;
      if((next.orderFunding?.assignments||[]).some(a=>a.state==='active'&&a.receiptId===rid&&a.customerId!==targetOrder!.customerId))return true;
      if(next.allocations.some(al=>{if(al.receiptId!==rid)return false;const inv=next.invoices.find(i=>i.id===al.invoiceId);return !inv||mistInvoiceCustomerId(next,inv)!==targetOrder!.customerId;}))return true;
      return false;
     });
     if(hasRestrictedReceipt||hasForeignOrderAssignment){
      fail(`订单 ${targetOrder.code} 当前剩余可归属空间不足，请缩减归属金额或改登为客户余额`,'PRECONDITION');
     }
     const remainingRoom=netCap>beforeCovered?netCap-beforeCovered:BigInt(0);
     fail(`订单 ${targetOrder.code} 扣除贷项抵扣、核销更正等非现金冲减后，有效可收净上限为 ${moneyTextBig(netCap,targetOrder.currency)}，当前剩余可归属空间 ${moneyTextBig(remainingRoom,targetOrder.currency)}，本次归属后累计将达 ${moneyTextBig(afterCovered,targetOrder.currency)}；请缩减归属金额或改登为客户余额`,'PRECONDITION');
    }
   }
  }
 }
 assertOrderFundingIntegrity(next);root.orderFunding=next.orderFunding;
 root.events.unshift({id:context.id(),entityType:'orderFunding',entityId:row.id,actor:context.actorName,at:context.now,text:row.state==='released'?'释放资金归属：'+row.note:'登记资金归属：'+row.note,fileIds:[]});
 return{id:row.id,orderId:row.orderId??undefined};
}

/**
 * Advance (预收) ledger: money earmarked to a customer or order that has not yet been applied to its invoices.
 * remaining = earmarked − already allocated to that order's invoices from the same receipt. Read-only; applying goes through
 * finance.reconcile (finance.advance.apply picks the order's oldest open invoices).
 * When an order's remaining net collectible room cannot absorb its earmarked advances (e.g. after a credit note or writeoff),
 * explicit reassignment guidance fields are attached so finance can move trapped advances back to customer balance.
 */
export type AdvanceBalance = {
 assignmentId: string;
 receiptId: string;
 receiptCode: string;
 customerId: string;
 orderId: string | null;
 currency: string;
 earmarked: number;
 applied: number;
 remaining: number;
 reassignToCustomerRecommended?: boolean;
 reassignableAmount?: number;
 orderNetRemaining?: number;
 reassignHint?: string;
};
export function advanceBalances(root: Root): AdvanceBalance[] {
 const rows = active(root);
 if (!rows.length) return [];
 const index = createOrderFundingIndex(root);
 const receiptCodeById = new Map<string, string>();
 for (const receipt of root.receipts) if (!receiptCodeById.has(receipt.id)) receiptCodeById.set(receipt.id, receipt.code);
 const neededPairs = new Set<string>();
 for (const row of rows) if (row.orderId) neededPairs.add(`${row.receiptId}\0${row.orderId}`);
 const appliedByPair = new Map<string, bigint>();
 if (neededPairs.size > 0) {
  const invoiceOrders = new Map<string, string[]>();
  for (const invoice of root.invoices) {
   if (!invoice.orderId) continue;
   const list = invoiceOrders.get(invoice.id);
   if (list) { if (!list.includes(invoice.orderId)) list.push(invoice.orderId); }
   else invoiceOrders.set(invoice.id, [invoice.orderId]);
  }
  for (const allocation of root.allocations) {
   const orderIds = invoiceOrders.get(allocation.invoiceId);
   if (!orderIds) continue;
   for (const orderId of orderIds) {
    const key = `${allocation.receiptId}\0${orderId}`;
    if (neededPairs.has(key)) addBig(appliedByPair, key, BigInt(mistAllocationReceiptMinor(allocation)));
   }
  }
 }
 const orderAllocatedBigInt = (orderId: string): bigint => {
  const cached = index.orderAllocatedCache.get(orderId);
  if (cached !== undefined) return cached;
  const order = index.orderById.get(orderId);
  let total = BigInt(0);
  for (const allocation of index.allocationsByOrder.get(orderId) ?? []) {
   const invoice = index.invoiceById.get(allocation.invoiceId);
   if (order && (currencyConflicts(order.currency, invoice?.currency) || currencyConflicts(order.currency, allocation.currency))) continue;
   total += BigInt(mistMoneyMinor(allocation.amount));
  }
  index.orderAllocatedCache.set(orderId, total);
  return total;
 };
 const result: AdvanceBalance[] = [];
 for (const row of rows) {
  const appliedBig = row.orderId ? mapBig(appliedByPair, `${row.receiptId}\0${row.orderId}`) : BigInt(0);
  const earmarkedBig = BigInt(mistMoneyMinor(row.amount));
  const remainingBig = earmarkedBig > appliedBig ? earmarkedBig - appliedBig : BigInt(0);
  if (remainingBig > BigInt(0)) {
   const appliedCappedBig = appliedBig < earmarkedBig ? appliedBig : earmarkedBig;
   const entry: AdvanceBalance = {
    assignmentId: row.id,
    receiptId: row.receiptId,
    receiptCode: receiptCodeById.get(row.receiptId) || '',
    customerId: row.customerId,
    orderId: row.orderId,
    currency: row.currency,
    earmarked: safeMinorNumber(earmarkedBig, '预收归属金额') / 100,
    applied: safeMinorNumber(appliedCappedBig, '预收已核销金额') / 100,
    remaining: safeMinorNumber(remainingBig, '预收剩余金额') / 100,
   };
   if (row.orderId) {
    const order = index.orderById.get(row.orderId);
    if (order) {
     const { netCap } = orderCollectibleBreakdownBigInt(root, order, undefined, index);
     const orderCovered = BigInt(orderFundingCoveredMinor(root, order.id, index));
     const orderAllocated = orderAllocatedBigInt(order.id);
     const netRemaining = netCap > orderAllocated ? netCap - orderAllocated : BigInt(0);
     const orderExcess = orderCovered > netCap ? orderCovered - netCap : BigInt(0);
     if (orderExcess > BigInt(0) || netRemaining === BigInt(0)) {
      const reassignableMinor = netRemaining === BigInt(0) ? remainingBig : (remainingBig < orderExcess ? remainingBig : orderExcess);
      entry.reassignToCustomerRecommended = true;
      entry.reassignableAmount = safeMinorNumber(reassignableMinor, '建议改登金额') / 100;
      entry.orderNetRemaining = safeMinorNumber(netRemaining, '订单剩余可收净额') / 100;
      entry.reassignHint = netRemaining === BigInt(0)
       ? `订单 ${order.code} 已无剩余可收空间，建议将 ${moneyTextBig(reassignableMinor, row.currency)} 改登回客户余额或释放`
       : `订单 ${order.code} 仅余 ${moneyTextBig(netRemaining, row.currency)} 可收空间，建议将超出的 ${moneyTextBig(reassignableMinor, row.currency)} 改登回客户余额或释放`;
     }
    }
   }
   result.push(entry);
  }
 }
 return result;
}
