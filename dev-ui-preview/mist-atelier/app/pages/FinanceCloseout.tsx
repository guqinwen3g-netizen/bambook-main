import {PayableDialog as Dialog, usePayableDialogPending} from './PayableDialog';
import { interfaceLocale, uiText, ui, uiUnit } from '../../../../services/interfaceLanguage';
import {businessNow, safeBusinessDate} from '../runtime/businessClock';
/** 应付收尾：发票先于结算到达的暂挂票据关联结算、索赔工厂扣款抵应付、短交最终结算后剩余预付的退款 / 转抵。
 *  都是财务对已登记事实的处理；错误由冲回更正，原记录保留。 */
import React from 'react';
import { Banner, Button, Facts, Field, FormGrid, Mono, Pill, Select, TextArea, TextInput } from '../../../../components/mist';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { billRequestedUnpaidMinor, deductibleRecoveries, invoiceableSettlements, prepaymentTransferTargets, purchasePrepaymentReadback, type PayableBillView, type PayablesCommand, type PrepaymentMove, type SupplierDeduction } from '../../../../server/src/shared/mistPayables';
import { parseMoneyMinor } from '../../../../server/src/shared/mistReconcileMath';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { useOptionalMistSession } from '../runtime/auth';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { DetailBlock } from './modules/pageKit';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { FieldGroup } from './FinanceSettlements';

const money = (amount: number, currency: string) => `${Number.isFinite(amount) ? amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'} ${currency}`;
const cents = (value: string) => parseMoneyMinor(value) ?? NaN;
const fmtDay = (at?: string) => safeBusinessDate(at);
const fmtQty = (qty: number, unit?: string | null) => { const u = uiUnit(unit); return u ? `${qty} ${u}` : `${qty}`; };
type Execute = (command: PayablesCommand, done: (result: Record<string, unknown>) => void) => void;
type Common = { state: MistState; busy: boolean; inFlight?: boolean; allowed: boolean; failure: string; failureIsServer?: boolean; onClose: () => void; execute: Execute; onDone: () => void };
const renderBannerMessage = (local: string, failure: string, failureIsServer?: boolean) => <span>{local ? uiText(local) : failureIsServer === false ? uiText(failure) : failure}</span>;

