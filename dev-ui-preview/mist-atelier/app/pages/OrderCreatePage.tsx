import { activeCustomers } from '../runtime/activeCustomers';
import { isOrderWritableInScope } from './modules/PricingPage';
import { isQuotationWriteOutOfScope } from './modules/QuotationsPage';
import { OrderNumberInput } from './OrderNumberInput';
import { OptionInput, incotermPlaces } from './OptionInput';
import { CURRENCIES, CUSTOMER_PAYMENT_TERMS, INCOTERMS, INTERNAL_DELIVERY, PAYMENT_METHODS, UNITS, paymentMethodLabel, paymentTermPatch, seasonOptions, splitIncoterm, withCurrent } from '../runtime/tradeOptions';
import { businessDate, businessNow, businessToday } from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { orderLineSourceProblem } from '../../../../server/src/shared/mistOrderSource';
import { orderDueSummary } from '../../../../server/src/shared/mistWorkspacePure';
/** 客户档案的默认贸易术语带入新订单；档案里写了地点（如 FOB 上海）且订单未填地点时一并带入。 */
const customerIncoterm = (raw: string, place: string) => { const parts = splitIncoterm(raw); return { incoterm: parts.code || raw.trim(), ...(parts.code && parts.place.trim() && !place.trim() ? { deliveryPlace: parts.place.trim() } : {}) }; };
const INTERNAL_DELIVERY_VALUES = new Set(INTERNAL_DELIVERY.map(item => item.value));
const DISCRETE_GARMENT_UNITS = new Set(['件', '套', '条', '双']);
function requiresIntegerGarmentQty(type: 'garment' | 'fabric', unit: string | undefined): boolean {
  return type === 'garment' && DISCRETE_GARMENT_UNITS.has((unit || '').trim());
}
function hasMoreThan2Decimals(value: number): boolean {
  if (!Number.isFinite(value)) return true;
  const s = String(value);
  const m = /^[+-]?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) return true;
  const intPart = m[1] || '';
  const fracPart = m[2] ?? m[3] ?? '';
  const exp = m[4] ? Number(m[4]) : 0;
  if (!Number.isSafeInteger(exp)) return true;
  const digits = `${intPart}${fracPart}`;
  const trimmed = digits.replace(/0+$/, '');
  if (!trimmed) return false;
  const removedRight = digits.length - trimmed.length;
  return Math.max(0, fracPart.length - removedRight - exp) > 2;
}
/** 切回外贸出口时仅恢复贸易术语与地点，绝不覆盖用户已填的付款条款/方式/比例。 */
function restoreCustomerExportIncoterm(
  value: OrderGovernanceInput,
  selected: { incoterm?: string } | undefined,
): OrderGovernanceInput {
  if (value.kind !== 'external') return value;
  const current = value.incoterm.trim();
  if (current && !INTERNAL_DELIVERY_VALUES.has(current)) return value;
  const cleared = { ...value, incoterm: '', deliveryPlace: '' };
  return selected?.incoterm ? { ...cleared, ...customerIncoterm(selected.incoterm, '') } : cleared;
}
/** 将客户档案默认贸易与付款条款带入外部订单合同（仅填充当前留空项，不覆盖用户已填内容；国内贸易跳过出口术语）。 */
function applyCustomerContractDefaults(
  value: OrderGovernanceInput,
  selected: { terms?: string; incoterm?: string } | undefined,
  tradeScope: 'export' | 'domestic' = 'export',
): OrderGovernanceInput {
  if (!selected || value.kind !== 'external') return value;
  return {
    ...value,
    ...(!value.paymentNote.trim() && selected.terms ? paymentTermPatch(selected.terms) : {}),
    ...(tradeScope !== 'domestic' && !value.incoterm.trim() && selected.incoterm ? customerIncoterm(selected.incoterm, value.deliveryPlace) : {}),
  };
}
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** T9 订单创建：保留 Mist 分步表单与吸附操作栏。 */
import React from 'react';
import { View } from '../../../../types';
import {useEditorStepFocus} from '../runtime/editorFocus';
import { ArrowLeft, ArrowRight, Plus, Trash2 } from 'lucide-react';
import { FormFooter, BackLink, Banner, Button, Card, Field, FormGrid, FormSection, IconButton, KeyValue, MistPage, PageHeader, Select, TextArea, TextInput, UploadZone, VerticalSteps, useToast } from '../../../../components/mist';
import type { MistOrderInput } from '../../../../server/src/shared/mistWorkspace';
import { useNav } from '../nav';
import {MistPresentedErrorContext,usePendingRecoveryClaim} from '../runtime/errorPresentation';
import {relationHoldReason} from '../../../../server/src/shared/mistRelationHold';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { defaultMemberId, memberSelectOptions, workspaceMembers } from '../runtime/members';
import { fmt } from '../data';
import { formatOrderQuantity, orderAmounts } from './orderAmounts';
import { createOrderGovernance, type OrderGovernanceInput } from '../../../../server/src/shared/mistOrderGovernance';
import { toleranceText } from '../../../../server/src/shared/mistOrderClosure';
import { breakdownFromSource, breakdownSummary, breakdownTotal, normalizeOrderBreakdown, type OrderLineBreakdown } from '../../../../server/src/shared/mistOrderBreakdown';
import { OrderBreakdownEditor } from './OrderBreakdownEditor';
import { FileName } from '../runtime/files';
import { ConfirmationEmailPicker, confirmationEmailLabel } from './ConfirmationEmailPicker';
import { GarmentFulfillmentFields, garmentFulfillmentLabel, cmtIncludedLabel } from './GarmentFulfillmentFields';
import { InternalSupplyFields } from './InternalSupplyFields';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const draftSnapshot = (
  form: { type: string; tradeScope: string; customerId: string; season: string; currency: string; due: string; orderDate: string; ownerId: string },
  contract: OrderGovernanceInput,
  lines: LineDraft[],
) => JSON.stringify({
  form,
  contract,
  lines: lines.map(({ key: _key, seed: _seed, ...line }) => line),
});
const STEPS = [{ id: 'basic', label: '基本信息' }, { id: 'items', label: '产品条目' }, { id: 'plan', label: '交期与负责' }, { id: 'amounts', label: '核对金额' }, { id: 'review', label: '确认提交' }];
type LineOrigin = { sourceProductId?: string; sourceDevId?: string; sourceVersionId?: string };
type LineDraft = MistOrderInput['lines'][number] & { key: string; origin?: LineOrigin; seed?: OrderLineBreakdown };
type DraftSource = { kind: 'version' | 'product'; label: string; detail: string; customerId?: string; line: LineDraft };
const blankContract = () => createOrderGovernance({ id: () => '', now: '', actorName: '' }).contract;
const newLine = (type: 'garment' | 'fabric'): LineDraft => ({ key: crypto.randomUUID(), name: '', style: '', img: type === 'garment' ? 'coat' : 'clay', qty: 1, unit: type === 'garment' ? '件' : '米', price: 0 });
export function OrderCreatePage() {
  useInterfaceLanguage();
  const presentedError=React.useContext(MistPresentedErrorContext);
  const { go, route } = useNav(), toast = useToast(), workspace=useMistWorkspace();
  const { state, loading, error, run, saving, pending, pendingCreate, recover, uploadFile, downloadFile }=workspace;
  const hasPending = Boolean(pending || pendingCreate);
  usePendingRecoveryClaim(!!pending);
  const session = useOptionalMistSession(),members=workspaceMembers(workspace.workspace,state,session?.user),viewerOwner=defaultMemberId(members,session?.user?.id);
  const canWrite = session ? session.hasPermission('orders:write') : true;
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadEmails = !session || typeof session.hasPermission !== 'function' || session.hasPermission('emails:read');
  const hiddenOrderFileNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskOrderFileName = React.useCallback(
    (raw: string) => (raw && hiddenOrderFileNames.length ? replaceHiddenCounterpartyNames(raw, hiddenOrderFileNames) : raw),
    [hiddenOrderFileNames],
  );
  const canChangeOwner = !session || !!session.localMode || session.hasPermission('relations:admin');
  const access = workspace.workspace?.access;
  const manageableCustomers = access?.manageableCustomerIds;
  const meUserId = session?.user?.id || '';
  const scope=`${workspace.workspace?.id||''}:${workspace.workspace?.ownerId||''}:${session?.sessionKey||''}:${session?.user?.id||''}`;
  const renderedRevision = validRevision(workspace.workspace?.revision);
  const activeScope=React.useRef(scope);
  const renderedRevisionRef=React.useRef<number|undefined>(renderedRevision);
  const prevScopeRef=React.useRef(scope);
  const epochRef=React.useRef(0);
  const ackRevisionRef=React.useRef<number|undefined>(undefined);
  const consumedRevisionRef=React.useRef<number|undefined>(undefined);
  const lockedRevisionRef=React.useRef<number|undefined>(undefined);
  const selfUploadStepsRef=React.useRef(0);
  const wasDirtyRef=React.useRef(false);
  const routeVersionId = route.versionId || '';
  const routeId = route.id || '';
  const routeCustomerId = route.customerId || '';
  const resetKey = `${scope}|${routeVersionId}|${routeId}|${routeCustomerId}`;
  const prevResetKeyRef=React.useRef(resetKey);
  const alive=React.useRef(true);React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const locked=React.useRef(false);
  const initialType: 'garment' | 'fabric' = route.section === 'fabric' ? 'fabric' : 'garment';
  const source=React.useMemo<DraftSource|null>(()=>{
    if(!state)return null;
    const unit=initialType==='garment'?'件':'米';
    if(route.versionId){const version=state.versions.find(row=>row.id===route.versionId),dev=version&&state.devs.find(row=>row.id===version.devId);if(!version||!dev)return null;const factoryLabel=!canReadSuppliers?(version.factory&&version.factory!=='已隐藏'?uiText('已隐藏'):''):(version.factory||'工厂未填');return{kind:'version',label:`开发版本 ${dev.code} · ${version.label}`,detail:[dev.name,dev.style,factoryLabel].filter(Boolean).join(' · '),customerId:dev.customerId||undefined,line:{key:'source',name:dev.name,style:dev.style,img:version.img||dev.img,qty:1,unit,price:0,origin:{sourceDevId:dev.id,sourceVersionId:version.id},seed:breakdownFromSource(initialType,{sizes:version.size,colors:version.sampleColor,width:version.fabricRequirements?.widthValue,weight:version.fabricRequirements?.weightValue,composition:version.fabricRequirements?.composition})}};}
    if(route.id?.startsWith('product:')){const market=(state as typeof state&{market?:{products:Array<{id:string;sku:string;name:string;specification:string;unit:string;sourceDevId:string;sourceVersionId:string;color?:string;composition?:string}>}}).market,product=market?.products.find(row=>row.id===route.id!.slice(8));if(!product)return null;return{kind:'product',label:`数字档案 ${product.sku}`,detail:product.name,line:{key:'source',name:product.name,style:product.sku,img:initialType==='garment'?'coat':'clay',qty:1,unit:product.unit||unit,price:0,origin:{sourceProductId:product.id,...(product.sourceDevId?{sourceDevId:product.sourceDevId}:{}),...(product.sourceVersionId?{sourceVersionId:product.sourceVersionId}:{})},seed:breakdownFromSource(initialType,{colors:product.color,composition:product.composition})}};}
    return null;
  },[!!state,route.versionId,route.id,initialType,canReadSuppliers,interfaceLocale()]);
  const sourceMissing=!!state&&(!!route.versionId||!!route.id?.startsWith('product:'))&&!source;
  const [step, setStep] = React.useState('basic'), [done, setDone] = React.useState<Record<string, boolean>>({});
  const stepRef=useEditorStepFocus(step);
  const [form, setForm] = React.useState(() => ({ type: initialType as 'garment' | 'fabric', tradeScope: 'export' as 'export' | 'domestic', customerId: route.customerId ?? '', season: '', currency: 'USD', due: '', orderDate: businessToday(), ownerId: '' }));
  const [contract,setContract]=React.useState<OrderGovernanceInput>(()=>createOrderGovernance({id:()=>'',now:'',actorName:''}).contract);
  const [lines, setLines] = React.useState<LineDraft[]>([newLine(initialType)]);
  const [working, setWorking] = React.useState(false), [failure, setFailure] = React.useState(''), [dirty, setDirty] = React.useState(false);
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(() => draftSnapshot(form, contract, lines));
  const currentSnapshot = React.useMemo(() => draftSnapshot(form, contract, lines), [form, contract, lines]);
  const draftDirty = canWrite && dirty && (initialSnapshot === null || currentSnapshot !== initialSnapshot);
  const effectiveDirty = !hasPending && draftDirty;
  const unsaved = useUnsavedGuard({ dirty: effectiveDirty });
  const resolveLiveRevision = (rev: number | undefined): number | undefined => {
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && rev !== undefined && rev > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = rev !== undefined && ack !== undefined ? Math.max(rev, ack) : (ack ?? rev);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };
  const resolveLockedRevision = (lockedRev: number | undefined): number | undefined => {
    if (lockedRev === undefined) return undefined;
    const consumed = consumedRevisionRef.current;
    if (consumed !== undefined && lockedRev <= consumed) return undefined;
    return lockedRev;
  };
  const recordCommitted = (usedRevision: number | undefined, receipt: unknown) => {
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      if (consumedRevisionRef.current !== undefined) {
        if (nextRev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
        else return;
      }
      const live = renderedRevisionRef.current;
      const effective = Math.max(nextRev, live ?? 0, ackRevisionRef.current ?? 0);
      ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) ackRevisionRef.current = undefined;
    }
  };
  const lockOnFirstEdit = () => {
    if (!wasDirtyRef.current) {
      wasDirtyRef.current = true;
      lockedRevisionRef.current = resolveLiveRevision(renderedRevisionRef.current);
    }
  };
  const editForm: typeof setForm = update => { lockOnFirstEdit(); setForm(update); setDirty(true); setFailure(''); };
  const editContract: typeof setContract = update => { lockOnFirstEdit(); setContract(update); setDirty(true); setFailure(''); };
  const editLines: typeof setLines = update => { lockOnFirstEdit(); setLines(update); setDirty(true); setFailure(''); };
  const busy=working||loading||saving||hasPending||!canWrite;
  const index = STEPS.findIndex(item => item.id === step);
  const collabCustomerIds = React.useMemo(() => {
    if (!Array.isArray(manageableCustomers)) return null;
    const ids = new Set<string>(manageableCustomers);
    if (!state) return ids;
    const devIds = new Set<string>();
    const inTeamViews = (k: string, recId?: string) =>
      Boolean(recId && Object.values(access?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === k && r.id === recId)));
    for (const o of state.crm?.opportunities ?? []) {
      if ((Boolean(meUserId) && o.ownerId === meUserId) || inTeamViews('opportunity', o.id)) {
        if (o.customerId) ids.add(o.customerId);
        for (const did of o.devIds ?? []) devIds.add(did);
      }
    }
    for (const d of state.devs ?? []) {
      if ((Boolean(meUserId) && d.ownerId === meUserId) || inTeamViews('development', d.id) || devIds.has(d.id)) {
        devIds.add(d.id);
        if (d.customerId) ids.add(d.customerId);
      }
    }
    for (const ord of state.orders ?? []) {
      if ((!ord.governance || ord.governance.status === 'approved') && ord.customerId && isOrderWritableInScope(ord, state, access, meUserId)) {
        ids.add(ord.customerId);
      }
    }
    for (const qt of state.market?.quotations ?? []) {
      if (qt.approval?.status === 'approved' && qt.customerId && !isQuotationWriteOutOfScope(qt, state, access, meUserId)) {
        ids.add(qt.customerId);
      }
    }
    return ids;
  }, [manageableCustomers, access, state, meUserId]);
  const customer = state?.customers.find(item => item.id === form.customerId);
  const rawSelectableCustomers = activeCustomers(state, form.customerId).filter(item => item.id === form.customerId || !collabCustomerIds || collabCustomerIds.has(item.id));
  const selectableCustomers = canReadCustomers ? rawSelectableCustomers : rawSelectableCustomers.filter(item => item.id === form.customerId);
  const customerSelectOptions = [
    ...selectableCustomers.map(item => ({ value: item.id, label: canReadCustomers ? item.name : uiText('已隐藏'), preserveLabel: true })),
    ...(!canReadCustomers && form.customerId && !selectableCustomers.some(item => item.id === form.customerId)
      ? [{ value: form.customerId, label: uiText('已隐藏'), preserveLabel: true }]
      : []),
  ];
  const customerOutOfScope = contract.kind === 'external' && Boolean(form.customerId && collabCustomerIds && !collabCustomerIds.has(form.customerId));
  const customerArchived = contract.kind === 'external' && Boolean(state && form.customerId && (state.market?.relations || []).some(r => r.customerId === form.customerId && r.status === 'archived'));
  const customerFrozen=contract.kind==='external'&&!!state&&!!relationHoldReason(state,{customerId:form.customerId},!canReadCustomers);
  const amounts = orderAmounts(lines);
  const quickSeasons = React.useMemo(() => {
    const year = Number(businessDate(businessNow()).slice(0, 4));
    return [0, 1].flatMap(offset => {
      const yy = String((year + offset) % 100).padStart(2, '0');
      return [`S${yy}`, `F${yy}`];
    });
  }, []);
  const dirtyRef = React.useRef(draftDirty);
  React.useLayoutEffect(() => {
    const scopeChanged = prevScopeRef.current !== scope;
    const resetChanged = prevResetKeyRef.current !== resetKey;
    prevScopeRef.current = scope;
    prevResetKeyRef.current = resetKey;
    activeScope.current = scope;
    renderedRevisionRef.current = renderedRevision;
    if (scopeChanged) {
      epochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      lockedRevisionRef.current = undefined;
      selfUploadStepsRef.current = 0;
      wasDirtyRef.current = false;
      dirtyRef.current = false;
      return;
    }
    if (resetChanged) {
      lockedRevisionRef.current = undefined;
      selfUploadStepsRef.current = 0;
      wasDirtyRef.current = false;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    dirtyRef.current = draftDirty;
    if (!draftDirty) {
      wasDirtyRef.current = false;
      lockedRevisionRef.current = undefined;
      selfUploadStepsRef.current = 0;
    } else if (!wasDirtyRef.current) {
      wasDirtyRef.current = true;
      lockedRevisionRef.current = resolveLiveRevision(renderedRevision);
      selfUploadStepsRef.current = 0;
    }
  }, [scope, renderedRevision, resetKey, draftDirty]);
  const hydratedForScopeRef = React.useRef('');
  React.useEffect(()=>{
    locked.current=false;setWorking(false);setFailure('');setDone({});setStep('basic');setDirty(false);dirtyRef.current=false;wasDirtyRef.current=false;lockedRevisionRef.current=undefined;selfUploadStepsRef.current=0;
    const initialCustomerId=routeCustomerId||source?.customerId||'';
    const initialCustomer=state?.customers.find(item=>item.id===initialCustomerId);
    const nextForm={type:initialType,tradeScope:'export' as const,customerId:initialCustomerId,season:'',currency:initialCustomer?.currency||'USD',due:'',orderDate:businessToday(),ownerId:viewerOwner};
    const nextLines=[source?{...source.line,key:crypto.randomUUID()}:newLine(initialType)];
    const nextContract=applyCustomerContractDefaults(createOrderGovernance({id:()=>'',now:'',actorName:''}).contract,initialCustomer);
    setForm(nextForm);
    setLines(nextLines);
    setContract(nextContract);
    setInitialSnapshot(draftSnapshot(nextForm,nextContract,nextLines));
    hydratedForScopeRef.current=state?resetKey:'';
  },[scope,routeVersionId,routeId,routeCustomerId]);
  React.useEffect(()=>{
    if(!state||dirtyRef.current||hydratedForScopeRef.current===resetKey)return;
    hydratedForScopeRef.current=resetKey;
    const initialCustomerId=routeCustomerId||source?.customerId||'';
    const initialCustomer=state.customers.find(item=>item.id===initialCustomerId);
    const nextForm={...form,customerId:form.customerId||initialCustomerId,currency:initialCustomer?.currency||form.currency,ownerId:form.ownerId||viewerOwner};
    const nextLines=source?[{...source.line,key:crypto.randomUUID()}]:lines;
    const nextContract=initialCustomer?applyCustomerContractDefaults(contract,initialCustomer,form.tradeScope):contract;
    setForm(previous=>({...previous,customerId:previous.customerId||initialCustomerId,currency:initialCustomer?.currency||previous.currency,ownerId:previous.ownerId||viewerOwner}));
    if(source)setLines(nextLines);
    if(initialCustomer)setContract(previous=>applyCustomerContractDefaults(previous,initialCustomer,form.tradeScope));
    setInitialSnapshot(draftSnapshot(nextForm,nextContract,nextLines));
  },[state,resetKey]);
  React.useEffect(() => {
    if (state && !form.ownerId && viewerOwner) {
      const nextForm = { ...form, ownerId: viewerOwner };
      setForm(previous => ({ ...previous, ownerId: viewerOwner }));
      if (!dirtyRef.current) setInitialSnapshot(draftSnapshot(nextForm, contract, lines));
    }
  }, [viewerOwner, !!state]);
  const lineOriginProblem = (line: LineDraft): string | null => {
    if (!line.origin || !state) return null;
    return orderLineSourceProblem(
      { ...state, devs: state.devs || [], versions: state.versions || [] },
      { type: form.type, customerId: form.customerId, internal: contract.kind === 'internal' },
      line.origin,
      line.name.trim() || line.style.trim() || '未命名',
    );
  };
  const validation = (section: string) => {
    if (!canWrite) return '当前账号没有订单写权限';
    if (customerOutOfScope) return '所选客户不在当前可维护范围内';
    if (customerArchived) return '客户已停用，请先恢复关系档案后再新建订单';
    if(customerFrozen)return '客户往来已冻结';
    if (section === 'basic' && ((contract.kind==='external'&&!customer) || !form.season.trim() || !form.currency)) return '请选择客户，并填写季节与币种。';
    if (section === 'basic' && contract.kind==='external' && form.tradeScope==='domestic' && form.currency!=='CNY') return '纯内销订单币种须为人民币（CNY）';
    if (section === 'basic' && contract.internalSupply && !members.some(member => member.id === contract.internalSupply?.receiverId)) return '请选择成衣接收负责人';
    if (section === 'items') for (const [lineIndex, line] of lines.entries()) { if (!line.breakdown) continue; try { normalizeOrderBreakdown(form.type, line.breakdown, `条目 ${lineIndex + 1}：`); } catch (problem) { return problem instanceof Error ? problem.message : '分色分码填写有误'; } }
    if (section === 'items' && (!lines.length || lines.some(line => !line.name.trim() || !line.style.trim() || !line.unit.trim() || !Number.isFinite(line.qty) || line.qty <= 0 || !Number.isFinite(line.price) || line.price < 0))) return '每个条目须填写品名、款号、正数数量、单位及有效单价。';
    if (section === 'items' && source && (form.customerId !== source.customerId || form.type !== initialType || contract.kind === 'internal')) {
      for (const line of lines) { const originErr = lineOriginProblem(line); if (originErr) return originErr; }
    }
    if (section === 'items' && lines.some(line => requiresIntegerGarmentQty(form.type, line.unit) && !Number.isInteger(line.qty))) return '成衣订单数量须为整数';
    if (section === 'items' && lines.some(line => line.due?.trim() && !isCalendarDay(line.due.trim()))) return '条目交期格式无效';
    if (section === 'items' && lines.some(line => line.note !== undefined && line.note.trim().length > 300)) return '条目备注最多 300 字';
    if (section === 'items' && amounts.error) return amounts.error;
    if (section === 'plan' && (!form.due || !form.ownerId)) return '请填写交期和负责人。';
    if (section === 'plan' && !isCalendarDay(form.due.trim())) return '交期格式无效';
    if (section === 'plan' && form.orderDate.trim() && !isCalendarDay(form.orderDate.trim())) return '下单日期格式无效';
    if (section === 'plan' && !canChangeOwner && viewerOwner && form.ownerId !== viewerOwner) return '当前账号无权将订单负责人指定为其他成员';
    if (section === 'plan' && form.orderDate.trim() && form.due.trim() < form.orderDate.trim()) return '交期不得早于下单日期';
    if (section === 'plan' && contract.kind === 'external' && contract.depositPercent !== null && contract.depositPercent !== undefined && (!Number.isFinite(contract.depositPercent) || contract.depositPercent < 0 || contract.depositPercent > 100)) return '定金比例须在 0–100 之间';
    if (section === 'plan' && contract.kind === 'external' && contract.paymentMethod === 'TT' && (contract.preShipmentPercent === undefined || contract.preShipmentPercent === null || !Number.isFinite(contract.preShipmentPercent))) return '请填写出运前累计收款比例（无需预收填 0）';
    if (section === 'plan' && contract.kind === 'external' && contract.paymentMethod === 'TT' && contract.preShipmentPercent !== null && contract.preShipmentPercent !== undefined) {
      if (contract.preShipmentPercent < 0 || contract.preShipmentPercent > 100) return '出运前累计收款比例须在 0–100 之间';
      if (hasMoreThan2Decimals(contract.preShipmentPercent)) return '出运前累计收款比例最多支持 2 位小数';
      if (contract.depositPercent !== null && contract.depositPercent !== undefined && Number.isFinite(contract.depositPercent) && contract.preShipmentPercent < contract.depositPercent) return '出运前累计收款比例不得低于定金比例';
    }
    if (section === 'plan' && contract.overPercent !== null && contract.overPercent !== undefined && (!Number.isFinite(contract.overPercent) || contract.overPercent < 0 || contract.overPercent > 10)) return '溢装上限须在 0–10 之间';
    if (section === 'plan' && contract.shortPercent !== null && contract.shortPercent !== undefined && (!Number.isFinite(contract.shortPercent) || contract.shortPercent < 0 || contract.shortPercent > 10)) return '短装下限须在 0–10 之间';
    if (section === 'plan' && form.type === 'garment' && contract.quantityBasis && !contract.quantityBasisNote?.trim()) return '请填写数量依据';
    return '';
  };
  const totalLabel = amounts.total === null ? '—' : fmt(amounts.total, 2);
  const enterStep = (nextStep: string) => {
    if (nextStep === 'plan' && !form.due.trim()) {
      const earliestLineDue = lines.map(line => (line.due ?? '').trim()).filter(Boolean).sort()[0];
      if (earliestLineDue) setForm(previous => (previous.due.trim() ? previous : { ...previous, due: earliestLineDue }));
    }
    setStep(nextStep);
  };
  const next = () => { const message = validation(step); if (message) { setFailure(message); return; } setFailure(''); setDone(previous => ({ ...previous, [step]: true })); enterStep(STEPS[index + 1].id); };
  const submit = async () => {
    if (busy||locked.current) return;
    const message = ['basic', 'items', 'plan'].map(validation).find(Boolean);
    if (message) { setFailure(message); return; }
    const bound=scope,boundEpoch=epochRef.current;
    const readCurrentLiveRevision = () => {
      const g = validRevision(workspace.getLiveRevision?.());
      const p = renderedRevisionRef.current;
      return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
    };
    const liveFromWorkspace = readCurrentLiveRevision();
    const liveRev = resolveLiveRevision(liveFromWorkspace);
    const baseLocked = resolveLockedRevision(lockedRevisionRef.current);
    const usedRevision = (dirtyRef.current && wasDirtyRef.current)
      ? (baseLocked !== undefined && selfUploadStepsRef.current > 0 && liveRev === baseLocked + selfUploadStepsRef.current ? liveRev : baseLocked)
      : liveRev;
    locked.current=true;setWorking(true); setFailure('');
    try {
      // BB-ORD-2：来源随条目在同一条 order.create 命令中写入并由服务端校验，不再二次补写
      const { tradeScope, orderDate, ...orderForm } = form;
      const command = { type: 'order.create' as const, payload: { ...orderForm, ...(orderDate.trim() ? { orderDate: orderDate.trim() } : {}), ...(contract.kind==='external'&&tradeScope==='domestic'?{tradeScope:'domestic' as const}:{}), governance:contract, lines: lines.map(({ key, origin, seed, nameEn, due, note, ...line }) => ({ ...line, ...(contract.kind==='external'&&tradeScope!=='domestic'&&nameEn?.trim()?{nameEn:nameEn.trim()}:{}), ...(due?.trim()?{due:due.trim()}:{}), ...(note?.trim()?{note:note.trim()}:{}), ...(origin||{}) })) } };
      const receipt = usedRevision === undefined ? await run(command) : await run(command, { expectedRevision: usedRevision });
      if (alive.current && activeScope.current === bound && epochRef.current === boundEpoch) {
        recordCommitted(usedRevision, receipt);
      }
      const id = receipt.result.orderId ?? receipt.result.id;
      if (!id) throw new Error('订单已提交，但回执缺少编号。请返回列表核对，勿重复创建。');
      if(alive.current&&activeScope.current===bound&&epochRef.current===boundEpoch){unsaved.release();setDirty(false);wasDirtyRef.current=false;lockedRevisionRef.current=undefined;selfUploadStepsRef.current=0;toast('订单草稿已创建，待主单审批'); go('orders/detail', id,{customerId:form.customerId,section:form.type});}
    } catch (problem) {
      if(alive.current&&activeScope.current===bound&&epochRef.current===boundEpoch){
        const errObj = problem as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          selfUploadStepsRef.current = 0;
          consumedRevisionRef.current = undefined;
          const refreshed = resolveLiveRevision(readCurrentLiveRevision()) ?? readCurrentLiveRevision();
          if (refreshed !== undefined) lockedRevisionRef.current = refreshed;
        }
        setFailure(problem instanceof Error ? problem.message : '订单未能创建，请重试');
      }
    } finally { if(alive.current&&activeScope.current===bound&&epochRef.current===boundEpoch){locked.current=false;setWorking(false);} }
  };
  const resolve=async()=>{if(working||saving||locked.current)return;const original=pending,bound=scope,boundEpoch=epochRef.current;locked.current=true;setWorking(true);try{const receipt=await recover();if(alive.current&&activeScope.current===bound&&epochRef.current===boundEpoch&&receipt){recordCommitted(validRevision(original?.expectedRevision),receipt);if(original?.kind==='upload'){selfUploadStepsRef.current+=1;const fileId=receipt.result.fileId??receipt.result.id;if(fileId)editContract(value=>({...value,confirmationFileIds:[...new Set([...value.confirmationFileIds,fileId])]}));setFailure('');}else{const id=receipt.result.orderId??receipt.result.id;if(id&&original?.command?.type==='order.create'){unsaved.release();setDirty(false);wasDirtyRef.current=false;lockedRevisionRef.current=undefined;selfUploadStepsRef.current=0;go('orders/detail',id,{customerId:form.customerId,section:form.type});}}}}catch(error){if(alive.current&&activeScope.current===bound&&epochRef.current===boundEpoch)setFailure(error instanceof Error?error.message:'原请求核对失败');}finally{if(epochRef.current===boundEpoch){locked.current=false;if(alive.current&&activeScope.current===bound)setWorking(false);}}};
  const uploadContract=async(files:File[])=>{if(busy||locked.current)return;lockOnFirstEdit();const bound=scope,boundEpoch=epochRef.current;locked.current=true;setWorking(true);setFailure('');try{for(const file of files){const stored=await uploadFile(file);if(alive.current&&activeScope.current===bound&&epochRef.current===boundEpoch){selfUploadStepsRef.current+=1;editContract(value=>({...value,confirmationFileIds:[...new Set([...value.confirmationFileIds,stored.id])]}));}}}catch(error){if(alive.current&&activeScope.current===bound&&epochRef.current===boundEpoch)setFailure(error instanceof Error?error.message:'合同依据上传未完成');}finally{if(epochRef.current===boundEpoch){locked.current=false;if(alive.current&&activeScope.current===bound)setWorking(false);}}};
  const setLine = (key: string, patch: Partial<LineDraft>) => editLines(items => items.map(item => item.key === key ? { ...item, ...patch } : item));
  const goBackToOrders = () => { if (working || saving || locked.current) return; unsaved.guard(() => go('orders',undefined,{customerId:route.customerId||undefined,section:form.type})); };
  return <MistPage>
    <BackLink onClick={goBackToOrders} onTopbarBack={goBackToOrders}>{uiText("订单管理")}</BackLink><PageHeader eyebrow={uiText("订单履约 · 订单")} title={uiText("新建订单")} />
    {source&&<Banner variant="status" tone="accent" title={ui`来源：${source.label}`} actions={<Button variant="quiet" disabled={working || saving} onClick={()=>unsaved.guard(()=>go('orders/new',undefined,{customerId:route.customerId,section:form.type}))}>{uiText("改为手工新建")}</Button>}>{source.detail}</Banner>}
    {sourceMissing&&<Banner variant="notice" tone="warn" title={uiText("来源记录不可用")}>{uiText("指定的开发版本或数字档案不在本公司，已按手工新建处理。")}</Banner>}
    {!canWrite&&<Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("当前账号没有订单写权限。")}</Banner>}
    {customerOutOfScope&&<Banner variant="notice" tone="bad" title={uiText("所选客户不在当前可维护范围内")}/>}
    {customerArchived&&<Banner variant="notice" tone="bad" title={uiText("客户已停用，不能新建订单")}/>}
    {customerFrozen&&<Banner variant="notice" tone="bad" title={uiText("客户往来已冻结")}/>}
    {pending&&!saving&&<Banner variant="notice" tone="warn" title={uiText("上一次操作结果待核对")} actions={<Button disabled={working||saving} onClick={()=>void resolve()}>{uiText("核对原操作结果")}</Button>}>{uiText("保留当前填写内容，先核对原请求。")}</Banner>}
    <div ref={stepRef} className="mist-wizard" role="group" aria-label={uiText(STEPS.find(item=>item.id===step)?.label||STEPS[0].label)} tabIndex={-1}><div data-ai-guide="order-create.steps" data-ai-guide-label={uiText("新建订单步骤")}><VerticalSteps current={step} onSelect={id => { if (!busy && (done[id] || id === step)) { enterStep(id); setFailure(''); } }} steps={STEPS.map(item => ({ ...item, done: done[item.id] }))} /></div>
      <Card>
        <fieldset disabled={busy} style={{border:0,padding:0,margin:0,minWidth:0}}>
        {step === 'basic' && <FormSection title={uiText("基本信息")}><FormGrid><Field label={uiText("订单用途")}><Select value={contract.kind} onChange={event=>{const kind=event.target.value as OrderGovernanceInput['kind'];if(kind==='internal')editForm(f=>({...f,tradeScope:'export'}));editContract(value=>{const {internalSupply:_old,...rest}=value;return {...rest,kind,...(kind==='internal'?{paymentMethod:'OTHER' as const,depositPercent:0,preShipmentPercent:0,paymentNote:'',incoterm:'内部交接',deliveryPlace:''}:value.kind==='internal'?{paymentMethod:'TT' as const,depositPercent:null,preShipmentPercent:null,paymentNote:'',incoterm:'',deliveryPlace:''}:{})};});}} options={[{value:'external',label:'外部客户订单'},{value:'internal',label:'内部用途订单'}]}/></Field>
          {contract.kind==='external'&&<Field label={uiText("贸易类型")}><Select aria-label={uiText("贸易类型")} data-ai-guide="order-create.trade-scope" data-ai-guide-label={uiText("贸易类型")} value={form.tradeScope} onChange={event=>{const next=event.target.value as 'export'|'domestic';editForm(value=>({...value,tradeScope:next,currency:next==='domestic'?'CNY':(customer?.currency||value.currency)}));if(next==='domestic')editContract(value=>({...value,incoterm:'',deliveryPlace:''}));else editContract(value=>restoreCustomerExportIncoterm(value,customer));}} options={[{value:'export',label:'外贸出口'},{value:'domestic',label:'国内贸易（内销）'}]}/></Field>}
          <Field label={uiText("订单类型")}><Select value={form.type} onChange={event => { const type = event.target.value as 'garment' | 'fabric'; editForm(value => ({ ...value, type })); if(type!=='fabric')editContract(value=>{const {internalSupply:_old,...rest}=value;return rest;}); editLines(items => items.map(item => {const {fulfillmentMode:_mode,cmtIncludedItems:_items,breakdown:_bd,seed:_seed,...plain}=item;const base=type==='fabric'?plain:{...item,breakdown:undefined,seed:undefined};return !item.name.trim()&&!item.style.trim()&&item.qty===1&&item.price===0?{...base,unit:type==='garment'?'件':'米',img:type==='garment'?'coat' as const:'clay' as const}:base;})); }} options={[{ value: 'garment', label: '成衣订单' }, { value: 'fabric', label: '面料订单' }]} /></Field>
          <Field label={uiText("客户")} required={contract.kind==='external'}><Select data-ai-guide="order-create.customer" data-ai-guide-label={uiText("选择客户")} value={form.customerId} placeholder={uiText("选择客户")} onChange={event => { const selected = state?.customers.find(item => item.id === event.target.value); editForm(value => ({ ...value, customerId: event.target.value, currency: value.tradeScope === 'domestic' ? 'CNY' : (selected?.currency ?? value.currency) })); if (selected) editContract(value => applyCustomerContractDefaults(value, selected, form.tradeScope)); }} options={customerSelectOptions} />{state&&contract.kind==='external'&&!customerSelectOptions.length&&<Banner tone="warn" title={uiText('还没有可下单的客户')}>{session?.hasPermission('relations:write') && (!session.canAccessView || session.canAccessView(View.CRM)) ? <Button size="sm" onClick={() => unsaved.guard(() => go('crm'))}>{uiText('去建立客户')}</Button> : uiText('请业务负责人先建立客户档案')}</Banner>}</Field>
          <Field label={uiText("季节 / 批次")} required><OptionInput ariaLabel="季节 / 批次" customPlaceholder="如 S27 / F27 / SS27" options={seasonOptions(Number(businessDate(businessNow()).slice(0, 4)), state?.market?.seasons)} value={form.season} onChange={season => editForm(value => ({ ...value, season }))} /><div className="mist-row" style={{flexWrap:'wrap',gap:6,marginTop:6}} role="group" aria-label={uiText("常用季节快选")}>{quickSeasons.map(code => <Button key={code} size="sm" variant={form.season === code ? 'secondary' : 'quiet'} onClick={() => editForm(value => ({ ...value, season: code }))}>{code}</Button>)}</div></Field>
          <Field label={uiText("币种")} required hint={contract.kind==='external'&&form.tradeScope==='domestic'?uiText('纯内销固定人民币'):undefined}><Select aria-label={uiText("币种")} value={contract.kind==='external'&&form.tradeScope==='domestic'?'CNY':form.currency} disabled={contract.kind==='external'&&form.tradeScope==='domestic'} onChange={event => editForm(value => ({ ...value, currency: value.tradeScope === 'domestic' ? 'CNY' : event.target.value }))} options={withCurrent(withCurrent(CURRENCIES, customer?.currency), form.currency)} /></Field>
          {contract.kind==='external'?<Field label={uiText("PO / 合同号")}><TextInput value={contract.poNumber} onChange={event=>editContract(value=>({...value,poNumber:event.target.value}))}/></Field>:<InternalSupplyFields type={form.type} value={contract} members={members} onChange={editContract}/>}
          <Field label={uiText("下单日期")}><TextInput aria-label={uiText("下单日期")} type="date" value={form.orderDate} onChange={event=>editForm(value=>({...value,orderDate:event.target.value}))}/></Field>
        </FormGrid></FormSection>}
        {step === 'items' && <FormSection title={uiText("产品条目")}>
          {lines.map((line, itemIndex) => { const originIssue = lineOriginProblem(line); return <div key={line.key} className="mist-section"><div className="mist-row"><span className="mist-h2">{uiText("条目 ")}{uiText(itemIndex + 1)}</span><span className="mist-spacer" />{originIssue && <Button size="sm" variant="quiet" onClick={() => setLine(line.key, { origin: undefined })}>{uiText("解除来源关联")}</Button>}<IconButton icon={Trash2} label={ui`删除条目 ${itemIndex + 1}`} disabled={lines.length === 1} onClick={() => editLines(items => items.filter(item => item.key !== line.key))} /></div>{originIssue && <Banner tone="warn" title={uiText("条目来源冲突")}>{originIssue}</Banner>}<FormGrid>
            <Field label={uiText("品名")} required><TextInput name={`order-line-${itemIndex}-name`} data-ai-guide-label={ui`条目 ${itemIndex + 1} 品名`} value={line.name} onChange={event => setLine(line.key, { name: event.target.value })} /></Field><Field label={uiText("款号 / 品号")} required><TextInput name={`order-line-${itemIndex}-style`} data-ai-guide-label={ui`条目 ${itemIndex + 1} 款号 / 品号`} value={line.style} onChange={event => setLine(line.key, { style: event.target.value })} /></Field>{contract.kind==='external'&&form.tradeScope!=='domestic'&&<Field label={uiText("英文品名")}><TextInput name={`order-line-${itemIndex}-nameEn`} aria-label={uiText("英文品名")} data-ai-guide-label={ui`条目 ${itemIndex + 1} 英文品名`} maxLength={200} value={line.nameEn??''} onChange={event => setLine(line.key, { nameEn: event.target.value })} /></Field>}
            <Field label={uiText("数量")} required hint={uiText(line.breakdown ? (form.type === 'fabric' ? '由面料规格与分色合计' : '由分色分码合计') : undefined)}><OrderNumberInput name={`order-line-${itemIndex}-qty`} data-ai-guide-label={ui`条目 ${itemIndex + 1} 数量`} min={requiresIntegerGarmentQty(form.type, line.unit) ? '1' : '0.0001'} step={requiresIntegerGarmentQty(form.type, line.unit) ? '1' : '0.0001'} value={line.qty} disabled={!!line.breakdown} onValueChange={qty => setLine(line.key, { qty })} /></Field><Field label={uiText("单位")} required><OptionInput ariaLabel="单位" options={[...new Set([...(form.type === 'fabric' ? ['米', '码', '公斤', '卷', '匹'] : ['件', '套', '条', '双', '打']), ...(line.unit ? [line.unit] : [])])].map(v => ({ value: v, label: uiUnit(v) }))} value={line.unit} onChange={unit => setLine(line.key, { unit })} /></Field>
            <Field label={ui`单价 ${form.currency}`} required><OrderNumberInput name={`order-line-${itemIndex}-price`} data-ai-guide-label={ui`条目 ${itemIndex + 1} 单价`} min="0" step="0.01" value={line.price} onValueChange={price => setLine(line.key, { price })} /></Field>
            <Field label={uiText("条目交期")}><TextInput name={`order-line-${itemIndex}-due`} aria-label={uiText("条目交期")} data-ai-guide-label={ui`条目 ${itemIndex + 1} 条目交期`} type="date" value={line.due ?? ''} onChange={event => setLine(line.key, { due: event.target.value || undefined })} /></Field>
            <Field label={uiText("条目备注 / 客户行号")} full><TextInput name={`order-line-${itemIndex}-note`} aria-label={uiText("条目备注 / 客户行号")} data-ai-guide-label={ui`条目 ${itemIndex + 1} 条目备注`} maxLength={300} placeholder={uiText("选填，如客户行号或参考去向")} value={line.note ?? ''} onChange={event => setLine(line.key, { note: event.target.value })} /></Field>
          {form.type==='garment'&&<GarmentFulfillmentFields value={line} onChange={value=>setLine(line.key,value)}/>}</FormGrid><OrderBreakdownEditor type={form.type} unit={uiUnit(line.unit)} label={ui`条目 ${itemIndex + 1}`} lineIndex={itemIndex} value={line.breakdown} seed={line.seed} onChange={breakdown => setLine(line.key, breakdown ? { breakdown, qty: breakdownTotal(breakdown) } : { breakdown: undefined })} /></div>; })}<Button icon={Plus} data-ai-guide="order-create.add-line" data-ai-guide-label={uiText("添加产品条目")} onClick={() => editLines(items => [...items, newLine(form.type)])}>{uiText("添加条目")}</Button>
        </FormSection>}
        {step === 'plan' && <FormSection title={uiText("交期、合同与负责")}><FormGrid><Field label={uiText("交期")} required><TextInput type="date" value={form.due} onChange={event => editForm(value => ({ ...value, due: event.target.value }))} /></Field><Field label={uiText("负责人")} required><Select aria-label={uiText("负责人")} disabled={busy || !canChangeOwner} value={form.ownerId} placeholder={uiText("选择负责人")} onChange={event => editForm(value => ({ ...value, ownerId: event.target.value }))} options={memberSelectOptions(members)} /></Field>
          {contract.kind==='external'&&<><Field label={uiText("付款条款")} full><OptionInput ariaLabel="付款条款" multiline options={CUSTOMER_PAYMENT_TERMS} value={contract.paymentNote} onChange={note=>editContract(value=>({...value,...paymentTermPatch(note)}))}/></Field><Field label={uiText("付款方式")}><Select aria-label={uiText("付款方式")} value={contract.paymentMethod} onChange={event=>{const method=event.target.value as OrderGovernanceInput['paymentMethod'];editContract(value=>({...value,paymentMethod:method,...(method!=='TT'?{preShipmentPercent:null}:{})}));}} options={PAYMENT_METHODS}/></Field><Field label={uiText("定金比例（%）")}><TextInput aria-label={uiText("定金比例（%）")} type="number" min="0" max="100" value={contract.depositPercent??''} onChange={event=>editContract(value=>({...value,depositPercent:event.target.value===''?null:Number(event.target.value)}))}/></Field>
          {contract.paymentMethod==='TT'&&<Field label={uiText("出运前累计收款（%）")} required><TextInput aria-label={uiText("出运前累计收款（%）")} type="number" min="0" max="100" step="0.01" value={contract.preShipmentPercent??''} onChange={event=>editContract(value=>({...value,preShipmentPercent:event.target.value===''?null:Number(event.target.value)}))}/></Field>}
          </>}<Field label={uiText(contract.kind==='internal'?'交付方式':form.tradeScope==='domestic'?'国内交付方式':'贸易术语')}><OptionInput ariaLabel={contract.kind==='internal'?'交付方式':form.tradeScope==='domestic'?'国内交付方式':'贸易术语'} strict={contract.kind==='external'&&form.tradeScope!=='domestic'} options={contract.kind==='internal'||form.tradeScope==='domestic'?INTERNAL_DELIVERY:INCOTERMS} value={contract.incoterm} onChange={incoterm=>editContract(value=>({...value,incoterm}))}/></Field><Field label={uiText(contract.kind==='internal'?'交付地点':form.tradeScope==='domestic'?'交货地点':'指定地点 / 港口')}>{contract.kind==='external'&&form.tradeScope!=='domestic'&&incotermPlaces(contract.incoterm).length?<OptionInput ariaLabel="指定地点 / 港口" options={incotermPlaces(contract.incoterm)} value={contract.deliveryPlace} onChange={deliveryPlace=>editContract(value=>({...value,deliveryPlace}))}/>:<TextInput aria-label={uiText(contract.kind==='internal'?'交付地点':form.tradeScope==='domestic'?'交货地点':'指定地点 / 港口')} value={contract.deliveryPlace} onChange={event=>editContract(value=>({...value,deliveryPlace:event.target.value}))}/>}</Field>{form.type==='garment'&&<><Field label={uiText("数量口径")}><Select aria-label={uiText("数量口径")} value={contract.quantityBasis||''} placeholder={uiText("待核对")} onChange={e=>editContract(c=>({...c,quantityBasis:(e.target.value||undefined) as OrderGovernanceInput['quantityBasis']}))} options={[{value:'total',label:'按总量'},{value:'size',label:'按尺码'}]}/></Field>{contract.quantityBasis&&<Field label={uiText("数量依据")} required><TextInput aria-label={uiText("数量依据")} value={contract.quantityBasisNote||''} onChange={e=>editContract(c=>({...c,quantityBasisNote:e.target.value}))}/></Field>}</>}<Field label={uiText("溢装上限 %")}><TextInput aria-label={uiText("溢装上限 %")} type="number" min="0" max="10" step="0.1" placeholder={form.type === 'fabric' ? uiText('面料常用 3 或 5') : undefined} value={contract.overPercent??''} onChange={e=>editContract(value=>({...value,overPercent:e.target.value===''?null:Number(e.target.value)}))}/></Field><Field label={uiText("短装下限 %")}><TextInput aria-label={uiText("短装下限 %")} type="number" min="0" max="10" step="0.1" placeholder={form.type === 'fabric' ? uiText('面料常用 3 或 5') : undefined} value={contract.shortPercent??''} onChange={e=>editContract(value=>({...value,shortPercent:e.target.value===''?null:Number(e.target.value)}))}/></Field>{form.type==='fabric'&&contract.kind==='external'&&<div className="mist-row" style={{gridColumn:'1 / -1',flexWrap:'wrap',gap:8}} role="group" aria-label={uiText("面料溢短装快选")}>{([{label:'±3%',value:3},{label:'±5%',value:5},{label:'不溢装 0%',value:0}] as const).map(preset=><Button key={preset.label} size="sm" variant={contract.overPercent===preset.value&&contract.shortPercent===preset.value?'secondary':'quiet'} onClick={()=>editContract(value=>({...value,overPercent:preset.value,shortPercent:preset.value}))}>{uiText(preset.label)}</Button>)}</div>}{contract.kind==='internal'&&<Field label={uiText("交接约定")} full><TextArea aria-label={uiText("交接约定")} value={contract.paymentNote} onChange={event=>editContract(value=>({...value,paymentNote:event.target.value}))}/></Field>}
        </FormGrid><div className="mist-section"><UploadZone disabled={busy} title={uiText(contract.kind==='internal'?"上传内部申请 / 书面依据":"上传客户 PO / 书面确认依据")} onFiles={files=>{if(!busy)void uploadContract(files);}}/>{contract.confirmationFileIds.map(id=>{const file=state?.files.find(f=>f.id===id);return <div className="mist-row" key={id}>{file?<FileName file={file} formatName={maskOrderFileName} files={contract.confirmationFileIds.map(x=>state?.files.find(f=>f.id===x))}/>:<span>{uiText("已上传依据")}</span>}<span className="mist-spacer"/>{file&&<Button variant="quiet" onClick={()=>void downloadFile({...file,name:maskOrderFileName(file.name)}).catch(err => setFailure(err instanceof Error && err.message.trim() ? err.message : uiText('文件下载失败，请稍后重试')))}>{uiText("下载")}</Button>}<Button variant="quiet" onClick={()=>editContract(value=>({...value,confirmationFileIds:value.confirmationFileIds.filter(fileId=>fileId!==id)}))}>{uiText("移除")}</Button></div>;})}{contract.kind==='external'&&<div style={{marginTop:12}}><ConfirmationEmailPicker state={state} customerId={form.customerId} value={contract.confirmationEmailIds||[]} disabled={busy} onChange={ids=>editContract(value=>{const next={...value};if(ids.length)next.confirmationEmailIds=ids;else delete next.confirmationEmailIds;return next;})}/></div>}</div></FormSection>}
        {step === 'amounts' && <FormSection title={uiText("核对金额")}><KeyValue items={[...lines.map((line, lineIndex) => ({ label: `${line.style} · ${line.name}`, preserveLabel: true, value: line.breakdown ? <>{`${formatOrderQuantity(line.qty)} ${uiUnit(line.unit)} × ${fmt(line.price, 2)} = ${amounts.items[lineIndex].amount === null ? '—' : fmt(amounts.items[lineIndex].amount!, 2)} ${form.currency}`}<span className="mist-cell-sub" data-breakdown-summary>{breakdownSummary(line.breakdown, uiUnit(line.unit))}</span></> : `${formatOrderQuantity(line.qty)} ${uiUnit(line.unit)} × ${fmt(line.price, 2)} = ${amounts.items[lineIndex].amount === null ? '—' : fmt(amounts.items[lineIndex].amount!, 2)} ${form.currency}` })), contract.kind==='internal' ? { label: '内部预算', value: lines.some(line=>Number(line.price)>0) ? `${totalLabel} ${form.currency}` : uiText('未定价') } : { label: '订单总金额', value: `${totalLabel} ${form.currency}` }]} /></FormSection>}
        {step === 'review' && <FormSection title={uiText("确认提交")}><KeyValue items={[{ label: '订单类型', value: uiText(form.type === 'garment' ? '成衣订单' : '面料订单') }, ...(contract.kind==='external'?[{ label: '贸易类型', value: uiText(form.tradeScope === 'domestic' ? '国内贸易（内销）' : '外贸出口') }, { label:'客户',value:form.customerId?(canReadCustomers?(customer?customer.name:uiText('未选择')):uiText('已隐藏')):uiText('未选择')}]:[]), ...(form.orderDate.trim()?[{ label: '下单日期', value: form.orderDate.trim() }]:[]), { label: '季节 / 批次', value: form.season }, { label: '条目', value: ui`${lines.length} 个产品条目` },...(form.type==='garment'?lines.map(line=>({label:`${line.style || line.name} · ${uiText('履约模式')}`,preserveLabel:true,value:`${uiText(garmentFulfillmentLabel(line))} · ${uiText('CMT 包含：')}${uiText(cmtIncludedLabel(line))}`})):[]),...(contract.internalSupply?[{label:'成衣接收负责人',value:members.find(member=>member.id===contract.internalSupply?.receiverId)?.name||uiText('待选择')}]:[]),...lines.filter(line => line.breakdown).map(line => ({ label: `${line.style || line.name} · ${uiText(form.type === 'fabric' ? '面料规格与分色' : '分色分码')}`, preserveLabel: true, value: breakdownSummary(line.breakdown, uiUnit(line.unit)) })), ...lines.filter(line => line.due || line.note?.trim()).map(line => ({ label: `${line.style || line.name} · ${uiText('条目交期与备注')}`, preserveLabel: true, value: [line.due && `${uiText('交期')} ${line.due}`, line.note?.trim()].filter(Boolean).join(' · ') })), contract.kind==='internal' ? { label: '内部预算', value: lines.some(line=>Number(line.price)>0) ? `${totalLabel} ${form.currency}` : uiText('未定价') } : { label: '总金额', value: `${totalLabel} ${form.currency}` }, { label: '交期', value: orderDueSummary({ due: form.due }, lines) }, { label: '负责人', value: members.find(m => m.id === form.ownerId)?.name || '' },{label:'订单状态',value:uiText('草稿')},{label:contract.kind==='external'?'PO / 合同号':'内部用途',value:contract.kind==='external'?contract.poNumber||uiText('待补充'):contract.internalPurpose},{label:contract.kind==='internal'?'交接约定':'付款条件',value:contract.kind==='internal'?(contract.paymentNote||uiText('待补充')):`${uiText(paymentMethodLabel(contract.paymentMethod))} · ${contract.paymentNote||uiText('待补充')}`},...(contract.kind==='external'&&contract.paymentMethod==='TT'?[{label:'出运前累计收款',value:contract.preShipmentPercent==null?uiText('未确认'):contract.preShipmentPercent+'%'}]:[]),{label:'溢短装',value:uiText(toleranceText(contract))},...(form.type==='garment'?[{label:'数量口径',value:uiText(contract.quantityBasis==='size'?'按尺码':contract.quantityBasis==='total'?'按总量':'待核对')},{label:'数量依据',value:contract.quantityBasisNote||uiText('待核对')}]:[]),{label:'确认附件',value:ui`${contract.confirmationFileIds.length} 份`},...(contract.kind==='external'&&(contract.confirmationEmailIds?.length??0)>0?[{label:'确认邮件',value:(contract.confirmationEmailIds||[]).map(id=>confirmationEmailLabel(state,id,{canReadEmails,canReadCustomers,canReadSuppliers})).join(interfaceLocale() === 'en-US' ? '; ' : '；')}]:[])]} /></FormSection>}
        {(failure||error)&&(failure||error)!==presentedError&&<Banner variant="notice" tone="bad" title={uiText("订单尚未完成")}>{failure || error}</Banner>}
        <FormFooter><span className="mist-note">{uiText("第 ")}{uiText(index + 1)} / {STEPS.length}{uiText(" 步")}</span><span className="mist-spacer" />{index > 0 && <Button variant="quiet" icon={ArrowLeft} disabled={busy} title={busy ? uiText('正在处理，请稍候') : undefined} onClick={() => { setStep(STEPS[index - 1].id); setFailure(''); }}>{uiText("上一步")}</Button>}{index < STEPS.length - 1 ? <Button variant="primary" iconRight={ArrowRight} disabled={loading||customerFrozen||customerArchived} title={customerArchived ? uiText('客户已停用，不能新建订单') : customerFrozen ? uiText('客户往来已冻结') : loading ? uiText('正在读取数据') : undefined} onClick={next} data-ai-guide="order-create.next" data-ai-guide-label={uiText("下一步")}>{uiText("下一步")}</Button> : <Button variant="primary" disabled={customerFrozen||customerArchived} loading={busy} title={customerArchived ? uiText('客户已停用，不能新建订单') : customerFrozen ? uiText('客户往来已冻结') : busy ? uiText('正在处理，请稍候') : undefined} iconRight={ArrowRight} onClick={() => void submit()} data-ai-guide="orders-new.submit" data-ai-guide-label={uiText("创建订单草稿")}>{uiText("创建订单草稿")}</Button>}</FormFooter>
        </fieldset>
      </Card>
    </div>
    {unsaved.dialog}
  </MistPage>;
}
