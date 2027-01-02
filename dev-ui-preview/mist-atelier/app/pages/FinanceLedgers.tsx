import { addToMapRounded } from '../../../../server/src/shared/numericMap';
/** Finance overviews: payment outlook, payables aging, supplier statement and the monthly voucher export. Read-only. */
import React from 'react';
import { Banner, Button, Card, CardHeader, DataTable, EmptyState, Field, FormGrid, Pagination, Pill, Select, Tabs, TextInput } from '../../../../components/mist';
import { ui, uiText } from '../../../../services/interfaceLanguage';
import { useMistWorkspace } from '../runtime/workspace';
import { useMistSession } from '../runtime/auth';
import { useNav } from '../nav';
import { businessNow } from '../runtime/businessClock';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { AGING_BUCKETS, paymentOutlook, payablesAging, supplierStatement } from '../../../../server/src/shared/mistPayableViews';
import { monthlyVouchers, VOUCHER_HEADERS, voucherRow } from '../../../../server/src/shared/mistVoucherExport';
import { downloadModuleXlsx } from './modules/ModuleWorkbench';
import { useTablePagination } from './modules/pageKit';
import { sanitizeExportFilename } from '../runtime/exportRequests';
import { exactSignedMinor } from './FinanceWorkspace';
import { maskRevalLineRef } from './FinanceBankAccounts';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { fmt } from '../data';

export function supplierStatementFilename(supplierName: string | undefined, currency: string, from: string, to: string, businessDate: string): string {
  const safeSupplier = sanitizeExportFilename(supplierName ?? '', '供应商');
  const range = [from, to].filter(Boolean).join('_');
  return sanitizeExportFilename(
    `供应商对账单-${safeSupplier}-${currency}${range ? `-${range}` : ''}-${businessDate}.xlsx`,
    `供应商对账单-${businessDate}.xlsx`,
  );
}

type Tab = 'outlook' | 'aging' | 'statement' | 'vouchers';

function AgingTableSection({ aging, scopeKey, canReadSuppliers }: {
  aging: ReturnType<typeof payablesAging>;
  scopeKey: string;
  canReadSuppliers: boolean;
}) {
  const { page, pages, setPage, start, end } = useTablePagination(aging.length, scopeKey);
  return aging.length ? <DataTable ariaLabel={uiText('应付账龄')} rows={aging.slice(start, end)} rowKey={r => `${(r as { supplierId?: string }).supplierId ?? r.supplier}\0${r.currency}`} density="comfy" columns={[
    { key: 's', header: '供应商', render: r => <span>{canReadSuppliers ? r.supplier : uiText('已隐藏')}</span> }, { key: 'c', header: '币种', render: r => r.currency },
    ...AGING_BUCKETS.map(([k, label]) => ({ key: k, header: label, align: 'right' as const, render: (r: typeof aging[number]) => r.buckets[k] ? fmt(r.buckets[k], 2) : '—' })),
    { key: 't', header: '合计', align: 'right', render: r => fmt(r.total, 2) },
  ]} footer={pages > 1 ? <Pagination page={page} pages={pages} onChange={setPage} /> : undefined} /> : <EmptyState compact title={uiText('没有未付票据')} />;
}

