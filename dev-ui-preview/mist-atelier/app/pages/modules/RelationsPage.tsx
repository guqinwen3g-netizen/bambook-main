import { supplierBusinessDay, supplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { businessNow } from '../../runtime/businessClock';
import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 关系智库：统一组织主体（同一公司可同时是客户和供应商），联系人、别名、信用与在手业务；往来冻结 / 解冻留痕并在报价、订单、采购处生效。 */
import React from 'react';
import { Archive, ArchiveRestore, Building2, Download, Link2, Lock, Pencil, Plus, SearchX, Undo2, Unlock, UserPlus, Users } from 'lucide-react';
import { Banner, Button, Card, DataTable, Dropdown, EmptyState, Facts, MistPage, Mono, ObjectCell, PageHeader, Pill, Pipeline, SearchField, Timeline, Toolbar, type Column, type Tone } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { SUPPLIER_TYPES, type MarketRelation } from '../../../../../server/src/shared/mistMarket';
import { isServiceSupplier } from '../../../../../server/src/shared/mistSupplierStatus';
import { CUSTOMER_CREDIT_SCOPE, CUSTOMER_GRADE_SCOPE } from '../../../../../server/src/shared/mistCustomerFieldAuthority';
import { MIST_BUSINESS_GROUPS, MIST_BUSINESS_GROUP_LABEL } from '../../../../../server/src/shared/mistAccounts';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { View } from '../../../../../types';
import { ModuleEditorDialog, downloadModuleCsv, type ModuleEditorSpec , moduleFileIds } from './ModuleWorkbench';
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { ActionBar, DetailBlock, DetailBody, ListDetail, ListDetailPage, PreviewSummary, shortWhen, useListDetailRoute } from './pageKit';
import { defaultMemberId, memberSelectOptions, workspaceMembers } from '../../runtime/members';
import { customerHandoverScope, customerHandovers } from '../../../../../server/src/shared/mistHandover';
import { relationBusiness } from '../../../../../server/src/shared/mistRelationBusiness';
import { CAPACITY_UNITS, COUNTRIES, CURRENCIES, CUSTOMER_GRADES, CUSTOMER_PAYMENT_TERMS, INDUSTRIES, PRODUCT_CATEGORIES, withCurrent } from '../../runtime/tradeOptions';
import { FailureNotice } from '../../runtime/FailureNotice';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { isRevisionConflictError, maxValidRevision, useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';

type Identity = 'all' | 'customer' | 'supplier' | 'agent' | 'partner' | 'other';
type FlagFilter = 'all' | 'hold' | 'dual' | 'noContact';
type RelationDialogPerm = 'relations' | 'suppliers' | 'relations+suppliers' | 'anyCreate' | 'admin' | 'admin+suppliers';
type RelationEditorSpec = ModuleEditorSpec & { adminOnly?: boolean; requiredPerm?: RelationDialogPerm; requireUnmaskedCustomerId?: string };
const isSupplierRelation = (r: Pick<MarketRelation, 'category' | 'supplierId'>) => Boolean(r.supplierId || r.category === 'Supplier');
type StatusFilter = 'active' | 'archived' | 'any';
const CATEGORY_LABEL: Record<MarketRelation['category'], string> = { Customer: '客户', Supplier: '供应商', Agent: '代理 / 货代', Partner: '合作伙伴', Government: '政府机构', Internal: '内部', Other: '其他' };
export function relationIdentities(r: MarketRelation): Exclude<Identity, 'all'>[] {
  const ids: Exclude<Identity, 'all'>[] = [];
  if (r.customerId) ids.push('customer');
  if (r.supplierId) ids.push('supplier');
  if (!ids.length) ids.push(r.category === 'Agent' ? 'agent' : r.category === 'Partner' ? 'partner' : 'other');
  return ids;
}
/** 在手业务与服务端归档拦截同一口径（server/src/shared/mistRelationBusiness.ts）。 */
export { relationBusiness };

/** 客户身份的联系人以客户档案为准（客户页与关系智库共用），主联系人标记取自关系档案。 */
export function relationContacts(state: MistState | null, r: MarketRelation): MarketRelation['contacts'] {
  if (!r.customerId) return r.contacts;
  return (state?.contacts || []).filter(c => c.customerId === r.customerId).map(c => ({ id: c.id, name: c.name, role: c.role, email: c.email, phone: c.phone, primary: !!r.contacts.find(x => x.id === c.id)?.primary }));
}
/** 别名按顿号或换行分隔；英文名中的逗号（如 Co., Ltd.）属于名称本身。 */
export const splitRelationAliases = (value: string) => value.split(/[、\n]/).map(x => x.trim()).filter(Boolean);
// Compare the fields this editor can replace, not contacts or attachments maintained elsewhere.
const profileSource = (r: MarketRelation) => stableJson({ id: r.id, name: r.name, category: r.category, customerId: r.customerId || '', supplierId: r.supplierId || '', country: r.country, address: r.address, aliases: r.aliases, note: r.note, status: r.status });
const contactSource = (c: MarketRelation['contacts'][number]) => stableJson({ id: c.id, name: c.name, role: c.role || '', email: c.email || '', phone: c.phone || '', primary: !!c.primary });
function contactContext(state: MistState | null, kind: 'relation' | 'supplier', id: string) {
  const parent = kind === 'supplier' ? state?.market.suppliers.find(row => row.id === id) : state?.market.relations.find(row => row.id === id);
  if (!parent) return null;
  const relation = kind === 'relation' ? parent as MarketRelation : undefined;
  return { identity: stableJson({ id: parent.id, name: parent.name, status: parent.status, category: relation?.category, customerId: relation?.customerId || '', supplierId: relation?.supplierId || '' }), contacts: relation ? relationContacts(state, relation) : parent.contacts };
}
const primarySource = (contacts: MarketRelation['contacts']) => stableJson(contacts.filter(c => c.primary).map(c => c.id).sort());
export type RelationWorkbenchProps = { attachments: (r: MarketRelation, locked: boolean) => React.ReactNode; history: (id: string) => React.ReactNode };

export function RelationWorkbench({ attachments, history }: RelationWorkbenchProps) {
  useInterfaceLanguage();
  const work = useMistWorkspace(), { state, error, refresh, loading, saving, pending, pendingCreate, workspace } = work, session = useMistSession(), { go, route } = useNav();
  const routeScope = useRouteScope(), live = React.useRef({ work, session });
  React.useLayoutEffect(() => { live.current = { work, session }; }, [work, session]);
  const [dialog, setDialog] = useRouteDraft<RelationEditorSpec | null>(null);
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspace?.id ?? ''}`;
  const revLock = useRevisionLock(scopeKey, validRevision(workspace?.revision), () => {
    setDialog(null);
    setIdentity('all'); setFlagFilter('all'); setStatusFilter('active'); setQuery('');
    setPicked(route.id || null); setDrawer(!!route.id);
  }, work.getLiveRevision);
  const runWithLock = async (command: Parameters<typeof work.run>[0], snap: LockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前账号或公司已变化，请重新打开档案');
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
  const runCheckedWithRevision = async (checked: typeof work, command: Parameters<typeof work.run>[0], liveRevision: number, snap: LockSnapshot) => {
    const expectedRevision = revLock.resolveRevision(maxValidRevision(checked.getLiveRevision?.(), liveRevision));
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
  const [identity, setIdentity] = React.useState<Identity>('all'), [flagFilter, setFlagFilter] = React.useState<FlagFilter>('all'), [statusFilter, setStatusFilter] = React.useState<StatusFilter>('active'), [query, setQuery] = React.useState('');
  const [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id);
  const full = useListDetailRoute();
  React.useEffect(() => { if (route.id) { setPicked(route.id); setDrawer(true); } }, [route.id]);
  const canReadSuppliers = session.hasPermission('suppliers:read');
  React.useEffect(() => {
    if (!canReadSuppliers) {
      if (identity === 'supplier') setIdentity('all');
      if (flagFilter === 'dual') setFlagFilter('all');
    }
  }, [canReadSuppliers, identity, flagFilter]);
  const all = (state?.market.relations || []).filter(r => canReadSuppliers || !((r.supplierId || r.category === 'Supplier') && !r.customerId));
  const hiddenPartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers }, hiddenSideContactData(state, true, canReadSuppliers).hiddenTerms) : []),
    [state, canReadSuppliers],
  );
  const maskRelationText = React.useCallback((raw: string | undefined) => (raw && hiddenPartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenPartyNames, uiText('已隐藏')) : (raw || '')), [hiddenPartyNames]);
  const cleanRelationSearch = React.useCallback((raw: string | undefined) => stripHiddenCounterpartyNames(raw, hiddenPartyNames, { stripPlaceholders: !canReadSuppliers }), [hiddenPartyNames, canReadSuppliers]);
  const visibleAliases = React.useCallback((r: MarketRelation): string[] => {
    if (canReadSuppliers) return r.aliases;
    const base = r.supplierRelationSource ? r.supplierRelationSource.customerAliases : r.aliases;
    if (!hiddenPartyNames.length) return base;
    return base
      .map(a => replaceHiddenCounterpartyNames(a, hiddenPartyNames, uiText('已隐藏')))
      .filter(a => Boolean(a) && a !== uiText('已隐藏') && a !== '已隐藏');
  }, [canReadSuppliers, hiddenPartyNames]);
  const searchableAliases = React.useCallback((r: MarketRelation): string[] => {
    if (canReadSuppliers) return r.aliases;
    const base = r.supplierRelationSource ? r.supplierRelationSource.customerAliases : r.aliases;
    if (!hiddenPartyNames.length) return base;
    return base
      .map(a => stripHiddenCounterpartyNames(a, hiddenPartyNames, { stripPlaceholders: !canReadSuppliers }).trim())
      .filter(Boolean);
  }, [canReadSuppliers, hiddenPartyNames]);
  const customer = (r: MarketRelation) => state?.customers.find(c => c.id === r.customerId);
  const supplier = (r: MarketRelation) => (canReadSuppliers ? state?.market.suppliers.find(s => s.id === r.supplierId) : undefined);
  const business = React.useMemo(
    () => new Map(all.map(r => [r.id, relationBusiness(state, canReadSuppliers ? r : { ...r, supplierId: '' })])),
    [state, all, canReadSuppliers, interfaceLocale()],
  );
  const needle = query.trim().toLowerCase();
  const manageableCustomers = workspace?.access?.manageableCustomerIds;
  const isCustomerMasked = (r: MarketRelation) => !!r.customerId && !!manageableCustomers && !manageableCustomers.includes(r.customerId);
  const flagged = (r: MarketRelation, f: FlagFilter) => f === 'all' || (f === 'hold' ? !!r.hold : f === 'dual' ? Boolean(canReadSuppliers && r.customerId && r.supplierId) : !isCustomerMasked(r) && !relationContacts(state, r).length && !(supplier(r)?.contacts.length));
  const searched = all.filter(r => {
    if ((statusFilter !== 'any' && r.status !== statusFilter) || !flagged(r, flagFilter)) return false;
    if (!needle) return true;
    const linkedSupplier = supplier(r), contacts = [...(isCustomerMasked(r) ? [] : relationContacts(state, r)), ...(linkedSupplier?.contacts || [])];
    return [cleanRelationSearch(r.name), ...searchableAliases(r), r.country, cleanRelationSearch(r.address), customer(r)?.code, linkedSupplier?.code, ...contacts.flatMap(c => [c.name, c.email, c.phone])].filter(Boolean).join(' ').toLowerCase().includes(needle);
  });
  const count = (v: Identity) => searched.filter(r => v === 'all' || relationIdentities(r).includes(v)).length;
  const rows = searched.filter(r => identity === 'all' || relationIdentities(r).includes(identity)).sort((a, b) => Number(!!b.hold) - Number(!!a.hold) || a.name.localeCompare(b.name, 'zh'));
  const selected = rows.find(r => r.id === picked) || (picked ? all.find(r => r.id === picked) : undefined);
  const can = session.hasPermission('relations:write'), canAdmin = session.hasPermission('relations:admin');
  const canSupplier = session.hasPermission('suppliers:write'), canCreateAny = can || canSupplier;
  const canGrade = session.hasPermission(CUSTOMER_GRADE_SCOPE), canCredit = session.hasPermission(CUSTOMER_CREDIT_SCOPE);
  const isDialogAllowed = (spec: RelationEditorSpec | null) => {
    if (!spec) return false;
    if (spec.requireUnmaskedCustomerId && manageableCustomers && !manageableCustomers.includes(spec.requireUnmaskedCustomerId)) {
      return false;
    }
    if (spec.requiredPerm === 'admin+suppliers') return canAdmin && canSupplier;
    if (spec.requiredPerm === 'relations+suppliers') return can && canSupplier;
    if (spec.adminOnly || spec.requiredPerm === 'admin') return canAdmin;
    if (spec.requiredPerm === 'relations') return can;
    if (spec.requiredPerm === 'suppliers') return canSupplier;
    if (spec.requiredPerm === 'anyCreate') return canCreateAny;
    return can || canSupplier || canAdmin;
  };
  const ensureLiveDialogPerm = (perm: RelationDialogPerm, requireUnmaskedCustomerId?: string) => {
    const liveSession = live.current.session;
    const liveAdmin = liveSession.hasPermission('relations:admin');
    if (requireUnmaskedCustomerId) {
      const liveManageable = live.current.work.workspace?.access?.manageableCustomerIds;
      if (liveManageable && !liveManageable.includes(requireUnmaskedCustomerId)) {
        throw new Error('没有该组织档案写权限');
      }
    }
    if ((perm === 'admin' || perm === 'admin+suppliers') && !liveAdmin) throw new Error('没有关系管理权限');
    if ((perm === 'relations' || perm === 'relations+suppliers') && !liveSession.hasPermission('relations:write')) throw new Error('没有关系档案写权限');
    if ((perm === 'suppliers' || perm === 'relations+suppliers' || perm === 'admin+suppliers') && !liveSession.hasPermission('suppliers:write')) throw new Error('没有供应商写权限');
    if (perm === 'anyCreate' && !liveSession.hasPermission('relations:write') && !liveSession.hasPermission('suppliers:write')) throw new Error('没有建立关系档案权限');
  };
  const allowedDialog = saving || isDialogAllowed(dialog) ? dialog : null;
  React.useEffect(() => { if (dialog && !saving && !isDialogAllowed(dialog)) setDialog(null); }, [dialog, saving, can, canSupplier, canCreateAny, canAdmin, manageableCustomers, setDialog]);
  const unavailable = loading || !state, locked = unavailable || saving || !!pending || !!pendingCreate;
  const pick = (r: MarketRelation) => { setPicked(r.id); setDrawer(true); const { view, id: _id, ...target } = route; go(view, r.id, target, { keepScroll: true }); };
  const linked = (r?: MarketRelation) => !!r && (!!r.customerId || !!r.supplierId);
  const createCategories: MarketRelation['category'][] = [...(can ? ['Customer' as const] : []), ...(canSupplier ? ['Supplier' as const] : []), ...(can ? ['Agent' as const, 'Partner' as const, 'Government' as const, 'Internal' as const, 'Other' as const] : [])];
  const defaultCreateCategory = (): MarketRelation['category'] => {
    if (identity === 'customer' && can) return 'Customer';
    if (identity === 'supplier' && canSupplier) return 'Supplier';
    if (identity === 'agent' && can) return 'Agent';
    if (identity === 'partner' && can) return 'Partner';
    if (identity === 'other' && can) return 'Other';
    return can ? 'Agent' : (createCategories[0] || 'Agent');
  };
  const profileSpec = (r?: MarketRelation): RelationEditorSpec => {
    const source = r ? profileSource(r) : '', workspaceId = workspace?.id, actorId = session.user?.id, snap = revLock.capture();
    if (r) {
      const requireUnmaskedCustomerId = r.customerId || undefined;
      const perm: RelationDialogPerm = isSupplierRelation(r) ? 'relations+suppliers' : 'relations';
      const displayedAliases = visibleAliases(r);
      const maskedName = maskRelationText(r.name);
      const nameProtected = !canReadSuppliers && maskedName !== (r.name || '');
      const maskedAddress = maskRelationText(r.address);
      const addressProtected = !canReadSuppliers && maskedAddress !== (r.address || '');
      const maskedNote = maskRelationText(r.note);
      const aliasesProtected = !canReadSuppliers && (
        r.aliases.some(a => maskRelationText(a) !== a)
        || (Boolean(r.supplierRelationSource) && r.aliases.length !== r.supplierRelationSource!.customerAliases.length)
      );
      const noteProtected = !canReadSuppliers && maskedNote !== (r.note || '');
      return {
        requiredPerm: perm,
        requireUnmaskedCustomerId,
        title: `编辑 ${maskedName}`, submitLabel: '保存',
        initialValues: { category: r.category, name: maskedName, country: r.country, address: addressProtected ? maskedAddress : r.address, aliases: displayedAliases.join('、'), note: maskedNote },
        fields: [
          { key: 'category', label: '关系类别', type: 'select', required: true, readonly: linked(r), options: (linked(r) ? Object.keys(CATEGORY_LABEL) : ['Agent', 'Partner', 'Government', 'Internal', 'Other']).map(k => ({ value: k, label: CATEGORY_LABEL[k as MarketRelation['category']] })) },
          { key: 'name', label: '组织名称', required: !linked(r) && !nameProtected, readonly: linked(r) || nameProtected },
          { key: 'country', label: '国家地区', type: 'choice', options: COUNTRIES, readonly: linked(r) }, { key: 'address', label: '地址', readonly: linked(r) || addressProtected },
          { key: 'aliases', label: '别名', hint: '用顿号分隔', readonly: aliasesProtected }, { key: 'note', label: '偏好与备注', type: 'textarea', readonly: noteProtected },
        ],
        submit: async v => {
          ensureLiveDialogPerm(perm, requireUnmaskedCustomerId);
          const checked = live.current.work, current = checked.state?.market.relations.find(row => row.id === r.id), revision = maxValidRevision(checked.getLiveRevision?.(), checked.workspace?.revision);
          if (!routeScope.isCurrent() || !revLock.isCurrent(snap.scope, snap.epoch) || checked.workspace?.id !== workspaceId || live.current.session.user?.id !== actorId) throw new Error('当前账号或公司已变化，请重新打开档案');
          if (!checked.state || checked.loading) throw new Error('关系档案不可用，请重新读取后核对');
          if (!current || profileSource(current) !== source) throw new Error('关系档案已更新，请重新打开后核对');
          if (revision === undefined) throw new Error('关系档案不可用，请重新读取后核对');
          await runCheckedWithRevision(checked, { type: 'market.relation.save', payload: { id: r.id, input: { name: nameProtected ? (current.name || '') : String(v.name ?? ''), category: String(v.category) as MarketRelation['category'], customerId: r.customerId || '', supplierId: r.supplierId || '', country: String(v.country ?? ''), address: addressProtected ? (current.address || '') : String(v.address ?? ''), aliases: aliasesProtected ? (current.aliases || []) : splitRelationAliases(String(v.aliases ?? '')), note: noteProtected ? (current.note || '') : String(v.note ?? ''), fileIds: current.fileIds || [] } } }, revision, snap);
        },
      };
    }
    const defaultCurrency = state?.settings.companyProfile?.defaultCurrency || 'USD';
    const selfOwner = defaultMemberId(members, session.user?.id);
    const canChangeCustomerOwner = Boolean(session.localMode || canAdmin);
    const fallbackSelfId = selfOwner || session.user?.id || '';
    const customerOwnerOptions = canChangeCustomerOwner
      ? memberSelectOptions(members)
      : memberSelectOptions(
          members,
          fallbackSelfId ? { current: { id: fallbackSelfId, name: session.user?.displayName } } : undefined,
        ).filter(o => o.value === fallbackSelfId);
    const otherCategories = ['Agent', 'Partner', 'Government', 'Internal', 'Other'];
    const supplierProductionTypes = SUPPLIER_TYPES.filter(t => t !== '服务商');
    return {
      requiredPerm: 'anyCreate',
      title: '建立关系档案', submitLabel: '保存',
      initialValues: {
        category: defaultCreateCategory(), name: '', country: '',
        customerCode: '', city: '', industry: '', ownerId: canChangeCustomerOwner ? selfOwner : fallbackSelfId, grade: '', currency: defaultCurrency, terms: '', incoterm: '', categories: '', since: '', creditLimit: '',
        supplierType: SUPPLIER_TYPES[0], serviceAddress: '', serviceCapabilities: '', productionAddress: '', capabilities: '', capacity: '', capacityUnit: '', leadDays: '', supplierNote: '',
        ...Object.fromEntries(MIST_BUSINESS_GROUPS.map(g => ['handler:' + g, ''])),
        address: '', aliases: '', note: '',
      },
      fields: [
        { key: 'category', label: '关系类别', type: 'select', required: true, options: createCategories.map(k => ({ value: k, label: CATEGORY_LABEL[k] })) },
        { key: 'name', label: '组织名称', required: true },
        { key: 'country', label: '国家地区', type: 'choice', options: COUNTRIES },
        // 客户建档字段
        { key: 'customerCode', label: '客户编码', hint: '留空时由公司自动生成唯一编码', when: { key: 'category', values: ['Customer'] } },
        { key: 'city', label: '城市', when: { key: 'category', values: ['Customer'] } },
        { key: 'industry', label: '行业', type: 'choice', options: INDUSTRIES, when: { key: 'category', values: ['Customer'] } },
        { key: 'ownerId', label: '客户经理', type: 'select', required: true, readonly: !canChangeCustomerOwner, options: customerOwnerOptions, when: { key: 'category', values: ['Customer'] } },
        ...(canGrade ? [{ key: 'grade', label: '等级', type: 'choice' as const, options: CUSTOMER_GRADES, when: { key: 'category', values: ['Customer'] } }] : []),
        { key: 'currency', label: '结算币种', type: 'select', required: true, options: withCurrent(CURRENCIES, defaultCurrency), when: { key: 'category', values: ['Customer'] } },
        { key: 'terms', label: '付款条款', type: 'choice', options: CUSTOMER_PAYMENT_TERMS, when: { key: 'category', values: ['Customer'] } },
        { key: 'incoterm', label: '贸易术语', type: 'incoterm', when: { key: 'category', values: ['Customer'] } },
        { key: 'categories', label: '主要品类', type: 'choice', options: PRODUCT_CATEGORIES, when: { key: 'category', values: ['Customer'] } },
        { key: 'since', label: '合作起始日', type: 'date', when: { key: 'category', values: ['Customer'] } },
        ...(canCredit ? [{ key: 'creditLimit', label: '信用额度（结算币种）', type: 'number' as const, min: 0, step: '0.01', when: { key: 'category', values: ['Customer'] } }] : []),
        // 供应商建档字段
        { key: 'supplierType', label: '供应商类型', type: 'select', required: true, options: SUPPLIER_TYPES.map(t => ({ value: t, label: t })), when: { key: 'category', values: ['Supplier'] } },
        { key: 'serviceAddress', label: '经营地址', when: [{ key: 'category', values: ['Supplier'] }, { key: 'supplierType', values: ['服务商'] }] },
        { key: 'serviceCapabilities', label: '服务内容', type: 'textarea', when: [{ key: 'category', values: ['Supplier'] }, { key: 'supplierType', values: ['服务商'] }] },
        { key: 'productionAddress', label: '实际生产地址', when: [{ key: 'category', values: ['Supplier'] }, { key: 'supplierType', values: supplierProductionTypes }] },
        { key: 'capabilities', label: '工艺与生产能力', type: 'textarea', when: [{ key: 'category', values: ['Supplier'] }, { key: 'supplierType', values: supplierProductionTypes }] },
        { key: 'capacity', label: '月产能', type: 'number', min: 0, when: [{ key: 'category', values: ['Supplier'] }, { key: 'supplierType', values: supplierProductionTypes }] },
        { key: 'capacityUnit', label: '产能单位', type: 'choice', options: CAPACITY_UNITS, when: [{ key: 'category', values: ['Supplier'] }, { key: 'supplierType', values: supplierProductionTypes }] },
        { key: 'leadDays', label: '通常交付周期（天）', type: 'number', min: 0, when: [{ key: 'category', values: ['Supplier'] }, { key: 'supplierType', values: supplierProductionTypes }] },
        { key: 'supplierNote', label: '备注', type: 'textarea', when: { key: 'category', values: ['Supplier'] } },
        ...MIST_BUSINESS_GROUPS.map(g => ({ key: 'handler:' + g, label: `${MIST_BUSINESS_GROUP_LABEL[g]}经手人`, type: 'select' as const, options: [{ value: '', label: '未指定' }, ...memberSelectOptions(members, { group: g })], when: { key: 'category', values: ['Supplier'] } })),
        // 其他关系组织字段
        { key: 'address', label: '地址', when: { key: 'category', values: otherCategories } },
        { key: 'aliases', label: '别名', hint: '用顿号分隔', when: { key: 'category', values: otherCategories } },
        { key: 'note', label: '偏好与备注', type: 'textarea', when: { key: 'category', values: otherCategories } },
      ],
      submit: async v => {
        const checked = live.current.work, revision = maxValidRevision(checked.getLiveRevision?.(), checked.workspace?.revision);
        if (!routeScope.isCurrent() || !revLock.isCurrent(snap.scope, snap.epoch) || checked.workspace?.id !== workspaceId || live.current.session.user?.id !== actorId) throw new Error('当前账号或公司已变化，请重新打开档案');
        if (!checked.state || checked.loading) throw new Error('关系档案不可用，请重新读取后核对');
        if (revision === undefined) throw new Error('关系档案不可用，请重新读取后核对');
        const category = String(v.category) as MarketRelation['category'];
        const stillHere = () => routeScope.isCurrent() && revLock.isCurrent(snap.scope, snap.epoch) && live.current.work.workspace?.id === workspaceId && live.current.session.user?.id === actorId;
        const optionalNonNegative = (raw: unknown, label: string): number | undefined => {
          const s = String(raw ?? '').trim();
          if (!s) return undefined;
          const n = Number(s);
          if (!Number.isFinite(n) || n < 0) throw new Error(`${label}须为有效的非负数字`);
          return n;
        };
        if (category === 'Customer') {
          const liveSession = live.current.session;
          if (!liveSession.hasPermission('relations:write')) throw new Error('无权建立客户档案');
          const liveCanCredit = liveSession.hasPermission('relations:credit');
          const liveCanGrade = liveSession.hasPermission('relations:grade');
          let creditLimit: number | undefined;
          if (liveCanCredit) {
            const rawCredit = String(v.creditLimit ?? '').trim();
            if (rawCredit) {
              if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(rawCredit) || !Number.isFinite(Number(rawCredit))) {
                throw new Error('信用额度须为有效的非负金额（最多两位小数）');
              }
              creditLimit = Math.round(Number(rawCredit) * 100) / 100;
            }
          }
          // market.customer.create (server/src/shared/mistMarket.ts:141,453) currently requires numeric creditLimit where 0 means unset.
          const resolvedCreditLimit = creditLimit === undefined ? 0 : creditLimit;
          const resolvedGrade = liveCanGrade ? String(v.grade ?? '') : '';
          const resolvedOwnerId = (liveSession.localMode || liveSession.hasPermission('relations:admin'))
            ? String(v.ownerId ?? '')
            : (liveSession.user?.id || fallbackSelfId || String(v.ownerId ?? ''));
          const sinceStr = String(v.since ?? '').trim();
          if (sinceStr && !isCalendarDay(sinceStr)) {
            throw new Error('合作起始日须为有效日期（YYYY-MM-DD）');
          }
          const res = await runCheckedWithRevision(checked, { type: 'market.customer.create', payload: { input: { name: String(v.name ?? ''), code: String(v.customerCode ?? ''), country: String(v.country ?? ''), city: String(v.city ?? ''), industry: String(v.industry ?? ''), ownerId: resolvedOwnerId, grade: resolvedGrade, currency: String(v.currency ?? defaultCurrency), terms: String(v.terms ?? ''), incoterm: String(v.incoterm ?? ''), categories: String(v.categories ?? ''), since: sinceStr, creditLimit: resolvedCreditLimit } } }, revision, snap);
          const relationId = String((res.result as { relationId?: string }).relationId || '');
          if (relationId && stillHere()) { setPicked(relationId); go('relations', relationId); }
          return;
        }
        if (category === 'Supplier') {
          if (!live.current.session.hasPermission('suppliers:write')) throw new Error('无权建立供应商档案');
          const supplierType = String(v.supplierType ?? '');
          const service = isServiceSupplier({ type: supplierType });
          const capacity = service ? undefined : optionalNonNegative(v.capacity, '月产能');
          let leadDays: number | undefined;
          if (!service) {
            const rawLead = String(v.leadDays ?? '').trim();
            if (rawLead) {
              const parsedLead = Number(rawLead);
              if (!/^\d+$/.test(rawLead) || !Number.isInteger(parsedLead) || parsedLead < 0 || parsedLead > 365) {
                throw new Error('通常交付周期（天）须为 0–365 的整数');
              }
              leadDays = parsedLead;
            }
          }
          const res = await runCheckedWithRevision(checked, { type: 'market.supplier.save', payload: { input: { name: String(v.name ?? ''), type: supplierType, country: String(v.country ?? ''), address: String((service ? v.serviceAddress : v.productionAddress) ?? ''), capabilities: String((service ? v.serviceCapabilities : v.capabilities) ?? ''), ...(capacity !== undefined ? { capacity } : {}), capacityUnit: service ? '' : String(v.capacityUnit ?? ''), ...(leadDays !== undefined ? { leadDays } : {}), note: String(v.supplierNote ?? ''), fileIds: [], handlerIds: Object.fromEntries(MIST_BUSINESS_GROUPS.map(g => [g, String(v['handler:' + g] ?? '')])) } } }, revision, snap);
          const supplierId = String((res.result as { id?: string }).id || '');
          const relationId = supplierId ? live.current.work.state?.market.relations.find(x => x.supplierId === supplierId)?.id || '' : '';
          if (relationId && stillHere()) { setPicked(relationId); go('relations', relationId); }
          return;
        }
        if (!live.current.session.hasPermission('relations:write')) throw new Error('无权建立关系档案');
        const res = await runCheckedWithRevision(checked, { type: 'market.relation.save', payload: { input: { name: String(v.name ?? ''), category, customerId: '', supplierId: '', country: String(v.country ?? ''), address: String(v.address ?? ''), aliases: splitRelationAliases(String(v.aliases ?? '')), note: String(v.note ?? ''), fileIds: [] } } }, revision, snap);
        const id = String((res.result as { id?: string }).id || ''); if (id && stillHere()) { setPicked(id); go('relations', id); }
      },
    };
  };
  const holdSpec = (r: MarketRelation, frozen: boolean): RelationEditorSpec => {
    const snap = revLock.capture(), requireUnmaskedCustomerId = r.customerId || undefined;
    const perm: RelationDialogPerm = isSupplierRelation(r) ? 'admin+suppliers' : 'admin';
    const effects = [r.customerId && '暂停新报价和订单，出运须逐票批准。', r.supplierId && '暂停新采购。'].filter(Boolean).join('');
    return frozen
      ? { adminOnly: true, requiredPerm: perm, requireUnmaskedCustomerId, title: '冻结往来', submitLabel: '冻结', description: `${r.name}${effects?' · '+effects:''}`, initialValues: { reason: '' }, fields: [{ key: 'reason', label: '冻结原因', type: 'textarea', required: true }], submit: async v => { ensureLiveDialogPerm(perm, requireUnmaskedCustomerId); return runWithLock({ type: 'market.relation.hold', payload: { id: r.id, frozen: true, reason: String(v.reason ?? '') } }, snap); } }
      : { adminOnly: true, requiredPerm: perm, requireUnmaskedCustomerId, title: '解冻往来', submitLabel: '解冻', description: r.name, initialValues: { reason: '' }, fields: [{ key: 'reason', label: '解冻说明', type: 'textarea', required: true }], submit: async v => { ensureLiveDialogPerm(perm, requireUnmaskedCustomerId); return runWithLock({ type: 'market.relation.hold', payload: { id: r.id, frozen: false, reason: String(v.reason ?? '') } }, snap); } };
  };
  const today = supplierBusinessDay(businessNow());
  const computeLinkableSuppliers = (srcState: MistState | null | undefined) => {
    const rels = srcState?.market.relations || [];
    const liveDay = supplierBusinessDay(businessNow());
    return (srcState?.market.suppliers || []).filter(s => {
      if (s.status && supplierUnavailableReason(s, liveDay)) return false;
      return !rels.some(rel => rel.supplierId === s.id && (rel.customerId || rel.status === 'archived' || Boolean(rel.hold)));
    });
  };
  const linkable = computeLinkableSuppliers(state);
  const linkSpec = (r: MarketRelation): RelationEditorSpec => {
    const snap = revLock.capture(), requireUnmaskedCustomerId = r.customerId || undefined;
    return {
    requiredPerm: 'relations+suppliers',
    requireUnmaskedCustomerId,
    title: `为 ${r.name} 关联供应商身份`, submitLabel: '关联', description: '供应商的关系档案并入本客户（别名、附件保留）；联系人与业务仍分开维护。',
    initialValues: { supplierId: '' },
    fields: [{
      key: 'supplierId', label: '供应商', type: 'select', required: true,
      options: linkable.map(s => ({ value: s.id, label: `${s.code} · ${s.name}`, preserveLabel: true })),
      optionsOf: () => computeLinkableSuppliers(live.current.work.state).map(s => ({ value: s.id, label: `${s.code} · ${s.name}`, preserveLabel: true })),
    }],
    submit: async v => {
      ensureLiveDialogPerm('relations+suppliers', requireUnmaskedCustomerId);
      const targetSupplierId = String(v.supplierId ?? '');
      const liveState = live.current.work.state;
      const liveRel = liveState?.market.relations.find(x => x.id === r.id);
      if (liveRel && (liveRel.status === 'archived' || liveRel.hold)) throw new Error('当前关系档案已归档或冻结，暂不可关联供应商身份');
      if (liveState && !computeLinkableSuppliers(liveState).some(s => s.id === targetSupplierId)) {
        throw new Error('所选供应商已停用、归档、冻结或已关联，请重新选择');
      }
      return runWithLock({ type: 'market.relation.linkSupplier', payload: { id: r.id, supplierId: targetSupplierId } }, snap);
    },
  }; };
  const computeLinkableCustomers = (srcState: MistState | null | undefined, allowedCustIds?: string[] | null) => {
    const rels = srcState?.market.relations || [];
    return (srcState?.customers || []).filter(c => (!allowedCustIds || allowedCustIds.includes(c.id)) && !rels.some(rel => rel.customerId === c.id && (rel.supplierId || rel.status === 'archived' || Boolean(rel.hold))));
  };
  const linkableCustomers = computeLinkableCustomers(state, manageableCustomers);
  const linkCustomerSpec = (r: MarketRelation): RelationEditorSpec => {
    const workspaceId = workspace?.id, actorId = session.user?.id, snap = revLock.capture();
    const liveAllowedCustomers = () => {
      const acc = live.current.work.workspace?.access;
      return Array.isArray(acc?.manageableCustomerIds) ? acc.manageableCustomerIds : null;
    };
    return {
    requiredPerm: 'relations+suppliers',
    title: `为 ${r.name} 关联客户身份`, submitLabel: '关联', description: '该供应商的关系档案并入所选客户的关系档案，别名与附件保留。',
    initialValues: { customerId: '' },
    fields: [{
      key: 'customerId', label: '客户', type: 'select', required: true,
      options: linkableCustomers.map(c => ({ value: c.id, label: `${c.code} · ${c.name}`, preserveLabel: true })),
      optionsOf: () => computeLinkableCustomers(live.current.work.state, liveAllowedCustomers()).map(c => ({ value: c.id, label: `${c.code} · ${c.name}`, preserveLabel: true })),
    }],
    submit: async v => {
      const targetCustomerId = String(v.customerId ?? '');
      ensureLiveDialogPerm('relations+suppliers', targetCustomerId || undefined);
      const liveState = live.current.work.state;
      const liveRel = liveState?.market.relations.find(x => x.id === r.id);
      if (liveRel && (liveRel.status === 'archived' || liveRel.hold)) throw new Error('当前供应商档案已归档或冻结，暂不可关联客户身份');
      if (liveState && !computeLinkableCustomers(liveState, liveAllowedCustomers()).some(c => c.id === targetCustomerId)) {
        throw new Error('所选客户已归档、冻结、不在当前范围或已关联，请重新选择');
      }
      const res = await runWithLock({ type: 'market.relation.linkCustomer', payload: { id: r.id, customerId: targetCustomerId } }, snap);
      const id = String((res.result as { id?: string }).id || '');
      // The supplier-only relation has been merged away; continue at the surviving organization.
      if (id && routeScope.isCurrent() && revLock.isCurrent(snap.scope, snap.epoch) && live.current.work.workspace?.id === workspaceId && live.current.session.user?.id === actorId) { setPicked(id); go('relations', id, full.active ? { detail: 'full' } : undefined); }
    },
  }; };
  const unlinkSpec = (r: MarketRelation): RelationEditorSpec => {
    const snap = revLock.capture(), requireUnmaskedCustomerId = r.customerId || undefined;
    return {
    requiredPerm: 'relations+suppliers',
    requireUnmaskedCustomerId,
    title: `撤销 ${r.name} 的供应商关联`, submitLabel: '撤销关联', submitVariant: 'danger', description: '供应商拆回独立的关系档案；客户与供应商的业务记录不变。',
    initialValues: { reason: '' }, fields: [{ key: 'reason', label: '撤销原因', type: 'textarea', required: true }],
    submit: async v => { ensureLiveDialogPerm('relations+suppliers', requireUnmaskedCustomerId); return runWithLock({ type: 'market.relation.unlinkSupplier', payload: { id: r.id, reason: String(v.reason ?? '') } }, snap); },
  }; };
  const contactSpec = (kind: 'relation' | 'supplier', parentId: string, owner: string, c?: MarketRelation['contacts'][number]): RelationEditorSpec => {
    const original = contactContext(state, kind, parentId), source = c ? contactSource(c) : '', originalPrimary = primarySource(original?.contacts || []), workspaceId = workspace?.id, actorId = session.user?.id, snap = revLock.capture();
    const rel = kind === 'relation' ? state?.market.relations.find(x => x.id === parentId) : undefined;
    const perm: RelationDialogPerm = kind === 'supplier' ? 'suppliers' : (rel && rel.supplierId && !rel.customerId ? 'relations+suppliers' : 'relations');
    const requireUnmaskedCustomerId = rel?.customerId || undefined;
    return {
    requiredPerm: perm,
    requireUnmaskedCustomerId,
    title: c ? `编辑联系人 ${c.name}` : `添加 ${owner} 联系人`, submitLabel: '保存', initialValues: c ? { ...c } : { name: '', role: '', email: '', phone: '', primary: false },
    // mar31：编辑时可勾选删除该联系人（后端 market.contact.delete）。
    fields: [{ key: 'name', label: '联系人姓名', required: true }, { key: 'role', label: '岗位' }, { key: 'email', label: '邮箱' }, { key: 'phone', label: '电话' }, { key: 'primary', label: '主联系人', type: 'checkbox' }, ...(c ? [{ key: 'remove', label: '删除该联系人', type: 'checkbox' as const }] : [])],
    submit: async v => {
      ensureLiveDialogPerm(perm, requireUnmaskedCustomerId);
      const checked = live.current.work, context = contactContext(checked.state, kind, parentId), current = c ? context?.contacts.find(row => row.id === c.id) : undefined, revision = maxValidRevision(checked.getLiveRevision?.(), checked.workspace?.revision);
      if (!routeScope.isCurrent() || !revLock.isCurrent(snap.scope, snap.epoch) || checked.workspace?.id !== workspaceId || live.current.session.user?.id !== actorId) throw new Error('当前账号或公司已变化，请重新打开联系人');
      if (!context || !original || context.identity !== original.identity || c && (!current || contactSource(current) !== source)) throw new Error('联系人资料已更新，请重新打开后核对');
      if (v.remove !== true && v.primary && primarySource(context.contacts) !== originalPrimary) throw new Error('主联系人已更新，请重新打开后核对');
      if (revision === undefined) throw new Error('联系人资料不可用，请重新读取后核对');
      return c && v.remove === true
        ? runCheckedWithRevision(checked, { type: 'market.contact.delete', payload: { kind, parentId, id: c.id } }, revision, snap)
        : runCheckedWithRevision(checked, { type: 'market.contact.save', payload: { kind, parentId, id: c?.id, name: String(v.name ?? ''), role: String(v.role ?? ''), email: String(v.email ?? ''), phone: String(v.phone ?? ''), primary: !!v.primary } }, revision, snap);
    },
  }; };
  const handoverSpec = (r: MarketRelation): RelationEditorSpec | null => {
    const c = state?.customers.find(x => x.id === r.customerId); if (!state || !c) return null;
    const snap = revLock.capture(), requireUnmaskedCustomerId = c.id;
    const scope = customerHandoverScope(state, c.id), lockedOrders = scope.orders.filter(o => scope.locked(o)), movable = scope.orders.filter(o => !scope.locked(o));
    const buildHandoverMemberOptions = () => {
      const liveWork = live.current.work;
      const liveSession = live.current.session;
      const liveState = liveWork.state ?? state;
      const liveCust = liveState.customers.find(x => x.id === c.id) ?? c;
      const liveMembers = workspaceMembers(liveWork.workspace, liveState, liveSession.user);
      const liveScope = customerHandoverScope(liveState, c.id);
      const liveMovable = liveScope.orders.filter(o => !liveScope.locked(o));
      return [
        { value: '', label: '选择成员' },
        ...memberSelectOptions(liveMembers).filter(
          o => o.value !== liveCust.ownerId || liveMovable.some(order => order.ownerId !== liveCust.ownerId) || liveScope.opportunities.some(opportunity => opportunity.ownerId !== liveCust.ownerId),
        ),
      ];
    };
    return { adminOnly:true, requireUnmaskedCustomerId, title: '在手业务交接', submitLabel: '确认交接',
      description: lockedOrders.length?ui`${c.name} · 当前负责人 ${c.owner||uiText('未指定')}；待审批订单暂不交接：${lockedOrders.map(o=>o.code).join(interfaceLocale() === 'en-US' ? ', ' : '、')}`:ui`${c.name} · 当前负责人 ${c.owner||uiText('未指定')}`,
      initialValues: { toUserId: '', reason: '', ...Object.fromEntries(movable.map(o => ['order:' + o.id, true])), ...Object.fromEntries(scope.opportunities.map(o => ['opp:' + o.id, true])) },
      fields: [
        { key: 'toUserId', label: '新负责人', type: 'select', required: true, options: buildHandoverMemberOptions(), optionsOf: buildHandoverMemberOptions },
        ...movable.map(o => ({ key: 'order:' + o.id, label: ui`订单 ${o.code}`, hint: o.ownerId!==c.ownerId?ui`负责人 ${o.owner||uiText('未指定')}`:undefined, type: 'checkbox' as const })),
        ...scope.opportunities.map(o => ({ key: 'opp:' + o.id, label: `${uiText('商机')} ${maskRelationText(o.title)} · ${ui`负责人 ${o.owner || uiText('未指定')}`}`, type: 'checkbox' as const })),
        { key: 'reason', label: '交接原因', type: 'textarea', required: true },
      ],
      submit: async v => {
        ensureLiveDialogPerm('admin', requireUnmaskedCustomerId);
        const liveWork = live.current.work;
        const liveState = liveWork.state;
        const chosenOrderIds = movable.filter(o => v['order:' + o.id]).map(o => o.id);
        const chosenOppIds = scope.opportunities.filter(o => v['opp:' + o.id]).map(o => o.id);
        const toUserId = String(v.toUserId ?? '').trim();
        if (liveState) {
          const liveMembers = workspaceMembers(liveWork.workspace, liveState, live.current.session.user);
          if (!memberSelectOptions(liveMembers).some(opt => opt.value === toUserId)) {
            throw new Error('所选新负责人已不可用，请重新选择');
          }
          const liveScope = customerHandoverScope(liveState, c.id);
          const liveMovableIds = new Set(liveScope.orders.filter(o => !liveScope.locked(o)).map(o => o.id));
          const liveOppIds = new Set(liveScope.opportunities.map(o => o.id));
          if (chosenOrderIds.some(oid => !liveMovableIds.has(oid)) || chosenOppIds.some(oid => !liveOppIds.has(oid))) {
            throw new Error('在手订单或商机状态已变化，请关闭后重新打开交接');
          }
        }
        return runWithLock({ type: 'handover.customer', payload: { customerId: c.id, toUserId, reason: String(v.reason ?? ''), orderIds: chosenOrderIds, opportunityIds: chosenOppIds } }, snap);
      } };
  };
  const identityPills = (r: MarketRelation) => <>{r.customerId && <Pill tone="accent">{uiText("客户")}</Pill>}{canReadSuppliers && r.supplierId && <Pill tone="ok">{uiText("供应商")}</Pill>}{!r.customerId && !(canReadSuppliers && r.supplierId) && <Pill>{CATEGORY_LABEL[r.category]}</Pill>}</>;
  const columns: Column<MarketRelation>[] = [
    { key: 'name', header: '组织', width: 'minmax(180px,1.4fr)', render: r => { const aliases = visibleAliases(r); return <ObjectCell name={maskRelationText(r.name)} meta={aliases.length ? aliases.join(' · ') : [customer(r)?.code, supplier(r)?.code].filter(Boolean).join(' · ') || '—'} />; } },
    { key: 'identity', header: '身份', width: '120px', render: r => <span className="mist-row" style={{ gap: 4, flexWrap: 'wrap' }}>{identityPills(r)}</span> },
    { key: 'country', header: '地区', width: '80px', hideOnMobile: true, render: r => r.country ? <span>{r.country}</span> : '—' },
    { key: 'contacts', header: '联系人', width: '72px', align: 'right', hideOnMobile: true, render: r => isCustomerMasked(r) && !(canReadSuppliers && r.supplierId) ? <span className="mist-muted">—</span> : <span className="mist-num">{uiText((isCustomerMasked(r) ? 0 : relationContacts(state, r).length) + (canReadSuppliers && r.customerId && r.supplierId ? supplier(r)?.contacts.length || 0 : 0))}</span> },
    { key: 'business', header: '在手', width: '64px', align: 'right', render: r => <span className="mist-num">{business.get(r.id)?.total || 0}</span> },
    { key: 'status', header: '状态', width: '88px', render: r => r.hold ? <Pill tone="bad">{uiText("已冻结")}</Pill> : r.status === 'archived' ? <Pill>{uiText("已归档")}</Pill> : <Pill tone="ok">{uiText("正常")}</Pill> },
  ];
  const empty = !state ? <EmptyState icon={Users} title={uiText("关系资料未读取")} /> : all.length
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的组织")} action={<Button onClick={() => { setQuery(''); setIdentity('all'); setFlagFilter('all'); setStatusFilter('active'); }}>{uiText("清除筛选")}</Button>} />
    : <EmptyState icon={Users} title={uiText("还没有关系档案")} action={canCreateAny ? <Button icon={Plus} onClick={() => setDialog(profileSpec())}>{uiText("建立关系档案")}</Button> : undefined} />;
  const selectedCanEdit = selected ? can && !isCustomerMasked(selected) && (!isSupplierRelation(selected) || canSupplier) : false;
  const detail = selected && state
    ? <RelationDetail r={selected} state={state} can={can} canSupplier={canSupplier} canReadSuppliers={canReadSuppliers} canAdmin={canAdmin} showDetailReadOnly={canCreateAny} customerMasked={isCustomerMasked(selected)} onHandover={() => { const spec = handoverSpec(selected); if (spec) setDialog(spec); }} locked={locked} business={business.get(selected.id)!} identityPills={identityPills(selected)} linkableCount={linkable.length}
        onEdit={() => setDialog(profileSpec(selected))} onHold={f => setDialog(holdSpec(selected, f))} onLink={() => setDialog(linkSpec(selected))} onLinkCustomer={() => setDialog(linkCustomerSpec(selected))} onUnlink={() => setDialog(unlinkSpec(selected))} linkableCustomerCount={linkableCustomers.length}
        onContact={(kind, parentId, owner, c) => setDialog(contactSpec(kind, parentId, owner, c))} onScreen={() => { const snap = revLock.capture(), requireUnmaskedCustomerId = selected.customerId || undefined, perm: RelationDialogPerm = isSupplierRelation(selected) ? 'relations+suppliers' : 'relations'; let selfUploaded = 0; setDialog({ requiredPerm: perm, requireUnmaskedCustomerId, title: `登记合规筛查 · ${selected.name}`, submitLabel: '登记', onFilesUploaded: count => { if (count > 0) selfUploaded += count; }, fields: [{ key: 'kind', label: '筛查类型', type: 'select', required: true, options: [{ value: 'sanctions', label: '制裁名单' }, { value: 'export_control', label: '出口管制' }, { value: 'annual', label: '年度合规检查' }, { value: 'other', label: '其他' }] }, { key: 'result', label: '结论', type: 'select', required: true, options: [{ value: 'clear', label: '未命中' }, { value: 'review', label: '待人工复核' }, { value: 'hit', label: '命中' }] }, { key: 'screenedOn', label: '筛查日期', type: 'date', required: true }, { key: 'nextReview', label: '下次复查日', type: 'date', required: true }, { key: 'basis', label: '依据（名单来源与查询结果）', type: 'textarea', required: true }, { key: 'files', label: '查询截图 / 报告', type: 'files' }], initialValues: { kind: 'sanctions', result: 'clear', screenedOn: '', nextReview: '', basis: '', files: '' }, submit: async v => { ensureLiveDialogPerm(perm, requireUnmaskedCustomerId); const screenedOn = String(v.screenedOn || '').trim(), nextReview = String(v.nextReview || '').trim(), todayDay = supplierBusinessDay(businessNow()); if (!isCalendarDay(screenedOn)) throw new Error('筛查日期须为有效日期（YYYY-MM-DD）'); if (!isCalendarDay(nextReview)) throw new Error('下次复查日须为有效日期（YYYY-MM-DD）'); if (screenedOn > todayDay) throw new Error('筛查日期不能晚于今日'); if (nextReview < screenedOn) throw new Error('下次复查日不能早于筛查日期'); const liveRev = maxValidRevision(live.current.work.getLiveRevision?.(), live.current.work.workspace?.revision); if (snap.expectedRevision !== undefined && selfUploaded > 0 && liveRev === snap.expectedRevision + selfUploaded) { snap.expectedRevision = liveRev; selfUploaded = 0; } try { return await runWithLock({ type: 'market.relation.screening', payload: { id: selected.id, kind: String(v.kind) as 'sanctions', result: String(v.result) as 'clear', screenedOn, nextReview, basis: String(v.basis || ''), fileIds: moduleFileIds(v.files) } }, snap); } catch (err) { if (isRevisionConflictError(err)) selfUploaded = 0; throw err; } } }); }} onArchive={() => { const snap = revLock.capture(), requireUnmaskedCustomerId = selected.customerId || undefined, perm: RelationDialogPerm = isSupplierRelation(selected) ? 'relations+suppliers' : 'relations'; setDialog({ requiredPerm: perm, requireUnmaskedCustomerId, title: `${selected.status === 'active' ? '归档' : '恢复'} ${selected.name}`, submitLabel: selected.status === 'active' ? '归档' : '恢复', submitVariant: selected.status === 'active' ? 'danger' : 'primary', fields: [], initialValues: {}, submit: async () => { ensureLiveDialogPerm(perm, requireUnmaskedCustomerId); return runWithLock({ type: 'market.relation.status', payload: { id: selected.id, status: selected.status === 'active' ? 'archived' : 'active' } }, snap); } }); }}
        onOpen={(view, id, extra) => go(view, id, extra)} attachments={attachments(selected, !selectedCanEdit || selected.status === 'archived')} history={history(selected.id)} />
    : <EmptyState icon={Building2} title={uiText("组织档案")} compact />;
  const summary = selected ? (() => {
    const b = business.get(selected.id), contacts = relationContacts(state, selected), main = contacts.find(c => c.primary);
    const selAliases = visibleAliases(selected);
    const summaryDesc = [selAliases.length ? uiText('别名 ') + selAliases.join('、') : '', selected.country].filter(Boolean).join(' · ');
    return <PreviewSummary openLabel="打开组织档案" onOpen={() => full.open(selected.id)} data={{
      code: [customer(selected)?.code, supplier(selected)?.code].filter(Boolean).join(' · ') || undefined,
      status: selected.hold ? <Pill tone="bad">{uiText("已冻结")}</Pill> : selected.status === 'archived' ? <Pill>{uiText("已归档")}</Pill> : <Pill tone="ok">{uiText("正常")}</Pill>,
      title: maskRelationText(selected.name), description: summaryDesc ? <span className="mist-clamp-2" title={summaryDesc}>{summaryDesc}</span> : undefined,
      facts: [
        { label: '身份', value: <span className="mist-row" style={{ gap: 4, flexWrap: 'wrap' }}>{identityPills(selected)}</span> },
        { label: '主联系人', value: isCustomerMasked(selected) ? uiText('仅负责人及同组可见') : main ? <span>{main.name}{main.role ? ' · ' + main.role : ''}</span> : contacts.length ? uiText('未指定') : uiText('未登记') },
        { label: '在手业务', value: b?.total ? ui`${b.total} 项` : uiText('无') },
        ...(b?.receivable.length ? [{ label: '未收款', value: b.receivable.map(([c, v]) => `${c} ${v.toLocaleString()}`).join('；') }] : []),
      ],
      extra: selected.hold ? <Banner tone="bad" title={uiText("往来已冻结")} preserveText>{maskRelationText(selected.hold.reason) || uiText('报价、订单、采购处不能新增业务。')}</Banner> : undefined,
    }} />;
  })() : null;
  const readOnlyBanner = !canCreateAny ? <div className="mist-section"><Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("你的账号没有关系档案写权限，可以查看组织、联系人与在手业务。")}</Banner></div> : null;
  if (full.active && selected && state) return <><ListDetailPage backLabel="关系智库" onBack={full.back} before={readOnlyBanner}>{detail}</ListDetailPage><ModuleEditorDialog spec={allowedDialog} onClose={() => setDialog(null)} /></>;
  return <><MistPage>
    <PageHeader eyebrow={uiText("客户与市场 · 组织关系")} title={uiText("关系智库")}
      actions={<>
        <Button icon={Download} disabled={unavailable} data-ai-guide="relations.export" data-ai-guide-label={uiText("导出")} onClick={() => downloadModuleCsv('关系智库.csv', ['组织', '身份', '别名', '地区', '地址', '联系人', '在手业务', '状态', '冻结原因'], rows.map(r => { const exportContacts = [...new Set([...(isCustomerMasked(r) ? [] : relationContacts(state, r)), ...(canReadSuppliers && r.customerId && r.supplierId ? supplier(r)?.contacts || [] : [])].map(c => c.name).filter(Boolean))]; return [maskRelationText(r.name), relationIdentities(r).filter(i => canReadSuppliers || i !== 'supplier').map(i => ({ customer: '客户', supplier: '供应商', agent: '代理', partner: '合作伙伴', other: '其他' })[i]).join(' + '), visibleAliases(r).join('、'), r.country, maskRelationText(r.address), exportContacts.join('、'), business.get(r.id)?.total || 0, r.hold ? '已冻结' : r.status === 'archived' ? '已归档' : '正常', maskRelationText(r.hold?.reason)]; }))}>{uiText("导出")}</Button>
        {canCreateAny && <Button variant="primary" icon={Plus} disabled={locked} data-ai-guide="relations.create" data-ai-guide-label={uiText("建立关系档案")} onClick={() => setDialog(profileSpec())}>{uiText("建立关系档案")}</Button>}
      </>} />
    {readOnlyBanner}
    {error && <FailureNotice title={"关系数据未加载"} detail={error} retry={() => void refresh()} />}
    {state && <Pipeline<Identity> value={identity} onChange={setIdentity} items={[
      { value: 'all', label: '全部', count: count('all'), color: 'var(--mist-ink-2)' },
      { value: 'customer', label: '客户', count: count('customer'), color: 'var(--mist-accent)' },
      ...(canReadSuppliers ? [{ value: 'supplier' as const, label: '供应商', count: count('supplier'), color: 'var(--mist-ok)' }] : []),
      { value: 'agent', label: '代理 / 货代', count: count('agent'), color: 'var(--mist-warn)' },
      { value: 'partner', label: '合作伙伴', count: count('partner'), color: 'var(--mist-ink-3)' },
      { value: 'other', label: '其他', count: count('other'), color: 'var(--mist-ink-3)' },
    ]} />}
    <Toolbar>
      <span data-ai-guide="relations.search" data-ai-guide-label={uiText("搜索关系档案")} style={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索组织、别名、编码、地址或联系人")} /></span>
      <span data-ai-guide="relations.filter-flag" data-ai-guide-label={uiText("筛选异常与冻结")} style={{ display: 'inline-flex' }}><Dropdown<FlagFilter> label={uiText("提醒")} value={flagFilter} onChange={setFlagFilter} options={[{ value: 'all', label: '全部' }, { value: 'hold', label: '已冻结' }, ...(canReadSuppliers ? [{ value: 'dual' as const, label: '既是客户也是供应商' }] : []), { value: 'noContact', label: '没有联系人' }]} /></span>
      <Dropdown<StatusFilter> label={uiText("档案")} value={statusFilter} onChange={setStatusFilter} options={[{ value: 'active', label: '使用中' }, { value: 'archived', label: '已归档' }, { value: 'any', label: '全部' }]} />
    </Toolbar>
    <ListDetail drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? maskRelationText(selected.name) : uiText('组织档案')} preserveDrawerTitle drawerSub={selected ? (canReadSuppliers && relationIdentities(selected).length > 1 ? '客户 + 供应商' : (selected.customerId ? CATEGORY_LABEL.Customer : CATEGORY_LABEL[selected.category])) : undefined}
      list={<Card><DataTable ariaLabel={uiText("关系档案列表")} loading={loading} rows={rows} rowKey={r => r.id} selectedKey={selected?.id} density="comfy" onRowClick={pick} columns={columns} empty={empty} /></Card>}
      detail={detail} summary={summary} />
  </MistPage><ModuleEditorDialog spec={allowedDialog} onClose={() => setDialog(null)} /></>;
}

function ContactRows({ contacts, edit, emptyText = '未登记联系人。' }: { contacts: MarketRelation['contacts']; edit?: (c: MarketRelation['contacts'][number]) => void; emptyText?: string }) {
  return contacts.length ? <div className="mist-col" style={{ gap: 0 }}>{contacts.map(c => <div key={c.id} className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0' }}>
    <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{c.name}{uiText(c.role ? ' · ' + c.role : '')}<small className="mist-cell-sub">{[c.phone, c.email].filter(Boolean).join(' · ') || uiText('未填联系方式')}</small></span>{c.primary && <Pill>{uiText("主联系人")}</Pill>}{edit && <Button variant="quiet" onClick={() => edit(c)}>{uiText("编辑")}</Button>}
  </div>)}</div> : <span className="mist-muted">{uiText(emptyText)}</span>;
}

function RelationDetail({ r, state, can, canSupplier, canReadSuppliers = true, canAdmin, showDetailReadOnly, customerMasked, onHandover, locked, business, identityPills, linkableCount, linkableCustomerCount, onEdit, onHold, onLink, onLinkCustomer, onUnlink, onContact, onScreen, onArchive, onOpen, attachments, history }: {
  r: MarketRelation; state: MistState; can: boolean; canSupplier: boolean; canReadSuppliers?: boolean; canAdmin: boolean; showDetailReadOnly?: boolean; customerMasked?: boolean; onHandover: () => void; locked: boolean; business: ReturnType<typeof relationBusiness>; identityPills: React.ReactNode; linkableCount: number; linkableCustomerCount: number; onLinkCustomer: () => void; onUnlink: () => void;
  onEdit: () => void; onHold: (frozen: boolean) => void; onLink: () => void; onContact: (kind: 'relation' | 'supplier', parentId: string, owner: string, c?: MarketRelation['contacts'][number]) => void;
  onScreen: () => void; onArchive: () => void; onOpen: (view: string, id?: string, extra?: Record<string, string | undefined>) => void; attachments: React.ReactNode; history: React.ReactNode;
}) {
  useInterfaceLanguage();
  const session = useMistSession();
  const canOpenView = (v: View) => session.canAccessView ? session.canAccessView(v) : true;
  const canOpenCrm = canOpenView(View.CRM), canOpenSuppliers = canOpenView(View.Suppliers), canOpenOrders = canOpenView(View.Orders), canOpenQuotations = canOpenView(View.Quotations), canOpenProcurement = canOpenView(View.Procurement);
  const customer = state.customers.find(c => c.id === r.customerId), supplier = canReadSuppliers ? state.market.suppliers.find(s => s.id === r.supplierId) : undefined;
  const dual = !!(customer && supplier), contacts = customerMasked ? [] : relationContacts(state, r);
  const canMutateSupplierRel = !isSupplierRelation(r) || canSupplier;
  const archived = r.status === 'archived';
  const archivedReason = archived ? '关系档案已停用，请先恢复后再操作' : false;
  const supplierUnavailable = supplier && supplier.status ? supplierUnavailableReason(supplier, supplierBusinessDay(businessNow())) : '';
  const canEditRelation = can && !customerMasked && canMutateSupplierRel;
  const canHoldRelation = canAdmin && !customerMasked && canMutateSupplierRel;
  const canLinkSupplierRelation = can && !customerMasked && canSupplier;
  const canEditRelationContacts = !archived && can && !customerMasked && (!(r.supplierId && !r.customerId) || canSupplier);
  const writeReason = !canEditRelation ? '没有该组织档案写权限' : false;
  const archiveReason = writeReason || (r.status === 'active' && business.total ? `还有在手业务 ${business.total} 项，完成或交接后再归档` : false);
  const hiddenPartyNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers }, hiddenSideContactData(state, true, canReadSuppliers).hiddenTerms),
    [state, canReadSuppliers],
  );
  const maskDetailText = (raw: string | undefined) => (raw && hiddenPartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenPartyNames, uiText('已隐藏')) : (raw || ''));
  const displayAliases = canReadSuppliers
    ? r.aliases
    : (r.supplierRelationSource ? r.supplierRelationSource.customerAliases : r.aliases)
        .map(a => (hiddenPartyNames.length ? replaceHiddenCounterpartyNames(a, hiddenPartyNames, uiText('已隐藏')) : a))
        .filter(a => Boolean(a) && a !== uiText('已隐藏') && a !== '已隐藏');
  const aliasText = displayAliases.join('、');
  return <DetailBody data-relation-detail={r.id} heading={<div><span className="mist-muted">{[customer?.code, supplier?.code].filter(Boolean).join(' · ') || CATEGORY_LABEL[r.category]}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskDetailText(r.name)}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}>{identityPills}{r.hold && <Pill tone="bad">{uiText("已冻结")}</Pill>}{r.status === 'archived' && <Pill>{uiText("已归档")}</Pill>}</div>
    {!canEditRelation && showDetailReadOnly && <Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("没有该组织档案写权限，档案与往来业务仍可阅读。")}</Banner>}
    {r.hold && <Banner tone="bad" title={uiText("往来已冻结")} preserveText>{maskDetailText(r.hold.reason)}<span className="mist-row" style={{gap:16,marginTop:4,flexWrap:'wrap'}}><span>{r.hold.actor}</span><time>{shortWhen(r.hold.at)}</time></span></Banner>}
    <ActionBar busy={locked} actions={[
      { label: '编辑档案', icon: Pencil, onClick: onEdit, reason: archivedReason, hidden: !canEditRelation, guideKey: 'relations.edit' },
      { label: '冻结往来', icon: Lock, onClick: () => onHold(true), hidden: !!r.hold||!canHoldRelation, guideKey: 'relations.hold' },
      { label: '解冻', icon: Unlock, onClick: () => onHold(false), primary: true, hidden: !r.hold||!canHoldRelation },
      { label: '关联供应商身份', icon: Link2, onClick: onLink, reason: writeReason || archivedReason || (r.hold ? '关系档案已冻结，请先解冻' : !linkableCount ? '没有可关联的供应商' : false), hidden: !canLinkSupplierRelation || !customer || !!supplier },
      { label: '关联客户身份', icon: Link2, onClick: onLinkCustomer, reason: writeReason || archivedReason || (supplierUnavailable || false) || (!linkableCustomerCount ? '没有可关联的客户' : r.hold ? '关系档案已冻结，请先解冻' : false), hidden: !canLinkSupplierRelation || !!customer || !supplier },
      { label: '撤销供应商关联', onClick: onUnlink, reason: writeReason || archivedReason || (r.hold ? '关系档案已冻结，请先解冻' : false), hidden: !canLinkSupplierRelation || !customer || !supplier },
      { label: '打开客户业务', icon: Users, onClick: () => onOpen('crm', r.customerId, { customerId: r.customerId }), hidden: !customer || !canOpenCrm },
      { label: '打开供应商', icon: Building2, onClick: () => onOpen('suppliers', r.supplierId), hidden: !supplier || !canOpenSuppliers },
      { label: '在手业务交接', icon: Undo2, onClick: onHandover, hidden: !canAdmin || !customer || !!customerMasked },
      { label: '登记合规筛查', onClick: onScreen, reason: archivedReason, hidden: !canEditRelation, guideKey: 'relations.screening' },
      { label: r.status === 'active' ? '归档' : '恢复', icon: r.status === 'active' ? Archive : ArchiveRestore, onClick: onArchive, reason: archiveReason, hidden: !canEditRelation },
    ]} />
    <Facts items={[
      { label: '地区', value: [r.country, maskDetailText(r.address)].filter(Boolean).join(' · ') || uiText('未填') },
      { label: '别名', value: aliasText ? <span className="mist-clamp-2" title={aliasText}>{aliasText}</span> : '—' },
      ...(customer ? [{ label: '客户负责人', value: customer.owner || uiText('未指定') }, { label: '信用额度', value: customer.creditLimit ? <span className="mist-num">{customer.currency} {customer.creditLimit.toLocaleString('en-US')}</span> : uiText('未设定') },
        { label: '未收发票', value: business.receivable.length ? <span className="mist-num">{business.receivable.map(([c, v]) => `${c} ${v.toLocaleString('en-US', { minimumFractionDigits: 2 })}`).join(' · ')}</span> : uiText('无') }, { label: '结算条件', value: [customer.terms, customer.incoterm].filter(Boolean).join(' · ') || uiText('未填') }] : []),
      ...(supplier ? [{ label: '供应商类型', value: uiText(supplier.type) }, { label: '交付周期', value: ui`${supplier.leadDays} 天` }] : []),
    ]} />
    {r.note && <p className="mist-sub">{maskDetailText(r.note)}</p>}
    <DetailBlock title={ui`在手业务 · ${business.total}`}>
      {business.total ? <div className="mist-col" style={{ gap: 0 }} role="list" aria-label={uiText("在手业务")} data-relation-business>
        {business.orders.map(o => <div key={o.id} role="listitem" className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0' }}><Pill tone="accent">{uiText("订单")}</Pill><Mono preserve>{o.code}</Mono><span style={{ flex: '1 1 8em', minWidth: 0 }} className="mist-muted">{uiText(o.state)}{uiText(" · 交期 ")}{o.due}</span>{canOpenOrders && <Button variant="quiet" onClick={() => onOpen('orders/detail', o.id)}>{uiText("打开")}</Button>}</div>)}
        {business.quotations.map(q => <div key={q.id} role="listitem" className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0' }}><Pill>{uiText("报价")}</Pill><Mono preserve>{q.code}</Mono><span style={{ flex: '1 1 8em', minWidth: 0 }} className="mist-muted"><span className="mist-num">{q.currency} {q.total}</span>{uiText(" · 至 ")}<span className="mist-num">{q.validUntil}</span></span>{canOpenQuotations && <Button variant="quiet" onClick={() => onOpen('quotations', q.id)}>{uiText("打开")}</Button>}</div>)}
        {business.opportunities.map(o => <div key={o.id} role="listitem" className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0' }}><Pill>{uiText("商机")}</Pill><span style={{ flex: '1 1 8em', minWidth: 0 }}>{maskDetailText(o.title)}<small className="mist-cell-sub">{o.owner || uiText('未指定负责人')}{uiText(" · 预计 ")}{o.expectedDate || '—'}</small></span>{canOpenCrm && <Button variant="quiet" onClick={() => onOpen('crm', r.customerId, { customerId: r.customerId })}>{uiText("打开")}</Button>}</div>)}
        {canReadSuppliers && business.purchases.map(p => <div key={p.id} role="listitem" className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0' }}><Pill tone="ok">{uiText("采购")}</Pill><Mono preserve>{p.code}</Mono><span style={{ flex: '1 1 8em', minWidth: 0 }} className="mist-muted">{p.description}</span>{canOpenProcurement && <Button variant="quiet" onClick={() => onOpen('procurement', p.id)}>{uiText("打开")}</Button>}</div>)}
      </div> : <span className="mist-muted">{uiText("没有在手业务。")}</span>}
    </DetailBlock>
    {!!r.screenings?.length && <DetailBlock title={uiText('合规筛查')}>{[...r.screenings].reverse().map(x => <div key={x.id} className="mist-row"><span>{x.screenedOn}</span><span>{uiText(({ sanctions: '制裁名单', export_control: '出口管制', annual: '年度合规检查', other: '其他' })[x.kind])}</span><Pill tone={x.result === 'clear' ? 'ok' : x.result === 'hit' ? 'bad' : 'warn'}>{uiText(({ clear: '未命中', hit: '命中', review: '待复核' })[x.result])}</Pill><span className="mist-note">{uiText('复查 ')}{x.nextReview} · {maskDetailText(x.basis)}</span></div>)}</DetailBlock>}
    <DetailBlock title={uiText(customerMasked && !contacts.length ? (dual ? '客户联系人' : '联系人') : dual ? `客户联系人 · ${contacts.length}` : `联系人 · ${contacts.length}`)} aside={canEditRelationContacts ? <Button variant="quiet" icon={UserPlus} disabled={locked} onClick={() => onContact('relation', r.id, dual ? '客户侧' : r.name)}>{uiText("添加")}</Button> : undefined}>
      <ContactRows contacts={contacts} edit={canEditRelationContacts ? c => onContact('relation', r.id, r.name, c) : undefined} emptyText={customerMasked ? '仅负责人及同组可见。' : '未登记联系人。'} />
    </DetailBlock>
    {dual && <DetailBlock title={ui`供应商联系人 · ${supplier!.contacts.length}`} aside={!archived && canSupplier && state ? <Button variant="quiet" icon={UserPlus} disabled={locked} onClick={() => onContact('supplier', supplier!.id, '供应商侧')}>{uiText("添加")}</Button> : undefined}>
      <ContactRows contacts={supplier!.contacts} edit={!archived && canSupplier ? c => onContact('supplier', supplier!.id, supplier!.name, c) : undefined} />
    </DetailBlock>}
    {customer && !!customerHandovers(customer).length && <DetailBlock title={uiText("交接记录")}>
      <Timeline events={[...customerHandovers(customer)].reverse().map(h => ({ avatar: h.actor?.trim() || undefined, who: h.fromId && h.fromId === h.toId ? ui`在手业务 → ${h.to}` : `${h.from || uiText('未指定')} → ${h.to}`, when: `${shortWhen(h.at)} · ${h.actor}`, text: `${maskDetailText(h.reason)}${h.orders.length ? ` · ${ui`订单 ${h.orders.join(interfaceLocale() === 'en-US' ? ', ' : '、')}`}` : ''}${h.opportunities.length ? ` · ${ui`商机 ${h.opportunities.length} 个`}` : ''}${h.tasks ? ` · ${ui`改派待办 ${h.tasks} 条`}` : ''}` }))} />
    </DetailBlock>}
    {!!r.holdHistory?.length && <DetailBlock title={uiText("冻结记录")}>
      <Timeline events={[...r.holdHistory].reverse().map(h => ({ avatar: h.actor?.trim() || undefined, who: uiText(h.action === 'freeze' ? '冻结' : '解冻'), when: `${shortWhen(h.at)} · ${h.actor}`, text: maskDetailText(h.reason) }))} />
    </DetailBlock>}
    <DetailBlock title={uiText("附件")}>{attachments}</DetailBlock>
    <DetailBlock title={uiText("处理记录")}>{history}</DetailBlock>
  </DetailBody>;
}
