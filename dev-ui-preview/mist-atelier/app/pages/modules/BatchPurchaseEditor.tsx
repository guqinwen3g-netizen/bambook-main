/** 多选合并建单：同一供应商、同一采购类型的多个订单条目一次合成一份对外 PO 草稿。 */
import { addToMapRounded, mapNumber } from '../../../../../server/src/shared/numericMap';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import React from 'react';
import { CheckSquare, Layers, Square } from 'lucide-react';
import {
  BackLink,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DataTable,
  Dropdown,
  EmptyState,
  Field,
  FormGrid,
  FormSection,
  MistPage,
  Mono,
  PageHeader,
  Pill,
  SearchField,
  Select,
  TextArea,
  TextInput,
  useToast,
  type Column,
} from '../../../../../components/mist';
import type { MistCommand, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { MistCommandError, purchaseLineAmountMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { assertGarmentProcurement, garmentFinishedPurchaseProblem } from '../../../../../server/src/shared/mistInternalFabric';
import { fabricStageWeighed, type FabricStageTerms } from '../../../../../server/src/shared/mistFabricStage';
import { isDomesticSupplier, procurementCurrencyProblem } from '../../../../../server/src/shared/mistProcurementCurrency';
import { productionSupplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import { isRevisionConflictError } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { CURRENCIES, SUPPLIER_PAYMENT_TERMS, UNITS, localizedUnitOptions } from '../../runtime/tradeOptions';
import { OptionInput } from '../OptionInput';
import { PresetTextInput } from './SpecInputs';
import { useUnsavedGuard } from './useUnsavedGuard';
import { useImeEnterGuard } from './useImeEnterGuard';
import { useOptionalMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { parsePurchaseContent, purchaseChoices, sourceOrderBlocker } from './purchaseContent';
import { emptyOption, today } from './fulfillmentKit';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

type Domain = 'garment' | 'fabric';
type Entry = 'purchase' | 'processing';
type LineDraft = {
  checked: boolean;
  orderId: string;
  orderCode: string;
  orderDue: string;
  lineId: string;
  style: string;
  name: string;
  lineDue: string;
  lineNote: string;
  orderQty: number;
  purchasedQty: number;
  remainingQty: number;
  description: string;
  quantity: string;
  unit: string;
  kgPerMetre: string;
  price: string;
};

function safePurchaseLineMinor(q: number, p: number): number | null {
  if (!Number.isFinite(q) || q <= 0 || !Number.isFinite(p) || p <= 0) return null;
  try {
    return purchaseLineAmountMinor(q, p);
  } catch {
    return null;
  }
}

function factoryDue(orderDue: string | undefined, day: string) {
  if (!orderDue || !isCalendarDay(orderDue)) return day;
  const ms = Date.parse(orderDue + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return day;
  const due = new Date(ms - 10 * 86400000).toISOString().slice(0, 10);
  return due > day ? due : day;
}

/** 根据供应商档案默认币种及同供应商最近采购单，推导合并采购的默认币种与常用付款条件。 */
export function supplierBatchDefaults(state: MistState, supplierId: string, hiddenTokens?: readonly string[]): { currency?: string; terms?: string } {
  const supplier = state.market.suppliers.find(s => s.id === supplierId);
  if (!supplier) return {};
  const recent = (state.fulfillment?.purchases ?? [])
    .filter(p => p.supplierId === supplierId && p.state !== 'cancelled')
    .slice()
    .reverse()
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const rawDefault = (supplier.defaultCurrency || '').trim().toUpperCase();
  let currency: string | undefined;
  if (/^[A-Z]{3}$/.test(rawDefault) && !procurementCurrencyProblem(supplier, rawDefault)) {
    currency = rawDefault;
  } else if (isDomesticSupplier(supplier)) {
    currency = 'CNY';
  } else {
    const recentCur = recent.find(p => /^[A-Z]{3}$/.test((p.currency || '').trim().toUpperCase()) && !procurementCurrencyProblem(supplier, p.currency))?.currency;
    if (recentCur) currency = recentCur.trim().toUpperCase();
  }
  const terms = recent.find(p => {
    const t = p.terms?.trim();
    if (!t) return false;
    if (hiddenTokens?.length && replaceHiddenCounterpartyNames(t, hiddenTokens, '__HIDDEN__') !== t) return false;
    return true;
  })?.terms?.trim();
  return { currency, terms };
}

export function BatchPurchaseEditor({
  state,
  domain,
  entry,
  day,
  initialOrderId,
  initialLineId,
  run,
  onCancel,
  onCreated,
}: {
  state: MistState;
  domain: Domain;
  entry: Entry;
  day: string;
  initialOrderId?: string;
  initialLineId?: string;
  run: (command: MistCommand, options?: { expectedRevision?: number }) => Promise<{ result: Record<string, unknown>; revision?: number }>;
  onCancel: () => void;
  onCreated: (id: string, kind: 'material' | 'finished' | 'processing') => void;
}) {
  useInterfaceLanguage();
  const ime = useImeEnterGuard();
  const toast = useToast();
  const mistWorkspace = useOptionalMistWorkspace();
  const mistWorkspaceRef = React.useRef(mistWorkspace);
  mistWorkspaceRef.current = mistWorkspace;
  const mistSession = useOptionalMistSession();
  const mistSessionRef = React.useRef(mistSession);
  mistSessionRef.current = mistSession;
  const canWrite = !mistSession || typeof mistSession.hasPermission !== 'function' || mistSession.hasPermission('procurement:write');
  const canReadCustomers = !mistSession || typeof mistSession.hasPermission !== 'function' || mistSession.hasPermission('relations:read');
  const canReadSuppliers = !mistSession || typeof mistSession.hasPermission !== 'function' || mistSession.hasPermission('suppliers:read');
  const hiddenBatchTokens = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskBatchText = React.useCallback(
    (raw?: string | null) => (raw && hiddenBatchTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenBatchTokens, uiText('已隐藏')) : (raw || '')),
    [hiddenBatchTokens],
  );
  const stripBatchSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, hiddenBatchTokens, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenBatchTokens, canReadCustomers, canReadSuppliers],
  );
  const workspaceScopeKey = `${mistSession?.sessionKey ?? mistSession?.user?.id ?? ''}\0${mistWorkspace?.workspace?.id ?? ''}`;
  const scopeKey = `${workspaceScopeKey}\0${domain}\0${entry}\0${initialOrderId ?? ''}\0${initialLineId ?? ''}`;
  const renderedRevision = validRevision(mistWorkspace?.workspace?.revision);
  const latestRenderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  latestRenderedRevisionRef.current = renderedRevision;
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const mountedRef = React.useRef(true);
  const busyRef = React.useRef(false);
  const activeWorkspaceScopeRef = React.useRef(workspaceScopeKey);
  const activeScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const initialLiveRev = validRevision(mistWorkspace?.getLiveRevision?.());
  const openedRevisionRef = React.useRef<number | undefined>(
    initialLiveRev !== undefined && renderedRevision !== undefined
      ? Math.max(initialLiveRev, renderedRevision)
      : (initialLiveRev ?? renderedRevision),
  );
  const prevLayoutScopeRef = React.useRef(scopeKey);

  const computeLiveRevision = () => {
    const fromGetter = validRevision(mistWorkspaceRef.current?.getLiveRevision?.());
    const fromProp = activeWorkspaceScopeRef.current === workspaceScopeKey ? latestRenderedRevisionRef.current : renderedRevisionRef.current;
    const fromWorkspace = fromGetter !== undefined && fromProp !== undefined
      ? Math.max(fromGetter, fromProp)
      : (fromGetter ?? fromProp);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined
      ? Math.max(fromWorkspace, fromReceipt)
      : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const resolveSubmitRevision = () => {
    const opened = validRevision(openedRevisionRef.current);
    const consumed = consumedRevisionRef.current;
    if (opened !== undefined && (consumed === undefined || opened > consumed)) return opened;
    return computeLiveRevision();
  };
  React.useLayoutEffect(() => {
    renderedRevisionRef.current = renderedRevision;
    if (activeWorkspaceScopeRef.current !== workspaceScopeKey) {
      activeWorkspaceScopeRef.current = workspaceScopeKey;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      openedRevisionRef.current = computeLiveRevision();
    }
    if (
      renderedRevision !== undefined &&
      consumedRevisionRef.current !== undefined &&
      renderedRevision > consumedRevisionRef.current
    ) {
      consumedRevisionRef.current = undefined;
    }
    if (activeScopeRef.current !== scopeKey) {
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      busyRef.current = false;
      openedRevisionRef.current = computeLiveRevision();
    }
    if (
      openedRevisionRef.current !== undefined &&
      consumedRevisionRef.current !== undefined &&
      openedRevisionRef.current <= consumedRevisionRef.current
    ) {
      openedRevisionRef.current = undefined;
    }
    if (openedRevisionRef.current === undefined) {
      const nextLive = computeLiveRevision();
      if (nextLive !== undefined) openedRevisionRef.current = nextLive;
    }
  }, [workspaceScopeKey, scopeKey, renderedRevision]);
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    const rev = validRevision((result as { revision?: unknown } | null | undefined)?.revision);
    if (rev !== undefined) {
      if (consumedRevisionRef.current !== undefined && rev > consumedRevisionRef.current) {
        consumedRevisionRef.current = undefined;
      }
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined
        ? rev
        : Math.max(lastReceiptRevisionRef.current, rev);
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined
        ? usedRevision
        : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const eligibleOrders = React.useMemo(
    () => state.orders.filter(o => o.type === domain && !sourceOrderBlocker(o) && isOrderWritableInScope(o, state, mistWorkspace?.workspace?.access, mistSession?.user?.id || '')),
    [state, state.orders, domain, mistWorkspace?.workspace?.access, mistSession?.user?.id],
  );
  const eligibleOrderMap = React.useMemo(() => new Map(eligibleOrders.map(o => [o.id, o])), [eligibleOrders]);
  const [orderFilter, setOrderFilter] = React.useState<string>(() =>
    initialOrderId && eligibleOrderMap.has(initialOrderId) ? initialOrderId : 'all',
  );
  const choices = React.useMemo(() => purchaseChoices(domain), [domain]);
  const defaultKind = entry === 'processing' ? 'processing' : domain === 'fabric' ? 'finished' : choices[0]?.value || '';
  const [kindChoice, setKindChoice] = React.useState(defaultKind);
  const [supplierId, setSupplierId] = React.useState('');
  const [currency, setCurrency] = React.useState('CNY');
  const [currencyTouched, setCurrencyTouched] = React.useState(false);
  const [due, setDue] = React.useState(() => {
    const order = initialOrderId ? eligibleOrderMap.get(initialOrderId) : eligibleOrders[0];
    return factoryDue(order?.due, today());
  });
  const [terms, setTerms] = React.useState('');
  const [termsTouched, setTermsTouched] = React.useState(false);
  const [destination, setDestination] = React.useState('');
  const [note, setNote] = React.useState('');
  const [iqcRequired, setIqcRequired] = React.useState(false);
  const [lossPercent, setLossPercent] = React.useState('');
  const [intermediate, setIntermediate] = React.useState(false);
  const [deliverToSupplierId, setDeliverToSupplierId] = React.useState('');
  const [showFulfilled, setShowFulfilled] = React.useState(false);
  const [lineQuery, setLineQuery] = React.useState('');
  const [batchPrice, setBatchPrice] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [dirty, setDirty] = React.useState(false);
  const hasPending = Boolean(mistWorkspace?.pending || mistWorkspace?.pendingCreate);
  const workspaceLocked = Boolean(mistWorkspace?.saving || hasPending);
  const formLocked = busy || workspaceLocked || !canWrite;
  const unsaved = useUnsavedGuard({ dirty: dirty && canWrite && !hasPending });
  const prevCanWriteRef = React.useRef(canWrite);
  const onCancelRef = React.useRef(onCancel);
  onCancelRef.current = onCancel;
  const unsavedReleaseRef = React.useRef(unsaved.release);
  unsavedReleaseRef.current = unsaved.release;
  React.useEffect(() => {
    if (busy || busyRef.current || workspaceLocked) return;
    const had = prevCanWriteRef.current;
    prevCanWriteRef.current = canWrite;
    if (had && !canWrite) {
      unsavedReleaseRef.current();
      onCancelRef.current();
    }
  }, [canWrite, busy, workspaceLocked]);
  React.useEffect(() => {
    if (!canReadSuppliers) {
      if (supplierId) setSupplierId('');
      if (deliverToSupplierId) setDeliverToSupplierId('');
    }
  }, [canReadSuppliers, supplierId, deliverToSupplierId]);
  React.useLayoutEffect(() => {
    if (prevLayoutScopeRef.current === scopeKey) return;
    prevLayoutScopeRef.current = scopeKey;
    busyRef.current = false;
    setBusy(false);
    setError('');
  }, [scopeKey]);

  const purchasedByLine = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const p of state.fulfillment?.purchases ?? []) {
      if (p.state === 'cancelled' || p.stageTerms?.intermediate || p.kind === 'material') continue;
      addToMapRounded(map, p.lineId, p.quantity, 4);
    }
    return map;
  }, [state.fulfillment?.purchases]);

  const [rows, setRows] = React.useState<LineDraft[]>(() =>
    state.orderLines
      .filter(line => eligibleOrderMap.has(line.orderId))
      .map(line => {
        const order = eligibleOrderMap.get(line.orderId)!;
        const extra = line as { due?: string; note?: string };
        const lineDue = typeof extra.due === 'string' ? extra.due.trim() : '';
        const lineNote = typeof extra.note === 'string' ? extra.note.trim() : '';
        const purchasedQty = mapNumber(purchasedByLine, line.id);
        const remainingQty = Math.max(0, Math.round((line.qty - purchasedQty) * 10000) / 10000);
        const precheck = initialLineId ? line.id === initialLineId : initialOrderId ? line.orderId === initialOrderId && remainingQty > 0 : false;
        return {
          checked: precheck,
          orderId: order.id,
          orderCode: order.code,
          orderDue: order.due,
          lineId: line.id,
          style: line.style || '',
          name: line.name,
          lineDue,
          lineNote,
          orderQty: line.qty,
          purchasedQty,
          remainingQty,
          description: line.style && !line.name.includes(line.style) ? `${line.style} ${line.name}` : line.name,
          quantity: String(remainingQty > 0 ? remainingQty : line.qty),
          unit: line.unit || '',
          kgPerMetre: '',
          price: '',
        };
      }),
  );

  const suppliers = React.useMemo(
    () => canReadSuppliers
      ? state.market.suppliers.filter(s => !productionSupplierUnavailableReason(s, day) && !relationHoldReason(state, { supplierId: s.id }) && !supplierRelationArchivedReason(state, s.id)).map(s => ({ value: s.id, label: s.name, preserveLabel: true }))
      : [],
    [state, state.market.suppliers, day, canReadSuppliers],
  );
  const orderScopedRows = orderFilter === 'all' ? rows : rows.filter(r => r.orderId === orderFilter);
  const isMaterialMode = kindChoice.startsWith('material:');
  const isFabricGreige = domain === 'fabric' && kindChoice === 'material:greige';
  const isFabricProcessing = domain === 'fabric' && kindChoice === 'processing';
  const canDeliverToSupplier = isFabricGreige || (isFabricProcessing && intermediate);
  const rowIsWeighedGreige = (row: Pick<LineDraft, 'unit'>) =>
    isFabricGreige && fabricStageWeighed({ domain: 'fabric', kind: 'material', materialKind: 'greige', unit: row.unit });
  const handleKindChange = (nextKind: string) => {
    setKindChoice(nextKind);
    setDirty(true);
    const nextIntermediate = nextKind === 'processing' ? intermediate : false;
    if (nextKind !== 'processing') {
      setLossPercent('');
      setIntermediate(false);
    }
    if (domain === 'fabric' && nextKind !== 'material:greige' && !(nextKind === 'processing' && nextIntermediate)) {
      setDeliverToSupplierId('');
    }
  };
  const handleIntermediateChange = (checked: boolean) => {
    setIntermediate(checked);
    setDirty(true);
    if (!checked && !isFabricGreige) setDeliverToSupplierId('');
  };
  const hiddenFulfilledCount = isMaterialMode || showFulfilled ? 0 : orderScopedRows.filter(r => r.remainingQty <= 0 && !r.checked).length;
  const baseVisibleRows = isMaterialMode || showFulfilled ? orderScopedRows : orderScopedRows.filter(r => r.remainingQty > 0 || r.checked);
  const lineNeedle = lineQuery.trim().toLowerCase();
  const visibleRows = lineNeedle
    ? baseVisibleRows.filter(r => `${r.orderCode} ${stripBatchSearch(r.style)} ${stripBatchSearch(r.name)} ${stripBatchSearch(r.description)} ${stripBatchSearch(r.lineNote)}`.toLowerCase().includes(lineNeedle))
    : baseVisibleRows;
  const selectedRows = rows.filter(r => r.checked);

  const handleSupplierChange = (nextSupplierId: string) => {
    setDirty(true);
    setSupplierId(nextSupplierId);
    if (!nextSupplierId) {
      if (!currencyTouched) setCurrency('CNY');
      if (!termsTouched) setTerms('');
      return;
    }
    const defaults = supplierBatchDefaults(state, nextSupplierId, hiddenBatchTokens);
    if (!currencyTouched) {
      setCurrency(defaults.currency || 'CNY');
    }
    if (!termsTouched) {
      const safeTerms = defaults.terms && maskBatchText(defaults.terms) === defaults.terms ? defaults.terms : '';
      setTerms(safeTerms);
    }
  };

  const applyBatchPrice = () => {
    const num = Number(batchPrice);
    if (!selectedRows.length || !Number.isFinite(num) || num <= 0) return;
    const priceText = batchPrice.trim();
    setDirty(true);
    setRows(prev => prev.map(row => row.checked ? { ...row, price: priceText } : row));
    toast(ui`已为 ${selectedRows.length} 个已选条目填入单价 ${priceText} ${currency}`);
  };

  const updateRow = (lineId: string, patch: Partial<LineDraft>) => {
    setDirty(true);
    setRows(prev => prev.map(row => row.lineId === lineId ? { ...row, ...patch } : row));
  };
  const toggleVisible = (checked: boolean) => {
    const visibleIds = new Set(visibleRows.map(r => r.lineId));
    setDirty(true);
    setRows(prev => prev.map(row => visibleIds.has(row.lineId) ? { ...row, checked } : row));
  };

  const totalAmount = selectedRows.reduce((sum, row) => {
    const minor = safePurchaseLineMinor(Number(row.quantity), Number(row.price));
    return minor !== null ? sum + minor : sum;
  }, 0) / 100;

  const liveIssue = React.useMemo(() => {
    if (supplierId && relationHoldReason(state, { supplierId }, !canReadSuppliers)) return '供应商往来已冻结';
    const archived = supplierId ? supplierRelationArchivedReason(state, supplierId, !canReadSuppliers) : '';
    if (archived) return archived;
    const supplier = state.market.suppliers.find(s => s.id === supplierId);
    const todayDay = today();
    if (supplier && productionSupplierUnavailableReason(supplier, todayDay)) return productionSupplierUnavailableReason(supplier, todayDay);
    if (canDeliverToSupplier && deliverToSupplierId) {
      const destSup = state.market.suppliers.find(s => s.id === deliverToSupplierId);
      if (!destSup) return '发往工厂不存在';
      const destUnavail = productionSupplierUnavailableReason(destSup, todayDay);
      if (destUnavail) return destUnavail;
      const destHeld = relationHoldReason(state, { supplierId: deliverToSupplierId }, !canReadSuppliers);
      if (destHeld) return destHeld;
      const destArchived = supplierRelationArchivedReason(state, deliverToSupplierId, !canReadSuppliers);
      if (destArchived) return destArchived;
    }
    if (supplier && currency) {
      const currencyProblem = procurementCurrencyProblem(canReadSuppliers ? supplier : { ...supplier, name: uiText('该供应商') }, currency);
      if (currencyProblem) return currencyProblem;
    }
    if (!kindChoice || !selectedRows.length) return '';
    try {
      const parsed = parsePurchaseContent(kindChoice, domain);
      for (const row of selectedRows) {
        const order = state.orders.find(o => o.id === row.orderId);
        const line = state.orderLines.find(l => l.id === row.lineId);
        if (!order || !line) continue;
        assertGarmentProcurement(order, line, parsed.kind, parsed.kind === 'material' ? parsed.materialKind : undefined, state);
      }
      return '';
    } catch (e) {
      return e instanceof MistCommandError ? maskBatchText(e.message) : '';
    }
  }, [state, supplierId, currency, kindChoice, domain, selectedRows, canReadSuppliers, canDeliverToSupplier, deliverToSupplierId, maskBatchText]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || busyRef.current || workspaceLocked) return;
    const liveSession = mistSessionRef.current;
    if (liveSession && typeof liveSession.hasPermission === 'function' && !liveSession.hasPermission('procurement:write')) {
      setError('当前账号没有采购写权限');
      return;
    }
    const capturedScope = activeScopeRef.current;
    const capturedEpoch = scopeEpochRef.current;
    const isCurrent = () => mountedRef.current && scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope;
    setError('');
    let released = false;
    try {
      if (selectedRows.length < 2) throw new Error('合并采购至少勾选 2 个订单条目');
      if (!kindChoice) throw new Error('请选择采购内容');
      const supplier = canReadSuppliers ? state.market.suppliers.find(s => s.id === supplierId) : undefined;
      if (!supplier) throw new Error('请选择供应商');
      const todayDay = today();
      const supUnavail = productionSupplierUnavailableReason(supplier, todayDay);
      if (supUnavail) throw new Error(supUnavail);
      const held = relationHoldReason(state, { supplierId: supplier.id }, !canReadSuppliers);
      if (held) throw new Error(held);
      const archived = supplierRelationArchivedReason(state, supplier.id, !canReadSuppliers);
      if (archived) throw new Error(archived);
      if (canDeliverToSupplier && deliverToSupplierId) {
        const destSup = state.market.suppliers.find(s => s.id === deliverToSupplierId);
        if (!destSup) throw new Error('发往工厂不存在，请重新选择');
        const destUnavail = productionSupplierUnavailableReason(destSup, todayDay);
        if (destUnavail) throw new Error(destUnavail);
        const destHeld = relationHoldReason(state, { supplierId: deliverToSupplierId }, !canReadSuppliers);
        if (destHeld) throw new Error(destHeld);
        const destArchived = supplierRelationArchivedReason(state, deliverToSupplierId, !canReadSuppliers);
        if (destArchived) throw new Error(destArchived);
      }
      const currencyProblem = procurementCurrencyProblem(canReadSuppliers ? supplier : { ...supplier, name: uiText('该供应商') }, currency);
      if (currencyProblem) throw new Error(currencyProblem);
      if (!due.trim() || !isCalendarDay(due.trim())) throw new Error('要求交期须为有效日期（YYYY-MM-DD）');
      if (!terms.trim()) throw new Error('请填写付款条件');
      if (!destination.trim()) throw new Error('请填写主要交付地点');
      const { kind, materialKind } = parsePurchaseContent(kindChoice, domain);
      const fabricProc = domain === 'fabric' && kind === 'processing';
      const fabricGreige = domain === 'fabric' && kind === 'material' && materialKind === 'greige';
      let parsedLoss: number | undefined;
      if (fabricProc && lossPercent.trim() !== '') {
        parsedLoss = Number(lossPercent);
        if (!Number.isFinite(parsedLoss) || parsedLoss < 0 || parsedLoss > 50) {
          throw new Error(uiText('约定加工损耗须在 0–50 之间'));
        }
      }
      const deliverable = fabricGreige || (fabricProc && intermediate);
      const commonDeliverTo = deliverable && deliverToSupplierId ? deliverToSupplierId : undefined;
      const items = selectedRows.map(row => {
        const order = state.orders.find(o => o.id === row.orderId);
        const line = state.orderLines.find(l => l.id === row.lineId);
        if (!order || !line) throw new Error(`来源条目 ${row.orderCode} 不可用`);
        const safeRowName = maskBatchText(row.name);
        const qtyRaw = row.quantity.trim(), priceRaw = row.price.trim();
        const quantity = Number(qtyRaw), price = Number(priceRaw);
        if (!/^\d+(?:\.\d{1,4})?$/.test(qtyRaw) || !Number.isFinite(quantity) || quantity <= 0) throw new Error(`请填写 ${row.orderCode} ${safeRowName} 的有效数量（最多四位小数）`);
        if (!/^\d+(?:\.\d{1,4})?$/.test(priceRaw) || !Number.isFinite(price) || price <= 0) throw new Error(`请填写 ${row.orderCode} ${safeRowName} 的有效单价（最多四位小数）`);
        purchaseLineAmountMinor(quantity, price);
        const rowUnit = row.unit.trim();
        if (!rowUnit) throw new Error(`请填写 ${row.orderCode} ${safeRowName} 的计量单位`);
        const finishedProblem = garmentFinishedPurchaseProblem(order, line, kind, rowUnit, quantity);
        if (finishedProblem) throw new Error(maskBatchText(finishedProblem));
        const weighed = fabricStageWeighed({ domain, kind, materialKind, unit: rowUnit });
        let kgPerMetreValue: number | undefined;
        if (weighed) {
          kgPerMetreValue = Number(row.kgPerMetre);
          if (!row.kgPerMetre.trim() || !Number.isFinite(kgPerMetreValue) || kgPerMetreValue <= 0) {
            throw new Error(`${row.orderCode} ${safeRowName}：${uiText('按公斤采购的坯布须填写每米重量（公斤/米）')}`);
          }
          if (kgPerMetreValue < 0.01 || kgPerMetreValue > 10) {
            throw new Error(`${row.orderCode} ${safeRowName}：${uiText('每米坯布重量须在 0.01–10 之间')}`);
          }
        }
        const stageTerms: FabricStageTerms = {
          ...(kgPerMetreValue !== undefined ? { kgPerMetre: kgPerMetreValue } : {}),
          ...(parsedLoss !== undefined ? { lossPercent: parsedLoss } : {}),
          ...(fabricProc && intermediate ? { intermediate: true } : {}),
          ...(commonDeliverTo ? { deliverToSupplierId: commonDeliverTo } : {}),
        };
        const rawDefaultDesc = line.style && !line.name.includes(line.style) ? `${line.style} ${line.name}` : line.name;
        const descriptionProtected = maskBatchText(rawDefaultDesc) !== rawDefaultDesc;
        return {
          orderId: row.orderId,
          lineId: row.lineId,
          description: descriptionProtected ? rawDefaultDesc : (row.description.trim() || row.name),
          quantity,
          unit: rowUnit,
          price,
          ...(Object.keys(stageTerms).length ? { stageTerms } : {}),
        };
      });
      const expectedRevision = resolveSubmitRevision();
      const command: MistCommand = {
        type: 'fulfillment.procurement.saveBatch',
        payload: {
          kind,
          ...(kind === 'material' ? { materialKind } : {}),
          ...(kind === 'material' && iqcRequired ? { iqcRequired: true } : {}),
          supplierId: supplier.id,
          supplier: supplier.name,
          currency: currency.trim().toUpperCase(),
          due: due.trim(),
          terms: terms.trim(),
          destination: destination.trim(),
          note: note.trim(),
          fileIds: [],
          items,
        },
      };
      busyRef.current = true;
      setBusy(true);
      if (dirty) {
        unsaved.release();
        released = true;
      }
      const res = await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
      if (!isCurrent()) return;
      noteReceiptRevision(res, expectedRevision);
      openedRevisionRef.current = computeLiveRevision();
      const groupCode = String(res.result.groupCode || '');
      const id = String(res.result.id || '');
      unsaved.release();
      setDirty(false);
      toast(groupCode ? `已生成合并采购草稿 ${groupCode}（共 ${items.length} 项）` : `已生成合并采购草稿（共 ${items.length} 项）`);
      if (id) onCreated(id, kind);
      else onCancel();
    } catch (e) {
      if (isCurrent()) {
        if (isRevisionConflictError(e)) {
          consumedRevisionRef.current = undefined;
          const refreshed = computeLiveRevision();
          if (refreshed !== undefined) openedRevisionRef.current = refreshed;
        }
        if (released) unsaved.restore();
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope) {
        busyRef.current = false;
      }
      if (isCurrent()) setBusy(false);
    }
  };

  const columns: Column<LineDraft>[] = [
    {
      key: 'pick',
      header: '',
      width: '36px',
      render: row => {
        const safeName = maskBatchText(row.name);
        return (
        <Checkbox
          aria-label={row.lineDue ? `${uiText('选择')} ${row.orderCode} ${safeName} ${ui`交期 ${row.lineDue}`}` : `${uiText('选择')} ${row.orderCode} ${safeName}`}
          preserveAriaLabel
          disabled={formLocked}
          checked={row.checked}
          onChange={checked => updateRow(row.lineId, { checked })}
        />
        );
      },
    },
    {
      key: 'order',
      header: '订单 / 款号',
      width: 'minmax(144px, 1.25fr)',
      render: row => (
        <div className="mist-col" style={{ gap: 2 }}>
          <Mono>{row.orderCode}</Mono>
          <small className="mist-muted">{maskBatchText(row.style || row.name)}</small>
          {(row.lineDue || row.lineNote) && (() => {
            const cleanNote = maskBatchText(row.lineNote).trim().replace(/^[\s·]+|[\s·]+$/g, '');
            const identity = [row.lineDue ? ui`交期 ${row.lineDue}` : '', cleanNote].filter(Boolean).join(' · ');
            return identity ? (
              <small
                className="mist-muted"
                data-line-identity
                title={identity}
                style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}
              >
                {identity}
              </small>
            ) : null;
          })()}
          {!isMaterialMode && row.purchasedQty > 0 && (
            <small className={row.remainingQty <= 0 ? 'mist-tone-warn' : 'mist-muted'}>
              {row.remainingQty <= 0 ? ui`已采满 ${row.purchasedQty}/${row.orderQty} ${uiUnit(row.unit)}` : ui`已采 ${row.purchasedQty} · 剩 ${row.remainingQty} ${uiUnit(row.unit)}`}
            </small>
          )}
        </div>
      ),
    },
    {
      key: 'description',
      header: '采购品名',
      width: 'minmax(170px, 1.8fr)',
      render: row => {
        const maskedDesc = maskBatchText(row.description);
        const descriptionProtected = maskedDesc !== row.description;
        return (
        <TextInput
          aria-label={`${row.orderCode} ${maskBatchText(row.name)} 品名`}
          disabled={formLocked || !row.checked || descriptionProtected}
          readOnly={descriptionProtected}
          value={descriptionProtected ? maskedDesc : row.description}
          onChange={e => { if (!descriptionProtected) updateRow(row.lineId, { description: e.target.value }); }}
        />
        );
      },
    },
    {
      key: 'quantity',
      header: '数量',
      width: '92px',
      render: row => (
        <TextInput
          type="number"
          step="any"
          min={0}
          aria-label={`${row.orderCode} ${maskBatchText(row.name)} 数量`}
          disabled={formLocked || !row.checked}
          value={row.quantity}
          onChange={e => updateRow(row.lineId, { quantity: e.target.value })}
        />
      ),
    },
    {
      key: 'unit',
      header: '单位',
      width: '84px',
      render: row => (
        <OptionInput
          ariaLabel={`${row.orderCode} ${maskBatchText(row.name)} 单位`}
          options={localizedUnitOptions(UNITS)}
          value={row.unit}
          disabled={formLocked || !row.checked}
          onChange={v => updateRow(row.lineId, { unit: v })}
        />
      ),
    },
    ...(isFabricGreige ? [{
      key: 'kgPerMetre',
      header: uiText('每米重量（公斤/米）'),
      width: '124px',
      render: (row: LineDraft) => rowIsWeighedGreige(row) ? (
        <TextInput
          type="number"
          step="any"
          min={0.01}
          max={10}
          placeholder="0.01–10"
          aria-label={ui`${row.orderCode} ${maskBatchText(row.name)} ${uiText('每米重量（公斤/米）')}`}
          disabled={formLocked || !row.checked}
          value={row.kgPerMetre}
          onChange={e => updateRow(row.lineId, { kgPerMetre: e.target.value })}
        />
      ) : <span className="mist-muted">—</span>,
    }] : []),
    {
      key: 'price',
      header: `单价 (${currency})`,
      width: '104px',
      render: row => (
        <TextInput
          type="number"
          step="any"
          min={0}
          placeholder="0.00"
          aria-label={`${row.orderCode} ${maskBatchText(row.name)} 单价`}
          disabled={formLocked || !row.checked}
          value={row.price}
          onChange={e => updateRow(row.lineId, { price: e.target.value })}
        />
      ),
    },
    {
      key: 'subtotal',
      header: '小计',
      width: 'minmax(96px, 0.9fr)',
      align: 'right',
      render: row => {
        const subMinor = row.checked ? safePurchaseLineMinor(Number(row.quantity), Number(row.price)) : null;
        const sub = subMinor !== null ? subMinor / 100 : 0;
        return (
          <span className="mist-num" style={{ whiteSpace: 'nowrap' }}>
            {row.checked && sub > 0 ? `${sub.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}` : '—'}
          </span>
        );
      },
    },
  ];

  return (
    <MistPage width="wide">
      <BackLink onClick={() => { if (!busy && !busyRef.current) unsaved.guard(onCancel); }}>{uiText('采购管理')}</BackLink>
      <PageHeader
        eyebrow={uiText('订单履约 · 合并采购')}
        title={ui`合并多条新建${uiText(domain === 'fabric' ? '面料' : '成衣')}${uiText(entry === 'processing' ? '委外加工单' : '采购订单')}`}
        actions={<Button onClick={() => unsaved.guard(onCancel)} disabled={busy}>{uiText('取消')}</Button>}
      />
      {(error || liveIssue) && (
        <div className="mist-section">
          <Banner tone="bad" title={uiText('请核对合并条件')} preserveText>{uiText(error ? maskBatchText(error) : maskBatchText(liveIssue))}</Banner>
        </div>
      )}
      <form
        onSubmit={e => void handleSubmit(e)}
        onCompositionStart={ime.onCompositionStart}
        onCompositionEnd={ime.onCompositionEnd}
        onBlur={ime.onBlur}
        onKeyDown={e => {
          if (e.key === 'Enter' && ime.isImeEvent(e)) e.preventDefault();
        }}
        className="mist-col"
        data-ai-guide-form="true"
        style={{ gap: 16 }}
      >
        <Card>
          <fieldset className="mist-form-lock" disabled={formLocked}>
          <FormSection title={uiText('1. 公共合同条件')}>
            <FormGrid>
              <Field label={uiText('采购内容')} required>
                <Select
                  aria-label={uiText('采购内容')}
                  placeholder={uiText('请选择')}
                  disabled={formLocked}
                  value={kindChoice}
                  options={choices}
                  onChange={e => handleKindChange(e.target.value)}
                />
              </Field>
              <Field label={uiText('供应商')} required>
                <Select
                  aria-label={uiText('供应商')}
                  disabled={formLocked}
                  value={supplierId}
                  options={[emptyOption, ...suppliers]}
                  onChange={e => handleSupplierChange(e.target.value)}
                />
              </Field>
              <Field label={uiText('币种')} required>
                <OptionInput
                  ariaLabel={uiText('币种')}
                  options={CURRENCIES}
                  strict
                  disabled={formLocked}
                  value={currency}
                  onChange={v => { setCurrency(v); setCurrencyTouched(true); setDirty(true); }}
                />
              </Field>
              <Field label={uiText('要求交期')} required>
                <TextInput type="date" aria-label={uiText('要求交期')} disabled={formLocked} value={due} onChange={e => { setDue(e.target.value); setDirty(true); }} />
              </Field>
              <Field label={uiText('付款条件')} required>
                <OptionInput
                  key={termsTouched ? 'touched' : supplierId || 'none'}
                  ariaLabel={uiText('付款条件')}
                  options={SUPPLIER_PAYMENT_TERMS}
                  disabled={formLocked}
                  value={terms}
                  onChange={v => { setTerms(v); setTermsTouched(true); setDirty(true); }}
                  placeholder={uiText("如：月结30天 / 30%定金")}
                />
              </Field>
              <Field label={uiText('主要交付地点')} required>
                <PresetTextInput
                  ariaLabel="主要交付地点"
                  disabled={formLocked}
                  presets={[...new Set([...(state.fulfillment.warehouses || []).filter(w => w.active && (canReadSuppliers || (!w.supplierId && w.custodian !== 'supplier'))).map(w => w.name).filter(name => maskBatchText(name) === name), '指定仓库', '直送加工厂', '工厂交货'])].map(v => ({ value: v, label: v }))}
                  value={destination}
                  onChange={v => { setDestination(v); setDirty(true); }}
                  placeholder="仓库或指定交货地点"
                />
              </Field>
              {isFabricProcessing && (
                <Field label={uiText('约定加工损耗（%）')}>
                  <TextInput
                    type="number"
                    step="any"
                    min={0}
                    max={50}
                    disabled={formLocked}
                    aria-label={uiText('约定加工损耗（%）')}
                    value={lossPercent}
                    onChange={e => { setLossPercent(e.target.value); setDirty(true); }}
                  />
                </Field>
              )}
              {isFabricProcessing && (
                <Field label={undefined}>
                  <Checkbox
                    label={uiText('前道加工（成品交下一道加工厂）')}
                    disabled={formLocked}
                    checked={intermediate}
                    onChange={handleIntermediateChange}
                  />
                </Field>
              )}
              {canDeliverToSupplier && (
                <Field label={uiText('收货加工厂')}>
                  <Select
                    aria-label={uiText('收货加工厂')}
                    disabled={formLocked}
                    value={deliverToSupplierId}
                    options={[{ value: '', label: uiText('不指定') }, ...suppliers]}
                    onChange={e => { setDeliverToSupplierId(e.target.value); setDirty(true); }}
                  />
                </Field>
              )}
              {kindChoice.startsWith('material:') && (
                <Field label={undefined}>
                  <Checkbox label={uiText('入库前来料检验')} disabled={formLocked} checked={iqcRequired} onChange={v => { setIqcRequired(v); setDirty(true); }} />
                </Field>
              )}
              <Field label={uiText('规格与交付要求')} full>
                <TextArea rows={3} aria-label={uiText('规格与交付要求')} disabled={formLocked} value={note} onChange={e => { setNote(e.target.value); setDirty(true); }} />
              </Field>
            </FormGrid>
          </FormSection>
          </fieldset>
        </Card>

        <Card>
          <CardHeader
            title={ui`2. 勾选来源订单条目（已选 ${selectedRows.length} 项）`}
            tools={
              <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <SearchField
                  value={lineQuery}
                  onChange={setLineQuery}
                  placeholder={uiText('搜索订单、款号或品名')}
                  style={{ minWidth: 180, maxWidth: 240 }}
                />
                <Dropdown
                  label={uiText('订单')}
                  value={orderFilter}
                  onChange={setOrderFilter}
                  options={[{ value: 'all', label: '全部可用订单' }, ...eligibleOrders.map(o => ({ value: o.id, label: o.code, preserveLabel: true }))]}
                />
                <div className="mist-row" style={{ gap: 6, alignItems: 'center' }}>
                  <TextInput
                    type="number"
                    step="any"
                    min={0}
                    disabled={formLocked}
                    placeholder={ui`统一单价 (${currency})`}
                    aria-label={uiText('批量填入统一单价')}
                    style={{ width: 132 }}
                    value={batchPrice}
                    onChange={e => setBatchPrice(e.target.value)}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="quiet"
                    disabled={formLocked || !selectedRows.length || !(Number(batchPrice) > 0)}
                    onClick={applyBatchPrice}
                  >
                    {uiText('批量填单价')}
                  </Button>
                </div>
                <Button type="button" size="sm" variant="quiet" disabled={formLocked} icon={CheckSquare} onClick={() => toggleVisible(true)}>{uiText('全选当前')}</Button>
                <Button type="button" size="sm" variant="quiet" disabled={formLocked} icon={Square} onClick={() => toggleVisible(false)}>{uiText('取消全选')}</Button>
                {!isMaterialMode && (hiddenFulfilledCount > 0 || showFulfilled) && (
                  <Button type="button" size="sm" variant="quiet" onClick={() => setShowFulfilled(v => !v)}>
                    {showFulfilled ? uiText('隐藏已采满') : ui`显示已采满 (${hiddenFulfilledCount})`}
                  </Button>
                )}
              </div>
            }
          />
          <DataTable
            ariaLabel={uiText('来源订单条目')}
            rows={visibleRows}
            rowKey={row => row.lineId}
            density="comfy"
            minWidth={880}
            columns={columns}
            empty={
              <EmptyState
                compact
                title={uiText(lineNeedle ? '没有匹配的订单条目' : hiddenFulfilledCount > 0 ? `当前订单条目已全部下过主采购单（已隐藏 ${hiddenFulfilledCount} 项）` : '当前业务板块暂无可用订单条目')}
                action={lineNeedle ? <Button type="button" onClick={() => setLineQuery('')}>{uiText('清空搜索')}</Button> : hiddenFulfilledCount > 0 ? <Button type="button" onClick={() => setShowFulfilled(true)}>{ui`显示已采满 (${hiddenFulfilledCount})`}</Button> : undefined}
              />
            }
          />
        </Card>

        <Card>
          <div className="mist-row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div className="mist-row" style={{ gap: 10, alignItems: 'center' }}>
              <Pill tone={selectedRows.length >= 2 ? 'accent' : 'neutral'}>{ui`已选 ${selectedRows.length} 项`}</Pill>
              <span className="mist-num" style={{ fontWeight: 600 }}>
                {uiText('合并总金额：')}{totalAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {currency}
              </span>
            </div>
            <div className="mist-row" style={{ gap: 8 }}>
              <Button type="button" onClick={() => unsaved.guard(onCancel)} disabled={busy}>{uiText('取消')}</Button>
              <Button type="submit" variant="primary" icon={Layers} loading={busy} disabled={formLocked || selectedRows.length < 2 || !!liveIssue} data-ai-guide="procurement.batch-submit" data-ai-guide-label={uiText('保存合并草稿')}>
                {ui`保存合并草稿（${selectedRows.length} 项）`}
              </Button>
            </div>
          </div>
        </Card>
      </form>
      {unsaved.dialog}
    </MistPage>
  );
}
