import {PayableDialog as Dialog, usePayableDialogPending} from './PayableDialog';
import { interfaceLocale, uiText, ui, uiUnit } from '../../../../services/interfaceLanguage';
/** 供应商结算：业务员按实际收货提交 → 财务复核确认并决定预付抵扣 → 发票到后关联结算登记票据。
 *  拒收不计结算；争议 / 未确认扣款单列，不自动抵减。抵扣建议按结算数量比例，最后一次结算扫尾；调整须写原因。 */
import React from 'react';
import { Banner, Button, Checkbox, Facts, Field, Mono, ObjectCell, Pill, Select, SignaturePad, TextArea, TextInput, type Column, type SignatureValue, type Tone } from '../../../../components/mist';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { parseMoneyMinor } from '../../../../server/src/shared/mistReconcileMath';
import { purchaseLineAmountMinor } from '../../../../server/src/shared/mistWorkspacePure';
import { safeBusinessDate } from '../runtime/businessClock';
import { receiptReturnedQuantity } from '../../../../server/src/shared/mistFulfillment';
import { fabricStageBalance } from '../../../../server/src/shared/mistFabricStage';
import { materialDeliveryRows } from '../../../../server/src/shared/mistInternalFabric';
import { prepaymentMoves, purchaseContractMinor, purchasePrepaymentReadback, payableSources, settlementReceipts, settlementSuggestedPrepaymentMinor, shortClosureBlocker, type PayablesCommand, type SettlementView, settlementHasLiveAdvance } from '../../../../server/src/shared/mistPayables';
import { ActionBar, DetailBlock, DetailBody } from './modules/pageKit';
import { DraftFiles, RecordFiles } from './modules/fulfillmentKit';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { useStableKeys } from './modules/useStableKeys';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';

const money = (amount: number, currency: string) => Number.isFinite(amount) ? `${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}` : '—';
const unitPrice = (amount: number, currency: string) => Number.isFinite(amount) ? `${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${currency}` : '—';
const safePurchaseContractMinor = (po: Parameters<typeof purchaseContractMinor>[0]): number | null => { try { return purchaseContractMinor(po); } catch { return null; } };
const safePurchaseLineMinor = (qty: number, price: number): number | null => { try { return purchaseLineAmountMinor(qty, price); } catch { return null; } };
const cents = (value: string) => parseMoneyMinor(value) ?? NaN;
const fmtDay = (at?: string) => safeBusinessDate(at);
const fmtQty = (qty: number, unit?: string | null) => { const u = uiUnit(unit); return u ? `${qty} ${u}` : `${qty}`; };
const fmtUnitSuffix = (unit?: string | null) => { const u = uiUnit(unit); return u ? ` ${u}` : ''; };
export const SETTLEMENT_STATE: Record<SettlementView['state'], { tone: Tone; label: string }> = { pending: { tone: 'warn', label: '待财务复核' }, confirmed: { tone: 'ok', label: '已确认' }, returned: { tone: 'bad', label: '已退回' }, cancelled: { tone: 'neutral', label: '已撤回' }, reversed: { tone: 'neutral', label: '已冲回' } };
function receiptQcStatus(state: MistState | null, receiptId: string): { label: string; tone: Tone } | null {
  if (!state) return null;
  const tasks = state.fulfillment.qcTasks.filter(t => t.kind === 'incoming' && t.incoming?.receiptId === receiptId);
  if (!tasks.length) return null;
  if (tasks.every(t => !!t.incoming?.releasedAt)) return { label: '来料 QC 已放行', tone: 'ok' };
  const latest = (t: (typeof tasks)[number]) => state.fulfillment.qcReports.find(rep => rep.id === t.reportIds.at(-1));
  if (tasks.some(t => latest(t)?.result === 'reject')) return { label: '来料 QC 未通过', tone: 'bad' };
  if (tasks.some(t => { const res = latest(t)?.result; return res === 'pass' || res === 'conditional'; })) return { label: '来料 QC 已通过 · 待放行', tone: 'accent' };
  return { label: '待来料检验', tone: 'warn' };
}

export function settlementColumns(canReadSuppliers = true): Column<SettlementView>[] {
  return [
    { key: 'code', header: '结算 / 合同', width: 'minmax(170px,1.4fr)', render: r => <ObjectCell name={<Mono preserve>{r.code}</Mono>} meta={`${r.purchaseCode} · ${canReadSuppliers ? r.supplier : uiText('已隐藏')}${r.final ? ` · ${uiText('最终结算')}` : ''}`} /> },
    { key: 'qty', header: '实收结算', width: '120px', align: 'right', hideOnMobile: true, render: r => <span className="mist-num">{fmtQty(r.quantity, r.unit)}</span> },
    { key: 'amount', header: '结算金额', width: '140px', align: 'right', render: r => <span className="mist-num">{money(r.amount, r.currency)}</span> },
    { key: 'pre', header: '预付抵扣', width: '140px', align: 'right', hideOnMobile: true, render: r => r.dataError ? <span className="mist-note">—</span> : r.state === 'confirmed' ? <span className="mist-num">{money(r.confirmation?.prepaymentApplied || 0, r.currency)}</span> : r.state === 'pending' && r.suggested > 0 ? <span className="mist-note">{uiText("建议 ")}{money(r.suggested, r.currency)}</span> : '—' },
    { key: 'state', header: '状态', width: '104px', render: r => r.dataError ? <Pill tone="bad">{uiText('数据待核对')}</Pill> : <Pill tone={SETTLEMENT_STATE[r.state].tone}>{uiText(SETTLEMENT_STATE[r.state].label)}</Pill> },
  ];
}

