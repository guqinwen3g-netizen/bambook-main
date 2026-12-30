/**
 * 期初未结应收：系统启用前已开票、截至启用日仍未收回的客户欠款，逐笔登记为应收票据。
 * 期初应收没有系统内订单，直接归属客户；与普通应收一样参与收款核销、催收、对账单、账龄、逾期风险与期末调汇。
 * 只登记未收余额（票面金额仅作参考）；未核销、未抵扣时可作废重登。
 */
import { MistCommandError, isCreditApplicationActive, mistInvoiceBankChargeMinor, mistInvoiceWriteoffMinor, mistMoneyMinor } from './mistWorkspacePure';
import type { MistContext, MistInvoice, MistState } from './mistWorkspace';
import { isCalendarDay, mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { mistImportDate, mistImportEach, text, type MistImportRow } from './mistImport';
import { createPayablesState, nextPayableCode, type SupplierBill } from './mistPayables';

export type MistOpeningInfo = { originalAmount: number; note: string; registeredAt: string; registeredBy: string; registeredById?: string };
export type OpeningCommand =
  | { type: 'opening.receivable.import'; payload: { rows: MistImportRow[] } }
  | { type: 'opening.receivable.void'; payload: { invoiceId: string; reason: string } }
  | { type: 'opening.payable.import'; payload: { rows: MistImportRow[] } };

function fail(message: string, code = 'VALIDATION'): never {
  throw new MistCommandError(code, message);
}

export function openingCommandPermission(command: OpeningCommand): string {
  if (command.type === 'opening.receivable.import' || command.type === 'opening.receivable.void' || command.type === 'opening.payable.import') return 'invoices:write';
  return fail('未知期初操作');
}

/** 票据归属客户：期初应收直接记客户，开发费用按开发案，其余按订单。 */
export function mistInvoiceCustomerId(root: Pick<MistState, 'orders' | 'devs'>, invoice: Pick<MistInvoice, 'orderId'> & { devId?: string; customerId?: string }): string | undefined {
  if (invoice.customerId) return invoice.customerId;
  if (invoice.devId) return root.devs.find(d => d.id === invoice.devId)?.customerId || undefined;
  return root.orders.find(o => o.id === invoice.orderId)?.customerId;
}
/** 应收所属客户的当前档案名；已开出的票据保留开票时客户名（单据不随改名改写），台账与提醒按当前档案显示。 */
export function mistInvoiceCustomerName(root: Pick<MistState, 'orders' | 'devs' | 'customers'>, invoice: Pick<MistInvoice, 'orderId' | 'customer'> & { devId?: string; customerId?: string }): string {
  const id = mistInvoiceCustomerId(root, invoice);
  return (id && root.customers.find(c => c.id === id)?.name) || invoice.customer;
}
/** 银行流水的付款方名常为大写、无标点的英文名：比较时忽略大小写、空白与标点，并统一 Limited/Company 等常见缩写。 */
export const payerNameKey = (v: string) => v.normalize('NFKC').toLocaleLowerCase().replace(/\blimited\b/g, 'ltd').replace(/\bcompany\b/g, 'co').replace(/\bcorporation\b/g, 'corp').replace(/[\s.,，。、·'"’()（）&\-_/]+/g, '');
/** 付款方是否与指定客户同名：客户当前档案名，或关系智库中该客户的名称与别名（如英文名）任一相同即视为同名。 */
export function mistPayerMatchesCustomer(root: Pick<MistState, 'customers'> & { market?: { relations?: Array<{ customerId?: string; name: string; aliases?: string[] }> } }, customerId: string, payer: string): boolean {
  const key = payerNameKey(payer || '');
  if (!key || !customerId) return false;
  const customerName = (root.customers || []).find(c => c.id === customerId)?.name || '';
  const relationNames = (root.market?.relations || []).filter(r => r.customerId === customerId).flatMap(r => [r.name, ...(r.aliases || [])]);
  return [customerName, ...relationNames].some(name => !!name && payerNameKey(name) === key);
}
/** 付款方是否与应收客户同名：开票时客户名、当前档案名，或关系智库中该客户的名称与别名（如英文名）任一相同即视为同名。 */
export function mistPayerMatchesInvoice(root: Pick<MistState, 'orders' | 'devs' | 'customers'> & { market?: { relations?: Array<{ customerId?: string; name: string; aliases?: string[] }> } }, invoice: Pick<MistInvoice, 'orderId' | 'customer'> & { devId?: string; customerId?: string }, payer: string): boolean {
  const key = payerNameKey(payer || '');
  if (!key) return false;
  if (invoice.customer && payerNameKey(invoice.customer) === key) return true;
  const customerId = mistInvoiceCustomerId(root, invoice);
  return !!customerId && mistPayerMatchesCustomer(root, customerId, payer);
}
export const isOpeningInvoice = (invoice: { opening?: unknown }) => !!invoice.opening;

export function openingAdjustmentVoidBlock(invoice: Pick<MistInvoice, 'bankCharges' | 'writeoffs'>): string | undefined {
  if (mistInvoiceBankChargeMinor(invoice) > 0) return '须先冲回银行扣费';
  if (mistInvoiceWriteoffMinor(invoice) > 0) return '须先冲回核销调整';
}

function amountOf(value: string, label: string): number {
  if (!/^(?:[1-9]\d{0,2}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(value)) fail(`${label}须为最多两位小数的金额`);
  const v = value.replace(/,/g, '');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(v)) fail(`${label}须为最多两位小数的金额`);
  const n = Number(v); mistMoneyMinor(n); return n;
}

export function applyOpeningCommand(state: MistState, command: OpeningCommand, context: MistContext) {
  if (!command || typeof command.type !== 'string' || !command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) {
    throw new MistCommandError('VALIDATION', '请求参数格式无效');
  }
  const actorId: string = context.actorId?.trim() || fail('需要真实账号', 'FORBIDDEN');
  const today = platformBusinessDate(context.now);
  if (command.type === 'opening.receivable.import') {
    if (typeof context.can === 'function' && !context.can('relations:read')) {
      throw new MistCommandError('FORBIDDEN', '导入期初应收需要客户查看权限', 403);
    }
    const created: string[] = [];
    const importReceivableRow = (row: MistImportRow) => {
      const key = text(row, 'customer'), lower = key.toLowerCase();
      const byCode = state.customers.find(c => c.code.toLowerCase() === lower), byName = state.customers.filter(c => c.name === key);
      const customer = byCode || (byName.length === 1 ? byName[0] : undefined);
      if (!customer) fail(byName.length > 1 ? `客户“${key}”有重名，请改填客户编码` : `客户“${key}”未建档，请先导入客户`);
      const reference = text(row, 'reference');
      if (reference.length > 60) fail('原发票号过长');
      const same = state.invoices.find(i => i.code.toLowerCase() === reference.toLowerCase());
      if (same) fail(same.voidedAt ? `发票号 ${reference} 已存在（作废的登记保留原号留痕，重登请加后缀，如 ${reference}-R）` : `发票号 ${reference} 已存在`);
      const issuedAt = mistImportDate(text(row, 'issuedAt'), '开票日期'), due = mistImportDate(text(row, 'due'), '到期日');
      if (!isCalendarDay(issuedAt)) fail('开票日期须为 YYYY-MM-DD');
      if (!isCalendarDay(due)) fail('到期日须为 YYYY-MM-DD');
      if (issuedAt > today) fail('开票日期不能晚于今天（期初只登记已开出的发票）');
      if (due < issuedAt) fail('到期日不能早于开票日期');
      const currency = text(row, 'currency').toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) fail('币种须为三位字母');
      const amount = amountOf(text(row, 'amount'), '未收余额');
      if (amount <= 0) fail('未收余额须大于 0；已收清的发票不必登记');
      const originalAmount = text(row, 'originalAmount') ? amountOf(text(row, 'originalAmount'), '票面金额') : amount;
      if (mistMoneyMinor(originalAmount) < mistMoneyMinor(amount)) fail('未收余额不能大于票面金额');
      const note = text(row, 'note').slice(0, 500), id = context.id();
      const invoice: MistInvoice & { customerId: string; opening: MistOpeningInfo } = {
        id, code: reference, orderId: '', order: '期初', customer: customer.name, customerId: customer.id, due, amount, open: amount, currency, issuedAt, financeStatus: 'confirmed',
        financeConfirmedAt: context.now, financeConfirmedBy: context.actorName, financeConfirmedById: actorId,
        opening: { originalAmount, note, registeredAt: context.now, registeredBy: context.actorName, registeredById: actorId },
      };
      if (state.invoices.length >= 20000) fail('应收发票台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      state.invoices.push(invoice);
      created.push(id);
      state.events.unshift({ id: context.id(), entityType: 'invoice', entityId: id, actor: context.actorName, at: context.now, text: `登记期初应收 ${reference} · ${customer.name} · 未收 ${amount} ${currency}`, fileIds: [] });
    };
    const prevInvoicesLen = state.invoices.length;
    const prevEventsLen = state.events.length;
    try {
      const result = mistImportEach('openingReceivable', command.payload?.rows, importReceivableRow, message => fail(message));
      return { ...result, ids: created };
    } catch (err) {
      state.invoices.length = prevInvoicesLen;
      if (state.events.length > prevEventsLen) state.events.splice(0, state.events.length - prevEventsLen);
      throw err;
    }
  }
  if (command.type === 'opening.receivable.void') {
    const invoice = state.invoices.find(i => i.id === command.payload?.invoiceId) as (MistInvoice & { opening?: MistOpeningInfo }) | undefined;
    if (!invoice) return fail('期初应收不存在');
    if (!invoice.opening) return fail('只能作废期初登记的应收；业务应收请按原单据处理', 'PRECONDITION');
    if (invoice.voidedAt) return fail('该期初应收已作废', 'PRECONDITION');
    const reason = typeof command.payload.reason === 'string' ? command.payload.reason.trim() : '';
    if (!reason || reason.length > 500) return fail('请填写作废原因');
    if (state.allocations.some(a => a.invoiceId === invoice.id)) return fail('已有收款核销，须先冲回核销再作废', 'PRECONDITION');
    if ((state.platform?.creditApplications || []).some(a => a.invoiceId === invoice.id && isCreditApplicationActive(state, a))) return fail('已有贷项抵扣，不能作废', 'PRECONDITION');
    if ((state.platform?.claims || []).some(c => c.invoiceId === invoice.id && c.state !== 'Cancelled')) return fail('已有未取消的售后索赔关联该期初应收，请先取消或处理售后案件后再作废', 'PRECONDITION');
    if ((state.platform?.credits || []).some(cr => cr.sourceInvoiceId === invoice.id)) return fail('已有以该期初应收为来源的贷项记录，不能作废', 'PRECONDITION');
    if ((state.fxRevaluations || []).some(rv => !rv.voided && (rv.lines || []).some(l => l.kind === 'receivable' && l.refId === invoice.id))) return fail('该期初应收已纳入未作废的期末调汇，请先作废对应期末调汇再作废期初应收', 'PRECONDITION');
    const adjustmentBlock = openingAdjustmentVoidBlock(invoice);
    if (adjustmentBlock) return fail(adjustmentBlock, 'PRECONDITION');
    Object.assign(invoice, { voidedAt: context.now, voidReason: reason, voidedBy: context.actorName, voidedById: actorId, open: 0 });
    state.events.unshift({ id: context.id(), entityType: 'invoice', entityId: invoice.id, actor: context.actorName, at: context.now, text: `作废期初应收 ${invoice.code}：${reason}`, fileIds: [] });
    return { id: invoice.id };
  }
  if (command.type === 'opening.payable.import') {
    if (typeof context.can === 'function' && !context.can('suppliers:read')) {
      throw new MistCommandError('FORBIDDEN', '导入期初应付需要供应商查看权限', 403);
    }
    const root = state as MistState & { payables?: ReturnType<typeof createPayablesState>; market?: { suppliers: Array<{ id: string; code: string; name: string }> } };
    const hadPayables = Boolean(root.payables);
    root.payables = root.payables || createPayablesState();
    const bills = root.payables.bills, suppliers = root.market?.suppliers || [], created: string[] = [];
    const importPayableRow = (row: MistImportRow) => {
      const key = text(row, 'supplier'), lower = key.toLowerCase();
      const byName = suppliers.filter(s => s.name === key), supplier = suppliers.find(s => s.code.toLowerCase() === lower) || (byName.length === 1 ? byName[0] : undefined);
      if (!supplier) fail(byName.length > 1 ? `供应商“${key}”有重名，请改填供应商编码` : `供应商“${key}”未建档，请先导入供应商`);
      const invoiceNo = text(row, 'invoiceNo');
      if (invoiceNo.length > 80) fail('供应商发票号过长');
      if (bills.some(b => b.state === 'open' && b.supplierId === supplier.id && b.invoiceNo.trim().toLowerCase() === invoiceNo.toLowerCase())) fail(`该供应商的发票号 ${invoiceNo} 已登记过`);
      const invoiceDate = mistImportDate(text(row, 'invoiceDate'), '发票日期'), due = mistImportDate(text(row, 'due'), '到期日');
      if (!isCalendarDay(invoiceDate)) fail('发票日期须为 YYYY-MM-DD');
      if (!isCalendarDay(due)) fail('到期日须为 YYYY-MM-DD');
      if (invoiceDate > today) fail('发票日期不能晚于今天（期初只登记已收到的发票）');
      if (due < invoiceDate) fail('到期日不能早于发票日期');
      const currency = text(row, 'currency').toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) fail('币种须为三位字母');
      const amount = amountOf(text(row, 'amount'), '未付余额');
      if (amount <= 0) fail('未付余额须大于 0；已付清的发票不必登记');
      const originalAmount = text(row, 'originalAmount') ? amountOf(text(row, 'originalAmount'), '价税合计') : amount;
      if (mistMoneyMinor(originalAmount) < mistMoneyMinor(amount)) fail('未付余额不能大于价税合计');
      const taxAmount = text(row, 'taxAmount') ? amountOf(text(row, 'taxAmount'), '税额') : 0;
      if (currency !== 'CNY' && mistMoneyMinor(taxAmount) > 0) fail('仅人民币期初应付可登记中国增值税税额，外币期初应付税额须为 0');
      if (mistMoneyMinor(taxAmount) > mistMoneyMinor(originalAmount)) fail('税额不能大于价税合计');
      if (mistMoneyMinor(taxAmount) === mistMoneyMinor(originalAmount)) fail('税额必须小于价税合计');
      const id = context.id(), note = text(row, 'note').slice(0, 500);
      const bill: SupplierBill = { id, code: nextPayableCode('AP', bills, context.now), supplierId: supplier.id, supplier: supplier.name, invoiceNo, invoiceDate, currency, amount, taxAmount, taxRate: '', lines: [], terms: [], due, dueBasis: '期初登记（启用前已收票）', fileIds: [], note: `期初未结应付${note ? '：' + note : ''}`, state: 'open', registeredAt: context.now, registeredBy: context.actorName, opening: { originalAmount } };
      if (bills.length >= 20000) fail('应付票据台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      bills.push(bill); created.push(id);
      state.events.unshift({ id: context.id(), entityType: 'payable', entityId: id, actor: context.actorName, at: context.now, text: `登记期初应付 ${invoiceNo}（${supplier.name}）· 未付 ${amount} ${currency}`, fileIds: [] });
    };
    const prevBillsLen = bills.length;
    const prevEventsLen = state.events.length;
    try {
      const result = mistImportEach('openingPayable', command.payload?.rows, importPayableRow, message => fail(message));
      return { ...result, ids: created };
    } catch (err) {
      bills.length = prevBillsLen;
      if (state.events.length > prevEventsLen) state.events.splice(0, state.events.length - prevEventsLen);
      if (!hadPayables) delete root.payables;
      throw err;
    }
  }
  return fail('未知期初操作');
}
