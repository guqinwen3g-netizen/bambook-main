/**
 * One receipt over several invoices (fin11), including invoices in another currency (fin12). Amounts are entered in each
 * invoice's currency; for another currency the agreed rate (invoice currency per 1 receipt currency) and its evidence are
 * required, and the receipt is reduced by amount ÷ rate. The server re-checks every line and refuses the whole batch on error.
 */
import React from 'react';
import { Banner, Button, DataTable, Dialog, EmptyState, Field, Pill, SearchField, Segmented, TextInput, Toolbar, type Column } from '../../../../components/mist';
import type { MistCommand, MistInvoice, MistReceipt, MistState } from '../../../../server/src/shared/mistWorkspace';
import { isRecognizedMistInvoice } from '../../../../server/src/shared/mistWorkspacePure';
import { mistInvoiceCustomerId, mistPayerMatchesInvoice } from '../../../../server/src/shared/mistOpeningBalance';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { uiText, ui } from '../../../../services/interfaceLanguage';
import { fmt } from '../data';
import { useUnsavedGuard } from './modules/useUnsavedGuard';

type Line = { invoiceId: string; amount: string; rate: string };
const cents = (v: string) => /^\d{1,12}(\.\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v) * 100) : NaN;
const multiAllocateSnapshot = (lines: Record<string, Line>, rateBasis: string) =>
  stableJson({
    lines: Object.fromEntries(
      Object.entries(lines)
        .map(([id, line]) => [id, { amount: line.amount.trim(), rate: line.rate.trim() }] as const)
        .filter(([, entry]) => entry.amount !== '' || entry.rate !== ''),
    ),
    rateBasis: rateBasis.trim(),
  });