function StatementTableSection({ sec, supplierName, from, to, today, scopeKey, maskText, partialScopeBlocked = false }: {
  sec: ReturnType<typeof supplierStatement>[number];
  supplierName: string | undefined;
  from: string;
  to: string;
  today: string;
  scopeKey: string;
  maskText: (raw?: string) => string;
  partialScopeBlocked?: boolean;
}) {
  const rows = sec.lines.map((l, i) => ({ ...l, id: `${i}:${l.ref}` }));
  const { page, pages, setPage, start, end } = useTablePagination(rows.length, JSON.stringify([scopeKey, sec.currency, supplierName ?? '', from, to]));
  return <div className="mist-col">
    {partialScopeBlocked && <Banner tone="warn" title={uiText('部分往来扣款不可见，余额仅供局部参考')} />}
    <DataTable ariaLabel={ui`供应商对账 ${sec.currency}`} rows={rows.slice(start, end)} rowKey={l => l.id} density="comfy" columns={[
      { key: 'd', header: '日期', render: l => l.date }, { key: 'k', header: '类型', render: l => uiText(({ bill: '票据', payment: '付款', deduction: '扣款', refund: '预付退款' } as Record<string, string>)[l.kind] ?? l.kind) }, { key: 'r', header: '单据', render: l => <span>{maskText(l.ref)}</span> },
      { key: 'cr', header: '应付增加', align: 'right', render: l => l.credit ? fmt(l.credit, 2) : '' }, { key: 'dr', header: '支付 / 扣减', align: 'right', render: l => l.debit ? fmt(l.debit, 2) : '' }, { key: 'b', header: '余额', align: 'right', render: l => fmt(l.balance, 2) },
    ]} footer={pages > 1 ? <Pagination page={page} pages={pages} onChange={setPage} /> : undefined} />
    <div className="mist-row"><span className="mist-note">{ui`${sec.currency} 期初 ${fmt(sec.opening, 2)} · 期末 ${fmt(sec.closing, 2)}`}</span>{partialScopeBlocked && <Pill tone="warn">{uiText('部分可见')}</Pill>}<span className="mist-spacer" /><Button size="sm" disabled={partialScopeBlocked} title={partialScopeBlocked ? uiText('部分往来扣款不可见，暂不可导出对账单') : undefined} onClick={() => downloadModuleXlsx(supplierStatementFilename(supplierName, sec.currency, from, to, today), [{ name: '对账单', headers: ['日期', '类型', '单据', '应付增加', '支付/扣减', '余额'], rows: [['', '期初', '', '', '', sec.opening], ...sec.lines.map(l => [l.date, ({ bill: '票据', payment: '付款', deduction: '扣款', refund: '预付退款' })[l.kind], maskText(l.ref), l.credit || '', l.debit || '', l.balance]), ['', '期末', '', '', '', sec.closing]] }])}>{uiText('导出 Excel')}</Button></div>
  </div>;
}

