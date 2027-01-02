import { View } from '../../../../types';
import { activeCustomers } from '../runtime/activeCustomers';
import { interfaceLocale, uiText, ui } from '../../../../services/interfaceLanguage';
import { FailureNotice } from '../runtime/FailureNotice';
import { MistPresentedErrorContext, usePendingRecoveryClaim, usePageFailure } from '../runtime/errorPresentation';
import {businessDate,businessNow,businessToday,safeBusinessDate} from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
/** T6 收款核销：保留原 Mist 双栏，对账结果由公司共享数据保存。 */
import { AccessHiddenNotice } from './AccessHiddenNotice';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import React from 'react';
import { ArrowRight, Banknote, Download, Landmark, Link2, Sparkles, Upload } from 'lucide-react';
import { Banner, Button, Card, CardFooter, CardHeader, Checkbox, DataTable, Dialog, Drawer, EmptyState, Facts, Field, FormGrid, KeyValue, MistPage, Mono, PageHeader, Pagination, Pill, SearchField, Segmented, Select, sortTableRows, SummaryBar, Tabs, TextInput, Tile, useToast, type Column, type DataTableSort } from '../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../components/mist/pageNavigation';
import type { MistCommand, MistInvoice, MistReceipt, MistAllocation, MistOrder, MistPayment, MistState } from '../../../../server/src/shared/mistWorkspace';
import { isOverdueMistInvoice, isActiveMistInvoice, isRecognizedMistInvoice, isPendingFinanceMistInvoice, mistFinanceCommandPermission, mistPaymentReverseBlock, mistReceiptSettledMinor } from '../../../../server/src/shared/mistWorkspacePure';
import { fmt } from '../data';
import { useNav } from '../nav';
import { XiaozhuLink } from './modules/XiaozhuLink';
import { useMistWorkspace } from '../runtime/workspace';
import { useMistSession } from '../runtime/auth';
import { useRouteDraft, useRouteScope } from './modules/useRouteDraft';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { isRevisionConflictError } from './modules/useRevisionLock';
import { isOrderWritableInScope } from './modules/PricingPage';
import { isQuotationWriteOutOfScope } from './modules/QuotationsPage';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { FinanceAccounts, FinanceEntrances, FinancePayables, FinanceRecords, exactSignedMinor, financeArea, factoryReceiptUses, type FinanceArea } from './FinanceWorkspace';
import { parseMoneyMinor } from '../../../../server/src/shared/mistReconcileMath';
import { FxDialog, newFxDraft, type FxDraft } from './FinanceBankAccounts';
import type { OrderFundingAssignment,OrderFundingCommand } from '../../../../server/src/shared/mistOrderFunding';
import { advanceBalances, createOrderFundingIndex, orderDepositCoverage, orderFundingReconciliationLimit } from '../../../../server/src/shared/mistOrderFunding';
import { FinanceMultiAllocate } from './FinanceMultiAllocate';
import { mistInvoiceCustomerId, mistPayerMatchesInvoice } from '../../../../server/src/shared/mistOpeningBalance';
import { downloadMistCsv } from './OrderListPage';
import { FinanceDevBilling } from './FinanceDevBilling';
import { DomesticInvoiceDialog } from './modules/DomesticInvoiceDialog';
import { domesticInvoiceBadgeText, domesticInvoiceEligibleOrders, isDomesticVatInvoice } from '../../../../server/src/shared/mistDomesticTrade';
import { useDevice } from '../runtime/devicePreferences';

import { financeReceiptDisplay, RECEIPT_STATE as STATE } from '../runtime/financeReceiptDisplay';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { OptionInput } from './OptionInput';
import { CURRENCIES, PAYER_RELATIONS, withCurrent } from '../runtime/tradeOptions';
import {
  MAX_SPREADSHEET_FILE_BYTES,
  MAX_SPREADSHEET_FILE_MB,
  decodeCsvBytes,
  parseSpreadsheetDate,
  utf8ByteLength,
} from '../runtime/orderExcelImport';
export { financeReceiptDisplay };
type ImportedReceipt = Extract<MistCommand, { type: 'finance.importReceipts' }>['payload']['receipts'][number];
function effectiveCsvColumnCount(cells: readonly string[]): number {
  let end = cells.length;
  while (end > 0 && !cells[end - 1].trim()) end--;
  return end;
}
export function parseMistReceiptCsv(text: string): ImportedReceipt[] {
  const cleanText = text.replace(/^\uFEFF/, '');
  const rows:string[][]=[];let row:string[]=[],value='',quoted=false,closed=false;
  const cell=()=>{row.push(value);value='';closed=false;};
  const line=()=>{cell();if(row.some(item=>item.trim()))rows.push(row);row=[];};
  for(let i=0;i<cleanText.length;i++){
    const char=cleanText[i];
    if(quoted){if(char==='"'){if(cleanText[i+1]==='"'){value+='"';i++;}else{quoted=false;closed=true;}}else value+=char;continue;}
    if(closed&&char!==','&&char!=='\n'&&char!=='\r'){if(/\s/.test(char))continue;throw new Error(uiText('CSV 引号结束后存在无效内容。'));}
    if(char==='"'){if(value.trim())throw new Error(uiText('CSV 单元格引号位置无效。'));quoted=true;value='';}
    else if(char===',')cell();
    else if(char==='\n'||char==='\r'){if(char==='\r'&&cleanText[i+1]==='\n')i++;line();}
    else value+=char;
  }
  if(quoted)throw new Error(uiText('CSV 引号未闭合，请检查文件。'));line();
  const rawHeaderRow = rows.shift() ?? [];
  const headerCount = effectiveCsvColumnCount(rawHeaderRow);
  const headers = rawHeaderRow.slice(0, headerCount).map(item => item.replace(/^\uFEFF/, '').trim().toLowerCase());
  const index = (names: string[], fallbackNames: string[] = []) => {
    const found = headers.map((header, idx) => (names.includes(header) ? idx : -1)).filter(idx => idx >= 0);
    if (found.length > 1) throw new Error(uiText('CSV 包含重复的业务列。'));
    if (found.length === 1) return found[0];
    if (!fallbackNames.length) return -1;
    const fallback = headers.map((header, idx) => (fallbackNames.includes(header) ? idx : -1)).filter(idx => idx >= 0);
    if (fallback.length > 1) throw new Error(uiText('CSV 包含重复的业务列。'));
    return fallback[0] ?? -1;
  };
  const fields = {
    date: index(['date', '日期', '到账日期', '到账'], ['交易日期']),
    payer: index(['payer', '付款方', '付款人'], ['对方户名']),
    amount: index(['amount', '金额', '到账金额']),
    currency: index(['currency', '币种']),
    ref: index(['ref', 'reference', '附言', '参考号', '流水附言', '交易流水号', '银行流水号', '流水号', '凭证号'], ['摘要']),
  };
  if (Object.values(fields).some(idx => idx < 0)) throw new Error(uiText('请提供日期、付款方、金额、币种、附言五列。'));
  if (!rows.length || rows.length > 2000) throw new Error(uiText('流水数量须为1至2000行。'));
  return rows.map((cells, idx) => {
    const hasMissingCells = cells.length < headerCount;
    const hasNonEmptyExtraCells = cells.length > headerCount && cells.slice(headerCount).some(item => item.trim() !== '');
    const get = (field: keyof typeof fields) => (cells[fields[field]] ?? '').trim();
    const rawDate = get('date');
    const parsedDate = parseSpreadsheetDate(rawDate, '日期');
    const date = !parsedDate.error && /^\d{4}-\d{2}-\d{2}$/.test(parsedDate.value) ? parsedDate.value : '';
    const raw = get('amount');
    if (
      hasMissingCells ||
      hasNonEmptyExtraCells ||
      !date ||
      !get('payer') ||
      !/^\d+(?:,\d{3})*(?:\.\d{1,2})?$/.test(raw) ||
      (!/^\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?$/.test(raw) && raw.includes(',')) ||
      !/^[A-Za-z]{3}$/.test(get('currency'))
    ) {
      throw new Error(ui`第 ${idx + 2} 行的日期、付款方、金额或币种无效。`);
    }
    const amount = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e12) {
      throw new Error(ui`第 ${idx + 2} 行的金额无效。`);
    }
    return { date, payer: get('payer'), amount, currency: get('currency').toUpperCase(), ref: get('ref') };
  });
}
export function parseMistReceiptCsvBytes(input: ArrayBuffer | Uint8Array): ImportedReceipt[] {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength > MAX_SPREADSHEET_FILE_BYTES) {
    throw new Error(ui`文件大小超过 ${MAX_SPREADSHEET_FILE_MB} MB 上限，请拆分后重新导入`);
  }
  return parseMistReceiptCsv(decodeCsvBytes(bytes));
}
function financeDay(date:Date){return businessDate(date);}
const parsePositiveMoney = (input: string): number | null => {
  const minor = parseMoneyMinor(input);
  return minor !== null && minor > 0 ? minor / 100 : null;
};
export function financeAllocationAmount(input:string,maximum:number):number|null {
  const minor = parseMoneyMinor(input);
  const maxMinor = exactSignedMinor(maximum);
  if (minor === null || minor <= 0 || maxMinor === null || maxMinor <= 0) return null;
  return minor <= maxMinor ? minor / 100 : null;
}
const cashTotal=(values:number[])=>values.reduce((sum,value)=>sum+(exactSignedMinor(value)??0),0)/100;
const invoiceExternalRef=(item:Pick<MistInvoice,'id'>)=>((item as {externalRef?:string}).externalRef||'').trim();
const formatShanghaiTime=(iso:string)=>{const date=new Date(iso);return Number.isFinite(date.getTime())?date.toLocaleString(interfaceLocale(),{timeZone:'Asia/Shanghai',hour12:false}):iso;};
function defaultReceiptAccountId(accounts: ReadonlyArray<{ id: string; currency: string; openingDate: string; closed?: unknown }> | undefined, currency: string, date: string) {
  const usable = (accounts ?? []).filter(a => !a.closed && a.currency === currency && a.openingDate <= date);
  return usable.length === 1 ? usable[0].id : '';
}

async function fileText(file: File): Promise<string> {
  if (file.size > MAX_SPREADSHEET_FILE_BYTES) {
    throw new Error(ui`文件大小超过 ${MAX_SPREADSHEET_FILE_MB} MB 上限，请拆分后重新导入`);
  }
  if (typeof file.arrayBuffer === 'function') {
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength > MAX_SPREADSHEET_FILE_BYTES) {
      throw new Error(ui`文件大小超过 ${MAX_SPREADSHEET_FILE_MB} MB 上限，请拆分后重新导入`);
    }
    return decodeCsvBytes(new Uint8Array(buffer));
  }
  if (typeof FileReader !== 'undefined') {
    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = reader.result;
        if (res instanceof ArrayBuffer || Object.prototype.toString.call(res) === '[object ArrayBuffer]') {
          resolve(res as ArrayBuffer);
        } else {
          reject(new Error(uiText('文件读取失败')));
        }
      };
      reader.onerror = () => reject(new Error(uiText('文件读取失败')));
      reader.readAsArrayBuffer(file);
    });
    if (buffer.byteLength > MAX_SPREADSHEET_FILE_BYTES) {
      throw new Error(ui`文件大小超过 ${MAX_SPREADSHEET_FILE_MB} MB 上限，请拆分后重新导入`);
    }
    return decodeCsvBytes(new Uint8Array(buffer));
  }
  if (typeof file.text === 'function') {
    const text = await file.text();
    if (utf8ByteLength(text) > MAX_SPREADSHEET_FILE_BYTES) {
      throw new Error(ui`文件大小超过 ${MAX_SPREADSHEET_FILE_MB} MB 上限，请拆分后重新导入`);
    }
    return text;
  }
  throw new Error(uiText('文件读取失败'));
}
const EMPTY_RECEIPTS: MistReceipt[] = [];
const EMPTY_INVOICES: MistInvoice[] = [];
const EMPTY_ALLOCATIONS: MistAllocation[] = [];
const EMPTY_PAYMENTS: MistState['payments'] = [];
const EMPTY_FUNDING: OrderFundingAssignment[] = [];
const PAGE_SIZE = 20;
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
type FinanceDialogLockKey = 'receipt' | 'payment' | 'import' | 'funding' | 'reversal' | 'suggest' | 'domestic' | 'multi' | 'previewInvoice';
const emptyDialogRevisionMap = (): Record<FinanceDialogLockKey, number | undefined> => ({
  receipt: undefined,
  payment: undefined,
  import: undefined,
  funding: undefined,
  reversal: undefined,
  suggest: undefined,
  domestic: undefined,
  multi: undefined,
  previewInvoice: undefined,
});
const emptyDialogIdentityMap = (): Record<FinanceDialogLockKey, string> => ({
  receipt: '',
  payment: '',
  import: '',
  funding: '',
  reversal: '',
  suggest: '',
  domestic: '',
  multi: '',
  previewInvoice: '',
});
const RECEIPT_SORT_COLUMNS: readonly Pick<Column<MistReceipt>, 'key' | 'sortValue'>[] = [
  { key: 'a', sortValue: item => item.amount },
];
const INVOICE_SORT_COLUMNS: readonly Pick<Column<MistInvoice>, 'key' | 'sortValue'>[] = [
  { key: 'amount', sortValue: item => item.amount },
  { key: 'open', sortValue: item => item.open },
];