/** 暂挂票据关联已确认结算：每个待关联合同行选一笔结算，结算未开票额须覆盖本行金额。 */
export function BillLinkDialog({ bill, state, busy, inFlight, allowed, failure, failureIsServer, onClose, execute, onDone }: Common & { bill: PayableBillView }) {
  const rows = bill.lines.filter(l => l.awaitingSettlement && !l.settlementId);
  const buildDefaults = () => Object.fromEntries(rows.map(l => [l.purchaseId, invoiceableSettlements(state, l.purchaseId).find(o => o.left >= l.amount)?.settlement.id || '']));
  const [links, setLinks] = React.useState<Record<string, string>>(buildDefaults), [local, setLocal] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState(() => stableJson(buildDefaults()));
  React.useEffect(() => {
    const next = buildDefaults();
    setLocal('');
    setLinks(next);
    setInitialSnapshot(stableJson(next));
  }, [bill.id]);
  const hasPending = usePayableDialogPending();
  const unsaved = useUnsavedGuard({ dirty: allowed && !hasPending && stableJson(links) !== initialSnapshot });
  const closeBusy = inFlight ?? busy;
  const prevAllowedRef = React.useRef(allowed);
  React.useEffect(() => {
    if (closeBusy) return;
    const had = prevAllowedRef.current;
    prevAllowedRef.current = allowed;
    if (had && !allowed) { unsaved.release(); onClose(); }
  }, [allowed, closeBusy, unsaved.release, onClose]);
  const requestClose = () => { if (!closeBusy) unsaved.guard(onClose); };
  const chosen = rows.filter(l => links[l.purchaseId]);
  const submit = () => {
    if (busy || !allowed) return;
    if (!chosen.length) return setLocal('请至少给一个合同行选择已确认结算。');
    setLocal(''); execute({ type: 'payable.bill.link', payload: { id: bill.id, links: chosen.map(l => ({ purchaseId: l.purchaseId, settlementId: links[l.purchaseId] })) } }, () => { unsaved.release(); onDone(); });
  };
  const message = local || failure;
  const formLocked = busy || !allowed;
  return <><Dialog open onClose={requestClose} width={680} title={uiText("关联结算")} description={[bill.code,bill.invoiceNo].join(' · ')} preserveDescription
    footer={<><Button disabled={closeBusy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={closeBusy} disabled={formLocked} onClick={submit}>{uiText("确认关联")}</Button></>}>
    <div className="mist-col">
      {message && <Banner tone="bad" title={uiText("还不能关联")}>{renderBannerMessage(local, failure, failureIsServer)}</Banner>}
      <fieldset className="mist-form-lock mist-col" disabled={formLocked}>
        <FieldGroup label={uiText("待关联的合同行")} required>
          <div className="mist-col">{rows.map(l => { const options = invoiceableSettlements(state, l.purchaseId); return <div className="mist-row mist-module-actions" key={l.purchaseId} data-link-line={l.purchaseId}>
            <Mono>{l.purchaseCode}</Mono><span className="mist-note">{uiText("本票 ")}{money(l.amount, bill.currency)}</span><span className="mist-spacer" />
            {options.length ? <Select aria-label={ui`${l.purchaseCode} 关联结算`} disabled={formLocked} value={links[l.purchaseId] || ''} options={[{ value: '', label: '暂不关联' }, ...options.map(o => ({ value: o.settlement.id, label: `${o.settlement.code} · ${uiText("可关联")} ${money(o.left, o.settlement.currency)}${o.left < l.amount ? ` · ${uiText('不足')}` : ''}`, preserveLabel: true }))]} onChange={e => setLinks({ ...links, [l.purchaseId]: e.target.value })} />
              : <span className="mist-note">{uiText("还没有已确认、未开票的结算")}</span>}
          </div>; })}</div>
        </FieldGroup>
      </fieldset>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

/** 索赔扣款：工厂已同意“从货款中扣”（或组合方式）的追偿，按票据登记扣款，减少该票未付。 */
export function DeductionDialog({ bill, state, busy, inFlight, allowed, canReadSuppliers = true, failure, failureIsServer, onClose, execute, onDone }: Common & { bill: PayableBillView; canReadSuppliers?: boolean }) {
  let options: ReturnType<typeof deductibleRecoveries> = [];
  let room = 0;
  let dataError = false;
  try {
    options = deductibleRecoveries(state, bill.supplierId, bill.currency);
    room = Math.max(0, Math.round(bill.open * 100) - billRequestedUnpaidMinor(state, bill.id));
  } catch {
    options = [];
    room = 0;
    dataError = true;
  }
  const initialPick = options[0]?.recovery.id || '';
  const initialRow = options.find(o => o.recovery.id === initialPick);
  const initialAmount = initialRow ? String(Math.min(Math.round(initialRow.left * 100), room) / 100) : '';
  const [pick, setPick] = React.useState(initialPick), [amount, setAmount] = React.useState(initialAmount), [reference, setReference] = React.useState(''), [note, setNote] = React.useState(''), [local, setLocal] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState(() => stableJson({ pick: initialPick, amount: initialAmount, reference: '', note: '' }));
  const row = options.find(o => o.recovery.id === pick);
  const prevBillRef = React.useRef(bill.id);
  React.useEffect(() => {
    setLocal('');
    if (prevBillRef.current !== bill.id) {
      prevBillRef.current = bill.id;
      const nextPick = options[0]?.recovery.id || '';
      const nextRow = options.find(o => o.recovery.id === nextPick);
      const nextAmount = nextRow ? String(Math.min(Math.round(nextRow.left * 100), room) / 100) : '';
      setPick(nextPick);
      setAmount(nextAmount);
      setReference('');
      setNote('');
      setInitialSnapshot(stableJson({ pick: nextPick, amount: nextAmount, reference: '', note: '' }));
      return;
    }
    setAmount(row ? String(Math.min(Math.round(row.left * 100), room) / 100) : '');
  }, [pick, bill.id]);
  const hasPending = usePayableDialogPending();
  const unsaved = useUnsavedGuard({ dirty: allowed && !hasPending && stableJson({ pick, amount, reference, note }) !== initialSnapshot });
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
    if (busy || !allowed || dataError) return;
    const value = cents(amount);
    if (!row) return setLocal('请选择要扣的工厂追偿。');
    if (!(value > 0)) return setLocal('扣款金额必须大于零。');
    if (value > Math.round(row.left * 100)) return setLocal('扣款金额超过该追偿还可扣的金额。');
    if (value > room) return setLocal('扣款金额超过本票可扣金额（未付扣除待付申请）。');
    if (!reference.trim()) return setLocal('请填写扣款依据，例如扣款通知或对账单编号。');
    setLocal(''); execute({ type: 'payable.deduction.register', payload: { recoveryId: row.recovery.id, billId: bill.id, amount: value / 100, reference, note } }, () => { unsaved.release(); onDone(); });
  };
  const message = local || failure;
  const formLocked = busy || !allowed || dataError;
  const billSupplierLabel = canReadSuppliers ? bill.supplier : uiText('已隐藏');
  return <><Dialog open onClose={requestClose} width={640} title={uiText("登记索赔扣款")} description={dataError ? ui`${bill.code} · ${billSupplierLabel} · ${uiText('数据待核对')}` : ui`${bill.code} · ${billSupplierLabel} · 可扣 ${money(room / 100, bill.currency)}（未付扣除待付申请）。扣满工厂同意金额后，索赔里的追偿自动记为已落实。`} preserveDescription
    footer={<><Button disabled={closeBusy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={closeBusy} disabled={formLocked} onClick={submit}>{uiText("登记扣款")}</Button></>}>
    <div className="mist-col">
      {dataError && <Banner tone="bad" title={uiText("数据待核对")}>{uiText("票据或追偿金额数据异常，暂不能登记扣款。")}</Banner>}
      {message && <Banner tone="bad" title={uiText("还不能登记")}>{renderBannerMessage(local, failure, failureIsServer)}</Banner>}
      <fieldset className="mist-form-lock mist-col" disabled={formLocked}>
        <Field label={uiText("工厂追偿")} required><Select aria-label={uiText("工厂追偿")} disabled={formLocked} value={pick} options={[{ value: '', label: '请选择' }, ...options.map(o => { const base = ui`${o.claimCode} · 同意 ${money(o.recovery.agreed || 0, o.recovery.currency)} · 还可扣 ${money(o.left, o.recovery.currency)}`; return { value: o.recovery.id, label: o.recovery.method === 'mixed' ? `${base} · ${uiText('组合方式')}` : base, preserveLabel: true }; })]} onChange={e => setPick(e.target.value)} /></Field>
        {row && row.deducted > 0 && <span className="mist-note">{uiText("该追偿已在应付中扣 ")}{money(row.deducted, row.recovery.currency)}。</span>}
        <FormGrid>
          <Field label={uiText("扣款金额")} required><TextInput aria-label={uiText("扣款金额")} disabled={formLocked} type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></Field>
          <Field label={uiText("扣款依据")} required hint={uiText("扣款通知 / 对账单编号")}><TextInput aria-label={uiText("扣款依据")} disabled={formLocked} value={reference} onChange={e => setReference(e.target.value)} /></Field>
        </FormGrid>
        <Field label={uiText("备注")}><TextArea aria-label={uiText("扣款备注")} disabled={formLocked} rows={2} value={note} onChange={e => setNote(e.target.value)} /></Field>
      </fieldset>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

/** 剩余预付处理：退款（供应商退回到账）或转抵到同一供应商的其他合同。 */
export function PrepaymentMoveDialog({ kind, purchaseId, state, busy, inFlight, allowed, canReadSuppliers = true, isPurchaseWritable, failure, failureIsServer, onClose, execute, onDone }: Common & { kind: 'refund' | 'transfer'; purchaseId: string; canReadSuppliers?: boolean; isPurchaseWritable?: (purchaseId?: string) => boolean }) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskCloseoutText = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : (raw || ''));
  const po = state.fulfillment.purchases.find(p => p.id === purchaseId), day = platformBusinessDate(businessNow());
  let r: ReturnType<typeof purchasePrepaymentReadback> | null = null;
  let targets: ReturnType<typeof prepaymentTransferTargets> = [];
  let dataError = false;
  try {
    r = purchasePrepaymentReadback(state, purchaseId);
    targets = prepaymentTransferTargets(state, purchaseId).filter(t => !isPurchaseWritable || isPurchaseWritable(t.id));
  } catch {
    r = null;
    targets = [];
    dataError = true;
  }
  const available = r?.available ?? 0;
  const defaultTarget = (targets.find(t => t.id === po?.cancellation?.targetPurchaseId) || targets[0])?.id || '';
  const [amount, setAmount] = React.useState(dataError ? '' : String(available)), [date, setDate] = React.useState(day), [reference, setReference] = React.useState(''), [target, setTarget] = React.useState(defaultTarget), [reason, setReason] = React.useState(''), [local, setLocal] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState(() => stableJson({ amount: dataError ? '' : String(available), date: day, reference: '', target: defaultTarget, reason: '' }));
  const prevKeyRef = React.useRef(`${purchaseId}:${kind}`);
  React.useEffect(() => {
    const key = `${purchaseId}:${kind}`;
    if (prevKeyRef.current === key) return;
    prevKeyRef.current = key;
    const nextAmount = dataError ? '' : String(available);
    setAmount(nextAmount);
    setDate(day);
    setReference('');
    setTarget(defaultTarget);
    setReason('');
    setLocal('');
    setInitialSnapshot(stableJson({ amount: nextAmount, date: day, reference: '', target: defaultTarget, reason: '' }));
  }, [purchaseId, kind, available, dataError, day, defaultTarget]);
  const hasPending = usePayableDialogPending();
  const unsaved = useUnsavedGuard({ dirty: allowed && !hasPending && !!po && stableJson({ amount, date, reference, target, reason }) !== initialSnapshot });
  const closeBusy = inFlight ?? busy;
  const prevAllowedRef = React.useRef(allowed);
  React.useEffect(() => {
    if (closeBusy) return;
    const had = prevAllowedRef.current;
    prevAllowedRef.current = allowed;
    if (had && !allowed) { unsaved.release(); onClose(); }
  }, [allowed, closeBusy, unsaved.release, onClose]);
  const requestClose = () => { if (!closeBusy) unsaved.guard(onClose); };
  if (!po) return null;
  const submit = () => {
    if (busy || !allowed || dataError) return;
    const value = cents(amount);
    if (!(value > 0)) return setLocal('金额必须大于零。');
    if (value > Math.round(available * 100)) return setLocal('金额超过合同剩余预付。');
    if (!reason.trim()) return setLocal(kind === 'refund' ? '请填写退款说明。' : '请填写转抵依据，例如双方邮件确认。');
    if (kind === 'refund') {
      if (!date || !reference.trim()) return setLocal('请填写到账日期和银行流水号。');
      if (!isCalendarDay(date)) return setLocal('到账日期格式无效。');
      if (date > day) return setLocal('到账日期不能晚于今日。');
      setLocal(''); execute({ type: 'payable.prepayment.refund', payload: { purchaseId, amount: value / 100, date, reference, reason } }, () => { unsaved.release(); onDone(); }); return;
    }
    if (!target || !targets.some(t => t.id === target)) return setLocal('请选择有效的转入合同。');
    setLocal(''); execute({ type: 'payable.prepayment.transfer', payload: { purchaseId, targetPurchaseId: target, amount: value / 100, reason } }, () => { unsaved.release(); onDone(); });
  };
  const message = local || failure;
  const formLocked = busy || !allowed || dataError;
  const poSupplierLabel = canReadSuppliers ? po.supplier : uiText('已隐藏');
  return <><Dialog open onClose={requestClose} width={620} title={uiText(kind === 'refund' ? '登记剩余预付退款' : '剩余预付转抵到其他合同')} description={dataError ? ui`${po.code} · ${poSupplierLabel} · ${uiText('数据待核对')}` : ui`${po.code} · ${poSupplierLabel} · 剩余预付 ${money(available, po.currency)}。${uiText(kind === 'refund' ? '供应商退回的钱到账后登记，记一笔收款（负数付款）。' : '转入同一供应商、同币种、未最终结算的合同，在该合同结算时抵扣。')}`} preserveDescription
    footer={<><Button disabled={closeBusy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={closeBusy} disabled={formLocked || (kind === 'transfer' && !targets.length)} onClick={submit}>{uiText(kind === 'refund' ? '登记退款' : '确认转抵')}</Button></>}>
    <div className="mist-col">
      {dataError && <Banner tone="bad" title={uiText("数据待核对")}>{uiText("合同预付金额数据异常，暂不能办理退款或转抵。")}</Banner>}
      {message && <Banner tone="bad" title={uiText("还不能保存")}>{renderBannerMessage(local, failure, failureIsServer)}</Banner>}
      <fieldset className="mist-form-lock mist-col" disabled={formLocked}>
        {kind === 'transfer' && (targets.length ? <Field label={uiText("转入合同")} required><Select aria-label={uiText("转入合同")} disabled={formLocked} value={target} options={targets.map(t => ({ value: t.id, label: `${t.code} · ${maskCloseoutText(t.description)} · ${fmtQty(t.quantity, t.unit)}`, preserveLabel: true }))} onChange={e => setTarget(e.target.value)} /></Field>
          : <Banner tone="warn" title={uiText("没有可转入的合同")}>{uiText("这家供应商没有其他已批准、同币种、未最终结算的合同；可改为登记退款。")}</Banner>)}
        <FormGrid>
          <Field label={uiText(kind === 'refund' ? '退款金额' : '转抵金额')} required><TextInput aria-label={uiText(kind === 'refund' ? '退款金额' : '转抵金额')} disabled={formLocked} type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></Field>
          {kind === 'refund' && <Field label={uiText("到账日期")} required><TextInput aria-label={uiText("到账日期")} disabled={formLocked} type="date" max={day} value={date} onChange={e => setDate(e.target.value)} /></Field>}
        </FormGrid>
        {kind === 'refund' && <Field label={uiText("银行流水号 / 参考号")} required><TextInput aria-label={uiText("退款流水号")} disabled={formLocked} value={reference} onChange={e => setReference(e.target.value)} /></Field>}
        <Field label={uiText(kind === 'refund' ? '退款说明' : '转抵依据')} required><TextArea aria-label={uiText(kind === 'refund' ? '退款说明' : '转抵依据')} disabled={formLocked} rows={2} value={reason} onChange={e => setReason(e.target.value)} /></Field>
      </fieldset>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

/** 合同预付去向：已付、已抵扣、退款、转入转出与剩余；最终结算后才可退款或转抵。 */
export function PrepaymentResidual({ state, purchaseId, busy, canRefund, canMove, onRefund, onTransfer, onReverse }: { state: MistState; purchaseId: string; busy: boolean; canRefund: boolean; canMove: boolean; onRefund: () => void; onTransfer: () => void; onReverse: (move: PrepaymentMove) => void }) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskResidualText = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : (raw || ''));
  const po = state.fulfillment.purchases.find(p => p.id === purchaseId), cur = po?.currency || '';
  if (!po) return null;
  let r: ReturnType<typeof purchasePrepaymentReadback>;
  try {
    r = purchasePrepaymentReadback(state, purchaseId);
  } catch {
    return <DetailBlock title={uiText("合同预付去向")}>
      <Banner variant="status" tone="bad" title={uiText('数据待核对')}>{uiText('合同预付数据异常，请核对预付记录。')}</Banner>
    </DetailBlock>;
  }
  if (r.paid <= 0 && r.transferredIn <= 0 && !r.moves.length) return null;
  const closed = r.residualAfterFinal > 0 || r.moves.some(m => m.purchaseId === purchaseId);
  return <DetailBlock title={uiText("合同预付去向")}>
    <Facts items={[{ label: '已付预付', value: money(r.paid, cur) }, ...(r.transferredIn ? [{ label: '其他合同转入', value: money(r.transferredIn, cur) }] : []), { label: '结算已抵扣', value: money(r.applied, cur) }, ...(r.refunded ? [{ label: '供应商已退回', value: money(r.refunded, cur) }] : []), ...(r.transferredOut ? [{ label: '已转抵到其他合同', value: money(r.transferredOut, cur) }] : []), { label: '剩余预付', value: money(r.available, cur) }]} />
    {r.cancelled && <Banner variant="status" tone={r.available > 0 ? 'warn' : 'neutral'} title={uiText("合同已取消")}>{r.cancelled.actor} · {fmtDay(r.cancelled.at)} · {maskResidualText(r.cancelled.reason).replace(/[.。]+$/, '')}{interfaceLocale() === 'en-US' ? '. ' : '。'}{r.cancelled.prepayment === 'refund' ? (r.available > 0 ? ui`业务员选择让工厂退款：待退回 ${money(r.available, cur)}，到账后登记退款。` : uiText('业务员选择让工厂退款：已全部退回。')) : r.cancelled.prepayment === 'transfer' ? (r.available > 0 ? ui`业务员选择转抵到 ${r.cancelled.targetPurchaseCode}，请财务办理转抵 ${money(r.available, cur)}。` : ui`业务员选择转抵到 ${r.cancelled.targetPurchaseCode}，已处理完毕。`) : uiText('取消时没有已付预付。')}</Banner>}
    {r.residualAfterFinal > 0 && !r.cancelled && <Banner variant="notice" tone="warn" title={uiText("最终结算后仍有剩余预付")}>{uiText("请确认退款到账后登记，或转抵其他合同。")}</Banner>}
    {r.moves.map(m => { const out = m.purchaseId === purchaseId; const allowReverse = m.kind === 'refund' ? canRefund : canMove; return <div className="mist-row mist-module-actions" key={m.id} data-prepayment-move={m.id}><Mono>{m.code}</Mono>
      <span className="mist-note">{m.kind === 'refund' ? ui`退款 · ${m.date} · ${maskResidualText(m.reference)}` : out ? ui`转抵到 ${m.targetPurchaseCode}` : ui`由 ${m.purchaseCode} 转入`} · {m.actor} · {fmtDay(m.at)}</span><span className="mist-spacer" />
      <span className="mist-num">{out ? '−' : '+'}{money(m.amount, m.currency)}</span>
      {m.reversed ? <Pill tone="neutral">{uiText("已冲回")}</Pill> : out && <Button size="sm" disabled={busy || !allowReverse} title={uiText(!allowReverse ? (m.kind === 'refund' ? '需要付款登记和核销权限' : '需要核销权限（财务）') : undefined)} onClick={() => onReverse(m)}>{uiText("冲回")}</Button>}</div>; })}
    {closed && r.available > 0 && <div className="mist-row" style={{ flexWrap: 'wrap' }}>
      <Button size="sm" disabled={busy || !canRefund} title={uiText(!canRefund ? '需要付款登记和核销权限' : undefined)} onClick={onRefund}>{uiText("登记退款")}</Button>
      <Button size="sm" disabled={busy || !canMove} title={uiText(!canMove ? '需要核销权限（财务）' : undefined)} onClick={onTransfer}>{uiText("转抵到其他合同")}</Button></div>}
  </DetailBlock>;
}

/** 票据上的索赔扣款明细。 */
export function DeductionList({ rows, state, busy, canReverse, onReverse, onClaim }: { rows: SupplierDeduction[]; state?: MistState; busy: boolean; canReverse: boolean; onReverse: (d: SupplierDeduction) => void; onClaim?: (claimId: string) => void }) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskRef = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : (raw || ''));
  if (!rows.length) return null;
  return <DetailBlock title={uiText("索赔扣款")}>{rows.map(d => <div className="mist-row mist-module-actions" key={d.id} data-deduction={d.id} style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}><div className="mist-row" style={{ flex: '1 1 240px', minWidth: 0, gap: 8 }}><Mono>{d.code}</Mono><span className="mist-note">{d.claimCode} · {maskRef(d.reference)} · {d.actor} · {fmtDay(d.at)}</span></div><div className="mist-row" style={{ flex: '0 0 auto', marginLeft: 'auto', gap: 8, flexWrap: 'nowrap' }}><span className="mist-num">{money(d.amount, d.currency)}</span>
    {d.reversed ? <Pill tone="neutral">{uiText("已冲回")}</Pill> : <Button size="sm" disabled={busy || !canReverse} title={uiText(!canReverse ? '需要核销权限（财务）' : undefined)} onClick={() => onReverse(d)}>{uiText("冲回扣款")}</Button>}
    {onClaim && <Button size="sm" onClick={() => onClaim(d.claimId)}>{uiText("查看案件")}</Button>}</div></div>)}</DetailBlock>;
}
