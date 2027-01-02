import { addToMap } from '../../../../server/src/shared/numericMap';
import { FinanceLedgers } from './FinanceLedgers';
import { uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import {businessNow} from '../runtime/businessClock';
/** Four finance entrances. Only existing workspace facts are projected; unavailable accounting capabilities stay explicit. */
import React from 'react';
import { ArrowDownLeft, ArrowUpRight, FileText, Landmark, ReceiptText } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, Dialog, EmptyState, Facts, Mono, ObjectCell, Pagination, Pill, SearchField, Segmented, StatCard, StatGrid, Tabs, Toolbar, type Column } from '../../../../components/mist';
import type { MistState, MistReceipt, MistPayment } from '../../../../server/src/shared/mistWorkspace';
import type { MistFxRecord } from '../../../../server/src/shared/mistWorkspace';
import { isRecognizedMistInvoice, mistBankAccountBalances, mistFxLockUsage } from '../../../../server/src/shared/mistWorkspacePure';
import { parseMoneyMinor } from '../../../../server/src/shared/mistReconcileMath';
import { mistInvoiceCustomerId, mistInvoiceCustomerName } from '../../../../server/src/shared/mistOpeningBalance';
import { AccountAssignDialog, BankAccountDialog, FxAllocateDialog, FxDialog, fxUnallocatedMinor, FxPeriodRatesCard, FxReverseDialog, FxRevaluationCard, PeriodCloseCard, AccountStatusCell, accountLabel, editAccountDraft, newAccountDraft, newFxDraft, useBankAccountCommand } from './FinanceBankAccounts';
import { useMistWorkspace } from '../runtime/workspace';
import { useMistSession, useOptionalMistSession } from '../runtime/auth';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import { useNav } from '../nav';
import { View } from '../../../../types';
import { ActionBar, businessWhen, DetailBlock, DetailBody, ListDetail, ListDetailPage, PreviewSummary, useListDetailRoute } from './modules/pageKit';
import { downloadMistCsv } from './OrderListPage';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { payableSources, supplierPayableSummary } from '../../../../server/src/shared/mistPayables';
import { monthLocked } from '../../../../server/src/shared/mistPeriodClose';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
export { FinancePayables } from './FinancePayables';

/** 精确十进制转有符号整数分（非负且不超过两位小数优先走 parseMoneyMinor；支持负数与 3+ 位小数半入；超界或异常值返回 null 而非抛异常）。 */
export function exactSignedMinor(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  if (value === 0) return 0;
  if (Math.abs(value) > Number.MAX_SAFE_INTEGER / 100) return null;
  if (value > 0) {
    const fast = parseMoneyMinor(value);
    if (fast !== null) return fast;
  }
  const sign = value < 0 ? -1 : 1;
  const source = String(Math.abs(value));
  const [mantissa, expPart] = source.toLowerCase().split('e');
  const exp = (expPart ? Number(expPart) : 0) + 2;
  if (!Number.isSafeInteger(exp)) return null;
  const dot = mantissa.indexOf('.');
  const digits = (dot === -1 ? mantissa : mantissa.slice(0, dot) + mantissa.slice(dot + 1)).replace(/^0+/, '') || '0';
  const fracLen = dot === -1 ? 0 : mantissa.length - dot - 1;
  const shift = exp - fracLen;
  if (digits === '0') return 0;
  if (shift > 20) return null;
  let intStr: string;
  let fracStr: string;
  if (shift >= 0) {
    intStr = digits + '0'.repeat(shift);
    fracStr = '';
  } else {
    const cut = digits.length + shift;
    if (cut > 0) {
      intStr = digits.slice(0, cut);
      fracStr = digits.slice(cut);
    } else {
      intStr = '0';
      fracStr = '0'.repeat(-cut) + digits;
    }
  }
  if (!/^\d+$/.test(intStr)) return null;
  let cents = BigInt(intStr);
  if (fracStr.length > 0 && fracStr[0] >= '5') cents += BigInt(1);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const num = Number(cents);
  return num === 0 ? 0 : sign * num;
}

export type FinanceArea = 'receivables' | 'payables' | 'records' | 'accounts';
export function financeArea(section?: string): FinanceArea { return section?.startsWith('records:') ? 'records' : section?.startsWith('payables:') ? 'payables' : section === 'payables' || section === 'records' || section === 'accounts' ? section : 'receivables'; }
export function financeCurrencyTotals(rows: ReadonlyArray<{ currency: string; amount: number }>) {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const minor = exactSignedMinor(row.amount);
    if (minor === null) continue;
    addToMap(totals, row.currency, minor);
  }
  return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, minor]) => ({ currency, amount: minor / 100 }));
}
const money = (amount: number, currency: string) => Number.isFinite(amount) ? `${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}` : '—';
const totalsText = (totals: ReturnType<typeof financeCurrencyTotals>) => totals.map(t => money(t.amount, t.currency)).join(' · ') || uiText('暂无已登记金额');

