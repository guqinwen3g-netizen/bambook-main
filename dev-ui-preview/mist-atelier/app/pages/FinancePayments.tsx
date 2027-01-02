import {PayableDialog as Dialog, usePayableDialogPending} from './PayableDialog';
import { uiText, ui } from '../../../../services/interfaceLanguage';
import {businessNow} from '../runtime/businessClock';
/** 付款收尾：发票未到时按已确认结算先付（已付未收票）、系统上线前历史付款补登到计划、审批规则前的旧付款对应计划。
 *  都走已有权限；先付款须经主管审批，补登与对应只登记已经发生的事实，错误由冲回或取消对应更正。 */
import React from 'react';
import { Banner, Button, Facts, Field, FormGrid, Pill, Select, TextArea, TextInput } from '../../../../components/mist';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { ADVANCE_INVOICE_REMIND_DAYS, backfillBillOptions, legacyPaymentPlanOptions, paymentPlanStageLabel, settlementAdvanceOpenMinor, settlementAdvancePaidMinor, settlementAdvanceRoomMinor, settlementHasLiveAdvance, type PayablesCommand, type PrepaymentPlanView, type SettlementView, type SupplierPaymentView } from '../../../../server/src/shared/mistPayables';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import { parseMoneyMinor } from '../../../../server/src/shared/mistReconcileMath';
import { DetailBlock } from './modules/pageKit';
import { InlineReviewBar } from './InlineReviewBar';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { stableJson } from '../../../../server/src/shared/stableJson';