export function FinanceMultiAllocate({ receipt, invoices, state, busy, onClose, onSubmit }: { receipt: MistReceipt; invoices: MistInvoice[]; state?: MistState; busy: boolean; onClose: () => void; onSubmit: (command: MistCommand) => void | Promise<unknown> }) {
  const [query, setQuery] = React.useState(''), [scope, setScope] = React.useState<'prefer' | 'only'>('prefer');
  const [lines, setLines] = React.useState<Record<string, Line>>({}), [rateBasis, setRateBasis] = React.useState(''), [error, setError] = React.useState('');
  const initialSnapshotRef = React.useRef(multiAllocateSnapshot({}, ''));
  const currentSnapshot = React.useMemo(() => multiAllocateSnapshot(lines, rateBasis), [lines, rateBasis]);
  const dirty = currentSnapshot !== initialSnapshotRef.current;
  const unsaved = useUnsavedGuard({ dirty });
  const submittedRef = React.useRef(false);
  const prevBusyRef = React.useRef(busy);
  React.useEffect(() => {
    if (prevBusyRef.current && !busy && submittedRef.current) {
      submittedRef.current = false;
      unsaved.restore();
    }
    prevBusyRef.current = busy;
  }, [busy, unsaved.restore]);
  const restoreAfterEdit = () => {
    if (submittedRef.current) {
      submittedRef.current = false;
      unsaved.restore();
    }
  };
  const requestClose = () => { if (!busy) unsaved.guard(onClose); };
  const assignments = (state?.orderFunding?.assignments ?? []).filter(a => a.receiptId === receipt.id && a.state === 'active');
  const assignedOrderIds = new Set(assignments.map(a => a.orderId).filter(Boolean) as string[]);
  const assignedCustomerIds = new Set(assignments.map(a => a.customerId).filter(Boolean));
  const payerNorm = (receipt.payer || '').trim().toLocaleLowerCase();
  const isMatched = (inv: MistInvoice) => {
    if (inv.orderId && assignedOrderIds.has(inv.orderId)) return true;
    const cid = state ? mistInvoiceCustomerId(state, inv) : inv.customerId;
    if (cid && assignedCustomerIds.has(cid)) return true;
    if (state && mistPayerMatchesInvoice(state, inv, receipt.payer)) return true;
    const cname = (inv.customer || '').trim().toLocaleLowerCase();
    return !!payerNorm && !!cname && (cname === payerNorm || cname.includes(payerNorm) || payerNorm.includes(cname));
  };
  const open = invoices.filter(i => isRecognizedMistInvoice(i) && i.open > 0)
    .sort((a, b) => (isMatched(a) ? 0 : 1) - (isMatched(b) ? 0 : 1) || (a.currency === receipt.currency ? 0 : 1) - (b.currency === receipt.currency ? 0 : 1) || (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99') || a.code.localeCompare(b.code));
  const matchedCount = open.filter(isMatched).length;
  const needle = query.trim().toLocaleLowerCase();
  const visibleOpen = open.filter(i => (scope !== 'only' || isMatched(i)) && (!needle || `${i.code} ${i.customer} ${i.order}`.toLocaleLowerCase().includes(needle)));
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
  const receiptUse = selected.reduce((sum, { line, invoice }) => {
    const amount = cents(line.amount);
    return sum + (invoice.currency === receipt.currency ? amount : Math.round(amount / Number(line.rate || NaN)));
  }, 0);
  const cross = selected.some(({ invoice }) => invoice.currency !== receipt.currency);
  const left = Math.round(receipt.remaining * 100) - receiptUse;
  const rowFillMinor = (inv: MistInvoice) => {
    const otherUse = selected.filter(x => x.invoice.id !== inv.id).reduce((sum, { line, invoice }) => {
      const amount = cents(line.amount);
      if (!Number.isFinite(amount)) return sum;
      return sum + (invoice.currency === receipt.currency ? amount : Number(line.rate) > 0 ? Math.round(amount / Number(line.rate)) : 0);
    }, 0);
    const availReceiptMinor = Math.max(0, Math.round(receipt.remaining * 100) - otherUse);
    if (inv.currency === receipt.currency) return Math.min(Math.round(inv.open * 100), availReceiptMinor);
    const rate = Number(lines[inv.id]?.rate || NaN);
    return rate > 0 ? Math.min(Math.round(inv.open * 100), Math.floor(availReceiptMinor * rate)) : 0;
  };
  const fillByDue = () => {
    if (busy) return;
    const baseUse = selected.reduce((sum, { line, invoice }) => {
      const amount = cents(line.amount);
      if (!Number.isFinite(amount)) return sum;
      return sum + (invoice.currency === receipt.currency ? amount : Number(line.rate) > 0 ? Math.round(amount / Number(line.rate)) : 0);
    }, 0);
    let rem = Math.max(0, Math.round(receipt.remaining * 100) - baseUse);
    if (rem <= 0) return;
    const byDue = [...visibleOpen].sort((a, b) => (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99') || a.code.localeCompare(b.code));
    const next: Record<string, Line> = { ...lines };
    for (const inv of byDue) {
      if (rem <= 0) break;
      const curRaw = next[inv.id]?.amount || '';
      const curMinor = Number.isFinite(cents(curRaw)) ? cents(curRaw) : 0;
      const needMinor = Math.max(0, Math.round(inv.open * 100) - curMinor);
      if (needMinor <= 0) continue;
      if (inv.currency === receipt.currency) {
        const add = Math.min(needMinor, rem);
        if (add > 0) {
          next[inv.id] = { invoiceId: inv.id, amount: ((curMinor + add) / 100).toFixed(2), rate: next[inv.id]?.rate ?? '' };
          rem -= add;
        }
      } else {
        const rate = Number(next[inv.id]?.rate || NaN);
        if (!(rate > 0)) continue;
        const add = Math.min(needMinor, Math.floor(rem * rate));
        if (add > 0) {
          const used = Math.round(add / rate);
          if (used <= rem) {
            next[inv.id] = { invoiceId: inv.id, amount: ((curMinor + add) / 100).toFixed(2), rate: next[inv.id]?.rate ?? '' };
            rem -= used;
          }
        }
      }
    }
    restoreAfterEdit();
    setLines(next);
    setError('');
  };
  const submit = () => {
    if (busy || hasUnavailable) return;
    setError('');
    for (const { line, invoice } of selected) {
      const amount = cents(line.amount);
      if (!(amount > 0) || amount > Math.round(invoice.open * 100)) return setError(`${invoice.code} 金额无效或超过未收`);
      if (invoice.currency !== receipt.currency && !(Number(line.rate) > 0)) return setError(`${invoice.code} 请填写汇率`);
    }
    if (!selected.length) return setError('请至少填写一张发票的核销金额');
    if (!(left >= 0)) return setError('合计超过到账未分配余额');
    if (cross && !rateBasis.trim()) return setError('请填写汇率依据');
    const amounts = selected.map(({ line, invoice }) => ({
      invoiceId: invoice.id, amount: cents(line.amount) / 100,
      ...(invoice.currency === receipt.currency ? {} : { rate: line.rate.trim() }),
    }));
    submittedRef.current = true;
    unsaved.release();
    try {
      const result: unknown = onSubmit({ type: 'finance.reconcile', payload: { receiptId: receipt.id, lines: amounts, ...(cross ? { rateBasis: rateBasis.trim() } : {}) } });
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch(() => {
          submittedRef.current = false;
          unsaved.restore();
        });
      }
    } catch (err) {
      submittedRef.current = false;
      unsaved.restore();
      throw err;
    }
  };
  const columns: Column<MistInvoice>[] = [
    { key: 'code', header: '发票', render: i => <div className="mist-col" style={{ gap: 2 }}><span className="mist-row" style={{ gap: 6 }}><b>{i.code}</b>{isMatched(i) && <Pill tone="accent" plain>{uiText('同客户')}</Pill>}</span><small className="mist-muted">{i.customer}{i.order ? ` · ${i.order}` : ''} · {i.due}</small></div> },
    { key: 'open', header: '未收', align: 'right', render: i => `${fmt(i.open, 2)} ${i.currency}` },
    { key: 'amount', header: '本次核销', align: 'right', render: i => {
      const fillMinor = rowFillMinor(i);
      return <span className="mist-row" style={{ gap: 6, justifyContent: 'flex-end' }}>
        <TextInput aria-label={ui`${i.code} 核销金额`} type="number" min="0" step="0.01" style={{ width: 120 }} value={lines[i.id]?.amount ?? ''} disabled={busy} onChange={e => set(i.id, { amount: e.target.value })} />
        <Button size="sm" variant="quiet" disabled={busy || fillMinor <= 0} title={uiText(i.currency !== receipt.currency && !(Number(lines[i.id]?.rate) > 0) ? '跨币种请先填写汇率' : fillMinor <= 0 ? '到账已无剩余可分配额' : undefined)} onClick={() => set(i.id, { amount: (fillMinor / 100).toFixed(2) })}>{uiText('全额')}</Button>
      </span>;
    } },
    { key: 'rate', header: `汇率（1 ${receipt.currency} =）`, align: 'right', render: i => i.currency === receipt.currency ? <span className="mist-muted">—</span> : <TextInput aria-label={ui`${i.code} 核销汇率`} type="number" min="0" step="0.000001" value={lines[i.id]?.rate ?? ''} disabled={busy} onChange={e => set(i.id, { rate: e.target.value })} /> },
  ];
  return <>
    <Dialog open title={ui`核销到多张发票 · ${receipt.code}`} width={920} onClose={requestClose}
      footer={<><span className="mist-note">{hasUnavailable || !Number.isFinite(left) ? <>{uiText('到账未分配')} {fmt(receipt.remaining, 2)} {receipt.currency}</> : ui`到账未分配 ${fmt(receipt.remaining, 2)} → ${fmt(Math.max(0, left) / 100, 2)} ${receipt.currency}`}</span><span className="mist-spacer" /><Button disabled={busy} onClick={requestClose}>{uiText('取消')}</Button><Button variant="primary" loading={busy} disabled={busy || hasUnavailable || !chosen.length} onClick={submit}>{uiText(`核销 ${chosen.length} 张`)}</Button></>}>
      <div className="mist-col" style={{ gap: 12 }}>
        {hasUnavailable && <Banner tone="warn" title={uiText('所选发票已无法核销')} actions={<Button disabled={busy} onClick={() => {
          restoreAfterEdit();
          setLines(current => Object.fromEntries(Object.entries(current).filter(([id]) => available.has(id))));
          setError('');
        }}>{uiText('移除失效选择')}</Button>} />}
        {error && <Banner tone="bad" title={uiText('未能核销')}>{uiText(error)}</Banner>}
        <Toolbar>
          <SearchField value={query} onChange={setQuery} placeholder={uiText('搜索发票号、客户或订单号')} />
          <Segmented<'prefer' | 'only'> ariaLabel={uiText('客户筛选')} value={scope} onChange={setScope} options={[{ value: 'prefer', label: '优先显示本付款方 / 同客户' }, { value: 'only', label: `仅同客户 · ${matchedCount}` }]} />
          <Button size="sm" disabled={busy || !visibleOpen.length || !(left > 0)} onClick={fillByDue}>{uiText('按到期日顺次填满')}</Button>
          {chosen.length > 0 && <Button size="sm" variant="quiet" disabled={busy} onClick={() => { restoreAfterEdit(); setLines({}); setError(''); }}>{uiText('清空')}</Button>}
        </Toolbar>
        <DataTable ariaLabel={uiText('待核销发票')} rows={visibleOpen} rowKey={i => i.id} columns={columns} density="comfy" empty={<EmptyState compact title={uiText(open.length ? '没有匹配的待核销发票' : '暂无待核销发票')} action={open.length ? <Button size="sm" onClick={() => { setQuery(''); setScope('prefer'); }}>{uiText('显示全部未结发票')}</Button> : undefined} />} />
        {cross && <Field label={uiText('汇率依据')} required full><TextInput aria-label={uiText('汇率依据')} value={rateBasis} disabled={busy} onChange={e => { restoreAfterEdit(); setRateBasis(e.target.value); }} placeholder={uiText('银行水单或客户确认的折算')} /></Field>}
      </div>
    </Dialog>
    {unsaved.dialog}
  </>;
}
