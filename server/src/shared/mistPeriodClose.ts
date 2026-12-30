/**
 * Month-end close (fin21). Once a month is closed, no finance fact dated in it may be added, changed or removed: bank receipts,
 * allocations (by registration date, including reversal snapshots), payments, FX locks / settlements, bank charges and write-offs (by registration date),
 * supplier bills and payments, period FX rates, and receivables themselves by their 入账月 (issuedAt, the month the
 * 确认应收 voucher uses): finance confirmation, rejection and void of such a receivable change that month's vouchers and FX
 * revaluation, so they need a reopen first. The check compares ledgers before and after every command, so commands
 * do not each need their own guard and nothing new slips past. Reopening needs the approval permission and a reason; the
 * close and every reopen stay on record.
 */
import { MistCommandError } from './mistWorkspacePure';
import type { MistContext, MistState } from './mistWorkspace';
import { mistBusinessDate } from './mistBusinessClock';
import { stableJson } from './stableJson';
import { allocationFacts, allocationDate } from './mistAllocationFacts';
import { billRecognizedDate } from './mistPayables';
import { mistInvoiceDate } from './mistFxRates';
import type { OrderCostState } from './mistOrderCost';

export type PeriodClose = { month: string; closedAt: string; closedBy: string; note: string; reopened?: { at: string; actor: string; reason: string } };
export type PeriodCloseCommand =
  | { type: 'finance.period.close'; payload: { month: string; note: string } }
  | { type: 'finance.period.reopen'; payload: { month: string; reason: string } };
export const PERIOD_CLOSE_COMMANDS = ['finance.period.close', 'finance.period.reopen'] as const;
export const periodClosePermission = (command: PeriodCloseCommand) => command.type === 'finance.period.reopen' ? 'invoices:approve:writeoff' : 'vouchers:write';
type Root = MistState & { periodCloses?: PeriodClose[]; orderCosts?: OrderCostState };
const fail = (message: string, code = 'INVALID_STATE'): never => { throw new MistCommandError(code, message); };

export const closedMonths = (root: Pick<Root, 'periodCloses'>) => new Set((root.periodCloses || []).filter(c => !c.reopened).map(c => c.month));
export const latestClosedMonth = (root: Pick<Root, 'periodCloses'>) => [...closedMonths(root)].sort().at(-1) || '';
/** A month is locked when it or a later month is closed: closing is sequential, so everything up to the latest close is final. */
export const monthLocked = (root: Pick<Root, 'periodCloses'>, month: string) => !!month && month <= latestClosedMonth(root);