function VoucherPreviewSection({ lines, error, taxMaskedBlocked = false, partialScopeBlocked = false, month, onMonthChange, today, scopeKey }: {
  lines: ReturnType<typeof monthlyVouchers>;
  error?: string;
  taxMaskedBlocked?: boolean;
  partialScopeBlocked?: boolean;
  month: string;
  onMonthChange: (next: string) => void;
  today: string;
  scopeKey: string;
}) {
  const rows = lines.map((l, i) => ({ ...l, id: `${i}:${l.no}:${l.account}` }));
  const { page, pages, setPage, start, end } = useTablePagination(rows.length, JSON.stringify([scopeKey, month]));
  let hasInvalidAmount = false;
  let debitMinor = 0;
  let creditMinor = 0;
  for (const l of lines) {
    if (l.debit != null) {
      const minor = exactSignedMinor(l.debit);
      if (minor === null) hasInvalidAmount = true;
      else debitMinor += minor;
    }
    if (l.credit != null) {
      const minor = exactSignedMinor(l.credit);
      if (minor === null) hasInvalidAmount = true;
      else creditMinor += minor;
    }
  }
  if (!Number.isSafeInteger(debitMinor) || !Number.isSafeInteger(creditMinor)) hasInvalidAmount = true;
  const missingRate = lines.filter(l => l.rate == null).length;
  const balanced = !hasInvalidAmount && debitMinor === creditMinor;
  const exportBlocked = Boolean(taxMaskedBlocked || partialScopeBlocked);
  return <div className="mist-col">
    <div className="mist-row" style={{ flexWrap: 'wrap', gap: 12 }}>
      <Field label={uiText('月份')}><TextInput aria-label={uiText('凭证月份')} type="month" value={month} onChange={e => onMonthChange(e.target.value)} /></Field>
      <span className="mist-spacer" />
      <Button variant="primary" disabled={Boolean(error) || exportBlocked || !lines.length} title={uiText(error || (exportBlocked ? '部分票据余额不可完整核对' : !lines.length ? '当月暂无可导出的财务分录' : undefined))} onClick={() => downloadModuleXlsx(sanitizeExportFilename(month ? `凭证-${month}-${today}.xlsx` : `凭证-${today}.xlsx`, `凭证-${today}.xlsx`), [{ name: '凭证', headers: VOUCHER_HEADERS, rows: lines.map(voucherRow) }])}>{uiText('导出凭证 Excel')}</Button>
    </div>
    {!error && taxMaskedBlocked && <div data-voucher-tax-masked><Banner tone="warn" title={uiText('部分票据余额不可完整核对')}>{uiText('计税金额')} · {uiText('已隐藏')}</Banner></div>}
    {error ? <Banner tone="warn" title={uiText(error)} /> : lines.length ? <>
      <div className="mist-row" style={{ flexWrap: 'wrap', gap: 8 }} data-voucher-summary>
        <span className="mist-note">{ui`${month} 共 ${lines.length} 条分录 · 借方合计 ${hasInvalidAmount ? '—' : fmt(debitMinor / 100, 2)} CNY · 贷方合计 ${hasInvalidAmount ? '—' : fmt(creditMinor / 100, 2)} CNY`}</span>
        {exportBlocked
          ? <Pill tone="warn">{uiText('部分可见')}</Pill>
          : <Pill tone={balanced ? 'ok' : 'bad'}>{uiText(hasInvalidAmount ? '存在无效金额' : balanced ? '借贷平衡' : '存在借贷差额')}</Pill>}
        {missingRate > 0 && <Pill tone="warn">{ui`${missingRate} 条外币分录缺当月月末汇率`}</Pill>}
      </div>
      <DataTable ariaLabel={uiText('凭证分录预览')} rows={rows.slice(start, end)} rowKey={l => l.id} density="comfy" columns={[
        { key: 'd', header: '日期', width: '96px', render: l => l.date },
        { key: 'n', header: '凭证号', width: '88px', render: l => l.no },
        { key: 's', header: '摘要', width: 'minmax(160px,2fr)', render: l => <span>{l.summary}</span> },
        { key: 'a', header: '科目', width: 'minmax(140px,1.4fr)', render: l => <span>{`${l.account} ${l.accountName}`}</span> },
        { key: 'o', header: '原币', width: '120px', align: 'right', hideOnMobile: true, render: l => `${fmt(l.amount, 2)} ${l.currency}${l.currency !== 'CNY' && l.rate != null ? ` @${l.rate}` : ''}` },
        { key: 'dr', header: '借方（CNY）', width: '112px', align: 'right', render: l => l.debit != null ? fmt(l.debit, 2) : '' },
        { key: 'cr', header: '贷方（CNY）', width: '112px', align: 'right', render: l => l.credit != null ? fmt(l.credit, 2) : '' },
      ]} footer={pages > 1 ? <Pagination page={page} pages={pages} onChange={setPage} /> : undefined} />
    </> : <EmptyState compact title={ui`${month} 暂无可导出的财务分录`} />}
  </div>;
}