function SettlementContractContext({ state, purchaseId, compact = false }: { state: MistState | null; purchaseId: string; compact?: boolean }) {
  const purchase = state?.fulfillment?.purchases?.find(p => p.id === purchaseId);
  if (!state || !purchase) return null;
  const settledQty = Math.round((state.payables?.settlements || []).filter(row => row.purchaseId === purchase.id && row.state === 'confirmed').reduce((sum, row) => sum + row.quantity, 0) * 10000) / 10000;
  const stageBalance = purchase.kind === 'processing' && purchase.domain === 'fabric' ? fabricStageBalance(state, purchase.id) : null;
  const overText = stageBalance ? (() => {
    if (stageBalance.lossCost && stageBalance.lossCost.overQuantity > 0) {
      return <span className="mist-tone-bad">{fmtQty(stageBalance.lossCost.overQuantity, stageBalance.unit)} · {money(stageBalance.lossCost.overAmount, stageBalance.lossCost.currency)}</span>;
    }
    if (stageBalance.overAllowance && stageBalance.overQuantity > 0) {
      return <span className="mist-tone-bad">{fmtQty(stageBalance.overQuantity, stageBalance.unit)}</span>;
    }
    return uiText('未超耗');
  })() : null;
  const contractFacts = <Facts cols={2} items={[
    { label: uiText('合同编号'), value: <Mono preserve>{purchase.code}</Mono> },
    { label: uiText('总量 / 单位'), value: fmtQty(purchase.quantity, purchase.unit) },
    { label: uiText('合同单价'), value: purchase.priceMasked ? uiText('已隐藏') : unitPrice(purchase.price, purchase.currency) },
    { label: uiText('已累计结算量'), value: `${settledQty} / ${fmtQty(purchase.quantity, purchase.unit)}` },
    { label: uiText('付款条款'), value: purchase.terms || uiText('未填写') },
  ]} />;
  const lossFacts = stageBalance ? <Facts cols={compact ? 4 : 2} items={[
    { label: uiText('实投来料'), value: stageBalance.input === null ? '—' : fmtQty(stageBalance.input, stageBalance.unit) },
    { label: uiText('回交成品'), value: fmtQty(stageBalance.output, stageBalance.unit) },
    { label: uiText('实耗% vs 约定损耗%'), value: <span className={stageBalance.overAllowance ? 'mist-tone-bad' : undefined}>{stageBalance.lossPercent === null ? '—' : `${stageBalance.lossPercent}%`} / {stageBalance.agreedLossPercent === undefined ? uiText('未约定') : `${stageBalance.agreedLossPercent}%`}</span> },
    { label: uiText('超耗量 / 金额'), value: overText },
  ]} /> : null;
  return <div className="mist-col" data-settlement-contract-context={purchase.id} style={{ gap: 10 }}>
    <DetailBlock title={uiText('来源合同摘要')}><div data-settlement-contract-facts="">{contractFacts}</div></DetailBlock>
    {lossFacts && <DetailBlock title={uiText('委外投入产出与损耗核对')}>{lossFacts}</DetailBlock>}
  </div>;
}