type Dated = { key: string; month: string; fingerprint: string; message?: string };
const month = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}/.test(value) ? value.slice(0, 7) : '';
const instantMonth = (value: unknown) => typeof value === 'string' && value ? mistBusinessDate(value).slice(0, 7) : '';
/** Every finance fact with the month it belongs to. */
function datedFacts(root: Root): Dated[] {
  const out: Dated[] = [], put = (key: string, m: string, row: unknown) => { if (m) out.push({ key, month: m, fingerprint: stableJson(row) }); };
  const receiptDate = new Map((root.receipts || []).map(r => [r.id, r.date]));
  const paymentDate = new Map((root.payments || []).map(p => [p.id, p.date]));
  for (const r of root.receipts || []) put('receipt:' + r.id, month(r.date), { ...r, state: undefined, suggest: undefined, confidence: undefined, remaining: undefined });
  for (const a of allocationFacts(root)) put('allocation:' + a.id, month(allocationDate(a, receiptDate.get(a.receiptId) || '')), a);
  for (const r of root.financeReversals || []) {
    if (r.kind === 'allocation') put('allocationReversal:' + r.id, instantMonth(r.at), r);
    else if (r.kind === 'payment') put('paymentReversalRecord:' + r.id, instantMonth(r.at), r);
  }
  for (const a of root.orderFunding?.assignments || []) {
    // Always lock immutable creation core under orderFundingCore:<id> (even when history is empty)
    // so open-month first write to history never drops an old orderFunding:<id> key and falsely trips close lock.
    put('orderFundingCore:' + a.id, instantMonth(a.createdAt), { id: a.id, receiptId: a.receiptId, customerId: a.customerId, currency: a.currency, createdAt: a.createdAt });
    const hist = a.history || [];
    hist.forEach((h, idx) => put(`orderFundingHistory:${a.id}:${idx}`, instantMonth(h.at), h));
  }
  for (const p of root.payments || []) {
    put('payment:' + p.id, month(p.date), p);
    // A counter-voucher is dated today, but also reverses the original payment fact.
    // Track that effect in the original month so a new date cannot bypass its close.
    if (p.reversalOf) put('paymentReversal:' + p.id, month(paymentDate.get(p.reversalOf)), p);
  }
  for (const a of root.bankAccounts || []) {
    // 仅锁银行账户期初事实（币种/期初日期/期初余额），不锁账户名称、开户行、账号备注或后续开放月销户状态。
    put('accountOpening:' + a.id, month(a.openingDate), { currency: a.currency, openingDate: a.openingDate, openingBalance: a.openingBalance });
  }
  for (const f of root.fxRecords || []) put('fx:' + f.id, month(f.date), f);
  for (const i of root.invoices || []) {
    // Only the fields that drive the 确认应收 voucher, revaluation and immutable source attribution; open is derived from allocations tracked above, and due may be legally updated by finance.receivable.due in an open month.
    const invMonth = month(mistInvoiceDate(root, i));
    if (invMonth) out.push({ key: 'invoice:' + i.id, month: invMonth, message: '不能确认、驳回或作废该月应收', fingerprint: stableJson({ code: i.code, customer: i.customer, customerId: i.customerId, orderId: i.orderId, devId: i.devId, amount: i.amount, currency: i.currency, issuedAt: i.issuedAt, financeStatus: i.financeStatus, voidedAt: i.voidedAt, invoiceKind: i.invoiceKind, vatRate: i.vatRate, taxAmount: i.taxAmount }) });
    for (const c of i.bankCharges || []) {
      put('charge:' + c.id, instantMonth(c.at), { ...c, reversed: undefined });
      if (c.reversed) put('chargeReversal:' + c.id, instantMonth(c.reversed.at), c.reversed);
    }
    for (const w of i.writeoffs || []) {
      put('writeoff:' + w.id, instantMonth(w.at), { ...w, reversed: undefined });
      if (w.reversed) put('writeoffReversal:' + w.id, instantMonth(w.reversed.at), w.reversed);
    }
  }
  const pay = root.payables;
  for (const b of pay?.bills || []) {
    const recognized = billRecognizedDate(b);
    if (recognized) put('bill:' + b.id, month(recognized), b);
  }
  for (const p of pay?.payments || []) put('supplierPayment:' + p.id, month(p.date), p);
  const supplierPaymentDate = new Map((pay?.payments || []).map(p => [p.id, p.date]));
  const supplierAllocationDate = new Map((pay?.allocations || []).map(a => [a.id, a.at ? mistBusinessDate(a.at) : supplierPaymentDate.get(a.supplierPaymentId)]));
  for (const a of pay?.allocations || []) put('supplierAllocation:' + a.id, month(supplierAllocationDate.get(a.id)), a);
  // Reversals are separate records, not mutations of the original payment/allocation.
  // Their effect belongs to the original month even when registered after its close.
  for (const r of pay?.reversals || []) put('supplierReversal:' + r.id, month(r.kind === 'payment' ? supplierPaymentDate.get(r.targetId) : supplierAllocationDate.get(r.targetId)), r);
  for (const s of pay?.settlements || []) {
    const revMonth = s.reversed ? instantMonth(s.reversed.at) : '';
    const validReversal = s.state === 'reversed' && !!revMonth;
    if (s.confirmation) {
      const confirmedState = validReversal ? 'confirmed' : s.state;
      put('supplierSettlement:' + s.id, instantMonth(s.confirmation.at), { ...s, state: confirmedState, reversed: validReversal ? undefined : s.reversed });
    }
    if (s.reversed) put('supplierSettlementReversal:' + s.id, revMonth, s.reversed);
  }
  for (const d of pay?.deductions || []) {
    const revMonth = d.reversed ? instantMonth(d.reversed.at) : '';
    put('supplierDeduction:' + d.id, instantMonth(d.at), { ...d, reversed: revMonth ? undefined : d.reversed });
    if (d.reversed) put('supplierDeductionReversal:' + d.id, revMonth, d.reversed);
  }
  for (const m of pay?.prepaymentMoves || []) put('prepaymentMove:' + m.id, month(m.date) || instantMonth(m.at), m);
  for (const c of root.exportRebate?.claims || []) {
    const core = { ...c, state: undefined, receipts: undefined, approved: undefined, withdrawn: undefined, settled: undefined };
    put('rebateClaim:' + c.id, month(c.filedAt), core);
    if (c.approved) put('rebateApproved:' + c.id, month(c.approved.date), c.approved);
    if (c.withdrawn) put('rebateWithdrawn:' + c.id, instantMonth(c.withdrawn.at), c.withdrawn);
    if (c.settled) put('rebateSettled:' + c.id, instantMonth(c.settled.at), c.settled);
    for (const r of c.receipts || []) {
      // Hooking or reversing a rebate receipt reclassifies that bank receipt's month between 1221.01 and 2203.
      put(`rebateReceipt:${c.id}:${r.id}`, month(receiptDate.get(r.receiptId)) || instantMonth(r.at), r);
    }
  }
  for (const claim of root.platform?.claims || []) {
    for (const rec of claim.coordination?.recoveries || []) {
      for (const s of rec.settlements || []) {
        if (s.kind === 'receipt') {
          // Hooking or reversing a factory recovery receipt reclassifies that bank receipt's month between 1221 and 2203.
          put(`claimRecoveryReceipt:${claim.id}:${rec.id}:${s.id}`, month(receiptDate.get(s.receiptId || '')) || month(s.date) || instantMonth(s.at), s);
        } else {
          // Noncash recovery settlements lock their core by settlement date (fallback operation month) and reversals by operation month.
          const revMonth = s.reversed ? instantMonth(s.reversed.at) : '';
          put(`claimRecoverySettlement:${claim.id}:${rec.id}:${s.id}`, month(s.date) || instantMonth(s.at), { ...s, reversed: revMonth ? undefined : s.reversed });
          if (s.reversed) put(`claimRecoverySettlementReversal:${claim.id}:${rec.id}:${s.id}`, revMonth, s.reversed);
        }
      }
    }
  }
  for (const e of root.orderCosts?.expenses || []) put('orderExpense:' + e.id, month(e.date), e);
  for (const cr of root.platform?.credits || []) {
    // Lock immutable creation core separately from append-only sourceVersions/printVersions so open-month additions never falsely trip a closed month.
    const core = {
      id: cr.id,
      code: cr.code,
      claimId: cr.claimId,
      dispositionId: cr.dispositionId,
      customerId: cr.customerId,
      currency: cr.currency,
      amount: cr.amount,
      originalAmount: cr.originalAmount,
      sourceInvoiceId: cr.sourceInvoiceId,
      schemaVersion: cr.schemaVersion,
      createdAt: cr.createdAt,
      ...(cr.sourceVersions?.length ? {} : { currentAmount: cr.currentAmount, currentVersionId: cr.currentVersionId }),
    };
    put('creditCore:' + cr.id, instantMonth(cr.createdAt), core);
    for (const v of cr.sourceVersions || []) put(`creditSourceVersion:${cr.id}:${v.id}`, instantMonth(v.createdAt), v);
    for (const pv of cr.printVersions || []) put(`creditPrintVersion:${cr.id}:${pv.id}`, instantMonth(pv.issuedAt), pv);
  }
  for (const ca of root.platform?.creditApplications || []) put('creditApplication:' + ca.id, instantMonth(ca.at), ca);
  for (const r of (root as unknown as { fxPeriodRates?: Array<{ id: string; month: string }> }).fxPeriodRates || []) put('fxRate:' + r.id, r.month, r);
  for (const rv of (root as unknown as { fxRevaluations?: Array<{ id: string; month: string }> }).fxRevaluations || []) put('fxReval:' + rv.id, rv.month, rv);
  return out;
}
/** Throws when a command changed a fact of a locked month. Called by applyMistCommand after the command ran. */
export function assertClosedPeriodsUntouched(before: Root, after: Root) {
  if (!latestClosedMonth(before) && !latestClosedMonth(after)) return;
  const locked = (m: string) => monthLocked(before, m) || monthLocked(after, m);
  const old = new Map(datedFacts(before).map(f => [f.key, f])), next = new Map(datedFacts(after).map(f => [f.key, f]));
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(key), b = next.get(key);
    if (a && b && a.fingerprint === b.fingerprint) continue;
    const m = [a?.month, b?.month].filter(Boolean).find(x => locked(x!));
    const what = a?.message || b?.message;
    if (m) fail(what ? `${m} 已结账，${what}，请先反结账` : `${m} 已结账，不能补登、修改或冲回该月财务记录；如确需更正，请先反结账`);
  }
  // Protect legacy orderFunding records that had no history entries from silent in-place mutation/deletion
  // while still allowing an open-month command to append the first history entry matching real command invariants.
  const beforeFunding = new Map((before.orderFunding?.assignments || []).map(a => [a.id, a]));
  const afterFunding = new Map((after.orderFunding?.assignments || []).map(a => [a.id, a]));
  const safeInstantMonth = (value: unknown) => typeof value === 'string' && value && Number.isFinite(Date.parse(value)) ? instantMonth(value) : '';
  for (const [id, a] of beforeFunding) {
    if ((a.history || []).length > 0) continue;
    const b = afterFunding.get(id);
    if (b && stableJson(a) === stableJson(b)) continue;
    if (b) {
      const hist = b.history || [];
      const updatedMonth = safeInstantMonth(b.updatedAt);
      const last = hist.at(-1);
      // history entries do not carry customerId, so customerId must stay unchanged on legacy first write.
      const validOpenMonthFirstWrite = hist.length > 0
        && !!updatedMonth && !locked(updatedMonth)
        && hist.every(h => { const hm = safeInstantMonth(h.at); return !!hm && !locked(hm); })
        && !!last
        && last.at === b.updatedAt
        && last.orderId === b.orderId
        && last.amount === b.amount
        && last.state === b.state
        && last.note === b.note
        && a.customerId === b.customerId;
      if (validOpenMonthFirstWrite) continue;
    }
    const m = [safeInstantMonth(a.updatedAt || a.createdAt), b ? safeInstantMonth(b.updatedAt || b.createdAt) : ''].filter(Boolean).find(x => locked(x));
    if (m) fail(`${m} 已结账，不能补登、修改或冲回该月财务记录；如确需更正，请先反结账`);
  }
}

