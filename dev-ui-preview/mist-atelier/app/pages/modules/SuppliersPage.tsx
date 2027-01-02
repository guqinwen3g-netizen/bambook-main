import {FileRow} from '../../runtime/files';
import { supplierPayableSummary, supplierPayments } from '../../../../../server/src/shared/mistPayables';
import { readRfqs, RFQ_STATE_LABEL } from '../../../../../server/src/shared/mistSourcing';
import { CURRENCIES } from '../../runtime/tradeOptions';
import { interfaceLocale, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { uiText, ui, uiUnit } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** 供应商管理：类型 / 合作状态筛选，档案含产能工艺、认证有效期、评级历史、在手业务与交付表现；暂停 / 停用按生效日阻止新增业务。 */
import { BaseDataImportButton } from './BaseDataImport';
import React from 'react';
import { View } from '../../../../../types';
import { Award, Ban, Building2, Download, FileBadge, Mail, Pause, Pencil, Play, Plus, Scale, SearchX, UserPlus } from 'lucide-react';
import { Avatar, Banner, Button, Card, DataTable, Dropdown, EmptyState, Facts, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, Pipeline, SearchField, TextLink, Timeline, Toolbar, type Column, type Tone } from '../../../../../components/mist';
import type { MistState, MistFile } from '../../../../../server/src/shared/mistWorkspace';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import type { FulfillmentPurchase } from '../../../../../server/src/shared/mistFulfillment';
import { SUPPLIER_GRADES, SUPPLIER_TYPES, marketBusinessDate, supplierGrade, type MarketSupplier, type SupplierCertificate } from '../../../../../server/src/shared/mistMarket';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from '../ConfirmationEmailPicker';
import { PAYEE_RECENT_DAYS } from '../../../../../server/src/shared/mistPayables';
import { supplierStatusOn, isServiceSupplier } from '../../../../../server/src/shared/mistSupplierStatus';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { memberSelectOptions, workspaceMembers } from '../../runtime/members';
import { MIST_BUSINESS_GROUPS, MIST_BUSINESS_GROUP_LABEL } from '../../../../../server/src/shared/mistAccounts';
import { useNav } from '../../nav';
import { composeIntentScope, setComposeIntent } from '../../runtime/composeIntent';
import { ModuleEditorDialog, downloadModuleCsv, type ModuleEditorSpec , moduleFileIds } from './ModuleWorkbench';
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { ActionBar, businessDay, DetailBlock, DetailBody, ListDetail, ListDetailPage, PreviewSummary, shortWhen, useListDetailRoute } from './pageKit';
import { CAPACITY_UNITS, CERTIFICATES, COUNTRIES } from '../../runtime/tradeOptions';
import { fmt } from '../../data';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';

type StatusFilter = 'all' | 'active' | 'paused' | 'blocked';
type FlagFilter = 'all' | 'certExpiring' | 'certExpired' | 'noCert' | 'unrated' | 'scheduled';
const CERT_NEAR_DAYS = 30;
const PAGE_SIZE = 20;
const STATUS_LABEL: Record<MarketSupplier['status'], string> = { active: '合作中', paused: '已暂停', blocked: '已停用' };
const STATUS_TONE: Record<MarketSupplier['status'], Tone> = { active: 'ok', paused: 'warn', blocked: 'bad' };
const GRADE_TONE: Record<string, Tone> = { A: 'ok', B: 'accent', C: 'warn', D: 'bad' };
const gradeTone = (grade: string): Tone => (Object.hasOwn(GRADE_TONE, grade) ? GRADE_TONE[grade] : 'neutral');
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
/** 与服务端 access.ts / agentRead.ts 口径一致：未授权账号仅显示账号末 4 位，忽略空格与连字符后短号或已脱敏号统一折叠为 ****。 */
function maskBankAccountNo(accountNo: string): string {
  const compact = typeof accountNo === 'string' ? accountNo.replace(/[\s-]+/g, '') : '';
  if (!compact) return '';
  if (/^\*+$/.test(compact) || /^•+$/.test(compact)) return '****';
  return compact.length <= 4 ? '****' : `****${compact.slice(-4)}`;
}

export function certificateState(c: SupplierCertificate, day: string): { tone: Tone; label: string; key: 'expired' | 'expiring' | 'valid' } {
  const left = daysBetween(day, c.validUntil);
  return left < 0 ? { tone: 'bad', label: ui`已过期 ${-left} 天`, key: 'expired' } : left <= CERT_NEAR_DAYS ? { tone: 'warn', label: ui`${left} 天后到期`, key: 'expiring' } : { tone: 'neutral', label: ui`有效至 ${c.validUntil}`, key: 'valid' };
}

/** 采购事实推导的供应表现：到货 = 合格 + 退回；准交按最后一次到货日对比供应商确认交期（无确认用要求交期）。 */
export function supplierPerformance(state: MistState | null, supplierId: string) {
  const purchases = (state?.fulfillment.purchases || []).filter(p => p.supplierId === supplierId);
  const receiptsOf = (p: FulfillmentPurchase) => (state?.fulfillment.receipts || []).filter(r => r.purchaseId === p.id && !r.reversed);
  const arrived = (p: FulfillmentPurchase) => Math.round(receiptsOf(p).reduce((n, r) => n + r.quantity + r.rejected, 0) * 10000) / 10000;
  const promised = (p: FulfillmentPurchase) => p.supplierConfirmation?.confirmedDue || p.due;
  // A confirmed final settlement ends further supply even when the original contract was short.
  // Keep the contracted quantity and full-delivery KPI unchanged; pending/reversed settlements do not close work.
  const finalIds = new Set((state?.payables?.settlements || []).filter(s => s.state === 'confirmed' && s.final).map(s => s.purchaseId));
  const shortClosed = purchases.filter(p => p.state === 'approved' && finalIds.has(p.id) && arrived(p) < p.quantity);
  const open = purchases.filter(p => p.state !== 'rejected' && p.state !== 'cancelled' && !finalIds.has(p.id) && arrived(p) < p.quantity);
  const completed = purchases.filter(p => p.state === 'approved' && arrived(p) >= p.quantity).map(p => { const last = receiptsOf(p).map(r => r.date).sort().pop() || ''; return { purchase: p, last, promised: promised(p), onTime: !!last && last <= promised(p) }; });
  const receipts = purchases.flatMap(receiptsOf);
  return { purchases, open, shortClosed, completed, onTime: completed.filter(c => c.onTime).length, receipts: receipts.length, clean: receipts.filter(r => r.rejected === 0).length, arrived, promised };
}
const rate = (part: number, whole: number) => whole ? Math.round(part / whole * 100) + '%' : '—';
const purchaseStage = (p: FulfillmentPurchase) => p.state === 'draft' ? '草稿' : p.state === 'pending' ? '待审批' : p.state === 'rejected' ? '已退回' : p.supplierConfirmation ? '供应商已确认' : p.offlineSend ? '已发送待确认' : '已批准待发送';

export function supplierFlags(s: MarketSupplier, day: string) {
  const flags: Array<{ key: Exclude<FlagFilter, 'all'>; label: string; tone: Tone }> = [];
  const certs = (s.certificates || []).map(c => certificateState(c, day));
  if (certs.some(c => c.key === 'expired')) flags.push({ key: 'certExpired', label: '认证已过期', tone: 'bad' });
  if (certs.some(c => c.key === 'expiring')) flags.push({ key: 'certExpiring', label: `认证 ${CERT_NEAR_DAYS} 天内到期`, tone: 'warn' });
  if (!certs.length) flags.push({ key: 'noCert', label: '未登记认证', tone: 'neutral' });
  if (!s.ratings?.length) flags.push({ key: 'unrated', label: '未评级', tone: 'neutral' });
  if (s.status !== 'active' && supplierStatusOn(s, day) === 'active') flags.push({ key: 'scheduled', label: interfaceLocale() === 'en-US' ? (s.status === 'paused' ? `Pauses ${s.statusFrom}` : `Disables ${s.statusFrom}`) : `${s.statusFrom} 起${s.status === 'paused' ? '暂停' : '停用'}`, tone: 'warn' });
  return flags;
}

export type SupplierWorkbenchProps = {
  attachments: (s: MarketSupplier, locked: boolean) => React.ReactNode;
  history: (id: string) => React.ReactNode;
};

const supplierProfileSource=(s:MarketSupplier)=>stableJson({id:s.id,code:s.code,name:s.name,type:s.type,country:s.country,defaultCurrency:s.defaultCurrency||'',address:s.address,capabilities:s.capabilities,capacity:s.capacity,capacityUnit:s.capacityUnit,leadDays:s.leadDays,note:s.note,handlerIds:Object.fromEntries(MIST_BUSINESS_GROUPS.map(g=>[g,s.handlers?.[g]?.id||'']))});
const supplierContactSource=(c:MarketSupplier['contacts'][number])=>stableJson({id:c.id,name:c.name,role:c.role||'',email:c.email||'',phone:c.phone||'',primary:!!c.primary});
const supplierIdentitySource=(s:MarketSupplier)=>stableJson({id:s.id,code:s.code,name:s.name});
const supplierPrimarySource=(s:MarketSupplier)=>stableJson(s.contacts.filter(c=>c.primary).map(c=>c.id).sort());
const supplierCertificateSource=(c:SupplierCertificate)=>stableJson({id:c.id,name:c.name,number:c.number,issuer:c.issuer,validUntil:c.validUntil,fileIds:c.fileIds});
const supplierBankSource=(a?:NonNullable<MarketSupplier['bankAccounts']>[number])=>a?stableJson(a):'';

export function SupplierWorkbench({ attachments, history }: SupplierWorkbenchProps) {
  const work=useMistWorkspace(),{ state, error, refresh, loading, saving, pending, pendingCreate, workspace } = work, session = useMistSession(), { go, route } = useNav();
  const routeScope=useRouteScope(),live=React.useRef({work,session});React.useLayoutEffect(()=>{live.current={work,session};},[work,session]);
  const [dialog, setDialog] = useRouteDraft<(ModuleEditorSpec & { requiredPerm?: 'write' | 'admin' | 'bank' }) | null>(null);
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspace?.id ?? ''}`;
  const revLock = useRevisionLock(scopeKey, validRevision(workspace?.revision), () => {
    setDialog(null);
    setStatusFilter('all'); setTypeFilter('all'); setGradeFilter('all'); setCountryFilter('all'); setFlagFilter('all'); setQuery('');
    setPicked(route.id || null); setDrawer(!!route.id);
  }, work.getLiveRevision);
  const runWithLock = async (command: Parameters<typeof work.run>[0], snap: LockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前账号或公司已变化，请重新打开供应商');
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await live.current.work.run(command, { expectedRevision: snap.expectedRevision })
        : await live.current.work.run(command);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  const readSupplierRevision = (checked: typeof work) => {
    const g = validRevision(checked.getLiveRevision?.());
    const p = validRevision(checked.workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const runCheckedWithRevision = async (checked: typeof work, command: Parameters<typeof work.run>[0], liveRevision: number, snap: LockSnapshot) => {
    const g = validRevision(checked.getLiveRevision?.());
    const effectiveLive = g !== undefined ? Math.max(g, liveRevision) : liveRevision;
    const expectedRevision = revLock.resolveRevision(effectiveLive);
    try {
      const receipt = expectedRevision !== undefined
        ? await checked.run(command, { expectedRevision })
        : await checked.run(command);
      revLock.recordReceipt(expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  const members = workspaceMembers(workspace, state, session.user);
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all'), [typeFilter, setTypeFilter] = React.useState('all'), [gradeFilter, setGradeFilter] = React.useState('all'), [countryFilter, setCountryFilter] = React.useState('all'), [flagFilter, setFlagFilter] = React.useState<FlagFilter>('all'), [query, setQuery] = React.useState('');
  const clearFilters=()=>{setQuery('');setStatusFilter('all');setTypeFilter('all');setGradeFilter('all');setCountryFilter('all');setFlagFilter('all');};
  const [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id);
  const full = useListDetailRoute();
  React.useEffect(() => { if (route.id) { setPicked(route.id); setDrawer(true); } }, [route.id]);
  const canReadCustomers = (typeof session?.hasPermission !== 'function' || session.hasPermission('relations:read')) && !workspace?.access?.hidden?.some(h => h.key === 'relations');
  const hiddenCustomerNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers: true }, state ? hiddenSideContactData(state, canReadCustomers, true).hiddenTerms : undefined),
    [state, canReadCustomers],
  );
  const maskSupplierCustomerText = (raw?: string | null) =>
    (raw && hiddenCustomerNames.length ? replaceHiddenCounterpartyNames(raw, hiddenCustomerNames, uiText('已隐藏')) : (raw || ''));
  const hasHiddenSupplierCustomerText = (raw?: string | null) =>
    Boolean(raw && hiddenCustomerNames.length && maskSupplierCustomerText(raw) !== raw);
  const stripSupplierSearch = (raw?: string | null) =>
    stripHiddenCounterpartyNames(raw, hiddenCustomerNames, { stripPlaceholders: true });
  const day = marketBusinessDate(businessNow());
  const all = state?.market.suppliers || [];
  const statusNow = (s: MarketSupplier) => supplierStatusOn(s, day);
  const needle = query.trim().toLowerCase();
  const legacyTypes = [...new Set(all.map(s => s.type).filter(t => !(SUPPLIER_TYPES as readonly string[]).includes(t)))];
  const searched = all.filter(s => (!needle || [s.code,s.name,s.type,stripSupplierSearch(s.capabilities),stripSupplierSearch(s.address),...s.contacts.flatMap(c=>[c.name,c.email,c.phone])].filter(Boolean).join(' ').toLowerCase().includes(needle))
    && (typeFilter === 'all' || s.type === typeFilter) && (flagFilter === 'all' || supplierFlags(s, day).some(f => f.key === flagFilter))
    && (gradeFilter === 'all' || (supplierGrade(s)?.grade || 'none') === gradeFilter) && (countryFilter === 'all' || s.country === countryFilter));
  const statusCount = (v: StatusFilter) => searched.filter(s => v === 'all' || statusNow(s) === v).length;
  const perf = React.useMemo(() => new Map(all.map(s => [s.id, supplierPerformance(state, s.id)])), [state, all, interfaceLocale()]);
  const rows = searched.filter(s => statusFilter === 'all' || statusNow(s) === statusFilter).sort((a, b) => ['active', 'paused', 'blocked'].indexOf(statusNow(a)) - ['active', 'paused', 'blocked'].indexOf(statusNow(b)) || a.code.localeCompare(b.code));
  const selected = rows.find(s => s.id === picked) || (picked ? all.find(s => s.id === picked) : undefined);
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([statusFilter, typeFilter, gradeFilter, countryFilter, flagFilter, query, session.sessionKey ?? '', workspace?.id ?? '']);
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const currentPage = Math.min(page, pages);
  const pagedRows = React.useMemo(() => rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE), [rows, currentPage]);
  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  // P6：档案 / 认证 / 联系人需 suppliers:write（业务员即有）；评级与暂停 / 停用 / 恢复需 suppliers:admin。服务端同样校验。
  const can = session.hasPermission('suppliers:write'), canAdmin = session.hasPermission('suppliers:admin'), canContacts = can, canBank = session.hasPermission('invoices:write') && !isRowScoped;
  const isDialogAllowed = (spec: (ModuleEditorSpec & { requiredPerm?: 'write' | 'admin' | 'bank' }) | null) => {
    if (!spec) return false;
    if (spec.requiredPerm === 'write') return can;
    if (spec.requiredPerm === 'admin') return canAdmin;
    if (spec.requiredPerm === 'bank') return canBank;
    return can || canAdmin || canBank;
  };
  const allowedDialog = saving || isDialogAllowed(dialog) ? dialog : null;
  React.useEffect(() => { if (!saving && dialog && !isDialogAllowed(dialog)) setDialog(null); }, [dialog, saving, can, canAdmin, canBank, setDialog]);
  const hiddenSections = new Set((workspace?.access?.hidden || []).map(s => s.key));
  const canSeeProcurement = session.hasPermission('procurement:read') && !hiddenSections.has('procurement');
  const canSeePayables = !hiddenSections.has('payables') && (
    (session.hasPermission('invoices:read') && session.hasPermission('vouchers:read'))
    || session.hasPermission('invoices:reconcile')
    || session.hasPermission('vouchers:write')
  );
  const canSeeProducts = session.hasPermission('products:read') && !hiddenSections.has('products');
  const canReadProcurement = canSeeProcurement && session.canAccessView(View.Procurement);
  const canReadPayables = canSeePayables && session.canAccessView(View.PaymentVouchers);
  const canReadProducts = canSeeProducts && session.canAccessView?.(View.Products) !== false;
  const unavailable=loading||!state,locked = unavailable || saving || !!pending || !!pendingCreate;
  const pick = (s: MarketSupplier) => { setPicked(s.id); setDrawer(true); const { view, id: _id, ...target } = route; go(view, s.id, target, { keepScroll: true }); };
  const typeOptions = (current = '') => [...SUPPLIER_TYPES, ...(current && !(SUPPLIER_TYPES as readonly string[]).includes(current) ? [current] : [])].map(t => ({ value: t, label: t }));
  const productionWhen = (s?:MarketSupplier) => ({key:'type',values:typeOptions(s?.type).map(t=>t.value).filter(t=>t!=='服务商')});
  const profileSpec = (s?: MarketSupplier): ModuleEditorSpec & { requiredPerm: 'write' } => {
    const source=s?supplierProfileSource(s):'',workspaceId=workspace?.id,actorId=session.user?.id,snap=revLock.capture();
    const addressHidden = Boolean(s && hasHiddenSupplierCustomerText(s.address));
    const capabilitiesHidden = Boolean(s && hasHiddenSupplierCustomerText(s.capabilities));
    const noteHidden = Boolean(s && hasHiddenSupplierCustomerText(s.note));
    return {
    requiredPerm: 'write',
    title: s ? `编辑供应商 ${s.name}` : '新增供应商', submitLabel: '保存',
    initialValues: { ...(s ? { code: s.code, name: s.name, type: s.type, country: s.country, defaultCurrency: s.defaultCurrency || '', address: addressHidden ? '' : s.address, capabilities: capabilitiesHidden ? '' : s.capabilities, capacity: s.capacity, capacityUnit: s.capacityUnit, leadDays: s.leadDays, note: noteHidden ? '' : s.note, serviceAddress: addressHidden ? '' : s.address, serviceCapabilities: capabilitiesHidden ? '' : s.capabilities } : { name: '', type: '', country: '', defaultCurrency: '', address: '', capabilities: '', capacity: '', capacityUnit: '', leadDays: '', note: '', serviceAddress: '', serviceCapabilities: '' }), ...Object.fromEntries(MIST_BUSINESS_GROUPS.map(g => ['handler:' + g, s?.handlers?.[g]?.id || ''])) },
    sections: [{ id: 'id', label: '身份', fields: ['code', 'name', 'type', 'country', 'address', 'serviceAddress'] }, { id: 'cap', label: '业务信息', fields: ['defaultCurrency', 'serviceCapabilities', 'capabilities', 'capacity', 'capacityUnit', 'leadDays', 'note'] }, { id: 'handlers', label: '经手人', fields: MIST_BUSINESS_GROUPS.map(g => 'handler:' + g) }],
    fields: [
      ...(s ? [{ key: 'code', label: '供应商编码', readonly: true }] : []), { key: 'name', label: '名称', required: true },
      { key: 'type', label: '供应商类型', type: 'select', required: true, options: typeOptions(s?.type) },
      { key: 'country', label: '国家地区', type: 'choice', options: COUNTRIES },
      { key: 'defaultCurrency', label: '默认结算币种', type: 'select', options: [{ value: '', label: '未指定' }, ...CURRENCIES] },
      { key: 'serviceAddress', label: '经营地址', when: {key:'type',values:['服务商']}, ...(addressHidden ? { readonly: true, hint: '含保密信息，当前不可改写' } : {}) },
      { key: 'serviceCapabilities', label: '服务内容', type: 'textarea', when: {key:'type',values:['服务商']}, ...(capabilitiesHidden ? { readonly: true, hint: '含保密信息，当前不可改写' } : {}) },
      { key: 'address', label: '实际生产地址', when: productionWhen(s), ...(addressHidden ? { readonly: true, hint: '含保密信息，当前不可改写' } : {}) },
      { key: 'capabilities', label: '工艺与生产能力', type: 'textarea', when: productionWhen(s), ...(capabilitiesHidden ? { readonly: true, hint: '含保密信息，当前不可改写' } : {}) },
      { key: 'capacity', label: '月产能', type: 'number', min: 0, when: productionWhen(s) }, { key: 'capacityUnit', label: '产能单位', type: 'choice', options: CAPACITY_UNITS, when: productionWhen(s) },
      { key: 'leadDays', label: '通常交付周期（天）', type: 'number', min: 0, when: productionWhen(s) }, { key: 'note', label: '备注', type: 'textarea', ...(noteHidden ? { readonly: true, hint: '含保密信息，当前不可改写' } : {}) },
      ...MIST_BUSINESS_GROUPS.map(g => ({ key: 'handler:' + g, label: `${MIST_BUSINESS_GROUP_LABEL[g]}经手人`, type: 'select' as const, options: [{ value: '', label: '未指定' }, ...memberSelectOptions(members, { group: g, current: s?.handlers?.[g] })] })),
    ],
    submit: async v => {
      if (!live.current.session.hasPermission('suppliers:write')) throw new Error('当前账号没有供应商写权限');
      const checked=live.current.work,current=s?checked.state?.market.suppliers.find(row=>row.id===s.id):undefined,revision=readSupplierRevision(checked);
      if(!routeScope.isCurrent()||!revLock.isCurrent(snap.scope,snap.epoch)||checked.workspace?.id!==workspaceId||live.current.session.user?.id!==actorId)throw new Error('当前账号或公司已变化，请重新打开供应商');
      if(!checked.state||checked.loading||revision===undefined)throw new Error('供应商资料不可用，请重新读取后核对');
      if(s&&(!current||supplierProfileSource(current)!==source))throw new Error('供应商档案已更新，请重新打开后核对');
      if(s){
        const archivedReason = supplierRelationArchivedReason(checked.state, s.id);
        if (archivedReason) throw new Error(archivedReason);
      }
      // The revision and attachment list belong to the same snapshot whose editable fields were checked.
      const service=isServiceSupplier({type:String(v.type??'')});
      let capacity = 0;
      let leadDays = 0;
      if (!service) {
        const rawCap = String(v.capacity ?? '').trim();
        if (rawCap !== '') {
          if (!/^\d+$/.test(rawCap)) throw new Error('月产能须为非负整数');
          capacity = Number(rawCap);
          if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > 1e9) throw new Error('月产能须为 0–1,000,000,000 的整数');
        }
        const rawLead = String(v.leadDays ?? '').trim();
        if (rawLead !== '') {
          if (!/^\d+$/.test(rawLead)) throw new Error('通常交付周期须为 0–365 天的整数');
          leadDays = Number(rawLead);
          if (!Number.isSafeInteger(leadDays) || leadDays < 0 || leadDays > 365) throw new Error('通常交付周期须为 0–365 天的整数');
        }
      }
      const nextAddress = addressHidden ? (current?.address ?? '') : String((service?v.serviceAddress:v.address)??'');
      const nextCapabilities = capabilitiesHidden ? (current?.capabilities ?? '') : String((service?v.serviceCapabilities:v.capabilities)??'');
      const nextNote = noteHidden ? (current?.note ?? '') : String(v.note??'');
      const r=await runCheckedWithRevision(checked,{type:'market.supplier.save',payload:{id:s?.id,input:{...(s?{code:s.code}:{}),name:String(v.name??''),type:String(v.type??''),country:String(v.country??''),defaultCurrency:String(v.defaultCurrency??''),address:nextAddress,capabilities:nextCapabilities,capacity,capacityUnit:service?'':String(v.capacityUnit??''),leadDays,note:nextNote,fileIds:current?.fileIds||[],handlerIds:Object.fromEntries(MIST_BUSINESS_GROUPS.map(g=>[g,String(v['handler:'+g]??'')]))}}},revision,snap);
      const id=String((r.result as{id?:string}).id||'');if(!s&&id&&routeScope.isCurrent()&&revLock.isCurrent(snap.scope,snap.epoch)&&live.current.work.workspace?.id===workspaceId&&live.current.session.user?.id===actorId){setPicked(id);go('suppliers',id);}
    },
  };};
  const certSpec = (s: MarketSupplier, c?: SupplierCertificate,remove=false): ModuleEditorSpec & { requiredPerm: 'write' } => {
    const source=c?supplierCertificateSource(c):'',identity=supplierIdentitySource(s),workspaceId=workspace?.id,actorId=session.user?.id,snap=revLock.capture();
    const certNameHidden = Boolean(c && hasHiddenSupplierCustomerText(c.name));
    const certIssuerHidden = Boolean(c && hasHiddenSupplierCustomerText(c.issuer));
    return {
      requiredPerm: 'write',
      title:remove?`删除认证 ${maskSupplierCustomerText(c?.name)}`:c?`更新认证 ${maskSupplierCustomerText(c.name)}`:`登记 ${s.name} 的认证`,submitLabel:remove?'删除':'保存',submitVariant:remove?'danger':undefined,description:remove?'仅限登记错误；过期认证请保留。':undefined,
      initialValues:remove?{}:c?{name:certNameHidden?'':c.name,number:c.number,issuer:certIssuerHidden?'':c.issuer,validUntil:c.validUntil,files:(c.fileIds||[]).join(',')}:{name:'',number:'',issuer:'',validUntil:'',files:''},
      fields:remove?[]:[{key:'name',label:'认证名称',type:'choice',options:CERTIFICATES,required:!certNameHidden,...(certNameHidden?{readonly:true,hint:'含保密信息，当前不可改写'}:{})},{key:'number',label:'证书编号'},{key:'issuer',label:'发证机构',...(certIssuerHidden?{readonly:true,hint:'含保密信息，当前不可改写'}:{})},{key:'validUntil',label:'有效期至',type:'date',required:true},{key:'files',label:'证书扫描件',type:'files'}],
      submit:async v=>{
        if (!live.current.session.hasPermission('suppliers:write')) throw new Error('当前账号没有供应商写权限');
        const checked=live.current.work,current=checked.state?.market.suppliers.find(row=>row.id===s.id),cert=c?current?.certificates?.find(row=>row.id===c.id):undefined,revision=readSupplierRevision(checked);
        if(!routeScope.isCurrent()||!revLock.isCurrent(snap.scope,snap.epoch)||checked.workspace?.id!==workspaceId||live.current.session.user?.id!==actorId)throw new Error('当前账号或公司已变化，请重新打开认证');
        if(!checked.state||checked.loading||revision===undefined)throw new Error('认证资料不可用，请重新读取后核对');
        if(!current||supplierIdentitySource(current)!==identity||c&&(!cert||supplierCertificateSource(cert)!==source))throw new Error('认证资料已更新，请重新打开后核对');
        if (!remove) {
          const archivedReason = supplierRelationArchivedReason(checked.state, s.id);
          if (archivedReason) throw new Error(archivedReason);
          const validUntil = String(v.validUntil ?? '').trim();
          if (!isCalendarDay(validUntil)) throw new Error('认证有效期日期无效');
          const nextName = certNameHidden ? (cert?.name ?? '') : String(v.name??'');
          const nextIssuer = certIssuerHidden ? (cert?.issuer ?? '') : String(v.issuer??'');
          return runCheckedWithRevision(checked,{type:'market.supplier.certificate.save',payload:{supplierId:s.id,id:c?.id,name:nextName,number:String(v.number??''),issuer:nextIssuer,validUntil,fileIds:moduleFileIds(v.files)}},revision,snap);
        }
        return remove&&c?runCheckedWithRevision(checked,{type:'market.supplier.certificate.delete',payload:{supplierId:s.id,id:c.id}},revision,snap):undefined;
      },
    };
  };
  // 收款账户：财务登记；更换须写明核实方式（按合同或既有记录中的电话回拨、盖章变更函），原账户保留为已替换。
  const bankSpec = (s: MarketSupplier, currency = 'CNY'): ModuleEditorSpec & { requiredPerm: 'bank' } => {
    const current = s.bankAccounts?.find(a => a.state === 'active' && a.currency === currency);
    const sources=new Map((s.bankAccounts||[]).filter(a=>a.state==='active').map(a=>[a.currency,supplierBankSource(a)])),identity=supplierIdentitySource(s),workspaceId=workspace?.id,actorId=session.user?.id,snap=revLock.capture();
    return { requiredPerm: 'bank', title: current ? `变更 ${s.name} 的收款账户` : `登记 ${s.name} 的收款账户`, submitLabel: '保存',
      description: current ? '变更后，按原账户提交的付款申请需撤回重新审批。' : undefined,
      initialValues: { currency, accountName: current?.accountName || s.name, bankName: '', accountNo: '', swift: '', verification: '' },
      fields: [{ key: 'currency', label: '币种', type: 'select', required: true, options: CURRENCIES.map(c => ({ value: c.value, label: c.label })) }, { key: 'accountName', label: '账户名称', required: true }, { key: 'bankName', label: '开户行', required: true },
        { key: 'accountNo', label: '账号', required: true, sensitive: true }, { key: 'swift', label: 'SWIFT（境外）', sensitive: true }, { key: 'verification', label: '核实记录', type: 'textarea', required: true, hint: '向谁、通过合同或既有记录中的电话核实，或盖章变更函' }],
      submit: async v => {
        if (!live.current.session.hasPermission('invoices:write') || Array.isArray(live.current.work.workspace?.access?.manageableCustomerIds)) throw new Error('当前账号没有收款账户登记权限');
        const checked=live.current.work,source=checked.state?.market.suppliers.find(row=>row.id===s.id),selectedCurrency=String(v.currency??'CNY').trim().toUpperCase(),active=source?.bankAccounts?.find(a=>a.state==='active'&&a.currency===selectedCurrency),revision=readSupplierRevision(checked);
        if(!routeScope.isCurrent()||!revLock.isCurrent(snap.scope,snap.epoch)||checked.workspace?.id!==workspaceId||live.current.session.user?.id!==actorId)throw new Error('当前账号或公司已变化，请重新打开收款账户');
        if(!checked.state||checked.loading||revision===undefined)throw new Error('收款资料不可用，请重新读取后核对');
        if(!source||supplierIdentitySource(source)!==identity||supplierBankSource(active)!==(sources.get(selectedCurrency)||''))throw new Error('收款账户已更新，请重新打开后核对');
        const archivedReason = supplierRelationArchivedReason(checked.state, s.id);
        if (archivedReason) throw new Error(archivedReason);
        if (source.status === 'blocked' || supplierStatusOn(source, marketBusinessDate(businessNow())) === 'blocked') {
          throw new Error('该供应商已停用，不能新增或变更收款账户');
        }
        const rawAccountNo = String(v.accountNo ?? '').replace(/\s+/g, '');
        if (!/^[A-Za-z0-9-]{6,40}$/.test(rawAccountNo)) {
          throw new Error('收款账号须为 6–40 位字母、数字或连字符');
        }
        const rawSwift = String(v.swift ?? '').trim().toUpperCase();
        if (rawSwift && !/^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(rawSwift)) {
          throw new Error('SWIFT 代码须为 8 位或 11 位字母数字');
        }
        const rawVerification = String(v.verification ?? '').trim();
        if (rawVerification.length < 6) {
          throw new Error('核实记录至少填写 6 个字以明确核实方式');
        }
        return runCheckedWithRevision(checked,{type:'market.supplier.bank.save',payload:{supplierId:s.id,currency:selectedCurrency,accountName:String(v.accountName??''),bankName:String(v.bankName??''),accountNo:rawAccountNo,swift:rawSwift,verification:rawVerification}},revision,snap);
      } };
  };
  const bankDisableSpec = (s: MarketSupplier, a: NonNullable<MarketSupplier['bankAccounts']>[number]): ModuleEditorSpec & { requiredPerm: 'bank' } => {
    const original=supplierBankSource(a),identity=supplierIdentitySource(s),workspaceId=workspace?.id,actorId=session.user?.id,snap=revLock.capture();
    return {
    requiredPerm: 'bank',
    title: `停用收款账户 ${a.currency} · 尾号 ${a.accountNo.slice(-4)}`, submitLabel: '停用', submitVariant: 'danger',
    description: '按该账户提交的付款申请需撤回，按新账户重新审批。', initialValues: { reason: '' },
    fields: [{ key: 'reason', label: '停用原因', type: 'textarea', required: true }],
    submit: async v => {
      if (!live.current.session.hasPermission('invoices:write') || Array.isArray(live.current.work.workspace?.access?.manageableCustomerIds)) throw new Error('当前账号没有停用收款账户权限');
      const checked=live.current.work,source=checked.state?.market.suppliers.find(row=>row.id===s.id),current=source?.bankAccounts?.find(row=>row.id===a.id),revision=readSupplierRevision(checked);
      if(!routeScope.isCurrent()||!revLock.isCurrent(snap.scope,snap.epoch)||checked.workspace?.id!==workspaceId||live.current.session.user?.id!==actorId)throw new Error('当前账号或公司已变化，请重新打开收款账户');
      if(!checked.state||checked.loading||revision===undefined)throw new Error('收款资料不可用，请重新读取后核对');
      if(!source||supplierIdentitySource(source)!==identity||!current||current.state!=='active'||supplierBankSource(current)!==original)throw new Error('收款账户已更新，请重新打开后核对');
      return runCheckedWithRevision(checked,{type:'market.supplier.bank.disable',payload:{supplierId:s.id,accountId:a.id,reason:String(v.reason??'')}},revision,snap);
    },
  };};
  const deleteCertSpec = (s: MarketSupplier, c: SupplierCertificate): ModuleEditorSpec & { requiredPerm: 'write' } => certSpec(s,c,true);
  const rateSpec = (s: MarketSupplier): ModuleEditorSpec & { requiredPerm: 'admin' } => {
    const snap = revLock.capture();
    return {
    requiredPerm: 'admin',
    title: `评级 ${s.name}`, submitLabel: '保存评级', description: '每次评级单独记录，历史评级保留。',
    initialValues: { grade: supplierGrade(s)?.grade || 'B', period: '', note: (() => { const p = perf.get(s.id); return p ? [p.completed.length ? `准交 ${rate(p.onTime, p.completed.length)}（${p.onTime}/${p.completed.length} 单）` : '', p.receipts ? `来料无退货 ${rate(p.clean, p.receipts)}（${p.clean}/${p.receipts} 批）` : ''].filter(Boolean).join('；') : ''; })() },
    fields: [{ key: 'grade', label: '评级', type: 'select', required: true, options: SUPPLIER_GRADES.map(g => ({ value: g, label: g })) }, { key: 'period', label: '评级周期', required: true, hint: '例如 2026 Q3' }, { key: 'note', label: '评级依据', type: 'textarea', required: true, hint: '准交、品质、响应等事实依据' }],
    submit: v => {
      if (!live.current.session.hasPermission('suppliers:admin')) throw new Error('当前账号没有供应商管理权限');
      const liveState = live.current.work.state;
      const liveSupplier = liveState?.market.suppliers.find(row => row.id === s.id);
      if (liveState) {
        const archivedReason = supplierRelationArchivedReason(liveState, s.id);
        if (archivedReason) throw new Error(archivedReason);
        const heldReason = relationHoldReason(liveState, { supplierId: s.id });
        if (heldReason) throw new Error(heldReason);
      }
      if (liveSupplier && (liveSupplier.status === 'blocked' || supplierStatusOn(liveSupplier, marketBusinessDate(businessNow())) === 'blocked')) {
        throw new Error('该供应商已停用，不能进行评级');
      }
      return runWithLock({ type: 'market.supplier.rate', payload: { supplierId: s.id, grade: String(v.grade) as typeof SUPPLIER_GRADES[number], period: String(v.period ?? ''), note: String(v.note ?? '') } }, snap);
    },
  }; };
  const statusSpec = (s: MarketSupplier, next: MarketSupplier['status']): ModuleEditorSpec & { requiredPerm: 'admin' } => {
    const snap = revLock.capture();
    const open = perf.get(s.id)?.open || [];
    const handover = open.length ? `在手业务 ${open.length} 单（${open.map(p => p.code).join('、')}）不受影响，将继续执行；如需转给其他供应商，打开该采购单使用“转给其他供应商”（仅限已批准、尚未收货的合同；已有收货的按实收结算后，剩余数量另行询价建单）。` : '当前没有在手业务。';
    return next === 'active'
      ? { requiredPerm: 'admin', title: `恢复与 ${s.name} 的合作`, submitLabel: '恢复合作', initialValues: { reason: '' }, fields: [{ key: 'reason', label: '恢复原因', type: 'textarea', required: true, hint: '例如整改复核通过' }], submit: v => { if (!live.current.session.hasPermission('suppliers:admin')) throw new Error('当前账号没有供应商管理权限'); return runWithLock({ type: 'market.supplier.status', payload: { id: s.id, status: 'active', reason: String(v.reason ?? '') } }, snap); } }
      : { requiredPerm: 'admin', title: `${next === 'paused' ? '暂停' : '停用'}供应商 ${s.name}`, submitLabel: next === 'paused' ? '暂停合作' : '停用', submitVariant: next === 'blocked' ? 'danger' : undefined, description: `生效后不能再为该供应商新建采购单或建档引用。${handover}`,
          initialValues: { reason: '', effectiveDate: day }, fields: [{ key: 'reason', label: next === 'paused' ? '暂停原因' : '停用原因', type: 'textarea', required: true }, { key: 'effectiveDate', label: '生效日', type: 'date', required: true, hint: '不能早于今天' }],
          submit: v => {
            if (!live.current.session.hasPermission('suppliers:admin')) throw new Error('当前账号没有供应商管理权限');
            const effectiveDate = String(v.effectiveDate ?? '').trim();
            if (!isCalendarDay(effectiveDate) || effectiveDate < marketBusinessDate(businessNow())) {
              throw new Error('生效日不能早于今天');
            }
            return runWithLock({ type: 'market.supplier.status', payload: { id: s.id, status: next, reason: String(v.reason ?? ''), effectiveDate } }, snap);
          } };
  };
  const contactSpec = (s: MarketSupplier, c?: MarketSupplier['contacts'][number],remove=false): ModuleEditorSpec & { requiredPerm: 'write' } => {
    const source=c?supplierContactSource(c):'',identity=supplierIdentitySource(s),primary=supplierPrimarySource(s),workspaceId=workspace?.id,actorId=session.user?.id,snap=revLock.capture();
    return {
      requiredPerm: 'write',
      title:remove?`删除联系人 ${c?.name}`:c?`编辑联系人 ${c.name}`:`添加 ${s.name} 的联系人`,submitLabel:remove?'删除':'保存',submitVariant:remove?'danger':undefined,initialValues:remove?{}:c?{...c}:{name:'',role:'',email:'',phone:'',primary:!s.contacts.length},
      fields:remove?[]:[{key:'name',label:'联系人姓名',required:true},{key:'role',label:'岗位'},{key:'email',label:'邮箱'},{key:'phone',label:'电话'},{key:'primary',label:'主联系人',type:'checkbox'}],
      submit:async v=>{
        if (!live.current.session.hasPermission('suppliers:write')) throw new Error('当前账号没有供应商写权限');
        const checked=live.current.work,current=checked.state?.market.suppliers.find(row=>row.id===s.id),contact=c?current?.contacts.find(row=>row.id===c.id):undefined,revision=readSupplierRevision(checked);
        if(!routeScope.isCurrent()||!revLock.isCurrent(snap.scope,snap.epoch)||checked.workspace?.id!==workspaceId||live.current.session.user?.id!==actorId)throw new Error('当前账号或公司已变化，请重新打开联系人');
        if(!checked.state||checked.loading||revision===undefined)throw new Error('联系人资料不可用，请重新读取后核对');
        if(!current||supplierIdentitySource(current)!==identity||c&&(!contact||supplierContactSource(contact)!==source))throw new Error('联系人资料已更新，请重新打开后核对');
        if(!remove){
          const archivedReason = supplierRelationArchivedReason(checked.state, s.id);
          if (archivedReason) throw new Error(archivedReason);
          const emailRaw = String(v.email ?? '').trim();
          if (emailRaw && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) throw new Error('联系人邮箱格式无效');
          if(v.primary&&supplierPrimarySource(current)!==primary)throw new Error('主联系人已更新，请重新打开后核对');
        }
        return remove&&c?runCheckedWithRevision(checked,{type:'market.contact.delete',payload:{kind:'supplier',parentId:s.id,id:c.id}},revision,snap):runCheckedWithRevision(checked,{type:'market.contact.save',payload:{kind:'supplier',parentId:s.id,id:c?.id,name:String(v.name??''),role:String(v.role??''),email:String(v.email??'').trim(),phone:String(v.phone??''),primary:!!v.primary}},revision,snap);
      },
    };
  };
  const columns: Column<MarketSupplier>[] = [
    { key: 'name', header: '供应商', width: 'minmax(170px,1.3fr)', render: s => <ObjectCell name={s.name} meta={<><Mono preserve>{s.code}</Mono> · {uiText(s.type)}</>} /> },
    { key: 'grade', header: '评级', width: '64px', render: s => { const g = supplierGrade(s); return g ? <Pill tone={gradeTone(g.grade)}>{g.grade}</Pill> : <span className="mist-muted">—</span>; } },
    { key: 'certs', header: '认证', width: 'minmax(120px,1fr)', hideOnMobile: true, render: s => { const certs = s.certificates || [], worst = certs.map(c => certificateState(c, day)).sort((a, b) => ['expired', 'expiring', 'valid'].indexOf(a.key) - ['expired', 'expiring', 'valid'].indexOf(b.key))[0]; return certs.length ? <span className="mist-col" style={{ gap: 2 }}><span>{certs.map(c => maskSupplierCustomerText(c.name).split(' ')[0]).join(' · ')}</span>{worst && worst.key !== 'valid' && <small className={worst.tone === 'bad' ? 'mist-tone-bad' : 'mist-tone-warn'}>{uiText(worst.label)}</small>}</span> : <span className="mist-muted">{uiText("未登记")}</span>; } },
    { key: 'open', header: '在手', width: '64px', align: 'right', render: s => canSeeProcurement ? <span className="mist-num">{perf.get(s.id)?.open.length || 0}</span> : <span className="mist-muted">—</span> },
    { key: 'ontime', header: '准交率', width: '80px', align: 'right', hideOnMobile: true, render: s => { if (!canSeeProcurement) return <span className="mist-muted">—</span>; const p = perf.get(s.id); return p?.completed.length ? <span className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span className="mist-num">{rate(p.onTime, p.completed.length)}</span><small className="mist-muted">{p.onTime}/{p.completed.length}{uiText(" 单")}</small></span> : <span className="mist-muted">—</span>; } },
    { key: 'status', header: '状态', width: '92px', render: s => { const now = statusNow(s), scheduled = supplierFlags(s, day).find(f => f.key === 'scheduled'); return <span className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={STATUS_TONE[now]}>{uiText(STATUS_LABEL[now])}</Pill>{scheduled && <small className="mist-tone-warn">{uiText(scheduled.label)}</small>}</span>; } },
  ];
  const empty = !state ? <EmptyState icon={Building2} title={uiText("供应商资料未读取")} /> : all.length
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的供应商")} action={<Button onClick={clearFilters}>{uiText("清除筛选")}</Button>} />
    : <EmptyState icon={Building2} title={uiText("还没有供应商")} action={can ? <Button icon={Plus} disabled={locked} onClick={() => setDialog(profileSpec())}>{uiText("新增供应商")}</Button> : undefined} />;
  const canReadBankAccount = session.hasPermission('invoices:write') || session.hasPermission('vouchers:read') || session.hasPermission('vouchers:write');
  const detail = selected && state
    ? <SupplierDetail s={selected} state={state} day={day} can={can} canAdmin={canAdmin} canContacts={canContacts} locked={locked} perf={perf.get(selected.id)!} canProcure={session.hasPermission('procurement:write')} canSeeProcurement={canSeeProcurement} canSeePayables={canSeePayables} canSeeProducts={canSeeProducts} canReadProcurement={canReadProcurement} canReadPayables={canReadPayables} canReadProducts={canReadProducts} canBank={canBank} canReadBankAccount={canReadBankAccount} maskCustomerText={maskSupplierCustomerText} onBank={currency => setDialog(bankSpec(selected, currency))} onBankDisable={a => setDialog(bankDisableSpec(selected, a))} onRfq={() => go('procurement', undefined, { section: 'rfq:' + selected.id })}
        onEdit={() => setDialog(profileSpec(selected))} onRate={() => setDialog(rateSpec(selected))} onCert={c => setDialog(certSpec(selected, c))} onDeleteCert={c => setDialog(deleteCertSpec(selected, c))}
        onStatus={n => setDialog(statusSpec(selected, n))} onContact={c => setDialog(contactSpec(selected, c))} onContactDelete={c => setDialog(contactSpec(selected,c,true))} onOpen={(view, id, extra) => (extra ? go(view, id, extra) : go(view, id))}
        attachments={attachments(selected, !can)} history={history(selected.id)} />
    : <EmptyState icon={Building2} title={uiText("供应商档案")} compact />;
  const summary = selected ? (() => {
    const now = statusNow(selected), g = supplierGrade(selected), p = perf.get(selected.id), certs = selected.certificates || [], contact = selected.contacts.find(c => c.primary);
    const alerts = supplierFlags(selected, day).filter(f => f.key === 'certExpired' || f.key === 'certExpiring' || f.key === 'scheduled');
    return <PreviewSummary openLabel="打开供应商档案" onOpen={() => full.open(selected.id)} data={{
      code: selected.code, status: <Pill tone={STATUS_TONE[now]}>{uiText(STATUS_LABEL[now])}</Pill>, title: selected.name,
      description: [uiText(selected.type), selected.country].filter(Boolean).join(' · '),
      facts: [
        { label: '评级', value: g ? g.grade : uiText('未评级') }, { label: '认证', value: certs.length ? ui`${certs.length} 项` : uiText('未登记') },
        ...(!isServiceSupplier(selected)?[...(canSeeProcurement ? [{ label: '在手采购', value: ui`${p?.open.length || 0} 单` }, { label: '准交率', value: p?.completed.length ? rate(p.onTime, p.completed.length) : uiText('暂无完成单') }] : []),
        { label: '通常交付周期', value: selected.leadDays > 0 ? ui`${selected.leadDays} 天` : uiText('未填') }]:[]), { label: '主联系人', value: contact ? contact.name : selected.contacts.length ? uiText('未指定') : uiText('未登记') },
      ],
      extra: alerts.length ? <div className="mist-row" style={{ flexWrap: 'wrap' }}>{alerts.map(f => <Pill key={f.key} tone={f.tone}>{uiText(f.label)}</Pill>)}</div> : undefined,
    }} />;
  })() : null;
  if (full.active && selected && state) return <><ListDetailPage backLabel="供应商管理" onBack={full.back}>{detail}</ListDetailPage><ModuleEditorDialog spec={allowedDialog} onClose={() => setDialog(null)} /></>;
  return <><MistPage>
    <PageHeader eyebrow={uiText("客户与市场 · 供应商")} title={uiText("供应商管理")}
      actions={<>
        {(can || saving) && <BaseDataImportButton kind="supplier" disabled={locked} />}
        <Button icon={Download} disabled={unavailable} onClick={() => downloadModuleCsv('供应商.csv', ['编码', '名称', '类型', '地址', '工艺与能力', '月产能', '产能单位', '交付周期天', '评级', '认证', '在手单', '准交', '状态'], rows.map(s => { const p = perf.get(s.id); return [s.code, s.name, s.type, maskSupplierCustomerText(s.address), maskSupplierCustomerText(s.capabilities), s.capacity, s.capacityUnit, s.leadDays, supplierGrade(s)?.grade || '', (s.certificates || []).map(c => `${maskSupplierCustomerText(c.name)}(${c.validUntil})`).join('；'), canSeeProcurement ? (p?.open.length || 0) : '', canSeeProcurement && p?.completed.length ? `${p.onTime}/${p.completed.length}` : '', STATUS_LABEL[statusNow(s)]]; }))}>{uiText("导出")}</Button>
        {can && <Button variant="primary" icon={Plus} disabled={locked} data-ai-guide="suppliers.create" data-ai-guide-label={uiText("新增供应商")} onClick={() => setDialog(profileSpec())}>{uiText("新增供应商")}</Button>}
      </>} />
    {!can && <div className="mist-section"><Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("你的账号没有供应商写权限，可以查看档案、认证与交付表现。")}</Banner></div>}
    {error && <FailureNotice title={"供应商数据未加载"} detail={error} retry={() => void refresh()} />}
    {state && <Pipeline<StatusFilter> value={statusFilter} onChange={setStatusFilter} items={[
      { value: 'all', label: '全部', count: statusCount('all'), color: 'var(--mist-ink-2)' },
      { value: 'active', label: '合作中', count: statusCount('active'), color: 'var(--mist-ok)' },
      { value: 'paused', label: '已暂停', count: statusCount('paused'), color: 'var(--mist-warn)' },
      { value: 'blocked', label: '已停用', count: statusCount('blocked'), color: 'var(--mist-bad)' },
    ]} />}
    <Toolbar>
      <span data-ai-guide="suppliers.search" data-ai-guide-label={uiText("搜索供应商")} style={{ display: 'inline-flex', maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索名称、编码、工艺、地址或联系人")} /></span>
      <Dropdown label={uiText("评级")} value={gradeFilter} onChange={setGradeFilter} options={[{ value: 'all', label: '全部' }, ...SUPPLIER_GRADES.map(g => ({ value: g, label: g })), { value: 'none', label: '未评级' }]} />
      <Dropdown label={uiText("国家地区")} value={countryFilter} onChange={setCountryFilter} options={[{ value: 'all', label: '全部' }, ...[...new Set(all.map(x => x.country).filter(Boolean))].sort().map(c => ({ value: c, label: c, preserveLabel: true }))]} />
      <Dropdown label={uiText("类型")} value={typeFilter} onChange={setTypeFilter} options={[{ value: 'all', label: '全部' }, ...[...SUPPLIER_TYPES, ...legacyTypes].map(t => ({ value: t, label: `${(SUPPLIER_TYPES as readonly string[]).includes(t) ? uiText(t) : t} · ${all.filter(s => s.type === t).length}`, preserveLabel: true }))]} />
      <Dropdown<FlagFilter> label={uiText("提醒")} value={flagFilter} onChange={setFlagFilter} options={[{ value: 'all', label: '全部' }, { value: 'certExpired', label: '认证已过期' }, { value: 'certExpiring', label: `认证 ${CERT_NEAR_DAYS} 天内到期` }, { value: 'noCert', label: '未登记认证' }, { value: 'unrated', label: '未评级' }, { value: 'scheduled', label: '即将暂停 / 停用' }]} />
    </Toolbar>
    <ListDetail drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? `${selected.code} · ${selected.name}` : '供应商档案'} preserveDrawerTitle={!!selected} drawerSub={selected?.type}
      list={<Card><DataTable ariaLabel={uiText("供应商列表")} loading={loading} rows={pagedRows} rowKey={s => s.id} selectedKey={selected?.id} density="comfy" onRowClick={pick} columns={columns} empty={empty} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>}
      detail={detail} summary={summary} />
  </MistPage><ModuleEditorDialog spec={allowedDialog} onClose={() => setDialog(null)} /></>;
}

/** Correspondence with this supplier: messages linked to it or exchanged with its contacts, and a mailbox draft addressed to them. */
function SupplierMail({ s, state }: { s: MarketSupplier; state: MistState }) {
  const { go } = useNav(), session = useMistSession(), { workspace } = useMistWorkspace(), locale = useInterfaceLanguage();
  const canReadEmails = (typeof session?.hasPermission !== 'function' || session.hasPermission('emails:read')) && !workspace?.access?.hidden?.some(h => h.key === 'email');
  const canOpenEmails = canReadEmails && session.canAccessView?.(View.Emails) !== false;
  const canReadCustomers = (typeof session?.hasPermission !== 'function' || session.hasPermission('relations:read')) && !workspace?.access?.hidden?.some(h => h.key === 'relations');
  const hiddenSide = React.useMemo(
    () => hiddenSideContactData(state, canReadCustomers, true),
    [state, canReadCustomers],
  );
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers: true }, hiddenSide.hiddenTerms),
    [state, canReadCustomers, hiddenSide],
  );
  const maskText = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames, uiText('已隐藏')) : (raw || ''));
  if (!canReadEmails) {
    return <DetailBlock title={uiText('邮件')}>
      <span className="mist-muted">{uiText('当前账号无权查看往来邮件。')}</span>
    </DetailBlock>;
  }
  const emails = new Set(s.contacts.filter(c => c.email).map(c => c.email.toLowerCase()));
  const rows = (state.email?.messages || []).filter(m => m.folder !== 'trash' && (m.links.some(l => l.kind === 'supplier' && l.id === s.id) || emails.has(m.from.address.toLowerCase()) || m.to.some(t => emails.has(t.address.toLowerCase())))).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20);
  const primary = s.contacts.find(c => c.primary && c.email) || s.contacts.find(c => c.email);
  return <DetailBlock title={ui`邮件 · ${rows.length}`} aside={canOpenEmails && session.hasPermission('emails:write') && (state.email?.accounts || []).some(a => !a.removed) ? <Button variant="quiet" icon={Mail} onClick={() => { setComposeIntent({ to: primary?.email || '', subject: '', links: [{ kind: 'supplier', id: s.id }] }, composeIntentScope(session, workspace?.id)); go('emails'); }}>{uiText('写邮件')}</Button> : undefined}>
    {rows.length ? <div className="mist-col" style={{ gap: 4 }}>{rows.map(m => {
      const touchesHidden = messageTouchesHiddenSide(state, m, canReadCustomers, true, hiddenSide);
      const subjectText = touchesHidden ? uiText('已隐藏') : (m.subject ? maskText(m.subject) : uiText('（无主题）'));
      const partyText = touchesHidden
        ? uiText('已隐藏')
        : m.folder === 'sent'
          ? m.to.map(t => maskText(t.name || t.address)).join(locale === 'en-US' ? ', ' : '、')
          : maskText(m.from.name || m.from.address);
      const label = `${subjectText} · ${partyText} · ${m.at.slice(0, 10)}`;
      return canOpenEmails && !touchesHidden ? <TextLink key={m.id} onClick={() => go('emails', m.id)}>{label}</TextLink> : <span key={m.id} className="mist-note">{label}</span>;
    })}</div> : <span className="mist-muted">{uiText('还没有往来邮件。')}</span>}
  </DetailBlock>;
}
/** Certificate originals follow the same read scope as the current workspace files. */
function SupplierCertificateFiles({ids,files,formatName}:{ids:string[];files:MistFile[];formatName?:(name:string)=>string}){
  const [failed,setFailed]=React.useState(false),known=files.filter(file=>ids.includes(file.id));
  const scope=ids.join('|')+':'+known.map(file=>file.id).join('|');
  React.useEffect(()=>setFailed(false),[scope]);
  if(!ids.length)return null;
  return <div className="mist-col" data-supplier-certificate-files onClickCapture={()=>setFailed(false)}>
    {(failed||known.length!==ids.length)&&<span role="alert" className="mist-muted">{uiText('附件暂不可用')}</span>}
    {known.map(file=><FileRow key={file.id} file={file} files={known} formatName={formatName} onError={()=>setFailed(true)}/>)}
  </div>;
}

function SupplierDetail({ s, state, day, can, canAdmin, canContacts, canProcure, canSeeProcurement, canSeePayables, canSeeProducts, canReadProcurement, canReadPayables, canReadProducts, canBank, canReadBankAccount, maskCustomerText, onBank, onBankDisable, onRfq, locked, perf, onEdit, onRate, onCert, onDeleteCert, onStatus, onContact, onContactDelete, onOpen, attachments, history }: {
  s: MarketSupplier; state: MistState; day: string; can: boolean; canAdmin: boolean; canContacts: boolean; canProcure: boolean; canSeeProcurement: boolean; canSeePayables: boolean; canSeeProducts: boolean; canReadProcurement: boolean; canReadPayables: boolean; canReadProducts: boolean; canBank: boolean; canReadBankAccount: boolean; maskCustomerText: (raw?: string | null) => string; onBank: (currency?: string) => void; onBankDisable: (a: NonNullable<MarketSupplier['bankAccounts']>[number]) => void; onRfq: () => void; locked: boolean; perf: ReturnType<typeof supplierPerformance>;
  onEdit: () => void; onRate: () => void; onCert: (c?: SupplierCertificate) => void; onDeleteCert: (c: SupplierCertificate) => void; onStatus: (s: MarketSupplier['status']) => void;
  onContact: (c?: MarketSupplier['contacts'][number]) => void; onContactDelete: (c: MarketSupplier['contacts'][number]) => void; onOpen: (view: string, id?: string, extra?: Record<string, string | undefined>) => void; attachments: React.ReactNode; history: React.ReactNode;
}) {
  const service=isServiceSupplier(s);
  const now = supplierStatusOn(s, day), grade = supplierGrade(s), flags = supplierFlags(s, day), certs = s.certificates || [];
  const rawHeld = relationHoldReason(state, { supplierId: s.id });
  const held = rawHeld ? maskCustomerText(rawHeld) : '';
  const archived = supplierRelationArchivedReason(state, s.id);
  const products = canSeeProducts ? state.market.products.filter(p => p.supplierId === s.id) : [];
  const writeReason = !can ? '没有供应商写权限' : false, adminReason = !canAdmin ? '评级与合作状态须由主管（供应商管理权限）办理' : false;
  const primary = s.contacts.find(c => c.primary);
  const banner: { tone: Tone; title: string; text: string } | null =
    now !== 'active' ? { tone: now === 'paused' ? 'warn' : 'bad', title: ui`${uiText(STATUS_LABEL[now])} · ${s.statusFrom} 起`, text: `${maskCustomerText(s.blockReason)}${uiText('。不能新建采购单或引用建档；')}${canSeeProcurement ? (perf.open.length ? ui`在手业务 ${perf.open.length} 单继续执行。` : uiText('当前没有在手业务。')) : uiText('已有在手业务继续执行。')}` }
    : s.status !== 'active' ? { tone: 'warn', title: ui`将于 ${s.statusFrom} ${uiText(s.status === 'paused' ? '暂停合作' : '停用')}`, text: `${maskCustomerText(s.blockReason)}${uiText('。生效前仍可正常下单。')}` }
    : flags.some(f => f.key === 'certExpired') ? { tone: 'warn', title: uiText('有认证已过期'), text: uiText('请向供应商索取新证书并更新有效期；客户要求该认证的订单下单前须核对。') } : null;
  return <DetailBody data-supplier-detail={s.id} heading={<div><span className="mist-mono mist-muted">{s.code}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4, overflowWrap: 'anywhere' }}>{s.name}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}>
      <Pill tone={STATUS_TONE[now]}>{uiText(STATUS_LABEL[now])}</Pill>
      {held && <Pill tone="bad">{uiText('已冻结')}</Pill>}
      <Pill>{uiText(s.type)}</Pill>
      {grade ? <Pill tone={gradeTone(grade.grade)}>{uiText("评级 ")}{grade.grade}</Pill> : <Pill>{uiText("未评级")}</Pill>}
      {flags.filter(f => f.key === 'certExpired' || f.key === 'certExpiring').map(f => <Pill key={f.key} tone={f.tone}>{uiText(f.label)}</Pill>)}
    </div>
    {held && <Banner tone="bad" title={uiText('往来已冻结')} preserveTitle preserveText>{`${held}${uiText('。不能新建采购单或邀请报价；')}${canSeeProcurement ? (perf.open.length ? ui`在手业务 ${perf.open.length} 单继续执行。` : uiText('当前没有在手业务。')) : uiText('已有在手业务继续执行。')}`}</Banner>}
    {banner && <Banner tone={banner.tone} title={banner.title} preserveTitle preserveText>{banner.text}</Banner>}
    <ActionBar busy={locked} groupReasons actions={[
      { label: '编辑档案', icon: Pencil, onClick: onEdit, reason: writeReason || archived || false },
      { label: '评级', icon: Award, onClick: onRate, reason: adminReason || archived || held || ((s.status === 'blocked' || now === 'blocked') ? '供应商已停用，不能评级' : false), guideKey: 'suppliers.rate', guideLabel: '评级' },
      { label: '登记认证', icon: FileBadge, onClick: () => onCert(), reason: writeReason || archived || false },
      { label: '询价比价', icon: Scale, onClick: onRfq, hidden: service || !canReadProcurement, reason: !canProcure ? '需要采购写权限' : held || archived || (now !== 'active' ? '供应商当前不可合作，不能邀请报价' : false), guideKey: 'suppliers.rfq', guideLabel: '询价比价' },
      { label: '暂停合作', icon: Pause, onClick: () => onStatus('paused'), reason: adminReason, hidden: s.status !== 'active' },
      { label: '停用', icon: Ban, danger: true, onClick: () => onStatus('blocked'), reason: adminReason, hidden: s.status === 'blocked' },
      { label: now === 'active' ? '取消计划' : '恢复合作', icon: Play, onClick: () => onStatus('active'), primary: true, reason: adminReason, hidden: s.status === 'active' },
    ]} />
    <Facts items={[
      { label: service?'经营地址':'生产地址', value: `${s.country} ${maskCustomerText(s.address)}`.trim() || uiText('未填') },
      { label: '默认结算币种', value: s.defaultCurrency || uiText('未指定') },
      ...(!service? [{ label: '月产能', value: s.capacity > 0 ? <span className="mist-num">{s.capacity}{s.capacityUnit ? ` ${uiText(s.capacityUnit)}` : ''}</span> : uiText('未填') },
      { label: '通常交付周期', value: s.leadDays > 0 ? ui`${s.leadDays} 天` : uiText('未填') },
      ...(canSeeProcurement ? [
        { label: '准交率', value: perf.completed.length ? `${rate(perf.onTime, perf.completed.length)}（${perf.onTime}/${perf.completed.length} ${uiText('单')}）` : uiText('暂无完成单') },
        { label: '来料无退货', value: perf.receipts ? ui`${perf.clean}/${perf.receipts} 批` : uiText('暂无到货') },
      ] : [])]:[]),
      { label: '主联系人', value: primary ? `${primary.name}${primary.role ? ' · ' + primary.role : ''}` : s.contacts.length ? uiText('未指定') : uiText('未登记') },
      ...MIST_BUSINESS_GROUPS.map(g => ({ label: ui`${uiText(MIST_BUSINESS_GROUP_LABEL[g])}经手人`, value: s.handlers?.[g]?.name || uiText('未指定') })),
    ]} />
    <DetailBlock title={uiText(service?"服务内容":"产能与工艺")}>{s.capabilities?.trim() ? <p className="mist-sub" style={{ margin: 0, overflowWrap: 'anywhere' }}>{maskCustomerText(s.capabilities)}</p> : <span className="mist-muted">{uiText('未填')}</span>}{s.note && <span className="mist-note" style={{ overflowWrap: 'anywhere' }}>{maskCustomerText(s.note)}</span>}</DetailBlock>
    <DetailBlock title={uiText("收款账户")} aside={canBank ? <Button variant="quiet" icon={Plus} disabled={locked || Boolean(archived) || s.status === 'blocked' || now === 'blocked'} title={archived ? uiText(archived) : (s.status === 'blocked' || now === 'blocked') ? uiText('供应商已停用，不能新增或变更收款账户') : undefined} onClick={() => onBank()}>{uiText("登记")}</Button> : undefined}>
      {(s.bankAccounts || []).some(a => a.state === 'active') ? <div className="mist-col" style={{ gap: 0 }} role="list" aria-label={ui`${s.name} 收款账户`} data-supplier-bank>{(s.bankAccounts || []).filter(a => a.state === 'active').map(a => <div key={a.id} role="listitem" className="mist-col mist-quote-line" style={{ gap: 4, padding: '10px 0' }}>
        <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><strong style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{a.accountName}</strong><span className="mist-spacer" /><Pill tone="neutral">{a.currency}</Pill>{Date.parse(day) - Date.parse(businessDay(a.addedAt)) < PAYEE_RECENT_DAYS * 86400000 && <Pill tone="warn">{uiText('近期变更')}</Pill>}</div>
        <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><small className="mist-muted" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{a.bankName} · <Mono preserve>{canReadBankAccount ? a.accountNo : maskBankAccountNo(a.accountNo)}</Mono>{canReadBankAccount && a.swift ? <> · SWIFT <Mono preserve>{a.swift}</Mono></> : null}{uiText(' · ')}{a.addedBy} {businessDay(a.addedAt)}</small><span className="mist-spacer" />
          {canBank && <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}><Button variant="quiet" disabled={locked || Boolean(archived) || s.status === 'blocked' || now === 'blocked'} title={archived ? uiText(archived) : (s.status === 'blocked' || now === 'blocked') ? uiText('供应商已停用，不能新增或变更收款账户') : undefined} onClick={() => onBank(a.currency)}>{uiText('变更')}</Button><Button variant="danger" disabled={locked} onClick={() => onBankDisable(a)}>{uiText('停用')}</Button></div>}</div>
      </div>)}</div> : <span className="mist-muted">{uiText("未登记收款账户")}</span>}
    </DetailBlock>
    <DetailBlock title={ui`认证 · ${certs.length}`} aside={can ? <Button variant="quiet" icon={Plus} disabled={locked || Boolean(archived)} title={archived ? uiText(archived) : undefined} onClick={() => onCert()}>{uiText("登记")}</Button> : undefined}>
      {certs.length ? <div className="mist-col" style={{ gap: 0 }} role="list" aria-label={ui`${s.name} 认证`} data-supplier-certs>{[...certs].sort((a, b) => a.validUntil.localeCompare(b.validUntil)).map(c => { const st = certificateState(c, day); return <div key={c.id} role="listitem" className="mist-col mist-quote-line" style={{ gap: 4, padding: '10px 0' }}>
        <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><strong style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{maskCustomerText(c.name)}</strong><span className="mist-spacer" /><Pill tone={st.tone}>{uiText(st.label)}</Pill></div>
        <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><small className="mist-muted" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{[c.number && <Mono preserve key="n">{c.number}</Mono>, c.issuer ? maskCustomerText(c.issuer) : ''].filter(Boolean).reduce<React.ReactNode[]>((acc, x, i) => i ? [...acc, ' · ', x] : [x], [])}{!c.number && !c.issuer && uiText('未填证书编号')}{uiText(" · 至 ")}{c.validUntil}</small><span className="mist-spacer" />
          {can && <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}><Button variant="quiet" disabled={locked || Boolean(archived)} title={archived ? uiText(archived) : undefined} onClick={() => onCert(c)}>{uiText("更新")}</Button><Button variant="danger" disabled={locked} onClick={() => onDeleteCert(c)}>{uiText("删除")}</Button></div>}</div>
        <SupplierCertificateFiles ids={c.fileIds||[]} files={state.files} formatName={maskCustomerText}/>
      </div>; })}</div> : <span className="mist-muted">{uiText("未登记认证")}</span>}
    </DetailBlock>
    {canSeeProcurement && (!service||!!perf.open.length)&&<DetailBlock title={ui`在手业务 · ${perf.open.length}`}>
      {perf.open.length ? <div className="mist-col" style={{ gap: 0 }} role="list" aria-label={uiText("在手采购单")}>{perf.open.map(p => <div key={p.id} role="listitem" className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0', flexWrap: 'wrap' }}>
        <Mono preserve>{p.code}</Mono><span style={{ flex: '1 1 160px', minWidth: 0, overflowWrap: 'anywhere' }}>{maskCustomerText(p.description)}<small className="mist-cell-sub" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{perf.arrived(p)} / {p.quantity} {uiUnit(p.unit)}{uiText(" 已到 · 交期 ")}{perf.promised(p)}</small></span><Pill tone={p.state === 'pending' ? 'warn' : p.state === 'draft' ? 'neutral' : 'accent'}>{uiText(purchaseStage(p))}</Pill>{canReadProcurement && <Button variant="quiet" onClick={() => onOpen('procurement', p.id)}>{uiText("打开")}</Button>}
      </div>)}</div> : <span className="mist-muted">{uiText("没有进行中的采购单。")}</span>}
    </DetailBlock>
    }
    {canSeeProcurement && !!perf.shortClosed.length && <DetailBlock title={uiText("短交结案")}>
      <div className="mist-col" style={{ gap: 0 }} role="list" aria-label={uiText("短交结案采购单")}>{perf.shortClosed.map(p => <div key={p.id} role="listitem" className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0', flexWrap: 'wrap' }}>
        <Mono preserve>{p.code}</Mono><span style={{ flex: '1 1 160px', minWidth: 0, overflowWrap: 'anywhere' }}>{maskCustomerText(p.description)}<small className="mist-cell-sub" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{perf.arrived(p)} / {p.quantity} {uiUnit(p.unit)}{uiText(" 已到")}</small></span><Pill>{uiText("短交结案")}</Pill>{canReadProcurement && <Button variant="quiet" onClick={() => onOpen('procurement', p.id)}>{uiText("打开")}</Button>}
      </div>)}</div>
    </DetailBlock>}
    {canSeeProcurement && !!perf.completed.length && <DetailBlock title={uiText("交付记录")}>
      <div className="mist-col" style={{ gap: 0 }} role="list" aria-label={uiText("已完成采购单")}>{perf.completed.map(c => <div key={c.purchase.id} role="listitem" className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0', flexWrap: 'wrap' }}>
        {canReadProcurement ? <TextLink onClick={() => onOpen('procurement', c.purchase.id)}><Mono preserve>{c.purchase.code}</Mono></TextLink> : <Mono preserve>{c.purchase.code}</Mono>}<span style={{ flex: '1 1 160px', minWidth: 0, overflowWrap: 'anywhere' }}>{maskCustomerText(c.purchase.description)}<small className="mist-cell-sub" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{uiText("到货 ")}{c.last}{uiText(" · 承诺 ")}{c.promised}</small></span><Pill tone={c.onTime ? 'ok' : 'bad'}>{uiText(c.onTime ? '准时' : '延迟')}</Pill>
      </div>)}</div>
    </DetailBlock>}
    {/* mar36：应付余额、近期付款与询价历史（只读，有财务或采购读权限才有数据）。 */}
    {(() => { const pay = canSeePayables ? supplierPayableSummary(state, day).filter(r => r.supplierId === s.id) : [], payments = canSeePayables ? supplierPayments(state, day).filter(p => p.supplierId === s.id).slice(0, 5) : [], rfqs = canSeeProcurement ? readRfqs(state).filter(r => r.supplierIds.includes(s.id)).slice(0, 5) : [];
      return <>{!!pay.length && <DetailBlock title={uiText('应付余额')} aside={canReadPayables ? <TextLink onClick={() => onOpen('payment-vouchers', undefined, { section: `payables:supplier:${s.id}` })}>{uiText('应付待办')}</TextLink> : undefined}><div className="mist-col" style={{ gap: 0 }} data-supplier-payables>{pay.map(r => <div key={r.currency} className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0', flexWrap: 'wrap' }}><span>{r.currency}</span><span className="mist-spacer" /><span className="mist-num">{uiText('未付 ')}{fmt(r.open, 2)}{r.overdue ? ` · ${uiText('逾期')} ${r.overdue}` : ''}</span></div>)}</div></DetailBlock>}
        {!!payments.length && <DetailBlock title={uiText('近期付款')}><div className="mist-col" style={{ gap: 0 }} data-supplier-payments>{payments.map(p => <div key={p.id} className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0', flexWrap: 'wrap' }}>{canReadPayables ? <TextLink onClick={() => onOpen('payment-vouchers', p.id, { section: 'payables' })}><Mono preserve>{p.code}</Mono></TextLink> : <Mono preserve>{p.code}</Mono>}<span className="mist-note">{p.date}</span><span className="mist-spacer" /><span className="mist-num">{fmt(p.amount, 2)} {p.currency}</span></div>)}</div></DetailBlock>}
        {!!rfqs.length && <DetailBlock title={uiText('询价历史')}><div className="mist-col" style={{ gap: 0 }} data-supplier-rfqs>{rfqs.map(r => <div key={r.id} className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0', flexWrap: 'wrap' }}>{canReadProcurement ? <TextLink onClick={() => onOpen('procurement', r.id)}><Mono preserve>{r.code}</Mono></TextLink> : <Mono preserve>{r.code}</Mono>}<span className="mist-note" style={{ flex: '1 1 140px', minWidth: 0, overflowWrap: 'anywhere' }}>{maskCustomerText(r.description)}</span><span className="mist-spacer" /><Pill tone={r.award?.supplierId === s.id ? 'ok' : 'neutral'}>{uiText(r.award?.supplierId === s.id ? '中标' : RFQ_STATE_LABEL[r.state])}</Pill></div>)}</div></DetailBlock>}</>; })()}
    <DetailBlock title={ui`联系人 · ${s.contacts.length}`} aside={canContacts ? <Button variant="quiet" icon={UserPlus} disabled={locked || Boolean(archived)} title={archived ? uiText(archived) : undefined} onClick={() => onContact()}>{uiText("添加")}</Button> : undefined}>
      {s.contacts.length ? <div className="mist-col" style={{ gap: 0 }}>{s.contacts.map(c => <div key={c.id} className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0', flexWrap: 'wrap' }}>
        <span style={{ flex: '1 1 160px', minWidth: 0, overflowWrap: 'anywhere' }}>{c.name}{c.role ? ` · ${c.role}` : ''}<small className="mist-cell-sub" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{[c.phone, c.email].filter(Boolean).join(' · ') || uiText('未填联系方式')}</small></span><div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>{c.primary && <Pill>{uiText("主联系人")}</Pill>}{canContacts && <Button variant="quiet" disabled={locked || Boolean(archived)} title={archived ? uiText(archived) : undefined} onClick={() => onContact(c)}>{uiText("编辑")}</Button>}{canContacts && <Button variant="danger" disabled={locked} onClick={() => onContactDelete(c)}>{uiText("删除")}</Button>}</div>
      </div>)}</div> : <span className="mist-muted">{uiText("未登记联系人。")}</span>}
    </DetailBlock>
    <SupplierMail s={s} state={state} />
    {!!products.length && <DetailBlock title={ui`引用档案 · ${products.length}`}>
      <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }} data-supplier-products>{products.map(p => canReadProducts
        ? <Button key={p.id} variant="quiet" style={{ maxWidth: '100%', height: 'auto', minHeight: 'var(--mist-control-h-sm)', paddingBlock: 6, whiteSpace: 'normal', textAlign: 'left', overflowWrap: 'anywhere' }} onClick={() => onOpen('products', p.id)}><span style={{ minWidth: 0, overflowWrap: 'anywhere' }}><Mono preserve>{p.sku}</Mono> {maskCustomerText(p.name)}{p.supplierCode ? ` · ${p.supplierCode}` : ''}</span></Button>
        : <Pill key={p.id} tone="neutral"><Mono preserve>{p.sku}</Mono> {maskCustomerText(p.name)}{p.supplierCode ? ` · ${p.supplierCode}` : ''}</Pill>)}</div>
    </DetailBlock>}
    <DetailBlock title={uiText("评级历史")}>
      {s.ratings?.length ? <div className="mist-timeline" data-supplier-ratings>{[...s.ratings].reverse().map(r => <div key={r.id} className="mist-tl">
        <Avatar name={r.actor?.trim() || `${r.grade} · ${r.period}`} size="sm" />
        <div><span className="mist-row" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><Pill tone={gradeTone(r.grade)}>{r.grade}</Pill>{' '}<b>· {r.period}</b> <small>· {shortWhen(r.at)} · {r.actor}</small></span><div className="mist-tl-text">{maskCustomerText(r.note)}</div></div>
      </div>)}</div> : <span className="mist-muted">{uiText("尚未评级。")}</span>}
    </DetailBlock>
    {!!s.statusHistory?.length && <DetailBlock title={uiText("合作状态记录")}>
      <Timeline events={[...s.statusHistory].reverse().map(h => ({ avatar: h.actor?.trim() || undefined, who: `${uiText(STATUS_LABEL[h.status])} · ${ui`${h.effectiveDate} 生效`}`, when: `${shortWhen(h.at)} · ${h.actor}`, text: maskCustomerText(h.reason) || '—' }))} />
    </DetailBlock>}
    <DetailBlock title={uiText("附件")}>{attachments}</DetailBlock>
    <DetailBlock title={uiText("处理记录")}>{history}</DetailBlock>
  </DetailBody>;
}