export function FinanceLedgers() {
  const { state, workspace } = useMistWorkspace(), session = useMistSession(), { route } = useNav();
  const canReadSuppliers = session.hasPermission('suppliers:read' as never);
  const canReadCustomers = session.hasPermission('relations:read' as never);
  const canReadTaxBase = session.hasPermission('sensitive:tax_base' as never);
  const canReadExportRebate = session.hasPermission('tax:read' as never) && !workspace?.access?.hidden?.some(s => s.key === 'exportRebate');
  const claimsHidden = !session.hasPermission('aftersales:read' as never) || Boolean(workspace?.access?.hidden?.some(s => s.key === 'claims'));
  const payablesHidden = !session.hasPermission('invoices:read' as never) || !session.hasPermission('vouchers:read' as never) || Boolean(workspace?.access?.hidden?.some(s => s.key === 'payables'));
  const hasTaxMaskedRecords = (state?.payables?.bills || []).some(b => b.state !== 'void' && !b.opening && Boolean(b.taxMasked))
    || (state?.exportRebate?.claims || []).some(c => Boolean(c.taxMasked));
  const taxMaskedBlocked = !canReadTaxBase || hasTaxMaskedRecords;
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspace?.id ?? ''}`;
  const today = platformBusinessDate(businessNow()), [tab, setTab] = React.useState<Tab>(() => (route.id === 'vouchers' || payablesHidden) ? 'vouchers' : 'outlook');
  const activeTab: Tab = payablesHidden ? 'vouchers' : tab;
  React.useEffect(() => { if (route.id === 'vouchers' || (payablesHidden && tab !== 'vouchers')) setTab('vouchers'); }, [route.id, payablesHidden, tab]);
  const supplierMap = new Map<string, string>();
  for (const b of state?.payables?.bills || []) {
    if (b.supplierId) supplierMap.set(b.supplierId, b.supplier || supplierMap.get(b.supplierId) || '');
  }
  for (const p of state?.payables?.payments || []) {
    if (p.supplierId && !supplierMap.has(p.supplierId)) supplierMap.set(p.supplierId, p.supplier || '');
  }
  for (const pl of state?.payables?.plans || []) {
    if (pl.supplierId && !supplierMap.has(pl.supplierId)) supplierMap.set(pl.supplierId, pl.supplier || '');
  }
  if (!claimsHidden) {
    for (const d of state?.payables?.deductions || []) {
      if (d.supplierId && !supplierMap.has(d.supplierId)) supplierMap.set(d.supplierId, d.supplier || '');
    }
  }
  const suppliers = [...supplierMap.entries()].map(([id, name], idx) => [id, canReadSuppliers ? name : ui`供应商 ${idx + 1}`] as [string, string]);
  const [supplierId, setSupplierId] = React.useState(''), [from, setFrom] = React.useState(today.slice(0, 4) + '-01-01'), [to, setTo] = React.useState(today);
  const lastMonth = (() => { const [y, m] = today.split('-').map(Number); return `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`; })(), [month, setMonth] = React.useState(lastMonth);
  const prevScopeRef = React.useRef(scopeKey);
  React.useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      setSupplierId('');
      setFrom(today.slice(0, 4) + '-01-01');
      setTo(today);
      setMonth(lastMonth);
    }
  }, [scopeKey, today, lastMonth]);
  const fromTrim = from.trim(), toTrim = to.trim();
  const invalidDateFormat = Boolean((fromTrim && !isCalendarDay(fromTrim)) || (toTrim && !isCalendarDay(toTrim)));
  const invalidDateRange = Boolean(!invalidDateFormat && fromTrim && toTrim && fromTrim > toTrim);
  const invalidStatementDate = invalidDateFormat || invalidDateRange;
  const effectiveSupplierId = prevScopeRef.current === scopeKey ? supplierId : '';
  const outlookView = React.useMemo<{ rows: ReturnType<typeof paymentOutlook>; error: string }>(() => {
    if (!state || payablesHidden || activeTab !== 'outlook') return { rows: [], error: '' };
    try {
      return { rows: paymentOutlook(state, today), error: '' };
    } catch (err) {
      return { rows: [], error: err instanceof Error ? err.message : '付款计划数据暂不可汇总，请检查应付单据' };
    }
  }, [state, payablesHidden, activeTab, today]);
  const agingView = React.useMemo<{ rows: ReturnType<typeof payablesAging>; error: string }>(() => {
    if (!state || payablesHidden || activeTab !== 'aging') return { rows: [], error: '' };
    try {
      return { rows: payablesAging(state, today), error: '' };
    } catch (err) {
      return { rows: [], error: err instanceof Error ? err.message : '应付账龄数据暂不可汇总，请检查应付单据' };
    }
  }, [state, payablesHidden, activeTab, today]);
  const hiddenLedgerTokens = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskLedgerText = React.useCallback(
    (raw?: string) => (raw && hiddenLedgerTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenLedgerTokens, uiText('已隐藏')) : (raw || '')),
    [hiddenLedgerTokens],
  );
  const statementView = React.useMemo<{ sections: ReturnType<typeof supplierStatement>; error: string }>(() => {
    if (!state || payablesHidden || activeTab !== 'statement' || !effectiveSupplierId || invalidStatementDate) return { sections: [], error: '' };
    try {
      const statementState = claimsHidden && state.payables?.deductions?.length
        ? { ...state, payables: { ...state.payables, deductions: [] } }
        : state;
      return { sections: supplierStatement(statementState, effectiveSupplierId, fromTrim, toTrim), error: '' };
    } catch (err) {
      return { sections: [], error: err instanceof Error ? err.message : '供应商对账单暂不可生成，请检查往来单据' };
    }
  }, [state, payablesHidden, claimsHidden, activeTab, effectiveSupplierId, invalidStatementDate, fromTrim, toTrim]);
  const voucherPreview = React.useMemo<{ lines: ReturnType<typeof monthlyVouchers>; error: string }>(() => {
    if (!state || activeTab !== 'vouchers') return { lines: [], error: '' };
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { lines: [], error: '请选择有效月份（YYYY-MM）' };
    try {
      const hidden = uiText('已隐藏');
      const hiddenNames = collectHiddenTextTokens(
        state,
        { canReadCustomers, canReadSuppliers },
        hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms,
      );
      const maskText = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames, hidden) : (raw || ''));
      const hideExportRebate = !canReadTaxBase || !canReadExportRebate;
      const needsProjection = !canReadSuppliers || !canReadCustomers || claimsHidden || payablesHidden || !canReadTaxBase || !canReadExportRebate || hiddenNames.length > 0;
      const voucherState = !needsProjection
        ? state
        : (() => {
            const payablePaymentIds = new Set<string>();
            const supplierPaymentCodes = new Set<string>();
            for (const sp of state.payables?.payments || []) {
              if (sp.paymentId) payablePaymentIds.add(sp.paymentId);
              if (sp.code) supplierPaymentCodes.add(sp.code);
            }
            for (const mv of state.payables?.prepaymentMoves || []) {
              if (mv.paymentId) payablePaymentIds.add(mv.paymentId);
            }
            const customerLinkedReceiptIds = new Set<string>();
            for (const a of state.orderFunding?.assignments || []) if (a.state === 'active' && a.receiptId) customerLinkedReceiptIds.add(a.receiptId);
            for (const a of state.allocations || []) if (a.receiptId) customerLinkedReceiptIds.add(a.receiptId);
            const factoryRecoveryReceiptIds = new Set(
              (state.platform?.claims || []).flatMap(claim =>
                (claim.coordination?.recoveries || []).flatMap(rec =>
                  (rec.settlements || []).filter(entry => entry.kind === 'receipt' && entry.receiptId).map(entry => entry.receiptId as string),
                ),
              ),
            );
            const customerRefundIds = new Set(
              (state.platform?.creditApplications || []).map(a => a.paymentId).filter(Boolean) as string[],
            );
            const rebateReceiptIds = new Set(
              (state.exportRebate?.claims || []).flatMap(claim =>
                (claim.receipts || []).filter(entry => !entry.reversed && entry.receiptId).map(entry => entry.receiptId),
              ),
            );
            const canShowUnassignedPayee = canReadSuppliers && canReadCustomers && !claimsHidden && !payablesHidden;
            const filteredReceipts = (state.receipts || [])
              .filter(r => (!hideExportRebate || !rebateReceiptIds.has(r.id))
                && !(claimsHidden && factoryRecoveryReceiptIds.has(r.id) && !customerLinkedReceiptIds.has(r.id)))
              .map(r => {
                const hidePayer = !canReadCustomers
                  || (factoryRecoveryReceiptIds.has(r.id) && (!canReadSuppliers || claimsHidden))
                  || (!customerLinkedReceiptIds.has(r.id) && (!canReadSuppliers || claimsHidden || !state.platform));
                if (hidePayer && r.payer) return { ...r, payer: hidden };
                const maskedPayer = r.payer ? maskText(r.payer) : r.payer;
                return maskedPayer !== r.payer ? { ...r, payer: maskedPayer } : r;
              });
            const isPaymentSupplierLinked = (p: (typeof state.payments)[number]) => {
              const revHit = /^冲回 (\S+)/.exec(p.ref || '');
              return payablePaymentIds.has(p.id)
                || Boolean(p.reversalOf && payablePaymentIds.has(p.reversalOf))
                || Boolean(revHit && supplierPaymentCodes.has(revHit[1]));
            };
            const filteredPayments = (state.payments || [])
              .filter(p => !(claimsHidden && (customerRefundIds.has(p.id) || Boolean(p.reversalOf && customerRefundIds.has(p.reversalOf))))
                && !(payablesHidden && isPaymentSupplierLinked(p)))
              .map(p => {
                const isSupplierLinked = isPaymentSupplierLinked(p);
                const isCustomerRefund = customerRefundIds.has(p.id)
                  || Boolean(p.reversalOf && customerRefundIds.has(p.reversalOf));
                const hidePayee = Boolean(p.payee) && (isSupplierLinked
                  ? (!canReadSuppliers || payablesHidden || !state.payables)
                  : isCustomerRefund
                    ? (!canReadCustomers || claimsHidden || !state.platform)
                    : !canShowUnassignedPayee);
                const nextPayee = hidePayee ? hidden : (p.payee ? maskText(p.payee) : p.payee);
                const nextRef = p.ref ? maskText(p.ref) : p.ref;
                return nextPayee !== p.payee || nextRef !== p.ref ? { ...p, payee: nextPayee, ref: nextRef } : p;
              });
            const nextPayables = payablesHidden
              ? undefined
              : (!canReadSuppliers || claimsHidden || !canReadTaxBase) && state.payables
                ? {
                    ...state.payables,
                    bills: (state.payables.bills || []).map(b => ({
                      ...b,
                      ...(!canReadSuppliers ? { supplier: hidden } : {}),
                      ...(!canReadTaxBase ? { taxAmount: 0, taxRate: '', taxMasked: true } : {}),
                    })),
                    settlements: !canReadSuppliers
                      ? (state.payables.settlements || []).map(s => ({ ...s, supplier: hidden }))
                      : state.payables.settlements,
                    deductions: claimsHidden
                      ? []
                      : !canReadSuppliers
                        ? (state.payables.deductions || []).map(d => ({ ...d, supplier: hidden }))
                        : state.payables.deductions,
                    payments: !canReadSuppliers
                      ? (state.payables.payments || []).map(p => ({ ...p, supplier: hidden }))
                      : state.payables.payments,
                    prepaymentMoves: !canReadSuppliers
                      ? (state.payables.prepaymentMoves || []).map(mv => ({ ...mv, supplier: hidden }))
                      : state.payables.prepaymentMoves,
                  }
                : state.payables;
            const nextPlatform = claimsHidden && state.platform
              ? { ...state.platform, claims: [], credits: [], creditApplications: [] }
              : !canReadSuppliers && state.platform?.claims
                ? {
                    ...state.platform,
                    claims: state.platform.claims.map(claim => claim.coordination?.recoveries?.length
                      ? {
                          ...claim,
                          coordination: {
                            ...claim.coordination,
                            recoveries: claim.coordination.recoveries.map(rec => ({ ...rec, supplierName: rec.supplierName ? hidden : rec.supplierName })),
                          },
                        }
                      : claim),
                  }
                : state.platform;
            return {
              ...state,
              ...(!canReadCustomers ? { customers: (state.customers || []).map(c => ({ ...c, name: hidden })) } : {}),
              invoices: (state.invoices || []).map(i => ({
                ...i,
                ...(!canReadCustomers && i.customer ? { customer: hidden } : {}),
                ...(!canReadTaxBase && i.invoiceKind === 'domestic_vat' ? { taxAmount: 0, vatRate: 0 } : {}),
                ...(i.writeoffs?.length
                  ? { writeoffs: i.writeoffs.map(w => w.reason ? { ...w, reason: maskText(w.reason) } : w) }
                  : {}),
              })),
              receipts: filteredReceipts,
              payments: filteredPayments,
              payables: nextPayables,
              exportRebate: hideExportRebate ? undefined : state.exportRebate,
              platform: nextPlatform,
              ...(state.fxRevaluations?.length
                ? {
                    fxRevaluations: state.fxRevaluations.map(rv => ({
                      ...rv,
                      lines: (rv.lines || [])
                        .filter(l => !payablesHidden || (l.kind !== 'payable' && l.kind !== 'supplierUnapplied'))
                        .map(l => ({
                          ...l,
                          ref: maskRevalLineRef(l, { canReadCustomers, canReadSuppliers, claimsHidden, payablesHidden }),
                        })),
                    })),
                  }
                : {}),
            };
          })();
      const rawLines = monthlyVouchers(voucherState, month);
      const lines = hiddenNames.length
        ? rawLines.map(line => ({ ...line, summary: maskText(line.summary) }))
        : rawLines;
      return { lines, error: '' };
    } catch (err) {
      return { lines: [], error: err instanceof Error ? err.message : '凭证数据暂不可导出，请检查当月单据' };
    }
  }, [state, activeTab, month, canReadSuppliers, canReadCustomers, canReadTaxBase, canReadExportRebate, claimsHidden, payablesHidden]);
  if (!session.hasPermission('vouchers:read' as never)) {
    return <Card><CardHeader title={uiText('应付与账务')} /><EmptyState compact title={uiText('当前账号无权查看应付与账务')} /></Card>;
  }
  if (!state) return null;
  const outlook = outlookView.rows, aging = agingView.rows, statement = statementView.sections;
  const totals = (items: Array<{ currency: string; amount: number }>) => { const m = new Map<string, number>(); for (const i of items) addToMapRounded(m, i.currency, i.amount, 2); return [...m].map(([c, n]) => `${fmt(n, 2)} ${c}`).join(' / ') || '—'; };
  return <Card>
    <CardHeader title={uiText('应付与账务')} />
    <div className="mist-card-body mist-col">
      <Tabs<Tab> value={activeTab} onChange={setTab} options={[
        ...(payablesHidden ? [] : [{ value: 'outlook' as const, label: '付款计划总览' }, { value: 'aging' as const, label: '应付账龄' }, { value: 'statement' as const, label: '供应商对账单' }]),
        { value: 'vouchers', label: '凭证导出' },
      ]} />
      {activeTab === 'outlook' && (outlookView.error ? <Banner tone="warn" title={uiText('付款计划总览暂不可汇总')}>{uiText(outlookView.error)}</Banner> : <DataTable ariaLabel={uiText('付款计划总览')} rows={outlook} rowKey={w => w.start} density="comfy" columns={[
        { key: 'w', header: '周（起）', render: w => w.start },
        { key: 'n', header: '笔数', align: 'right', render: w => w.items.length },
        { key: 't', header: '应付', align: 'right', render: w => totals(w.items) },
        { key: 'o', header: '', render: w => w.items.some(i => i.overdue) ? <Pill tone="bad">{uiText('含逾期')}</Pill> : null },
        { key: 'd', header: '明细', render: w => <small className="mist-muted">{w.items.slice(0, 4).map(i => `${canReadSuppliers ? i.supplier : uiText('已隐藏')} ${fmt(i.amount, 2)} ${i.currency}`).join('；')}{w.items.length > 4 ? ' …' : ''}</small> },
      ]} />)}
      {activeTab === 'aging' && (agingView.error ? <Banner tone="warn" title={uiText('应付账龄暂不可汇总')}>{uiText(agingView.error)}</Banner> : <AgingTableSection aging={aging} scopeKey={scopeKey} canReadSuppliers={canReadSuppliers} />)}
      {activeTab === 'statement' && <>
        <FormGrid><Field label={uiText('供应商')}><Select aria-label={uiText('对账供应商')} value={effectiveSupplierId} onChange={e => setSupplierId(e.target.value)} options={[{ value: '', label: '请选择' }, ...suppliers.map(([id, name]) => ({ value: id, label: name, preserveLabel: true }))]} /></Field><Field label={uiText('起')}><TextInput aria-label={uiText('对账起始日')} type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field><Field label={uiText('止')}><TextInput aria-label={uiText('对账截止日')} type="date" value={to} onChange={e => setTo(e.target.value)} /></Field></FormGrid>
        {invalidStatementDate && <Banner tone="warn" title={uiText(invalidDateFormat ? '对账日期无效' : '对账起始日不能晚于截止日')} />}
        {statementView.error && <Banner tone="warn" title={uiText('供应商对账单暂不可生成')}>{uiText(statementView.error)}</Banner>}
        {!statementView.error && statement.map(sec => <StatementTableSection key={sec.currency} sec={sec} supplierName={canReadSuppliers ? maskLedgerText(suppliers.find(([id]) => id === effectiveSupplierId)?.[1]) : undefined} from={fromTrim} to={toTrim} today={today} scopeKey={`${scopeKey}\0${effectiveSupplierId}`} maskText={maskLedgerText} partialScopeBlocked={claimsHidden} />)}
        {effectiveSupplierId && !invalidStatementDate && !statementView.error && !statement.length && <EmptyState compact title={uiText('该期间没有往来')} />}
      </>}
      {activeTab === 'vouchers' && <VoucherPreviewSection lines={voucherPreview.lines} error={voucherPreview.error} taxMaskedBlocked={taxMaskedBlocked} partialScopeBlocked={payablesHidden || claimsHidden || !canReadExportRebate} month={month} onMonthChange={setMonth} today={today} scopeKey={scopeKey} />}
    </div>
  </Card>;
}