export function FinanceEntrances({ state, area, onChange, accounts = true }: { state: MistState | null; area: FinanceArea; onChange: (area: FinanceArea, section?: string) => void; accounts?: boolean }) {
  useInterfaceLanguage();
  // 应付数据被服务端按读权限隐藏时不下发；没有票据事实就不能给出“还没收到票”的金额。
  const payablesHidden = (useMistWorkspace().workspace?.access?.hidden ?? []).some(section => section.key === 'payables');
  const open = financeCurrencyTotals((state?.invoices || []).filter(i => isRecognizedMistInvoice(i) && i.open > 0).map(i => ({ currency: i.currency, amount: i.open })));
  const unallocated = financeCurrencyTotals((state?.receipts || []).filter(r => r.remaining > 0).map(r => ({ currency: r.currency, amount: r.remaining })));
  const payable = financeCurrencyTotals(state ? supplierPayableSummary(state, platformBusinessDate(businessNow())).filter(r => r.open > 0).map(r => ({ currency: r.currency, amount: r.open })) : []);
  const bank = state ? mistBankAccountBalances(state) : null, balances = financeCurrencyTotals((bank?.accounts || []).map(a => ({ currency: a.account.currency, amount: a.balance })));
  const unassigned = bank ? bank.unassigned.receipts + bank.unassigned.payments : 0;
  const amount = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // 多币种时每个币种一行（与报表中心统计卡一致），不折算、不合计。
  const stat = (totals: ReturnType<typeof financeCurrencyTotals>): React.ReactNode => totals.length === 1 ? amount(totals[0].amount) : totals.length ? <span className="mist-stat-lines">{totals.map(t => <span key={t.currency}>{t.currency} {amount(t.amount)}</span>)}</span> : '—';
  const foot = (totals: ReturnType<typeof financeCurrencyTotals>, fallback: string) => totals.length ? '' : fallback;
  // 待登记票据与「待登记来源」列表同源：同一份 payableSources 行，取同一列 uninvoiced。
  const partialPayable = !!state?.partialPayableBills?.length;
  const allPayableSources = state && !payablesHidden ? payableSources(state) : [];
  const hasMaskedPayableSource = allPayableSources.some(s => s.ceilingMasked);
  const unregistered = allPayableSources.filter(s => s.uninvoiced > 0);
  const unregisteredTotals = financeCurrencyTotals(unregistered.map(s => ({ currency: s.purchase.currency, amount: s.uninvoiced })));
  return <div className="mist-section" data-finance-entrances>
    <StatGrid cols={(accounts ? 4 : 3) + (payablesHidden ? 0 : 1)}>
      <StatCard icon={ReceiptText} label={uiText("应收未收")} value={stat(open)} unit={uiText(open.length === 1 ? open[0].currency : undefined)} foot={foot(open, totalsText(open))} onClick={() => onChange('receivables')} />
      <StatCard icon={ArrowUpRight} label={uiText("应付未付")} value={partialPayable ? uiText('部分可见') : stat(payable)} unit={uiText(!partialPayable && payable.length === 1 ? payable[0].currency : undefined)} foot={partialPayable ? uiText('部分票据余额不可完整核对') : foot(payable, '按已登记的供应商票据计算')} onClick={() => onChange('payables')} />
      <StatCard icon={ArrowDownLeft} label={uiText("到账待核销")} value={state?.partialReceipts?.length ? uiText('部分可见') : stat(unallocated)} unit={uiText(!state?.partialReceipts?.length && unallocated.length === 1 ? unallocated[0].currency : undefined)} foot={state?.partialReceipts?.length ? uiText('部分到账余额不可见') : foot(unallocated, totalsText(unallocated))} onClick={() => onChange('records')} />
      {accounts && <StatCard icon={Landmark} label={uiText("公司账户余额")} value={bank?.accounts.length ? stat(balances) : '—'} unit={uiText(balances.length === 1 ? balances[0].currency : undefined)} foot={bank?.accounts.length ? (unassigned ? ui`待归属 · ${unassigned}` : undefined) : uiText('未登记账户')} onClick={() => onChange('accounts')} />}
      {!payablesHidden && <StatCard icon={FileText} label={uiText("待登记票据")} value={partialPayable ? uiText('部分可见') : hasMaskedPayableSource ? uiText('已隐藏') : stat(unregisteredTotals)} unit={uiText(!partialPayable && !hasMaskedPayableSource && unregisteredTotals.length === 1 ? unregisteredTotals[0].currency : undefined)} foot={partialPayable ? uiText('部分票据余额不可完整核对') : hasMaskedPayableSource ? uiText('部分合同金额已隐藏，请按发票核对') : unregistered.length ? ui`${unregistered.length} 张合同` : uiText('暂无')} onClick={() => onChange('payables', 'payables:sources')} />}
    </StatGrid>
    <Tabs<FinanceArea> value={area} onChange={onChange} options={[{ value: 'receivables', label: '应收待办' }, { value: 'payables', label: '应付待办' }, { value: 'records', label: '收付款记录' }, ...(accounts ? [{ value: 'accounts' as const, label: '账户与余额' }] : [])]} />
  </div>;
}

