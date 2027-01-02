/** ord19 / ord18：客户索样申请。业务员提单，样品间据单从库存寄出，收费的申请寄出后开具样品费发票交财务确认。 */
import React from 'react';
import { Ban, CheckCircle2, Pencil, Plus, Receipt, Send } from 'lucide-react';
import { View } from '../../../../../types';
import { Button, Card, DataTable, EmptyState, Facts, Mono, ObjectCell, Pagination, Pill, SearchField, sortTableRows, Timeline, Toolbar, Pipeline, type Column, type DataTableSort } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { readSampleRequests, sampleRequestSent, SAMPLE_REQUEST_STATE_LABEL, type MistSampleRequest } from '../../../../../server/src/shared/mistSampleRequests';
import { fulfillmentPositions } from '../../../../../server/src/shared/mistFulfillment';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { activeCustomers } from '../../runtime/activeCustomers';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { CURRENCIES } from '../../runtime/tradeOptions';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { SAMPLE_COUNT_UNITS, SAMPLE_MEASURED_UNITS, sampleUnitAllowsDecimal } from '../../../../../server/src/shared/mistDevelopmentDomain';
import { mistMoneyMinor } from '../../../../../server/src/shared/mistWorkspacePure';
const SAMPLE_UNIT_VALUES = [...new Set([...SAMPLE_MEASURED_UNITS, ...SAMPLE_COUNT_UNITS.fabric, ...SAMPLE_COUNT_UNITS.garment])];
import { ModuleEditorDialog, moduleFileIds, type ModuleEditorSpec, type ModuleValues } from './ModuleWorkbench';
import { emptyOption, field, number, text, today, useEditor } from './fulfillmentKit';
import { useRouteDraft } from './useRouteDraft';
import { isRevisionConflictError, maxValidRevision, validRevision } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { isDevWritableInScope } from '../DevListPage';
import { isQuotationWriteOutOfScope } from './QuotationsPage';
import { ActionBar, DetailBlock, DetailBody, ListDetail, shortWhen } from './pageKit';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import type { MistCommand } from '../../../../../server/src/shared/mistWorkspace';

type Filter = 'all' | MistSampleRequest['state'];
const TONE = { open: 'warn', sent: 'ok', cancelled: 'neutral' } as const;
const PAGE_SIZE = 20;
const SAMPLE_REQUEST_SORT_COLS: Array<Pick<Column<MistSampleRequest>, 'key' | 'sortValue'>> = [
  { key: 'code', sortValue: r => r.code },
  { key: 'due', sortValue: r => r.neededBy },
];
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