export function SettlementDetail({ settlement: st, state, me, busy, canSettle, canConfirm, canBill, canReadSuppliers = true, onConfirm, onReason, onResubmit, onBill, onLinkBill, onPurchase, children }: {
  settlement: SettlementView; state: MistState; me: string; busy: boolean; canSettle: boolean; canConfirm: boolean; canBill: boolean; canReadSuppliers?: boolean;
  onConfirm: () => void; onReason: (kind: 'return-settlement' | 'cancel-settlement' | 'reverse-settlement') => void; onResubmit?: () => void; onBill: () => void; onLinkBill: (id:string) => void; onPurchase?: () => void; children?: React.ReactNode;
}) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const hiddenCustomerNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers: true }, hiddenSideContactData(state, canReadCustomers, true).hiddenTerms),
    [state, canReadCustomers],
  );
  const maskText = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : (raw || ''));
  const maskCustText = (raw?: string) => (raw && hiddenCustomerNames.length ? replaceHiddenCounterpartyNames(raw, hiddenCustomerNames) : (raw || ''));
  const moved = st.final && st.state === 'confirmed' && prepaymentMoves(state).some(m => !m.reversed && m.purchaseId === st.purchaseId);
  const receipts = state.fulfillment.receipts.filter(r => st.receiptIds.includes(r.id));
  const own = st.submitterId === me;
  const sourcePurchase = state.fulfillment?.purchases?.find(p => p.id === st.purchaseId);
  const priceMasked = Boolean(sourcePurchase?.priceMasked || (st as { priceMasked?: boolean }).priceMasked);
  const purchaseSource = payableSources(state).find(row => row.purchase.id === st.purchaseId);
  const unregisteredMinor = !st.dataError && purchaseSource
    ? (purchaseSource.ceilingMasked ? Math.round(st.uninvoiced * 100) : Math.min(Math.round(st.uninvoiced * 100), Math.round(purchaseSource.uninvoiced * 100)))
    : 0;
  const heldBills=(state.payables?.bills||[]).filter(bill=>bill.state==='open'&&bill.supplierId===st.supplierId&&bill.currency===st.currency&&bill.lines.some(line=>line.purchaseId===st.purchaseId&&line.awaitingSettlement&&!line.settlementId));
  const hasPendingAdvance=(state.payables?.requests||[]).some(r=>r.state==='pending'&&r.purpose==='settlement'&&r.settlementId===st.id);
  return <DetailBody data-settlement={st.id} heading={<h2 className="mist-h2">{st.code}</h2>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={SETTLEMENT_STATE[st.state].tone}>{uiText(SETTLEMENT_STATE[st.state].label)}</Pill>{st.dataError && <Pill tone="bad">{uiText('数据待核对')}</Pill>}{st.final && <Pill tone="accent">{uiText("最终结算")}</Pill>}<span className="mist-note">{st.submittedBy}{uiText(" · 提交于 ")}{fmtDay(st.submittedAt)}</span></div>
    {st.dataError && <Banner variant="status" tone="bad" title={uiText('数据待核对')} preserveText>{uiText(st.dataError)}</Banner>}
    <Facts items={[
      { label: '来源合同', value: <Mono preserve>{st.purchaseCode}</Mono> }, { label: '供应商', value: canReadSuppliers ? st.supplier : uiText('已隐藏') },
      { label: '实收结算数量', value: `${fmtQty(st.quantity, st.unit)} × ${priceMasked ? uiText('已隐藏') : unitPrice(st.price, st.currency)}` }, { label: '结算金额', value: money(st.amount, st.currency) },
      ...(st.dataError
        ? [{ label: '确认折让', value: '—' }, { label: '扣后结算', value: '—' }]
        : st.confirmation?.deductionAmount ? [{ label: '确认折让', value: money(st.confirmation.deductionAmount, st.currency) }, { label: '扣后结算', value: money(st.amount - st.confirmation.deductionAmount, st.currency) }] : []),
      ...(st.rejected ? [{ label: '拒收（不计结算）', value: fmtQty(st.rejected, st.unit) }] : []),
      ...(st.state === 'confirmed'
        ? st.dataError
          ? [{ label: '预付抵扣', value: '—' }, { label: '抵扣后应付', value: '—' }, { label: '已关联票额', value: '—' }, { label: '待关联票额', value: '—' }]
          : [{ label: '预付抵扣', value: <>{money(st.confirmation?.prepaymentApplied || 0, st.currency)}{st.confirmation && st.confirmation.prepaymentApplied !== st.confirmation.suggestedPrepayment ? ui`（建议 ${money(st.confirmation.suggestedPrepayment, st.currency)}）` : null}</> }, { label: '抵扣后应付', value: money(st.net, st.currency) }, {label:'已关联票额',value:money(st.invoiced,st.currency)},{label:'待关联票额',value:money(st.uninvoiced,st.currency)}]
        : []),
      ...(st.state === 'pending' ? [{ label: '建议预付抵扣', value: st.dataError ? '—' : <>{money(st.suggested, st.currency)} · {uiText('合同剩余可抵扣')} {money(st.available, st.currency)}</> }] : []),
      ...(st.note ? [{ label: '结算说明', value: maskText(st.note) }] : []),
    ]} />
    {st.confirmation && (() => { const sep = interfaceLocale() === 'en-US' ? '. ' : '。'; return <Banner variant="status" tone="ok" title={uiText("财务已确认")}>{st.confirmation.actor} · {fmtDay(st.confirmation.at)}{st.confirmation.adjustReason ? <>{sep}{uiText('抵扣调整原因：')}{maskText(st.confirmation.adjustReason).replace(/[.。]+$/, '')}</> : null}{st.confirmation.note ? <>{sep}{maskText(st.confirmation.note)}</> : null}</Banner>; })()}
    {!!st.confirmation?.deductionFileIds?.length && <DetailBlock title={uiText('折让依据')}><RecordFiles ids={st.confirmation.deductionFileIds}/></DetailBlock>}
    {st.returned && <div data-ai-guide="settlement.returned-banner" data-ai-guide-label={uiText('财务已退回')}><Banner variant="status" tone="bad" title={uiText("财务已退回")}>{maskText(st.returned.reason)}（{st.returned.actor} · {fmtDay(st.returned.at)}{uiText("）。收货记录已释放，可修正后重新提交。")}</Banner></div>}
    {st.cancelled && <Banner variant="status" tone="neutral" title={uiText("已撤回")}>{maskText(st.cancelled.reason)}（{st.cancelled.actor} · {fmtDay(st.cancelled.at)}）</Banner>}
    {st.reversed && <Banner variant="status" tone="neutral" title={uiText("已冲回")}>{maskText(st.reversed.reason)}（{st.reversed.actor} · {fmtDay(st.reversed.at)}{uiText("）。原记录保留；收货记录和预付抵扣已释放。")}</Banner>}
    <ActionBar busy={busy} actions={[
      { label: '确认结算', onClick: onConfirm, guideKey: 'settlement.confirm', reason: !canConfirm ? '需要核销权限（财务）' : st.dataError ? '结算数据待核对，请先核对原始记录后再确认' : own ? '不能复核本人提交的结算，请由其他有财务复核权限的成员处理' : undefined, hidden: !canConfirm || st.state !== 'pending' },
      { label: '退回结算', onClick: () => onReason('return-settlement'), guideKey: 'settlement.return', reason: !canConfirm ? '需要核销权限（财务）' : own ? '不能复核本人提交的结算，请由其他有财务复核权限的成员处理' : undefined, hidden: !canConfirm || st.state !== 'pending' },
      { label: '撤回结算', onClick: () => onReason('cancel-settlement'), guideKey: 'settlement.cancel', reason: !canSettle ? '需要采购经办权限' : !own ? '只有提交人可以撤回' : undefined, hidden: !canSettle || !own || st.state !== 'pending' },
      { label: '重新提交结算', onClick: () => onResubmit?.(), primary: true, guideKey: 'settlement.resubmit', hidden: !canSettle || st.state !== 'returned' || !onResubmit },
      { label: '按结算登记票据', onClick: onBill, primary: !st.dataError && st.uninvoiced > 0 && !hasPendingAdvance, reason: !canBill ? '需要票据登记权限' : st.dataError ? '结算数据待核对，暂不能登记票据' : st.uninvoiced <= 0 ? '本结算已全部开票' : undefined, hidden: !canBill || st.state !== 'confirmed' || unregisteredMinor<=0 || st.amount <= 0 },
      { label: '冲回结算', onClick: () => onReason('reverse-settlement'), reason: !canConfirm ? '需要核销权限（财务）' : st.dataError ? '结算数据待核对，请先核对原始记录后再冲回' : st.invoiced > 0 ? '已关联票据，请先作废关联票据' : settlementHasLiveAdvance(state, st.id) ? '有不等票付款申请或付款，请先撤回申请、冲回付款' : moved ? '剩余预付已退款或转抵，请先冲回这些记录' : undefined, hidden: !canConfirm || st.state !== 'confirmed' },
      { label: '查看合同', onClick: () => onPurchase?.(), hidden: !onPurchase },
    ]} />
    <SettlementContractContext state={state} purchaseId={st.purchaseId} />
    {st.state==='confirmed'&&heldBills.length>0&&<DetailBlock title={uiText('待关联票据')}>
      {heldBills.map(bill=><div className="mist-row mist-module-actions" key={bill.id} data-settlement-held-bill={bill.id}>
        <Mono preserve>{bill.code}</Mono><span>{bill.invoiceNo}</span><span className="mist-spacer"/>
        <span className="mist-num">{(() => {
          let totalMinor = 0;
          let valid = true;
          for (const line of bill.lines) {
            if (line.purchaseId !== st.purchaseId || !line.awaitingSettlement || line.settlementId) continue;
            const m = parseMoneyMinor(line.amount);
            if (m === null || !Number.isSafeInteger(totalMinor + m)) { valid = false; break; }
            totalMinor += m;
          }
          return valid ? money(totalMinor / 100, bill.currency) : '—';
        })()}</span>
        {canBill&&<Button size="sm" disabled={busy} aria-label={`${bill.code} · ${uiText('关联结算')}`} onClick={()=>onLinkBill(bill.id)}>{uiText('关联结算')}</Button>}
      </div>)}
    </DetailBlock>}
    <DetailBlock title={uiText("对应收货记录")}>{receipts.map(r => {
      const qc = receiptQcStatus(state, r.id);
      const sourcePo = (state.fulfillment.purchases || []).find(p => p.id === (r.purchaseId || st.purchaseId));
      const transferWh = r.factoryTransferId && sourcePo?.warehouseTransfers
        ? state.fulfillment.warehouses.find(w => w.id === sourcePo.warehouseTransfers!.find(t => t.id === r.factoryTransferId)?.warehouseId)
        : undefined;
      const transferHosted = Boolean(transferWh && (transferWh.supplierId || transferWh.custodian === 'supplier'));
      const locBySupplier = maskSupplierLocation(r.location, state, canReadSuppliers, { factory: sourcePo?.supplier, isFactorySite: r.destination === 'supplier' || transferHosted });
      const safeLoc = locBySupplier === uiText('已隐藏') ? locBySupplier : maskCustText(locBySupplier);
      return <div className="mist-row mist-module-actions" key={r.id}><span>{r.date}</span><span className="mist-note">{safeLoc} · {maskText(r.evidence)}</span>{qc && <Pill tone={qc.tone}>{uiText(qc.label)}</Pill>}<span className="mist-spacer" /><span className="mist-num">{uiText("实收 ")}{r.quantity}{r.rejected ? ui` · 拒收 ${r.rejected}` : ''}{fmtUnitSuffix(st.unit)}</span></div>;
    })}
      {!receipts.length && <span className="mist-note">{uiText(st.receiptIds.length ? "收货记录未找到。" : "短交结案：不含新收货，按已结算数量关闭合同。")}</span>}</DetailBlock>
    <DetailBlock title={uiText(st.confirmation?.deductionAmount ? '争议记录' : '争议 / 未确认扣款')}>{st.disputes.map((d, i) => { const decided = st.confirmation?.disputeDecisions?.find(row => row.disputeId === d.id); return <div className="mist-row mist-module-actions" key={d.id || i}><span>{maskText(d.description)}</span>{decided && <Pill tone={decided.decision === 'adopted' ? 'ok' : 'neutral'}>{uiText(decided.decision === 'adopted' ? '已采纳扣款' : '不采纳')}</Pill>}{decided?.reason && <span className="mist-note">{maskText(decided.reason)}</span>}<span className="mist-spacer" /><span className="mist-num">{money(d.amount, st.currency)}</span></div>; })}
      {!st.disputes.length && <span className="mist-note">{uiText("没有登记争议或扣款。")}</span>}</DetailBlock>
    {uiText(children)}
  </DetailBody>;
}