const PAGE_SIZE = 20;
type FinanceRecordFilter = 'all' | 'receipt' | 'payment' | 'unassigned';
const recordFilter = (section?: string): FinanceRecordFilter => { const value=section?.split(':')[1]; return value==='receipt'||value==='payment'||value==='unassigned'?value:'all'; };
const recordSection = (filter: FinanceRecordFilter) => filter==='all'?'records':`records:${filter}`;
type FinanceRecord = { id: string; code: string; date: string; party: string; partyMasked?: boolean; amount: number; currency: string; ref: string; refMasked?: boolean; direction: 'receipt' | 'payment'; receipt?: MistReceipt; payment?: MistPayment };
export type FinanceRecordsVisibility = {
  canReadSuppliers?: boolean;
  canReadCustomers?: boolean;
  claimsHidden?: boolean;
  payablesHidden?: boolean;
};
export function financeRecords(
  state: MistState | null,
  canReadSuppliersOrVis: boolean | FinanceRecordsVisibility = true,
  canReadCustomersArg = true,
): FinanceRecord[] {
  const canReadSuppliers = typeof canReadSuppliersOrVis === 'boolean' ? canReadSuppliersOrVis : (canReadSuppliersOrVis?.canReadSuppliers ?? true);
  const canReadCustomers = typeof canReadSuppliersOrVis === 'boolean' ? canReadCustomersArg : (canReadSuppliersOrVis?.canReadCustomers ?? true);
  const claimsHidden = typeof canReadSuppliersOrVis === 'boolean' ? false : (canReadSuppliersOrVis?.claimsHidden ?? false);
  const payablesHidden = typeof canReadSuppliersOrVis === 'boolean' ? false : (canReadSuppliersOrVis?.payablesHidden ?? false);
  const supplierPaymentIds = new Set<string>();
  const supplierPaymentCodes = new Set<string>();
  const customerLinkedReceiptIds = new Set<string>();
  for (const a of state?.allocations || []) {
    if (a.receiptId) customerLinkedReceiptIds.add(a.receiptId);
  }
  for (const a of state?.orderFunding?.assignments || []) {
    if (a.state === 'active' && a.receiptId) customerLinkedReceiptIds.add(a.receiptId);
  }
  const factoryRecoveryReceiptIds = new Set<string>();
  for (const claim of state?.platform?.claims || []) {
    for (const rec of claim.coordination?.recoveries || []) {
      for (const entry of rec.settlements || []) {
        if (entry.kind === 'receipt' && entry.receiptId) factoryRecoveryReceiptIds.add(entry.receiptId);
      }
    }
  }
  for (const sp of state?.payables?.payments || []) {
    if (sp.paymentId) supplierPaymentIds.add(sp.paymentId);
    if (sp.code) supplierPaymentCodes.add(sp.code);
  }
  for (const mv of state?.payables?.prepaymentMoves || []) {
    if (mv.paymentId) supplierPaymentIds.add(mv.paymentId);
  }
  const customerRefundPaymentIds = new Set<string>();
  for (const app of state?.platform?.creditApplications || []) {
    if (app.paymentId) customerRefundPaymentIds.add(app.paymentId);
  }
  const hiddenPartyNames = state
    ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms)
    : [];
  const maskRecordRef = (rawRef: string | undefined, maskedPartyName?: string): { ref: string; refMasked: boolean } => {
    const raw = rawRef || '';
    if (!raw) return { ref: '', refMasked: false };
    const extra = maskedPartyName && maskedPartyName.trim().length >= 2 ? [maskedPartyName.trim()] : [];
    const tokens = extra.length ? [...new Set([...hiddenPartyNames, ...extra])].sort((a, b) => b.length - a.length) : hiddenPartyNames;
    if (!tokens.length) return { ref: raw, refMasked: false };
    const masked = replaceHiddenCounterpartyNames(raw, tokens, uiText('已隐藏'));
    return { ref: masked, refMasked: masked !== raw };
  };
  return [
    ...(state?.receipts || []).map(r => {
      const isFactoryRecovery = factoryRecoveryReceiptIds.has(r.id);
      const isCustomerLinked = customerLinkedReceiptIds.has(r.id);
      const hidePayer = !canReadCustomers
        || (isFactoryRecovery && (!canReadSuppliers || claimsHidden || !state?.platform))
        || (!isCustomerLinked && (!canReadSuppliers || claimsHidden || !state?.platform));
      const { ref, refMasked } = maskRecordRef(r.ref, hidePayer ? r.payer : undefined);
      return { id: r.id, code: r.code, date: r.date, party: hidePayer ? (r.payer ? uiText('已隐藏') : '') : r.payer, ...(hidePayer && r.payer ? { partyMasked: true } : {}), amount: r.amount, currency: r.currency, ref, ...(refMasked ? { refMasked: true } : {}), direction: 'receipt' as const, receipt: r };
    }),
    ...(state?.payments || []).map(p => {
      const revHit = /^冲回 (\S+)/.exec(p.ref || '');
      const isSupplierLinked = supplierPaymentIds.has(p.id)
        || Boolean(p.reversalOf && supplierPaymentIds.has(p.reversalOf))
        || Boolean(revHit && supplierPaymentCodes.has(revHit[1]));
      const isCustomerRefund = customerRefundPaymentIds.has(p.id)
        || Boolean(p.reversalOf && customerRefundPaymentIds.has(p.reversalOf));
      const hidePayee = isSupplierLinked
        ? (!canReadSuppliers || payablesHidden)
        : isCustomerRefund
          ? (!canReadCustomers || claimsHidden)
          : !(canReadSuppliers && canReadCustomers && !claimsHidden && !payablesHidden);
      const { ref, refMasked } = maskRecordRef(p.ref, hidePayee ? p.payee : undefined);
      return { id: p.id, code: p.code, date: p.date, party: hidePayee ? (p.payee ? uiText('已隐藏') : '') : p.payee, ...(hidePayee && p.payee ? { partyMasked: true } : {}), amount: p.amount, currency: p.currency, ref, ...(refMasked ? { refMasked: true } : {}), direction: 'payment' as const, payment: p };
    }),
  ].sort((a, b) => b.date.localeCompare(a.date) || a.code.localeCompare(b.code));
}
export function factoryReceiptUses(state:MistState|null,receiptId:string){
 return (state?.platform?.claims??[]).flatMap(claim=>(claim.coordination?.recoveries??[]).flatMap(recovery=>(recovery.settlements??[]).filter(entry=>entry.kind==='receipt'&&!entry.reversed&&entry.receiptId===receiptId).map(entry=>({id:entry.id,claimId:claim.id,claimCode:claim.code,supplier:recovery.supplierName,amount:entry.amount,currency:entry.currency,date:entry.date,actor:entry.by}))));
}
export function FinanceRecords({ onReceipt }: { onReceipt: (id: string) => void }) {
  useInterfaceLanguage();
  const workspace = useMistWorkspace(), { state, loading } = workspace, { route, go } = useNav(), session=useMistSession(),canReconcile=session.hasPermission(MIST_FINANCE_SCOPES.reconcile),canReadSuppliers=session.hasPermission('suppliers:read'),canReadCustomers=session.hasPermission('relations:read'),canOpenClaims=session.canAccessView?session.canAccessView(View.Claims):true,accountsVisible=session.hasPermission(MIST_FINANCE_SCOPES.voucher)&&!workspace.workspace?.access?.hidden.some(section=>section.key==='bankAccounts');
  const claimsHidden = !session.hasPermission('aftersales:read' as never) || Boolean(workspace.workspace?.access?.hidden?.some(section => section.key === 'claims'));
  const payablesHidden = (!session.hasPermission('vouchers:read') && !session.hasPermission('invoices:read')) || Boolean(workspace.workspace?.access?.hidden?.some(section => section.key === 'payables'));
  const [query, setQuery] = React.useState(''), [direction, setDirection] = React.useState<FinanceRecordFilter>(()=>recordFilter(route.section)), [currency, setCurrency] = React.useState('all');
  const [selected, setSelected] = React.useState(route.id || ''), [drawer, setDrawer] = React.useState(!!route.id), full = useListDetailRoute();
  React.useEffect(() => { setSelected(route.id || ''); setDrawer(!!route.id); }, [route.id]);
  React.useEffect(()=>setDirection(recordFilter(route.section)),[route.section]);
  const changeDirection=(value:FinanceRecordFilter)=>{setDirection(value);go('payment-vouchers',undefined,{section:recordSection(value)},{keepScroll:true});};
  const factoryRecoveryReceiptIds = React.useMemo(() => {
    if (canReadSuppliers || !state?.platform?.claims) return null;
    return new Set(
      state.platform.claims.flatMap(claim =>
        (claim.coordination?.recoveries || []).flatMap(rec =>
          (rec.settlements || []).filter(entry => entry.kind === 'receipt' && entry.receiptId).map(entry => entry.receiptId as string),
        ),
      ),
    );
  }, [canReadSuppliers, state?.platform?.claims]);
  const canShowPartialPayer = (receiptId: string) => canReadCustomers && (canReadSuppliers || (!claimsHidden && Boolean(state?.platform) && !factoryRecoveryReceiptIds?.has(receiptId)));
  const hiddenPartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskAllocationBasis = (raw?: string) => (raw && hiddenPartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenPartyNames, uiText('已隐藏')) : (raw || ''));
  const stripRecordSearch = (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenPartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers });
  const rows = financeRecords(state, { canReadSuppliers, canReadCustomers, claimsHidden, payablesHidden }), partials = (state?.partialReceipts ?? []).filter(r => (direction === 'all' || direction === 'receipt') && (currency === 'all' || currency === r.currency) && (!query.trim() || `${r.code} ${canShowPartialPayer(r.id) ? stripRecordSearch(r.payer) : ''} ${r.date}`.toLowerCase().includes(query.trim().toLowerCase()))), currencies = [...new Set([...rows.map(r => r.currency), ...(state?.partialReceipts ?? []).map(r => r.currency)])].sort();
  const knownAccounts=new Set((state?.bankAccounts||[]).map(a=>a.id));
  const isUnassigned=(r:FinanceRecord)=>!knownAccounts.has((r.receipt||r.payment)?.accountId||'');
  const shown = rows.filter(r => (direction === 'all' || (direction==='unassigned'?accountsVisible&&isUnassigned(r):r.direction === direction)) && (currency === 'all' || r.currency === currency) && (!query.trim() || `${r.code} ${r.partyMasked ? '' : stripRecordSearch(r.party)} ${r.refMasked ? '' : stripRecordSearch(r.ref)} ${r.date}`.toLowerCase().includes(query.trim().toLowerCase())));
  const [page, setPage] = React.useState(1);
  const pageFilterKey = `${session.sessionKey}\0${workspace.workspace?.id ?? ''}\0${direction}\0${currency}\0${query}`;
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE)), currentPage = Math.min(page, pages), pagedShown = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const [assigning, setAssigning] = React.useState(false), { canWrite } = useBankAccountCommand();
  const current = rows.find(r => r.id === selected), currentRow = current?.receipt || current?.payment, account = (state?.bankAccounts || []).find(a => a.id === currentRow?.accountId), supplierPayment = (!payablesHidden && canReadSuppliers) ? (state?.payables?.payments || []).find(p => p.paymentId === current?.id) : undefined, allocations = (state?.allocations || []).filter(a => a.receiptId === current?.id);
  const refundCredit=(!claimsHidden && canReadCustomers && current?.payment)?state?.platform?.credits.find(note=>state.platform?.creditApplications.some(row=>row.creditId===note.id&&row.paymentId===current.id)):undefined;
  const refundClaim=(!claimsHidden && refundCredit)?state?.platform?.claims.find(claim=>claim.id===refundCredit.claimId):undefined,factoryUses=(!claimsHidden && canReadSuppliers && current?.receipt)?factoryReceiptUses(state,current.id):[];
  const paymentPurpose=refundCredit?ui`客户退款 · ${refundCredit.code}`:uiText(supplierPayment?'供应商付款':'一般付款');
  const columns: Column<FinanceRecord>[] = [
    { key: 'code', header: '流水 / 对方', width: 'minmax(170px,1.5fr)', render: r => <ObjectCell name={<Mono preserve>{r.code}</Mono>} meta={r.party} /> },
    { key: 'date', header: '日期 / 方向', width: '108px', render: r => <span className="mist-col"><span>{r.date}</span><Pill tone={r.direction === 'receipt' ? 'accent' : 'neutral'}>{uiText(r.direction === 'receipt' ? '实际收款' : '付款记录')}</Pill></span> },
    { key: 'amount', header: '原币金额', width: '140px', align: 'right', render: r => <span className="mist-num">{money(r.amount, r.currency)}</span> },
    { key: 'ref', header: '银行参考 / 附言', width: 'minmax(130px,1fr)', hideOnMobile: true, render: r => r.ref || uiText('未填写') },
    ...(accountsVisible ? [{ key: 'account', header: '账户', width: '110px', hideOnMobile: true, render: (r: FinanceRecord) => { const a = (state?.bankAccounts || []).find(x => x.id === (r.receipt || r.payment)?.accountId); return a ? <Mono preserve>{a.code}</Mono> : <Pill tone="warn">{uiText("未归属")}</Pill>; } }] : []),
  ];
  const detail = current ? <DetailBody data-finance-record={current.id} heading={<h2 className="mist-h2">{current.code}</h2>}>
    <Facts items={[{ label: '方向', value: uiText(current.direction === 'receipt' ? '实际收款' : '已登记付款记录') }, { label: '交易日期', value: current.date }, { label: '付款方 / 收款方', value: current.party }, { label: '原币金额', value: money(current.amount, current.currency) }, { label: '银行参考 / 附言', value: current.ref || uiText('未填写') }, ...(accountsVisible ? [{ label: '公司银行账户', value: account ? `${account.code} · ${accountLabel(account)}` : uiText('未归属') }] : [])]} />
    <ActionBar actions={[
      { label: account ? '调整归属账户' : '归属账户', onClick: () => setAssigning(true), hidden:!canWrite },
      ...(current.receipt ? [{label:'查看收款核销',onClick:()=>onReceipt(current.id)},...(allocations.length&&canReconcile?[{label:'核销冲回',onClick:()=>onReceipt(current.id)}]:[])] : supplierPayment ? [{label:'查看应付分配',onClick:()=>go('payment-vouchers',supplierPayment.id,{section:'payables'})},{label:'去应付详情冲回',onClick:()=>go('payment-vouchers',supplierPayment.id,{section:'payables'}),hidden:!canWrite||!canReconcile}] : refundClaim && canOpenClaims ? [{label:'查看索赔案件',onClick:()=>go('claims',refundClaim.id)}] : []),
    ]} />
    {current.receipt && <DetailBlock title={uiText("到账用途")}><Facts items={[{ label: '当前未分配', value: money(current.receipt.remaining, current.currency) }, { label: '原始到账', value: money(current.amount, current.currency) }]} />
      {allocations.map(a => { const i = state?.invoices.find(i => i.id === a.invoiceId); const safeBasis = maskAllocationBasis(a.payerBasis); return <div className="mist-col" key={a.id}><div className="mist-row mist-module-actions"><Mono preserve>{i?.code || uiText('来源票据未找到')}</Mono><span className="mist-num">{money(a.amount, a.currency)}</span>{i && <Button size="sm" data-ai-sensitive="false" onClick={() => go('payment-vouchers', i.id)}>{uiText("查看票据")}</Button>}</div><span className="mist-note">{a.createdAt} · {a.actor}{safeBasis ? ` · ${safeBasis}` : ''}</span></div>; })}
      {factoryUses.map(use=><div className="mist-row" style={{ flexWrap: 'wrap' }} key={use.id}><span>{uiText('工厂补偿')} · {use.claimCode}</span><span>{money(use.amount,use.currency)}</span>{canOpenClaims && <Button size="sm" data-ai-sensitive="false" onClick={()=>go('claims',use.claimId)}>{uiText('查看索赔案件')}</Button>}</div>)}
    </DetailBlock>}
    {!current.receipt&&<Facts items={[{label:'业务来源',value:paymentPurpose}]}/>}
  </DetailBody> : <EmptyState compact title={uiText(route.id ? '未找到交易记录' : '交易详情')} />;
  const assignDialog = assigning && state && current && currentRow && <AccountAssignDialog state={state} kind={current.direction} row={currentRow} onClose={() => setAssigning(false)} />;
  if (full.active && current) return <ListDetailPage backLabel="收付款记录" onBack={full.back} after={assignDialog}>{detail}</ListDetailPage>;
  const summary = current ? <PreviewSummary openLabel="打开交易详情" onOpen={() => full.open(current.id)} data={{
    code: current.code, status: <Pill tone={current.direction === 'receipt' ? 'accent' : 'neutral'}>{uiText(current.direction === 'receipt' ? '实际收款' : '付款记录')}</Pill>,
    title: money(current.amount, current.currency), description: current.party,
    facts: [
      { label: '交易日期', value: current.date }, { label: '银行参考 / 附言', value: current.ref || uiText('未填写') },
      ...(accountsVisible ? [{ label: '归属账户', value: account ? `${account.code} · ${account.name}` : <Pill tone="warn">{uiText("未归属")}</Pill> }] : []),
      ...(current.receipt ? [{ label: '未分配', value: money(current.receipt.remaining, current.currency) }] : [{label:'业务来源',value:paymentPurpose}]),
    ] }} /> : null;
  return <div className="mist-col">
    <Toolbar><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索流水号、对方、附言或日期")} /><Button onClick={() => downloadMistCsv('收付款记录.csv', ['流水', '方向', '日期', '对方', '金额', '币种', '附言'], shown.map(r => [r.code, r.direction === 'receipt' ? '收款' : '付款', r.date, r.party, r.amount, r.currency, r.ref]))}>{uiText("导出当前记录")}</Button></Toolbar>
    <Segmented<FinanceRecordFilter> ariaLabel={uiText('收付款方向')} value={direction} onChange={changeDirection} options={[{ value: 'all', label: `全部 · ${rows.length}` }, { value: 'receipt', label: `收款 · ${rows.filter(r => r.direction === 'receipt').length}` }, { value: 'payment', label: `付款 · ${rows.filter(r => r.direction === 'payment').length}` },...(accountsVisible?[{value:'unassigned' as const,label:`待归属 · ${rows.filter(isUnassigned).length}`}]:[])]} />
    <Segmented ariaLabel={uiText('币种筛选')} value={currency} onChange={setCurrency} options={[{ value: 'all', label: '全部币种' }, ...currencies.map(c => ({ value: c, label: c }))]} />
    {assignDialog}
    <ListDetail drawerOpen={drawer && !!current} drawerTitle={current?.code || '交易详情'} preserveDrawerTitle={!!current} onDrawerClose={() => setDrawer(false)} detail={detail} summary={summary} list={<Card><DataTable ariaLabel={uiText("收付款记录")} rows={pagedShown} columns={columns} loading={loading} selectedKey={selected} rowKey={r => r.id} onRowClick={r => { setSelected(r.id); setDrawer(true); go('payment-vouchers', r.id, { section: recordSection(direction) }, { keepScroll: true }); }} empty={<EmptyState title={uiText(rows.length ? '没有符合条件的收付款记录' : '还没有收付款记录')} description={!rows.length ? uiText('登记银行到账或付款凭证后显示') : undefined} action={rows.length ? <Button onClick={() => { setQuery(''); changeDirection('all'); setCurrency('all'); }}>{uiText("清除筛选")}</Button> : <Button onClick={() => go('payment-vouchers')}>{uiText("前往应收待办")}</Button>} />} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>} />
    {partials.length>0 && <Card><CardHeader title={uiText('部分可见到账')} /><div className="mist-card-body mist-col" role="list" aria-label={uiText('部分可见到账')}>{partials.map(item=><div className="mist-row" style={{ flexWrap: 'wrap' }} role="listitem" key={item.id}><Mono preserve>{item.code}</Mono><span>{item.date} · {canShowPartialPayer(item.id) ? item.payer : uiText('已隐藏')}</span><span className="mist-spacer"/><span>{uiText('本范围已核销')} {money(item.visibleAllocatedAmount,item.currency)}</span>{item.hiddenCount>0 && <span>{uiText('另含其他范围业务')}</span>}</div>)}</div></Card>}
  </div>;
}

