import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
/** 报价截止日默认今天起 3 个工作日（跳过周六日）。 */
export const plusWorkdays = (day: string, n: number) => {
  if (!isCalendarDay(day)) return '';
  if (!Number.isFinite(n) || n <= 0) return day;
  const d = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime())) return '';
  let left = Math.min(365, Math.floor(n));
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() % 6) left--;
  }
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : '';
};
import { interfaceLocale, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { View as AppView } from '../../../../../types';
/** 采购管理 · 询价比价：按订单条目向多家供应商询价，逐家登记报价或谢绝，按折人民币单价比价并定标；定标生成采购草稿，仍走采购审批。 */
import React from 'react';
import { Award, Ban, Download, MessageSquareQuote, Plus, Scale, SearchX, Send, UserPlus, XCircle } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, EmptyState, Facts, Mono, Pagination, Pill, TextLink, type Column, type Tone } from '../../../../../components/mist';
import type { MistCommand, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { fulfillmentSourceLabel, type FulfillmentPurchase } from '../../../../../server/src/shared/mistFulfillment';
import { RFQ_STATE_LABEL, readRfqs, rfqAwardFlags, rfqComparison, rfqCurrentQuotes, type MistRfq, type RfqComparisonRow } from '../../../../../server/src/shared/mistSourcing';
import { productionSupplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import { developmentDomain } from '../../../../../server/src/shared/mistDevelopmentDomain';
import { downloadModuleXlsx, moduleFileIds, type ModuleEditorSpec } from './ModuleWorkbench';
import { composeIntentScope, setComposeIntent } from '../../runtime/composeIntent';
import { useMistSession, useOptionalMistSession } from '../../runtime/auth';
import { useMistWorkspace } from '../../runtime/workspace';
import { isRevisionConflictError, maxValidRevision } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { useNav } from '../../nav';
import { choiceField, emptyOption, Events, field, parseSource, sourceOptions, text, today, RecordFiles } from './fulfillmentKit';
import { parsePurchaseContent, purchaseChoices, purchaseContent, sourceOrderBlocker } from './purchaseContent';
import { ActionBar, DetailBlock, DetailBody, ListDetail, shortWhen, type ReasonedAction } from './pageKit';
import { CURRENCIES, SUPPLIER_PAYMENT_TERMS, UNITS, localizedUnitOptions } from '../../runtime/tradeOptions';
import { safeBusinessDate } from '../../runtime/businessClock';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const STATE_TONE: Record<MistRfq['state'], Tone> = { open: 'accent', awarded: 'ok', cancelled: 'neutral' };
const PAGE_SIZE = 20;
function useTablePagination(rowCount: number, pageFilterKey: string) {
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(rowCount / PAGE_SIZE));
  const prevKeyRef = React.useRef(pageFilterKey);
  const currentPage = prevKeyRef.current !== pageFilterKey ? 1 : Math.min(page, pages);
  React.useEffect(() => {
    if (prevKeyRef.current !== pageFilterKey) {
      prevKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const start = (currentPage - 1) * PAGE_SIZE;
  return { currentPage, pages, setPage, start, end: start + PAGE_SIZE };
}

const num = (v: Record<string, unknown>, key: string) => String(v[key] ?? '').trim();
const price = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

function rfqSourceLabel(state: MistState, r: MistRfq) {
  if (r.devId) { const d=state.devs.find(x=>x.id===r.devId);return d?`开发 ${d.code} · ${d.name}`:'开发案'; }
  return fulfillmentSourceLabel(state,{kind:'orderLine',orderId:r.orderId,lineId:r.lineId});
}
export function rfqLedgerRows(state: MistState | undefined, domain: FulfillmentPurchase['domain'], needle: string, sourceLineId?: string, canReadSuppliers = true, canReadCustomers = true) {
  const hiddenNames = state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : [];
  const cleanSearch = (raw: string) => stripHiddenCounterpartyNames(raw, hiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers });
  return (state ? readRfqs(state) : []).filter(r=>r.domain===domain&&(!sourceLineId||r.lineId===sourceLineId))
    .filter(r=>!needle||`${r.code} ${cleanSearch(r.description)} ${cleanSearch(rfqSourceLabel(state!,r))} ${canReadSuppliers ? r.quotes.map(q=>q.supplier).join(' ') : ''}`.toLowerCase().includes(needle))
    .sort((a,b)=>Number(a.state!=='open')-Number(b.state!=='open')||a.deadline.localeCompare(b.deadline));
}
const isRfqPriceMasked = (r: Pick<MistRfq, 'priceMasked'>, canSeePrice: boolean) => Boolean(r.priceMasked || !canSeePrice);

function maskRfqDestination(
  state: MistState,
  rawDest: string | undefined,
  canReadSuppliers: boolean,
  canReadCustomers = true,
  localized = false,
): string {
  const placeholder = localized ? uiText('已隐藏') : '已隐藏';
  let masked = maskSupplierLocation(rawDest, state, canReadSuppliers);
  if (!localized && masked === uiText('已隐藏')) masked = '已隐藏';
  if ((!canReadCustomers || !canReadSuppliers) && masked && masked !== placeholder && masked !== '已隐藏') {
    const hiddenTokens = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms);
    if (hiddenTokens.length) {
      masked = replaceHiddenCounterpartyNames(masked, hiddenTokens, placeholder);
    }
  }
  return masked;
}

export function rfqLedgerExport(state: MistState, domain: FulfillmentPurchase['domain'], needle: string, day: string, sourceLineId?: string, canSeePrice = true, canReadSuppliers = true, canReadCustomers = true) {
  const hiddenNames = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms);
  const maskExportText = (raw: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames, '已隐藏') : raw);
  return {name:'询价台账',headers:['编号','来源','内容','数量','单位','需求交期','交付地点','报价截止','已报家数','受邀家数','最低报价','币种','最低报价供应商','状态','中标供应商','生成采购单'],
    rows:rfqLedgerRows(state,domain,needle,sourceLineId,canReadSuppliers,canReadCustomers).map(r=>{
      const quotes=rfqCurrentQuotes(r),masked=isRfqPriceMasked(r,canSeePrice),best=masked?undefined:rfqComparison(state,r,day).rows.find(x=>x.lowest);
      const bestSupplier = masked ? '' : !canReadSuppliers ? (best?.quote.supplier ? '已隐藏' : '') : (best?.quote.supplier || '');
      const awardSupplier = !canReadSuppliers ? (r.award?.supplier ? '已隐藏' : '') : (r.award?.supplier || '');
      const safeDest = maskRfqDestination(state, r.destination, canReadSuppliers, canReadCustomers, false);
      return [r.code,maskExportText(rfqSourceLabel(state,r)),maskExportText(r.description),r.quantity,r.unit,r.due,safeDest,r.deadline,quotes.filter(q=>!q.declined).length,r.supplierIds.length,masked?'已隐藏':(best?.quote.price??''),masked?'':(best?.quote.currency||''),bestSupplier,RFQ_STATE_LABEL[r.state],awardSupplier,r.award?.purchaseCode||''];
    })};
}

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function RfqLedger({ state, day, domain, needle, can, locked, loading, open, run, presetSupplierId, sourceLineId, blockedSource, onPurchase, onSupplier, selectedId, onClearFilter }: {
  state: MistState | undefined; day: string; domain: FulfillmentPurchase['domain']; needle: string; can: boolean; locked: boolean; loading: boolean; presetSupplierId?: string; sourceLineId?: string; blockedSource?: string; selectedId?:string;
  open: (spec: ModuleEditorSpec) => void; run: (command: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>; onPurchase: (id: string) => void; onSupplier?: (id: string) => void; onClearFilter?: () => void;
}) {
  useInterfaceLanguage();
  const {route,go}=useNav();
  const session = useOptionalMistSession();
  const ws = useMistWorkspace();
  const workspaceScopeKey = JSON.stringify([session?.sessionKey ?? '', session?.user?.id ?? '', session?.user?.companyId ?? '', ws?.workspace?.id ?? '']);
  const scopeKey = JSON.stringify([workspaceScopeKey, domain, sourceLineId ?? '']);
  const workspaceRevision = validRevision(ws?.workspace?.revision);
  const workspaceRevisionRef = React.useRef(workspaceRevision);
  const mountedRef = React.useRef(false);
  const scopeEpochRef = React.useRef(0);
  const activeWorkspaceScopeRef = React.useRef(workspaceScopeKey);
  const activeScopeRef = React.useRef(scopeKey);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const computeLiveRevision = () => {
    if (activeWorkspaceScopeRef.current !== workspaceScopeKey) {
      return validRevision(ws?.getLiveRevision?.()) ?? workspaceRevision;
    }
    const fromWorkspace = maxValidRevision(ws?.getLiveRevision?.(), workspaceRevisionRef.current, workspaceRevision);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined ? Math.max(fromWorkspace, fromReceipt) : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    if (usedRevision === undefined && workspaceRevisionRef.current === undefined) return;
    const rev = validRevision((result as { revision?: unknown } | null)?.revision);
    if (rev !== undefined) {
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined ? rev : Math.max(lastReceiptRevisionRef.current, rev);
      if (consumedRevisionRef.current !== undefined && rev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  const captureRun = () => {
    let baseRevision = computeLiveRevision();
    let selfUploadedSteps = 0;
    const capturedEpoch = scopeEpochRef.current;
    const capturedScope = activeScopeRef.current;
    const isCurrent = () => mountedRef.current && scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope;
    const noteSelfUpload = (addedCount: number) => {
      if (isCurrent() && addedCount > 0) selfUploadedSteps += addedCount;
    };
    const exec = async (command: MistCommand) => {
      if (!isCurrent()) throw new Error('页面上下文已变更，请重新打开操作');
      const currentLive = maxValidRevision(computeLiveRevision(), ws?.getLiveRevision?.(), workspaceRevisionRef.current);
      if (baseRevision !== undefined && selfUploadedSteps > 0 && currentLive === baseRevision + selfUploadedSteps) {
        baseRevision = currentLive;
        selfUploadedSteps = 0;
      }
      const usedRevision = baseRevision;
      try {
        const result = await (usedRevision !== undefined ? run(command, { expectedRevision: usedRevision }) : run(command));
        if (isCurrent()) noteReceiptRevision(result, usedRevision);
        return result;
      } catch (err) {
        if (isCurrent() && isRevisionConflictError(err)) {
          consumedRevisionRef.current = undefined;
          selfUploadedSteps = 0;
          const refreshed = maxValidRevision(computeLiveRevision(), ws?.getLiveRevision?.(), workspaceRevisionRef.current);
          if (refreshed !== undefined) baseRevision = refreshed;
        }
        throw err;
      }
    };
    return Object.assign(exec, { isCurrent, noteSelfUpload });
  };
  const [picked, setPicked] = React.useState<string | null>(selectedId||null), [drawer, setDrawer] = React.useState(!!selectedId);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    workspaceRevisionRef.current = workspaceRevision;
    if (activeWorkspaceScopeRef.current !== workspaceScopeKey) {
      activeWorkspaceScopeRef.current = workspaceScopeKey;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
    if (workspaceRevision !== undefined && consumedRevisionRef.current !== undefined && workspaceRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (activeScopeRef.current !== scopeKey) {
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      setPicked(selectedId || null);
      setDrawer(!!selectedId);
    }
  }, [workspaceScopeKey, workspaceRevision, scopeKey, selectedId]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);
  React.useEffect(()=>{if(selectedId){setPicked(selectedId);setDrawer(true);}else{setPicked(null);setDrawer(false);}},[selectedId]);
  const selectRfq=(r:MistRfq)=>{setPicked(r.id);setDrawer(true);const{view:_view,id:_id,detail:_detail,...target}=route;go('procurement',r.id,{...target,section:'rfq'},{keepScroll:true});};
  const closeRfq=()=>{setDrawer(false);if(selectedId){const{view:_view,id:_id,detail:_detail,...target}=route;go('procurement',undefined,{...target,section:'rfq'},{keepScroll:true});}};
  const all = state ? readRfqs(state).filter(r => r.domain === domain && (!sourceLineId || r.lineId === sourceLineId)) : [];
  const sourceLine = state?.orderLines.find(line => line.id === sourceLineId);
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const canReadSuppliersRef = React.useRef(canReadSuppliers);
  canReadSuppliersRef.current = canReadSuppliers;
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const liveWsRef = React.useRef({ state, ws });
  liveWsRef.current = { state, ws };
  const hiddenPartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskRfqText = React.useCallback((raw: string | undefined) => (raw && hiddenPartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenPartyNames, uiText('已隐藏')) : (raw || '')), [hiddenPartyNames]);
  const label = (r: MistRfq) => state ? maskRfqText(rfqSourceLabel(state, r)) : '';
  const rfqAccess = ws?.workspace?.access;
  const meUserId = session?.user?.id || '';
  const isDevWritableInRfq = (dev: MistState['devs'][number] | undefined, srcState = state, srcAccess = rfqAccess): boolean => {
    if (!dev) return false;
    if (!Array.isArray(srcAccess?.manageableCustomerIds)) return true;
    if (dev.customerId && srcAccess.manageableCustomerIds.includes(dev.customerId)) return true;
    if (meUserId && dev.ownerId === meUserId) return true;
    const inTeamViews = (kind: string, recId?: string) =>
      Boolean(recId && Object.values(srcAccess?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === recId)));
    if (inTeamViews('development', dev.id)) return true;
    return (srcState?.crm?.opportunities ?? []).some(
      o => ((Boolean(meUserId) && o.ownerId === meUserId) || inTeamViews('opportunity', o.id)) && (o.devIds ?? []).includes(dev.id),
    );
  };
  const buildDevOptions = (srcState: MistState | undefined, srcAccess: typeof rfqAccess, srcCanReadSuppliers: boolean, srcCanReadCustomers: boolean) => {
    const names = srcState
      ? collectHiddenTextTokens(srcState, { canReadCustomers: srcCanReadCustomers, canReadSuppliers: srcCanReadSuppliers }, hiddenSideContactData(srcState, srcCanReadCustomers, srcCanReadSuppliers).hiddenTerms)
      : [];
    const maskDev = (raw?: string) => (raw && names.length ? replaceHiddenCounterpartyNames(raw, names, uiText('已隐藏')) : (raw || ''));
    return (srcState?.devs || [])
      .filter(d => !d.closure && developmentDomain(d.values) === domain && isDevWritableInRfq(d, srcState, srcAccess))
      .map(d => ({ value: 'dev:' + d.id, label: ui`开发 ${d.code} · ${maskDev(d.name)}`, preserveLabel: true }));
  };
  const canReadCustomersRef = React.useRef(canReadCustomers);
  canReadCustomersRef.current = canReadCustomers;
  const rows = rfqLedgerRows(state,domain,needle,sourceLineId,canReadSuppliers,canReadCustomers);
  const pageFilterKey = `${session?.sessionKey ?? session?.user?.id ?? ''}\0${ws?.workspace?.id ?? ''}\0${domain}\0${sourceLineId ?? ''}\0${needle}`;
  const pagination = useTablePagination(rows.length, pageFilterKey);
  const selected = rows.find(r => r.id === (selectedId||picked)) || all.find(r => r.id === (selectedId||picked));
  const available = canReadSuppliers
    ? (state?.market.suppliers || []).filter(s => !productionSupplierUnavailableReason(s, day) && !(state && relationHoldReason(state, { supplierId: s.id }, false)) && !(state && supplierRelationArchivedReason(state, s.id, false)))
    : [];
  const preset = presetSupplierId ? state?.market.suppliers.find(s => s.id === presetSupplierId) : undefined;
  const presetBlocked = preset ? (productionSupplierUnavailableReason(preset, day) || (state ? relationHoldReason(state, { supplierId: preset.id }, !canReadSuppliers) : '') || (state ? supplierRelationArchivedReason(state, preset.id, !canReadSuppliers) : '')) : '';

  const destinationPresets = [
    ...[...new Set((state?.fulfillment.warehouses || []).filter(w => w.active && (canReadSuppliers || (!w.supplierId && w.custodian !== 'supplier'))).map(w => w.name))].map(v => ({ value: v, label: v, preserveLabel: true })),
    ...['直送加工厂', '工厂交货'].map(v => ({ value: v, label: v })),
  ];
  const createSpec = (): ModuleEditorSpec => {
    const runLocked = captureRun();
    const defaultUnit = domain === 'garment' ? '件' : '米';
    const lineDueOf = (line: { due?: string } | undefined) => (typeof line?.due === 'string' ? line.due.trim() : '');
    const qtyOf = (raw: unknown): string | number => {
      if (raw === undefined || raw === null || raw === '') return '';
      const n = Number(raw);
      if (Number.isFinite(n) && n === 0) return '';
      return typeof raw === 'number' ? raw : String(raw).trim();
    };
    const initialSource = sourceLine ? 'line:' + sourceLine.id : '';
    const deriveForSource = (picked: string) => {
      if (!state || !picked) return { description: '', quantity: '', unit: defaultUnit, due: '', destination: '' };
      if (picked.startsWith('dev:')) {
        const dev = state.devs.find(d => 'dev:' + d.id === picked);
        if (!dev) return { description: '', quantity: '', unit: defaultUnit, due: '', destination: '' };
        return {
          description: (dev.name || '').trim(),
          quantity: '',
          unit: defaultUnit,
          due: (dev.due || '').trim(),
          destination: '',
        };
      }
      const line = state.orderLines.find(l => 'line:' + l.id === picked);
      if (!line) return { description: '', quantity: '', unit: defaultUnit, due: '', destination: '' };
      const order = state.orders.find(o => o.id === line.orderId);
      return {
        description: (line.name || '').trim(),
        quantity: qtyOf(line.qty),
        unit: (line.unit || '').trim() || defaultUnit,
        due: lineDueOf(line as { due?: string }) || (order?.due || '').trim(),
        destination: (order?.governance?.contract.deliveryPlace || '').trim(),
      };
    };
    const initialDerived = deriveForSource(initialSource);
    type AutoKey = keyof typeof initialDerived;
    type AutoState = Record<AutoKey, string | number | null>;
    let lastSource = initialSource;
    let prevAuto: AutoState = { ...initialDerived };
    let lastAuto: AutoState = { ...initialDerived };
    const isAutoField = (fieldKey: AutoKey, currentRaw: unknown, fallback = '') => {
      const current = String(currentRaw ?? '').trim();
      if (!current) return true;
      const lastVal = prevAuto[fieldKey];
      if (lastVal === null) return false;
      return current === fallback || current === String(lastVal).trim();
    };
    const buildSourceOptions = () => {
      const liveState = liveWsRef.current.ws?.state ?? liveWsRef.current.state;
      const liveAccess = liveWsRef.current.ws?.workspace?.access ?? rfqAccess;
      return sourceOptions(liveState || null, false, canReadSuppliersRef.current)
        .filter(option => !option.value || liveState?.orderLines.some(line => option.value === `line:${line.id}` && liveState.orders.some(order => order.id === line.orderId && order.type === domain && !sourceOrderBlocker(order) && isOrderWritableInScope(order, liveState, liveAccess, meUserId))))
        .concat(buildDevOptions(liveState || undefined, liveAccess, canReadSuppliersRef.current, canReadCustomersRef.current));
    };
    return {
    title: '发起询价', submitLabel: '发起询价',
    sections: [
      { id: 'need', label: '需求', fields: ['source', 'kind', 'description', 'quantity', 'unit', 'currency', 'due', 'destination', 'deadline', 'note'] },
      { id: 'suppliers', label: '邀请供应商', fields: available.map(s => `s:${s.id}`) },
    ],
    fields: [{ ...field('source', '来源条目', 'select', true, buildSourceOptions()), optionsOf: () => buildSourceOptions() }, field('kind', '采购内容', 'select', true, [emptyOption, ...purchaseChoices(domain)]), field('description', '询价内容'), field('quantity', '需求数量', 'number'), { ...choiceField('unit', '单位', undefined), optionsOf: () => localizedUnitOptions(UNITS) }, choiceField('currency', '比价币种', CURRENCIES, true, true),
      field('due', '需求交期', 'date'), field('destination', '交付地点', 'preset', true, destinationPresets), field('deadline', '报价截止日', 'date'), field('note', '技术要求 / 备注', 'textarea', false),
      ...available.map(s => field(`s:${s.id}`, `${s.name} · ${s.type}`, 'checkbox', false))],
    initialValues: { source: initialSource, kind: domain === 'garment' ? 'processing' : '', description: initialDerived.description, quantity: initialDerived.quantity, unit: initialDerived.unit, currency: 'CNY', due: initialDerived.due, destination: initialDerived.destination, deadline: plusWorkdays(today(), 3), note: '', ...Object.fromEntries(available.map(s => [`s:${s.id}`, s.id === preset?.id])) },
    derive: (key, value, values) => {
      if (key !== 'source' || !state) return {};
      const picked = String(value || '');
      if (picked !== lastSource) {
        prevAuto = { ...lastAuto };
        lastSource = picked;
      }
      const nextDerived = deriveForSource(picked);
      const patch: Record<string, string | number> = {};
      const nextAuto: AutoState = { ...prevAuto };
      const apply = (fieldKey: AutoKey, fallback = '') => {
        if (isAutoField(fieldKey, values[fieldKey], fallback)) {
          patch[fieldKey] = nextDerived[fieldKey];
          nextAuto[fieldKey] = nextDerived[fieldKey];
        } else {
          nextAuto[fieldKey] = null;
        }
      };
      apply('description');
      apply('quantity');
      apply('unit', defaultUnit);
      apply('due');
      apply('destination');
      lastAuto = nextAuto;
      return patch;
    },
    issue: () => (!canReadSuppliersRef.current ? '当前账号无权选择供应商' : ''),
    submit: async v => {
      const liveState = liveWsRef.current.ws?.state ?? liveWsRef.current.state;
      if (!liveState) return;
      if (!canReadSuppliersRef.current) throw new Error('当前账号无权选择供应商');
      const picked = text(v, 'source'), devId = picked.startsWith('dev:') ? picked.slice(4) : '';
      const source = devId ? undefined : parseSource(liveState, picked);
      if (!devId && source?.kind !== 'orderLine') throw new Error('请选择订单条目或开发案');
      const rawQty = num(v, 'quantity');
      if (!/^\d{1,12}(\.\d{1,4})?$/.test(rawQty) || !(Number(rawQty) > 0)) throw new Error('需求数量须为大于零的数字（最多 4 位小数）');
      const dueVal = text(v, 'due'), deadlineVal = text(v, 'deadline'), nowDay = today();
      if (!isCalendarDay(dueVal)) throw new Error('需求交期格式无效');
      if (!isCalendarDay(deadlineVal)) throw new Error('报价截止日格式无效');
      if (deadlineVal < nowDay) throw new Error('报价截止日不能早于今天');
      if (deadlineVal > dueVal) throw new Error('报价截止日不能晚于需求交期');
      const pickedSupplierIds = available.filter(s => v[`s:${s.id}`] === true).map(s => s.id);
      if (pickedSupplierIds.length < 2) throw new Error('请至少邀请两家供应商报价');
      for (const sid of pickedSupplierIds) {
        const sup = liveState.market.suppliers.find(x => x.id === sid);
        if (!sup) throw new Error('所选供应商不存在');
        const unavail = productionSupplierUnavailableReason(sup, nowDay);
        if (unavail) throw new Error(unavail);
        const held = relationHoldReason(liveState, { supplierId: sid }, !canReadSuppliersRef.current);
        if (held) throw new Error(held);
        const archived = supplierRelationArchivedReason(liveState, sid, !canReadSuppliersRef.current);
        if (archived) throw new Error(archived);
      }
      const saved = await runLocked({ type: 'rfq.save', payload: { input: { ...(devId ? { devId, orderId: '', lineId: '' } : { orderId: source!.kind === 'orderLine' ? source!.orderId : '', lineId: source!.kind === 'orderLine' ? source!.lineId : '' }), ...parsePurchaseContent(text(v, 'kind'), domain), description: text(v, 'description'), quantity: rawQty, unit: text(v, 'unit'), currency: text(v, 'currency'), due: dueVal, destination: text(v, 'destination'), deadline: deadlineVal, note: text(v, 'note'), supplierIds: pickedSupplierIds } } }) as { result?: { id?: string } } | undefined;
      if (runLocked.isCurrent() && saved?.result?.id) setPicked(saved.result.id);
    } };
  };
  const invited = (r: MistRfq) => {
    const liveState = liveWsRef.current.ws?.state ?? liveWsRef.current.state;
    const liveRfq = (liveState ? readRfqs(liveState).find(x => x.id === r.id) : undefined) ?? r;
    return liveRfq.supplierIds.map((id, idx) => ({
      value: id,
      label: canReadSuppliersRef.current
        ? (liveState?.market.suppliers.find(s => s.id === id)?.name || id)
        : (liveRfq.supplierIds.length > 1 ? ui`已隐藏 #${idx + 1}` : uiText('已隐藏')),
      preserveLabel: true,
    }));
  };
  const quoteSpec = (r: MistRfq): ModuleEditorSpec => {
    const runLocked = captureRun();
    return {
    title: '登记报价', submitLabel: '登记报价', onFilesUploaded: runLocked.noteSelfUpload, description: ui`${r.code} · ${maskRfqText(r.description)} ${r.quantity} ${uiUnit(r.unit)}，需求交期 ${r.due}`, preserveDescription: true,
    sections: [{id:'quote',label:'报价',fields:['supplierId','price','currency','moq']},{id:'delivery',label:'交付约定',fields:['promisedDue','terms','validUntil','note','files']}],
    fields: [{ ...field('supplierId', '供应商', 'select', true, [emptyOption, ...invited(r)]), optionsOf: () => [emptyOption, ...invited(r)] }, field('price', uiUnit(r.unit) ? `单价（每${uiUnit(r.unit)}）` : '单价', 'number'), choiceField('currency', '报价币种', CURRENCIES, true, true), field('moq', uiUnit(r.unit) ? ui`MOQ（${uiUnit(r.unit)}）` : 'MOQ', 'number', false), field('promisedDue', '承诺交期', 'date'), choiceField('terms', '付款条件', SUPPLIER_PAYMENT_TERMS), field('validUntil', '报价有效期', 'date'), field('note', '备注', 'textarea', false),field('files','报价原件','files',false)],
    initialValues: { supplierId: '', price: '', currency: r.currency, moq: '', promisedDue: r.due, terms: '', validUntil: '', note: '', files: '' },
    submit: v => {
      const nowDay = today();
      const sid = text(v, 'supplierId');
      const liveState = liveWsRef.current.ws?.state ?? liveWsRef.current.state;
      if (liveState && sid) {
        const sup = liveState.market.suppliers.find(x => x.id === sid);
        if (!sup) throw new Error('所选供应商不存在');
        const unavail = productionSupplierUnavailableReason(sup, nowDay);
        if (unavail) throw new Error(unavail);
        const held = relationHoldReason(liveState, { supplierId: sid }, !canReadSuppliersRef.current);
        if (held) throw new Error(held);
        const archived = supplierRelationArchivedReason(liveState, sid, !canReadSuppliersRef.current);
        if (archived) throw new Error(archived);
      }
      const rawPrice = num(v, 'price');
      if (!/^\d{1,12}(\.\d{1,4})?$/.test(rawPrice) || !(Number(rawPrice) > 0)) throw new Error('报价单价须为大于零的数字（最多 4 位小数）');
      const rawMoq = num(v, 'moq');
      if (rawMoq !== '' && (!/^\d{1,12}(\.\d{1,4})?$/.test(rawMoq) || !(Number(rawMoq) > 0))) throw new Error('MOQ 须为大于零的数字（最多 4 位小数）');
      const promisedDue = text(v, 'promisedDue'), validUntil = text(v, 'validUntil');
      if (!isCalendarDay(promisedDue)) throw new Error('承诺交期格式无效');
      if (promisedDue < nowDay) throw new Error('承诺交期不能早于今天');
      if (!isCalendarDay(validUntil)) throw new Error('报价有效期格式无效');
      if (validUntil < nowDay) throw new Error('报价有效期不能早于今天');
      return runLocked({ type: 'rfq.quote', payload: { id: r.id, supplierId: sid, price: rawPrice, currency: text(v, 'currency'), moq: rawMoq, promisedDue, terms: text(v, 'terms'), validUntil, note: text(v, 'note'), ...(moduleFileIds(v.files).length?{fileIds:moduleFileIds(v.files)}:{}) } });
    } };
  };
  const declineSpec = (r: MistRfq): ModuleEditorSpec => {
    const runLocked = captureRun();
    return { title: '登记谢绝报价', submitLabel: '登记谢绝', onFilesUploaded: runLocked.noteSelfUpload, fields: [{ ...field('supplierId', '供应商', 'select', true, [emptyOption, ...invited(r)]), optionsOf: () => [emptyOption, ...invited(r)] }, field('declineReason', '谢绝原因', 'textarea'),field('files','谢绝依据原件','files',false)], initialValues: { supplierId: '', declineReason: '', files:'' },
    submit: v => runLocked({ type: 'rfq.quote', payload: { id: r.id, supplierId: text(v, 'supplierId'), declined: true, declineReason: text(v, 'declineReason'), ...(moduleFileIds(v.files).length?{fileIds:moduleFileIds(v.files)}:{}) } }) };
  };
  const inviteSpec = (r: MistRfq): ModuleEditorSpec => {
    const runLocked = captureRun();
    const rest = available.filter(s => !r.supplierIds.includes(s.id)); return { title: '追加邀请供应商', submitLabel: '追加邀请', fields: rest.map(s => field(`s:${s.id}`, `${s.name} · ${s.type}`, 'checkbox', false)), initialValues: Object.fromEntries(rest.map(s => [`s:${s.id}`, false])),
    issue: () => (!canReadSuppliersRef.current ? '当前账号无权选择供应商' : ''),
    submit: v => {
      if (!canReadSuppliersRef.current) throw new Error('当前账号无权选择供应商');
      const liveState = liveWsRef.current.ws?.state ?? liveWsRef.current.state;
      const liveRfq = (liveState ? readRfqs(liveState).find(x => x.id === r.id) : undefined) ?? r;
      const pickedIds = rest.filter(s => v[`s:${s.id}`] === true && !liveRfq.supplierIds.includes(s.id)).map(s => s.id);
      if (!pickedIds.length) throw new Error('请选择尚未邀请的供应商');
      const nowDay = today();
      if (liveState) {
        for (const sid of pickedIds) {
          const sup = liveState.market.suppliers.find(x => x.id === sid);
          if (!sup) throw new Error('所选供应商不存在');
          const unavail = productionSupplierUnavailableReason(sup, nowDay);
          if (unavail) throw new Error(unavail);
          const held = relationHoldReason(liveState, { supplierId: sid }, !canReadSuppliersRef.current);
          if (held) throw new Error(held);
          const archived = supplierRelationArchivedReason(liveState, sid, !canReadSuppliersRef.current);
          if (archived) throw new Error(archived);
        }
      }
      return runLocked({ type: 'rfq.invite', payload: { id: r.id, supplierIds: pickedIds } });
    } }; };
  const awardSpec = (r: MistRfq, row: RfqComparisonRow): ModuleEditorSpec => {
    const runLocked = captureRun();
    const flags = state ? rfqAwardFlags(state, r, row.quote.id, day) : [];
    const liveBlocked = () => {
      const liveState = liveWsRef.current.ws?.state ?? liveWsRef.current.state;
      const nowDay = today();
      const liveRfq = (liveState ? readRfqs(liveState).find(x => x.id === r.id) : undefined) ?? r;
      const liveQuote = liveRfq.quotes.find(q => q.id === row.quote.id) ?? row.quote;
      if (liveQuote.validUntil && liveQuote.validUntil < nowDay) return '报价已过有效期，请重新报价后再定标';
      const liveSup = liveState?.market.suppliers.find(s => s.id === liveQuote.supplierId);
      if (!liveSup) return '供应商不存在';
      return productionSupplierUnavailableReason(liveSup, nowDay)
        || (liveState ? relationHoldReason(liveState, { supplierId: liveSup.id }, !canReadSuppliersRef.current) : '')
        || (liveState ? supplierRelationArchivedReason(liveState, liveSup.id, !canReadSuppliersRef.current) : '');
    };
    return { title: ui`定标 ${canReadSuppliers ? row.quote.supplier : uiText('已隐藏')}`, submitLabel: '定标并生成采购草稿', description: ui`${price(row.quote.price)} ${row.quote.currency}/${uiUnit(r.unit)} · 承诺交期 ${row.quote.promisedDue} · ${uiText(row.quote.terms)}${flags.length ? ` · ${flags.map(f => uiText(f)).join(uiText('；'))}` : ''}`, preserveDescription: true,
      issue: () => liveBlocked() || '',
      fields: [field('reason', '定标理由', 'textarea', flags.length > 0)], initialValues: { reason: '' },
      submit: async v => { const blocked = liveBlocked(); if (blocked) throw new Error(blocked); const saved = await runLocked({ type: 'rfq.award', payload: { id: r.id, quoteId: row.quote.id, reason: text(v, 'reason') } }) as { result?: { purchaseId?: string } } | undefined; if (runLocked.isCurrent() && saved?.result?.purchaseId) onPurchase(saved.result.purchaseId); } }; };
  const editSpec = (r: MistRfq): ModuleEditorSpec => {
    const runLocked = captureRun();
    return { title: '修改询价需求', submitLabel: '保存修改', fields: [field('quantity', uiUnit(r.unit) ? `需求数量（${uiUnit(r.unit)}）` : '需求数量', 'number'), field('due', '需求交期', 'date'), field('deadline', '报价截止日', 'date'), field('reason', '修改原因', 'textarea')], initialValues: { quantity: r.quantity, due: r.due, deadline: r.deadline, reason: '' },
    submit: v => {
      const liveState = liveWsRef.current.ws?.state ?? liveWsRef.current.state;
      const liveRfq = (liveState ? readRfqs(liveState).find(x => x.id === r.id) : undefined) ?? r;
      const rawQty = num(v, 'quantity');
      if (!/^\d{1,12}(\.\d{1,4})?$/.test(rawQty) || !(Number(rawQty) > 0)) throw new Error('需求数量须为大于零的数字（最多 4 位小数）');
      const dueVal = text(v, 'due'), deadlineVal = text(v, 'deadline'), nowDay = today();
      if (!isCalendarDay(dueVal)) throw new Error('需求交期格式无效');
      if (!isCalendarDay(deadlineVal)) throw new Error('报价截止日格式无效');
      if (deadlineVal < nowDay) throw new Error('报价截止日不能早于今天');
      if (deadlineVal > dueVal) throw new Error('报价截止日不能晚于需求交期');
      if (Number(rawQty) === liveRfq.quantity && dueVal === liveRfq.due && deadlineVal === liveRfq.deadline) throw new Error('需求没有变化');
      return runLocked({ type: 'rfq.update', payload: { id: r.id, quantity: rawQty, due: dueVal, deadline: deadlineVal, reason: text(v, 'reason') } });
    } };
  };
  const unawardSpec = (r: MistRfq): ModuleEditorSpec => {
    const runLocked = captureRun();
    return { title: '撤销定标', submitLabel: '撤销定标', submitVariant: 'danger', description: r.award && !r.devId ? `${canReadSuppliers ? r.award.supplier : uiText('已隐藏')} · 采购草稿 ${r.award.purchaseCode} 将作废` : undefined, fields: [field('reason', '撤销原因', 'textarea')], initialValues: { reason: '' }, submit: v => runLocked({ type: 'rfq.unaward', payload: { id: r.id, reason: text(v, 'reason') } }) };
  };
  const reopenSpec = (r: MistRfq): ModuleEditorSpec => {
    const runLocked = captureRun();
    const defaultDue = r.due >= day ? r.due : '';
    return {
      title: '重开询价', submitLabel: '重开',
      fields: [field('deadline', '报价截止日', 'date'), field('due', '需求交期', 'date', !defaultDue), field('reason', '重开原因', 'textarea')],
      initialValues: { deadline: '', due: defaultDue, reason: '' },
      submit: v => {
        const liveState = liveWsRef.current.ws?.state ?? liveWsRef.current.state;
        const liveRfq = (liveState ? readRfqs(liveState).find(x => x.id === r.id) : undefined) ?? r;
        const nowDay = today();
        const deadlineVal = text(v, 'deadline');
        if (!isCalendarDay(deadlineVal)) throw new Error('报价截止日格式无效');
        if (deadlineVal < nowDay) throw new Error('报价截止日不能早于今天');
        const nextDue = text(v, 'due');
        const effectiveDue = nextDue || liveRfq.due;
        if (!isCalendarDay(effectiveDue)) throw new Error('需求交期格式无效');
        if (deadlineVal > effectiveDue) throw new Error('报价截止日不能晚于需求交期');
        return runLocked({ type: 'rfq.reopen', payload: { id: r.id, deadline: deadlineVal, reason: text(v, 'reason'), ...(nextDue && nextDue !== liveRfq.due ? { due: nextDue } : {}) } });
      },
    };
  };
  const cancelSpec = (r: MistRfq): ModuleEditorSpec => {
    const runLocked = captureRun();
    return { title: '取消询价', submitLabel: '取消询价', fields: [field('reason', '取消原因', 'textarea')], initialValues: { reason: '' }, submit: v => runLocked({ type: 'rfq.cancel', payload: { id: r.id, reason: text(v, 'reason') } }) };
  };

  const canSeePrice = can || Boolean(session?.hasPermission('reports:admin'));
  const columns: Column<MistRfq>[] = [
    { key: 'code', header: '询价单', width: 'minmax(200px,2fr)', render: r => <div className="mist-col" style={{ gap: 2 }}><span><Mono preserve>{r.code}</Mono> · {maskRfqText(r.description)}</span><small className="mist-muted">{label(r)}</small></div> },
    { key: 'quotes', header: '报价', width: '120px', hideOnMobile: true, render: r => { const q = rfqCurrentQuotes(r); return <div className="mist-col" style={{ gap: 2 }}><span>{q.filter(x => !x.declined).length} / {r.supplierIds.length}{uiText(" 家")}</span><small className={r.state === 'open' && r.deadline < day ? 'mist-tone-bad' : 'mist-muted'}>{uiText("截止 ")}{r.deadline}</small></div>; } },
    { key: 'best', header: '最低报价', width: 'minmax(130px,1.2fr)', hideOnMobile: true, render: r => { if (isRfqPriceMasked(r, canSeePrice)) return <span className="mist-muted">{uiText('已隐藏')}</span>; const best = state ? rfqComparison(state, r, day).rows.find(x => x.lowest) : undefined; return best ? <div className="mist-col" style={{ gap: 2 }}><span>{price(best.quote.price)} {best.quote.currency}</span><small className="mist-muted">{canReadSuppliers ? best.quote.supplier : uiText('已隐藏')}</small></div> : <span className="mist-muted">{uiText("暂无有效报价")}</span>; } },
    { key: 'state', header: '状态', width: '110px', render: r => <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={STATE_TONE[r.state]}>{RFQ_STATE_LABEL[r.state]}</Pill>{r.award && <small className="mist-muted">{canReadSuppliers ? r.award.supplier : uiText('已隐藏')}</small>}</div> },
  ];
  const detail = selected && state ? <RfqDetail rfq={selected} state={state} day={day} can={can} locked={locked} label={label(selected)} onPurchase={onPurchase} onSupplier={canReadSuppliers ? onSupplier : undefined}
      onQuote={() => open(quoteSpec(selected))} onDecline={() => open(declineSpec(selected))} onInvite={() => open(inviteSpec(selected))} onAward={row => open(awardSpec(selected, row))} onCancel={() => open(cancelSpec(selected))} onEdit={() => open(editSpec(selected))} onUnaward={() => open(unawardSpec(selected))} onReopen={() => open(reopenSpec(selected))} canInvite={canReadSuppliers && available.some(s => !selected.supplierIds.includes(s.id))} />
    : <EmptyState icon={Scale} title={uiText("选择询价单")} compact />;
  return <>
    {preset && presetBlocked && <div className="mist-section"><Banner tone="warn" title={canReadSuppliers ? preset.name : uiText('已隐藏')} preserveTitle preserveText>{uiText(presetBlocked)}</Banner></div>}
    <ListDetail drawerOpen={(drawer||!!selectedId) && !!selected} onDrawerClose={closeRfq} drawerTitle={selected ? `${selected.code} · ${maskRfqText(selected.description)}` : '询价详情'} preserveDrawerTitle={!!selected} drawerSub={selected ? RFQ_STATE_LABEL[selected.state] : undefined}
      list={<Card>
        <CardHeader title={ui`询价比价 · ${all.length}`} tools={can && canReadSuppliers ? <Button variant="primary" icon={Plus} disabled={locked || !!blockedSource} title={uiText(blockedSource || undefined)} onClick={() => open(createSpec())}>{uiText("发起询价")}</Button> : undefined} />
        <DataTable ariaLabel={uiText("询价单列表")} loading={loading} rows={rows.slice(pagination.start, pagination.end)} rowKey={r => r.id} selectedKey={selected?.id} density="comfy" onRowClick={selectRfq} columns={columns}
          empty={needle && all.length ? <EmptyState icon={SearchX} title={uiText("没有符合条件的询价单")} description={uiText("换个关键词试试。")} action={onClearFilter ? <Button onClick={onClearFilter}>{uiText("清除筛选")}</Button> : undefined} /> : <EmptyState icon={Scale} title={ui`还没有${uiText(domain === 'fabric' ? '面料' : '成衣')}询价`} preserveTitle />}
          footer={pagination.pages > 1 ? <Pagination page={pagination.currentPage} pages={pagination.pages} onChange={pagination.setPage} /> : undefined} />
      </Card>}
      detail={detail} />
  </>;
}

function RfqDetail({ rfq: r, state, day, can, locked, label, canInvite, onQuote, onDecline, onInvite, onAward, onCancel, onEdit, onUnaward, onReopen, onPurchase, onSupplier }: {
  rfq: MistRfq; state: MistState; day: string; can: boolean; locked: boolean; label: string; canInvite: boolean;
  onQuote: () => void; onDecline: () => void; onInvite: () => void; onAward: (row: RfqComparisonRow) => void; onCancel: () => void; onEdit: () => void; onUnaward: () => void; onReopen: () => void; onPurchase: (id: string) => void; onSupplier?: (id: string) => void;
}) {
  useInterfaceLanguage();
  const { go } = useNav(), session = useMistSession(), { workspace } = useMistWorkspace();
  const canReadSuppliers = typeof session?.hasPermission === 'function' ? session.hasPermission('suppliers:read') : true;
  const canReadCustomers = typeof session?.hasPermission === 'function' ? session.hasPermission('relations:read') : true;
  const hiddenPartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw?: string, exportPlain = false) => (raw && hiddenPartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenPartyNames, exportPlain ? '已隐藏' : uiText('已隐藏')) : (raw || ''));
  const maskSup = (name?: string) => (!canReadSuppliers ? uiText('已隐藏') : (name || ''));
  const rfqAccess = workspace?.access;
  const meUserId = session?.user?.id || '';
  const isRfqWritable = (() => {
    if (!Array.isArray(rfqAccess?.manageableCustomerIds)) return true;
    if (r.devId) {
      const dev = state.devs.find(d => d.id === r.devId);
      if (!dev) return false;
      if (dev.customerId && rfqAccess.manageableCustomerIds.includes(dev.customerId)) return true;
      if (meUserId && dev.ownerId === meUserId) return true;
      const inTeamViews = (kind: string, recId?: string) =>
        Boolean(recId && Object.values(rfqAccess?.teamViews ?? {}).some(refs => refs?.some(ref => ref.kind === kind && ref.id === recId)));
      if (inTeamViews('development', dev.id)) return true;
      return (state.crm?.opportunities ?? []).some(
        o => ((Boolean(meUserId) && o.ownerId === meUserId) || inTeamViews('opportunity', o.id)) && (o.devIds ?? []).includes(dev.id),
      );
    }
    if (r.orderId) {
      const ord = state.orders.find(o => o.id === r.orderId);
      return isOrderWritableInScope(ord, state, rfqAccess, meUserId);
    }
    return true;
  })();
  const canAct = can && isRfqWritable;
  const canSeePrice = can || (typeof session?.hasPermission === 'function' && session.hasPermission('reports:admin'));
  const priceHidden = isRfqPriceMasked(r, canSeePrice);
  const cmp = rfqComparison(state, r, day), isOpen = r.state === 'open', history = r.quotes.filter(q => q.supersededAt);
  const displayRows: RfqComparisonRow[] = priceHidden
    ? [...cmp.rows]
        .sort((a, b) => Number(a.quote.declined) - Number(b.quote.declined) || (canReadSuppliers ? a.quote.supplier.localeCompare(b.quote.supplier) : a.quote.id.localeCompare(b.quote.id)))
        .map(x => ({ ...x, cnyUnit: null, comparable: false, lowest: false, rank: null }))
    : cmp.rows;
  const pendingIds = r.supplierIds.filter(id => !rfqCurrentQuotes(r).some(q => q.supplierId === id));
  const pendingSupplierRecords = pendingIds.map(id => state.market.suppliers.find(s => s.id === id)).filter((s): s is NonNullable<typeof s> => !!s);
  const pendingSuppliers = pendingIds.map(id => canReadSuppliers ? (state.market.suppliers.find(s => s.id === id)?.name || id) : uiText('已隐藏'));
  const pendingEmails = pendingSupplierRecords.map(s => s.contacts.find(c => c.primary && c.email)?.email || s.contacts.find(c => c.email)?.email).filter((e): e is string => !!e);
  const closedReason = isOpen ? false : `询价单${RFQ_STATE_LABEL[r.state]}`;
  const textContainsHidden = (raw?: string | null) =>
    Boolean(raw && hiddenPartyNames.length && replaceHiddenCounterpartyNames(raw, hiddenPartyNames, '__HIDDEN__') !== raw);
  const textContainsMaskedPlaceholder = (raw?: string | null) =>
    Boolean(raw && (/(?:已隐藏|\bHidden\b)/i.test(raw) || raw.includes(uiText('已隐藏'))));
  const safeEmailDest = maskRfqDestination(state, r.destination, canReadSuppliers, canReadCustomers, false);
  const rfqEmailContainsHidden = (!canReadCustomers || !canReadSuppliers) && (
    textContainsHidden(r.description)
    || textContainsHidden(r.note)
    || textContainsHidden(r.destination)
    || textContainsMaskedPlaceholder(r.description)
    || textContainsMaskedPlaceholder(r.note)
    || textContainsMaskedPlaceholder(r.destination)
    || (Boolean(r.destination) && safeEmailDest !== r.destination)
  );
  const emailReason = closedReason || (!pendingSupplierRecords.length ? '无待报价供应商' : !pendingEmails.length ? '待报价供应商未填邮箱' : rfqEmailContainsHidden ? '当前账号无权查看询价单包含的客户保密信息，暂不可发送询价邮件' : false);
  return <DetailBody data-rfq-detail={r.id} heading={<div><span className="mist-mono mist-muted">{r.code}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(r.description)}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={STATE_TONE[r.state]}>{RFQ_STATE_LABEL[r.state]}</Pill>{isOpen && r.deadline < day && <Pill tone="warn">{uiText("已过报价截止日")}</Pill>}</div>
    {r.award && r.devId && <Banner variant="status" tone="ok" title={ui`已定标 ${maskSup(r.award.supplier)}`} preserveTitle preserveText>{priceHidden ? uiText('已隐藏') : <>{typeof r.award.price === 'number' ? price(r.award.price) : r.award.price} {r.award.currency}/{uiUnit(r.unit)}</>}{r.award.flags.length ? ui`；${r.award.flags.map(f => uiText(f)).join(uiText('；'))}；理由：${maskText(r.award.reason)}` : ''}</Banner>}
    {r.award && !r.devId && <Banner variant="status" tone="ok" title={ui`已定标 ${maskSup(r.award.supplier)}`} preserveTitle preserveText>{uiText("生成采购草稿 ")}<TextLink preserveLabel onClick={() => onPurchase(r.award!.purchaseId)}>{r.award.purchaseCode}</TextLink>{r.award.flags.length ? ui`；${r.award.flags.map(f => uiText(f)).join(uiText('；'))}；理由：${maskText(r.award.reason)}` : ''}{uiText('。')}</Banner>}
    {r.cancelled && <Banner variant="status" tone="neutral" title={uiText("询价已取消")} preserveText>{maskText(r.cancelled.reason)}</Banner>}
    {canAct && isOpen && <ActionBar busy={locked} actions={[
      { label: '登记报价', icon: MessageSquareQuote, onClick: onQuote, primary: true, reason: closedReason, hidden: !canReadSuppliers },
      { label: '登记谢绝', icon: XCircle, onClick: onDecline, reason: closedReason, hidden: !canReadSuppliers },
      { label: '追加邀请', icon: UserPlus, onClick: onInvite, reason: closedReason || (canInvite ? false : '没有其他可合作供应商'), hidden: !canReadSuppliers },
      { label: '修改需求', onClick: onEdit, reason: closedReason },
      { label: '取消询价', icon: Ban, onClick: onCancel, reason: closedReason, hidden: !isOpen },
    ] as ReasonedAction[]} />}
    {canAct && r.state === 'awarded' && (() => { const po = state.fulfillment.purchases.find(x => x.id === r.award?.purchaseId); return <ActionBar busy={locked} actions={[{ label: '撤销定标', onClick: onUnaward, reason: po && !['draft', 'rejected', 'cancelled'].includes(po.state) ? '采购单已提交审批或已批准' : false }] as ReasonedAction[]} />; })()}
    {canAct && r.state === 'cancelled' && <ActionBar busy={locked} actions={[{ label: '重开询价', onClick: onReopen }] as ReasonedAction[]} />}
    {!!r.changes?.length && <DetailBlock title={uiText('变更记录')}>{r.changes.map((c, i) => <div key={`${c.at}:${c.kind}:${i}`} className="mist-note">{safeBusinessDate(c.at)} · {c.actor} · {maskText(c.note)}</div>)}</DetailBlock>}
    <Facts items={[
      { label: r.devId ? '来源开发案' : '来源条目', value: label },
      { label: '需求', value: `${r.quantity} ${uiUnit(r.unit)} · ${uiText(purchaseContent(r))}` },
      { label: '需求交期', value: r.due },
      { label: '交付地点', value: maskRfqDestination(state, r.destination, canReadSuppliers, canReadCustomers, true) },
      { label: '报价截止', value: r.deadline },
      { label: '比价口径', value: priceHidden ? uiText('已隐藏') : cmp.basis === 'cny' ? uiText('单价折人民币（月末汇率）') : ui`仅比较 ${r.currency} 报价（缺月末汇率）` },
    ]} />
    {r.note && <p className="mist-sub">{uiText("技术要求：")}{maskText(r.note)}</p>}
    <DetailBlock title={ui`比价 · ${displayRows.length}`}>
      {displayRows.length ? <DataTable ariaLabel={ui`${r.code} 比价`} rows={displayRows} rowKey={x => x.quote.id} columns={[
        { key: 'supplier', header: '供应商', render: x => <div className="mist-col" style={{ gap: 2 }}>{canReadSuppliers && onSupplier ? <TextLink preserveLabel onClick={() => onSupplier(x.quote.supplierId)}>{x.quote.supplier}</TextLink> : <span>{maskSup(x.quote.supplier)}</span>}<small className="mist-muted">{uiText("评级 ")}{x.grade}</small></div> },
        { key: 'price', header: '单价', align: 'right', render: x => x.quote.declined ? <span className="mist-muted">{uiText("谢绝：")}{maskText(x.quote.declineReason)}</span> : priceHidden ? <span className="mist-muted">{uiText('已隐藏')}</span> : <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span>{price(x.quote.price)} {x.quote.currency}</span><small className="mist-muted">{uiText(x.cnyUnit !== null && x.quote.currency !== 'CNY' ? `≈ ${price(x.cnyUnit)} CNY` : x.comparable ? '' : '缺汇率，未比价')}</small></div> },
        { key: 'terms', header: '交期 / 条件', render: x => x.quote.declined ? null : <div className="mist-col" style={{ gap: 2 }}><span className={x.late ? 'mist-tone-bad' : undefined}>{x.quote.promisedDue}{uiText(x.late ? '（晚于需求）' : '')}</span><small className={x.moqOver ? 'mist-tone-bad' : 'mist-muted'}>MOQ {x.quote.moq || uiText('无')} · {maskText(x.quote.terms)}</small><small className={x.valid ? 'mist-muted' : 'mist-tone-bad'}>{uiText("有效至 ")}{x.quote.validUntil}</small></div> },
        { key: 'rank', header: '排名', render: x => priceHidden ? <span className="mist-muted">—</span> : x.lowest ? <Pill tone="ok">{uiText("最低价")}</Pill> : x.rank ? (interfaceLocale() === 'en-US' ? `#${x.rank}` : `第 ${x.rank}`) : <span className="mist-muted">—</span> },
        ...(canAct && canReadSuppliers && isOpen && !priceHidden ? [{ key: 'act', header: '', align: 'right' as const, render: (x: RfqComparisonRow) => { if (!x.valid) return null; const sup = state.market.suppliers.find(s => s.id === x.quote.supplierId); const awardBlocked = !sup ? '供应商不存在' : (productionSupplierUnavailableReason(sup, day) || relationHoldReason(state, { supplierId: sup.id }) || supplierRelationArchivedReason(state, sup.id)); return <Button size="sm" icon={Award} disabled={locked || !!awardBlocked} title={awardBlocked ? uiText(awardBlocked) : undefined} aria-label={ui`定标 ${maskSup(x.quote.supplier)}`} onClick={() => onAward(x)}>{uiText("定标")}</Button>; } }] : []),
      ]} /> : <span className="mist-note">{uiText("还没有报价。")}</span>}
      {displayRows.filter(x=>x.quote.fileIds?.length).map(x=><div key={x.quote.id} className="mist-col" style={{gap:4}}><small className="mist-muted">{maskSup(x.quote.supplier)}</small><RecordFiles ids={x.quote.fileIds}/></div>)}
      {isOpen && pendingSuppliers.length > 0 && <span className="mist-note">{uiText("待报价：")}{pendingSuppliers.join(interfaceLocale() === 'en-US' ? ', ' : '、')}</span>}
      <ActionBar busy={locked} actions={[
        { label: '导出比价表', icon: Download, onClick: () => {
          const safeDest = maskRfqDestination(state, r.destination, canReadSuppliers, canReadCustomers, false);
          return downloadModuleXlsx(`${r.code}-比价.xlsx`, [{ name: '比价', headers: ['供应商', '评级', '单价', '币种', '折人民币', 'MOQ', '承诺交期', '付款条件', '有效期', '排名', '备注'], rows: displayRows.map(x => [canReadSuppliers ? x.quote.supplier : '已隐藏', x.grade, x.quote.declined ? '' : priceHidden ? '已隐藏' : x.quote.price, x.quote.declined || priceHidden ? '' : x.quote.currency, x.quote.declined ? '' : priceHidden ? '已隐藏' : (x.cnyUnit ?? ''), x.quote.moq || '', x.quote.promisedDue, maskText(x.quote.terms, true), x.quote.validUntil, priceHidden ? '—' : x.lowest ? '最低价' : x.rank ?? '', x.quote.declined ? '谢绝：' + maskText(x.quote.declineReason, true) : [x.late ? '晚于需求交期' : '', x.moqOver ? 'MOQ 超出需求' : '', x.valid ? '' : '报价已过期'].filter(Boolean).join('；')]) }, { name: '需求', headers: ['项目', '内容'], rows: [['询价单', r.code], ['来源条目', maskText(rfqSourceLabel(state, r), true)], ['需求', `${r.quantity} ${r.unit} · ${maskText(r.description, true)}`], ['需求交期', r.due], ['交付地点', safeDest], ['报价截止', r.deadline]] }]);
        }, reason: !displayRows.length ? '还没有报价' : false },
        { label: '用邮箱发询价函', icon: Send, onClick: () => { if (rfqEmailContainsHidden) return; const safeDesc = maskText(r.description, true); const safeNote = maskText(r.note, true); setComposeIntent({ to: pendingEmails.join(', '), subject: `询价 ${r.code} · ${safeDesc}`, body: `您好，\n\n请就以下需求报价：\n品名 / 规格：${safeDesc}\n数量：${r.quantity} ${r.unit}\n需求交期：${r.due}\n交付地点：${safeEmailDest}\n报价币种：${r.currency}\n请于 ${r.deadline} 前回复单价、MOQ、交期与付款条件。${safeNote ? '\n\n' + safeNote : ''}\n`, links: [{ kind: 'rfq', id: r.id }] }, composeIntentScope(session, workspace?.id)); go('emails'); }, reason: emailReason, hidden: !canAct || !canReadSuppliers || session.canAccessView?.(AppView.Emails) === false, hoverOnly: true },
      ] as ReasonedAction[]} />
    </DetailBlock>
    {history.length > 0 && <DetailBlock title={ui`历史报价 · ${history.length}`}><div className="mist-col">{history.map(q => <div key={q.id} className="mist-col" style={{gap:4}}><small className="mist-muted">{maskSup(q.supplier)} · {q.declined ? <>{uiText('谢绝：')}{maskText(q.declineReason)}</> : priceHidden ? `${uiText('已隐藏')} · ${uiText('交期')} ${q.promisedDue}` : `${price(q.price)} ${q.currency} · ${uiText('交期')} ${q.promisedDue}`} · {shortWhen(q.at)}，{shortWhen(q.supersededAt!)}{uiText(" 更新")}</small>{!!q.fileIds?.length&&<RecordFiles ids={q.fileIds}/>}</div>)}</div></DetailBlock>}
    <DetailBlock title={uiText("记录")}><Events entity="procurement" id={r.id} /></DetailBlock>
  </DetailBody>;
}