const money = (amount: number, currency: string) => Number.isFinite(amount) ? `${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}` : '—';
const cents = (value: string) => parseMoneyMinor(value) ?? NaN;
/** 可用于付款的公司账户：同币种、未销户、期初不晚于付款日。 */
export const payingAccounts = (state: MistState | null | undefined, currency: string, date: string) => {
  if (date && !isCalendarDay(date)) return [];
  return (state?.bankAccounts || []).filter(a => a.currency === currency && !a.closed && (!date || a.openingDate <= date));
};
/** 只有一个可用账户时默认选中，其余由财务选择；不选则付款暂不归属账户。 */
export const defaultPayingAccount = (state: MistState | null | undefined, currency: string, date: string) => { const list = payingAccounts(state, currency, date); return list.length === 1 ? list[0].id : ''; };
export function PayingAccountField({ state, currency, date, value, onChange, disabled }: { state: MistState | null | undefined; currency: string; date: string; value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const list = payingAccounts(state, currency, date);
  if (!list.length) return null;
  return <Field label={uiText('付款账户')}><Select aria-label={uiText('付款账户')} disabled={disabled} value={value} options={[{ value: '', label: '暂不指定' }, ...list.map(a => ({ value: a.id, label: `${a.name} · ${a.bankName} · ${ui`尾号 ${a.accountNo.slice(-4)}`}`, preserveLabel: true }))]} onChange={e => onChange(e.target.value)} /></Field>;
}
type Execute = (command: PayablesCommand, done: (result: Record<string, unknown>) => void) => void;
type Common = { state: MistState; busy: boolean; inFlight?: boolean; allowed: boolean; failure: string; failureIsServer?: boolean; onClose: () => void; execute: Execute; onDone: (result: Record<string, unknown>) => void };
const renderBannerMessage = (local: string, failure: string, failureIsServer?: boolean) => <span>{local ? uiText(local) : failureIsServer === false ? uiText(failure) : failure}</span>;

/** 结算详情里的“不等票付款”：可申请额度、已付未收票，以及发起申请。 */
export function SettlementAdvance({ state, settlement: st, busy, canRequest, canReadSuppliers = true, onRequest }: { state: MistState; settlement: SettlementView; busy: boolean; canRequest: boolean; canReadSuppliers?: boolean; onRequest: () => void }) {
  if (st.state !== 'confirmed' || st.dataError) return null;
  let room = 0, paid = 0, open = 0, live = false, dataError = false;
  try {
    room = settlementAdvanceRoomMinor(state, st.id) / 100;
    paid = settlementAdvancePaidMinor(state, st.id) / 100;
    open = settlementAdvanceOpenMinor(state, st.id) / 100;
    live = settlementHasLiveAdvance(state, st.id);
  } catch {
    dataError = true;
  }
  if (dataError) {
    return <DetailBlock title={uiText("不等票付款")}>
      <Banner variant="status" tone="bad" title={uiText('数据待核对')}>{uiText('不等票付款额度数据异常，请核对结算记录。')}</Banner>
    </DetailBlock>;
  }
  const pendingAdvanceIds = (state.payables?.requests || []).filter(r => r.state === 'pending' && r.purpose === 'settlement' && r.settlementId === st.id).map(r => r.id);
  const held = relationHoldReason(state, { supplierId: st.supplierId }, !canReadSuppliers);
  if (room <= 0 && paid <= 0 && !live) return null;
  return <DetailBlock title={uiText("不等票付款")}>
    <InlineReviewBar entityIds={pendingAdvanceIds} kinds={['payment']} compact />
    <Facts items={[{ label: '不等票可申请', value: money(room, st.currency) }, ...(paid > 0 ? [{ label: '已先付 / 其中未收票', value: money(paid, st.currency) + ' / ' + money(open, st.currency) }] : [])]} />
    {open > 0 && <Banner variant="status" tone="warn" title={uiText("已付未收票")}>{uiText("供应商票据到后按本结算登记，先付款自动抵到票据；超过 ")}{ADVANCE_INVOICE_REMIND_DAYS}{uiText(" 天未收票会在应付汇总中提醒催票。")}</Banner>}
    {held && room > 0 && canRequest && <Banner variant="status" tone="bad" title={uiText("供应商往来已冻结")}>{held}</Banner>}
    {room > 0 && canRequest && <div className="mist-row"><Button size="sm" disabled={busy || !!held} title={held ? uiText(held) : undefined} onClick={onRequest}>{uiText("不等票申请付款")}</Button></div>}
  </DetailBlock>;
}

const safeAdvanceRoomMinor = (state: MistState, settlementId: string): number | null => {
  try { return settlementAdvanceRoomMinor(state, settlementId); } catch { return null; }
};

export function AdvanceRequestDialog({ state, settlement: st, busy, inFlight, allowed, canReadSuppliers = true, failure, failureIsServer, onClose, execute, onDone }: Common & { settlement: SettlementView; canReadSuppliers?: boolean }) {
  const roomMinor = safeAdvanceRoomMinor(state, st.id);
  const roomDataError = roomMinor === null;
  const room = roomMinor === null ? 0 : roomMinor / 100;
  const initialAmount = roomMinor === null ? '' : String(room);
  const [amount, setAmount] = React.useState(initialAmount), [reason, setReason] = React.useState(''), [local, setLocal] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState(() => stableJson({ amount: initialAmount, reason: '' }));
  const prevIdRef = React.useRef(st.id);
  React.useEffect(() => {
    if (prevIdRef.current !== st.id) {
      prevIdRef.current = st.id;
      const nextRoomMinor = safeAdvanceRoomMinor(state, st.id);
      const nextAmount = nextRoomMinor === null ? '' : String(nextRoomMinor / 100);
      setAmount(nextAmount); setReason(''); setLocal('');
      setInitialSnapshot(stableJson({ amount: nextAmount, reason: '' }));
    }
  }, [st.id, state]);
  const hasPending = usePayableDialogPending();
  const unsaved = useUnsavedGuard({ dirty: allowed && !hasPending && stableJson({ amount, reason }) !== initialSnapshot });
  const closeBusy = inFlight ?? busy;
  const prevAllowedRef = React.useRef(allowed);
  React.useEffect(() => {
    if (closeBusy) return;
    const had = prevAllowedRef.current;
    prevAllowedRef.current = allowed;
    if (had && !allowed) { unsaved.release(); onClose(); }
  }, [allowed, closeBusy, unsaved.release, onClose]);
  const requestClose = () => { if (!closeBusy) unsaved.guard(onClose); };
  const held = relationHoldReason(state, { supplierId: st.supplierId }, !canReadSuppliers);
  const submit = () => {
    if (busy || !allowed || roomDataError) return;
    if (held) return setLocal(held);
    const value = cents(amount);
    if (!(value > 0)) return setLocal('申请金额必须大于零。');
    if (value > roomMinor) return setLocal('申请金额超过不等票可申请额度。');
    if (!reason.trim()) return setLocal('请填写未收票原因');
    setLocal(''); execute({ type: 'payable.request.submit', payload: { purpose: 'settlement', settlementId: st.id, amount: value / 100, reason } }, r => { unsaved.release(); onDone(r); });
  };
  const message = local || failure;
  const formLocked = busy || !allowed || roomDataError || !!held;
  const displaySupplier = canReadSuppliers ? st.supplier : uiText('已隐藏');
  return <><Dialog open onClose={requestClose} width={600} title={uiText("不等票申请付款")} description={ui`${st.code} · ${st.purchaseCode} · ${displaySupplier}`} preserveDescription
    footer={<><Button disabled={closeBusy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={closeBusy} disabled={formLocked} data-ai-guide="finance.payment-request.submit" data-ai-guide-label={uiText("提交审批")} onClick={submit}>{uiText("提交审批")}</Button></>}>
    <div className="mist-col">
      {roomDataError && <Banner tone="bad" title={uiText("数据待核对")}>{uiText("不等票付款额度数据异常，暂不能提交申请。")}</Banner>}
      {held && <Banner tone="bad" title={uiText("供应商往来已冻结")}>{held}</Banner>}
      {message && <Banner tone="bad" title={uiText("还不能提交")}>{renderBannerMessage(local, failure, failureIsServer)}</Banner>}
      <Facts items={[{label:'结算净额',value:money(st.net,st.currency)},{label:'不等票可申请',value:roomDataError?uiText('数据待核对'):money(room,st.currency)}]}/>
      <fieldset className="mist-form-lock mist-col" disabled={formLocked}>
        <Field label={uiText("申请金额")} required><TextInput aria-label={uiText("不等票申请金额")} disabled={formLocked} type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></Field>
        <Field label={uiText("未收票原因")} required><TextArea aria-label={uiText("未收票原因")} disabled={formLocked} rows={2} value={reason} onChange={e => setReason(e.target.value)} /></Field>
      </fieldset>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

/** 历史补登：系统上线前已付的款，按凭证补到计划这一期；不走审批，记录操作人。 */
export function BackfillDialog({ state, plan, busy, inFlight, allowed, isBillWritable, failure, failureIsServer, onClose, execute, onDone }: Common & { plan: PrepaymentPlanView; isBillWritable?: (bill: NonNullable<MistState['payables']>['bills'][number]) => boolean }) {
  const day = platformBusinessDate(businessNow()), bills = plan.stage === 'prepayment' ? [] : backfillBillOptions(state, plan.id).filter(o => !isBillWritable || isBillWritable(o.bill));
  const initialAmount = String(plan.available), initialBillId = bills[0]?.bill.id || '';
  const [amount, setAmount] = React.useState(initialAmount), [date, setDate] = React.useState(''), [reference, setReference] = React.useState(''), [billId, setBillId] = React.useState(initialBillId), [note, setNote] = React.useState(''), [local, setLocal] = React.useState(''), [accountId, setAccountId] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState(() => stableJson({ amount: initialAmount, date: '', reference: '', billId: initialBillId, note: '', accountId: '' }));
  const prevIdRef = React.useRef(plan.id);
  React.useEffect(() => {
    const nextBills = plan.stage === 'prepayment' ? [] : backfillBillOptions(state, plan.id).filter(o => !isBillWritable || isBillWritable(o.bill));
    if (prevIdRef.current !== plan.id) {
      prevIdRef.current = plan.id;
      const nextAmount = String(plan.available), nextBillId = nextBills[0]?.bill.id || '';
      setAmount(nextAmount); setDate(''); setReference(''); setBillId(nextBillId); setNote(''); setLocal(''); setAccountId('');
      setInitialSnapshot(stableJson({ amount: nextAmount, date: '', reference: '', billId: nextBillId, note: '', accountId: '' }));
    } else if (plan.stage !== 'prepayment' && billId && !nextBills.some(o => o.bill.id === billId)) {
      setBillId(nextBills[0]?.bill.id || '');
    }
  }, [plan.id, plan.stage, plan.available, state, isBillWritable, billId]);
  const hasPending = usePayableDialogPending();
  const unsaved = useUnsavedGuard({ dirty: allowed && !hasPending && stableJson({ amount, date, reference, billId, note, accountId }) !== initialSnapshot });
  const closeBusy = inFlight ?? busy;
  const prevAllowedRef = React.useRef(allowed);
  React.useEffect(() => {
    if (closeBusy) return;
    const had = prevAllowedRef.current;
    prevAllowedRef.current = allowed;
    if (had && !allowed) { unsaved.release(); onClose(); }
  }, [allowed, closeBusy, unsaved.release, onClose]);
  const requestClose = () => { if (!closeBusy) unsaved.guard(onClose); };
  const submit = () => {
    if (busy || !allowed || (plan.stage !== 'prepayment' && !bills.length)) return;
    const value = cents(amount);
    if (!(value > 0)) return setLocal('补登金额必须大于零。');
    if (value > Math.round(plan.available * 100)) return setLocal('补登金额超过计划剩余（已扣除申请和已补登）。');
    if (!date || !reference.trim()) return setLocal('请填写实际付款日期和付款凭证号。');
    if (!isCalendarDay(date)) return setLocal('实际付款日期格式无效（须为有效 YYYY-MM-DD）。');
    if (date > day) return setLocal('实际付款日期不能晚于今日。');
    if (plan.stage !== 'prepayment') {
      const selectedBill = bills.find(o => o.bill.id === billId);
      if (!billId || !selectedBill) return setLocal('进度款 / 尾款须对应已登记的供应商票据。');
      if (value > Math.round(selectedBill.room * 100)) return setLocal('补登金额不能超过该票据可补登余额。');
    }
    const validAccountId = accountId && payingAccounts(state, plan.currency, date).some(a => a.id === accountId) ? accountId : '';
    setLocal(''); execute({ type: 'payable.payment.backfill', payload: { planId: plan.id, date, amount: value / 100, reference, note, ...(validAccountId ? { accountId: validAccountId } : {}), ...(plan.stage !== 'prepayment' ? { billId } : {}) } }, r => { unsaved.release(); onDone(r); });
  };
  const message = local || failure;
  const formLocked = busy || !allowed;
  return <><Dialog open onClose={requestClose} width={620} title={uiText("历史付款补登")} description={ui`${plan.code} · ${paymentPlanStageLabel(plan.stage)} · ${plan.purchaseCode} · 剩余 ${money(plan.available, plan.currency)}。只用于系统上线前已经付掉的款：不再走付款申请和审批，补登记录标“历史补登”并留操作人，错了可冲回。`} preserveDescription
    footer={<><Button disabled={closeBusy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={closeBusy} disabled={formLocked || (plan.stage !== 'prepayment' && !bills.length)} data-ai-guide="finance.payment-plan.confirm" data-ai-guide-label={uiText("确认补登")} onClick={submit}>{uiText("确认补登")}</Button></>}>
    <div className="mist-col">
      {message && <Banner tone="bad" title={uiText("还不能补登")}>{renderBannerMessage(local, failure, failureIsServer)}</Banner>}
      <fieldset className="mist-form-lock mist-col" disabled={formLocked}>
        {plan.stage !== 'prepayment' && (bills.length ? <Field label={uiText("对应票据")} required><Select aria-label={uiText("对应票据")} disabled={formLocked} value={billId} options={bills.map(o => ({ value: o.bill.id, label: ui`${o.bill.code} · 发票 ${o.bill.invoiceNo} · 可补登 ${money(o.room, o.bill.currency)}`, preserveLabel: true }))} onChange={e => setBillId(e.target.value)} /></Field>
          : <Banner tone="warn" title={uiText("没有可对应的票据")}>{uiText("进度款 / 尾款补登须对应这张合同已登记、还有未付余额的供应商票据；请先登记票据。")}</Banner>)}
        <FormGrid>
          <Field label={uiText("补登金额")} required><TextInput aria-label={uiText("补登金额")} disabled={formLocked} type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></Field>
          <Field label={uiText("实际付款日期")} required><TextInput aria-label={uiText("实际付款日期")} disabled={formLocked} type="date" max={day} value={date} onChange={e => { const nextDate = e.target.value; setDate(nextDate); if (accountId && !payingAccounts(state, plan.currency, nextDate).some(a => a.id === accountId)) setAccountId(''); }} /></Field>
        </FormGrid>
        <Field label={uiText("付款凭证号 / 银行流水号")} required><TextInput aria-label={uiText("付款凭证号")} disabled={formLocked} value={reference} onChange={e => setReference(e.target.value)} /></Field>
        <PayingAccountField state={state} currency={plan.currency} date={date} value={accountId} disabled={formLocked} onChange={setAccountId} />
        <Field label={uiText("补登说明")}><TextArea aria-label={uiText("补登说明")} disabled={formLocked} rows={2} value={note} onChange={e => setNote(e.target.value)} /></Field>
      </fieldset>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

/** 审批规则前登记的旧付款：事后对应到付款计划，用于计划的已付跟踪。 */
export function PlanLinkDialog({ state, payment, busy, inFlight, allowed, canReadSuppliers = true, isPurchaseWritable, failure, failureIsServer, onClose, execute, onDone }: Common & { payment: SupplierPaymentView; canReadSuppliers?: boolean; isPurchaseWritable?: (purchaseId?: string) => boolean }) {
  const options = legacyPaymentPlanOptions(state, payment).filter(p => !isPurchaseWritable || isPurchaseWritable(p.purchaseId));
  const initialPlanId = options[0]?.id || '';
  const [planId, setPlanId] = React.useState(initialPlanId), [note, setNote] = React.useState(''), [local, setLocal] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState(() => stableJson({ planId: initialPlanId, note: '' }));
  const prevIdRef = React.useRef(payment.id);
  React.useEffect(() => {
    const nextOptions = legacyPaymentPlanOptions(state, payment).filter(p => !isPurchaseWritable || isPurchaseWritable(p.purchaseId));
    if (prevIdRef.current !== payment.id) {
      prevIdRef.current = payment.id;
      const nextPlanId = nextOptions[0]?.id || '';
      setPlanId(nextPlanId); setNote(''); setLocal('');
      setInitialSnapshot(stableJson({ planId: nextPlanId, note: '' }));
    } else if (planId && !nextOptions.some(p => p.id === planId)) {
      setPlanId(nextOptions[0]?.id || '');
    }
  }, [payment.id, payment, state, isPurchaseWritable, planId]);
  const hasPending = usePayableDialogPending();
  const unsaved = useUnsavedGuard({ dirty: allowed && !hasPending && stableJson({ planId, note }) !== initialSnapshot });
  const closeBusy = inFlight ?? busy;
  const prevAllowedRef = React.useRef(allowed);
  React.useEffect(() => {
    if (closeBusy) return;
    const had = prevAllowedRef.current;
    prevAllowedRef.current = allowed;
    if (had && !allowed) { unsaved.release(); onClose(); }
  }, [allowed, closeBusy, unsaved.release, onClose]);
  const requestClose = () => { if (!closeBusy) unsaved.guard(onClose); };
  const submit = () => { if (busy || !allowed || !options.length) return; if (!planId || !options.some(p => p.id === planId)) return setLocal('请选择付款计划。'); setLocal(''); execute({ type: 'payable.payment.plan', payload: { supplierPaymentId: payment.id, planId, note } }, r => { unsaved.release(); onDone(r); }); };
  const message = local || failure;
  const formLocked = busy || !allowed;
  const displayPaymentSupplier = canReadSuppliers ? payment.supplier : uiText('已隐藏');
  return <><Dialog open onClose={requestClose} width={600} title={uiText("旧付款对应付款计划")} description={ui`${payment.code} · ${displayPaymentSupplier} · ${money(payment.amount, payment.currency)}。审批规则前登记的付款，对应后计入计划的已付；不改变付款和分配。`} preserveDescription
    footer={<><Button disabled={closeBusy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={closeBusy} disabled={formLocked || !options.length} data-ai-guide="finance.payment-link.confirm" data-ai-guide-label={uiText("确认对应")} onClick={submit}>{uiText("确认对应")}</Button></>}>
    <div className="mist-col">
      {message && <Banner tone="bad" title={uiText("还不能对应")}>{renderBannerMessage(local, failure, failureIsServer)}</Banner>}
      <fieldset className="mist-form-lock mist-col" disabled={formLocked}>
        {options.length ? <Field label={uiText("付款计划")} required><Select aria-label={uiText("付款计划")} disabled={formLocked} value={planId} options={options.map(p => ({ value: p.id, label: `${p.code} · ${uiText(paymentPlanStageLabel(p.stage || 'prepayment'))} · ${p.purchaseCode} · ${money(p.amount, p.currency)}`, preserveLabel: true }))} onChange={e => setPlanId(e.target.value)} /></Field>
          : <Banner tone="warn" title={uiText("没有可对应的计划")}>{uiText("须为同一供应商、同币种的有效计划：预付款计划对应同合同的预付款，进度款 / 尾款计划须这笔付款已分配到该合同的票据，且计划剩余额度足够。")}</Banner>}
        <Field label={uiText("对应说明")}><TextArea aria-label={uiText("对应说明")} disabled={formLocked} rows={2} value={note} onChange={e => setNote(e.target.value)} /></Field>
      </fieldset>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

/** 付款列表“分配情况”列：先付款显示是否已收票。 */
export function advancePill(p: SupplierPaymentView) {
  if (p.dataError) return <Pill tone="bad">{uiText('数据待核对')}</Pill>;
  return p.aheadOpen > 0 ? <Pill tone={p.aheadOverdue ? 'bad' : 'warn'}>{uiText(p.aheadOverdue ? `超 ${ADVANCE_INVOICE_REMIND_DAYS} 天未收票` : '已付未收票')}</Pill> : <span className="mist-note">{uiText("已随票抵扣")}</span>;
}
