import { addToMap } from '../../../../server/src/shared/numericMap';
/**
 * One receipt over several invoices (fin11), including invoices in another currency (fin12). Amounts are entered in each
 * invoice's currency; for another currency the agreed rate (invoice currency per 1 receipt currency) and its evidence are
 * required, and the receipt is reduced by amount ÷ rate. The server re-checks every line and refuses the whole batch on error.
 */
import React from 'react';
import { Banner, Button, DataTable, Dialog, EmptyState, Field, Pill, SearchField, Segmented, TextInput, Toolbar, type Column } from '../../../../components/mist';
import type { MistCommand, MistInvoice, MistReceipt, MistState } from '../../../../server/src/shared/mistWorkspace';
import { isRecognizedMistInvoice } from '../../../../server/src/shared/mistWorkspacePure';
import { mistInvoiceCustomerId, mistPayerMatchesInvoice, payerNameKey } from '../../../../server/src/shared/mistOpeningBalance';
import { orderFundingReconciliationLimit } from '../../../../server/src/shared/mistOrderFunding';
import { isValidFxRate, maxInvoiceMinorForReceipt, parseMoneyMinor, toReceiptMinor } from '../../../../server/src/shared/mistReconcileMath';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { fmt } from '../data';
import { PAYER_RELATIONS } from '../runtime/tradeOptions';
import { OptionInput } from './OptionInput';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { useOptionalMistSession } from '../runtime/auth';

type Line = { invoiceId: string; amount: string; rate: string };
type DraftAllocation = { invoice: MistInvoice; amountMinor: number; receiptMinor: number; rate?: string };
const cents = (v: string) => parseMoneyMinor(v) ?? NaN;
const multiAllocateSnapshot = (lines: Record<string, Line>, rateBasis: string, payerBasis: string) =>
  stableJson({
    lines: Object.fromEntries(
      Object.entries(lines)
        .map(([id, line]) => [id, { amount: line.amount.trim(), rate: line.rate.trim() }] as const)
        .filter(([, entry]) => entry.amount !== '' || entry.rate !== ''),
    ),
    rateBasis: rateBasis.trim(),
    payerBasis: payerBasis.trim(),
  });