export function financeCustomerReceivables(state: MistState | null) {
  const groups = new Map<string, { customerId: string; name: string; currency: string; amount: number; invoices: number }>();
  if (!state) return [];
  for (const i of state.invoices) if (isRecognizedMistInvoice(i) && Number.isFinite(i.open) && i.open > 0) {
    const minor = exactSignedMinor(i.open);
    if (minor === null) continue;
    const customerId = mistInvoiceCustomerId(state, i) || '';
    const key = JSON.stringify([customerId, i.currency, customerId ? null : i.id]);
    const old = groups.get(key) || { customerId, name: mistInvoiceCustomerName(state, i), currency: i.currency, amount: 0, invoices: 0 };
    old.amount += minor; old.invoices++; groups.set(key, old);
  }
  return [...groups.entries()].map(([id, g]) => ({ id, ...g, amount: g.amount / 100 }));
}
export function FinanceAccounts() {
  useInterfaceLanguage();
  const { state, loading, workspace } = useMistWorkspace(), { route, go } = useNav(); const customers = financeCustomerReceivables(state);
  const session = useOptionalMistSession();
  const scopeKey = JSON.stringify([session?.sessionKey ?? '', session?.user?.id ?? '', workspace?.id ?? '']);
  const prevScopeRef = React.useRef(scopeKey);
  const { canWrite, canLock } = useBankAccountCommand(), [editing, setEditing] = React.useState<ReturnType<typeof newAccountDraft> | null>(null);
  const [fx, setFx] = React.useState<ReturnType<typeof newFxDraft> | null>(null), [reversing, setReversing] = React.useState<MistFxRecord | null>(null), [linking, setLinking] = React.useState<MistFxRecord | null>(null);
  const fxRows = [...(state?.fxRecords || [])].sort((a, b) => b.date.localeCompare(a.date) || b.code.localeCompare(a.code)), accountCode = (id?: string) => (state?.bankAccounts || []).find(a => a.id === id)?.code || '';
  const routedFx = route.id ? fxRows.find(r => r.id === route.id) : undefined;
  const fxCardRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (routedFx) fxCardRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [routedFx?.id]);
  const currencies = new Set((state?.bankAccounts || []).filter(a => !a.closed).map(a => a.currency)), canSettle = currencies.size >= 2;
  const bank = state ? mistBankAccountBalances(state) : { accounts: [], unassigned: { receipts: 0, payments: 0 } }, unassigned = bank.unassigned.receipts + bank.unassigned.payments;
  const used = (id?: string) => !!id && (
    !!bank.accounts.find(a => a.account.id === id && a.receiptCount + a.paymentCount > 0)
    || (state?.fxRecords || []).some(r => !r.reversed && (r.fromAccountId === id || r.toAccountId === id))
  );
  const editingAccount = editing?.id ? (state?.bankAccounts || []).find(a => a.id === editing.id) : undefined;
  const editingOpeningLocked = Boolean(state && editingAccount?.openingDate && monthLocked(state, editingAccount.openingDate.slice(0, 7)));
  const isCnyPurchase = (r: MistFxRecord) => r.kind === 'settlement' && (r.currency || '').trim().toUpperCase() === 'CNY';
  const [viewing, setViewing] = React.useState(''), viewingRow = bank.accounts.find(r => r.account.id === viewing);
  React.useLayoutEffect(() => {
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    setEditing(null);
    setFx(null);
    setReversing(null);
    setLinking(null);
    setViewing('');
  }, [scopeKey]);
  const routedLockRemaining = routedFx && routedFx.kind === 'lock' && !routedFx.reversed && state ? mistFxLockUsage(state, routedFx.id).remaining : 0;
  return <div className="mist-col">
    {!bank.accounts.length ? <Banner variant="notice" tone="warn" title={uiText("还没有登记公司银行账户")} />
      : unassigned > 0 ? <Banner variant="status" tone="warn" title={ui`待归属 · ${unassigned}`} preserveTitle>{uiText("余额未含待归属流水")}</Banner> : null}
    <ActionBar actions={[{ label: '新增账户', onClick: () => setEditing(newAccountDraft()), hidden:!canWrite }, { label: '查看未归属流水', onClick: () => go('payment-vouchers', undefined, { section: 'records:unassigned' }), hidden: !unassigned }, { label: '登记锁汇', onClick: () => setFx(newFxDraft('lock', state)), hidden:!canLock }, { label: '登记结汇', onClick: () => setFx(newFxDraft('settlement', state)), hidden:!canWrite, reason:canSettle ? undefined : uiText('先登记原币和本币两个不同币种的账户') }]} />
    <Card><DataTable ariaLabel={uiText("公司银行账户")} rows={bank.accounts} rowKey={r => r.account.id} loading={loading} onRowClick={r => setViewing(r.account.id)} columns={[
      { key: 'account', header: '账户', width: 'minmax(200px,1.6fr)', render: r => <ObjectCell name={<><Mono preserve>{r.account.code}</Mono> {r.account.name}</>} meta={`${r.account.bankName} · ${r.account.accountNo} · ${ui`期初日 ${r.account.openingDate}`}`} /> },
      { key: 'opening', header: '期初', width: '150px', align: 'right', hideOnMobile: true, render: r => <span className="mist-num">{money(r.account.openingBalance, r.account.currency)}</span> },
      { key: 'in', header: '归属到账', width: '150px', align: 'right', hideOnMobile: true, render: r => <span className="mist-num" title={ui`${r.receiptCount} 笔`}>{money(r.receipts, r.account.currency)}</span> },
      { key: 'out', header: '归属付款', width: '150px', align: 'right', hideOnMobile: true, render: r => <span className="mist-num" title={ui`${r.paymentCount} 笔`}>{money(r.payments, r.account.currency)}</span> },
      { key: 'fx', header: '结汇划转', width: '150px', align: 'right', hideOnMobile: true, render: r => <span className="mist-num">{(() => { const inMinor = exactSignedMinor(r.fxIn), outMinor = exactSignedMinor(r.fxOut); return inMinor !== null && outMinor !== null && Number.isSafeInteger(inMinor - outMinor) ? money((inMinor - outMinor) / 100, r.account.currency) : '—'; })()}</span> },
      { key: 'balance', header: '账户余额', width: '150px', align: 'right', render: r => <span className="mist-num">{money(r.balance, r.account.currency)}</span> },
      { key: 'status', header: '状态', width: '170px', render: r => <AccountStatusCell account={r.account} balance={r.balance} /> },
    ]} empty={<EmptyState title={uiText("暂无公司银行账户")} action={canWrite ? <Button variant="primary" onClick={() => setEditing(newAccountDraft())}>{uiText("新增账户")}</Button> : undefined} />} /></Card>
    {viewingRow && <Dialog open onClose={() => setViewing('')} width={640} title={ui`${viewingRow.account.code} · ${viewingRow.account.name}`} preserveTitle
      footer={<><Button onClick={() => setViewing('')}>{uiText("关闭")}</Button>{canWrite && <Button variant="primary" onClick={() => { setViewing(''); setEditing(editAccountDraft(viewingRow.account)); }}>{uiText("编辑")}</Button>}</>}>
      <Facts items={[{ label: '开户行', value: viewingRow.account.bankName }, { label: '账号', value: viewingRow.account.accountNo }, { label: '币种', value: viewingRow.account.currency }, { label: '期初日', value: viewingRow.account.openingDate }, { label: '期初余额', value: money(viewingRow.account.openingBalance, viewingRow.account.currency) }, { label: '账户余额', value: money(viewingRow.balance, viewingRow.account.currency) }, { label: '归属到账', value: ui`${money(viewingRow.receipts, viewingRow.account.currency)} · ${viewingRow.receiptCount} 笔` }, { label: '归属付款', value: ui`${money(viewingRow.payments, viewingRow.account.currency)} · ${viewingRow.paymentCount} 笔` }]} />
    </Dialog>}
    {editing && <BankAccountDialog draft={editing} used={used(editing.id)} openingLocked={editingOpeningLocked} onClose={() => setEditing(null)} />}
    <div ref={fxCardRef} className="mist-col" style={{ gap: 10 }}>
      {routedFx && <Banner variant="status" tone="accent" title={ui`${routedFx.code} · ${routedFx.ref}`} preserveTitle preserveText actions={routedLockRemaining > 0 && canWrite && canSettle ? <Button size="sm" variant="primary" data-ai-sensitive="false" onClick={() => setFx(newFxDraft('settlement', state, routedFx.id))}>{uiText('立即交割')}</Button> : undefined}>
        {routedFx.kind === 'lock'
          ? (routedFx.settleBy
            ? ui`${routedFx.bankName} · 剩余 ${money(routedLockRemaining, routedFx.currency)} · 交割截止 ${routedFx.settleBy}`
            : ui`${routedFx.bankName} · 剩余 ${money(routedLockRemaining, routedFx.currency)}`)
          : `${money(routedFx.amount, routedFx.currency)} → ${money(routedFx.localAmount, routedFx.localCurrency)}`}
      </Banner>}
      <Card><DataTable ariaLabel={uiText("锁汇与结汇记录")} rows={fxRows} rowKey={r => r.id} selectedKey={routedFx?.id} loading={loading} columns={[
      { key: 'code', header: '记录', width: 'minmax(160px,1.2fr)', render: r => <ObjectCell name={<><Mono preserve>{r.code}</Mono> {uiText(r.kind === 'lock' ? '锁汇' : '结汇')}</>} meta={[r.date, r.ref, ...(r.kind === 'lock' && r.settleBy ? [ui`交割截止 ${r.settleBy}`] : []), `${r.actor} ${businessWhen(r.createdAt)}`].join(' · ')} /> },
      { key: 'amount', header: '原币', width: '140px', align: 'right', render: r => <span className="mist-num">{money(r.amount, r.currency)}</span> },
      { key: 'rate', header: '汇率', width: '100px', align: 'right', hideOnMobile: true, render: r => <span className="mist-num" title={uiText(r.kind === 'lock' ? '锁定汇率' : '由水单金额得出')}>{r.rate}</span> },
      { key: 'local', header: '本币', width: '150px', align: 'right', hideOnMobile: true, render: r => <span className="mist-num">{money(r.localAmount, r.localCurrency)}</span> },
      { key: 'bank', header: '银行 / 账户', width: 'minmax(120px,1fr)', hideOnMobile: true, preserveCell: true, render: r => r.kind === 'lock' ? r.bankName : `${accountCode(r.fromAccountId)} → ${accountCode(r.toAccountId)}${r.lockId ? ' · ' + ui`交割 ${(state?.fxRecords || []).find(x => x.id === r.lockId)?.code || ''}` : ''}` },
      { key: 'state', header: '状态', width: '150px', render: r => r.reversed ? <Pill tone="neutral">{uiText("已冲回")}</Pill> : r.kind === 'lock' ? (() => { const u = mistFxLockUsage(state!, r.id); return <Pill tone={u.remaining > 0 ? 'accent' : 'ok'}>{u.remaining > 0 ? ui`剩余 ${money(u.remaining, r.currency)}` : uiText('已全部交割')}</Pill>; })() : isCnyPurchase(r) ? <Pill tone="ok">{uiText("已入账")}</Pill> : fxUnallocatedMinor(r) > 0 ? <Pill tone="warn">{uiText("未对应到账 ")}{money(fxUnallocatedMinor(r) / 100, r.currency)}</Pill> : <Pill tone="ok">{uiText("已入账 · 已对应到账")}</Pill> },
      { key: 'act', header: '操作', width: 'minmax(180px, 240px)', render: r => r.reversed ? <span className="mist-note">{r.reversed.actor} {businessWhen(r.reversed.at)} · {r.reversed.reason}</span> : <span className="mist-row" style={{ flexWrap: 'wrap' }}>{r.kind === 'lock' && mistFxLockUsage(state!, r.id).remaining > 0 && canWrite && canSettle && <Button size="sm" data-ai-sensitive="false" onClick={() => setFx(newFxDraft('settlement', state, r.id))}>{uiText("交割")}</Button>}{r.kind === 'settlement' && !isCnyPurchase(r) && fxUnallocatedMinor(r) > 0 && canWrite && <Button size="sm" data-ai-sensitive="false" onClick={() => setLinking(r)}>{uiText("对应到账")}</Button>}{canWrite && <Button size="sm" data-ai-sensitive="false" onClick={() => setReversing(r)}>{uiText("冲回")}</Button>}</span> },
    ]} empty={<EmptyState title={uiText("暂无锁汇或结汇记录")} action={canLock && state ? <Button data-ai-sensitive="false" onClick={() => setFx(newFxDraft('lock', state))}>{uiText("登记锁汇")}</Button> : canWrite && canSettle && state ? <Button data-ai-sensitive="false" onClick={() => setFx(newFxDraft('settlement', state))}>{uiText("登记结汇")}</Button> : undefined} />} /></Card>
    </div>
    {fx && state && <FxDialog state={state} draft={fx} onClose={() => setFx(null)} />}
    {reversing && <FxReverseDialog record={reversing} onClose={() => setReversing(null)} />}
    {linking && state && <FxAllocateDialog state={state} record={linking} onClose={() => setLinking(null)} />}
    <FxPeriodRatesCard />
    <FxRevaluationCard />
    <PeriodCloseCard />
    <FinanceLedgers />
    <Card><DataTable ariaLabel={uiText("客户应收余额（原币）")} rows={customers} rowKey={r => r.id} loading={loading} onRowClick={r => { if (r.customerId) go('payment-vouchers', undefined, { section: 'open', customerId: r.customerId }); }} columns={[
      { key: 'customer', header: '客户', render: r => <ObjectCell name={!session || session.hasPermission('relations:read') ? r.name : uiText('已隐藏')} meta={r.customerId ? undefined : uiText('缺少来源客户标识，请核对')} /> },
      { key: 'count', header: '未结票据', width: '90px', align: 'right', render: r => r.invoices }, { key: 'amount', header: '未收余额', width: '150px', align: 'right', render: r => money(r.amount, r.currency) },
    ]} empty={<EmptyState title={uiText("暂无未结客户应收")} action={<Button data-ai-sensitive="false" onClick={() => go('payment-vouchers', undefined, { section: 'open' })}>{uiText("查看应收待办")}</Button>} />} /></Card>
    <Card><div className="mist-card-body mist-col"><h2 className="mist-h2">{uiText("到账待核销（按原币）")}</h2>{financeCurrencyTotals((state?.receipts || []).filter(r => r.remaining > 0).map(r => ({ currency: r.currency, amount: r.remaining }))).map(t => <div className="mist-row" data-wrap="" style={{ flexWrap: 'wrap' }} key={t.currency}><Mono preserve>{t.currency}</Mono><span className="mist-num">{money(t.amount, t.currency)}</span><Button data-ai-sensitive="false" onClick={() => go('payment-vouchers', undefined, { section: 'records' })}>{uiText("查看收付款记录")}</Button></div>)}</div></Card>
  </div>;
}