export const MAX_PERIOD_CLOSES = 2400;

export function applyPeriodClose(root: Root, command: PeriodCloseCommand, ctx: MistContext): { id: string } {
  if (!ctx.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
  if (
    !command
    || (command.type !== 'finance.period.close' && command.type !== 'finance.period.reopen')
    || !command.payload
    || typeof command.payload !== 'object'
    || Array.isArray(command.payload)
  ) {
    fail('请求参数格式无效', 'VALIDATION');
  }
  const m = command.payload.month;
  if (typeof m !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) fail('月份格式无效', 'VALIDATION');
  if (Number(m.slice(0, 4)) < 1970) fail('月份年份不能早于 1970 年', 'VALIDATION');
  const existingList = Array.isArray(root.periodCloses) ? root.periodCloses : [], today = mistBusinessDate(ctx.now).slice(0, 7), latest = latestClosedMonth(root);
  if (command.type === 'finance.period.close') {
    if (m >= today) fail('只能结已过去的月份');
    if (closedMonths(root).has(m)) fail(`${m} 已结账`);
    if (latest && m < latest) fail(`${latest} 已结账，${m} 随之锁定`);
    // Sequential: once something is closed, the next close is the following month.
    if (latest) { const [y, mo] = latest.split('-').map(Number), expect = `${String(mo === 12 ? y + 1 : y).padStart(4, '0')}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}`; if (m !== expect) fail(`请按月顺序结账，下一期为 ${expect}`); }
    const note = typeof command.payload.note === 'string' && command.payload.note.trim() ? command.payload.note.trim().slice(0, 1000) : fail('请填写结账说明（核对结果）', 'VALIDATION');
    if (existingList.length >= MAX_PERIOD_CLOSES) fail(`月度结账记录已达上限（最多 ${MAX_PERIOD_CLOSES} 条），请联系管理员处理`, 'LIMIT_EXCEEDED');
    (root.periodCloses ||= []).push({ month: m, closedAt: ctx.now, closedBy: ctx.actorName, note });
    root.events.unshift({ id: ctx.id(), entityType: 'finance', entityId: 'period:' + m, actor: ctx.actorName, at: ctx.now, text: `${m} 结账：${note}`, fileIds: [] });
    return { id: m };
  }
  if (m !== latest) fail(latest ? `只能从最近结账月 ${latest} 开始反结账` : '没有已结账月份');
  const row = existingList.filter(c => c.month === m && !c.reopened).at(-1)!;
  const reason = typeof command.payload.reason === 'string' && command.payload.reason.trim() ? command.payload.reason.trim().slice(0, 1000) : fail('请填写反结账原因', 'VALIDATION');
  row.reopened = { at: ctx.now, actor: ctx.actorName, reason };
  root.events.unshift({ id: ctx.id(), entityType: 'finance', entityId: 'period:' + m, actor: ctx.actorName, at: ctx.now, text: `${m} 反结账：${reason}`, fileIds: [] });
  return { id: m };
}