export function FinancePage() {
  const density = useDevice('density');
  const { go,route } = useNav(), toast = useToast(), workspace=useMistWorkspace(),session=useMistSession(),routeScope=useRouteScope();
  const presentedError=React.useContext(MistPresentedErrorContext);
  // 公司银行账户与余额只对登记收付款的财务开放（服务端同样不下发）。
  const canSeeAccounts=session.hasPermission(MIST_FINANCE_SCOPES.voucher)&&!workspace.workspace?.access?.hidden.some(section=>section.key==='bankAccounts'),areaOf=(section?:string)=>{const next=financeArea(section);return next==='accounts'&&!canSeeAccounts?'receivables':next;};
  const [area,setArea]=React.useState<FinanceArea>(()=>areaOf(route.section));
  React.useEffect(()=>setArea(areaOf(route.section)),[route.section,canSeeAccounts]);
  const { state, loading, error, run, refresh, saving, pending, pendingCreate, recover }=workspace;
  const hasPending = Boolean(pending || pendingCreate);
  usePendingRecoveryClaim(!!pending);
  const scope=`${workspace.workspace?.id||''}:${workspace.workspace?.ownerId||''}`;
  const workspaceScopeKey=JSON.stringify([session.sessionKey??'',session.user?.id??'',workspace.workspace?.id??'',workspace.workspace?.ownerId??'']);
  const workspaceRevision=validRevision(workspace.workspace?.revision);
  const activeScope=React.useRef(scope);
  const activeWorkspaceScopeRef=React.useRef(workspaceScopeKey);
  const scopeEpochRef=React.useRef(0);
  const workspaceRevisionRef=React.useRef<number|undefined>(workspaceRevision);
  const getLiveRevisionRef=React.useRef(workspace.getLiveRevision);
  getLiveRevisionRef.current=workspace.getLiveRevision;
  const lastReceiptRevisionRef=React.useRef<number|undefined>(undefined);
  const consumedRevisionRef=React.useRef<number|undefined>(undefined);
  const dialogRevisionsRef=React.useRef<Record<FinanceDialogLockKey,number|undefined>>(emptyDialogRevisionMap());
  const dialogIdentityRef=React.useRef<Record<FinanceDialogLockKey,string>>(emptyDialogIdentityMap());
  const dialogCapturedRef=React.useRef<Record<FinanceDialogLockKey,boolean>>({receipt:false,payment:false,import:false,funding:false,reversal:false,suggest:false,domestic:false,multi:false,previewInvoice:false});
  const operation=React.useRef<object|null>(null),fileSequence=React.useRef(0),routed=React.useRef('');
  const alive=React.useRef(false);React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;operation.current=null;};},[]);
  const computeLiveRevision=React.useCallback(()=>{
    const liveGetter=validRevision(getLiveRevisionRef.current?.());
    const fromWorkspace=workspaceRevisionRef.current!==undefined&&liveGetter!==undefined?Math.max(workspaceRevisionRef.current,liveGetter):(liveGetter??workspaceRevisionRef.current);
    const fromReceipt=lastReceiptRevisionRef.current;
    const candidate=fromWorkspace!==undefined&&fromReceipt!==undefined?Math.max(fromWorkspace,fromReceipt):(fromReceipt??fromWorkspace);
    const consumed=consumedRevisionRef.current;
    if(candidate!==undefined&&consumed!==undefined&&candidate<=consumed)return undefined;
    return candidate;
  },[]);
  const noteReceiptRevision=React.useCallback((receipt:unknown,usedRevision:number|undefined)=>{
    if(usedRevision===undefined&&workspaceRevisionRef.current===undefined)return;
    const nextRev=validRevision((receipt as {revision?:unknown}|null)?.revision);
    if(nextRev!==undefined){
      lastReceiptRevisionRef.current=lastReceiptRevisionRef.current===undefined?nextRev:Math.max(lastReceiptRevisionRef.current,nextRev);
      if(consumedRevisionRef.current!==undefined&&nextRev>consumedRevisionRef.current)consumedRevisionRef.current=undefined;
      return;
    }
    if(usedRevision!==undefined){
      consumedRevisionRef.current=consumedRevisionRef.current===undefined?usedRevision:Math.max(consumedRevisionRef.current,usedRevision);
    }
  },[]);
  const captureDialogRevision=React.useCallback((key:FinanceDialogLockKey)=>{
    dialogRevisionsRef.current[key]=computeLiveRevision();
    dialogCapturedRef.current[key]=true;
  },[computeLiveRevision]);
  const clearDialogRevision=React.useCallback((key:FinanceDialogLockKey)=>{
    dialogRevisionsRef.current[key]=undefined;
    dialogIdentityRef.current[key]='';
    dialogCapturedRef.current[key]=false;
  },[]);
  const [tab, setTab] = React.useState<'recv' | 'pay' | 'inv'>('recv');
  const [sel, setSel] = React.useState(''), [pick, setPick] = React.useState<string | undefined>();
  const [invoiceQuery, setInvoiceQuery] = React.useState(''), [candidateQuery, setCandidateQuery] = React.useState('');
  const [receiptQuery, setReceiptQuery] = React.useState(''), [receiptScope, setReceiptScope] = React.useState<'all' | 'pending'>('all'), [paymentQuery, setPaymentQuery] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [receiptSort, setReceiptSort] = React.useState<DataTableSort | null>(null);
  const [invoiceSort, setInvoiceSort] = React.useState<DataTableSort | null>(null);
  const [payerBasis,setPayerBasis]=React.useState(''),[allocationInput,setAllocationInput]=React.useState('');
  const [working, setWorking] = React.useState(false), [failure, setRawFailure] = useRouteDraft('');
  const [failureIsServer, setFailureIsServer] = React.useState(false);
  const setFailure = (text: string) => { setRawFailure(text); setFailureIsServer(false); };
  const setServerFailure = (text: string) => { setRawFailure(text); setFailureIsServer(Boolean(text)); };
  const renderFailure = () => failure ? <span>{failureIsServer ? failure : uiText(failure)}</span> : null;
  const inFlight=working||saving;
  const busy=working||loading||saving||hasPending;
  const [importRows, setImportRows] = useRouteDraft<ImportedReceipt[]>([]), [fileName, setFileName] = React.useState(''), [importAccount, setImportAccount] = React.useState(''), [confirmImportEmptyRefDup, setConfirmImportEmptyRefDup] = React.useState(false);
  const [confirmManualEmptyRefDup, setConfirmManualEmptyRefDup] = React.useState(false);
  const [invoiceId, setInvoiceId] = React.useState<string | null>(null);
  const [paymentOpen, setPaymentOpen] = useRouteDraft(false);
  const [receiptOpen, setReceiptOpen] = useRouteDraft(false);
  const [domesticInvoiceOpen, setDomesticInvoiceOpen] = useRouteDraft(false);
  const [fxSettle, setFxSettle] = useRouteDraft<{ draft: FxDraft; links: Record<string, string> } | null>(null);
  const pendingManualReceipt = React.useRef<{ prevIds: Set<string>; date: string; payer: string; amount: number; currency: string; ref: string } | null>(null);
  const reconcileCardRef = React.useRef<HTMLDivElement>(null);
  const [reversal,setReversal]=useRouteDraft<{kind:'allocation'|'payment';id:string;title:string}|null>(null);
  const [reversalReason,setReversalReason]=useRouteDraft('');
  const [payment, setPayment] = useRouteDraft({ date: businessToday(), payee: '', amount: '', currency: 'USD', ref: '', accountId: '' });
  const [manualReceipt, setManualReceipt] = useRouteDraft({ date: businessToday(), payer: '', amount: '', currency: 'USD', ref: '', accountId: '' });
  const manualEmptyRefDupKey = `${manualReceipt.date}\0${manualReceipt.payer.trim()}\0${manualReceipt.amount.trim()}\0${manualReceipt.currency}\0${manualReceipt.accountId}\0${manualReceipt.ref.trim()}`;
  React.useEffect(() => { setConfirmManualEmptyRefDup(false); }, [manualEmptyRefDupKey]);
  const importEmptyRefDupKey = React.useMemo(
    () => `${importAccount}\0${importRows.map(row => `${row.date}|${row.payer}|${row.amount}|${row.currency}|${row.ref}`).join('\n')}`,
    [importAccount, importRows],
  );
  React.useEffect(() => { setConfirmImportEmptyRefDup(false); }, [importEmptyRefDupKey]);
  const finAccess = workspace.workspace?.access;
  const manageableCustomerIds = finAccess?.manageableCustomerIds;
  const meUserId = session.user?.id || '';
  const isRowScoped = Array.isArray(manageableCustomerIds);
  const canFund=session.hasPermission(MIST_FINANCE_SCOPES.reconcile),canVoucher=session.hasPermission(MIST_FINANCE_SCOPES.voucher),canCompanyVoucher=canVoucher&&!isRowScoped,canInvoice=session.hasPermission(MIST_FINANCE_SCOPES.invoice);
  const guardMounted = Boolean(state) && !(area === 'records' && route.detail === 'full' && route.id);
  const [receiptInitialSnapshot, setReceiptInitialSnapshot] = React.useState<string | null>(null);
  const [paymentInitialSnapshot, setPaymentInitialSnapshot] = React.useState<string | null>(null);
  const receiptDirty = guardMounted && canCompanyVoucher && receiptOpen && !hasPending && receiptInitialSnapshot !== null && stableJson(manualReceipt) !== receiptInitialSnapshot;
  const paymentDirty = guardMounted && canCompanyVoucher && paymentOpen && !hasPending && paymentInitialSnapshot !== null && stableJson(payment) !== paymentInitialSnapshot;
  const receiptUnsaved = useUnsavedGuard({ dirty: receiptDirty });
  const paymentUnsaved = useUnsavedGuard({ dirty: paymentDirty });
  const importDirty = guardMounted && canCompanyVoucher && importRows.length > 0 && !hasPending;
  const importUnsaved = useUnsavedGuard({ dirty: importDirty, title: '放弃待导入流水？', body: '已解析的银行流水尚未导入' });
  const closeImportDialog = () => { if (!inFlight) importUnsaved.guard(() => { clearDialogRevision('import'); setImportRows([]); setImportAccount(''); setConfirmImportEmptyRefDup(false); }); };
  const closeReceiptDrawer = () => { if (!inFlight && !operation.current) receiptUnsaved.guard(() => { clearDialogRevision('receipt'); setReceiptOpen(false); setReceiptInitialSnapshot(null); setConfirmManualEmptyRefDup(false); setManualReceipt(value => ({ ...value, payer: '', amount: '', ref: '' })); }); };
  const closePaymentDrawer = () => { if (!inFlight && !operation.current) paymentUnsaved.guard(() => { clearDialogRevision('payment'); setPaymentOpen(false); setPaymentInitialSnapshot(null); setPayment(value => ({ ...value, payee: '', amount: '', ref: '' })); }); };
  const fileInput = React.useRef<HTMLInputElement>(null);
  const [fundingDialog,setFundingDialog]=useRouteDraft<{receiptId:string;id?:string;release?:boolean}|null>(null);
  const [multiReceiptId,setMultiReceiptId]=useRouteDraft<string | null>(null),[suggestConfirm,setSuggestConfirm]=useRouteDraft(false);
  const [funding,setFunding]=useRouteDraft({customerId:'',orderId:'',amount:'',note:''});
  const [fundingInitialSnapshot, setFundingInitialSnapshot] = React.useState<string | null>(null);
  const fundingDirty = guardMounted && canFund && !!fundingDialog && !hasPending && fundingInitialSnapshot !== null && stableJson(funding) !== fundingInitialSnapshot;
  const fundingUnsaved = useUnsavedGuard({ dirty: fundingDirty });
  const reversalDirty = guardMounted && (reversal?.kind === 'payment' ? canVoucher : canFund) && !!reversal && !hasPending && reversalReason.trim().length > 0;
  const reversalUnsaved = useUnsavedGuard({ dirty: reversalDirty });
  React.useEffect(() => {
    if (guardMounted || inFlight || operation.current) return;
    receiptUnsaved.release();
    paymentUnsaved.release();
    importUnsaved.release();
    fundingUnsaved.release();
    reversalUnsaved.release();
  }, [guardMounted, inFlight, receiptUnsaved, paymentUnsaved, importUnsaved, fundingUnsaved, reversalUnsaved]);
  const importOpen = importRows.length > 0;
  const fundingIdentity = fundingDialog ? `${fundingDialog.receiptId}:${fundingDialog.id ?? ''}:${fundingDialog.release ? 1 : 0}` : '';
  const reversalIdentity = reversal ? `${reversal.kind}:${reversal.id}` : '';
  const multiIdentity = multiReceiptId ?? '';
  const previewIdentity = invoiceId ?? '';
  React.useLayoutEffect(() => {
    alive.current = true;
    activeScope.current = scope;
    workspaceRevisionRef.current = workspaceRevision;
    if (activeWorkspaceScopeRef.current !== workspaceScopeKey) {
      activeWorkspaceScopeRef.current = workspaceScopeKey;
      scopeEpochRef.current += 1;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      dialogRevisionsRef.current = emptyDialogRevisionMap();
      dialogIdentityRef.current = emptyDialogIdentityMap();
      dialogCapturedRef.current = { receipt: false, payment: false, import: false, funding: false, reversal: false, suggest: false, domestic: false, multi: false, previewInvoice: false };
      operation.current = null;
      fileSequence.current++;
      routed.current = '';
      pendingManualReceipt.current = null;
      setWorking(false); setFailure(''); setImportRows([]); setFileName(''); setConfirmImportEmptyRefDup(false); setConfirmManualEmptyRefDup(false); setPaymentOpen(false); setReceiptOpen(false);
      setReceiptInitialSnapshot(null); setPaymentInitialSnapshot(null); setFundingInitialSnapshot(null); setFundingDialog(null);
      setFunding({ customerId: '', orderId: '', amount: '', note: '' }); setReversal(null); setReversalReason('');
      setSuggestConfirm(false); setDomesticInvoiceOpen(false); setFxSettle(null); setMultiReceiptId(null); setInvoiceId(null);
      setSel(''); setPick(undefined); setPayerBasis(''); setAllocationInput(''); setInvoiceQuery(''); setCandidateQuery('');
      setReceiptQuery(''); setReceiptScope('all'); setPaymentQuery(''); setPage(1); setReceiptSort(null); setInvoiceSort(null);
      setPayment({ date: financeDay(businessNow()), payee: '', amount: '', currency: 'USD', ref: '', accountId: '' });
      setManualReceipt({ date: financeDay(businessNow()), payer: '', amount: '', currency: 'USD', ref: '', accountId: '' });
      setImportAccount('');
      return;
    }
    if (workspaceRevision !== undefined && consumedRevisionRef.current !== undefined && workspaceRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    const openIdentities: Record<FinanceDialogLockKey, string> = {
      receipt: receiptOpen ? 'open' : '',
      payment: paymentOpen ? 'open' : '',
      import: importOpen ? 'open' : '',
      funding: fundingIdentity,
      reversal: reversalIdentity,
      suggest: suggestConfirm ? 'open' : '',
      domestic: domesticInvoiceOpen ? 'open' : '',
      multi: multiIdentity,
      previewInvoice: previewIdentity,
    };
    (Object.keys(openIdentities) as FinanceDialogLockKey[]).forEach(key => {
      const nextIdentity = openIdentities[key];
      if (!nextIdentity) {
        dialogRevisionsRef.current[key] = undefined;
        dialogIdentityRef.current[key] = '';
        dialogCapturedRef.current[key] = false;
      } else if (dialogIdentityRef.current[key] !== nextIdentity) {
        // 首次打开（若点击处理器已先捕获）沿用点击时刻版本；路由直接切换另一对象（如另一张发票）时重新捕获。
        const hadPrevious = !!dialogIdentityRef.current[key];
        dialogIdentityRef.current[key] = nextIdentity;
        if (hadPrevious || !dialogCapturedRef.current[key]) {
          dialogRevisionsRef.current[key] = computeLiveRevision();
          dialogCapturedRef.current[key] = true;
        }
      } else if (!dialogCapturedRef.current[key]) {
        dialogRevisionsRef.current[key] = computeLiveRevision();
        dialogCapturedRef.current[key] = true;
      }
    });
  }, [scope, workspaceScopeKey, workspaceRevision, receiptOpen, paymentOpen, importOpen, fundingIdentity, reversalIdentity, suggestConfirm, domesticInvoiceOpen, multiIdentity, previewIdentity, computeLiveRevision]);
  const fundingRows=state?.orderFunding?.assignments??EMPTY_FUNDING;
  const domesticOrders=React.useMemo(()=>state?domesticInvoiceEligibleOrders(state):[],[state]);
  const fundingIndex=React.useMemo(()=>state?createOrderFundingIndex(state):null,[state]);
  const receipts = state?.receipts ?? EMPTY_RECEIPTS, invoices = state?.invoices ?? EMPTY_INVOICES, allocations = state?.allocations ?? EMPTY_ALLOCATIONS, payments = state?.payments ?? EMPTY_PAYMENTS;
  const stateMaps=React.useMemo(()=>{
    const orderById=new Map<string,MistOrder>();
    for(const o of state?.orders??[])if(!orderById.has(o.id))orderById.set(o.id,o);
    const invoiceById=new Map<string,MistInvoice>();
    for(const i of invoices)if(!invoiceById.has(i.id))invoiceById.set(i.id,i);
    const receiptById=new Map<string,MistReceipt>();
    for(const r of receipts)if(!receiptById.has(r.id))receiptById.set(r.id,r);
    const partialReceiptCodeById=new Map<string,string>();
    for(const r of state?.partialReceipts??[])if(!partialReceiptCodeById.has(r.id))partialReceiptCodeById.set(r.id,r.code);
    const customerById=new Map<string,MistState['customers'][number]>();
    for(const c of state?.customers??[])if(!customerById.has(c.id))customerById.set(c.id,c);
    const bankAccountById=new Map<string,NonNullable<MistState['bankAccounts']>[number]>();
    for(const a of state?.bankAccounts??[])if(!bankAccountById.has(a.id))bankAccountById.set(a.id,a);
    const fundingByReceipt=new Map<string,OrderFundingAssignment[]>();
    const activeFundingReceiptIds=new Set<string>();
    for(const row of fundingRows){
      const list=fundingByReceipt.get(row.receiptId);
      if(list)list.push(row);else fundingByReceipt.set(row.receiptId,[row]);
      if(row.state==='active'&&row.amount>0)activeFundingReceiptIds.add(row.receiptId);
    }
    const allocationsByReceipt=new Map<string,MistAllocation[]>();
    const positiveAllocReceiptIds=new Set<string>();
    for(const a of allocations){
      const list=allocationsByReceipt.get(a.receiptId);
      if(list)list.push(a);else allocationsByReceipt.set(a.receiptId,[a]);
      if(a.amount>0)positiveAllocReceiptIds.add(a.receiptId);
    }
    const reversalsByReceipt=new Map<string,NonNullable<MistState['financeReversals']>>();
    for(const r of state?.financeReversals??[]){
      if(r.kind!=='allocation'||!r.receiptId)continue;
      const list=reversalsByReceipt.get(r.receiptId);
      if(list)list.push(r);else reversalsByReceipt.set(r.receiptId,[r]);
    }
    const receiptDisplayById=new Map<string,ReturnType<typeof financeReceiptDisplay>>();
    const pendingReceipts:MistReceipt[]=[];
    let unclaimedCount=0;
    for(const r of receipts){
      if(r.remaining>0)pendingReceipts.push(r);
      const allocated=r.remaining<r.amount||positiveAllocReceiptIds.has(r.id);
      const attributed=activeFundingReceiptIds.has(r.id);
      const display=r.remaining===0
        ?{...STATE.matched,unclaimed:false}
        :allocated
          ?{tone:'warn' as const,label:'部分核销',unclaimed:false}
          :attributed
            ?{tone:'accent' as const,label:'已归属待核销',unclaimed:false}
            :{...STATE[r.state],unclaimed:r.state==='unmatched'&&r.remaining>0};
      receiptDisplayById.set(r.id,display);
      if(display.unclaimed)unclaimedCount++;
    }
    const payablePaymentByPaymentId=new Map<string,NonNullable<MistState['payables']>['payments'][number]>();
    for(const p of state?.payables?.payments??[])if(p.paymentId&&!payablePaymentByPaymentId.has(p.paymentId))payablePaymentByPaymentId.set(p.paymentId,p);
    const paymentIds=new Set<string>();
    const reversedPaymentIds=new Set<string>();
    for(const p of payments){paymentIds.add(p.id);if(p.reversalOf)reversedPaymentIds.add(p.reversalOf);}
    const advancesByReceipt=new Map<string,ReturnType<typeof advanceBalances>>();
    if(state){
      let balances: ReturnType<typeof advanceBalances> = [];
      try { balances = advanceBalances(state); } catch { balances = []; }
      for(const b of balances){
        if(!b.orderId)continue;
        const list=advancesByReceipt.get(b.receiptId);
        if(list)list.push(b);else advancesByReceipt.set(b.receiptId,[b]);
      }
    }
    const currencies=[...new Set([...receipts.map(row=>row.currency),...invoices.map(row=>row.currency)])];
    const fxRecordIds=new Set((state?.fxRecords??[]).map(r=>r.id));
    const payableIds=new Set<string>([
      ...(state?.payables?.bills??[]).map(i=>i.id),
      ...(state?.payables?.payments??[]).map(i=>i.id),
      ...(state?.payables?.requests??[]).map(i=>i.id),
      ...(state?.payables?.plans??[]).map(i=>i.id),
      ...(state?.payables?.settlements??[]).map(i=>i.id),
      ...(state?.fulfillment?.purchases??[]).map(i=>i.id),
    ]);
    return {
      orderById,invoiceById,receiptById,partialReceiptCodeById,customerById,bankAccountById,
      fundingByReceipt,allocationsByReceipt,reversalsByReceipt,receiptDisplayById,pendingReceipts,unclaimedCount,
      payablePaymentByPaymentId,paymentIds,reversedPaymentIds,advancesByReceipt,currencies,fxRecordIds,payableIds,
    };
  },[state,receipts,invoices,allocations,payments,fundingRows]);
  const sourceOrderId=route.section?.startsWith('funding:')?route.section.slice('funding:'.length):undefined;
  const sourceOrder=sourceOrderId?stateMaps.orderById.get(sourceOrderId):undefined;
  const deposit=React.useMemo(()=>{
    if(!sourceOrder||!state||!fundingIndex)return null;
    try{return orderDepositCoverage(state,sourceOrder.id,fundingIndex);}catch{return null;}
  },[sourceOrder,state,fundingIndex]);
  const receiptsRef = React.useRef(receipts); receiptsRef.current = receipts;
  React.useEffect(() => {
    const pendingNew = pendingManualReceipt.current;
    if (!pendingNew) return;
    const created = receipts.find(r => !pendingNew.prevIds.has(r.id) && r.date === pendingNew.date && r.payer === pendingNew.payer && r.amount === pendingNew.amount && r.currency === pendingNew.currency && r.ref === pendingNew.ref)
      ?? receipts.find(r => !pendingNew.prevIds.has(r.id));
    if (!created) return;
    pendingManualReceipt.current = null;
    setSel(created.id);
    setTab('recv');
    reconcileCardRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [receipts]);
  const sourceInvoiceId=route.section?.startsWith('invoice:')?route.section.slice('invoice:'.length):undefined,sourceInvoice=sourceInvoiceId?stateMaps.invoiceById.get(sourceInvoiceId):undefined;
  const unclaimedCount=stateMaps.unclaimedCount;
  const now=businessNow();
  const today=financeDay(now),currentYearMonth=today.slice(0,7);
  const overdueScope=route.section?.startsWith('overdue'),orderType=overdueScope?route.section?.split(':')[1]:undefined;
  const hasInvoiceFilter=route.section==='open'||overdueScope||!!route.customerId;
  const { customerInvoices, customerInvoiceById } = React.useMemo(() => {
    const list = state && route.customerId ? invoices.filter(i => mistInvoiceCustomerId(state, i) === route.customerId) : invoices;
    const byId = list === invoices ? stateMaps.invoiceById : new Map(list.map(i => [i.id, i]));
    return { customerInvoices: list, customerInvoiceById: byId };
  }, [state, invoices, route.customerId, stateMaps.invoiceById]);
  const visibleInvoices=React.useMemo(()=>customerInvoices.filter(invoice=>{
    const order=stateMaps.orderById.get(invoice.orderId);
    return (!hasInvoiceFilter||isRecognizedMistInvoice(invoice)&&invoice.open>0)&&(!overdueScope||isOverdueMistInvoice(invoice,today))&&(!orderType||order?.type===orderType);
  }),[customerInvoices,stateMaps.orderById,hasInvoiceFilter,overdueScope,today,orderType]);
  React.useEffect(()=>{const key=scope+':'+(route.id||'')+':'+(route.section||'')+':'+(route.customerId||'');if(routed.current===key)return;if(route.id&&stateMaps.invoiceById.has(route.id)){setInvoiceId(route.id);setTab('inv');routed.current=key;}else if(route.id&&stateMaps.receiptById.has(route.id)){setInvoiceId(null);setSel(route.id);setTab('recv');routed.current=key;}else if(sourceInvoiceId){setInvoiceId(null);setTab('recv');const target=stateMaps.invoiceById.get(sourceInvoiceId),available=stateMaps.pendingReceipts.filter(item=>item.currency===target?.currency);const linked=available.find(item=>(stateMaps.fundingByReceipt.get(item.id)??EMPTY_FUNDING).some(row=>row.orderId===target?.orderId&&row.state==='active')),suggested=available.find(item=>item.suggest===sourceInvoiceId);setSel((linked||suggested)?.id||'');setPick(sourceInvoiceId);routed.current=key;}else if(sourceOrderId){setInvoiceId(null);setTab('recv');routed.current=key;}else if(hasInvoiceFilter){setInvoiceId(null);setTab('inv');routed.current=key;}else{setInvoiceId(null);routed.current=key;}},[route.id,route.section,route.customerId,scope,stateMaps,sourceInvoiceId,sourceOrderId,hasInvoiceFilter]);
  const unknownTarget=!!state&&!!route.id&&!loading&&!(area==='accounts'&&(route.id==='vouchers'||stateMaps.fxRecordIds.has(route.id)))&&!stateMaps.receiptById.has(route.id)&&!stateMaps.invoiceById.has(route.id)&&!(area==='records'&&stateMaps.paymentIds.has(route.id))&&!(area==='payables'&&(stateMaps.payableIds.has(route.id)||(workspace.workspace?.financialDisposals??[]).some(item=>item.returnId===route.id)));
  const receipt = unknownTarget?undefined:stateMaps.receiptById.get(sel) ?? (sourceInvoiceId?undefined:stateMaps.pendingReceipts[0] ?? receipts[0]);
  const isForeignReceipt = !!receipt && receipt.currency !== 'CNY';
  const receiptAccount = receipt?.accountId ? stateMaps.bankAccountById.get(receipt.accountId) : undefined;
  const receiptUnsettledMinor = React.useMemo(()=>{const totalMinor=receipt?exactSignedMinor(receipt.amount):null;return receipt && state && isForeignReceipt && totalMinor !== null ? Math.max(0, totalMinor - mistReceiptSettledMinor(state, receipt.id)) : 0;},[receipt,state,isForeignReceipt]);
  const cnyTargetAccount = React.useMemo(()=>(state?.bankAccounts ?? []).find(a => !a.closed && a.currency === 'CNY' && a.id !== receiptAccount?.id) ?? (state?.bankAccounts ?? []).find(a => !a.closed && !!receipt && a.currency !== receipt.currency && a.id !== receiptAccount?.id),[state?.bankAccounts,receiptAccount?.id,receipt]);
  const openReceiptDrawer = () => {
    setFailure('');
    captureDialogRevision('receipt');
    const stillValid = !!manualReceipt.accountId && (state?.bankAccounts ?? []).some(a => !a.closed && a.id === manualReceipt.accountId && a.currency === manualReceipt.currency && a.openingDate <= manualReceipt.date);
    const nextReceipt = { ...manualReceipt, accountId: stillValid ? manualReceipt.accountId : defaultReceiptAccountId(state?.bankAccounts, manualReceipt.currency, manualReceipt.date) };
    setManualReceipt(nextReceipt);
    setReceiptInitialSnapshot(stableJson(nextReceipt));
    receiptUnsaved.restore();
    setReceiptOpen(true);
  };
  const openPaymentDrawer = () => {
    setFailure('');
    captureDialogRevision('payment');
    const stillValid = !!payment.accountId && (state?.bankAccounts ?? []).some(a => !a.closed && a.id === payment.accountId && a.currency === payment.currency && a.openingDate <= payment.date);
    const nextPayment = { ...payment, accountId: stillValid ? payment.accountId : defaultReceiptAccountId(state?.bankAccounts, payment.currency, payment.date) };
    setPayment(nextPayment);
    setPaymentInitialSnapshot(stableJson(nextPayment));
    paymentUnsaved.restore();
    setPaymentOpen(true);
  };
  const multiReceipt = multiReceiptId ? stateMaps.receiptById.get(multiReceiptId) : undefined;
  const receiptDisplay=receipt?(stateMaps.receiptDisplayById.get(receipt.id)??financeReceiptDisplay(receipt,fundingRows,allocations)):null;
  React.useEffect(() => { if (receipt) setPick(sourceInvoiceId||receipt.suggest); else setPick(undefined); setCandidateQuery(''); }, [receipt?.id, receipt?.suggest,sourceInvoiceId]);
  React.useEffect(()=>setPayerBasis(''),[receipt?.id,pick,scope]);
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const claimsHidden = !session.hasPermission('aftersales:read') || Boolean(workspace.workspace?.access?.hidden?.some(s => s.key === 'claims'));
  const payablesHidden = Boolean(workspace.workspace?.access?.hidden?.some(s => s.key === 'payables'));
  const displayCustomer = React.useCallback((raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : '')), [canReadCustomers]);
  const factoryRecoveryReceiptIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const claim of state?.platform?.claims || []) {
      for (const rec of claim.coordination?.recoveries || []) {
        for (const entry of rec.settlements || []) {
          if (entry.kind === 'receipt' && entry.receiptId) ids.add(entry.receiptId);
        }
      }
    }
    return ids;
  }, [state?.platform?.claims]);
  const customerLinkedReceiptIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const a of state?.orderFunding?.assignments || []) if (a.state === 'active' && a.receiptId) ids.add(a.receiptId);
    for (const a of state?.allocations || []) if (a.receiptId) ids.add(a.receiptId);
    return ids;
  }, [state?.orderFunding?.assignments, state?.allocations]);
  const displayReceiptPayer = React.useCallback((item: { id: string; payer: string }) => {
    if (!item.payer) return '';
    const hidePayer = !canReadCustomers
      || (factoryRecoveryReceiptIds.has(item.id) && (!canReadSuppliers || claimsHidden))
      || (!customerLinkedReceiptIds.has(item.id) && (!canReadSuppliers || claimsHidden || !state?.platform));
    return hidePayer ? uiText('已隐藏') : item.payer;
  }, [canReadCustomers, canReadSuppliers, state?.platform, claimsHidden, factoryRecoveryReceiptIds, customerLinkedReceiptIds]);
  const customerRefundPaymentIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const app of state?.platform?.creditApplications || []) if (app.paymentId) ids.add(app.paymentId);
    return ids;
  }, [state?.platform?.creditApplications]);
  const hiddenCounterpartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskFinanceText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenCounterpartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : raw;
  }, [hiddenCounterpartyNames]);
  const stripFinanceSearch = React.useCallback((raw?: string | null, extra?: string[]) => {
    const tokens = extra && extra.length ? [...new Set([...hiddenCounterpartyNames, ...extra])].sort((a, b) => b.length - a.length) : hiddenCounterpartyNames;
    return stripHiddenCounterpartyNames(raw, tokens, { stripPlaceholders: !canReadCustomers || !canReadSuppliers });
  }, [hiddenCounterpartyNames, canReadCustomers, canReadSuppliers]);
  const maskReceiptRef = React.useCallback((item: { id: string; payer: string; ref: string }) => {
    if (!item.ref) return '';
    const hiddenLit = uiText('已隐藏');
    const payerHidden = displayReceiptPayer(item) === hiddenLit;
    const extra = payerHidden && item.payer && item.payer !== '已隐藏' && item.payer !== hiddenLit ? [item.payer] : [];
    const tokens = extra.length ? [...new Set([...hiddenCounterpartyNames, ...extra])].sort((a, b) => b.length - a.length) : hiddenCounterpartyNames;
    return tokens.length ? replaceHiddenCounterpartyNames(item.ref, tokens) : item.ref;
  }, [displayReceiptPayer, hiddenCounterpartyNames]);
  const invoiceNeedle = invoiceQuery.trim().toLowerCase();
  const filteredInvoices = React.useMemo(()=>invoiceNeedle ? visibleInvoices.filter(item => `${item.code} ${stripFinanceSearch(invoiceExternalRef(item))} ${canReadCustomers ? item.customer : ''} ${item.order} ${item.currency}`.toLowerCase().includes(invoiceNeedle)) : visibleInvoices,[visibleInvoices,invoiceNeedle,canReadCustomers,stripFinanceSearch]);
  const receiptNeedle = receiptQuery.trim().toLowerCase();
  const filteredReceipts = React.useMemo(()=>{
    const hiddenLit = uiText('已隐藏');
    return receiptScope === 'all' && !receiptNeedle ? receipts : receipts.filter(item => {
      if (receiptScope !== 'all' && !(item.remaining > 0)) return false;
      if (!receiptNeedle) return true;
      const payer = displayReceiptPayer(item);
      const payerHidden = payer === hiddenLit || payer === '已隐藏';
      const extra = payerHidden && item.payer && item.payer !== '已隐藏' && item.payer !== hiddenLit ? [item.payer] : undefined;
      const searchableRef = stripFinanceSearch(item.ref, extra);
      const searchablePayer = payerHidden ? '' : payer;
      return `${item.code} ${item.date} ${searchablePayer} ${searchableRef} ${item.currency}`.toLowerCase().includes(receiptNeedle);
    });
  },[receipts,receiptScope,receiptNeedle,displayReceiptPayer,stripFinanceSearch]);
  const supplierPaymentCodes = React.useMemo(() => {
    const codes = new Set<string>();
    for (const sp of state?.payables?.payments || []) if (sp.code) codes.add(sp.code);
    return codes;
  }, [state?.payables?.payments]);
  const supplierPrepaymentMovePaymentIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const mv of state?.payables?.prepaymentMoves || []) if (mv.paymentId) ids.add(mv.paymentId);
    return ids;
  }, [state?.payables?.prepaymentMoves]);
  const paymentPayeeText = React.useCallback((item: MistPayment) => {
    if (!item.payee) return '';
    const revHit = /^冲回 (\S+)/.exec(item.ref || '');
    const isSupplierLinked = stateMaps.payablePaymentByPaymentId.has(item.id)
      || supplierPrepaymentMovePaymentIds.has(item.id)
      || Boolean(item.reversalOf && (stateMaps.payablePaymentByPaymentId.has(item.reversalOf) || supplierPrepaymentMovePaymentIds.has(item.reversalOf)))
      || Boolean(revHit && supplierPaymentCodes.has(revHit[1]));
    const isCustomerRefund = customerRefundPaymentIds.has(item.id)
      || Boolean(item.reversalOf && customerRefundPaymentIds.has(item.reversalOf));
    if (isSupplierLinked) return !canReadSuppliers || payablesHidden || !state?.payables ? uiText('已隐藏') : item.payee;
    if (isCustomerRefund) return !canReadCustomers || claimsHidden || !state?.platform ? uiText('已隐藏') : item.payee;
    const canShowUnassigned = canReadSuppliers && canReadCustomers && !claimsHidden && !payablesHidden;
    return canShowUnassigned ? item.payee : uiText('已隐藏');
  }, [canReadSuppliers, canReadCustomers, state?.payables, payablesHidden, state?.platform, claimsHidden, stateMaps.payablePaymentByPaymentId, supplierPrepaymentMovePaymentIds, supplierPaymentCodes, customerRefundPaymentIds]);
  const maskPaymentRef = React.useCallback((item: MistPayment) => {
    if (!item.ref) return '';
    const hiddenLit = uiText('已隐藏');
    const payeeHidden = paymentPayeeText(item) === hiddenLit;
    const extra = payeeHidden && item.payee && item.payee !== '已隐藏' && item.payee !== hiddenLit ? [item.payee] : [];
    const tokens = extra.length ? [...new Set([...hiddenCounterpartyNames, ...extra])].sort((a, b) => b.length - a.length) : hiddenCounterpartyNames;
    return tokens.length ? replaceHiddenCounterpartyNames(item.ref, tokens) : item.ref;
  }, [paymentPayeeText, hiddenCounterpartyNames]);
  const paymentNeedle = paymentQuery.trim().toLowerCase();
  const filteredPayments = React.useMemo(()=>{
    const hiddenLit = uiText('已隐藏');
    return paymentNeedle ? payments.filter(item => {
      const payee = paymentPayeeText(item);
      const payeeHidden = payee === hiddenLit || payee === '已隐藏';
      const extra = payeeHidden && item.payee && item.payee !== '已隐藏' && item.payee !== hiddenLit ? [item.payee] : undefined;
      const searchableRef = stripFinanceSearch(item.ref, extra);
      const searchablePayee = payeeHidden ? '' : payee;
      return `${item.code} ${item.date} ${searchablePayee} ${searchableRef} ${item.currency}`.toLowerCase().includes(paymentNeedle);
    }) : payments;
  },[payments,paymentNeedle,paymentPayeeText,stripFinanceSearch]);
  const sortedInvoices = React.useMemo(() => sortTableRows(filteredInvoices, INVOICE_SORT_COLUMNS, invoiceSort), [filteredInvoices, invoiceSort]);
  const sortedReceipts = React.useMemo(() => sortTableRows(filteredReceipts, RECEIPT_SORT_COLUMNS, receiptSort), [filteredReceipts, receiptSort]);
  const receiptPages = Math.max(1, Math.ceil(sortedReceipts.length / PAGE_SIZE));
  const currentReceiptPage = Math.min(page, receiptPages);
  const pagedReceipts = React.useMemo(() => sortedReceipts.slice((currentReceiptPage - 1) * PAGE_SIZE, currentReceiptPage * PAGE_SIZE), [sortedReceipts, currentReceiptPage]);
  const paymentPages = Math.max(1, Math.ceil(filteredPayments.length / PAGE_SIZE));
  const currentPaymentPage = Math.min(page, paymentPages);
  const pagedPayments = React.useMemo(() => filteredPayments.slice((currentPaymentPage - 1) * PAGE_SIZE, currentPaymentPage * PAGE_SIZE), [filteredPayments, currentPaymentPage]);
  const invoicePages = Math.max(1, Math.ceil(sortedInvoices.length / PAGE_SIZE));
  const currentInvoicePage = Math.min(page, invoicePages);
  const pagedInvoices = React.useMemo(() => sortedInvoices.slice((currentInvoicePage - 1) * PAGE_SIZE, currentInvoicePage * PAGE_SIZE), [sortedInvoices, currentInvoicePage]);
  const activePages = tab === 'recv' ? receiptPages : tab === 'pay' ? paymentPages : invoicePages;
  const pageResetKey = `${tab}\0${area}\0${receiptQuery}\0${receiptScope}\0${paymentQuery}\0${invoiceQuery}\0${hasInvoiceFilter ? 1 : 0}\0${overdueScope ? 1 : 0}\0${orderType || ''}\0${route.customerId || ''}\0${session.sessionKey}`;
  const prevPageResetKeyRef = React.useRef(pageResetKey);
  React.useEffect(() => {
    if (prevPageResetKeyRef.current !== pageResetKey) {
      prevPageResetKeyRef.current = pageResetKey;
      setPage(1);
      return;
    }
    if (page > activePages) setPage(activePages);
  }, [pageResetKey, page, activePages]);
  const safeReconcileLimit=(s:MistState,receiptId:string,invId:string,idx:NonNullable<typeof fundingIndex>):number=>{
    try{return orderFundingReconciliationLimit(s,receiptId,invId,idx);}catch{return 0;}
  };
  const isFinanceInvoiceWritable = React.useCallback(
    (inv: MistInvoice | null | undefined): boolean => {
      if (!inv) return false;
      if (!state || !Array.isArray(manageableCustomerIds)) return true;
      const invCustId = mistInvoiceCustomerId(state, inv);
      if (inv.opening && !inv.orderId && !inv.devId && !inv.sampleRequestId) {
        return Boolean(invCustId && manageableCustomerIds.includes(invCustId));
      }
      if (invCustId && manageableCustomerIds.includes(invCustId)) return true;
      const inTeamViews = (kind: string, id?: string) =>
        Boolean(id && Object.values(finAccess?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === id)));
      const collabOpps = (state.crm?.opportunities ?? []).filter(
        o => (Boolean(meUserId) && o.ownerId === meUserId) || inTeamViews('opportunity', o.id),
      );
      if (inv.sampleRequestId) {
        const sr = (state.sampleRequests ?? []).find(r => r.id === inv.sampleRequestId);
        if (!sr) return false;
        return Boolean(
          (sr.customerId && manageableCustomerIds.includes(sr.customerId))
          || (meUserId && sr.requesterId === meUserId)
          || (sr.orderId && isOrderWritableInScope(stateMaps.orderById.get(sr.orderId), state, finAccess, meUserId)),
        );
      }
      if (inv.devId) {
        const dev = (state.devs ?? []).find(d => d.id === inv.devId);
        if (!dev) return false;
        return Boolean(
          (dev.customerId && manageableCustomerIds.includes(dev.customerId))
          || (meUserId && dev.ownerId === meUserId)
          || inTeamViews('development', dev.id)
          || collabOpps.some(o => (o.devIds ?? []).includes(dev.id)),
        );
      }
      if (inv.orderId) return isOrderWritableInScope(stateMaps.orderById.get(inv.orderId), state, finAccess, meUserId);
      return Boolean(invCustId && manageableCustomerIds.includes(invCustId));
    },
    [state, manageableCustomerIds, finAccess, meUserId, stateMaps.orderById],
  );
  const candidates = React.useMemo(()=>{
    if(!receipt||!state||!fundingIndex)return EMPTY_INVOICES;
    return customerInvoices.filter(invoice => (!sourceInvoiceId||invoice.id===sourceInvoiceId)&&isRecognizedMistInvoice(invoice)&&isFinanceInvoiceWritable(invoice)&& invoice.currency === receipt.currency && invoice.open > 0&&safeReconcileLimit(state,receipt.id,invoice.id,fundingIndex)>0).sort((a, b) => a.id === receipt.suggest ? -1 : b.id === receipt.suggest ? 1 : 0);
  },[receipt,state,fundingIndex,customerInvoices,sourceInvoiceId,isFinanceInvoiceWritable]);
  const candidateNeedle = candidateQuery.trim().toLowerCase();
  const shownCandidates = React.useMemo(()=>candidateNeedle ? candidates.filter(item => `${item.code} ${stripFinanceSearch(invoiceExternalRef(item))} ${canReadCustomers ? item.customer : ''} ${item.order}`.toLowerCase().includes(candidateNeedle)) : candidates,[candidates,candidateNeedle,canReadCustomers,stripFinanceSearch]);
  const invoice = React.useMemo(()=>pick ? candidates.find(item => item.id === pick) : undefined,[candidates,pick]);
  const previewInvoice = invoiceId ? stateMaps.invoiceById.get(invoiceId) : undefined;
  // Dialog failures stay in their dialog; only page-level failures go to the shell card.
  usePageFailure('操作尚未完成', (failure||error)&&(failure||error)!==presentedError&&!fundingDialog&&!reversal&&!paymentOpen&&!receiptOpen&&!domesticInvoiceOpen&&!importRows.length&&!suggestConfirm&&!previewInvoice&&!multiReceipt&&!fxSettle?failure||error:'', error?()=>void refresh():undefined);
  const canOpenCrm = session.canAccessView?.(View.CRM) !== false;
  const canOpenDev = session.canAccessView?.(View.Development) !== false;
  const canOpenOrders = session.canAccessView?.(View.Orders) !== false;
  const canOpenClaims = session.canAccessView?.(View.Claims) !== false;
  const canOpenInvoices = session.canAccessView?.(View.Invoices) !== false;
  const canOpenSamples = session.canAccessView?.(View.Samples) !== false;
  React.useEffect(() => {
    if (inFlight || operation.current) return;
    if (!canCompanyVoucher) {
      if (receiptOpen) { receiptUnsaved.release(); clearDialogRevision('receipt'); setReceiptOpen(false); setReceiptInitialSnapshot(null); setConfirmManualEmptyRefDup(false); }
      if (paymentOpen) { paymentUnsaved.release(); clearDialogRevision('payment'); setPaymentOpen(false); setPaymentInitialSnapshot(null); }
      if (importRows.length > 0) { importUnsaved.release(); clearDialogRevision('import'); setImportRows([]); setImportAccount(''); setConfirmImportEmptyRefDup(false); }
      if (fxSettle) setFxSettle(null);
    }
    if (!canVoucher) {
      if (reversal?.kind === 'payment') { reversalUnsaved.release(); clearDialogRevision('reversal'); setReversal(null); setReversalReason(''); }
    }
    if (!canFund) {
      if (fundingDialog) { fundingUnsaved.release(); clearDialogRevision('funding'); setFundingDialog(null); setFundingInitialSnapshot(null); }
      if (suggestConfirm) { clearDialogRevision('suggest'); setSuggestConfirm(false); }
      if (multiReceiptId) { clearDialogRevision('multi'); setMultiReceiptId(null); }
      if (reversal?.kind === 'allocation') { reversalUnsaved.release(); clearDialogRevision('reversal'); setReversal(null); setReversalReason(''); }
    }
    if (!canInvoice) {
      if (domesticInvoiceOpen) { clearDialogRevision('domestic'); setDomesticInvoiceOpen(false); }
    }
  }, [canVoucher, canCompanyVoucher, canFund, canInvoice, inFlight, receiptOpen, paymentOpen, importRows.length, fxSettle, reversal, fundingDialog, suggestConfirm, multiReceiptId, domesticInvoiceOpen, receiptUnsaved, paymentUnsaved, importUnsaved, fundingUnsaved, reversalUnsaved]);
  let invoiceSourceButton: React.ReactNode;
  if (previewInvoice?.opening) {
    const customerId = previewInvoice.customerId;
    invoiceSourceButton = canOpenCrm ? <Button disabled={!customerId} data-ai-sensitive="false" onClick={() => go('crm', customerId, { customerId })}>{uiText('打开客户档案')}</Button> : null;
  } else if (previewInvoice?.sampleRequestId) {
    const source = state?.sampleRequests?.find(request => request.id === previewInvoice.sampleRequestId && request.customerId === previewInvoice.customerId);
    invoiceSourceButton = canOpenSamples ? <Button disabled={!source || !session.hasPermission('products:read')} data-ai-sensitive="false" onClick={() => source && go('samples', source.id, { section: 'requests' })}>{uiText('来源索样单')}</Button> : null;
  } else if (previewInvoice?.devId) {
    invoiceSourceButton = canOpenDev ? <Button data-ai-sensitive="false" onClick={() => go('development/detail', previewInvoice.devId)}>{uiText('打开开发案')}</Button> : null;
  } else if (previewInvoice?.orderId) {
    invoiceSourceButton = canOpenOrders ? <Button data-ai-sensitive="false" onClick={() => go('orders/detail', previewInvoice.orderId)}>{uiText('打开关联订单')}</Button> : null;
  }
  const needsPayerBasis=React.useMemo(()=>!!receipt&&!!invoice&&!!state&&!mistPayerMatchesInvoice(state,invoice,receipt.payer),[receipt,invoice,state]);
  const maximumAllocation=React.useMemo(()=>receipt&&invoice&&state&&fundingIndex?safeReconcileLimit(state,receipt.id,invoice.id,fundingIndex):0,[receipt,invoice,state,fundingIndex]);
  React.useEffect(()=>setAllocationInput(maximumAllocation>0?String(maximumAllocation):''),[receipt?.id,invoice?.id,scope]);
  const allocationAmount=financeAllocationAmount(allocationInput,maximumAllocation);
  const pendingReceipts = stateMaps.pendingReceipts;
  const suggestions = React.useMemo(()=>{
    if(!state||!fundingIndex)return EMPTY_RECEIPTS;
    return pendingReceipts.filter(item=>{
      if(sourceInvoiceId&&item.suggest!==sourceInvoiceId)return false;
      if(item.state!=='suggested'||item.confidence===undefined||item.confidence<80||!item.suggest)return false;
      const target=customerInvoiceById.get(item.suggest);
      return !!target&&isRecognizedMistInvoice(target)&&isFinanceInvoiceWritable(target)&&target.currency===item.currency&&target.open>0&&mistPayerMatchesInvoice(state,target,item.payer)&&safeReconcileLimit(state,item.id,target.id,fundingIndex)>=Math.min(item.remaining,target.open);
    });
  },[state,fundingIndex,pendingReceipts,customerInvoiceById,sourceInvoiceId,isFinanceInvoiceWritable]);
  const receiptFactoryUses = React.useMemo(()=>state&&receipt?factoryReceiptUses(state,receipt.id):[],[state,receipt]);
  const execute = async (command: MistCommand|OrderFundingCommand, success: (result:Record<string,unknown>) => void, guard?: { dirty: boolean; release: () => void; restore: () => void }, dialogKey?: FinanceDialogLockKey): Promise<boolean> => {
    const permission=mistFinanceCommandPermission(command);if(permission&&!session.hasPermission(permission as any)){setFailure('没有办理此项财务动作的权限。');return false;}
    if(isRowScoped&&(command.type==='finance.importReceipts'||command.type==='finance.payment.save')){setFailure('没有办理此项财务动作的权限。');return false;}
    if (busy||operation.current) return false;
    const bound=scope,boundWsScope=activeWorkspaceScopeRef.current,boundEpoch=scopeEpochRef.current,token={};
    const expectedRevision=dialogKey?validRevision(dialogRevisionsRef.current[dialogKey]):computeLiveRevision();
    operation.current=token;setWorking(true);setFailure('');
    const wasDirty = !!guard?.dirty;
    if (wasDirty) guard!.release();
    try {
      const receipt=await (expectedRevision!==undefined?run(command,{expectedRevision}):run(command));
      if(scopeEpochRef.current!==boundEpoch||activeWorkspaceScopeRef.current!==boundWsScope)return false;
      noteReceiptRevision(receipt,expectedRevision);
      if(alive.current&&activeScope.current===bound&&routeScope.isCurrent()){
        if(dialogKey)clearDialogRevision(dialogKey);
        success(receipt.result);
      }
      return true;
    } catch (problem) {
      if(scopeEpochRef.current!==boundEpoch||activeWorkspaceScopeRef.current!==boundWsScope)return false;
      if (isRevisionConflictError(problem)) {
        consumedRevisionRef.current = undefined;
        const refreshed = computeLiveRevision() ?? validRevision(workspace.getLiveRevision?.());
        if (dialogKey && dialogCapturedRef.current[dialogKey] && refreshed !== undefined) {
          dialogRevisionsRef.current[dialogKey] = refreshed;
        }
      }
      if (wasDirty) guard!.restore();
      if(alive.current&&activeScope.current===bound&&routeScope.isCurrent()){if(problem instanceof Error)setServerFailure(problem.message);else setFailure('操作失败，请重试');}
      return false;
    } finally {
      if(operation.current===token)operation.current=null;
      if(alive.current&&scopeEpochRef.current===boundEpoch&&activeScope.current===bound)setWorking(false);
    }
  };
  const isFundingOrderWritable = React.useCallback(
    (order: MistOrder | undefined): boolean => Boolean(order && (!state || isOrderWritableInScope(order, state, finAccess, meUserId))),
    [state, finAccess, meUserId],
  );
  const allowedCustomerIds = React.useMemo(() => {
    if (!Array.isArray(manageableCustomerIds)) return null;
    const ids = new Set(manageableCustomerIds);
    const inTeamViews = (k: string, recId?: string) =>
      Boolean(recId && Object.values(finAccess?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === k && r.id === recId)));
    for (const o of state?.crm?.opportunities ?? []) {
      if (o.customerId && ((Boolean(meUserId) && o.ownerId === meUserId) || inTeamViews('opportunity', o.id))) {
        ids.add(o.customerId);
      }
    }
    for (const o of state?.orders ?? []) {
      if ((!o.governance || o.governance.status === 'approved') && o.customerId && !!state && isOrderWritableInScope(o, state, finAccess, meUserId)) {
        ids.add(o.customerId);
      }
    }
    for (const q of state?.market?.quotations ?? []) {
      if (q.approval?.status === 'approved' && q.customerId && !!state && !isQuotationWriteOutOfScope(q, state, finAccess, meUserId)) {
        ids.add(q.customerId);
      }
    }
    return ids;
  }, [manageableCustomerIds, finAccess, meUserId, state, state?.crm?.opportunities, state?.orders, state?.market?.quotations]);
  const hasSameCurrencyFundingOrder = (customerId: string, currency?: string) =>
    Boolean(currency && (state?.orders ?? []).some(o => o.customerId === customerId && o.currency === currency && isFundingOrderWritable(o)));
  const openFunding=(source:MistReceipt,assignment?:OrderFundingAssignment,release=false)=>{
    captureDialogRevision('funding');
    const order=state?.orders.find(o=>o.id===(assignment?.orderId||sourceOrderId)&&o.currency===source.currency&&(o.id===assignment?.orderId||isFundingOrderWritable(o)));
    const assigned=fundingRows.filter(row=>row.receiptId===source.id&&row.state==='active').reduce((sum,row)=>sum+(exactSignedMinor(row.amount)??0),0);
    const sourceMinor=exactSignedMinor(source.amount);
    const autoCustomers=activeCustomers(state,assignment?.customerId||order?.customerId).filter(c=>(!allowedCustomerIds||allowedCustomerIds.has(c.id))&&(!isRowScoped||hasSameCurrencyFundingOrder(c.id,source.currency)));
    const initialCustomerId=assignment?.customerId||order?.customerId||autoCustomers.find(c=>c.name.trim().toLocaleLowerCase()===source.payer.trim().toLocaleLowerCase())?.id||'';
    const initialOrderId=assignment?.orderId||order?.id||(isRowScoped&&initialCustomerId?(state?.orders??[]).find(o=>o.customerId===initialCustomerId&&o.currency===source.currency&&isFundingOrderWritable(o))?.id||'':'');
    const nextFunding={customerId:initialCustomerId,orderId:initialOrderId,amount:String(assignment?.amount??(sourceMinor===null?0:Math.max(0,(sourceMinor-assigned)/100))),note:''};
    setFunding(nextFunding);
    setFundingInitialSnapshot(stableJson(nextFunding));
    fundingUnsaved.restore();
    setFundingDialog({receiptId:source.id,id:assignment?.id,release});setFailure('');
  };
  const closeFundingDialog = () => {
    if (!inFlight) fundingUnsaved.guard(() => { clearDialogRevision('funding'); setFundingDialog(null); setFundingInitialSnapshot(null); setFailure(''); });
  };
  const fundingReceipt=fundingDialog?.receiptId?stateMaps.receiptById.get(fundingDialog.receiptId):undefined;
  const confirm = () => { if (!canFund||!receipt || !invoice || !isRecognizedMistInvoice(invoice) || receipt.remaining <= 0||allocationAmount===null||needsPayerBasis&&!payerBasis.trim()) return; const amount=allocationAmount;void execute({ type: 'finance.reconcile', payload: { receiptId: receipt.id, invoiceId: invoice.id,...(exactSignedMinor(amount)!==exactSignedMinor(Math.min(receipt.remaining,invoice.open))?{amount}:{}),...(needsPayerBasis?{payerBasis:payerBasis.trim()}:{}) } }, () => { toast('核销记录已保存'); if(amount<receipt.remaining)return;if(sourceInvoiceId){setSel('');return;}const next = pendingReceipts.find(item => item.id !== receipt.id); if (next) setSel(next.id); }); };
  const openReversal=(kind:'allocation'|'payment',id:string,title:string)=>{captureDialogRevision('reversal');setReversal({kind,id,title});setReversalReason('');reversalUnsaved.restore();setFailure('');};
  const closeReversalDialog = () => {
    if (!inFlight) reversalUnsaved.guard(() => { clearDialogRevision('reversal'); setReversal(null); setReversalReason(''); setFailure(''); });
  };
  const submitReversal=()=>{if(!reversal)return;const reason=reversalReason.trim();if(!reason){setFailure('请填写冲回原因。');return;}
    const command:MistCommand=reversal.kind==='allocation'?{type:'finance.allocation.reverse',payload:{allocationId:reversal.id,reason}}:{type:'finance.payment.reverse',payload:{paymentId:reversal.id,reason}};
    void execute(command,()=>{setReversal(null);setReversalReason('');toast(reversal.kind==='allocation'?'核销已冲回':'付款凭证已冲回');},{ dirty: reversalDirty, release: reversalUnsaved.release, restore: reversalUnsaved.restore },'reversal');};
  const syncedFinanceRouteIdRef = React.useRef<string | undefined>(undefined);
  const syncFinanceRouteId = (nextId?: string) => {
    const { view, id: _id, ...target } = route;
    syncedFinanceRouteIdRef.current = nextId;
    routed.current = scope + ':' + (nextId || '') + ':' + (route.section || '') + ':' + (route.customerId || '');
    go(view, nextId, Object.keys(target).length ? target : undefined, { keepScroll: true });
  };
  const parentRegisterGuard = React.useContext(PageNavigationGuardContext);
  const childGuardsRef = React.useRef<PageNavigationGuard[]>([]);
  const registerChildGuard = React.useCallback((guard: PageNavigationGuard) => {
    childGuardsRef.current.push(guard);
    const unregisterParent = parentRegisterGuard?.(guard);
    return () => {
      childGuardsRef.current = childGuardsRef.current.filter(g => g !== guard);
      unregisterParent?.();
    };
  }, [parentRegisterGuard]);
  const guardAreaLeave = React.useCallback((proceed: () => void) => {
    const runChildGuards = () => {
      runPageNavigationGuards(childGuardsRef.current, proceed, () => {
        reversalUnsaved.restore();
        fundingUnsaved.restore();
        importUnsaved.restore();
        paymentUnsaved.restore();
        receiptUnsaved.restore();
      });
    };
    receiptUnsaved.guard(() =>
      paymentUnsaved.guard(() =>
        importUnsaved.guard(() =>
          fundingUnsaved.guard(() =>
            reversalUnsaved.guard(runChildGuards),
          ),
        ),
      ),
    );
  }, [receiptUnsaved, paymentUnsaved, importUnsaved, fundingUnsaved, reversalUnsaved]);
  const openArea=(next:FinanceArea,section:string=next)=>{guardAreaLeave(()=>{setArea(next);setInvoiceId(null);if(next==='receivables')setTab('inv');go('payment-vouchers',undefined,{section});});};
  const openReceipt=(id:string)=>{guardAreaLeave(()=>{setArea('receivables');setTab('recv');setSel(id);go('payment-vouchers',id);});};
  const currencies=stateMaps.currencies;
  const displayCurrency=previewInvoice?.currency||receipt?.currency||(currencies.includes('USD')?'USD':currencies[0])||'USD';
  const monthAllocations=React.useMemo(()=>allocations.filter(item=>{const raw=item.createdAt;const normalized=/^\d{2}\/\d{2}$/.test(raw)?`${today.slice(0,4)}-${raw.replace('/','-')}`:raw;const day=safeBusinessDate(normalized);return isCalendarDay(day)&&day.slice(0,7)===currentYearMonth;}),[allocations,today,currentYearMonth]);
  // The overdue card follows the same scope as the list (e.g. only fabric orders when opened from the fabric order card).
  const overdueInvoices=React.useMemo(()=>(hasInvoiceFilter?visibleInvoices:invoices).filter(item=>isOverdueMistInvoice(item,today)),[hasInvoiceFilter,visibleInvoices,invoices,today]);
  const { pendingAmount, otherPending, otherMonthAllocations, otherOverdue } = React.useMemo(()=>({
    pendingAmount: cashTotal(pendingReceipts.filter(item=>item.currency===displayCurrency).map(item=>item.remaining)),
    otherPending: currencies.filter(currency=>currency!==displayCurrency).map(currency=>`${fmt(cashTotal(pendingReceipts.filter(item=>item.currency===currency).map(item=>item.remaining)),2)} ${currency}`).join(' · '),
    otherMonthAllocations: currencies.filter(currency=>currency!==displayCurrency).map(currency=>({currency,total:cashTotal(monthAllocations.filter(item=>item.currency===currency).map(item=>item.amount))})).filter(item=>item.total>0).map(item=>`${fmt(item.total,2)} ${item.currency}`).join(' · '),
    otherOverdue: currencies.filter(currency=>currency!==displayCurrency).map(currency=>({currency,total:cashTotal(overdueInvoices.filter(item=>item.currency===currency).map(item=>item.open))})).filter(item=>item.total>0).map(item=>`${fmt(item.total,2)} ${item.currency}`).join(' · '),
  }),[pendingReceipts,monthAllocations,overdueInvoices,displayCurrency,currencies]);
  const resolvePending=async()=>{if(working||saving||loading||operation.current)return;const bound=scope,boundWsScope=activeWorkspaceScopeRef.current,boundEpoch=scopeEpochRef.current,original=pending,token={};operation.current=token;setWorking(true);setFailure('');try{const receipt=await recover();if(scopeEpochRef.current!==boundEpoch||activeWorkspaceScopeRef.current!==boundWsScope)return;if(receipt&&alive.current&&activeScope.current===bound&&routeScope.isCurrent()){const cmdType=original?.command?.type;if(cmdType==='finance.importReceipts'){importUnsaved.release();clearDialogRevision('import');setImportRows([]);setImportAccount('');setConfirmImportEmptyRefDup(false);receiptUnsaved.release();clearDialogRevision('receipt');setReceiptOpen(false);setReceiptInitialSnapshot(null);setConfirmManualEmptyRefDup(false);setManualReceipt(value=>({...value,payer:'',amount:'',ref:''}));}if(cmdType==='finance.payment.save'){paymentUnsaved.release();clearDialogRevision('payment');setPaymentOpen(false);setPaymentInitialSnapshot(null);setPayment(value=>({...value,payee:'',amount:'',ref:''}));}if(cmdType==='funding.assign'||cmdType==='funding.release'){fundingUnsaved.release();clearDialogRevision('funding');setFundingDialog(null);setFundingInitialSnapshot(null);}if(cmdType==='finance.allocation.reverse'||cmdType==='finance.payment.reverse'){reversalUnsaved.release();clearDialogRevision('reversal');setReversal(null);setReversalReason('');}if(cmdType==='finance.acceptSuggestions'){clearDialogRevision('suggest');setSuggestConfirm(false);}if(cmdType==='finance.reconcile'){clearDialogRevision('multi');setMultiReceiptId(null);}if(cmdType==='finance.domesticInvoice.issue'){clearDialogRevision('domestic');setDomesticInvoiceOpen(false);}if(cmdType==='finance.receivable.confirm'){clearDialogRevision('previewInvoice');setInvoiceId(null);if(route.id||syncedFinanceRouteIdRef.current)syncFinanceRouteId(undefined);}toast('原操作结果已核对');}}catch(error){if(alive.current&&scopeEpochRef.current===boundEpoch&&activeWorkspaceScopeRef.current===boundWsScope&&activeScope.current===bound&&routeScope.isCurrent()){if(error instanceof Error)setServerFailure(error.message);else setFailure('原请求核对失败');}}finally{if(operation.current===token)operation.current=null;if(alive.current&&scopeEpochRef.current===boundEpoch&&activeScope.current===bound)setWorking(false);}};
  const columns: Column<MistReceipt>[] = [
    { key: 'd', header: '到账', width: '96px', render: item => <b className="mist-cell-strong">{item.date}</b> },
    { key: 'p', header: '付款方 / 附言', width: 'minmax(180px,2fr)', render: item => <><div className="mist-obj-name" style={{ fontSize: 13.5 }}>{displayReceiptPayer(item)}</div><span className="mist-cell-sub"><Mono>{maskReceiptRef(item)}</Mono></span></> },
    { key: 'a', header: '金额', width: '120px', align: 'right', sortValue: RECEIPT_SORT_COLUMNS[0].sortValue, render: item => <><b className="mist-cell-strong mist-num">{fmt(item.amount, 2)}</b><span className="mist-cell-sub">{item.currency}{uiText(" · 余 ")}{fmt(item.remaining, 2)}</span></> },
    { key: 's', header: '状态', width: '124px', render: item => {const display=stateMaps.receiptDisplayById.get(item.id)??financeReceiptDisplay(item,fundingRows,allocations);return <Pill tone={display.tone}>{uiText(display.label)}</Pill>;} },
  ];
  const downloadReceiptTemplate = () => {
    downloadMistCsv('银行流水导入模板.csv', ['日期', '付款方', '金额', '币种', '附言'].map(uiText), [[businessToday(), '示例客户有限公司', '5040.00', 'USD', 'TT-DEP-2026-001']]);
    toast('已下载银行流水 CSV 模板（日期,付款方,金额,币种,附言）');
  };
  const exportRows = () => {
    const date = businessToday();
    if (tab === 'pay') downloadMistCsv(`${uiText('付款凭证')}-${date}.csv`, ['凭证', '日期', '收款方', '金额', '币种', '附言'].map(uiText), filteredPayments.map(item => [item.code, item.date, paymentPayeeText(item), item.amount, item.currency, maskPaymentRef(item)]));
    else if (tab === 'inv') downloadMistCsv(`发票台账-${date}.csv`, ['发票', '订单', '客户', '金额', '未收余额', '币种', '到期日', '状态'].map(uiText), sortedInvoices.map(item => [item.code, item.order, displayCustomer(item.customer), item.amount, isPendingFinanceMistInvoice(item)?uiText('待财务确认'):item.open, item.currency, item.due, uiText(isPendingFinanceMistInvoice(item)?'待财务确认':isActiveMistInvoice(item)?'有效':'已作废')]));
    else {
      const visibleReceiptIds = (receiptNeedle || receiptScope !== 'all') ? new Set(sortedReceipts.map(item => item.id)) : null;
      const exportAllocations = visibleReceiptIds ? allocations.filter(item => visibleReceiptIds.has(item.receiptId)) : allocations;
      downloadMistCsv(`${uiText('核销明细')}-${date}.csv`, ['到账流水', '发票', '核销金额', '币种', '时间', '操作人'].map(uiText), exportAllocations.map(item => [stateMaps.receiptById.get(item.receiptId)?.code ?? stateMaps.partialReceiptCodeById.get(item.receiptId) ?? item.receiptId, stateMaps.invoiceById.get(item.invoiceId)?.code ?? item.invoiceId, item.amount, item.currency, item.createdAt, item.actor]));
    }
    toast('已导出当前台账');
  };
  if(!state)return <MistPage><PageHeader eyebrow={uiText('财务与成本 · 财务')} title={uiText('财务管理')} actions={<Button disabled={loading||working||saving} onClick={()=>void refresh()}>{uiText('刷新')}</Button>}/>{pending&&!saving&&<Banner variant="notice" tone="warn" title={uiText('上一次操作结果待核对')} actions={<Button disabled={working||saving||loading} onClick={()=>void resolvePending()}>{uiText('核对原操作结果')}</Button>}>{uiText('核对原请求后再继续操作。')}</Banner>}{error&&<FailureNotice title={uiText('财务数据读取失败')} detail={error} retry={()=>void refresh()} retryLabel="重试"/>}<EmptyState title={uiText(loading?'正在读取财务数据':'财务数据未读取')} compact/></MistPage>;
  if(area==='records'&&route.detail==='full'&&route.id)return <PageNavigationGuardContext.Provider value={registerChildGuard}><FinanceRecords onReceipt={openReceipt}/></PageNavigationGuardContext.Provider>;
  return <MistPage>
    <PageHeader eyebrow={uiText("财务与成本 · 财务")} title={uiText("财务管理")}
      actions={<>{(area==='receivables'||area==='records')&&<>{canCompanyVoucher&&<Button variant="primary" disabled={busy} data-ai-guide="finance.register-receipt" data-ai-guide-label={uiText("登记到账")} data-ai-sensitive="false" onClick={openReceiptDrawer}>{uiText("登记到账")}</Button>}{area==='receivables'&&canInvoice&&domesticOrders.length>0&&<Button disabled={busy} data-ai-guide="finance.domestic-invoice" data-ai-guide-label={uiText("开具国内发票")} data-ai-sensitive="false" onClick={()=>{captureDialogRevision('domestic');setFailure('');setDomesticInvoiceOpen(true);}}>{uiText("开具国内发票")}</Button>}{canCompanyVoucher&&<Button icon={Upload} disabled={busy} data-ai-guide="finance.import-bank" data-ai-guide-label={uiText("导入流水")} onClick={()=>fileInput.current?.click()}>{uiText("导入流水")}</Button>}{canCompanyVoucher&&<Button icon={Banknote} disabled={busy} data-ai-guide="finance.register-payment" data-ai-guide-label={uiText("登记付款")} data-ai-sensitive="false" onClick={openPaymentDrawer}>{uiText("登记付款")}</Button>}{area==='receivables'&&<Button icon={Download} onClick={exportRows}>{uiText("导出")}</Button>}</>}{canSeeAccounts&&session.hasPermission('vouchers:read' as never)&&<Button variant="quiet" icon={Download} data-ai-guide="finance.voucher-export" data-ai-guide-label={uiText("凭证导出")} data-ai-sensitive="false" onClick={()=>{guardAreaLeave(()=>{setArea('accounts');go('payment-vouchers','vouchers',{section:'accounts'});});}}>{uiText("凭证导出")}</Button>}<Button disabled={busy} onClick={()=>void refresh()}>{uiText("刷新")}</Button></>} />
    <AccessHiddenNotice keys={['receivables','receipts','payments','payables','funding']} />
    <FinanceEntrances state={state} area={area} onChange={openArea} accounts={canSeeAccounts}/>
    {sourceInvoiceId&&<Banner variant={sourceInvoice?'status':'notice'} tone={sourceInvoice?'neutral':'bad'} title={sourceInvoice?sourceInvoice.code:uiText('来源发票不可用')} actions={sourceInvoice&&canOpenInvoices?<Button data-ai-sensitive="false" onClick={()=>go('invoices',sourceInvoice.id)}>{uiText('返回发票')}</Button>:undefined}>{sourceInvoice?ui`${displayCustomer(sourceInvoice.customer)} · ${isPendingFinanceMistInvoice(sourceInvoice)?uiText('待财务确认'):`${fmt(sourceInvoice.open,2)} ${sourceInvoice.currency}`}`:undefined}</Banner>}
    <input ref={fileInput} hidden type="file" accept=".csv,text/csv" aria-label={uiText("银行流水文件")} disabled={!canCompanyVoucher||busy} onChange={async event => { const input=event.target,file=input.files?.[0];if(!file||busy||!canCompanyVoucher)return;const bound=scope,sequence=++fileSequence.current;setWorking(true);setFailure('');try{const rows=parseMistReceiptCsv(await fileText(file));if(alive.current&&activeScope.current===bound&&fileSequence.current===sequence&&routeScope.isCurrent()){captureDialogRevision('import');setImportRows(rows);setFileName(file.name);}}catch(problem){if(alive.current&&activeScope.current===bound&&fileSequence.current===sequence&&routeScope.isCurrent()){if(problem instanceof Error)setServerFailure(problem.message);else setFailure('文件读取失败');}}finally{input.value='';if(alive.current&&activeScope.current===bound&&fileSequence.current===sequence)setWorking(false);} }} />
    {sourceOrder&&deposit&&<Banner variant="status" tone="neutral" title={ui`来源订单 ${sourceOrder.code}`} actions={canOpenOrders?<Button data-ai-sensitive="false" onClick={()=>go('orders/detail',sourceOrder.id)}>{uiText("返回来源订单")}</Button>:undefined}>{deposit.required===null?uiText('合同付款方式或定金比例尚未明确，不能判定定金已满足。'):deposit.status==='not_required'?uiText('当前合同付款方式不适用T/T定金门槛。'):ui`合同定金要求 ${fmt(deposit.required,2)} ${sourceOrder.currency} · 已核实归属 ${fmt(deposit.received,2)} ${sourceOrder.currency}`}</Banner>}
    {unknownTarget&&<Banner variant="notice" tone="warn" title={uiText("未找到目标票据或流水")} actions={<Button data-ai-sensitive="false" onClick={()=>go('payment-vouchers')}>{uiText("返回财务台账")}</Button>}>{uiText("请从本公司重新选择，未自动切换到其他流水。")}</Banner>}
    {pending&&!saving&&<Banner variant="notice" tone="warn" title={uiText("上一次操作结果待核对")} actions={<Button disabled={working||saving} onClick={()=>void resolvePending()}>{uiText("核对原操作结果")}</Button>}>{uiText("核对原请求后再继续操作。")}</Banner>}
    {hasInvoiceFilter&&tab==='inv'&&<Banner variant="status" tone="neutral" title={uiText(overdueScope?'当前仅显示对应范围的逾期未结发票':'当前仅显示对应范围的未结发票')} actions={<Button data-ai-sensitive="false" onClick={()=>go('payment-vouchers')}>{uiText("查看全部发票")}</Button>}/>}
    {area==='receivables'?<>
    <SummaryBar items={[
      { label: '待核销到账', value: state?.partialReceipts?.length ? uiText('部分可见') : fmt(pendingAmount, 2), unit: state?.partialReceipts?.length ? undefined : displayCurrency, hint: state?.partialReceipts?.length ? '部分到账余额不可见' : otherPending || `${pendingReceipts.length} 笔流水` },
      { label: '本月已核销', value: fmt(cashTotal(monthAllocations.filter(item => item.currency === displayCurrency).map(item=>item.amount)),2), unit: displayCurrency, hint: [ui`${monthAllocations.length} 条本月核销记录`, otherMonthAllocations].filter(Boolean).join(' · ') },
      { label: '未认领', value: state?.partialReceipts?.length ? uiText('部分可见') : unclaimedCount, unit: state?.partialReceipts?.length ? undefined : '笔', hint: state?.partialReceipts?.length ? '部分到账余额不可见' : unclaimedCount?'待关联客户或核销发票':'暂无待认领流水', hintTone: unclaimedCount?'bad':undefined },
      { label: '逾期应收', value: fmt(cashTotal(overdueInvoices.filter(item=>item.currency===displayCurrency).map(item=>item.open)),2), unit: displayCurrency, hint: [orderType==='fabric'?'面料订单 · 按发票余额':orderType==='garment'?'成衣订单 · 按发票余额':route.customerId?'当前客户 · 按发票余额':'按发票余额统计', otherOverdue].filter(Boolean).join(' · '), hintTone: 'warn' }]} />
    {suggestions.length > 0 && <div className="mist-section"><Banner tone="ai" icon={Sparkles} title={ui`小竹匹配了 ${suggestions.length} 笔到账`} actions={<><XiaozhuLink question={`核对这 ${suggestions.length} 笔到账匹配建议，说明依据和需要人工确认的地方。`}/>{canFund&&<Button size="sm" variant="ai" disabled={busy} onClick={() => { setFailure(''); captureDialogRevision('suggest'); setSuggestConfirm(true); }}>{uiText("核对并采纳")}</Button>}</>} /></div>}
    {state&&<FinanceDevBilling state={state} canInvoice={session.hasPermission(MIST_FINANCE_SCOPES.invoice)} isInvoiceWritable={isFinanceInvoiceWritable} busy={busy} execute={(command, success) => execute(command, success).then(() => undefined)} />}
    <Tabs<'recv' | 'pay' | 'inv'> value={tab} onChange={next => { setTab(next); setPage(1); if (route.id) syncFinanceRouteId(undefined); }} options={[{ value: 'recv', label: '收款核销', count: pendingReceipts.length }, { value: 'pay', label: '付款凭证', count: payments.length }, { value: 'inv', label: '发票', count: visibleInvoices.length }]} />
    {tab === 'pay' ? <Card><div className="mist-card-body" style={{ paddingBottom: 0 }}><SearchField value={paymentQuery} onChange={setPaymentQuery} placeholder={uiText('搜索凭证号、收款方、附言或币种')} /></div><DataTable density={density} ariaLabel={uiText("付款凭证")} loading={loading} rows={pagedPayments} rowKey={item => item.id} empty={payments.length ? <EmptyState compact title={uiText("没有匹配的付款凭证")} action={<Button onClick={() => setPaymentQuery('')}>{uiText("清空搜索")}</Button>} /> : <EmptyState icon={Landmark} title={uiText("还没有付款凭证")} action={canCompanyVoucher?<Button disabled={busy} onClick={openPaymentDrawer}>{uiText("登记付款")}</Button>:undefined} />} footer={paymentPages > 1 ? <Pagination page={currentPaymentPage} pages={paymentPages} onChange={setPage} /> : undefined} columns={[
      { key: 'code', header: '凭证', render: item => <span className="mist-row" style={{ gap: 6 }}><Mono>{item.code}</Mono>{stateMaps.payablePaymentByPaymentId.has(item.id) && <Pill tone="accent" plain>{uiText('供应商应付')}</Pill>}</span> }, { key: 'date', header: '日期', render: item => item.date }, { key: 'payee', header: '收款方', preserveCell: true, render: item => paymentPayeeText(item) },
      { key: 'amount', header: '金额', align: 'right', render: item => <span className="mist-num">{fmt(item.amount, 2)} {item.currency}</span> }, { key: 'ref', header: '附言', preserveCell: true, render: item => maskPaymentRef(item) },
      { key: 'reverse', header: '冲回', width: '140px', render: item => {const blocked=state?mistPaymentReverseBlock(state,item):null;const sp=stateMaps.payablePaymentByPaymentId.get(item.id);if(item.reversalOf)return <Pill tone="neutral">{uiText("反向凭证")}</Pill>;if(stateMaps.reversedPaymentIds.has(item.id))return <Pill tone="warn">{uiText("已冲回")}</Pill>;return blocked?sp?<Button size="sm" variant="quiet" data-ai-sensitive="false" onClick={()=>{guardAreaLeave(()=>{setArea('payables');go('payment-vouchers',sp.id,{section:'payables'});});}}>{uiText('应付页冲回')}</Button>:<span className="mist-note">{uiText(item.amount>0?'应付页冲回':'—')}</span>:!canVoucher?null:<Button size="sm" disabled={busy} onClick={()=>openReversal('payment',item.id,`${item.code} · ${fmt(item.amount,2)} ${item.currency} · ${paymentPayeeText(item)}`)}>{uiText("冲回")}</Button>;} },
    ]} /></Card> : tab === 'inv' ? <Card><div className="mist-card-body" style={{ paddingBottom: 0 }}><SearchField value={invoiceQuery} onChange={setInvoiceQuery} placeholder={uiText('搜索发票号、外部发票号、客户或订单')} /></div><DataTable density={density} ariaLabel={uiText("发票")} loading={loading} rows={pagedInvoices} rowKey={item => item.id} sort={invoiceSort} onSortChange={next => { setInvoiceSort(next); setPage(1); }} sortRowsExternally onRowClick={item => { setFailure(''); captureDialogRevision('previewInvoice'); setInvoiceId(item.id); syncFinanceRouteId(item.id); }} empty={visibleInvoices.length ? <EmptyState compact title={uiText("没有匹配的发票")} action={<Button onClick={() => setInvoiceQuery('')}>{uiText("清空搜索")}</Button>} /> : <EmptyState compact title={uiText("还没有发票")} description={uiText(hasInvoiceFilter ? '当前筛选范围内暂无应收发票' : '签发出口 CI 或开具国内发票后显示')} action={hasInvoiceFilter ? <Button onClick={() => go('payment-vouchers')}>{uiText('查看全部发票')}</Button> : canInvoice && domesticOrders.length > 0 ? <Button disabled={busy} onClick={() => { captureDialogRevision('domestic'); setFailure(''); setDomesticInvoiceOpen(true); }}>{uiText('开具国内发票')}</Button> : session.hasPermission('shipments:read') && (session.canAccessView ? session.canAccessView(View.Shipments) : true) ? <Button onClick={() => go('shipments')}>{uiText('前往货运管理')}</Button> : undefined} />} footer={invoicePages > 1 ? <Pagination page={currentInvoicePage} pages={invoicePages} onChange={setPage} /> : undefined} columns={[
      { key: 'id', header: '发票', width: 'minmax(180px,2fr)', render: (item: MistInvoice) => <ObjectInvoice item={item} maskText={maskFinanceText} /> },
      { key: 'customer', header: '客户', width: '1fr', preserveCell: true, render: item => displayCustomer(item.customer) },
      { key: 'amount', header: '票面金额', width: '120px', align: 'right', sortValue: INVOICE_SORT_COLUMNS[0].sortValue, render: item => <span className="mist-num">{fmt(item.amount, 2)} {item.currency}</span> },
      { key: 'open', header: '未收余额', width: '120px', align: 'right', sortValue: INVOICE_SORT_COLUMNS[1].sortValue, render: item => isPendingFinanceMistInvoice(item)?uiText('待财务确认'):<span className="mist-num">{fmt(item.open, 2)} {item.currency}</span> },
      { key: 'due', header: '到期日', width: '110px', render: item => item.due || uiText('见付款条款') },
    ]} /></Card> : <div className="mist-detail mist-finance-split" data-layout="main-rail">
      <Card><div className="mist-card-body mist-row" style={{ paddingBottom: 0, flexWrap: 'wrap', gap: 8 }}><SearchField value={receiptQuery} onChange={setReceiptQuery} placeholder={uiText('搜索流水号、付款方、附言或币种')} style={{ flex: '1 1 180px' }} /><Segmented<'all' | 'pending'> ariaLabel={uiText('到账范围')} value={receiptScope} onChange={next => { setReceiptScope(next); setPage(1); }} options={[{ value: 'all', label: '全部' }, { value: 'pending', label: `只看待核销 · ${pendingReceipts.length}` }]} /></div><DataTable density={density} ariaLabel={uiText("到账流水")} loading={loading} rows={pagedReceipts} rowKey={item => item.id} columns={columns} sort={receiptSort} onSortChange={next => { setReceiptSort(next); setPage(1); }} sortRowsExternally selectedKey={receipt?.id} onRowClick={item => { setSel(item.id); syncFinanceRouteId(item.id); }} empty={receipts.length ? <EmptyState compact title={uiText("没有匹配的到账流水")} action={<Button onClick={() => { setReceiptQuery(''); setReceiptScope('all'); }}>{uiText("查看全部")}</Button>} /> : <EmptyState title={uiText(state?.partialReceipts?.length ? '没有完整可见的银行流水' : '还没有银行流水')} action={canCompanyVoucher ? <div className="mist-row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}><Button variant="primary" disabled={busy} onClick={openReceiptDrawer}>{uiText("登记到账")}</Button><Button disabled={busy} onClick={() => fileInput.current?.click()}>{uiText("导入流水")}</Button><Button variant="quiet" onClick={downloadReceiptTemplate}>{uiText("下载流水模板")}</Button></div> : undefined} />} footer={<div className="mist-row" style={{ width: '100%', gap: 8 }}><span>{receiptNeedle || receiptScope !== 'all' ? ui`${filteredReceipts.length} / ${receipts.length} 笔流水` : state?.partialReceipts?.length ? ui`完整可见 ${receipts.length} 笔` : ui`${receipts.length} 笔流水`}</span>{receiptPages > 1 ? <Pagination page={currentReceiptPage} pages={receiptPages} onChange={setPage} /> : <span className="mist-spacer" />}{canCompanyVoucher && <Button size="sm" variant="quiet" icon={Download} onClick={downloadReceiptTemplate}>{uiText("下载流水模板")}</Button>}</div>} />{(state?.partialReceipts?.length ?? 0)>0 && <div className="mist-card-body mist-col" role="list" aria-label={uiText("部分可见到账")}><b>{uiText("部分可见到账")}</b>{state!.partialReceipts!.map(item=><div className="mist-row" role="listitem" key={item.id}><Mono>{item.code}</Mono><span>{item.date} · {displayReceiptPayer(item)}</span><span className="mist-spacer"/><span>{uiText("本范围已核销")} {fmt(item.visibleAllocatedAmount,2)} {item.currency}</span>{item.hiddenCount>0 && <span>{uiText('另含其他范围业务')}</span>}</div>)}</div>}</Card>
      <div ref={reconcileCardRef}><Card><CardHeader title={uiText(canFund ? "核销到发票" : "到账与核销明细")} sub={receipt && <Mono>{receipt.code}</Mono>} tools={receiptDisplay && <Pill tone={receiptDisplay.tone}>{uiText(receiptDisplay.label)}</Pill>} />
        {receipt ? <><div className="mist-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Facts items={[
            { label: '待核销金额', value: <span className="mist-num">{fmt(receipt.remaining, 2)} {receipt.currency}</span> },
            { label: '付款方', value: displayReceiptPayer(receipt) },
            ...(isForeignReceipt && canSeeAccounts ? [
              { label: '入账账户', value: receiptAccount ? `${receiptAccount.code} · ${receiptAccount.name}` : uiText('未归属') },
              { label: '未结汇余额', value: <span className="mist-num">{fmt(receiptUnsettledMinor / 100, 2)} {receipt.currency}</span> },
            ] : []),
          ]} />
          {isForeignReceipt && receiptUnsettledMinor > 0 && canCompanyVoucher && canSeeAccounts && <div className="mist-row mist-module-actions">
            <Button size="sm" disabled={busy || !receiptAccount || !!receiptAccount.closed || !cnyTargetAccount} title={uiText(!receiptAccount || receiptAccount.closed ? '请先为该笔外币到账归属有效的外币银行账户' : !cnyTargetAccount ? '请先在账户与余额中登记人民币银行账户' : undefined)} onClick={() => {
              if (!state || !receiptAccount || !cnyTargetAccount) return;
              setFailure('');
              const base = newFxDraft('settlement', state);
              const amountText = (receiptUnsettledMinor / 100).toFixed(2);
              setFxSettle({
                draft: { ...base, date: base.date < receipt.date ? receipt.date : base.date, fromAccountId: receiptAccount.id, toAccountId: cnyTargetAccount.id, currency: receiptAccount.currency, localCurrency: cnyTargetAccount.currency, amount: amountText },
                links: { [receipt.id]: amountText },
              });
            }}>{uiText('结汇入人民币户')}</Button>
          </div>}
          <div className="mist-col"><div className="mist-row" style={{ flexWrap: 'wrap', gap: 8 }}><span className="mist-eyebrow">{uiText("订单定金与客户余额")}</span><span className="mist-spacer" />{canFund&&<Button size="sm" disabled={busy||!canFund} onClick={()=>openFunding(receipt)}>{uiText("关联订单定金 / 客户余额")}</Button>}</div>
            {canFund&&state&&(stateMaps.advancesByReceipt.get(receipt.id)??[]).map(b=>{const canApplyAdvance=!isRowScoped||(Boolean(b.orderId)&&isOrderWritableInScope(stateMaps.orderById.get(b.orderId!),state,finAccess,meUserId));return <div className="mist-row mist-module-actions" key={'adv'+b.assignmentId}><span>{ui`预收余额 ${fmt(b.remaining,2)} ${b.currency} · ${stateMaps.orderById.get(b.orderId!)?.code||''}`}</span>{canApplyAdvance&&<Button size="sm" disabled={busy} data-ai-sensitive="true" onClick={()=>void execute({type:'finance.advance.apply',payload:{assignmentId:b.assignmentId}},result=>toast(ui`已核销 ${Number(result.applied??0)} 张发票`))}>{uiText('冲抵发票')}</Button>}</div>;})}
            {(stateMaps.fundingByReceipt.get(receipt.id)??EMPTY_FUNDING).map(row=>{const canEditFunding=!isRowScoped||(Boolean(row.orderId)&&isOrderWritableInScope(stateMaps.orderById.get(row.orderId!),state,finAccess,meUserId));return <div className="mist-col" key={row.id}><b>{row.orderId?(stateMaps.orderById.get(row.orderId)?.code||uiText('来源订单')):ui`${displayCustomer(stateMaps.customerById.get(row.customerId)?.name)} · 客户款归属`}</b><span className="mist-note">{uiText("归属登记 ")}{fmt(row.amount,2)} {row.currency} · {uiText(row.state==='active'?'已登记归属':'已释放')} · {row.note}</span><div className="mist-row mist-module-actions">{row.orderId&&canOpenOrders&&<Button size="sm" data-ai-sensitive="false" onClick={()=>go('orders/detail',row.orderId!)}>{uiText("打开订单")}</Button>}{row.state==='active'&&canFund&&canEditFunding&&<><Button size="sm" disabled={busy} onClick={()=>openFunding(receipt,row)}>{uiText("调整归属")}</Button><Button size="sm" disabled={busy} onClick={()=>openFunding(receipt,row,true)}>{uiText("释放归属")}</Button></>}</div></div>;})}
          </div>
          <div className="mist-row"><span className="mist-eyebrow">{uiText("候选发票")}</span><span className="mist-spacer"/>{canFund&&receipt.remaining>0&&<Button size="sm" disabled={busy} data-ai-sensitive="false" onClick={()=>{setFailure('');captureDialogRevision('multi');setMultiReceiptId(receipt.id);}}>{uiText('多张 / 跨币种核销')}</Button>}</div>
          {candidates.length > 0 && <SearchField value={candidateQuery} onChange={setCandidateQuery} placeholder={uiText('搜索发票号、外部发票号、客户或订单')} />}
          <div className="mist-choices" role="radiogroup" aria-label={uiText("选择待核销发票")} style={{ ['--mist-choice-cols' as string]: 1 }}>
            {shownCandidates.map(item => { const extRef = maskFinanceText(invoiceExternalRef(item)); return <button key={item.id} type="button" role="radio" aria-checked={pick === item.id} className="mist-choice" disabled={busy} onClick={() => setPick(item.id)}><b><Mono>{item.code}</Mono>{extRef && <Pill tone="neutral" plain><Mono>{extRef}</Mono></Pill>}{item.id === receipt.suggest && receipt.confidence != null && <Pill tone="ai" plain>{receipt.confidence}{uiText("% 匹配")}</Pill>}<span className="mist-radio" /></b><small>{displayCustomer(item.customer)} · {item.order}{uiText(" · 未收 ")}{fmt(item.open, 2)} {item.currency}</small></button>; })}
            {!candidates.length ? <EmptyState compact title={uiText("没有可核销发票")} /> : !shownCandidates.length ? <EmptyState compact title={uiText("没有匹配的候选发票")} /> : null}
          </div>
          {needsPayerBasis&&<Field label={uiText("付款方关系依据")} required><OptionInput ariaLabel="付款方关系依据" options={PAYER_RELATIONS} disabled={busy||!canFund} value={payerBasis} onChange={setPayerBasis}/></Field>}
          {invoice&&<Field label={uiText("本次核销金额")} required hint={ui`最多 ${fmt(maximumAllocation,2)} ${receipt.currency}`} error={allocationAmount===null?'金额须大于零、最多两位小数且不超过可分配余额':undefined}><TextInput aria-label={uiText("本次核销金额")} type="number" min="0.01" step="0.01" value={allocationInput} disabled={busy||!canFund} onChange={e=>setAllocationInput(e.target.value)}/></Field>}
          {invoice&&allocationAmount!==null&&(()=>{const rMinor=exactSignedMinor(receipt.remaining),iMinor=exactSignedMinor(invoice.open),aMinor=exactSignedMinor(allocationAmount);return <div className="mist-banner" data-tone="neutral"><Tile icon={Link2} size="sm"/><div><b>{uiText("本次分配 ")}{fmt(allocationAmount,2)} {receipt.currency}</b><p>{uiText("核销后流水未分配 ")}{rMinor!==null&&aMinor!==null?fmt((rMinor-aMinor)/100,2):'—'} {receipt.currency}{uiText(" · 发票未收 ")}{iMinor!==null&&aMinor!==null?fmt((iMinor-aMinor)/100,2):'—'} {invoice.currency}</p></div></div>;})()}
          <div className="mist-col"><span className="mist-eyebrow">{uiText("到账用途")}</span>{(stateMaps.allocationsByReceipt.get(receipt.id)??EMPTY_ALLOCATIONS).map(a=><div className="mist-row mist-module-actions" key={a.id}><Mono>{stateMaps.invoiceById.get(a.invoiceId)?.code||a.invoiceId}</Mono><span className="mist-num">{fmt(a.amount,2)} {a.currency}</span><Button size="sm" onClick={()=>{setFailure('');captureDialogRevision('previewInvoice');setInvoiceId(a.invoiceId);syncFinanceRouteId(a.invoiceId);}}>{uiText("查看核销票据")}</Button>{canFund&&isFinanceInvoiceWritable(stateMaps.invoiceById.get(a.invoiceId))&&<Button size="sm" disabled={busy} onClick={()=>openReversal('allocation',a.id,`${receipt.code} → ${stateMaps.invoiceById.get(a.invoiceId)?.code||a.invoiceId} · ${fmt(a.amount,2)} ${a.currency}`)}>{uiText("核销冲回")}</Button>}</div>)}
            {receiptFactoryUses.map(use=><div key={use.id} className="mist-row"><span>{uiText('工厂补偿')} · {use.claimCode} · {fmt(use.amount,2)} {use.currency}</span>{canOpenClaims && <Button size="sm" onClick={()=>go('claims',use.claimId)}>{uiText('查看索赔案件')}</Button>}</div>)}
            {(stateMaps.allocationsByReceipt.get(receipt.id)??EMPTY_ALLOCATIONS).length===0&&!receiptFactoryUses.length&&receipt.remaining>0&&<span className="mist-note">{uiText((stateMaps.fundingByReceipt.get(receipt.id)??EMPTY_FUNDING).some(row=>row.state==='active')?"已登记资金归属；待发票确认后可点击上方「冲抵发票」或选择候选发票核销":"尚未分配用途；选择上方候选发票即可直接核销")}</span>}
            {(stateMaps.reversalsByReceipt.get(receipt.id)??[]).map(r=><div className="mist-col" key={r.id}><div className="mist-row mist-module-actions"><Pill tone="neutral">{uiText("已冲回")}</Pill><Mono>{(r.invoiceId?stateMaps.invoiceById.get(r.invoiceId)?.code:undefined)||r.invoiceId}</Mono><span className="mist-num">{fmt(r.amount,2)} {r.currency}</span></div><span className="mist-note">{r.at} · {r.actor} · {r.reason}</span></div>)}
            </div>
        </div><CardFooter><span className="mist-spacer" />{canFund&&<Button variant="primary" iconRight={ArrowRight} loading={busy} disabled={busy||!canFund||!invoice || receipt.remaining <= 0||allocationAmount===null||needsPayerBasis&&!payerBasis.trim()} title={uiText(receipt.remaining <= 0 ? '该笔流水已全额核销' : !invoice ? '请先在上方选择一张待核销发票' : allocationAmount === null ? '请填写有效的本次核销金额' : needsPayerBasis && !payerBasis.trim() ? '请先填写付款方关系依据' : undefined)} data-ai-guide="finance.reconcile-confirm" data-ai-guide-label={uiText(receipt.remaining <= 0 ? '已核销' : '确认核销')} onClick={confirm}>{uiText(receipt.remaining <= 0 ? '已核销' : '确认核销')}</Button>}</CardFooter></> : <EmptyState compact title={uiText("请选择一笔到账流水")} />}
      </Card></div>
    </div>}
    </>:<PageNavigationGuardContext.Provider value={registerChildGuard}>{area==='records'?<FinanceRecords onReceipt={openReceipt}/>:area==='payables'?<FinancePayables/>:<FinanceAccounts/>}</PageNavigationGuardContext.Provider>}
    <Dialog open={!!fundingDialog} onClose={closeFundingDialog} title={uiText(fundingDialog?.release?'释放资金归属':'关联订单定金 / 客户余额')} description={fundingReceipt?ui`${fundingReceipt.code} · 原始到账 ${fmt(fundingReceipt.amount,2)} ${fundingReceipt.currency}`:''} footer={<><Button disabled={inFlight} onClick={closeFundingDialog}>{uiText("取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy||!canFund} onClick={()=>{
      if(!fundingDialog||!funding.note.trim())return setFailure('请填写资金归属或释放依据。');
      if(fundingDialog.release){void execute({type:'funding.release',payload:{id:fundingDialog.id!,note:funding.note}},()=>{setFundingDialog(null);setFundingInitialSnapshot(null);toast('资金归属已释放，原到账和核销事实保留');},{ dirty: fundingDirty, release: fundingUnsaved.release, restore: fundingUnsaved.restore },'funding');return;}
      const fundingAmount = parsePositiveMoney(funding.amount);
      if(!funding.customerId||fundingAmount===null)return setFailure('请选择归属客户并填写大于零、最多两位小数的归属金额。');
      if(isRowScoped&&!funding.orderId)return setFailure('请选择订单');
      void execute({type:'funding.assign',payload:{id:fundingDialog.id,receiptId:fundingDialog.receiptId,customerId:funding.customerId,orderId:funding.orderId||null,amount:fundingAmount,note:funding.note.trim()}},()=>{setFundingDialog(null);setFundingInitialSnapshot(null);toast('资金归属已保存，尚未核销发票');},{ dirty: fundingDirty, release: fundingUnsaved.release, restore: fundingUnsaved.restore },'funding');
    }}>{uiText(fundingDialog?.release ? "确认释放" : "保存资金归属")}</Button></>}>
      {fundingDialog&&<>{failure&&<Banner tone="bad" title={uiText("资金归属尚未保存")}>{renderFailure()}</Banner>}
      <fieldset className="mist-form-lock" disabled={busy}><FormGrid>{!fundingDialog.release&&<><Field label={uiText("归属客户")} required><Select aria-label={uiText("归属客户")} disabled={busy} value={funding.customerId} options={[{value:'',label:'请选择客户'},...activeCustomers(state,funding.customerId).filter(c=>c.id===funding.customerId||(canReadCustomers&&(!allowedCustomerIds||allowedCustomerIds.has(c.id))&&(!isRowScoped||hasSameCurrencyFundingOrder(c.id,fundingReceipt?.currency)))).map(c=>({value:c.id,label:displayCustomer(c.name),preserveLabel:true}))]} onChange={e=>{const nextCustomerId=e.target.value;const nextOrderId=isRowScoped&&nextCustomerId?(state?.orders??[]).find(o=>o.customerId===nextCustomerId&&o.currency===fundingReceipt?.currency&&isFundingOrderWritable(o))?.id||'':'';setFunding({...funding,customerId:nextCustomerId,orderId:nextOrderId});}}/></Field><Field label={uiText("归属订单")} required={isRowScoped}><Select aria-label={uiText("归属订单")} disabled={busy} value={funding.orderId} options={[{value:'',label:isRowScoped?'选择订单':'暂不归属订单 · 客户余额'},...(state?.orders??[]).filter(o=>o.customerId===funding.customerId&&o.currency===fundingReceipt?.currency&&(o.id===funding.orderId||isFundingOrderWritable(o))).map(o=>({value:o.id,label:o.code,preserveLabel:true}))]} onChange={e=>setFunding({...funding,orderId:e.target.value})}/></Field><Field label={uiText("归属金额")} required><TextInput aria-label={uiText("归属金额")} disabled={busy} type="number" min="0.01" step="0.01" value={funding.amount} onChange={e=>setFunding({...funding,amount:e.target.value})}/></Field></>}<Field label={uiText("资金归属依据")} required full><TextInput aria-label={uiText("资金归属依据")} disabled={busy} value={funding.note} onChange={e=>setFunding({...funding,note:e.target.value})}/></Field></FormGrid></fieldset></>}
    </Dialog>
    {fxSettle && state && <FxDialog state={state} draft={fxSettle.draft} initialLinks={fxSettle.links} onClose={() => { setFailure(''); setFxSettle(null); }} />}
    {multiReceipt&&<FinanceMultiAllocate key={multiReceipt.id} receipt={multiReceipt} invoices={customerInvoices.filter(i=>isFinanceInvoiceWritable(i))} state={state} busy={busy} inFlight={inFlight} canFund={canFund} failure={failure} onClearFailure={()=>setFailure('')} onClose={()=>{clearDialogRevision('multi');setMultiReceiptId(null);setFailure('');}} onSubmit={command=>execute(command,result=>{setMultiReceiptId(null);setFailure('');const applied=typeof result.applied==='number'&&Number.isFinite(result.applied)?result.applied:0;toast(ui`已核销 ${applied} 张发票`);},undefined,'multi')}/>}
    <Dialog open={suggestConfirm} onClose={()=>{if(!inFlight){clearDialogRevision('suggest');setSuggestConfirm(false);setFailure('');}}} title={uiText('采纳匹配建议')} width={720} footer={<><Button disabled={inFlight} onClick={()=>{clearDialogRevision('suggest');setSuggestConfirm(false);setFailure('');}}>{uiText('取消')}</Button><Button variant="primary" loading={inFlight} disabled={busy||!canFund||!suggestions.length} onClick={()=>void execute({ type: 'finance.acceptSuggestions', payload: { receiptIds: suggestions.map(item => item.id) } }, result => {setSuggestConfirm(false);const applied=typeof result.applied==='number'&&Number.isFinite(result.applied)?result.applied:0;toast(ui`已采纳 ${applied} 条核销建议`);},undefined,'suggest')}>{ui`核销 ${suggestions.length} 笔`}</Button></>}>
      <div className="mist-col">
        {failure && <Banner tone="bad" title={uiText('操作尚未完成')}>{renderFailure()}</Banner>}
        <DataTable ariaLabel={uiText('匹配建议')} rows={suggestions} rowKey={r=>r.id} density="comfy" columns={[{key:'r',header:'到账',render:r=><div className="mist-col" style={{gap:2}}><Mono>{r.code}</Mono><small className="mist-muted">{displayReceiptPayer(r)} · {r.date}</small></div>},{key:'i',header:'发票',render:r=>{const i=r.suggest?stateMaps.invoiceById.get(r.suggest):undefined;const extRef=i?maskFinanceText(invoiceExternalRef(i)):'';return <div className="mist-col" style={{gap:2}}><Mono>{i?.code||'—'}</Mono><small className="mist-muted">{[displayCustomer(i?.customer),extRef].filter(Boolean).join(' · ')}</small></div>;}},{key:'a',header:'核销金额',align:'right',render:r=>{const i=r.suggest?stateMaps.invoiceById.get(r.suggest):undefined;return i?<span className="mist-num">{fmt(Math.min(r.remaining,i.open),2)} {r.currency}</span>:<span className="mist-muted">{uiText('发票不可用')}</span>;}},{key:'c',header:'匹配度',align:'right',render:r=><span className="mist-num">{r.confidence != null ? `${r.confidence}%` : '—'}</span>}]}/>
      </div>
    </Dialog>
    <Dialog open={!!reversal} onClose={closeReversalDialog} title={uiText(reversal?.kind==='allocation'?'核销冲回':'付款冲回')} description={reversal?.title ? <span>{reversal.title}</span> : undefined} footer={<><Button disabled={inFlight} onClick={closeReversalDialog}>{uiText("取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy||!reversalReason.trim()||(reversal?.kind==='allocation'?!canFund:!canVoucher)} onClick={submitReversal}>{uiText("确认冲回")}</Button></>}>
      {failure&&<Banner tone="bad" title={uiText("尚未冲回")}>{renderFailure()}</Banner>}{reversal?.kind==='payment'&&<Banner title={uiText("仅冲回账务记录，不发起银行退款")} />}
      <fieldset className="mist-form-lock" disabled={busy}><FormGrid><Field label={uiText("冲回原因")} required full><TextInput aria-label={uiText("冲回原因")} disabled={busy} value={reversalReason} onChange={event=>setReversalReason(event.target.value)} placeholder={uiText("例如：核错发票、重复登记")}/></Field></FormGrid></fieldset>
    </Dialog>
    {(() => {
      const existingEmptyRefDupRows = importRows.filter(row => !row.ref && (state?.receipts ?? []).some(r => !r.ref && r.date === row.date && r.payer === row.payer && r.amount === row.amount && r.currency === row.currency && (!importAccount || !r.accountId || r.accountId === importAccount)));
      const needEmptyRefConfirm = existingEmptyRefDupRows.length > 0;
      return <Dialog open={importRows.length > 0} onClose={closeImportDialog} title={uiText("导入银行流水")} description={fileName ? <span>{fileName}</span> : undefined} width={860}
      footer={<><Button onClick={closeImportDialog} disabled={inFlight}>{uiText("取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy||!canCompanyVoucher||(needEmptyRefConfirm&&!confirmImportEmptyRefDup)} onClick={() => void execute({ type: 'finance.importReceipts', payload: { receipts: importRows, ...(importAccount ? { accountId: importAccount } : {}), ...(needEmptyRefConfirm && confirmImportEmptyRefDup ? { confirmDuplicateEmptyRef: true } : {}) } }, result => { setImportRows([]); setImportAccount(''); setConfirmImportEmptyRefDup(false); const imported = Number(result.imported ?? 0), skipped = Number(result.skipped ?? 0); toast(skipped ? ui`银行流水已导入 ${imported} 笔，跳过 ${skipped} 笔已存在流水` : ui`银行流水已导入 ${imported} 笔`); }, { dirty: importDirty, release: importUnsaved.release, restore: importUnsaved.restore }, 'import')}>{ui`确认导入 ${importRows.length} 笔`}</Button></>}>
      {failure && <Banner tone="bad" title={uiText("导入失败")}>{renderFailure()}</Banner>}
      {needEmptyRefConfirm ? <Banner tone="warn" title={ui`发现 ${existingEmptyRefDupRows.length} 笔与已入账记录相同的无参考号流水`}><div className="mist-col" style={{ gap: 8 }}><span>{uiText("请核对银行原件，确认非重复导入后再勾选继续。")}</span><Checkbox disabled={busy} checked={confirmImportEmptyRefDup} onChange={setConfirmImportEmptyRefDup} label={uiText("我已核对银行原件，确认上述无参考号流水为独立到账")} /></div></Banner>
        : importRows.some(row=>!row.ref)&&<Banner tone="warn" title={uiText("部分流水没有银行参考号")}>{uiText("无法据此识别跨文件重复；请核实确为独立到账后再确认导入。")}</Banner>}
      {(()=>{const curs=[...new Set(importRows.map(r=>r.currency))],first=importRows.reduce((m,r)=>r.date<m?r.date:m,importRows[0]?.date||''),opts=(state?.bankAccounts??[]).filter(a=>!a.closed&&curs.length===1&&a.currency===curs[0]&&a.openingDate<=first);return <fieldset className="mist-form-lock" disabled={busy}><FormGrid><Field label={uiText("入账账户")} hint={uiText(curs.length>1?'本批流水含多个币种，导入后逐笔归属账户':'同一对账单可直接归属到账户；也可导入后逐笔归属')}><Select aria-label={uiText("入账账户")} value={importAccount} disabled={busy || curs.length!==1} onChange={e=>setImportAccount(e.target.value)} options={[{value:'',label:'暂不归属（导入后逐笔归属）'},...opts.map(a=>({value:a.id,label:`${a.code} · ${a.name} · ${a.currency}`,preserveLabel:true}))]}/></Field></FormGrid></fieldset>;})()}<DataTable ariaLabel={uiText("导入银行流水")} density={density} rows={importRows.map((item, idx) => ({ ...item, _rowKey: String(idx) }))} rowKey={item => item._rowKey} columns={[{ key: 'payer', header: '付款方', render: item => <span>{item.payer}</span> }, { key: 'amount', header: '金额', align:'right', render: item => <span className="mist-num">{fmt(item.amount, 2)} {item.currency}</span> }, { key: 'date', header: '日期', render: item => item.date }, { key: 'ref', header: '附言', render: item => <span>{item.ref}</span> }]} />
    </Dialog>;
    })()}
    <Dialog open={!!previewInvoice} onClose={() => {if(inFlight)return;clearDialogRevision('previewInvoice');setInvoiceId(null);setFailure('');if(route.id||syncedFinanceRouteIdRef.current)syncFinanceRouteId(undefined);}} title={previewInvoice?.code ? <span>{previewInvoice.code}</span> : uiText('发票')} footer={previewInvoice && <>{isPendingFinanceMistInvoice(previewInvoice)&&canInvoice&&isFinanceInvoiceWritable(previewInvoice)&&<Button variant="primary" loading={inFlight} disabled={busy} onClick={()=>{const id=previewInvoice.id,code=previewInvoice.code;void execute({type:'finance.receivable.confirm',payload:{invoiceId:id}},()=>{setInvoiceId(null);if(route.id||syncedFinanceRouteIdRef.current)syncFinanceRouteId(undefined);toast(ui`已确认应收 ${code}`);},undefined,'previewInvoice');}}>{uiText('确认应收')}</Button>}{canOpenInvoices && <Button disabled={inFlight} onClick={()=>{const id=previewInvoice.id;clearDialogRevision('previewInvoice');setInvoiceId(null);setFailure('');go('invoices',id);}}>{uiText('查看发票')}</Button>}{invoiceSourceButton}</>}>
      <div className="mist-col">
        {failure && <Banner tone="bad" title={uiText('操作尚未完成')}>{renderFailure()}</Banner>}
        {previewInvoice && (() => {
          const previewTaxMasked = !session.hasPermission('sensitive:tax_base') || Boolean((previewInvoice as { taxMasked?: boolean }).taxMasked);
          return <KeyValue items={[
        { label: '客户', value: displayCustomer(previewInvoice.customer) },
        ...(invoiceExternalRef(previewInvoice) ? [{ label: uiText('外部发票号'), value: maskFinanceText(invoiceExternalRef(previewInvoice)), mono: true }] : []),
        { label: previewInvoice.opening?'来源':previewInvoice.devId?'来源开发案':previewInvoice.sampleRequestId?'来源索样单':'订单', value: previewInvoice.opening?uiText('期初未结应收'):previewInvoice.order, mono: true },
        ...(isDomesticVatInvoice(previewInvoice) ? [
          { label: '发票类型', value: previewTaxMasked ? uiText('国内增值税发票') : domesticInvoiceBadgeText(previewInvoice) },
          { label: '不含税金额', value: previewTaxMasked ? uiText('已隐藏') : (() => { const totalMinor = exactSignedMinor(previewInvoice.amount), taxMinor = previewInvoice.taxAmount === undefined ? 0 : exactSignedMinor(previewInvoice.taxAmount); return totalMinor !== null && taxMinor !== null ? `${fmt((totalMinor - taxMinor) / 100, 2)} ${previewInvoice.currency}` : '—'; })() },
          { label: '销项税额', value: previewTaxMasked ? uiText('已隐藏') : `${fmt(previewInvoice.taxAmount || 0, 2)} ${previewInvoice.currency}` },
          ...(previewInvoice.vatInvoiceNo ? [{ label: '税务发票号', value: previewInvoice.vatInvoiceNo, mono: true }] : []),
          ...(previewInvoice.domesticNote ? [{ label: '开票备注', value: previewInvoice.domesticNote }] : []),
        ] : []),
        { label: '票面金额', value: `${fmt(previewInvoice.amount, 2)} ${previewInvoice.currency}` },
        { label: '未收余额', value: isPendingFinanceMistInvoice(previewInvoice)?uiText('待财务确认'):`${fmt(previewInvoice.open, 2)} ${previewInvoice.currency}` },
        { label: '到期日', value: previewInvoice.due },
        ...(previewInvoice.voidedAt?[{label:'状态',value:uiText('已作废')},{label:'作废时间',value:formatShanghaiTime(previewInvoice.voidedAt)},{label:'作废依据',value:previewInvoice.voidReason||uiText('未记录')}]:[]),
      ]} />;
        })()}
      </div>
    </Dialog>
    <DomesticInvoiceDialog
      open={domesticInvoiceOpen}
      state={state}
      busy={busy}
      inFlight={inFlight}
      failure={failure}
      onClose={() => { clearDialogRevision('domestic'); setDomesticInvoiceOpen(false); setFailure(''); }}
      onSubmit={command => execute(command, () => { setDomesticInvoiceOpen(false); setTab('inv'); toast('国内含税发票已开具，待财务确认应收'); }, undefined, 'domestic').then(() => undefined)}
    />
    {(() => {
      const parsedManualAmt = parsePositiveMoney(manualReceipt.amount);
      const manualEmptyRefDup = !manualReceipt.ref.trim() && parsedManualAmt !== null && Boolean(manualReceipt.date && manualReceipt.payer.trim())
        && (state?.receipts ?? []).some(r => !r.ref && r.date === manualReceipt.date && r.payer === manualReceipt.payer.trim() && r.amount === parsedManualAmt && r.currency === manualReceipt.currency && (!manualReceipt.accountId || !r.accountId || r.accountId === manualReceipt.accountId));
      return <Drawer open={receiptOpen} onClose={closeReceiptDrawer} title={uiText("登记银行到账")} footer={<><Button disabled={inFlight} onClick={closeReceiptDrawer}>{uiText("取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy||!canCompanyVoucher||(manualEmptyRefDup&&!confirmManualEmptyRefDup)} data-ai-guide="finance.receipt.submit" data-ai-guide-label={uiText("保存收款")} onClick={() => {
      if (busy || operation.current) return;
      const amount = parsePositiveMoney(manualReceipt.amount);
      if (!manualReceipt.date || !manualReceipt.payer.trim() || amount === null) { setFailure('请填写到账日期、付款方和大于零、最多两位小数的金额。'); return; }
      const { accountId, ...fields } = manualReceipt;
      const entry = { date: fields.date, payer: fields.payer.trim(), amount, currency: fields.currency, ref: fields.ref.trim() };
      const prevIds = new Set(receiptsRef.current.map(r => r.id));
      void execute({ type: 'finance.importReceipts', payload: { receipts: [entry], ...(accountId ? { accountId } : {}), ...(manualEmptyRefDup && confirmManualEmptyRefDup ? { confirmDuplicateEmptyRef: true } : {}) } }, result => {
        setReceiptOpen(false);
        setReceiptInitialSnapshot(null);
        setConfirmManualEmptyRefDup(false);
        setManualReceipt(value => ({ ...value, payer: '', amount: '', ref: '' }));
        const imported = Number(result.imported ?? 0);
        toast(imported > 0 ? '银行到账已登记' : '该笔流水已存在，未重复登记');
        if (imported > 0) {
          setArea('receivables');
          setTab('recv');
          const directId = typeof result.id === 'string' && result.id ? result.id : Array.isArray(result.ids) && typeof result.ids[0] === 'string' ? result.ids[0] : '';
          if (directId) {
            pendingManualReceipt.current = null;
            setSel(directId);
            reconcileCardRef.current?.scrollIntoView?.({ block: 'nearest' });
          } else {
            const immediate = receiptsRef.current.find(r => !prevIds.has(r.id) && r.date === entry.date && r.payer === entry.payer && r.amount === entry.amount && r.currency === entry.currency && r.ref === entry.ref)
              ?? receiptsRef.current.find(r => !prevIds.has(r.id));
            if (immediate) {
              pendingManualReceipt.current = null;
              setSel(immediate.id);
              reconcileCardRef.current?.scrollIntoView?.({ block: 'nearest' });
            } else {
              pendingManualReceipt.current = { prevIds, ...entry };
            }
          }
        }
      }, { dirty: receiptDirty, release: receiptUnsaved.release, restore: receiptUnsaved.restore }, 'receipt');
    }}>{uiText("保存收款")}</Button></>}>
      {failure && <Banner tone="bad" title={uiText("收款尚未保存")}>{renderFailure()}</Banner>}
      {manualEmptyRefDup && <Banner tone="warn" title={uiText("已存在同日期、付款方与金额的无参考号流水")}><div className="mist-col" style={{ gap: 8 }}><span>{uiText("请核对银行原件，确认非重复登记后再勾选继续。")}</span><Checkbox disabled={busy} checked={confirmManualEmptyRefDup} onChange={setConfirmManualEmptyRefDup} label={uiText("我已核对银行原件，确认本笔为独立到账")} /></div></Banner>}
      <fieldset className="mist-form-lock" disabled={busy}><FormGrid>
        <Field label={uiText("到账日期")} required><TextInput aria-label={uiText("到账日期")} disabled={busy} data-ai-guide="finance.receipt.date" data-ai-guide-label={uiText("到账日期")} type="date" value={manualReceipt.date} onChange={event => {
          const date = event.target.value;
          setManualReceipt(value => {
            const stillValid = !!value.accountId && (state?.bankAccounts ?? []).some(a => !a.closed && a.id === value.accountId && a.currency === value.currency && a.openingDate <= date);
            return { ...value, date, accountId: stillValid ? value.accountId : defaultReceiptAccountId(state?.bankAccounts, value.currency, date) };
          });
        }} /></Field>
        <Field label={uiText("付款方")} required><TextInput aria-label={uiText("付款方")} disabled={busy} data-ai-guide="finance.receipt.payer" data-ai-guide-label={uiText("付款方")} value={manualReceipt.payer} placeholder={uiText("客户名称或实际打款方")} onChange={event => setManualReceipt(value => ({ ...value, payer: event.target.value }))} /></Field>
        <Field label={uiText("到账金额")} required><TextInput aria-label={uiText("到账金额")} disabled={busy} data-ai-guide="finance.receipt.amount" data-ai-guide-label={uiText("到账金额")} type="number" min="0.01" step="0.01" placeholder="0.00" value={manualReceipt.amount} onChange={event => setManualReceipt(value => ({ ...value, amount: event.target.value }))} /></Field>
        <Field label={uiText("币种")}><Select aria-label={uiText("到账币种")} disabled={busy} data-ai-guide="finance.receipt.currency" data-ai-guide-label={uiText("到账币种")} value={manualReceipt.currency} onChange={event => {
          const currency = event.target.value;
          setManualReceipt(value => ({ ...value, currency, accountId: defaultReceiptAccountId(state?.bankAccounts, currency, value.date) }));
        }} options={withCurrent(CURRENCIES, manualReceipt.currency)} /></Field>
        <Field label={uiText("入账账户")} full hint={uiText("收款的公司银行账户；也可之后再归属")}><Select aria-label={uiText("收款入账账户")} disabled={busy} value={manualReceipt.accountId || ''} onChange={event => setManualReceipt(value => ({ ...value, accountId: event.target.value }))} options={[{ value: '', label: '暂不归属' }, ...(state?.bankAccounts ?? []).filter(a => !a.closed && a.currency === manualReceipt.currency && a.openingDate <= manualReceipt.date).map(a => ({ value: a.id, label: `${a.code} · ${a.name}`, preserveLabel: true }))]} /></Field>
        <Field label={uiText("银行参考号 / 附言")} full><TextInput aria-label={uiText("银行参考号 / 附言")} disabled={busy} value={manualReceipt.ref} placeholder={uiText("例如：TT-DEP-2026-001")} onChange={event => setManualReceipt(value => ({ ...value, ref: event.target.value }))} /></Field>
      </FormGrid></fieldset>
    </Drawer>;
    })()}
    <Drawer open={paymentOpen} onClose={closePaymentDrawer} title={uiText("登记付款凭证")} footer={<><Button disabled={inFlight} onClick={closePaymentDrawer}>{uiText("取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy||!canCompanyVoucher} data-ai-guide="finance.payment.submit" data-ai-guide-label={uiText("保存付款")} onClick={() => {
      if (busy || operation.current) return;
      const amount = parsePositiveMoney(payment.amount);
      if (!payment.date || !payment.payee.trim() || amount === null) { setFailure('请填写付款日期、收款方和大于零、最多两位小数的金额。'); return; }
      const { accountId, ...fields } = payment; void execute({ type: 'finance.payment.save', payload: { ...fields, payee: fields.payee.trim(), ref: fields.ref.trim(), amount, ...(accountId ? { accountId } : {}) } }, () => { setPaymentOpen(false); setPaymentInitialSnapshot(null); setPayment(value => ({ ...value, payee: '', amount: '', ref: '' })); toast('付款凭证已保存'); }, { dirty: paymentDirty, release: paymentUnsaved.release, restore: paymentUnsaved.restore }, 'payment');
    }}>{uiText("保存付款")}</Button></>}>
      {failure && <Banner tone="bad" title={uiText("付款尚未保存")}>{renderFailure()}</Banner>}<Banner title={uiText("只登记已发生的付款事实")}>{uiText("供应商货款请在“应付待办”登记。")}</Banner><fieldset className="mist-form-lock" disabled={busy}><FormGrid>
        <Field label={uiText("付款日期")} required><TextInput aria-label={uiText("付款日期")} disabled={busy} data-ai-guide="finance.payment.date" data-ai-guide-label={uiText("付款日期")} type="date" value={payment.date} onChange={event => {
          const date = event.target.value;
          setPayment(value => {
            const stillValid = !!value.accountId && (state?.bankAccounts ?? []).some(a => !a.closed && a.id === value.accountId && a.currency === value.currency && a.openingDate <= date);
            return { ...value, date, accountId: stillValid ? value.accountId : defaultReceiptAccountId(state?.bankAccounts, value.currency, date) };
          });
        }} /></Field>
        <Field label={uiText("收款方")} required><TextInput disabled={busy} data-ai-guide="finance.payment.payee" data-ai-guide-label={uiText("收款方")} value={payment.payee} onChange={event => setPayment(value => ({ ...value, payee: event.target.value }))} /></Field>
        <Field label={uiText("金额")} required><TextInput disabled={busy} data-ai-guide="finance.payment.amount" data-ai-guide-label={uiText("付款金额")} type="number" min="0.01" step="0.01" value={payment.amount} onChange={event => setPayment(value => ({ ...value, amount: event.target.value }))} /></Field>
        <Field label={uiText("币种")}><Select aria-label={uiText("币种")} disabled={busy} data-ai-guide="finance.payment.currency" data-ai-guide-label={uiText("付款币种")} value={payment.currency} onChange={event => {
          const currency = event.target.value;
          setPayment(value => ({ ...value, currency, accountId: defaultReceiptAccountId(state?.bankAccounts, currency, value.date) }));
        }} options={withCurrent(CURRENCIES, payment.currency)} /></Field>
        <Field label={uiText("付款账户")} hint={uiText("付出的公司银行账户；也可之后再归属")}><Select aria-label={uiText("付款账户")} disabled={busy} value={payment.accountId || ''} onChange={event => setPayment(value => ({ ...value, accountId: event.target.value }))} options={[{ value: '', label: '暂不归属' }, ...(state?.bankAccounts ?? []).filter(a => !a.closed && a.currency === payment.currency && a.openingDate <= payment.date).map(a => ({ value: a.id, label: `${a.code} · ${a.name}`, preserveLabel: true }))]} /></Field>
        <Field label={uiText("附言")} full><TextInput aria-label={uiText("附言")} disabled={busy} value={payment.ref} onChange={event => setPayment(value => ({ ...value, ref: event.target.value }))} /></Field>
      </FormGrid></fieldset>
    </Drawer>
    {importUnsaved.dialog}
    {receiptUnsaved.dialog}
    {paymentUnsaved.dialog}
    {fundingUnsaved.dialog}
    {reversalUnsaved.dialog}
  </MistPage>;
}
function ObjectInvoice({ item, maskText }: { item: MistInvoice; maskText?: (raw?: string | null) => string }) { const rawExtRef = invoiceExternalRef(item); const extRef = rawExtRef ? (maskText ? maskText(rawExtRef) : rawExtRef) : ''; return <><Mono>{item.code}</Mono>{extRef && <Pill tone="neutral" plain><Mono>{extRef}</Mono></Pill>}{isDomesticVatInvoice(item)&&<Pill tone="accent">{uiText(domesticInvoiceBadgeText(item))}</Pill>}{!isActiveMistInvoice(item)&&<Pill tone="bad">{uiText("已作废")}</Pill>}{isPendingFinanceMistInvoice(item)&&<Pill tone="accent">{uiText("待财务确认")}</Pill>}<span className="mist-cell-sub">{item.order}</span></>; }