export function SampleRequests() {
  useInterfaceLanguage();
  const { state, loading, run, saving, pending, pendingCreate, workspace, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { route, go } = useNav(), editor = useEditor();
  const [dialog, setDialog] = useRouteDraft<ModuleEditorSpec | null>(null);
  const [query, setQuery] = React.useState(''), [filter, setFilter] = React.useState<Filter>('open'), [drawer, setDrawer] = React.useState(!!route.id);
  const [sort, setSort] = React.useState<DataTableSort | null>(null);
  const prevWorkspaceRef = React.useRef(workspace?.id);
  React.useEffect(() => {
    if (prevWorkspaceRef.current && workspace?.id && prevWorkspaceRef.current !== workspace?.id) {
      setQuery(''); setFilter('open'); setDrawer(false);
    }
    prevWorkspaceRef.current = workspace?.id;
  }, [workspace?.id]);
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspace?.id ?? ''}`;
  const lockScopeKey = JSON.stringify([session.sessionKey ?? '', session.user?.id ?? '', session.user?.companyId ?? '', workspace?.id ?? '']);
  const workspaceRevision = validRevision(workspace?.revision);
  const workspaceRevisionRef = React.useRef(workspaceRevision);
  const mountedRef = React.useRef(false);
  const scopeEpochRef = React.useRef(0);
  const activeScopeRef = React.useRef(lockScopeKey);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const computeLiveRevision = () => {
    if (activeScopeRef.current !== lockScopeKey) {
      return validRevision(getLiveRevision?.()) ?? workspaceRevision;
    }
    const fromWorkspace = maxValidRevision(getLiveRevision?.(), workspaceRevisionRef.current, workspaceRevision);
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
    let selfUploadedCount = 0;
    const capturedEpoch = scopeEpochRef.current;
    const capturedScope = activeScopeRef.current;
    const isCurrent = () => mountedRef.current && scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope;
    const noteSelfUpload = (addedCount: number) => {
      if (!isCurrent() || addedCount <= 0) return;
      selfUploadedCount += addedCount;
    };
    const exec = async (command: MistCommand) => {
      if (!isCurrent()) throw new Error('页面上下文已变更，请重新打开操作');
      const live = maxValidRevision(computeLiveRevision(), getLiveRevision?.(), workspaceRevisionRef.current);
      if (baseRevision !== undefined && selfUploadedCount > 0 && live === baseRevision + selfUploadedCount) {
        baseRevision = live;
        selfUploadedCount = 0;
      }
      const consumed = consumedRevisionRef.current;
      const usedRevision =
        baseRevision !== undefined && (consumed === undefined || baseRevision > consumed)
          ? baseRevision
          : undefined;
      try {
        const result = await (usedRevision !== undefined ? run(command, { expectedRevision: usedRevision }) : run(command));
        if (isCurrent()) noteReceiptRevision(result, usedRevision);
        return result;
      } catch (err) {
        if (isCurrent() && isRevisionConflictError(err)) {
          consumedRevisionRef.current = undefined;
          selfUploadedCount = 0;
          const refreshed = maxValidRevision(computeLiveRevision(), getLiveRevision?.(), workspaceRevisionRef.current);
          if (refreshed !== undefined) baseRevision = refreshed;
        }
        throw err;
      }
    };
    return Object.assign(exec, { isCurrent, noteSelfUpload });
  };
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    workspaceRevisionRef.current = workspaceRevision;
    if (activeScopeRef.current !== lockScopeKey) {
      activeScopeRef.current = lockScopeKey;
      scopeEpochRef.current += 1;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      setDialog(null);
      editor.open(null);
    }
    if (workspaceRevision !== undefined && consumedRevisionRef.current !== undefined && workspaceRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [lockScopeKey, workspaceRevision, setDialog, editor.open]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);
  const sortScopeKey = `${scopeKey}\0${filter}`;
  const pageFilterKey = `${sortScopeKey}\0${query}`;
  const prevSortScopeRef = React.useRef(sortScopeKey);
  const effectiveSort = prevSortScopeRef.current !== sortScopeKey ? null : sort;
  React.useEffect(() => {
    if (prevSortScopeRef.current !== sortScopeKey) {
      prevSortScopeRef.current = sortScopeKey;
      setSort(null);
    }
  }, [sortScopeKey]);
  const can = session.hasPermission('products:write'), room = can && session.hasPermission('sample:room:write'), locked = saving || !!pending || !!pendingCreate;
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const liveStateRef = React.useRef(state);
  liveStateRef.current = state;
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomersRef = React.useRef(canReadCustomers);
  canReadCustomersRef.current = canReadCustomers;
  const canReadSuppliersRef = React.useRef(canReadSuppliers);
  canReadSuppliersRef.current = canReadSuppliers;
  const dialogPermRef = React.useRef<'can' | 'room' | null>(null);
  const openDialog = React.useCallback((spec: ModuleEditorSpec, perm: 'can' | 'room') => {
    dialogPermRef.current = perm;
    setDialog(spec);
  }, [setDialog]);
  const closeDialog = React.useCallback(() => {
    dialogPermRef.current = null;
    setDialog(null);
  }, [setDialog]);
  React.useEffect(() => {
    if (saving) return;
    if (!can && editor.spec) editor.open(null);
    if (dialog) {
      const allowed = dialogPermRef.current === 'room' ? room : can;
      if (!allowed) closeDialog();
    }
  }, [saving, can, room, editor.spec, editor.open, dialog, closeDialog]);
  const hiddenSections = React.useMemo(() => new Set(workspace?.access?.hidden?.map(section => section.key) ?? []), [workspace?.access?.hidden]);
  const ordersHidden = hiddenSections.has('orders');
  const hiddenCounterparties = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskReqText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || '')),
    [hiddenCounterparties],
  );
  const stripReqSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenCounterparties, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenCounterparties, canReadCustomers, canReadSuppliers],
  );
  const prevCanReadCustomersRef = React.useRef(canReadCustomers);
  React.useEffect(() => {
    if (saving) return;
    const had = prevCanReadCustomersRef.current;
    prevCanReadCustomersRef.current = canReadCustomers;
    if (had && !canReadCustomers && editor.spec) editor.open(null);
  }, [saving, canReadCustomers, editor.spec, editor.open]);
  const displayCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const rows = React.useMemo(() => state ? readSampleRequests(state) : [], [state]);
  const shown = React.useMemo(() => rows.filter(r => (filter === 'all' || r.state === filter) && (!query || [r.code, canReadCustomers ? stripReqSearch(r.customer) : '', stripReqSearch(r.description), canReadCustomers ? stripReqSearch(r.recipient) : ''].join(' ').toLowerCase().includes(query.toLowerCase()))), [rows, filter, query, canReadCustomers, stripReqSearch]);
  const sortedShown = React.useMemo(() => effectiveSort ? sortTableRows(shown, SAMPLE_REQUEST_SORT_COLS, effectiveSort) : shown, [shown, effectiveSort]);
  const pagination = useTablePagination(sortedShown.length, pageFilterKey);
  const pagedShown = sortedShown.slice(pagination.start, pagination.end);
  const selected = route.id ? rows.find(r => r.id === route.id) : shown[0];
  React.useEffect(() => { setDrawer(!!route.id); }, [route.id]);
  const invoice = selected?.fee?.invoiceId ? state?.invoices.find(i => i.id === selected.fee?.invoiceId && i.sampleRequestId === selected.id) : undefined;
  const activeInvoice = invoice && !invoice.voidedAt ? invoice : undefined;
  const voidedInvoice = invoice?.voidedAt ? invoice : undefined;
  // 若发票不在当前可见范围内（无 invoices:read 或跨范围），仍按 fee.invoiceId 保守视为已开票，避免误引导重复开票。
  const hasActiveInvoice = !!activeInvoice || (!!selected?.fee?.invoiceId && !voidedInvoice);
  const count = (f: Filter) => rows.filter(r => f === 'all' || r.state === f).length;
  const pick = (r: MistSampleRequest) => { setDrawer(true); go('samples', r.id, { section: 'requests' }, { keepScroll: true }); };

  const isSampleOrderOpen = (o: MistState['orders'][number]) => !['cancelled', 'void'].includes(o.governance?.status || '') && o.governance?.cancellation?.status !== 'pending';
  const meId = session.user?.id || '';
  const access = workspace?.access;
  const writableCustomerIdSet = React.useMemo(() => {
    const manageable = access?.manageableCustomerIds;
    if (!Array.isArray(manageable)) return null;
    const ids = new Set<string>(manageable);
    if (!state) return ids;
    const inTeamViews = (kind: string, id?: string) =>
      Boolean(id && Object.values(access?.teamViews ?? {}).some(refs => refs?.some(ref => ref.kind === kind && ref.id === id)));
    for (const op of state.crm?.opportunities || []) {
      if (op.customerId && ((Boolean(meId) && op.ownerId === meId) || inTeamViews('opportunity', op.id))) {
        ids.add(op.customerId);
      }
    }
    for (const o of state.orders || []) {
      if ((!o.governance || o.governance.status === 'approved') && o.customerId && isOrderWritableInScope(o, state, access, meId)) {
        ids.add(o.customerId);
      }
    }
    for (const q of state.market?.quotations || []) {
      if (q.approval?.status === 'approved' && q.customerId && !isQuotationWriteOutOfScope(q, state, access, meId)) {
        ids.add(q.customerId);
      }
    }
    return ids;
  }, [access, state, meId]);
  const isSampleRequestWritable = (req: MistSampleRequest | undefined): boolean => {
    const manageable = access?.manageableCustomerIds;
    if (!state || !Array.isArray(manageable)) return true;
    if (!req) return false;
    if (req.customerId && manageable.includes(req.customerId)) return true;
    if (meId && req.requesterId === meId) return true;
    if (req.orderId && isOrderWritableInScope(state.orders.find(o => o.id === req.orderId), state, access, meId)) return true;
    return false;
  };
  const isPhysicalSampleWritable = (sample: MistState['fulfillment']['samples'][number] | undefined, s: MistState): boolean => {
    const manageable = access?.manageableCustomerIds;
    if (!Array.isArray(manageable)) return true;
    if (!sample) return false;
    const src = sample.source;
    if (src.kind === 'orderLine') {
      return isOrderWritableInScope(s.orders.find(o => o.id === src.orderId), s, access, meId);
    }
    if (src.kind === 'version') {
      return isDevWritableInScope(s.devs.find(d => d.id === src.devId), s, access, meId);
    }
    if (src.kind === 'manual') {
      const cid = sample.manualLinks?.customerId;
      if (!cid) return true;
      return !writableCustomerIdSet || writableCustomerIdSet.has(cid);
    }
    return false;
  };
  const fulfillBlockerFor = (r: MistSampleRequest, s: MistState): string => {
    if ((s.market?.relations || []).some(rel => rel.customerId === r.customerId && rel.status === 'archived')) return '客户已停用，不能寄出索样';
    const held = relationHoldReason(s, { customerId: r.customerId }, !canReadCustomers);
    if (held) return held;
    if (r.orderId) {
      const order = s.orders.find(o => o.id === r.orderId);
      if (!order) {
        if (!ordersHidden) return '关联订单不存在';
      } else {
        if (order.customerId !== r.customerId) return '关联订单不属于该客户';
        if (!isSampleOrderOpen(order)) return '关联订单已取消、作废或正在取消审批中，不能寄出索样';
      }
    }
    return '';
  };

  const saveSpec = (r?: MistSampleRequest): ModuleEditorSpec => {
    const runLocked = captureRun();
    const maskContact = Boolean(r && !canReadCustomers);
    const maskDesc = Boolean(r && maskReqText(r.description) !== (r.description || ''));
    const maskNote = Boolean(r && maskReqText(r.note) !== (r.note || ''));
    const sampleUnits = SAMPLE_UNIT_VALUES.map(u => ({ value: u, label: uiUnit(u) }));
    const allowedCustomerIds = writableCustomerIdSet ? new Set<string>([
      ...writableCustomerIdSet,
      ...(r?.customerId ? [r.customerId] : []),
    ]) : null;
    const buildCustomerOptions = () => {
      const liveCanCust = canReadCustomersRef.current;
      const customerOptions = activeCustomers(state, r?.customerId)
        .filter(c => (liveCanCust ? (!allowedCustomerIds || allowedCustomerIds.has(c.id)) : Boolean(r && c.id === r.customerId)) && ((r && c.id === r.customerId) || !state || !relationHoldReason(state, { customerId: c.id }, !liveCanCust)))
        .map(c => ({ value: c.id, label: liveCanCust ? (c.name || '') : (c.name ? uiText('已隐藏') : ''), preserveLabel: true }));
      if (r?.customerId && !customerOptions.some(o => o.value === r.customerId)) {
        customerOptions.unshift({ value: r.customerId, label: liveCanCust ? (r.customer || r.customerId) : uiText('已隐藏'), preserveLabel: true });
      }
      return customerOptions;
    };
    const customerOptions = buildCustomerOptions();
    const presetCustomerId = !r && route.customerId && customerOptions.some(o => o.value === route.customerId) ? route.customerId : '';
    const orderOptionsFor = (customerId: string) => {
      const liveCanCust = canReadCustomersRef.current;
      const eligible = (state?.orders || []).filter(o => {
        if (customerId && o.customerId !== customerId) return false;
        return (r && o.id === r.orderId) || (isSampleOrderOpen(o) && isOrderWritableInScope(o, state, access, meId));
      });
      return [emptyOption, ...eligible.map(o => ({ value: o.id, label: liveCanCust && o.customer ? `${o.code} · ${o.customer}` : o.code, preserveLabel: true }))];
    };
    const saveIssue = (v: ModuleValues) => {
      if (!state) return '';
      const cid = text(v, 'customerId'), oid = text(v, 'orderId');
      const customerChanged = !r || r.customerId !== cid;
      if (cid && customerChanged) {
        if ((state.market?.relations || []).some(rel => rel.customerId === cid && rel.status === 'archived')) return '客户已停用，不能新建或改挂索样申请';
        const held = relationHoldReason(state, { customerId: cid }, !canReadCustomers) || (!canReadCustomersRef.current ? relationHoldReason(state, { customerId: cid }, true) : '');
        if (held) return held;
      }
      if (oid) {
        const order = state.orders.find(o => o.id === oid);
        if (!order) {
          if (!ordersHidden) return '关联订单不存在';
        } else {
          if (cid && order.customerId !== cid) return '关联订单不属于所选客户';
          const orderChanged = !r || r.orderId !== oid;
          if (orderChanged && !isSampleOrderOpen(order)) return '关联订单已取消、作废或正在取消审批中';
        }
      }
      const rawQty = String(v.quantity ?? '').trim();
      if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty) || !(Number(rawQty) > 0)) return '数量须为正数且最多四位小数';
      const qtyNum = Number(rawQty);
      const unitVal = text(v, 'unit');
      if (unitVal && !sampleUnitAllowsDecimal(unitVal) && !Number.isInteger(qtyNum)) return '按件计量的索样数量须为正整数';
      const rawFee = String(v.feeAmount ?? '').trim();
      if (rawFee !== '' && !/^\d{1,12}(\.\d{1,2})?$/.test(rawFee)) return '样品费须为非负有效数字（最多两位小数）';
      return '';
    };
    return { title: r ? `修改索样 ${r.code}` : '新建索样申请', submitLabel: r ? '保存' : '提交',
    sections: [{ id: 'sample', label: '样品', fields: ['customerId', 'orderId', 'description', 'quantity', 'unit', 'neededBy'] }, { id: 'ship', label: '寄送与收费', fields: ['recipient', 'address', 'feeAmount', 'feeCurrency', 'note'] }],
    fields: [{ ...field('customerId', '客户', 'select', true, [emptyOption, ...customerOptions]), optionsOf: () => [emptyOption, ...buildCustomerOptions()] },
      { ...field('orderId', '关联订单', 'select', false, orderOptionsFor(r?.customerId || presetCustomerId)), optionsOf: v => orderOptionsFor(text(v, 'customerId')) },
      maskDesc ? { ...field('description', '样品要求', 'textarea', false), readonly: true } : field('description', '样品要求', 'textarea'), { ...field('quantity', '数量', 'number'), min: 0.0001, step: 'any' }, field('unit', '单位', 'select', true, sampleUnits),
      maskContact ? { ...field('recipient', '收件人', 'text', false), readonly: true } : field('recipient', '收件人'),
      maskContact ? { ...field('address', '寄送地址', 'textarea', false), readonly: true } : field('address', '寄送地址', 'textarea'),
      field('neededBy', '需要日期', 'date'),
      { ...field('feeAmount', '样品费', 'number', false), min: 0, step: '0.01' }, field('feeCurrency', '样品费币种', 'select', false, CURRENCIES.map(c => ({ value: c.value, label: c.label }))), maskNote ? { ...field('note', '备注', 'textarea', false), readonly: true } : field('note', '备注', 'textarea', false)],
    initialValues: r ? { customerId: r.customerId, orderId: r.orderId || '', description: maskDesc ? maskReqText(r.description) : r.description, quantity: r.quantity, unit: r.unit, recipient: maskContact ? (r.recipient ? uiText('已隐藏') : '') : r.recipient, address: maskContact ? (r.address ? uiText('已隐藏') : '') : r.address, neededBy: r.neededBy, feeAmount: r.fee?.amount ?? '', feeCurrency: r.fee?.currency || 'USD', note: maskNote ? maskReqText(r.note) : r.note }
      : { customerId: presetCustomerId, orderId: '', description: '', quantity: 1, unit: '份', recipient: '', address: '', neededBy: today(), feeAmount: '', feeCurrency: 'USD', note: '' },
    derive: (key, value, values) => {
      if (key !== 'customerId') return {};
      const nextCid = String(value || '');
      const currentOid = text(values, 'orderId');
      if (!currentOid) return {};
      const order = state?.orders.find(o => o.id === currentOid);
      return (!order || (nextCid && order.customerId !== nextCid)) ? { orderId: '' } : {};
    },
    issue: saveIssue,
    submit: async v => {
      if (!sessionRef.current.hasPermission('products:write')) throw new Error('当前账号没有索样办理权限');
      if (r && !isSampleRequestWritable(r)) throw new Error('当前索样不在可操作范围内');
      const cid = text(v, 'customerId'), oid = text(v, 'orderId');
      if (allowedCustomerIds && cid && !allowedCustomerIds.has(cid)) throw new Error('所选客户不在当前可维护范围内');
      if (oid && (!r || r.orderId !== oid) && state && !isOrderWritableInScope(state.orders.find(o => o.id === oid), state, access, meId)) throw new Error('所选订单不在当前可维护范围内');
      const err = saveIssue(v); if (err) throw new Error(err);
      const rawFee = String(v.feeAmount ?? '').trim();
      const feeMinor = rawFee ? mistMoneyMinor(Number(rawFee)) : 0;
      const fee = feeMinor > 0;
      const saved = await runLocked({ type: 'sample.request.save', payload: { ...(r ? { id: r.id } : {}), customerId: cid, ...(oid ? { orderId: oid } : {}), description: maskDesc ? r!.description : text(v, 'description'), quantity: Number(String(v.quantity ?? '').trim()), unit: text(v, 'unit'), recipient: maskContact ? r!.recipient : text(v, 'recipient'), address: maskContact ? r!.address : text(v, 'address'), neededBy: text(v, 'neededBy'), note: maskNote ? r!.note : text(v, 'note'), ...(fee ? { feeAmount: feeMinor / 100, feeCurrency: text(v, 'feeCurrency') } : {}) } });
      const id = String(saved.result.id || ''); if (runLocked.isCurrent() && id) go('samples', id, { section: 'requests' }); } };
  };
  const fulfillSpec = (r: MistSampleRequest, s: MistState): ModuleEditorSpec => {
    const runLocked = captureRun();
    const left = Math.max(0, Math.round((r.quantity - sampleRequestSent(r)) * 10000) / 10000);
    const liveData = () => {
      const liveState = liveStateRef.current ?? s;
      const liveReq = readSampleRequests(liveState).find(x => x.id === r.id) ?? r;
      const liveSamples = liveState.fulfillment.samples.filter(x => x.source.kind !== 'developmentIncoming' && x.unit === liveReq.unit && x.available > 0 && isPhysicalSampleWritable(x, liveState));
      const livePositions = new Map(liveSamples.map(sample => [sample.id, fulfillmentPositions(sample).filter(position => position.available > 0)]));
      return { liveState, liveReq, liveSamples, livePositions };
    };
    const buildSampleOptions = () => {
      const { liveState, liveSamples } = liveData();
      const hidden = collectHiddenTextTokens(liveState, {
        canReadCustomers: canReadCustomersRef.current,
        canReadSuppliers: canReadSuppliersRef.current,
      }, hiddenSideContactData(liveState, canReadCustomersRef.current, canReadSuppliersRef.current).hiddenTerms);
      const maskLive = (raw?: string) => (raw && hidden.length ? replaceHiddenCounterpartyNames(raw, hidden) : (raw || ''));
      return [emptyOption, ...liveSamples.map(x => {
        const unit = uiUnit(x.unit);
        const avail = unit ? ui`可用 ${x.available} ${unit}` : ui`可用 ${x.available}`;
        return { value: x.id, label: `${x.code} · ${maskLive(x.name)}${x.color ? ' · ' + x.color : ''} · ${avail}${fulfillmentPositions(x).length > 1 ? ` · ${uiText('多个位置')}` : ''}`, preserveLabel: true };
      })];
    };
    const buildPositionOptions = (sampleId: string) => {
      if (!sampleId) return [{ value: '', label: '请先选择寄出样品' }];
      const { liveState, liveSamples, livePositions } = liveData();
      const hidden = collectHiddenTextTokens(liveState, {
        canReadCustomers: canReadCustomersRef.current,
        canReadSuppliers: canReadSuppliersRef.current,
      }, hiddenSideContactData(liveState, canReadCustomersRef.current, canReadSuppliersRef.current).hiddenTerms);
      const maskLive = (raw?: string) => (raw && hidden.length ? replaceHiddenCounterpartyNames(raw, hidden) : (raw || ''));
      const sample = liveSamples.find(x => x.id === sampleId);
      const list = livePositions.get(sampleId) || [];
      const u = uiUnit(sample?.unit || r.unit);
      return [{ value: '', label: '请选择位置' }, ...list.map((position, index) => ({
        value: String(index),
        label: `${maskLive(maskSupplierLocation(position.location, liveState, canReadSuppliersRef.current)) || uiText('位置未记录')} · ${u ? ui`可用 ${position.available} ${u}` : ui`可用 ${position.available}`}`,
        preserveLabel: true,
      }))];
    };
    // Position indices are form-local, so a real empty location remains selectable.
    const selectedPosition = (v: ModuleValues) => {
      const { livePositions } = liveData();
      const id = text(v, 'sampleId'), value = String(v.position ?? '');
      return /^\d+$/.test(value) ? livePositions.get(id)?.[Number(value)] : undefined;
    };
    const fulfillIssue = (v: ModuleValues) => {
      const { liveState, liveReq } = liveData();
      if (liveReq.state !== 'open') return '该申请已寄出或已取消';
      const liveBlocker = fulfillBlockerFor(liveReq, liveState);
      if (liveBlocker) return liveBlocker;
      const pos = selectedPosition(v);
      if (!pos) return '请选择本次实际出库位置';
      const rawQty = String(v.quantity ?? '').trim();
      if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty) || !(Number(rawQty) > 0)) return '本次数量须为正数且最多四位小数';
      const qtyNum = Number(rawQty);
      if (!sampleUnitAllowsDecimal(liveReq.unit) && !Number.isInteger(qtyNum)) return '按件计量的寄出数量须为正整数';
      const qtyScaled = Math.round(qtyNum * 10000);
      if (qtyScaled > Math.round(pos.available * 10000)) return '所选位置的可用数量不足';
      const alreadySentScaled = liveReq.shipments.reduce((sum, item) => sum + Math.round(item.quantity * 10000), 0);
      const reqScaled = Math.round(liveReq.quantity * 10000);
      if (alreadySentScaled + qtyScaled > reqScaled) {
        const rem = Math.max(0, (reqScaled - alreadySentScaled) / 10000);
        return `累计寄出数量不能超过申请数量（剩余待寄 ${rem} ${liveReq.unit}）`;
      }
      return '';
    };
    return { title: `据单寄出 ${r.code}`, submitLabel: '登记寄出',
      fields: [
        { ...field('sampleId', '寄出样品', 'select', true, buildSampleOptions()), optionsOf: () => buildSampleOptions() },
        { ...field('position', '本次出库位置', 'select', true, buildPositionOptions('')), optionsOf: values => buildPositionOptions(text(values, 'sampleId')) },
        { ...field('quantity', uiUnit(r.unit) ? ui`本次数量（${uiUnit(r.unit)}）` : uiText('本次数量'), 'number'), min: 0.0001, step: 'any' },
        field('carrier', '快递公司', 'text', false),
        field('trackingNo', '运单号', 'text', false),
        field('complete', '本次寄完', 'checkbox', false),
      ],
      initialValues: { sampleId: '', position: '', quantity: left || r.quantity, carrier: '', trackingNo: '', complete: true },
      derive: (key, value) => {
        if (key !== 'sampleId') return {};
        const sid = String(value ?? '');
        const { livePositions } = liveData();
        return { position: sid && livePositions.get(sid)?.length === 1 ? '0' : '' };
      },
      issue: fulfillIssue,
      submit: async v => {
        if (!sessionRef.current.hasPermission('products:write') || !sessionRef.current.hasPermission('sample:room:write')) throw new Error('当前账号没有样品间寄出权限');
        const { liveState, liveReq } = liveData();
        if (!isSampleRequestWritable(liveReq)) throw new Error('当前索样不在可操作范围内');
        const chosenSample = liveState.fulfillment.samples.find(x => x.id === text(v, 'sampleId'));
        if (!isPhysicalSampleWritable(chosenSample, liveState)) throw new Error('所选实物样品不在当前可维护范围内');
        const issueMsg = fulfillIssue(v);
        if (issueMsg) throw new Error(issueMsg);
        await runLocked({ type: 'sample.request.fulfill', payload: { id: r.id, sampleId: text(v, 'sampleId'), sourceLocation: selectedPosition(v)!.location, quantity: Number(String(v.quantity ?? '').trim()), carrier: text(v, 'carrier'), trackingNo: text(v, 'trackingNo'), complete: v.complete === true } });
        if (runLocked.isCurrent()) go('samples', r.id, { section: 'requests' });
      } };
  };
  const completeSpec = (r: MistSampleRequest): ModuleEditorSpec => {
    const runLocked = captureRun();
    return {
      title: `按已寄出数量完成 ${r.code}`,
      description: `当前已寄出 ${sampleRequestSent(r)} / ${r.quantity}${uiUnit(r.unit) ? ` ${uiUnit(r.unit)}` : ''}，确认后不再继续寄样并结案为已寄出。`,
      submitLabel: '确认完成',
      fields: [],
      initialValues: {},
      submit: async () => {
        if (!sessionRef.current.hasPermission('products:write') || !sessionRef.current.hasPermission('sample:room:write')) throw new Error('当前账号没有样品间寄出权限');
        if (!isSampleRequestWritable(r)) throw new Error('当前索样不在可操作范围内');
        await runLocked({ type: 'sample.request.fulfill', payload: { id: r.id, quantity: 0, complete: true } });
        if (runLocked.isCurrent()) go('samples', r.id, { section: 'requests' });
      },
    };
  };
  const cancelSpec = (r: MistSampleRequest): ModuleEditorSpec => {
    const runLocked = captureRun();
    return { title: `取消索样 ${r.code}`, submitLabel: '取消申请', submitVariant: 'danger', fields: [field('reason', '取消原因', 'textarea')], initialValues: { reason: '' },
    submit: v => { if (!sessionRef.current.hasPermission('products:write')) throw new Error('当前账号没有索样办理权限'); if (!isSampleRequestWritable(r)) throw new Error('当前索样不在可操作范围内'); return runLocked({ type: 'sample.request.cancel', payload: { id: r.id, reason: text(v, 'reason') } }); } };
  };
  const invoiceSpec = (r: MistSampleRequest): ModuleEditorSpec => {
    const runLocked = captureRun();
    return { title: `开具样品费 · ${r.fee?.amount} ${r.fee?.currency}`, submitLabel: '开票',
    onFilesUploaded: runLocked.noteSelfUpload,
    fields: [field('number', '发票编号'), field('due', '到期日', 'date'), field('files', '发票原件', 'files')], initialValues: { number: '', due: today(), files: '' },
    submit: v => {
      if (!sessionRef.current.hasPermission('products:write')) throw new Error('当前账号没有索样办理权限');
      const liveState = liveStateRef.current;
      const liveReq = liveState ? (readSampleRequests(liveState).find(x => x.id === r.id) ?? r) : r;
      if (!isSampleRequestWritable(liveReq)) throw new Error('当前索样不在可操作范围内');
      if (liveReq.state !== 'sent') throw new Error('样品寄出后才能开具样品费');
      if (!liveReq.fee || !(liveReq.fee.amount > 0)) throw new Error('该申请不收样品费或样品费金额无效');
      if (liveState && liveReq.fee.invoiceId && liveState.invoices.some(i => i.id === liveReq.fee!.invoiceId && !i.voidedAt && i.financeStatus !== 'rejected')) {
        throw new Error('样品费已开票');
      }
      if (liveState) {
        if ((liveState.market?.relations || []).some(rel => rel.customerId === liveReq.customerId && rel.status === 'archived')) {
          throw new Error('客户已停用，不能开具样品费发票');
        }
        const held = relationHoldReason(liveState, { customerId: liveReq.customerId }, !canReadCustomersRef.current);
        if (held) throw new Error(held);
      }
      const numberVal = text(v, 'number').trim();
      if (!numberVal) throw new Error('请填写发票编号');
      const dueVal = text(v, 'due').trim();
      if (!isCalendarDay(dueVal)) throw new Error('到期日格式无效');
      if (dueVal < today()) throw new Error('到期日不能早于开票日期');
      if (liveState) {
        const numberKey = numberVal.toUpperCase();
        if (liveState.invoices.some(i => !i.voidedAt && i.code.trim().toUpperCase() === numberKey)) {
          throw new Error('发票编号已使用');
        }
      }
      const fileIds = moduleFileIds(v.files);
      if (!fileIds.length) throw new Error('请上传发票原件');
      return runLocked({ type: 'sample.request.invoice', payload: { id: r.id, number: numberVal, due: dueVal, fileIds } });
    } };
  };

  if (editor.spec) return editor.view;
  const columns: Column<MistSampleRequest>[] = [
    { key: 'code', header: '索样单', width: 'minmax(200px,1.6fr)', render: r => <ObjectCell name={displayCustomer(r.customer)} meta={<><Mono preserve>{r.code}</Mono> · {maskReqText(r.description)}</>} />, sortValue: r => r.code },
    { key: 'qty', header: '数量', width: '110px', align: 'right', render: r => `${sampleRequestSent(r)} / ${r.quantity} ${uiUnit(r.unit)}`.trim() },
    { key: 'due', header: '需要日期', width: '110px', hideOnMobile: true, render: r => <span className={r.state === 'open' && r.neededBy < today() ? 'mist-tone-bad' : undefined}>{r.neededBy}</span>, sortValue: r => r.neededBy },
    { key: 'state', header: '状态', width: '96px', render: r => <Pill tone={TONE[r.state]}>{uiText(SAMPLE_REQUEST_STATE_LABEL[r.state])}</Pill> },
  ];
  const detail = selected && state ? <DetailBody data-sample-request={selected.id} heading={<div><span className="mist-mono mist-muted">{selected.code}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{displayCustomer(selected.customer)}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}>
      <Pill tone={TONE[selected.state]}>{uiText(SAMPLE_REQUEST_STATE_LABEL[selected.state])}</Pill>
      {selected.fee && (hasActiveInvoice
        ? <Pill tone="ok">{ui`样品费已开票 ${activeInvoice?.code || selected.fee.invoiceCode || ''}`}</Pill>
        : <><Pill tone="accent">{ui`收样品费 ${selected.fee.amount} ${selected.fee.currency}`}</Pill>{voidedInvoice && <Pill tone="neutral">{(voidedInvoice.code || selected.fee.invoiceCode) ? `${uiText('已作废')} · ${voidedInvoice.code || selected.fee.invoiceCode}` : uiText('已作废')}</Pill>}</>)}
    </div>
    <ActionBar busy={locked} actions={(() => {
      const selectedWritable = isSampleRequestWritable(selected);
      return [
      { label: '据单寄出', icon: Send, primary: true, onClick: () => openDialog(fulfillSpec(selected, state), 'room'), reason: !room ? '需要样品间权限' : fulfillBlockerFor(selected, state) || false, hidden: !selectedWritable || selected.state !== 'open' },
      { label: '按已寄出数量完成', icon: CheckCircle2, onClick: () => openDialog(completeSpec(selected), 'room'), reason: !room ? '需要样品间权限' : false, hidden: !selectedWritable || selected.state !== 'open' || !selected.shipments.length },
      { label: '开具样品费', icon: Receipt, primary: true, onClick: () => openDialog(invoiceSpec(selected), 'can'), reason: can ? false : '需要样品办理权限', hidden: !selectedWritable || selected.state !== 'sent' || !selected.fee || hasActiveInvoice },
      { label: '查看应收', icon: Receipt, onClick: () => invoice && go('invoices', invoice.id), hidden: !invoice || !session.hasPermission('invoices:read') || (!!session.canAccessView && !session.canAccessView(View.Invoices)) },
      { label: '修改', icon: Pencil, onClick: () => editor.open(saveSpec(selected)), hidden: !can || !canReadCustomers || !selectedWritable || selected.state !== 'open' || !!selected.shipments.length },
      { label: '取消申请', icon: Ban, onClick: () => openDialog(cancelSpec(selected), 'can'), hidden: !can || !selectedWritable || selected.state !== 'open' || !!selected.shipments.length },
    ];
    })()} />
    <Facts items={[
      { label: '样品要求', value: maskReqText(selected.description) }, { label: '数量', value: `${sampleRequestSent(selected)} / ${selected.quantity}${uiUnit(selected.unit) ? ` ${uiUnit(selected.unit)}` : ''}` },
      { label: '收件人', value: displayCustomer(selected.recipient) }, { label: '寄送地址', value: displayCustomer(selected.address) }, { label: '需要日期', value: selected.neededBy },
      ...(selected.orderId ? [{ label: '关联订单', value: state.orders.find(o => o.id === selected.orderId)?.code || '—' }] : []),
      { label: '申请人', value: `${selected.requester} · ${shortWhen(selected.createdAt)}` },
    ]} />
    {selected.note && <p className="mist-sub">{maskReqText(selected.note)}</p>}
    {selected.cancelled && <span className="mist-note">{selected.cancelled.actor} · {shortWhen(selected.cancelled.at)} · {maskReqText(selected.cancelled.reason)}</span>}
    {!!selected.shipments.length && <DetailBlock title={uiText('寄出记录')}><Timeline events={selected.shipments.slice().reverse().map(s => ({ who: s.actor, when: shortWhen(s.at), text: `${s.sampleCode} · ${s.quantity}${uiUnit(s.unit) ? ` ${uiUnit(s.unit)}` : ''}${s.carrier ? ' · ' + s.carrier : ''}${s.trackingNo ? ' · ' + s.trackingNo : ''}` }))} /></DetailBlock>}
  </DetailBody> : <EmptyState title={uiText(loading ? '正在读取索样申请' : route.id ? '未找到指定索样单' : '选择一条索样申请')} compact />;

  return <>
    <Toolbar right={can && canReadCustomers ? <Button variant="primary" icon={Plus} disabled={locked} onClick={() => editor.open(saveSpec())}>{uiText('新建索样申请')}</Button> : undefined}>
      <SearchField value={query} onChange={setQuery} placeholder={uiText('搜索单号、客户、样品或收件人')} />
    </Toolbar>
    <Pipeline value={filter} onChange={value => setFilter(value as Filter)} items={[
      { value: 'open', label: '待寄出', count: count('open'), color: 'var(--mist-warn)' }, { value: 'sent', label: '已寄出', count: count('sent'), color: 'var(--mist-ok)' },
      { value: 'cancelled', label: '已取消', count: count('cancelled'), color: 'var(--mist-ink-3)' }, { value: 'all', label: '全部', count: count('all'), color: 'var(--mist-ink-2)' },
    ]} />
    <ListDetail freezeLayout={!!dialog} drawerOpen={drawer && (!!selected || !!route.id)} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? displayCustomer(selected.customer) : uiText('索样申请')} preserveDrawerTitle={!!selected} drawerSub={selected?.code} preserveDrawerSub={!!selected}
      list={<Card><DataTable ariaLabel={uiText('索样申请')} loading={loading} rows={pagedShown} rowKey={r => r.id} selectedKey={selected?.id} onRowClick={pick} columns={columns}
        sort={effectiveSort} onSortChange={next => { setSort(next); pagination.setPage(1); }} sortRowsExternally
        empty={<EmptyState title={uiText(rows.length ? '没有符合条件的申请' : '还没有索样申请')} action={rows.length && (query || filter !== 'all') ? <Button onClick={() => { setQuery(''); setFilter('all'); }}>{uiText('清除筛选')}</Button> : undefined} />}
        footer={pagination.pages > 1 ? <Pagination page={pagination.currentPage} pages={pagination.pages} onChange={pagination.setPage} /> : undefined} /></Card>}
      detail={detail} />
    <ModuleEditorDialog spec={dialog} onClose={closeDialog} />
  </>;
}
