import { addCalendarMonths, calendarSourceId, calendarVisibleTo, calendarWithDerivedMeta, canOpenCalendarTarget, isDerivedCalendarEvent } from '../runtime/derivedCalendar';
import { activeCustomers } from '../runtime/activeCustomers';
import { workspaceMembers } from '../runtime/members';
import { interfaceLocale, ui, uiText, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { businessDate, businessNow } from '../runtime/businessClock';
import React from 'react';
import { ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import {
  Agenda, Banner, Button, Card, CardBody, CardFooter, CardHeader, Dialog, EmptyState, Field, FormGrid,
  MistPage, PageHeader, Select, Skeleton, TextArea, TextInput, TextLink, Toolbar, WeekStrip, useToast, Segmented, Checkbox,
} from '../../../../components/mist';
import type { MistCalendarEvent, MistTarget } from '../../../../server/src/shared/mistWorkspace';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { useMistWorkspace } from '../runtime/workspace';
import { useMistSession } from '../runtime/auth';
import { rememberMistSource, useNav, type SourcePosition } from '../nav';
import { FailureNotice } from '../runtime/FailureNotice';
import { hasVisibleFloatingDropdown, hasVisibleTooltip, isOverlayNodeVisible } from '../../../../components/mist/AiGuideOverlay';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { useImeEnterGuard } from './modules/useImeEnterGuard';
import { isRevisionConflictError, validRevision } from './modules/useRevisionLock';
import { isOrderWritableInScope } from './modules/PricingPage';
import { isQuotationWriteOutOfScope } from './modules/QuotationsPage';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { View } from '../../../../types';

const dayKey = (date: Date) => businessDate(date);
const utcDayKey = (date: Date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth()+1).padStart(2,'0')}-${String(date.getUTCDate()).padStart(2,'0')}`;
const parseDay = (date: string) => new Date(`${date}T12:00:00Z`);
const shiftDay = (date: string, distance: number) => { const result=parseDay(date); result.setUTCDate(result.getUTCDate()+distance); return utcDayKey(result); };
export function calendarWeek(date: string) {
  const selected=parseDay(date),offset=(selected.getUTCDay()+6)%7,first=shiftDay(date,-offset);
  return Array.from({length:7},(_,index)=>({key:shiftDay(first,index),weekday:uiText(['一','二','三','四','五','六','日'][index]),day:parseDay(shiftDay(first,index)).getUTCDate()}));
}
export function calendarFormError(form: {title:string;date:string;time:string;repeat?:''|'week'|'month';until?:string}) {
  if(!form.title.trim())return '请填写日程名称';
  const parsed=parseDay(form.date);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(form.date)||Number.isNaN(parsed.getTime())||utcDayKey(parsed)!==form.date)return '请选择有效日期';
  if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time))return '请选择有效时间';
  if(form.repeat){
    const until=form.until||'';
    const parsedUntil=parseDay(until);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(until)||Number.isNaN(parsedUntil.getTime())||utcDayKey(parsedUntil)!==until)return '请选择有效的重复截止日期';
    if(until<form.date)return '重复截止日期不能早于日程日期';
    if(Date.parse(until)-Date.parse(form.date)>366*86400000)return '重复最长一年';
  }
  return null;
}
const isValidDay = (value: unknown): value is string =>
  typeof value === 'string' && !calendarFormError({ title: '日期', date: value, time: '09:00' });

/** mar60：月视图。点日期切到当天列表。 */
function MonthGrid({ selected, today, counts, onPick }: { selected: string; today: string; counts: Map<string, number>; onPick: (day: string) => void }) {
  const safeSelected = isValidDay(selected) ? selected : dayKey(businessNow());
  const first = new Date(safeSelected.slice(0, 8) + '01T00:00:00Z'), lead = (first.getUTCDay() + 6) % 7, total = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const keys = Array.from({ length: total }, (_, i) => safeSelected.slice(0, 8) + String(i + 1).padStart(2, '0')), weeks: string[][] = [];
  const cells = [...Array(lead).fill(''), ...keys]; for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return <div role="grid" aria-label={uiText('月视图')}>{weeks.map((w, n) => <div key={n} role="row" className="mist-week">{w.map((d, i) => d ? <div key={d} role="gridcell" style={{ display: 'flex', flexDirection: 'column' }}><button type="button" aria-pressed={d === safeSelected} aria-current={d === today ? 'date' : undefined} data-today={d === today || undefined} onClick={() => onPick(d)}><span>{uiText(['一', '二', '三', '四', '五', '六', '日'][i])}</span><b className="mist-num">{Number(d.slice(8))}</b><span className="mist-week-dots">{Array.from({ length: Math.min(counts.get(d) || 0, 3) }, (_, k) => <i key={k} />)}</span></button></div> : <span key={'e' + i} role="gridcell" />)}</div>)}</div>;
}
/** 只发送有值或需要清除的参与人、提醒、重复字段。 */
function calendarExtras(x:{participantIds:string[];remind:string;repeat:''|'week'|'month';until:string},old?:MistCalendarEvent){
  return {...(x.participantIds.length||old?.participants?.length?{participantIds:x.participantIds}:{}),...(Number(x.remind)||old?.remindMinutes?{remindMinutes:Number(x.remind)||0}:{}),...(x.repeat?{repeat:{every:x.repeat,until:x.until}}:old?.repeat?{repeat:null}:{})};
}
const calendarDraftSnapshot=(
  form:{title:string;date:string;time:string;note:string;targetKey:string},
  extra:{participantIds:string[];remind:string;repeat:''|'week'|'month';until:string},
  personal:boolean,
)=>stableJson({form,extra:{...extra,participantIds:[...extra.participantIds].sort()},personal});
const MINE_ONLY_PREFIX = 'bambook.mist.calendar.mineOnly.';
const mineOnlyStorageKey = (sessionKey?: string | null, userId?: string | null, workspaceId?: string | null): string | null => {
  const s = typeof sessionKey === 'string' ? sessionKey.trim() : '';
  const u = typeof userId === 'string' ? userId.trim() : '';
  const w = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return s && u && w ? `${MINE_ONLY_PREFIX}${s}:${u}:${w}` : null;
};
const readMineOnlyPref = (key: string | null) => {
  if (!key) return false;
  try { return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(key) === '1'; } catch { return false; }
};
const writeMineOnlyPref = (key: string | null, value: boolean) => {
  if (!key) return;
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, value ? '1' : '0'); } catch { /* ignore storage errors */ }
};
const clearCalendarMineOnlyPrefs = () => {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(MINE_ONLY_PREFIX)) keys.push(k);
    }
    for (const k of keys) sessionStorage.removeItem(k);
  } catch { /* ignore storage errors */ }
};
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('bambook:mist:session-cleared', clearCalendarMineOnlyPrefs);
}
const matchesCalendarTarget = (a: MistTarget, b: MistTarget) =>
  a.view === b.view
  && a.id === b.id
  && (a.versionId || undefined) === (b.versionId || undefined)
  && (a.section || undefined) === (b.section || undefined)
  && ((a.view === 'crm' ? (a.customerId || a.id) : a.customerId) || undefined) === ((b.view === 'crm' ? (b.customerId || b.id) : b.customerId) || undefined)
  && (a.orderLineId || undefined) === (b.orderLineId || undefined)
  && (a.productionId || undefined) === (b.productionId || undefined);
export function CalendarPage() {
  useInterfaceLanguage();
  const ime = useImeEnterGuard();
  const {go,route}=useNav();const {state,workspace,loading,error,run,refresh,pending,pendingCreate,recover,discardPending,saving,dismissError,getLiveRevision}=useMistWorkspace();const session=useMistSession();const toast=useToast();
  const hasPending=Boolean(pending||pendingCreate);
  const scopeKey=`${session.sessionKey}:${workspace?.id||''}`;
  const mineOnlyKey=mineOnlyStorageKey(session.sessionKey,session.user?.id,workspace?.id);
  const [selected,setSelected]=React.useState(()=>dayKey(businessNow()));
  const [mode,setMode]=React.useState<'week'|'month'>('week'),[mineOnly,setMineOnly]=React.useState(false),[personal,setPersonal]=React.useState(false);
  const me=session.user?.id||'';
  const userAdjustedRef=React.useRef(false);
  const clockAt=state?.settings.businessClock?.at;
  const prevClockAtRef=React.useRef<string|undefined>(clockAt);
  React.useEffect(()=>{
    const onSessionCleared=()=>{clearCalendarMineOnlyPrefs();setMineOnly(false);};
    window.addEventListener('bambook:mist:session-cleared',onSessionCleared);
    return()=>window.removeEventListener('bambook:mist:session-cleared',onSessionCleared);
  },[]);
  React.useEffect(()=>{
    userAdjustedRef.current=false;
    const position=route.sourcePosition;
    const fallbackDay=isValidDay(route.section)?route.section:dayKey(businessNow());
    if(position?.view==='calendar'&&!!session.sessionKey&&position.scope===scopeKey){
      setSelected(isValidDay(position.date)?position.date:fallbackDay);
      setMode(position.mode==='month'?'month':'week');
      setMineOnly(Boolean(position.mineOnly));
    }else{
      setSelected(fallbackDay);
      setMode('week');setMineOnly(readMineOnlyPref(mineOnlyKey));
    }
  },[scopeKey,mineOnlyKey,session.sessionKey,route.section,route.sourcePosition]);
  React.useEffect(()=>{
    const prev=prevClockAtRef.current;
    prevClockAtRef.current=clockAt;
    if(prev!==undefined||clockAt===undefined||userAdjustedRef.current)return;
    const position=route.sourcePosition;
    if(position?.view==='calendar'&&!!session.sessionKey&&position.scope===scopeKey)return;
    if(route.section&&!calendarFormError({title:'日期',date:route.section,time:'09:00'}))return;
    setSelected(dayKey(businessNow()));
  },[clockAt,scopeKey,session.sessionKey,route.section,route.sourcePosition]);
  const [editing,setEditing]=React.useState<string|null|undefined>(undefined);
  const [deleteId,setDeleteId]=React.useState<string|null>(null);
  const [form,setForm]=React.useState({title:'',date:selected,time:'09:00',note:'',targetKey:''});
  const [extra,setExtra]=React.useState<{participantIds:string[];remind:string;repeat:''|'week'|'month';until:string}>({participantIds:[],remind:'',repeat:'',until:''});
  const members=workspaceMembers(workspace,state,session.user?{id:session.user.id,displayName:session.user.displayName}:null).filter(m=>m.id!==me);
  const [originalTarget,setOriginalTarget]=React.useState<MistTarget|undefined>();
  const [initialDraftSnapshot,setInitialDraftSnapshot]=React.useState<string|null>(null);
  const [busy,setBusy]=React.useState(false),[failure,setFailure]=React.useState('');
  const [formScope,setFormScope]=React.useState(scopeKey);
  const live=React.useRef(true),locked=React.useRef(false),submitLock=React.useRef(false),lockOwner=React.useRef<symbol|null>(null),scope=React.useRef(scopeKey),sequence=React.useRef(0);
  const source=React.useRef(''),liveSource=React.useRef({state,revision:workspace?.revision});
  React.useLayoutEffect(()=>{liveSource.current={state,revision:workspace?.revision};},[state,workspace?.revision]);
  const readCalendarLiveRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(liveSource.current.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const openedCreateRevisionRef = React.useRef<number | undefined>(undefined);
  if(scope.current!==scopeKey){scope.current=scopeKey;sequence.current++;lockOwner.current=null;locked.current=false;submitLock.current=false;openedCreateRevisionRef.current=undefined;}
  const activeEditing=formScope===scopeKey?editing:undefined;
  const visibleFailure=formScope===scopeKey?failure:'';
  const currentDraftSnapshot=React.useMemo(()=>calendarDraftSnapshot(form,extra,personal),[form,extra,personal]);
  const dirty=Boolean(activeEditing!==undefined&&!hasPending&&initialDraftSnapshot!==null&&currentDraftSnapshot!==initialDraftSnapshot);
  const unsaved=useUnsavedGuard({dirty});
  const activeRecord=typeof activeEditing==='string'?state?.calendar.find(event=>event.id===activeEditing):undefined;
  const targetLocked=activeRecord?.target?.view==='emails';
  const canManageParticipants=activeEditing===null||!!activeRecord&&(!activeRecord.ownerId||activeRecord.ownerId===me);
  const canChangeVisibility=activeEditing===null||!!activeRecord?.ownerId&&activeRecord.ownerId===me;
  const canDelete=!!activeRecord&&(!activeRecord.ownerId||activeRecord.ownerId===me);
  const visibilityReason=activeRecord&&!activeRecord.ownerId?'共享日程不能改为个人日程':'仅创建人可改可见范围';
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const createBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const hadEditingRef = React.useRef(false);
  const requestCloseEditorRef = React.useRef<() => void>(() => {});
  React.useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  React.useEffect(()=>{triggerRef.current=null;hadEditingRef.current=false;openedCreateRevisionRef.current=undefined;setEditing(undefined);setDeleteId(null);setForm({title:'',date:dayKey(businessNow()),time:'09:00',note:'',targetKey:''});setExtra({participantIds:[],remind:'',repeat:'',until:''});setPersonal(false);setOriginalTarget(undefined);setInitialDraftSnapshot(null);setFailure('');setBusy(false);setFormScope(scopeKey);},[scopeKey]);
  const safeSelected = isValidDay(selected) ? selected : dayKey(businessNow());
  const visibleEnd = mode === 'month'
    ? (() => {
        const first = parseDay(`${safeSelected.slice(0, 8)}01`);
        const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
        return `${safeSelected.slice(0, 8)}${String(last).padStart(2, '0')}`;
      })()
    : calendarWeek(safeSelected)[6].key;
  const access = workspace?.access;
  const hiddenSections = React.useMemo(() => new Set(access?.hidden?.map(section => section.key) ?? []), [access?.hidden]);
  const canReadCustomers = typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const canReadSeasons = (!session.canAccessView || session.canAccessView(View.Seasons))
    && (typeof session.hasPermission !== 'function' || session.hasPermission('seasons:read'))
    && !hiddenSections.has('seasons');
  const hiddenCounterpartyNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskCalendarText = (raw?: string) => {
    if (!raw) return '';
    return hiddenCounterpartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : raw;
  };
  const isEventTextMasked = (ev?: Pick<MistCalendarEvent, 'title' | 'note'> | null) =>
    Boolean(ev && (maskCalendarText(ev.title) !== (ev.title || '') || maskCalendarText(ev.note) !== (ev.note || '')));
  const canOpenTarget = React.useCallback((target?: MistTarget) => canOpenCalendarTarget(target, {
    state,
    hiddenSections,
    canAccessView: session.canAccessView,
    hasPermission: typeof session.hasPermission === 'function' ? perm => session.hasPermission(perm) : undefined,
    platformOperator: session.user?.platformRole === 'platform_admin',
    platformCompany: Boolean(session.user?.platformCompany),
    canReadCustomers,
    canReadSuppliers,
  }), [state, hiddenSections, session, canReadCustomers, canReadSuppliers]);
  const calendarResult = calendarWithDerivedMeta(state, { rangeEnd: visibleEnd, canReadSeasons });
  const allEvents=calendarResult.events
    .filter(event=>calendarVisibleTo(event,me))
    .filter(event=>!event.target||canOpenTarget(event.target))
    .filter(event=>!mineOnly||event.ownerId===me||!!event.participants?.some(p=>p.id===me)),events=allEvents.filter(event=>event.date===safeSelected).slice().sort((a,b)=>a.time.localeCompare(b.time)||a.title.localeCompare(b.title));
  const visibleSourceIds=new Set(allEvents.map(event=>calendarSourceId(event.id)));
  const hasVisibleTruncation=calendarResult.truncatedEventIds.some(id=>visibleSourceIds.has(id));
  const week=calendarWeek(safeSelected).map(day=>({...day,dots:allEvents.filter(event=>event.date===day.key).length}));
  React.useEffect(()=>{
    if(activeEditing!==undefined){
      hadEditingRef.current=true;
      const editor=document.getElementById('mist-calendar-editor');
      editor?.scrollIntoView?.({behavior:'smooth',block:'start'});
      editor?.querySelector<HTMLInputElement>('input')?.focus();
      return;
    }
    if(hadEditingRef.current){
      hadEditingRef.current=false;
      const trigger=triggerRef.current;
      triggerRef.current=null;
      if(trigger&&trigger.isConnected&&!(trigger as HTMLButtonElement).disabled){
        trigger.focus();
      }else if(createBtnRef.current&&createBtnRef.current.isConnected&&!createBtnRef.current.disabled){
        createBtnRef.current.focus();
      }
    }
  },[activeEditing]);
  const manageableCustomerIds = access?.manageableCustomerIds;
  const isRestrictedScope = Array.isArray(manageableCustomerIds);
  const inTeamViews = React.useCallback(
    (kind: string, recId?: string) =>
      Boolean(recId && Object.values(access?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === recId))),
    [access?.teamViews],
  );
  const collabOpps = React.useMemo(
    () => (state?.crm?.opportunities ?? []).filter(o => (Boolean(me) && o.ownerId === me) || inTeamViews('opportunity', o.id)),
    [state?.crm?.opportunities, me, inTeamViews],
  );
  const isDevWritable = React.useCallback(
    (dev: NonNullable<typeof state>['devs'][number]) =>
      !isRestrictedScope || Boolean((dev.customerId && manageableCustomerIds.includes(dev.customerId)) || (me && dev.ownerId === me) || inTeamViews('development', dev.id) || collabOpps.some(o => o.devIds?.includes(dev.id))),
    [isRestrictedScope, manageableCustomerIds, me, inTeamViews, collabOpps],
  );
  const allowedCustomerIds = React.useMemo(() => {
    if (!isRestrictedScope) return null;
    const ids = new Set(manageableCustomerIds);
    for (const o of collabOpps) if (o.customerId) ids.add(o.customerId);
    for (const d of state?.devs ?? []) if (d.customerId && isDevWritable(d)) ids.add(d.customerId);
    for (const o of state?.orders ?? []) if ((!o.governance || o.governance.status === 'approved') && o.customerId && state && isOrderWritableInScope(o, state, access, me)) ids.add(o.customerId);
    for (const q of state?.market?.quotations ?? []) if (q.approval?.status === 'approved' && q.customerId && state && !isQuotationWriteOutOfScope(q, state, access, me)) ids.add(q.customerId);
    return ids;
  }, [isRestrictedScope, manageableCustomerIds, collabOpps, state, isDevWritable, access, me]);
  const targets: Array<{value:string;label:string;target:MistTarget}>= [
    ...(state?.devs.filter(dev=>isDevWritable(dev)).map(dev=>({value:`development:${dev.id}`,label:`${dev.code} · ${maskCalendarText(dev.name)}`,target:{view:'development/detail',id:dev.id,versionId:dev.currentVersionId||undefined}}))||[]),
    ...(state?.orders.filter(order=>isOrderWritableInScope(order,state,access,me)).map(order=>({value:`order:${order.id}`,label:canReadCustomers&&order.customer?`${order.code} · ${order.customer}`:order.code,target:{view:'orders/detail',id:order.id}}))||[]),
    ...(canReadCustomers ? activeCustomers(state).filter(c=>!allowedCustomerIds||allowedCustomerIds.has(c.id)).map(c=>({value:`customer:${c.id}`,label:ui`客户 · ${c.name}`,target:{view:'crm',id:c.id,customerId:c.id} as MistTarget})) : []),
    ...(canReadSuppliers ? (state?.market.suppliers.map(x=>({value:`supplier:${x.id}`,label:ui`供应商 · ${x.name}`,target:{view:'suppliers',id:x.id} as MistTarget}))||[]) : []),
    ...(state?.market.quotations.filter(q=>!state||!isQuotationWriteOutOfScope(q,state,access,me)).map(q=>({value:`quotation:${q.id}`,label:ui`报价 · ${q.code}`,target:{view:'quotations',id:q.id,detail:'full'} as MistTarget}))||[]),
    ...(state?.fulfillment.shipments.filter(x=>x.state!=='cancelled'&&(!allowedCustomerIds||(x.customerId&&allowedCustomerIds.has(x.customerId))||(x.lines??[]).some(l=>isOrderWritableInScope(state?.orders.find(o=>o.id===l.orderId),state,access,me)))).map(x=>({value:`shipment:${x.id}`,label:canReadCustomers&&x.customer?ui`出运 · ${x.code} · ${x.customer}`:ui`出运 · ${x.code}`,target:{view:'shipments',id:x.id} as MistTarget}))||[]),
  ].filter(choice => canOpenTarget(choice.target));
  const open = (event?: MistCalendarEvent, trigger?: HTMLElement | null) => {
    if(locked.current||submitLock.current||activeEditing!==undefined||loading||saving||hasPending||!state)return;
    triggerRef.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    openedCreateRevisionRef.current = event ? undefined : readCalendarLiveRevision();
    const original=event?state?.calendar.find(e=>e.id===calendarSourceId(event.id))||event:undefined;
    if (original && (isEventTextMasked(original) || (original.target && !canOpenTarget(original.target)))) return;
    const exactMatch=original?.target?targets.find(choice=>matchesCalendarTarget(original.target!,choice.target)):undefined;
    const targetKey=exactMatch?exactMatch.value:(original?.target?'original':'');
    source.current=original?stableJson(original):'';
    const nextForm={title:original?.title||'',date:original?.date||selected,time:original?.time||'09:00',note:original?.note||'',targetKey};
    const nextPersonal=!!original?.ownerId;
    const nextExtra:{participantIds:string[];remind:string;repeat:''|'week'|'month';until:string}={participantIds:original?.participants?.map(p=>p.id)||[],remind:original?.remindMinutes?String(original.remindMinutes):'',repeat:original?.repeat?.every||'',until:original?.repeat?.until||''};
    setDeleteId(null);setFormScope(scopeKey);setEditing(original?.id??null);setForm(nextForm);setOriginalTarget(original?.target);setPersonal(nextPersonal);setExtra(nextExtra);setInitialDraftSnapshot(calendarDraftSnapshot(nextForm,nextExtra,nextPersonal));unsaved.restore();setFailure('');
  };
  const closeEditorImmediate = () => {
    setEditing(undefined);setInitialDraftSnapshot(null);setFailure('');
  };
  React.useEffect(() => {
    if (typeof activeEditing !== 'string' || !activeEditing) return;
    const cur = state?.calendar.find(e => e.id === activeEditing);
    if (!cur) return;
    if (isEventTextMasked(cur) || (cur.target && !canOpenTarget(cur.target))) {
      setDeleteId(null);
      setEditing(undefined);
      setInitialDraftSnapshot(null);
      setFailure('');
    }
  }, [activeEditing, state, canReadCustomers, canReadSuppliers, hiddenCounterpartyNames, canOpenTarget]);
  const requestCloseEditor = () => {
    if(!busy&&!locked.current&&!submitLock.current)unsaved.guard(closeEditorImmediate);
  };
  requestCloseEditorRef.current = requestCloseEditor;
  React.useEffect(() => {
    if (activeEditing === undefined || deleteId) return;
    const hasBlockingOverlay = () => {
      if (hasVisibleFloatingDropdown() || hasVisibleTooltip()) return true;
      const nodes = document.querySelectorAll<HTMLElement>('[role="dialog"], .mist-guide-card');
      for (const node of nodes) {
        if (isOverlayNodeVisible(node)) return true;
      }
      return false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.key === 'Process') return;
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (hasBlockingOverlay()) return;
      event.preventDefault();
      requestCloseEditorRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeEditing, deleteId]);
  const link = (target:MistTarget) => {
    if (!canOpenTarget(target)) return;
    unsaved.guard(()=>{
      const sourcePosition:SourcePosition={view:'calendar',scope:scopeKey,date:selected,mode,mineOnly};
      rememberMistSource(route,sourcePosition);
      const {view:_view,id:_id,...targetRest}=target;
      go(target.view,target.id,{...targetRest,sourcePosition});
    });
  };
  const originalTargetLabel = React.useMemo(()=>{
    if(!originalTarget)return uiText('保留原业务关联');
    if(!canOpenTarget(originalTarget))return uiText('保留原业务关联');
    const matched=targets.find(choice=>choice.target.view===originalTarget.view&&choice.target.id===originalTarget.id);
    if(matched)return `${uiText('保留原业务关联')} · ${matched.label}`;
    return originalTarget.id?`${uiText('保留原业务关联')} · ${originalTarget.id}`:uiText('保留原业务关联');
  },[originalTarget,targets,canOpenTarget]);
  const save = async () => {
    if(locked.current||submitLock.current||!state||loading||saving||hasPending||formScope!==scopeKey)return;const invalid=calendarFormError({...form,repeat:extra.repeat,until:extra.until});if(invalid){setFailure(invalid);return;}
    const target=targetLocked?originalTarget:(form.targetKey==='original'?originalTarget:targets.find(choice=>choice.value===form.targetKey)?.target);
    if(!targetLocked&&form.targetKey&&form.targetKey!=='original'&&!target){setFailure('关联业务已不可用，请重新选择或取消关联');return;}
    const checked=liveSource.current,current=checked.state?.calendar.find(event=>event.id===editing);
    const revision=editing?readCalendarLiveRevision():(openedCreateRevisionRef.current??readCalendarLiveRevision());
    // A refreshed workspace cannot lend its revision to an older calendar form.
    if(editing&&(!current||source.current!==stableJson(current))){setFailure('日程已更新，请重新打开后核对');return;}
    if(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<0){setFailure('日程资料不可用，请重新读取后核对');return;}
    const ticket=++sequence.current,lockToken=Symbol('calendar-save'),owns=()=>live.current&&scope.current===scopeKey&&sequence.current===ticket;
    lockOwner.current=lockToken;submitLock.current=true;locked.current=true;setBusy(true);setFailure('');unsaved.release();
    try {await run({type:'calendar.save',payload:{...(editing?{id:editing}:{}),title:form.title.trim(),date:form.date,time:form.time,note:form.note,...(target?{target}:{}),...(personal?{personal:true}:current?.ownerId?{personal:false}:{}),...calendarExtras(extra,current)}},{expectedRevision:revision});if(owns()){openedCreateRevisionRef.current=undefined;setSelected(form.date);setEditing(undefined);setInitialDraftSnapshot(null);toast(editing?'日程已更新':'日程已创建');}}
    catch(cause){if(owns()){if(!editing&&isRevisionConflictError(cause)){const refreshed=readCalendarLiveRevision();if(refreshed!==undefined)openedCreateRevisionRef.current=refreshed;}unsaved.restore();const message=cause instanceof Error?cause.message:'日程保存失败，请重试';setFailure(message);if(!(cause as {mistPendingCommand?:unknown})?.mistPendingCommand)dismissError?.(message);}}
    finally{if(lockOwner.current===lockToken){lockOwner.current=null;submitLock.current=false;locked.current=false;}if(owns())setBusy(false);}
  };
  const remove = async () => {
    if(!deleteId || deleteId!==activeEditing || formScope!==scopeKey || locked.current || submitLock.current || loading || saving || hasPending)return;
    const checked=liveSource.current,current=checked.state?.calendar.find(event=>event.id===deleteId);
    const revision=readCalendarLiveRevision();
    if(!current||source.current!==stableJson(current)){setDeleteId(null);setFailure('日程已更新，请重新打开后核对');return;}
    if(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<0){setDeleteId(null);setFailure('日程资料不可用，请重新读取后核对');return;}
    const id=deleteId,ticket=++sequence.current,lockToken=Symbol('calendar-delete'),owns=()=>live.current&&scope.current===scopeKey&&sequence.current===ticket;
    setDeleteId(null);lockOwner.current=lockToken;submitLock.current=true;locked.current=true;setBusy(true);setFailure('');unsaved.release();
    try {await run({type:'calendar.delete',payload:{id}},{expectedRevision:revision});if(owns()){setEditing(undefined);setInitialDraftSnapshot(null);toast('日程已删除');}}
    catch(cause){if(owns()){unsaved.restore();const message=cause instanceof Error?cause.message:'日程删除失败';setFailure(message);if(!(cause as {mistPendingCommand?:unknown})?.mistPendingCommand)dismissError?.(message);}}
    finally{if(lockOwner.current===lockToken){lockOwner.current=null;submitLock.current=false;locked.current=false;}if(owns())setBusy(false);}
  };
  const retry = async () => {if(locked.current||submitLock.current)return;const bound=scopeKey;setFailure('');try{await refresh();}catch(cause){if(live.current&&scope.current===bound)setFailure((cause instanceof Error?cause.message:'').trim()||'操作失败');}};
  const resolve = async () => {if(locked.current||submitLock.current||loading||saving)return;const original=pending,ticket=++sequence.current,lockToken=Symbol('calendar-recover'),owns=()=>live.current&&scope.current===scopeKey&&sequence.current===ticket;lockOwner.current=lockToken;submitLock.current=true;locked.current=true;setBusy(true);try{const receipt=await recover();if(receipt&&owns()){if(original?.command?.type==='calendar.save'&&isValidDay(original.command.payload.date))setSelected(original.command.payload.date);if(original?.command?.type==='calendar.save'||original?.command?.type==='calendar.delete'){setEditing(undefined);setInitialDraftSnapshot(null);}setFailure('');toast('原操作结果已核对');}}catch(cause){if(owns())setFailure((cause instanceof Error?cause.message:'').trim()||'操作失败');}finally{if(lockOwner.current===lockToken){lockOwner.current=null;submitLock.current=false;locked.current=false;}if(owns())setBusy(false);}};
  const discard = async () => {if(!discardPending||locked.current||submitLock.current||loading||saving)return;const ticket=++sequence.current,lockToken=Symbol('calendar-discard'),owns=()=>live.current&&scope.current===scopeKey&&sequence.current===ticket;lockOwner.current=lockToken;submitLock.current=true;locked.current=true;setBusy(true);try{await discardPending();if(owns())setFailure('');}catch(cause){if(owns())setFailure((cause instanceof Error?cause.message:'').trim()||'操作失败');}finally{if(lockOwner.current===lockToken){lockOwner.current=null;submitLock.current=false;locked.current=false;}if(owns())setBusy(false);}};
  const recovery=pending?<><Button loading={busy||saving} onClick={()=>void resolve()}>{uiText("核对原操作结果")}</Button>{pending.kind!=='mail-send'&&discardPending&&<Button variant="quiet" disabled={busy||saving||loading} onClick={()=>void discard()}>{uiText("放弃原请求")}</Button>}</>:null;
  return <MistPage>
    <PageHeader eyebrow={uiText("我的事务 · 日历")} title={uiText("日历")} actions={<Button ref={createBtnRef} variant={activeEditing===undefined?'primary':'quiet'} icon={Plus} disabled={!state||loading||saving||hasPending||busy||activeEditing!==undefined} data-ai-guide="calendar.create" data-ai-guide-label={uiText("新建日程")} onClick={e=>open(undefined,e.currentTarget)}>{uiText("新建日程")}</Button>} />
    <Toolbar right={<Button icon={RefreshCw} loading={loading} disabled={busy||saving} data-ai-guide="calendar.refresh" data-ai-guide-label={uiText("刷新")} onClick={()=>void retry()}>{uiText("刷新")}</Button>}>
      <Button icon={ChevronLeft} onClick={()=>{userAdjustedRef.current=true;setSelected(date=>{const base=isValidDay(date)?date:dayKey(businessNow());return mode==='month'?addCalendarMonths(base,-1):shiftDay(base,-7);});}}>{mode==='month'?uiText("上个月"):uiText("上一周")}</Button>
      <Button data-ai-guide="calendar.today" data-ai-guide-label={uiText("今天")} onClick={()=>{userAdjustedRef.current=true;setSelected(dayKey(businessNow()));}}>{uiText("今天")}</Button>
      <Button iconRight={ChevronRight} onClick={()=>{userAdjustedRef.current=true;setSelected(date=>{const base=isValidDay(date)?date:dayKey(businessNow());return mode==='month'?addCalendarMonths(base,1):shiftDay(base,7);});}}>{mode==='month'?uiText("下个月"):uiText("下一周")}</Button>
      <Segmented ariaLabel={uiText('视图')} value={mode} onChange={v=>{userAdjustedRef.current=true;setMode(v as 'week'|'month');}} options={[{value:'week',label:'周',guideKey:'calendar.view.week',guideLabel:uiText('周')},{value:'month',label:'月',guideKey:'calendar.view.month',guideLabel:uiText('月')}]} />
      <span data-ai-guide="calendar.mine-only" data-ai-guide-label={uiText('只看我的')} style={{ display: 'inline-flex' }}><Checkbox label={uiText('只看我的')} checked={mineOnly} onChange={v=>{userAdjustedRef.current=true;setMineOnly(v);writeMineOnlyPref(mineOnlyKey,v);}} /></span>
    </Toolbar>
    {!pending&&activeEditing===undefined&&(visibleFailure||error)&&<FailureNotice title={"日程操作未完成"} detail={visibleFailure||error} retry={()=>void retry()} retryLabel="重试读取" />}
    {pending&&!saving&&<div className="mist-section"><Banner tone="warn" title={uiText("原操作结果尚待核对")} actions={recovery}>{uiText("核对原请求后再继续保存。")}</Banner></div>}
    {hasVisibleTruncation&&<div className="mist-section"><Banner tone="warn" title={uiText("部分重复日程超出单次展开上限")} /></div>}
    <Card>
      <CardHeader title={parseDay(safeSelected).toLocaleDateString(interfaceLocale(),{timeZone:'UTC',year:'numeric',month:'long',day:'numeric',weekday:'long'})} tools={<span className="mist-muted mist-num">{ui`${events.length} 项安排`}</span>} />
      {mode==='week'?<WeekStrip days={week} value={safeSelected} onChange={d=>{userAdjustedRef.current=true;setSelected(d);}} />:<MonthGrid selected={safeSelected} today={dayKey(businessNow())} counts={allEvents.reduce((m,e)=>m.set(e.date,(m.get(e.date)||0)+1),new Map<string,number>())} onPick={d=>{userAdjustedRef.current=true;setSelected(d);}} />}
      {loading?<div className="mist-card-body"><Skeleton height={56} /><Skeleton height={56} /></div>:events.length?<Agenda events={events.map(event=>{const original=state?.calendar.find(e=>e.id===calendarSourceId(event.id))||event;const textMasked=isEventTextMasked(original)||isEventTextMasked(event);const openable=Boolean(event.target&&canOpenTarget(event.target));const displayTitle=maskCalendarText(event.title);const displayNote=maskCalendarText(event.note);return {time:event.time,title:isDerivedCalendarEvent(event)?(openable?<TextLink preserveLabel onClick={()=>link(event.target!)}>{displayTitle}</TextLink>:<span>{displayTitle}</span>):textMasked?<span>{displayTitle}</span>:<TextLink preserveLabel disabled={activeEditing!==undefined||saving||hasPending} onClick={e=>open(event,e.currentTarget)}>{displayTitle}</TextLink>,meta:<><span>{displayNote}</span>{openable&&<TextLink iconRight={ArrowUpRight} onClick={()=>link(event.target!)}>{uiText("打开关联业务")}</TextLink>}</>};})} />:<EmptyState icon={CalendarDays} title={uiText("当天暂无日程")} action={<Button disabled={!state||loading||saving||hasPending||activeEditing!==undefined} onClick={e=>open(undefined,e.currentTarget)}>{uiText("添加日程")}</Button>} />}
    </Card>
    {activeEditing!==undefined&&<Card as="section" id="mist-calendar-editor" className="mist-section" aria-label={uiText(activeEditing?'编辑日程':'新建日程')} data-calendar-editor data-ai-guide-form="true">
      <CardHeader title={uiText(activeEditing?'编辑日程':'新建日程')} />
      <form
        onSubmit={event=>{event.preventDefault();void save();}}
        onCompositionStart={ime.onCompositionStart}
        onCompositionEnd={ime.onCompositionEnd}
        onBlur={ime.onBlur}
        onKeyDown={event => {
          if (event.key === 'Enter' && ime.isImeEvent(event)) event.preventDefault();
        }}
      ><CardBody>
      {visibleFailure&&!pending&&<Banner tone="bad" title={uiText('日程未保存')}>{visibleFailure}</Banner>}
      <fieldset disabled={busy||saving||hasPending} style={{border:0,padding:0,margin:0}}><FormGrid>
        <Field label={uiText("日程名称")} required full><TextInput aria-label={uiText("日程名称")} maxLength={200} value={form.title} onChange={event=>setForm(previous=>({...previous,title:event.target.value}))} /></Field>
        <Field label={uiText("日期")} required><TextInput aria-label={uiText("日期")} type="date" value={form.date} onChange={event=>setForm(previous=>({...previous,date:event.target.value}))} /></Field>
        <Field label={uiText("时间")} required><TextInput aria-label={uiText("时间")} type="time" value={form.time} onChange={event=>setForm(previous=>({...previous,time:event.target.value}))} /></Field>
        <Field label={uiText("关联业务")} full hint={targetLocked?uiText('邮件跟进日程的关联业务不可变更'):undefined}><Select aria-label={uiText("关联业务")} disabled={targetLocked} value={form.targetKey} onChange={event=>setForm(previous=>({...previous,targetKey:event.target.value}))} options={[{value:'',label:uiText('不关联业务')},...(form.targetKey==='original'?[{value:'original',label:originalTargetLabel,preserveLabel:true}]:[]),...targets.map(({value,label})=>({value,label,preserveLabel:true}))]} /></Field>
        <Field label={uiText("安排说明")} full><TextArea aria-label={uiText("安排说明")} maxLength={8000} value={form.note} onChange={event=>setForm(previous=>({...previous,note:event.target.value}))} /></Field>
        <Field label={uiText("提醒")}><Select aria-label={uiText("提醒")} value={extra.remind} onChange={event=>setExtra(x=>({...x,remind:event.target.value}))} options={[{value:'',label:uiText('不提醒')},{value:'15',label:uiText('提前 15 分钟')},{value:'60',label:uiText('提前 1 小时')},{value:'1440',label:uiText('提前 1 天')}]} /></Field>
        <Field label={uiText("重复")}><Select aria-label={uiText("重复")} value={extra.repeat} onChange={event=>setExtra(x=>({...x,repeat:event.target.value as ''|'week'|'month'}))} options={[{value:'',label:uiText('不重复')},{value:'week',label:uiText('每周')},{value:'month',label:uiText('每月')}]} /></Field>
        {extra.repeat&&<Field label={uiText("重复至")} required><TextInput aria-label={uiText("重复至")} type="date" value={extra.until} onChange={event=>setExtra(x=>({...x,until:event.target.value}))} /></Field>}
        {!!members.length&&<div className="mist-field" data-full role="group" aria-labelledby="mist-calendar-participants" title={canManageParticipants?undefined:uiText('仅创建人可改参与人')}>
          <span className="mist-field-label" id="mist-calendar-participants">{uiText("参与人")}</span>
          <div className="mist-row" style={{flexWrap:'wrap',gap:12}}>{members.map(m=><Checkbox key={m.id} label={<span>{m.name}</span>} disabled={!canManageParticipants} checked={extra.participantIds.includes(m.id)} onChange={on=>setExtra(x=>({...x,participantIds:on?[...x.participantIds,m.id]:x.participantIds.filter(id=>id!==m.id)}))} />)}</div>
        </div>}
        <div title={canChangeVisibility?undefined:uiText(visibilityReason)}><Checkbox label={uiText('仅本人与参与人可见')} disabled={!canChangeVisibility} checked={personal} onChange={setPersonal} /></div>
      </FormGrid></fieldset>
      </CardBody><CardFooter>{recovery}<span className="mist-spacer" />{activeEditing&&<Button variant="danger" disabled={busy||saving||hasPending||!canDelete} title={canDelete?undefined:uiText('仅创建人可删除')} onClick={()=>setDeleteId(activeEditing)}>{uiText('删除日程')}</Button>}<Button variant="quiet" disabled={busy} onClick={requestCloseEditor}>{uiText("取消")}</Button><Button type="submit" variant="primary" loading={busy} disabled={busy||!state||loading||saving||hasPending}>{uiText("保存日程")}</Button></CardFooter></form>
    </Card>}
    <Dialog open={!!deleteId&&deleteId===activeEditing} onClose={()=>{if(!busy)setDeleteId(null);}} tone="bad"
      title={state?.calendar.find(e=>e.id===deleteId)?.repeat?uiText('删除整组重复日程？'):uiText('删除日程？')}
      footer={<><Button disabled={busy} onClick={()=>setDeleteId(null)}>{uiText('取消')}</Button><Button variant="danger" disabled={busy||saving||hasPending} onClick={()=>void remove()}>{uiText('删除')}</Button></>}>
      <p>{maskCalendarText(state?.calendar.find(e=>e.id===deleteId)?.title)}</p>
    </Dialog>
    {unsaved.dialog}
  </MistPage>;
}