export function FinanceMultiAllocate({ receipt, invoices, state, busy, inFlight, canFund = true, failure, onClearFailure, onClose, onSubmit }: { receipt: MistReceipt; invoices: MistInvoice[]; state?: MistState; busy: boolean; inFlight?: boolean; canFund?: boolean; failure?: string; onClearFailure?: () => void; onClose: () => void; onSubmit: (command: MistCommand) => void | Promise<unknown> }) {
  useInterfaceLanguage();
  const session = useOptionalMistSession();
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const displayCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const effectiveInFlight = inFlight ?? busy;
  const [query, setQuery] = React.useState(''), [scope, setScope] = React.useState<'prefer' | 'only'>('prefer');
  React.useEffect(() => {
    if (!canReadCustomers && scope === 'only') setScope('prefer');
  }, [canReadCustomers, scope]);
  const [lines, setLines] = React.useState<Record<string, Line>>({}), [rateBasis, setRateBasis] = React.useState(''), [payerBasis, setPayerBasis] = React.useState(''), [error, setError] = React.useState('');
  const initialSnapshotRef = React.useRef(multiAllocateSnapshot({}, '', ''));
  const currentSnapshot = React.useMemo(() => multiAllocateSnapshot(lines, rateBasis, payerBasis), [lines, rateBasis, payerBasis]);
  const pendingLocked = busy && !effectiveInFlight;
  const dirty = !pendingLocked && currentSnapshot !== initialSnapshotRef.current;
  const unsaved = useUnsavedGuard({ dirty });
  const submittedRef = React.useRef(false);
  const submitLockRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const busyRef = React.useRef(busy);
  busyRef.current = busy;
  const prevBusyRef = React.useRef(busy);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      submitLockRef.current = false;
    };
  }, []);
  React.useEffect(() => {
    if (!canFund && !effectiveInFlight && !submitLockRef.current) {
      unsaved.release();
      onClose();
    }
  }, [canFund, effectiveInFlight, onClose, unsaved.release]);
  React.useEffect(() => {
    if (prevBusyRef.current && !busy && submittedRef.current) {
      submittedRef.current = false;
      submitLockRef.current = false;
      unsaved.restore();
    }
    prevBusyRef.current = busy;
  }, [busy, unsaved.restore]);
  const restoreAfterEdit = () => {
    setError('');
    onClearFailure?.();
    if (submittedRef.current) {
      submittedRef.current = false;
      submitLockRef.current = false;
      unsaved.restore();
    }
  };
  const requestClose = () => { if (!effectiveInFlight && !submitLockRef.current) unsaved.guard(onClose); };
  const assignments = (state?.orderFunding?.assignments ?? []).filter(a => a.receiptId === receipt.id && a.state === 'active');
  const assignedOrderIds = new Set(assignments.map(a => a.orderId).filter(Boolean) as string[]);
  const assignedCustomerIds = new Set(assignments.map(a => a.customerId).filter(Boolean));
  const stateOrderIds = React.useMemo(() => new Set((state?.orders ?? []).map(o => o.id)), [state?.orders]);
  const payerNorm = (receipt.payer || '').trim().toLocaleLowerCase();
  const rawReceiptRemainingMinor = parseMoneyMinor(receipt.remaining);
  const receiptBalanceInvalid = rawReceiptRemainingMinor === null;
  const receiptRemainingMinor = rawReceiptRemainingMinor ?? NaN;
  const isMatched = (inv: MistInvoice) => {
    if (!canReadCustomers) return false;
    if (inv.orderId && assignedOrderIds.has(inv.orderId)) return true;
    const cid = state ? mistInvoiceCustomerId(state, inv) : inv.customerId;
    if (cid && assignedCustomerIds.has(cid)) return true;
    if (state && mistPayerMatchesInvoice(state, inv, receipt.payer)) return true;
    const cname = (inv.customer || '').trim().toLocaleLowerCase();
    return !!payerNorm && !!cname && (cname === payerNorm || cname.includes(payerNorm) || payerNorm.includes(cname));
  };
  const hasResolvableFundingTarget = (inv: MistInvoice) => {
    if (!state) return false;
    if (inv.devId || inv.sampleRequestId || inv.opening || !inv.orderId) return true;
    return stateOrderIds.has(inv.orderId);
  };
  const projectState = (drafts: DraftAllocation[]): MistState | undefined => {
    if (!state) return undefined;
    if (!drafts.length) return state;
    const usedReceipt = drafts.reduce((sum, item) => sum + item.receiptMinor, 0);
    const usedByInvoice = new Map<string, number>();
    for (const item of drafts) {
      addToMap(usedByInvoice, item.invoice.id, item.amountMinor);
    }
    const extraAllocations = drafts.map((item, idx) => ({
      id: `__draft_${idx}`,
      receiptId: receipt.id,
      invoiceId: item.invoice.id,
      amount: item.amountMinor / 100,
      currency: item.invoice.currency,
      createdAt: '',
      actor: '',
      ...(item.invoice.currency !== receipt.currency
        ? { receiptAmount: item.receiptMinor / 100, receiptCurrency: receipt.currency, rate: item.rate }
        : {}),
    }));
    let invalidBalance = false;
    const nextReceipts = state.receipts.map(r => {
      if (r.id !== receipt.id) return r;
      const base = parseMoneyMinor(r.remaining);
      if (base === null) { invalidBalance = true; return r; }
      return { ...r, remaining: Math.max(0, base - usedReceipt) / 100 };
    });
    const nextInvoices = state.invoices.map(i => {
      const used = usedByInvoice.get(i.id);
      if (!used) return i;
      const base = parseMoneyMinor(i.open);
      if (base === null) { invalidBalance = true; return i; }
      return { ...i, open: Math.max(0, base - used) / 100 };
    });
    if (invalidBalance) return undefined;
    return {
      ...state,
      receipts: nextReceipts,
      invoices: nextInvoices,
      allocations: [...state.allocations, ...extraAllocations],
    };
  };
  const lineReceiptUse = (line: Line, invoice: MistInvoice): number => {
    const amount = parseMoneyMinor(line.amount);
    if (amount === null) return NaN;
    if (invoice.currency === receipt.currency) return amount;
    if (!isValidFxRate(line.rate)) return NaN;
    try {
      return toReceiptMinor(amount, line.rate);
    } catch {
      return NaN;
    }
  };
  const open = invoices.filter(i => isRecognizedMistInvoice(i) && i.open > 0)
    .sort((a, b) => (isMatched(a) ? 0 : 1) - (isMatched(b) ? 0 : 1) || (a.currency === receipt.currency ? 0 : 1) - (b.currency === receipt.currency ? 0 : 1) || (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99') || a.code.localeCompare(b.code));
  const matchedCount = open.filter(isMatched).length;
  const needle = query.trim().toLocaleLowerCase();
  const visibleOpen = open.filter(i => (scope !== 'only' || isMatched(i)) && (!needle || `${i.code} ${canReadCustomers ? i.customer : ''} ${i.order}`.toLocaleLowerCase().includes(needle)));
  const set = (id: string, patch: Partial<Line>) => {
    restoreAfterEdit();
    setLines(all => ({ ...all, [id]: { invoiceId: id, amount: all[id]?.amount ?? '', rate: all[id]?.rate ?? '', ...patch } }));
  };
  const chosen = Object.values(lines).filter(l => l.amount.trim());
  const available = new Map(open.map(invoice => [invoice.id, invoice]));
  const selected = chosen.flatMap(line => {
    const invoice = available.get(line.invoiceId);
    return invoice ? [{ line, invoice }] : [];
  });
  const hasUnavailable = selected.length !== chosen.length;
  const hasInvalidRate = selected.some(({ line, invoice }) => invoice.currency !== receipt.currency && !isValidFxRate(line.rate));
  const receiptUse = selected.reduce((sum, { line, invoice }) => sum + lineReceiptUse(line, invoice), 0);
  const cross = selected.some(({ invoice }) => invoice.currency !== receipt.currency);
  const payerIsMasked = !canReadCustomers || (receipt.payer || '').trim() === '已隐藏' || (receipt.payer || '').trim() === uiText('已隐藏');
  const isCustomerMasked = (inv: MistInvoice) => (inv.customer || '').trim() === '已隐藏' || (inv.customer || '').trim() === uiText('已隐藏');
  const needsPayerBasis = selected.some(({ invoice }) => {
    if (payerIsMasked || isCustomerMasked(invoice)) return false;
    return state
      ? !mistPayerMatchesInvoice(state, invoice, receipt.payer)
      : !payerNameKey(receipt.payer || '') || payerNameKey(invoice.customer || '') !== payerNameKey(receipt.payer || '');
  });
  const showOptionalPayerBasis = selected.length > 0 && !needsPayerBasis && selected.some(({ invoice }) => payerIsMasked || isCustomerMasked(invoice));
  const left = receiptRemainingMinor - receiptUse;
  const toValidDrafts = (entries: Array<{ line: Line; invoice: MistInvoice }>): DraftAllocation[] => {
    const drafts: DraftAllocation[] = [];
    for (const { line, invoice } of entries) {
      const amountMinor = parseMoneyMinor(line.amount);
      if (amountMinor === null || amountMinor <= 0) continue;
      if (invoice.currency === receipt.currency) {
        drafts.push({ invoice, amountMinor, receiptMinor: amountMinor });
      } else if (isValidFxRate(line.rate)) {
        try {
          const receiptMinor = toReceiptMinor(amountMinor, line.rate);
          drafts.push({ invoice, amountMinor, receiptMinor, rate: line.rate.trim() });
        } catch {
          // Ignore overflowed draft line while computing sibling headroom.
        }
      }
    }
    return drafts;
  };
  const sameCurrencyCapMinor = (inv: MistInvoice, projected: MistState | undefined, availReceiptMinor: number): number | null => {
    const openMinor = parseMoneyMinor(inv.open);
    if (openMinor === null || !Number.isFinite(availReceiptMinor)) return null;
    if (projected && hasResolvableFundingTarget(inv)) {
      try {
        return parseMoneyMinor(orderFundingReconciliationLimit(projected, receipt.id, inv.id));
      } catch {
        return null;
      }
    }
    return Math.min(openMinor, availReceiptMinor);
  };
  const rowFillMinor = (inv: MistInvoice): number | null => {
    if (receiptBalanceInvalid) return null;
    const otherDrafts = toValidDrafts(selected.filter(x => x.invoice.id !== inv.id));
    const otherUse = otherDrafts.reduce((sum, item) => sum + item.receiptMinor, 0);
    const availReceiptMinor = Math.max(0, receiptRemainingMinor - otherUse);
    if (inv.currency === receipt.currency) {
      return sameCurrencyCapMinor(inv, projectState(otherDrafts), availReceiptMinor);
    }
    const rate = lines[inv.id]?.rate ?? '';
    if (!isValidFxRate(rate) || availReceiptMinor <= 0) return 0;
    const openMinor = parseMoneyMinor(inv.open);
    if (openMinor === null) return null;
    try {
      const candidate = Math.min(openMinor, maxInvoiceMinorForReceipt(availReceiptMinor, rate));
      if (candidate <= 0 || toReceiptMinor(candidate, rate) <= 0) return 0;
      return candidate;
    } catch {
      return 0;
    }
  };
  const fillByDue = () => {
    if (busy) return;
    if (receiptBalanceInvalid) return setError('余额资料无效，请刷新核对');
    const drafts = toValidDrafts(selected);
    let rem = Math.max(0, receiptRemainingMinor - drafts.reduce((sum, item) => sum + item.receiptMinor, 0));
    if (rem <= 0) return;
    const byDue = [...visibleOpen].sort((a, b) => (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99') || a.code.localeCompare(b.code));
    const next: Record<string, Line> = { ...lines };
    let sawInvalidBalance = false;
    for (const inv of byDue) {
      if (rem <= 0) break;
      const curRaw = next[inv.id]?.amount || '';
      const curParsed = parseMoneyMinor(curRaw);
      const curMinor = curParsed !== null && curParsed > 0 ? curParsed : 0;
      const openMinor = parseMoneyMinor(inv.open);
      if (openMinor === null) { sawInvalidBalance = true; continue; }
      if (openMinor <= curMinor) continue;
      if (inv.currency === receipt.currency) {
        const otherDrafts = drafts.filter(d => d.invoice.id !== inv.id);
        const curDraft = drafts.find(d => d.invoice.id === inv.id);
        const cap = sameCurrencyCapMinor(inv, projectState(otherDrafts), rem + (curDraft?.receiptMinor ?? 0));
        if (cap === null) { sawInvalidBalance = true; continue; }
        const target = Math.min(openMinor, cap);
        const add = target - curMinor;
        if (add > 0) {
          next[inv.id] = { invoiceId: inv.id, amount: (target / 100).toFixed(2), rate: next[inv.id]?.rate ?? '' };
          if (curDraft) {
            curDraft.amountMinor = target;
            curDraft.receiptMinor = target;
          } else {
            drafts.push({ invoice: inv, amountMinor: target, receiptMinor: target });
          }
          rem -= add;
        }
      } else {
        const rate = next[inv.id]?.rate ?? '';
        if (!isValidFxRate(rate)) continue;
        const curDraft = drafts.find(d => d.invoice.id === inv.id);
        const curReceiptUsed = curDraft?.receiptMinor ?? 0;
        const budget = curReceiptUsed + rem;
        let target: number;
        let used: number;
        try {
          target = Math.min(openMinor, maxInvoiceMinorForReceipt(budget, rate));
          used = target > 0 ? toReceiptMinor(target, rate) : 0;
        } catch {
          continue;
        }
        const deltaUsed = used - curReceiptUsed;
        if (target > curMinor && used > 0 && deltaUsed <= rem) {
          next[inv.id] = { invoiceId: inv.id, amount: (target / 100).toFixed(2), rate: next[inv.id]?.rate ?? '' };
          if (curDraft) {
            curDraft.amountMinor = target;
            curDraft.receiptMinor = used;
            curDraft.rate = rate.trim();
          } else {
            drafts.push({ invoice: inv, amountMinor: target, receiptMinor: used, rate: rate.trim() });
          }
          rem -= deltaUsed;
        }
      }
    }
    restoreAfterEdit();
    setLines(next);
    setError(sawInvalidBalance ? '余额资料无效，请刷新核对' : '');
  };
  const submit = () => {
    if (busy || hasUnavailable || submitLockRef.current) return;
    setError('');
    if (receiptBalanceInvalid) return setError('余额资料无效，请刷新核对');
    if (!selected.length) return setError('请至少填写一张发票的核销金额');
    const verifiedDrafts: DraftAllocation[] = [];
    for (const { line, invoice } of selected) {
      const amount = parseMoneyMinor(line.amount);
      const openMinor = parseMoneyMinor(invoice.open);
      if (openMinor === null) return setError('余额资料无效，请刷新核对');
      if (amount === null || amount <= 0 || amount > openMinor) return setError(`${invoice.code} 金额无效或超过未收`);
      if (invoice.currency === receipt.currency) {
        verifiedDrafts.push({ invoice, amountMinor: amount, receiptMinor: amount });
      } else {
        if (!isValidFxRate(line.rate)) return setError(`${invoice.code} 请填写汇率`);
        let receiptMinor: number;
        try {
          receiptMinor = toReceiptMinor(amount, line.rate);
        } catch {
          return setError(`${invoice.code} 金额超出支持范围`);
        }
        if (receiptMinor <= 0) return setError(`${invoice.code} 折算后到账核销金额不足 0.01 ${receipt.currency}`);
        verifiedDrafts.push({ invoice, amountMinor: amount, receiptMinor, rate: line.rate.trim() });
      }
    }
    if (!(left >= 0)) return setError('合计超过到账未分配余额');
    if (state) {
      for (const draft of verifiedDrafts) {
        if (draft.invoice.currency !== receipt.currency || !hasResolvableFundingTarget(draft.invoice)) continue;
        const otherDrafts = verifiedDrafts.filter(item => item !== draft);
        const availReceipt = Math.max(0, receiptRemainingMinor - otherDrafts.reduce((s, d) => s + d.receiptMinor, 0));
        const cap = sameCurrencyCapMinor(draft.invoice, projectState(otherDrafts), availReceipt);
        if (cap === null) return setError('余额资料无效，请刷新核对');
        if (draft.amountMinor > cap) {
          return setError(`${draft.invoice.code} 核销金额超出该笔到账可分配额度（已含订单定金或客户余额占用）`);
        }
      }
    }
    if (cross && !rateBasis.trim()) return setError('请填写汇率依据');
    if (needsPayerBasis && !payerBasis.trim()) return setError('请填写付款方关系依据');
    const amounts = selected.map(({ line, invoice }) => ({
      invoiceId: invoice.id, amount: cents(line.amount) / 100,
      ...(invoice.currency === receipt.currency ? {} : { rate: line.rate.trim() }),
    }));
    submitLockRef.current = true;
    submittedRef.current = true;
    unsaved.release();
    try {
      const result: unknown = onSubmit({
        type: 'finance.reconcile',
        payload: {
          receiptId: receipt.id,
          lines: amounts,
          ...(cross ? { rateBasis: rateBasis.trim() } : {}),
          ...(needsPayerBasis ? { payerBasis: payerBasis.trim() } : {}),
        },
      });
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).then(
          outcome => {
            if (!mountedRef.current) return;
            submitLockRef.current = false;
            if (outcome === false && submittedRef.current) {
              submittedRef.current = false;
              unsaved.restore();
            }
          },
          () => {
            if (!mountedRef.current) return;
            submitLockRef.current = false;
            submittedRef.current = false;
            unsaved.restore();
          },
        );
      } else {
        queueMicrotask(() => {
          if (!mountedRef.current) return;
          submitLockRef.current = false;
          if (!busyRef.current && submittedRef.current) {
            submittedRef.current = false;
            unsaved.restore();
          }
        });
      }
    } catch (err) {
      submitLockRef.current = false;
      submittedRef.current = false;
      unsaved.restore();
      throw err;
    }
  };
  const columns: Column<MistInvoice>[] = [
    { key: 'code', header: '发票', render: i => <div className="mist-col" style={{ gap: 2 }}><span className="mist-row" style={{ gap: 6 }}><b>{i.code}</b>{isMatched(i) && <Pill tone="accent" plain>{uiText('同客户')}</Pill>}</span><small className="mist-muted">{displayCustomer(i.customer)}{i.order ? ` · ${i.order}` : ''} · {i.due}</small></div> },
    { key: 'open', header: '未收', align: 'right', render: i => `${fmt(i.open, 2)} ${i.currency}` },
    { key: 'amount', header: uiText('本次核销'), align: 'right', render: i => {
      const fillMinor = rowFillMinor(i);
      const fillTitle = fillMinor === null
        ? '余额资料无效，请刷新核对'
        : i.currency !== receipt.currency && !isValidFxRate(lines[i.id]?.rate ?? '')
          ? '跨币种请先填写汇率'
          : fillMinor <= 0
            ? (left > 0 && i.currency === receipt.currency ? '该发票当前无可用可分配额度（已受订单定金或专款占用）' : '到账已无剩余可分配额')
            : undefined;
      return <span className="mist-row" style={{ gap: 6, justifyContent: 'flex-end' }}>
        <TextInput aria-label={ui`${i.code} 核销金额`} type="number" min="0.01" step="0.01" style={{ width: 120 }} value={lines[i.id]?.amount ?? ''} disabled={busy} onChange={e => set(i.id, { amount: e.target.value })} />
        <Button size="sm" variant="quiet" disabled={busy || fillMinor === null || fillMinor <= 0} title={fillTitle ? uiText(fillTitle) : undefined} onClick={() => { if (fillMinor === null) return; set(i.id, { amount: (fillMinor / 100).toFixed(2) }); }}>{uiText('全额')}</Button>
      </span>;
    } },
    { key: 'rate', header: ui`汇率（1 ${receipt.currency} =）`, align: 'right', render: i => i.currency === receipt.currency ? <span className="mist-muted">—</span> : <TextInput aria-label={ui`${i.code} 核销汇率`} type="number" min="0.000001" step="0.000001" value={lines[i.id]?.rate ?? ''} disabled={busy} onChange={e => set(i.id, { rate: e.target.value })} /> },
  ];
  return <>
    <Dialog open title={ui`核销到多张发票 · ${receipt.code}`} preserveTitle width={920} onClose={requestClose}
      footer={<><span className="mist-note">{receiptBalanceInvalid ? uiText('余额资料无效，请刷新核对') : hasInvalidRate ? uiText('存在未填或无效汇率，请先填写有效的跨币种汇率') : hasUnavailable || !Number.isFinite(left) ? <>{uiText('到账未分配')} {fmt(receipt.remaining, 2)} {receipt.currency}</> : ui`到账未分配 ${fmt(receipt.remaining, 2)} → ${fmt(Math.max(0, left) / 100, 2)} ${receipt.currency}`}</span><span className="mist-spacer" /><Button disabled={effectiveInFlight} onClick={requestClose}>{uiText(busy && !effectiveInFlight ? '关闭' : '取消')}</Button><Button variant="primary" loading={effectiveInFlight} disabled={busy || !canFund || hasUnavailable || receiptBalanceInvalid || !chosen.length} onClick={submit}>{ui`核销 ${chosen.length} 张`}</Button></>}>
      <div className="mist-col" style={{ gap: 12 }}>
        {receiptBalanceInvalid && <Banner tone="bad" title={uiText('余额资料无效，请刷新核对')} />}
        {hasInvalidRate && <Banner tone="warn" title={uiText('存在未填或无效汇率')} >{uiText('请为所选跨币种发票填写大于零的有效汇率后再核销。')}</Banner>}
        {hasUnavailable && <Banner tone="warn" title={uiText('所选发票已无法核销')} actions={<Button disabled={busy} data-ai-sensitive="false" onClick={() => {
          restoreAfterEdit();
          setLines(current => Object.fromEntries(Object.entries(current).filter(([id]) => available.has(id))));
          setError('');
        }}>{uiText('移除失效选择')}</Button>} />}
        {(error || failure) && <Banner tone="bad" title={uiText('未能核销')} preserveText>{uiText(error || failure || '')}</Banner>}
        <Toolbar>
          <SearchField value={query} onChange={setQuery} placeholder={uiText('搜索发票号、客户或订单号')} />
          {canReadCustomers && <Segmented<'prefer' | 'only'> ariaLabel={uiText('客户筛选')} value={scope} onChange={setScope} options={[{ value: 'prefer', label: uiText('优先显示本付款方 / 同客户') }, { value: 'only', label: ui`仅同客户 · ${matchedCount}` }]} />}
          <Button size="sm" disabled={busy || !visibleOpen.length || !(left > 0)} data-ai-sensitive="false" onClick={fillByDue}>{uiText('按到期日顺次填满')}</Button>
          {chosen.length > 0 && <Button size="sm" variant="quiet" disabled={busy} data-ai-sensitive="false" onClick={() => { restoreAfterEdit(); setLines({}); setError(''); }}>{uiText('清空')}</Button>}
        </Toolbar>
        <DataTable ariaLabel={uiText('待核销发票')} rows={visibleOpen} rowKey={i => i.id} columns={columns} density="comfy" empty={<EmptyState compact title={uiText(open.length ? '没有匹配的待核销发票' : '暂无待核销发票')} action={open.length ? <Button size="sm" onClick={() => { setQuery(''); setScope('prefer'); }}>{uiText('显示全部未结发票')}</Button> : undefined} />} />
        {cross && <Field label={uiText('汇率依据')} required full><TextInput aria-label={uiText('汇率依据')} value={rateBasis} disabled={busy} onChange={e => { restoreAfterEdit(); setRateBasis(e.target.value); }} placeholder={uiText('银行水单或客户确认的折算')} /></Field>}
        {(needsPayerBasis || showOptionalPayerBasis) && <Field label={uiText('付款方关系依据')} required={needsPayerBasis} full><OptionInput ariaLabel="付款方关系依据" options={PAYER_RELATIONS.map(option => ({ ...option, label: uiText(option.label) }))} disabled={busy} value={payerBasis} onChange={value => { restoreAfterEdit(); setPayerBasis(value); }} /></Field>}
      </div>
    </Dialog>
    {unsaved.dialog}
  </>;
}