type SubmitDraft = { purchaseId: string; receipts: Record<string, boolean>; final: boolean; disputes: Array<{ description: string; amount: string }>; note: string };
const submitDraftSnapshot = (draft: SubmitDraft) => stableJson({
  purchaseId: draft.purchaseId,
  receipts: Object.entries(draft.receipts).filter(([, checked]) => checked).map(([id]) => id).sort(),
  final: draft.final,
  disputes: draft.disputes,
  note: draft.note,
});
/** 多个控件的分组：不能用 <label>（会把整组文字当成第一个控件的名称，点说明文字也会误触按钮）。 */
export function FieldGroup({ label, required, hint, children }: { label: string; required?: boolean; hint?: React.ReactNode; children: React.ReactNode }) {
  return <div className="mist-field" role="group" aria-label={uiText(label)}><span className="mist-field-label">{uiText(label)}{required && <em>*</em>}</span>{uiText(children)}{hint && <span className="mist-field-hint">{uiText(hint)}</span>}</div>;
}

export function SettlementSubmitDialog({ open, state, initialPurchaseId, initialSettlement, busy, inFlight, canSettle, canReadSuppliers = true, isPurchaseWritable, failure, failureIsServer, onClose, execute, onDone }: {
  open: boolean; state: MistState | null; initialPurchaseId?: string; initialSettlement?: Pick<SettlementView, 'purchaseId' | 'receiptIds' | 'final' | 'disputes' | 'note'> | null; busy: boolean; inFlight?: boolean; canSettle: boolean; canReadSuppliers?: boolean; isPurchaseWritable?: (purchaseId?: string) => boolean; failure: string; failureIsServer?: boolean; onClose: () => void;
  execute: (command: PayablesCommand, done: (result: Record<string, unknown>) => void, local?: string) => void; onDone: (id: string) => void;
}) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const submitHiddenNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const submitHiddenCustomerNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers: true }, hiddenSideContactData(state, canReadCustomers, true).hiddenTerms) : []),
    [state, canReadCustomers],
  );
  const maskSubmitText = (raw?: string) => (raw && submitHiddenNames.length ? replaceHiddenCounterpartyNames(raw, submitHiddenNames) : (raw || ''));
  const maskSubmitCustText = (raw?: string) => (raw && submitHiddenCustomerNames.length ? replaceHiddenCounterpartyNames(raw, submitHiddenCustomerNames) : (raw || ''));
  const [draft, setDraft] = React.useState<SubmitDraft>({ purchaseId: '', receipts: {}, final: false, disputes: [], note: '' }), [local, setLocal] = React.useState('');
  const disputeKeys = useStableKeys(draft.disputes.length);
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(null);
  const stateRef = React.useRef(state);
  stateRef.current = state;
  const lockedPurchaseId = initialSettlement?.purchaseId || initialPurchaseId;
  const defaultReceiptsFor = (currentState: MistState | null, purchaseId: string) => {
    if (!currentState || !purchaseId) return {};
    const candidates = settlementReceipts(currentState, purchaseId).filter(r => !r.settled && !r.pendingReceiver && r.receipt.quantity > 0);
    return candidates.length === 1 ? { [candidates[0].receipt.id]: true } : {};
  };
  const prefillReceiptsFor = (currentState: MistState | null, purchaseId: string, receiptIds?: string[]) => {
    if (!currentState || !purchaseId) return {};
    if (!receiptIds?.length) return defaultReceiptsFor(currentState, purchaseId);
    const available = new Set(settlementReceipts(currentState, purchaseId).filter(r => !r.settled && !r.pendingReceiver && r.receipt.quantity > 0).map(r => r.receipt.id));
    const picked = Object.fromEntries(receiptIds.filter(id => available.has(id)).map(id => [id, true]));
    return Object.keys(picked).length ? picked : defaultReceiptsFor(currentState, purchaseId);
  };
  const pendingRecovery = usePayableDialogPending();
  const unsaved = useUnsavedGuard({ dirty: canSettle && !pendingRecovery && open && initialSnapshot !== null && submitDraftSnapshot(draft) !== initialSnapshot });
  React.useEffect(() => {
    if (open) {
      const purchaseId = lockedPurchaseId || '';
      const manualDisputes = (initialSettlement?.disputes || [])
        .filter(d => !d.qcDispositionId && !d.quarantineRecoveryId && !d.returnId && !d.overLoss)
        .map(d => ({ description: d.description, amount: String(d.amount) }));
      const nextDraft: SubmitDraft = {
        purchaseId,
        receipts: prefillReceiptsFor(stateRef.current, purchaseId, initialSettlement?.receiptIds),
        final: !!initialSettlement?.final,
        disputes: manualDisputes,
        note: initialSettlement?.note || '',
      };
      disputeKeys.reset(manualDisputes.length);
      setDraft(nextDraft);
      setInitialSnapshot(submitDraftSnapshot(nextDraft));
      setLocal('');
    } else {
      disputeKeys.reset(0);
      setInitialSnapshot(null);
    }
  }, [open, lockedPurchaseId, initialSettlement, disputeKeys.reset]);
  const closeBusy = inFlight ?? busy;
  const prevCanSettleRef = React.useRef(canSettle);
  React.useEffect(() => {
    if (!open) { prevCanSettleRef.current = canSettle; return; }
    if (closeBusy) return;
    const had = prevCanSettleRef.current;
    prevCanSettleRef.current = canSettle;
    if (had && !canSettle) { unsaved.release(); onClose(); }
  }, [open, canSettle, closeBusy, unsaved.release, onClose]);
  const requestClose = () => { if (!closeBusy) unsaved.guard(onClose); };
  const formLocked = busy || !canSettle;
  const purchases = (state?.fulfillment.purchases || []).filter(p => p.state === 'approved' && (!lockedPurchaseId || p.id === lockedPurchaseId) && (!isPurchaseWritable || isPurchaseWritable(p.id)));
  const unavailable = !!lockedPurchaseId && !purchases.some(purchase => purchase.id === lockedPurchaseId);
  const po = purchases.find(p => p.id === draft.purchaseId);
  const rows = state && po ? settlementReceipts(state, po.id) : [];
  const settleableRows = rows.filter(r => !r.settled && !r.pendingReceiver && r.receipt.quantity > 0);
  const allSettleablePicked = settleableRows.length > 0 && settleableRows.every(r => !!draft.receipts[r.receipt.id]);
  const directRows=new Map(state&&po?materialDeliveryRows(state).filter(row=>row.kind==='direct'&&row.purchaseId===po.id).map(row=>[row.id,row]):[]);
  const chosen = rows.filter(r => draft.receipts[r.receipt.id] && !r.settled && !r.pendingReceiver);
  const qty = Math.round(chosen.reduce((n, r) => n + r.receipt.quantity, 0) * 10000) / 10000;
  const amountMinor = po && !po.priceMasked && qty > 0 ? safePurchaseLineMinor(qty, po.price) : (po && !po.priceMasked ? 0 : null);
  const contractMinor = po && !po.priceMasked ? safePurchaseContractMinor(po) : null;
  const prepay = state && po ? purchasePrepaymentReadback(state, po.id) : null;
  const priorSettlements=(state?.payables?.settlements||[]).filter(row=>row.purchaseId===po?.id);
  const settledQty=Math.round(priorSettlements.filter(row=>row.state==='confirmed').reduce((sum,row)=>sum+row.quantity,0)*10000)/10000;
  const automaticFinal=!!po&&qty>0&&Math.round((settledQty+qty)*10000)>=Math.round(po.quantity*10000),final=draft.final||automaticFinal;
  // 实收已全部结算、供应商不再交货：可提交零数量的最终结算结案（服务端同样校验）。
  const closable=!!state&&!!po&&!shortClosureBlocker(state,po.id),closing=closable&&final&&!chosen.length;
  const blocked=po?(priorSettlements.some(row=>row.state==='confirmed'&&row.final)?'合同已完成最终结算':priorSettlements.some(row=>row.state==='pending')?'已有待财务复核结算':!closable&&!rows.some(row=>!row.settled&&!row.pendingReceiver&&row.receipt.quantity>0)?'暂无可结算实收':''):'';
  const suggested = state && po && qty > 0 && amountMinor !== null ? settlementSuggestedPrepaymentMinor(state, { id: '', purchaseId: po.id, quantity: qty, amount: amountMinor / 100, final }) : 0;
  const stageBalance = state && po ? fabricStageBalance(state, po.id) : null;
  const autoOverLoss = stageBalance?.lossCost && stageBalance.lossCost.overAmount > 0 && !priorSettlements.some(row => (row.state === 'pending' || row.state === 'confirmed') && row.disputes.some(d => d.overLoss)) ? stageBalance : null;
  const submit = () => {
    if (busy || !canSettle) return;
    if (!po) return setLocal('请选择合同。');
    if(blocked)return setLocal(blocked);
    if (closable && !chosen.length && !final) return setLocal('实收已全部结算；供应商不再交货时请勾选最终结算。');
    if (!chosen.length && !closing) return setLocal('请至少勾选一条实际收货记录。');
    if (closing && !draft.note.trim()) return setLocal('请在结算说明写明供应商不再交货的依据。');
    if (!closing && qty <= 0) return setLocal('所选收货记录没有实收合格数量；拒收数量不计入结算。');
    const disputes = draft.disputes.filter(d => d.description.trim() || d.amount.trim());
    if (disputes.some(d => !d.description.trim() || !(cents(d.amount) > 0))) return setLocal('每条争议 / 扣款都要写明说明和大于零的金额。');
    setLocal('');
    execute({ type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: chosen.map(r => r.receipt.id), final, disputes: disputes.map(d => ({ description: d.description, amount: cents(d.amount) / 100 })), note: draft.note } }, r => { unsaved.release(); onDone(String(r.id)); });
  };
  const message = local || failure;
  return <><Dialog open={open} onClose={requestClose} width={760} title={uiText("提交结算")}
    footer={<><Button disabled={closeBusy} onClick={requestClose}>{uiText("取消")}</Button><Button data-ai-guide="settlement.submit-dialog.submit" data-ai-guide-label={uiText("提交复核")} variant="primary" loading={closeBusy} disabled={busy || !canSettle || unavailable || !!blocked} onClick={submit}>{uiText("提交复核")}</Button></>}>
    <div className="mist-col">
      {message && <Banner tone="bad" title={uiText("还不能提交")}><span>{local ? uiText(local) : failureIsServer === false ? uiText(failure) : failure}</span></Banner>}
      {unavailable && <Banner tone="bad" title={uiText('来源合同已不可用')} />}
      {blocked && <Banner tone="neutral" title={uiText(blocked)} preserveTitle />}

      <Field label={uiText("来源合同")} required><Select aria-label={uiText("结算合同")} disabled={formLocked || !!lockedPurchaseId} value={draft.purchaseId} options={[{ value: '', label: '请选择已批准合同' }, ...purchases.map(p => ({ value: p.id, label: `${p.code} · ${canReadSuppliers ? p.supplier : uiText('已隐藏')}`, preserveLabel: true }))]} onChange={e => setDraft({ ...draft, purchaseId: e.target.value, receipts: defaultReceiptsFor(state, e.target.value) })} /></Field>
      {po && <Facts items={[{label:'合同数量',value:fmtQty(po.quantity,po.unit)},{label:'合同单价',value:po.priceMasked?uiText('已隐藏'):unitPrice(po.price,po.currency)},{label:'合同金额',value:po.priceMasked?uiText('已隐藏'):contractMinor===null?'—':money(contractMinor/100,po.currency)}]}/>}
      {po && <FieldGroup label={uiText("实际收货记录")} required>
        <div className="mist-col" data-ai-guide="settlement.submit-dialog.receipts" data-ai-guide-label={uiText("实际收货记录")}>
          {settleableRows.length > 1 && <div className="mist-row" style={{ gap: 8 }}>
            <Button size="sm" variant="quiet" disabled={formLocked} onClick={() => setDraft({ ...draft, receipts: allSettleablePicked ? {} : Object.fromEntries(settleableRows.map(r => [r.receipt.id, true])) })}>{uiText(allSettleablePicked ? '取消全选' : '全选可结算')}</Button>
          </div>}
          {rows.map(({ receipt: r, settled, pendingReceiver }) => {
            const qc = receiptQcStatus(state, r.id);
            const transferWh = r.factoryTransferId && po?.warehouseTransfers
              ? (state?.fulfillment.warehouses || []).find(w => w.id === po.warehouseTransfers!.find(t => t.id === r.factoryTransferId)?.warehouseId)
              : undefined;
            const transferHosted = Boolean(transferWh && (transferWh.supplierId || transferWh.custodian === 'supplier'));
            const locBySupplier = maskSupplierLocation(r.location, state, canReadSuppliers, { factory: po?.supplier, isFactorySite: r.destination === 'supplier' || transferHosted });
            const safeLoc = locBySupplier === uiText('已隐藏') ? locBySupplier : maskSubmitCustText(locBySupplier);
            return <div className="mist-row mist-module-actions" key={r.id} data-settle-receipt={r.id}>
          <Checkbox checked={!!draft.receipts[r.id] && !settled && !pendingReceiver} disabled={formLocked || settled || pendingReceiver || r.quantity <= 0} onChange={v => setDraft({ ...draft, receipts: { ...draft.receipts, [r.id]: v } })} label={<span>{r.date} · {safeLoc} · {uiText(pendingReceiver ? '交付' : '实收')} {pendingReceiver?(directRows.get(r.id)?.quantity??r.quantity):r.quantity}{pendingReceiver&&directRows.has(r.id)&&<span>{ui` · 已点收 ${directRows.get(r.id)!.accepted} · 待点收 ${directRows.get(r.id)!.pending}`}</span>}{r.rejected ? ui` · 拒收 ${r.rejected}` : ''}{fmtUnitSuffix(po.unit)}{settled ? ` · ${uiText('已在结算中')}` : pendingReceiver ? ` · ${uiText('待接收人点收')}` : r.quantity <= 0 ? ` · ${uiText('无实收')}` : ''}{r.evidence?.trim() && <span className="mist-note"> · {maskSubmitText(r.evidence.trim())}</span>}</span>} />{qc && <Pill tone={qc.tone}>{uiText(qc.label)}</Pill>}</div>;
          })}
          {!rows.length && <span className="mist-note">{uiText("这张合同还没有实际收货记录；先在采购详情登记收货。")}</span>}
          {settleableRows.length > 0 && !chosen.length && !closing && <span className="mist-note">{uiText("请勾选本次要结算的实际收货记录。")}</span>}</div>
      </FieldGroup>}
      {po && (() => { const all = state ? state.fulfillment.receipts.filter(r => r.purchaseId === po.id && !r.reversed) : [], noReplaceUnits = all.reduce((n, r) => n + Math.round(receiptReturnedQuantity(r, 'noReplace') * 10000), 0), openUnits = all.reduce((n, r) => n + Math.round(r.rejected * 10000) - Math.round(receiptReturnedQuantity(r) * 10000), 0), u = uiUnit(po.unit); return noReplaceUnits > 0 || openUnits > 0 ? <Banner tone={openUnits > 0 ? 'warn' : undefined} title={uiText("拒收与退换")}>{noReplaceUnits > 0 ? ui`供应商已确认不再补发 ${noReplaceUnits / 10000} ${u}；如本合同不再交货，可勾选最终结算。`.replace(/  +/g, ' ').replace(/ ([.;；。])/g, '$1') : ''}{openUnits > 0 ? ui`还有 ${openUnits / 10000} ${u} 拒收未登记退换，请先在采购详情登记供应商补发或不再补发。`.replace(/  +/g, ' ').replace(/ ([.;；。])/g, '$1') : ''}</Banner> : null; })()}
      {po && closable && !chosen.length && !(state?.fulfillment.receipts || []).some(r => r.purchaseId === po.id && !r.reversed && receiptReturnedQuantity(r, 'noReplace') > 0) && <Banner title={uiText('实收已全部结算')} preserveText>{ui`已结算 ${settledQty} / ${po.quantity} ${uiUnit(po.unit)}。供应商不再交货时，勾选最终结算并写明依据，按已结算数量结案；剩余预付由财务退款或转抵。`.replace(/  +/g, ' ').replace(/ ([.;；。])/g, '$1')}</Banner>}
      {po && <Facts items={[{label:'本次实收',value:fmtQty(qty,po.unit)},{label:'结算金额',value:po.priceMasked?uiText('已隐藏'):amountMinor===null?'—':money(amountMinor/100,po.currency)}]}/>}
      {po && <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><Checkbox checked={final} disabled={busy||!canSettle||automaticFinal||!!blocked} onChange={v => setDraft({ ...draft, final: v })} label={uiText("最终结算")} />{automaticFinal && <span className="mist-note">{uiText("已覆盖合同全部数量，本次自动作为最终结算")}</span>}</div>}
      {po && prepay && (prepay.paid > 0 || prepay.transferredIn > 0) && <Facts items={[{label:'已付预付',value:money(prepay.paid,po.currency)},...(prepay.transferredIn>0?[{label:'转入预付',value:money(prepay.transferredIn,po.currency)}]:[]),{label:'已抵扣',value:money(prepay.applied,po.currency)},{label:'剩余可抵扣',value:money(prepay.available,po.currency)},{label:'建议抵扣',value:po.priceMasked||amountMinor===null?'—':money(suggested/100,po.currency)}]}/>}
      <FieldGroup label={uiText("争议 / 未确认扣款")}>
        <div className="mist-col">
          {autoOverLoss && po && <Banner variant="status" tone="warn" title={uiText('提交后将自动带入超耗扣款')} preserveText>{ui`实际损耗 ${autoOverLoss.lossPercent}%，约定 ${autoOverLoss.agreedLossPercent}%，超出 ${autoOverLoss.lossCost!.overQuantity} ${uiUnit(autoOverLoss.unit)} · ${money(autoOverLoss.lossCost!.overAmount, po.currency)}（按实投 × (实耗% − 约定损耗%) 核算，无需重复手填，由财务复核确认）。`.replace(/  +/g, ' ')}</Banner>}
          {draft.disputes.map((d, i) => <div className="mist-row" data-wrap="" key={disputeKeys.keys[i]} style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: '2 1 180px', minWidth: 0 }}><TextInput aria-label={ui`争议说明 ${i + 1}`} placeholder={uiText('争议或扣款说明')} disabled={formLocked} value={d.description} onChange={e => setDraft({ ...draft, disputes: draft.disputes.map((x, j) => j === i ? { ...x, description: e.target.value } : x) })} /></div>
          <div style={{ flex: '1 1 110px', minWidth: 110 }}><TextInput aria-label={ui`争议金额 ${i + 1}`} placeholder="0.00" type="number" min="0.01" step="0.01" disabled={formLocked} value={d.amount} onChange={e => setDraft({ ...draft, disputes: draft.disputes.map((x, j) => j === i ? { ...x, amount: e.target.value } : x) })} /></div>
          <Button size="sm" variant="quiet" aria-label={ui`删除争议 ${i + 1}`} disabled={formLocked} onClick={() => { disputeKeys.removeAt(i); setDraft({ ...draft, disputes: draft.disputes.filter((_, j) => j !== i) }); }}>{uiText('删除')}</Button>
        </div>)}
          <div className="mist-row"><Button size="sm" disabled={formLocked || draft.disputes.length >= 20} onClick={() => setDraft({ ...draft, disputes: [...draft.disputes, { description: '', amount: '' }] })}>{uiText("添加争议 / 扣款")}</Button></div></div>
      </FieldGroup>
      <Field label={uiText("结算说明")}><TextArea aria-label={uiText("结算说明")} rows={2} disabled={formLocked} value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })} /></Field>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

export function SettlementConfirmDialog({ settlement: st, busy, inFlight, canConfirm, failure, failureIsServer, onClose, execute, onDone, onFilesUploaded }: {
  settlement: SettlementView | undefined; busy: boolean; inFlight?: boolean; canConfirm: boolean; failure: string; failureIsServer?: boolean; onClose: () => void;
  execute: (command: PayablesCommand, done: (result: Record<string, unknown>) => void, signature?: { svg: string }) => void; onDone: () => void;
  onFilesUploaded?: (addedCount: number) => void;
}) {
  const { state, workspace } = useMistWorkspace();
  const session = useOptionalMistSession();
  const sessionScope = `${session?.sessionKey || ''}:${session?.user?.id || ''}`;
  const allowanceSupported = workspace?.supportsSignedSettlementAllowance === true;
  const [applied, setApplied] = React.useState(''), [adjust, setAdjust] = React.useState(''), [note, setNote] = React.useState(''), [local, setLocal] = React.useState(''), [signature, setSignature] = React.useState<SignatureValue | null>(null);
  const [deduction, setDeduction] = React.useState('0'), [deductionFiles, setDeductionFiles] = React.useState<string[]>([]), [uploading, setUploading] = React.useState(false);
  // B5：每一笔已登记争议都要有明确决定——采纳扣款，或不采纳并写理由。
  const [decisions, setDecisions] = React.useState<Record<string, { decision: '' | 'adopted' | 'declined'; reason: string }>>({});
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(null);
  const confirmSnapshot = stableJson({ applied, adjust, note, deduction, deductionFiles, decisions, sig: signature?.svg || '' });
  const pendingRecovery = usePayableDialogPending();
  const unsaved = useUnsavedGuard({ dirty: canConfirm && !pendingRecovery && !!st && initialSnapshot !== null && confirmSnapshot !== initialSnapshot });
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const message = st ? (local || failure) : '';
  React.useEffect(() => {
    if (message) {
      scrollRef.current?.scrollTo?.({ top: 0 });
      scrollRef.current?.closest('.mist-dialog-body')?.scrollTo?.({ top: 0 });
    }
  }, [message]);
  // Initialise per record/company; uploads refresh state without discarding this confirmation draft.
  React.useEffect(() => { if (st) {
    const nextApplied = String(st.suggested);
    const proposals = state?.fulfillment.qcTasks.flatMap(task => task.dispositions || []) || [];
    const nextFiles = [...new Set(st.disputes.flatMap(row => proposals.find(proposal => proposal.id === row.qcDispositionId && proposal.purchaseId === st.purchaseId)?.fileIds || []))].filter(id => state?.files.some(file => file.id === id));
    setApplied(nextApplied); setAdjust(''); setNote(''); setLocal(''); setSignature(null); setDeduction('0'); setUploading(false); setDecisions({});
    setDeductionFiles(nextFiles);
    setInitialSnapshot(stableJson({ applied: nextApplied, adjust: '', note: '', deduction: '0', deductionFiles: nextFiles, decisions: {}, sig: '' }));
  } else {
    setInitialSnapshot(null);
  } }, [st?.id, workspace?.id, sessionScope]);
  const closeLocked = (inFlight ?? busy) || uploading;
  const prevCanConfirmRef = React.useRef(canConfirm);
  React.useEffect(() => {
    if (!st) { prevCanConfirmRef.current = canConfirm; return; }
    if (closeLocked) return;
    const had = prevCanConfirmRef.current;
    prevCanConfirmRef.current = canConfirm;
    if (had && !canConfirm) { unsaved.release(); onClose(); }
  }, [st, canConfirm, closeLocked, unsaved.release, onClose]);
  const confirmCanReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const confirmCanReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const confirmHiddenNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers: confirmCanReadCustomers, canReadSuppliers: confirmCanReadSuppliers }, hiddenSideContactData(state, confirmCanReadCustomers, confirmCanReadSuppliers).hiddenTerms) : []),
    [state, confirmCanReadCustomers, confirmCanReadSuppliers],
  );
  const maskConfirmText = (raw?: string) => (raw && confirmHiddenNames.length ? replaceHiddenCounterpartyNames(raw, confirmHiddenNames) : (raw || ''));
  if (!st) return null;
  const value = cents(applied || '0'), deducted = cents(deduction || '0'), gross = parseMoneyMinor(st.amount) ?? Math.round(st.amount * 100), disputed = st.disputes.reduce((sum, row) => sum + (parseMoneyMinor(row.amount) ?? Math.round(row.amount * 100)), 0);
  const net = Math.max(0, gross - (Number.isFinite(deducted) ? deducted : 0)), availableMinor = parseMoneyMinor(st.available) ?? Math.round(st.available * 100), suggested = Math.min(parseMoneyMinor(st.suggested) ?? Math.round(st.suggested * 100), net), changed = value !== suggested, locked = busy || uploading, formLocked = locked || !canConfirm;
  const undecided = st.disputes.filter(row => !decisions[row.id]?.decision).length;
  const adoptedMinor = st.disputes.reduce((sum, row) => sum + (decisions[row.id]?.decision === 'adopted' ? (parseMoneyMinor(row.amount) ?? Math.round(row.amount * 100)) : 0), 0);
  const changeDeduction = (next: string) => { const amount = cents(next || '0'); if (value === suggested && Number.isFinite(amount)) setApplied(String(Math.min(parseMoneyMinor(st.suggested) ?? Math.round(st.suggested * 100), Math.max(0, gross - amount)) / 100)); setDeduction(next); };
  const changeDecision = (id: string, decision: '' | 'adopted' | 'declined') => {
    const next = { ...decisions };
    if (!decision) {
      delete next[id];
    } else {
      next[id] = { decision, reason: decision === 'declined' ? decisions[id]?.reason || '' : '' };
    }
    setDecisions(next);
    changeDeduction(String(Math.min(st.disputes.reduce((sum, row) => sum + (next[row.id]?.decision === 'adopted' ? (parseMoneyMinor(row.amount) ?? Math.round(row.amount * 100)) : 0), 0), gross) / 100));
  };
  const submit = () => {
    if (locked || !canConfirm) return;
    if (undecided) return setLocal(`还有 ${undecided} 笔争议未作决定：逐笔选择采纳扣款，或不采纳并写明理由。`);
    if (st.disputes.some(row => decisions[row.id]?.decision === 'declined' && !decisions[row.id]!.reason.trim())) return setLocal('不采纳的争议须写明理由。');
    if (deducted > 0 && !allowanceSupported) return setLocal('请更新服务后再确认价款折让');
    if (!Number.isFinite(deducted) || deducted < 0) return setLocal('确认扣款须为非负金额，最多两位小数。');
    if (deducted > disputed || deducted > gross) return setLocal('确认扣款不得超过登记争议金额或原结算金额。');
    if (!adoptedMinor && deducted > 0) return setLocal('没有采纳任何争议，不能确认扣款。');
    if (adoptedMinor > 0 && deducted <= 0) return setLocal('已采纳争议，须填写确认扣款金额。');
    if (deducted > adoptedMinor) return setLocal('确认扣款不得超过已采纳争议的金额。');
    if (deducted > 0 && !note.trim()) return setLocal('确认扣款须填写复核意见。');
    if (deducted > 0 && !deductionFiles.length) return setLocal('确认扣款须附供应商同意的依据文件。');
    if (Number.isNaN(value) || value < 0) return setLocal('预付抵扣格式无效。');
    if (value > (parseMoneyMinor(st.available) ?? Math.round(st.available * 100))) return setLocal('预付抵扣超过合同剩余可抵扣预付。');
    if (value > net) return setLocal('预付抵扣不能超过扣后结算净额。');
    if (changed && !adjust.trim()) return setLocal('抵扣额与建议不同，请写明调整原因。');
    if (!signature) return setLocal('请先手写签字。');
    setLocal(''); execute({ type: 'payable.settlement.confirm', payload: { id: st.id, prepaymentApplied: value / 100, adjustReason: changed ? adjust : undefined, note, ...(st.disputes.length ? { disputeDecisions: st.disputes.map(row => ({ disputeId: row.id, decision: decisions[row.id]!.decision as 'adopted' | 'declined', reason: decisions[row.id]!.reason })) } : {}), ...(deducted ? { deductionAmount: deducted / 100, deductionFileIds: deductionFiles } : {}) } }, () => { unsaved.release(); onDone(); }, { svg: signature.svg });
  };
  const requestClose = () => { if (!closeLocked) unsaved.guard(onClose); };
  const confirmPurchase = state?.fulfillment?.purchases?.find(p => p.id === st.purchaseId);
  const confirmPriceMasked = Boolean(confirmPurchase?.priceMasked || (st as { priceMasked?: boolean }).priceMasked);
  return <><Dialog open onClose={requestClose} width={640} title={uiText("确认结算")} description={`${st.code} · ${st.purchaseCode}`} preserveDescription
    footer={<><Button disabled={closeLocked} onClick={requestClose}>{uiText("取消")}</Button><Button data-ai-guide="settlement.confirm-dialog.confirm" data-ai-guide-label={uiText("确认结算")} variant="primary" loading={closeLocked} disabled={locked || !canConfirm} onClick={submit}>{uiText("确认结算")}</Button></>}>
    <div className="mist-settlement-confirm-dialog" data-settlement-confirm-dialog="">
      <div className="mist-settlement-confirm-summary" data-settlement-confirm-summary="">
        <Facts items={[{ label: '实收结算数量', value: `${fmtQty(st.quantity, st.unit)} × ${confirmPriceMasked ? uiText('已隐藏') : unitPrice(st.price, st.currency)}` }, { label: '结算金额', value: money(st.amount, st.currency) }, ...(st.disputes.length ? [{ label: '扣后结算', value: money(net / 100, st.currency) }] : []), { label: '建议预付抵扣', value: money(suggested / 100, st.currency) }, { label: '合同剩余可抵扣', value: money(st.available, st.currency) }]} />
      </div>
      <div ref={scrollRef} className="mist-settlement-confirm-scroll mist-col" data-settlement-confirm-scroll="">
        {message && <Banner tone="bad" title={uiText("还不能确认")}><span>{local ? uiText(local) : failureIsServer === false ? uiText(failure) : failure}</span></Banner>}
        {undecided > 0 && <Banner variant="notice" tone="warn" title={ui`还有 ${undecided} 笔争议未作决定`} preserveTitle />}
        <SettlementContractContext state={state} purchaseId={st.purchaseId} compact />
        {!!st.disputes.length && <FieldGroup label={uiText('争议决定')} required>
          <div className="mist-col">{st.disputes.map(row => { const safeDesc = maskConfirmText(row.description); return <div className="mist-col" key={row.id} data-dispute-decision={row.id}>
            <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><span>{safeDesc}</span><span className="mist-spacer" /><span className="mist-num">{money(row.amount, st.currency)}</span></div>
            <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Select name={`dispute-decision-${row.id}`} aria-label={ui`${safeDesc} 决定`} value={decisions[row.id]?.decision || ''} disabled={formLocked} options={[{ value: '', label: '请选择' }, { value: 'adopted', label: '采纳并扣款' }, { value: 'declined', label: '不采纳' }]} onChange={e => changeDecision(row.id, e.target.value as '' | 'adopted' | 'declined')} />
              {decisions[row.id]?.decision === 'declined' && <TextInput name={`dispute-reason-${row.id}`} aria-label={ui`${safeDesc} 不采纳理由`} value={decisions[row.id]!.reason} disabled={formLocked} onChange={e => setDecisions({ ...decisions, [row.id]: { decision: 'declined', reason: e.target.value } })} />}
            </div>
          </div>; })}</div>
        </FieldGroup>}
        {!!st.disputes.length && <Field label={uiText('价款折让金额')} required error={!allowanceSupported ? uiText('请更新服务后再确认价款折让') : undefined}><TextInput aria-label={uiText('价款折让金额')} type="number" min="0" max={Math.min(disputed, gross) / 100} step="0.01" value={deduction} disabled={formLocked || !allowanceSupported} onChange={e => changeDeduction(e.target.value)}/></Field>}
        {deducted > 0 && <Field label={uiText('折让文件')} required><DraftFiles ids={deductionFiles} onChange={setDeductionFiles} onBusyChange={setUploading} onFilesUploaded={onFilesUploaded} disabled={busy || !canConfirm} hint=""/></Field>}
        <Field label={uiText("本次预付抵扣")} required><TextInput aria-label={uiText("本次预付抵扣")} type="number" min="0" max={Math.max(0, Math.min(availableMinor, net)) / 100} step="0.01" value={applied} disabled={formLocked} onChange={e => setApplied(e.target.value)} /></Field>
        {changed && <Field label={uiText("调整原因")} required><TextInput aria-label={uiText("调整原因")} value={adjust} disabled={formLocked} onChange={e => setAdjust(e.target.value)} /></Field>}
        <Field label={uiText("复核意见")} required={deducted > 0}><TextArea aria-label={uiText("复核意见")} rows={2} value={note} disabled={formLocked} onChange={e => setNote(e.target.value)} /></Field>
        <Field label={uiText("确认签字")} required group><div data-ai-guide="settlement.confirm-dialog.signature" data-ai-guide-label={uiText("确认签字")}><SignaturePad key={`${sessionScope}:${workspace?.id||''}:${st.id}`} ariaLabel="确认签字" disabled={formLocked} onChange={setSignature} /></div></Field>
      </div>
    </div>
  </Dialog>{unsaved.dialog}</>;
}
