import { addToMap, mapNumber } from '../../../../server/src/shared/numericMap';
import { LoadingRows } from '../PageLoading';
import { FabricCandidates, validateFabricCandidateRows, type FabricCandidateDraft } from './FabricCandidates';
import { isEnglishCatalogueLoaded, ui, uiText, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { buildSafeCsv, downloadGeneratedBlob, requestGeneratedExport, sanitizeExportFilename } from '../runtime/exportRequests';
import {businessDate,businessNow,businessToday} from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../server/src/shared/mistRelationHold';
import { isServiceSupplier, supplierBusinessDay, supplierUnavailableReason } from '../../../../server/src/shared/mistSupplierStatus';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
/** T2: original list/preview and board compositions, using the shared Mist workspace. */
import React from 'react';
import {developmentDomain,developmentInitiator,developmentInitiatorLabel} from '../../../../server/src/shared/mistDevelopmentDomain';
import { ArrowRight, ChevronRight, Columns3, Download, Layers, List, Plus, SearchX } from 'lucide-react';
import { Avatar, Banner, Button, Card, DataTable, Dialog, Dropdown, EmptyState, Facts, Field, FormGrid, Icon, Kanban, MistPage, Mono, ObjectCell, ObjectStage, PageHeader, Pagination, Pill, Pipeline, SearchField, Segmented, sortTableRows, StageProgress, Tabs, TextArea, Select, TextInput, TextLink, Thumb, Toolbar, UploadZone, useToast, type Column, type DataTableSort } from '../../../../components/mist';
import type { MistDev, MistFabric, MistFile, MistState, MistWorkspaceAccess } from '../../../../server/src/shared/mistWorkspace';
import { IMG, STAGES, STAGE_COLORS } from '../data';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../runtime/domainPreference';
import { defaultMemberId, memberSelectOptions, workspaceMembers } from '../runtime/members';
import { useNav } from '../nav';
import { useCompactLayout, useTablePagination } from './modules/pageKit';
import { DEVELOPMENT_LIST_TABS, SOURCING_CREATE_ID, developmentCreateTarget, developmentListTab, developmentListTarget, type DevelopmentListTab } from '../developmentEntry';
import { useWorkspaceImage } from '../runtime/useWorkspaceImage';
import { FileName } from '../runtime/files';
import { businessWhen } from './modules/pageKit';
import { FailureNotice } from '../runtime/FailureNotice';
import { useUnsavedGuard } from './modules/useUnsavedGuard';

type CsvDev = Pick<MistDev,'id'|'name'|'style'|'customer'|'owner'|'due'|'stage'|'state'|'ver'|'factory'> & {code?:string};
export function developmentCsv(rows:CsvDev[], canReadSuppliers = true, canReadCustomers = true, hiddenCounterparties: readonly string[] = []):string {
  const mask = (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || ''));
  return buildSafeCsv(
    ['开发编号','开发对象','客户款号','客户','负责人','目标日期','当前阶段','当前状态','版本','工厂'],
    rows.map(row=>[row.code||row.id,mask(row.name),mask(row.style),canReadCustomers ? row.customer : (row.customer ? '已隐藏' : ''),row.owner,row.due,STAGES[row.stage]??'',row.state,row.ver,canReadSuppliers ? row.factory : '已隐藏']),
  );
}
export function developmentCsvFilename(label='开发案',date=businessToday()):string {
  const base=label.trim()||'开发案';
  const name=base.endsWith('案')?base:`${base}案`;
  return sanitizeExportFilename(`Bambook-${name}-${date}.csv`,`Bambook-开发案-${date}.csv`);
}
function downloadDevelopmentCsv(rows:CsvDev[],label='开发案',canReadSuppliers = true,canReadCustomers = true,hiddenCounterparties: readonly string[] = []){const filename=developmentCsvFilename(label), data=developmentCsv(rows,canReadSuppliers,canReadCustomers,hiddenCounterparties);requestGeneratedExport({filename,rowCount:rows.length,run:()=>downloadGeneratedBlob(new Blob([data],{type:'text/csv;charset=utf-8'}),filename,{attach:true})});}
const shortDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)?value.slice(5).replace('-','/'):value||'未定';
const DEV_SORT_COLUMNS: readonly Pick<Column<MistDev>, 'key' | 'sortValue'>[] = [
  { key: 'obj', sortValue: dev => dev.name },
  { key: 'stage', sortValue: dev => dev.stage },
  { key: 'due', sortValue: dev => dev.due },
];
function DevelopmentThumb({file,dev,size}:{file:MistFile|undefined;dev:MistDev;size?:'sm'}){const image=useWorkspaceImage(file,'cutout-thumb');return <Thumb {...(image.src?{src:image.src}:developmentDomain(dev.values)==='fabric'?{icon:Layers}:{src:IMG[dev.img]})} size={size}/>;}
export function developmentDueDays(value:string,now=businessNow()):number|null {
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);if(!match)return null;
  const [year,month,day]=match.slice(1).map(Number),date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return null;
  const [nowYear,nowMonth,nowDay]=businessDate(now).split('-').map(Number);
  return Math.round((date.getTime()-Date.UTC(nowYear,nowMonth-1,nowDay))/86_400_000);
}
export function developmentDueText(value:string,now=businessNow()) {const days=developmentDueDays(value,now);return days===null?'日期待确认':days===0?'今天':days>0?`${days} 天后`:`逾期 ${-days} 天`;}
const late=(value:string)=>{const days=developmentDueDays(value);return days!==null&&days<0;};
/** 三个页签的数量与各自未筛选列表一致：开发案按保存的业务线计数（草稿单独以「草稿 N」显示），寻样按寻样任务计数。 */
export function developmentTabCounts(devs:ReadonlyArray<Pick<MistDev,'values'>>,drafts:ReadonlyArray<{values:MistDev['values']}>,fabrics:ReadonlyArray<unknown>):Record<DevelopmentListTab,number>&{drafts:Record<'garment'|'fabric',number>} {
  const count=(rows:ReadonlyArray<{values:MistDev['values']}>,domain:'garment'|'fabric')=>rows.filter(row=>developmentDomain(row.values)===domain).length;
  return {garment:count(devs,'garment'),fabric:count(devs,'fabric'),sourcing:fabrics.length,drafts:{garment:count(drafts,'garment'),fabric:count(drafts,'fabric')}};
}

export function isDevWritableInScope(
  dev: MistDev | null | undefined,
  state: MistState | null | undefined,
  access: MistWorkspaceAccess | null | undefined,
  meId?: string,
): boolean {
  const manageable = access?.manageableCustomerIds;
  if (!dev) return false;
  if (!state || !Array.isArray(manageable)) return true;
  if (dev.customerId && manageable.includes(dev.customerId)) return true;
  if (meId && dev.ownerId === meId) return true;
  const inTeamViews = (kind: string, recId?: string) =>
    Boolean(recId && Object.values(access?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === recId)));
  if (inTeamViews('development', dev.id)) return true;
  return (state.crm?.opportunities ?? []).some(
    o => ((Boolean(meId) && o.ownerId === meId) || inTeamViews('opportunity', o.id)) && (o.devIds ?? []).includes(dev.id),
  );
}

/** 当前页签来自路由；切换页签时整页筛选状态随 key 重建，品类、负责人、客户、发起方、阶段、搜索词和页码一并重置。 */
export function DevListPage(){
  const {route}=useNav();const {state,workspace}=useMistWorkspace();const session=useOptionalMistSession();
  const tab:DevelopmentListTab=route.section?developmentListTab(route.section):(preferredDomain({userId:session?.user?.id,workspaceId:workspace?.id,state})||'garment');
  return <DevListTabPage key={tab} tab={tab} />;
}
type StageFilter=number|'draft';
type FabricFormState={name:string;request:string;ownerId:string;ownerName:string;due:string;answer:string;note:string;fileIds:string[];candidates:FabricCandidateDraft[];chosen:string;cancelReason:string};
const EMPTY_DEVS:MistDev[]=[];
const EMPTY_FABRICS:MistFabric[]=[];
const EMPTY_DRAFTS:MistState['drafts']=[];
const EMPTY_FABRIC_FORM:FabricFormState={name:'',request:'',ownerId:'',ownerName:'',due:'',answer:'',note:'',fileIds:[],candidates:[],chosen:'',cancelReason:''};
const fabricFormSnapshot=(form:FabricFormState)=>JSON.stringify({
  name:form.name,
  request:form.request,
  ownerId:form.ownerId,
  due:form.due,
  answer:form.answer,
  note:form.note,
  fileIds:form.fileIds,
  candidates:form.candidates.map(c=>({
    supplierId:c.supplierId||'',
    article:c.article||'',
    productId:c.productId||'',
    price:c.price||'',
    currency:c.currency||'',
    moq:c.moq||'',
    leadDays:c.leadDays||'',
    note:c.note||'',
  })),
  chosen:form.chosen,
  cancelReason:form.cancelReason,
});

const validRevision=(revision:unknown):number|undefined=>typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>=0?revision:undefined;

function DevListTabPage({tab}:{tab:DevelopmentListTab}){
  const locale=useInterfaceLanguage();
  const englishReady=isEnglishCatalogueLoaded();
  const {go,route}=useNav();const {state,loading,error,run,uploadFile,downloadFile,pending,pendingCreate,recover,saving,workspace,getLiveRevision}=useMistWorkspace();const hasPending=Boolean(pending||pendingCreate);const toast=useToast();const session = useOptionalMistSession();const canWrite=!!session?.hasPermission('products:write');const canReadSuppliers=!session||session.hasPermission('suppliers:read');const canReadCustomers=!session||session.hasPermission('relations:read');const canEditCandidatePrice=!session||session.hasPermission('procurement:write')||session.hasPermission('reports:admin');const members=workspaceMembers(workspace,state,session?.user);
  const liveStateRef=React.useRef(state);liveStateRef.current=state;
  const hiddenCounterparties=React.useMemo(()=>collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers}),[state,canReadCustomers,canReadSuppliers]);
  const maskDevText=React.useCallback((raw?:string)=>(raw&&hiddenCounterparties.length?replaceHiddenCounterpartyNames(raw,hiddenCounterparties):(raw||'')),[hiddenCounterparties]);
  const stripDevHiddenForSearch=React.useCallback((raw?:string)=>(raw&&hiddenCounterparties.length?replaceHiddenCounterpartyNames(raw,hiddenCounterparties,''):(raw||'')),[hiddenCounterparties]);
  const [q,setQ]=React.useState(''),[stage,setStage]=React.useState<StageFilter>(-1),[owner,setOwner]=React.useState('all'),[customer,setCustomer]=React.useState(route.customerId||'all'),[initiator,setInitiator]=React.useState('all'),[category,setCategory]=React.useState('all'),[mode,setMode]=React.useState<'list'|'board'>('list'),[selected,setSelected]=React.useState<string|null>(null),[sort,setSort]=React.useState<DataTableSort|null>(null),[busy,setBusy]=React.useState(false),[failure,setFailure]=React.useState('');
  const domain=tab==='sourcing'?null:tab,tabConfig=DEVELOPMENT_LIST_TABS.find(item=>item.value===tab)!;
  const [fabricOpen,setFabricOpen]=React.useState(false),[fabricId,setFabricId]=React.useState<string|null>(null),[fabricForm,setFabricForm]=React.useState<FabricFormState>(EMPTY_FABRIC_FORM),[fabricInitialSnapshot,setFabricInitialSnapshot]=React.useState<string|null>(null);
  const workspaceScopeKey=JSON.stringify([session?.sessionKey??'',session?.user?.id??'',session?.user?.companyId??'',workspace?.id??'']);
  const scopeKey=JSON.stringify([workspaceScopeKey,tab]);
  const workspaceRevision=validRevision(workspace?.revision);
  const workspaceRevisionRef=React.useRef(workspaceRevision);
  const live=React.useRef(false),busyRef=React.useRef(false);
  const scopeEpochRef=React.useRef(0),activeWorkspaceScopeRef=React.useRef(workspaceScopeKey),activeScopeRef=React.useRef(scopeKey);
  const lastReceiptRevisionRef=React.useRef<number|undefined>(undefined),consumedRevisionRef=React.useRef<number|undefined>(undefined);
  const fabricDialogRevisionRef=React.useRef<number|undefined>(undefined);
  const computeLiveRevision=()=>{
    const liveGetter=validRevision(getLiveRevision?.());
    const fromWorkspace=workspaceRevisionRef.current!==undefined&&liveGetter!==undefined?Math.max(workspaceRevisionRef.current,liveGetter):(liveGetter??workspaceRevisionRef.current);
    const fromReceipt=lastReceiptRevisionRef.current;
    const candidate=fromWorkspace!==undefined&&fromReceipt!==undefined?Math.max(fromWorkspace,fromReceipt):(fromReceipt??fromWorkspace);
    const consumed=consumedRevisionRef.current;
    if(candidate!==undefined&&consumed!==undefined&&candidate<=consumed)return undefined;
    return candidate;
  };
  const noteReceiptRevision=(result:unknown,usedRevision:number|undefined)=>{
    if(usedRevision===undefined&&workspaceRevisionRef.current===undefined)return;
    const rev=validRevision((result as {revision?:unknown}|null)?.revision);
    if(rev!==undefined){
      lastReceiptRevisionRef.current=lastReceiptRevisionRef.current===undefined?rev:Math.max(lastReceiptRevisionRef.current,rev);
      if(consumedRevisionRef.current!==undefined&&rev>consumedRevisionRef.current)consumedRevisionRef.current=undefined;
      return;
    }
    if(usedRevision!==undefined){
      consumedRevisionRef.current=consumedRevisionRef.current===undefined?usedRevision:Math.max(consumedRevisionRef.current,usedRevision);
    }
  };
  const runWithRevision=(command:Parameters<typeof run>[0],expectedRevision:number|undefined)=>expectedRevision!==undefined?run(command,{expectedRevision}):run(command);
  React.useEffect(()=>{live.current=true;return()=>{live.current=false;scopeEpochRef.current+=1;};},[]);
  const devs=state?.devs??EMPTY_DEVS,fabrics=state?.fabrics??EMPTY_FABRICS,drafts=state?.drafts??EMPTY_DRAFTS;
  const tabCounts=React.useMemo(()=>developmentTabCounts(devs,drafts,fabrics),[devs,devs.length,drafts,drafts.length,fabrics,fabrics.length]);
  const {fileById,imageFileByDevId}=React.useMemo(()=>{
    const files=new Map<string,MistFile>();
    for(const f of state?.files??[])if(!files.has(f.id))files.set(f.id,f);
    const versionById=new Map<string,MistState['versions'][number]>();
    for(const v of state?.versions??[])if(!versionById.has(v.id))versionById.set(v.id,v);
    const firstImage=(ids?:string[])=>{
      if(!ids?.length)return undefined;
      for(const id of ids){const f=files.get(id);if(f?.mimeType?.startsWith('image/'))return f;}
      return undefined;
    };
    const byDev=new Map<string,MistFile|undefined>();
    for(const dev of devs){
      const version=dev.currentVersionId?versionById.get(dev.currentVersionId):undefined;
      byDev.set(dev.id,firstImage(version?.fileIds)||firstImage(dev.fileIds));
    }
    return{fileById:files,imageFileByDevId:byDev};
  },[devs,devs.length,state?.versions,state?.versions?.length,state?.files,state?.files?.length]);
  const {domainDevs,domainDrafts,categories}=React.useMemo(()=>{
    const dDevs=domain?devs.filter(dev=>developmentDomain(dev.values)===domain):EMPTY_DEVS;
    const dDrafts=domain?drafts.filter(draft=>developmentDomain(draft.values)===domain):EMPTY_DRAFTS;
    const cats=[...new Set([...dDevs.map(dev=>dev.values.category),...dDrafts.map(draft=>draft.values.category)].filter(Boolean))];
    return{domainDevs:dDevs,domainDrafts:dDrafts,categories:cats};
  },[devs,devs.length,drafts,drafts.length,domain]);
  const {customerById,customerIdByUniqueName,customerOptions}=React.useMemo(()=>{
    const list=state?.customers??[];
    const byId=new Map<string,typeof list[number]>();
    const nameCounts=new Map<string,number>();
    for(const item of list){
      if(item.id)byId.set(item.id,item);
      addToMap(nameCounts,item.name,1);
    }
    const uniqueByName=new Map<string,string>();
    for(const item of list){
      if(item.id&&nameCounts.get(item.name)===1)uniqueByName.set(item.name,item.id);
    }
    const options=canReadCustomers?list.filter(item=>!!item.id).map(item=>({
      value:item.id,
      label: mapNumber(nameCounts, item.name) > 1 ? `${item.name} · ${item.id}` : item.name,
      preserveLabel: true,
    })):[];
    return{customerById:byId,customerIdByUniqueName:uniqueByName,customerOptions:options};
  },[state?.customers,state?.customers?.length,canReadCustomers]);
  React.useEffect(()=>{if(!canReadCustomers&&customer!=='all')setCustomer('all');},[canReadCustomers,customer]);
  const needle=q.trim().toLowerCase(),drafting=stage==='draft';
  const effectiveCustomer=canReadCustomers?customer:'all';
  // 同一套筛选口径：阶段计数、草稿计数与列表都基于同一组负责人 / 客户 / 发起方 / 品类 / 搜索条件。
  const scoped=React.useMemo(
    ()=>domainDevs.filter(dev=>(owner==='all'||dev.ownerId===owner)&&(effectiveCustomer==='all'||dev.customerId===effectiveCustomer)&&(initiator==='all'||developmentInitiator(dev.values)===initiator)&&(category==='all'||dev.values.category===category)&&(!needle||`${stripDevHiddenForSearch(dev.name)}${dev.code}${stripDevHiddenForSearch(dev.style)}`.toLowerCase().includes(needle))),
    [domainDevs,owner,effectiveCustomer,initiator,category,needle,stripDevHiddenForSearch],
  );
  const stageCounts=React.useMemo(()=>{
    const counts=STAGES.map(()=>0);
    for(const dev of scoped)if(dev.stage>=0&&dev.stage<counts.length)counts[dev.stage]++;
    return counts;
  },[scoped]);
  const filtered=React.useMemo(
    ()=>scoped.filter(dev=>typeof stage!=='number'||stage<0||dev.stage===stage),
    [scoped,stage],
  );
  const filteredByStage=React.useMemo(()=>{
    const buckets:MistDev[][]=STAGES.map(()=>[]);
    for(const dev of filtered)if(dev.stage>=0&&dev.stage<buckets.length)buckets[dev.stage].push(dev);
    return buckets;
  },[filtered]);
  const draftRows=React.useMemo(
    ()=>domainDrafts.filter(draft=>{
      const matchesCustomer=effectiveCustomer==='all'||(()=>{
        const raw=draft.values.customer;
        if(!raw)return false;
        const resolved=customerById.has(raw)?raw:customerIdByUniqueName.get(raw);
        return (resolved??raw)===effectiveCustomer;
      })();
      return matchesCustomer&&(initiator==='all'||developmentInitiator(draft.values)===initiator)&&(category==='all'||draft.values.category===category)&&(!needle||`${stripDevHiddenForSearch(draft.values.name)}${stripDevHiddenForSearch(draft.values.style)}${canReadCustomers?draft.values.customer:''}`.toLowerCase().includes(needle));
    }),
    [domainDrafts,effectiveCustomer,customerById,customerIdByUniqueName,initiator,category,needle,canReadCustomers,stripDevHiddenForSearch],
  );
  const fabricRows=React.useMemo(
    ()=>fabrics.filter(fabric=>(owner==='all'||fabric.ownerId===owner)&&(!needle||`${stripDevHiddenForSearch(fabric.name)}${fabric.code}${stripDevHiddenForSearch(fabric.request)}${stripDevHiddenForSearch(fabric.answer)}`.toLowerCase().includes(needle))),
    [fabrics,fabrics.length,owner,needle,stripDevHiddenForSearch],
  );
  const sortedFiltered=React.useMemo(()=>sortTableRows(filtered,DEV_SORT_COLUMNS,sort),[filtered,sort]);
  const devPageFilterKey=JSON.stringify([workspace?.id??'',session?.sessionKey??session?.user?.id??'',tab,q,stage,owner,customer,initiator,category]);
  const {page:currentPage,pages,start:pageStart,end:pageEnd,setPage}=useTablePagination(sortedFiltered.length,devPageFilterKey,10);
  const rows=sortedFiltered.slice(pageStart,pageEnd),sel=rows.find(dev=>dev.id===selected)||rows[0];
  const fabricPageFilterKey=JSON.stringify([workspace?.id??'',session?.sessionKey??session?.user?.id??'',tab,q,owner]);
  const {page:fabricPage,pages:fabricPages,start:fabricStart,end:fabricEnd,setPage:setFabricPage}=useTablePagination(fabricRows.length,fabricPageFilterKey,20);
  const pagedFabricRows=fabricRows.slice(fabricStart,fabricEnd);
  const draftPageFilterKey=JSON.stringify([workspace?.id??'',session?.sessionKey??session?.user?.id??'',tab,stage,q,customer,initiator,category]);
  const {page:draftPage,pages:draftPages,start:draftStart,end:draftEnd,setPage:setDraftPage}=useTablePagination(draftRows.length,draftPageFilterKey,20);
  const pagedDraftRows=draftRows.slice(draftStart,draftEnd);
  const switchTab=(next:DevelopmentListTab)=>{if(next===tab)return;const target=developmentListTarget(next);go(target.view,target.id,target.target);};
  const create=()=>{if(!canWrite)return;const target=developmentCreateTarget(tab);go(target.view,target.id,target.target);};
  const chooseStage=(value:StageFilter)=>{setStage(value);setSelected(null);if(value==='draft'){setOwner('all');setMode('list');}};
  const clearFilters=()=>{setStage(-1);setQ('');setOwner('all');setCustomer('all');setInitiator('all');setCategory('all');};
  const clearDraftFilters=()=>{setQ('');setOwner('all');setCustomer('all');setInitiator('all');setCategory('all');};
  const mediaFile=sel?imageFileByDevId.get(sel.id):undefined,image=useWorkspaceImage(mediaFile,'cutout-display'),picture=image.src,pictureError=image.failed;
  const open=(dev:MistDev)=>go('development/detail',dev.id,{versionId:dev.currentVersionId||undefined});
  // ≤1180px 不显示预览栏：点按一行直接打开开发案（触屏没有双击）。
  const compact=useCompactLayout();
  const {owners,ownerNameCounts}=React.useMemo(()=>{
    const map=new Map<string,string>();
    for(const item of (tab==='sourcing'?fabrics:domainDevs))if(item.ownerId)map.set(item.ownerId,item.owner);
    const list=[...map.entries()];
    const nameCounts=new Map<string,number>();
    for(const [,name] of list)addToMap(nameCounts,name,1);
    return{owners:list,ownerNameCounts:nameCounts};
  },[tab,fabrics,domainDevs]);
  const selectedFabric=fabrics.find(fabric=>fabric.id===fabricId);
  const isFabricProtected=React.useCallback((f?:MistFabric)=>Boolean(
    f&&(!canReadCustomers||!canReadSuppliers)&&(
      maskDevText(f.name)!==(f.name||'')
      ||maskDevText(f.request)!==(f.request||'')
      ||maskDevText(f.answer)!==(f.answer||'')
      ||(f.candidates||[]).some(c=>maskDevText(c.article)!==(c.article||'')||maskDevText(c.note)!==(c.note||''))
    ),
  ),[canReadCustomers,canReadSuppliers,maskDevText]);
  const fabricProtected=isFabricProtected(selectedFabric);
  const sourcingEnded=!!(selectedFabric?.confirmed||selectedFabric?.cancelled);
  const sourcingEditable=canWrite&&!sourcingEnded&&!fabricProtected;
  const hasMaskedSavedCandidates=Boolean(selectedFabric?.candidates?.some(c=>c.priceMasked));
  const canEditCandidates=sourcingEditable&&canReadSuppliers&&(canEditCandidatePrice||!hasMaskedSavedCandidates);
  const initialCandidatesRef=React.useRef<string>('');
  const fabricSelfUploadStepsRef=React.useRef(0);
  const candidatesSnapshot=(list:FabricCandidateDraft[])=>JSON.stringify(list.map(c=>({
    supplierId:c.supplierId||'',
    article:c.article||'',
    productId:c.productId||'',
    price:c.price||'',
    currency:c.currency||'',
    moq:c.moq||'',
    leadDays:c.leadDays||'',
    note:c.note||'',
  })));
  const fabricDemandIncomplete=!fabricForm.name.trim()||!fabricForm.request.trim()||!fabricForm.ownerId||!fabricForm.due.trim();
  const fabricDirty=Boolean(fabricOpen&&sourcingEditable&&!hasPending&&fabricInitialSnapshot!==null&&fabricFormSnapshot(fabricForm)!==fabricInitialSnapshot);
  const fabricUnsaved=useUnsavedGuard({dirty:fabricDirty});
  const sourcingCreate=tab==='sourcing'&&route.id===SOURCING_CREATE_ID,sourcingOpened=React.useRef(false);
  React.useLayoutEffect(()=>{
    live.current=true;
    workspaceRevisionRef.current=workspaceRevision;
    if(activeWorkspaceScopeRef.current!==workspaceScopeKey){
      activeWorkspaceScopeRef.current=workspaceScopeKey;
      lastReceiptRevisionRef.current=undefined;
      consumedRevisionRef.current=undefined;
    }
    if(workspaceRevision!==undefined&&consumedRevisionRef.current!==undefined&&workspaceRevision>consumedRevisionRef.current){
      consumedRevisionRef.current=undefined;
    }
    if(activeScopeRef.current!==scopeKey){
      activeScopeRef.current=scopeKey;
      scopeEpochRef.current+=1;
      fabricDialogRevisionRef.current=undefined;
      fabricSelfUploadStepsRef.current=0;
      busyRef.current=false;
      setBusy(false);
      setFailure('');
      setFabricOpen(false);
      setFabricId(null);
      setFabricForm(EMPTY_FABRIC_FORM);
      setFabricInitialSnapshot(null);
      sourcingOpened.current=false;
      fabricUnsaved.restore();
    }
  },[workspaceScopeKey,workspaceRevision,scopeKey,fabricUnsaved.restore]);
  /** 从「新建面料寻样」进入时，关闭表单回到寻样列表，避免刷新后重复打开。 */
  const closeFabricImmediate=()=>{fabricDialogRevisionRef.current=undefined;fabricSelfUploadStepsRef.current=0;setFabricOpen(false);setFabricInitialSnapshot(null);if(sourcingCreate){const target=developmentListTarget('sourcing');go(target.view,target.id,target.target);}};
  const requestCloseFabric=()=>{if(!busy&&!busyRef.current)fabricUnsaved.guard(closeFabricImmediate);};
  const writeLocked=busy||saving||hasPending;
  const devAccess=workspace?.access;
  const meId=session?.user?.id||'';
  const isDevWritable=React.useCallback(
    (dev:MistDev)=>isDevWritableInScope(dev,state,devAccess,meId),
    [state,devAccess,meId],
  );
  const move=async(id:string,column:string)=>{if(!canWrite||busyRef.current||saving||hasPending)return;const targetDev=devs.find(d=>d.id===id);if(!targetDev||!isDevWritable(targetDev))return;const capturedRevision=computeLiveRevision(),capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>live.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;busyRef.current=true;setBusy(true);setFailure('');try{const receipt=await runWithRevision({type:'development.move',payload:{devId:id,stage:Number(column)}},capturedRevision);if(isSameScope()){noteReceiptRevision(receipt,capturedRevision);toast(`已更新开发阶段：${STAGES[Number(column)]}`);}}catch(cause){if(isSameScope())setFailure(cause instanceof Error?cause.message:'阶段未变更');}finally{if(scopeEpochRef.current===capturedEpoch){busyRef.current=false;if(live.current)setBusy(false);}}};
  React.useEffect(()=>{
    if(!fabricOpen||!selectedFabric||!fabricProtected||busy||saving||hasPending)return;
    const maskedForm:FabricFormState={
      ...fabricForm,
      name:maskDevText(selectedFabric.name),
      request:maskDevText(selectedFabric.request),
      answer:maskDevText(selectedFabric.answer),
    };
    if(maskedForm.name!==fabricForm.name||maskedForm.request!==fabricForm.request||maskedForm.answer!==fabricForm.answer){
      setFabricForm(maskedForm);
      setFabricInitialSnapshot(fabricFormSnapshot(maskedForm));
    }
  },[fabricOpen,selectedFabric,fabricProtected,busy,saving,hasPending,maskDevText]);
  const showFabric=(fabric?:MistFabric)=>{if(!fabric&&!canWrite)return;const protectedRow=isFabricProtected(fabric);const nextCandidates=(fabric?.candidates||[]).map(({id:_id,supplier:_s,...c})=>c);const nextForm:FabricFormState={name:protectedRow?maskDevText(fabric?.name):fabric?.name||'',request:protectedRow?maskDevText(fabric?.request):fabric?.request||'',ownerId:fabric?.ownerId||defaultMemberId(members,session?.user?.id),ownerName:fabric?.owner||'',due:fabric?.due||'',answer:protectedRow?maskDevText(fabric?.answer):fabric?.answer||'',note:'',fileIds:fabric?.fileIds||[],candidates:nextCandidates,chosen:fabric?.chosenCandidateId||fabric?.candidates?.[0]?.id||'',cancelReason:''};fabricDialogRevisionRef.current=computeLiveRevision();fabricSelfUploadStepsRef.current=0;initialCandidatesRef.current=candidatesSnapshot(nextCandidates);setFabricId(fabric?.id||null);setFabricForm(nextForm);setFabricInitialSnapshot(fabricFormSnapshot(nextForm));fabricUnsaved.restore();setFailure('');setFabricOpen(true);};
  const saveFabric=async(action:'create'|'answer'|'approve'|'return'|'update'|'cancel')=>{if(!canWrite||busyRef.current||saving||hasPending)return;
    if(fabricId&&fabricProtected){setFailure('当前寻样含隐藏往来方信息，请使用具备对应查看权限的账号编辑');return;}
    const trimmedDue=fabricForm.due.trim();
    if((action==='create'||action==='update')&&!isCalendarDay(trimmedDue)){setFailure('目标日期格式无效');return;}
    if(fabricId){
      const liveState=liveStateRef.current;
      const liveFabric=liveState?.fabrics?.find(f=>f.id===fabricId);
      if(liveState&&(!liveFabric||liveFabric.confirmed||liveFabric.cancelled)){setFailure('寻样任务状态已更新，请刷新后核对');return;}
      if(action==='approve'){
        const activeFabric=liveFabric??selectedFabric;
        const chosenId=fabricForm.chosen||activeFabric?.chosenCandidateId||activeFabric?.candidates?.[0]?.id;
        const chosenCand=chosenId?activeFabric?.candidates?.find(c=>c.id===chosenId):undefined;
        const day=supplierBusinessDay(businessNow());
        if(chosenCand?.supplierId&&liveState){
          const sup=(liveState.market?.suppliers||[]).find(s=>s.id===chosenCand.supplierId);
          if(sup&&(isServiceSupplier(sup)||(sup.status&&supplierUnavailableReason(sup,day)))){setFailure('所选候选供应商已停用或不可用，不能确认寻样结果');return;}
          if(supplierRelationArchivedReason(liveState,chosenCand.supplierId,!canReadSuppliers)){setFailure('所选候选供应商已停用或不可用，不能确认寻样结果');return;}
          const held=relationHoldReason(liveState,{supplierId:chosenCand.supplierId},!canReadSuppliers);
          if(held){setFailure(held);return;}
        }
        if(chosenCand?.productId&&liveState){
          const prod=(liveState.market?.products||[]).find(p=>p.id===chosenCand.productId);
          if(!prod||prod.status!=='active'||prod.category!=='fabric'){setFailure('所选候选面料档案已归档或不存在，不能确认寻样结果');return;}
        }
      }
    }
    const capturedRevision=fabricDialogRevisionRef.current,liveRev=computeLiveRevision(),effectiveRevision=capturedRevision!==undefined&&fabricSelfUploadStepsRef.current>0&&liveRev===capturedRevision+fabricSelfUploadStepsRef.current?liveRev:capturedRevision,capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>live.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;busyRef.current=true;setBusy(true);setFailure('');const wasDirty=fabricDirty;fabricUnsaved.release();try{
    let receipt:unknown;
    if(action==='create')receipt=await runWithRevision({type:'fabric.create',payload:{name:fabricForm.name,request:fabricForm.request,ownerId:fabricForm.ownerId,due:trimmedDue}},effectiveRevision);
    else if(action==='answer'&&fabricId){
      const validCandidates=fabricForm.candidates.filter(c=>c.supplierId&&c.article.trim()).map(c=>canEditCandidatePrice?{...c,currency:((c.currency||'').trim()||'CNY').toUpperCase()}:{...c,price:'',currency:((c.currency||'').trim()||'CNY').toUpperCase()});
      const candidatesChanged=candidatesSnapshot(fabricForm.candidates)!==initialCandidatesRef.current;
      const includeCandidates=canEditCandidates&&(candidatesChanged||(!fabricForm.answer.trim()&&validCandidates.length>0));
      if(includeCandidates){
        const candErr=validateFabricCandidateRows(validCandidates,canEditCandidatePrice);
        if(candErr){if(isSameScope()){fabricUnsaved.restore();setFailure(candErr);}return;}
        const curState=liveStateRef.current;
        if(curState){
          const day=supplierBusinessDay(businessNow());
          for(const cand of validCandidates){
            const sup=(curState.market?.suppliers||[]).find(s=>s.id===cand.supplierId);
            if(sup&&(isServiceSupplier(sup)||(sup.status&&supplierUnavailableReason(sup,day)))){
              if(isSameScope()){fabricUnsaved.restore();setFailure('所选候选供应商已停用或不可用，请重新选择');}
              return;
            }
            if(supplierRelationArchivedReason(curState,cand.supplierId,!canReadSuppliers)){
              if(isSameScope()){fabricUnsaved.restore();setFailure('所选候选供应商已停用或不可用，请重新选择');}
              return;
            }
            const held=relationHoldReason(curState,{supplierId:cand.supplierId},!canReadSuppliers);
            if(held){
              if(isSameScope()){fabricUnsaved.restore();setFailure(held);}
              return;
            }
            if(cand.productId){
              const prod=(curState.market?.products||[]).find(p=>p.id===cand.productId);
              if(!prod||prod.status!=='active'||prod.category!=='fabric'){
                if(isSameScope()){fabricUnsaved.restore();setFailure('所选候选面料档案已归档或不可用，请重新选择');}
                return;
              }
            }
          }
        }
      }
      receipt=await runWithRevision({type:'fabric.answer',payload:{id:fabricId,answer:fabricForm.answer,fileIds:fabricForm.fileIds,...(includeCandidates?{candidates:validCandidates}:{})}},effectiveRevision);
    }
    else if(action==='update'&&fabricId)receipt=await runWithRevision({type:'fabric.update',payload:{id:fabricId,name:fabricForm.name,request:fabricForm.request,ownerId:fabricForm.ownerId,due:trimmedDue}},effectiveRevision);
    else if(action==='cancel'&&fabricId)receipt=await runWithRevision({type:'fabric.cancel',payload:{id:fabricId,reason:fabricForm.cancelReason}},effectiveRevision);
    else if(fabricId)receipt=await runWithRevision({type:'fabric.confirm',payload:{id:fabricId,approved:action==='approve',note:fabricForm.note,...(action==='approve'&&fabricForm.chosen?{candidateId:fabricForm.chosen}:{})}},effectiveRevision);
    if(isSameScope()){noteReceiptRevision(receipt,effectiveRevision);closeFabricImmediate();if(!wasDirty)fabricUnsaved.restore();toast(action==='create'?'寻样任务已创建':action==='answer'?'寻样答复已保存':action==='approve'?'寻样结果已确认':action==='update'?'寻样需求已修改':action==='cancel'?'寻样已取消':'已提交补充要求');}
  }catch(cause){if(isSameScope()){const errObj=cause as {status?:unknown;statusCode?:unknown;code?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){fabricSelfUploadStepsRef.current=0;consumedRevisionRef.current=undefined;fabricDialogRevisionRef.current=computeLiveRevision();}fabricUnsaved.restore();setFailure(cause instanceof Error?cause.message:'寻样操作失败');}}finally{if(scopeEpochRef.current===capturedEpoch){busyRef.current=false;if(live.current)setBusy(false);}}};
  React.useEffect(()=>{if(canWrite&&sourcingCreate&&state&&!sourcingOpened.current){sourcingOpened.current=true;showFabric();}},[sourcingCreate,state,canWrite]);
  const uploadAnswer=async(files:File[])=>{if(!canWrite||busyRef.current||saving||hasPending)return;const capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>live.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;busyRef.current=true;setBusy(true);setFailure('');try{for(const file of files){const saved=await uploadFile(file);if(isSameScope()){fabricSelfUploadStepsRef.current+=1;setFabricForm(form=>({...form,fileIds:[...new Set([...form.fileIds,saved.id])]}));}}}catch(cause){if(isSameScope())setFailure(cause instanceof Error?cause.message:'上传失败');}finally{if(scopeEpochRef.current===capturedEpoch){busyRef.current=false;if(live.current)setBusy(false);}}};
  const recoverWrite=async()=>{if(!pending||busyRef.current)return;const original=pending,capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>live.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;busyRef.current=true;setBusy(true);try{const receipt=await recover();if(!receipt||!isSameScope())return;if(original.kind==='upload'){noteReceiptRevision(receipt,validRevision(original.expectedRevision));if(fabricOpen)fabricSelfUploadStepsRef.current+=1;const id=receipt.result.fileId||receipt.result.id;if(id)setFabricForm(form=>({...form,fileIds:[...new Set([...form.fileIds,id])]}));}else{noteReceiptRevision(receipt,validRevision(original.expectedRevision));const wasDirty=fabricDirty;fabricUnsaved.release();closeFabricImmediate();if(!wasDirty)fabricUnsaved.restore();}setFailure('');toast('原操作结果已核对');}catch(cause){if(isSameScope())setFailure(String(cause));}finally{if(scopeEpochRef.current===capturedEpoch){busyRef.current=false;if(live.current)setBusy(false);}}};
  const recovery=pending?<Button loading={busy||saving} onClick={()=>void recoverWrite()}>{uiText("核对原操作结果")}</Button>:null;
  const columns:Column<MistDev>[]=React.useMemo(()=>[
    {key:'obj',header:'开发对象',width:'minmax(160px,2.2fr)',render:dev=><ObjectCell thumb={<DevelopmentThumb file={imageFileByDevId.get(dev.id)} dev={dev}/>} name={maskDevText(dev.name)} meta={<><Mono preserve>{maskDevText(dev.style)}</Mono> · {dev.code} · {developmentInitiatorLabel(dev.values)}</>} />,sortValue:DEV_SORT_COLUMNS[0].sortValue},
    {key:'owner',header:'负责人',width:'44px',hideOnMobile:true,render:dev=><Avatar name={dev.owner} identityKey={dev.ownerId} size="sm" />},
    {key:'stage',header:'阶段',width:'96px',hideOnMobile:true,render:dev=><><StageProgress total={5} current={dev.stage} label={uiText(STAGES[dev.stage])} /><span className="mist-cell-sub" style={{marginTop:7}}>{uiText(STAGES[dev.stage])} · {dev.ver}</span></>,sortValue:DEV_SORT_COLUMNS[1].sortValue},
    {key:'due',header:'目标日期',width:'68px',hideOnMobile:true,render:dev=>{const done=dev.stage>=STAGES.length-1;return <div className={!done&&late(dev.due)?'mist-cell-late':undefined}><b className="mist-cell-strong">{shortDate(dev.due)}</b>{!done&&<span className="mist-cell-sub">{uiText(developmentDueText(dev.due))}</span>}</div>;},sortValue:DEV_SORT_COLUMNS[2].sortValue},
    {key:'state',header:'当前状态',width:'100px',render:dev=><Pill tone={dev.tone}>{uiText(dev.state)}</Pill>},
    {key:'go',header:'',width:'16px',hideOnMobile:true,render:()=> <span className="mist-go"><Icon icon={ChevronRight} size="sm" /></span>},
  ],[imageFileByDevId,locale,englishReady,maskDevText]);
  const hasBaseRecords = !state ? true : !domain ? fabrics.length > 0 : drafting ? domainDrafts.length > 0 : domainDevs.length > 0;
  return <MistPage width={mode==='board'?'wide':undefined}>
    <PageHeader eyebrow={uiText("订单履约 · 开发")} title={uiText("开发与寻样")} actions={canWrite&&hasBaseRecords?<Button variant="primary" icon={Plus} disabled={!state||loading} data-ai-guide="development.create" data-ai-guide-label={uiText(tabConfig.create)} onClick={create}>{uiText(tabConfig.create)}</Button>:undefined} />
    <Tabs value={tab} onChange={value=>{if(value==='garment'||value==='fabric')rememberPreferredDomain(value,{userId:session?.user?.id,workspaceId:workspace?.id});switchTab(value);}} options={DEVELOPMENT_LIST_TABS.map(item=>({value:item.value,label:item.label,count:state?tabCounts[item.value]:undefined,guideKey:`development.tab.${item.value}`,guideLabel:uiText(item.label)}))} />
    {(failure||error)&&<FailureNotice title={"操作未完成"} detail={failure||error} />}
    {pending&&!saving&&<div className="mist-section"><Banner tone="warn" title={uiText("原操作结果尚待核对")} actions={recovery}>{uiText("已保留原请求，请先核对后再继续操作。")}</Banner></div>}
    {state&&domain&&mode!=='board'&&<Pipeline<StageFilter> value={stage} onChange={chooseStage} items={[{value:-1,label:'全部',count:scoped.length,color:'var(--mist-ink-2)'},...STAGES.map((label,index)=>({value:index,label,count:stageCounts[index],color:STAGE_COLORS[index]})),{value:'draft',label:'草稿',count:draftRows.length,color:'var(--mist-ink-3)'}]} />}
    <Toolbar right={domain&&!drafting?<Segmented ariaLabel={uiText("视图")} value={mode} onChange={value=>setMode(value as 'list'|'board')} options={[{value:'list',icon:List,ariaLabel:'列表视图',guideKey:'development.view.list',guideLabel:uiText('列表视图')},{value:'board',icon:Columns3,ariaLabel:'看板视图',guideKey:'development.view.board',guideLabel:uiText('看板视图')}]} />:undefined}>
      <span data-ai-guide="development.search" data-ai-guide-label={uiText("搜索开发案")} style={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}><SearchField value={q} onChange={setQ} placeholder={uiText(tab==='sourcing'?'面料需求、编号或答复':drafting?'草稿名称、客户款号或客户':'名称、客户款式或编号')} /></span>
      {!drafting&&<Dropdown label={uiText("负责人")} value={owner} onChange={setOwner} options={[{value:'all',label:'全部'},...owners.map(([id,name])=>({value:id,label:(ownerNameCounts.get(name)||0)>1?`${name} · ${id}`:name,preserveLabel:true}))]} />}
      {domain&&canReadCustomers&&<Dropdown label={uiText("客户")} value={customer} onChange={setCustomer} options={[{value:'all',label:'全部客户'},...customerOptions]} />}
      {domain&&<Dropdown label={uiText("发起方")} value={initiator} onChange={setInitiator} options={[{value:'all',label:'全部'},{value:'customer',label:'客户要求'},{value:'internal',label:'内部需求'}]} />}
      {domain&&<Dropdown label={uiText(domain==='fabric'?'面料分类':'品类')} value={category} onChange={setCategory} options={[{value:'all',label:'全部'},...categories.map(name=>({value:name,label:name}))]} />}
    </Toolbar>
    {!state?<EmptyState title={uiText(error?'读取失败':'正在读取记录')} compact/>:!domain?<Card data-dev-list><DataTable ariaLabel={uiText("面料寻样")} loading={loading} rows={pagedFabricRows} rowKey={fabric=>fabric.id} onRowClick={fabric=>showFabric(fabric)} columns={[
      {key:'n',header:'面料',width:'minmax(200px,2fr)',render:fabric=><ObjectCell thumb={<Thumb icon={Layers} />} name={maskDevText(fabric.name)} meta={<><Mono preserve>{fabric.code}</Mono> · {maskDevText(uiText(fabric.sub))}</>} />},
      {key:'o',header:'负责人',width:'60px',hideOnMobile:true,render:fabric=><Avatar name={fabric.owner} identityKey={fabric.ownerId} size="sm" />},
      {key:'d',header:'目标日期',width:'80px',hideOnMobile:true,render:fabric=><b className="mist-cell-strong">{shortDate(fabric.due)}</b>},
      {key:'s',header:'状态',width:'120px',render:fabric=><Pill tone={fabric.tone}>{uiText(fabric.state)}</Pill>},
    ]} empty={<EmptyState icon={SearchX} title={uiText(fabrics.length?'没有符合条件的寻样任务':'暂无面料寻样')} description={uiText(fabrics.length?'试试清除筛选或换个关键词':'在现有面料档案和供应商范围内发起寻样。')} action={fabrics.length?<TextLink onClick={clearFilters}>{uiText("清除筛选")}</TextLink>:canWrite?<Button variant="primary" icon={Plus} disabled={!state||loading} data-ai-guide="development.create" data-ai-guide-label={uiText(tabConfig.create)} onClick={create}>{uiText(tabConfig.create)}</Button>:undefined} />} footer={<><span>{fabricRows.length}{uiText(" 个寻样任务 · ")}{state?.settings.workspaceName||''}</span>{fabricPages>1&&<Pagination page={fabricPage} pages={fabricPages} onChange={setFabricPage} />}</>} /></Card>:mode==='board'?<div data-dev-list><Kanban columns={STAGES.map((label,index)=>({id:String(index),title:label,color:STAGE_COLORS[index],items:filteredByStage[index]}))} itemKey={dev=>dev.id} canMove={isDevWritable} onMove={!canWrite||writeLocked?undefined:(id,column)=>void move(id,column)} onOpen={open} renderCard={dev=><><div className="mist-row"><DevelopmentThumb file={imageFileByDevId.get(dev.id)} dev={dev} size="sm"/><div style={{minWidth:0}}><b>{maskDevText(dev.name)}</b><div className="mist-obj-meta"><Mono preserve>{dev.code}</Mono></div></div></div><div className="mist-kb-card-foot"><Pill tone={dev.tone}>{uiText(dev.state)}</Pill><span className="mist-spacer" /><Avatar name={dev.owner} identityKey={dev.ownerId} size="xs" />{shortDate(dev.due)}</div></>} /></div>:<>
      {drafting?<Card data-dev-list><DataTable ariaLabel={uiText(tabConfig.label+'草稿')} loading={loading} rows={pagedDraftRows} rowKey={draft=>draft.id} onRowClick={canWrite?draft=>go('development/new',draft.id,{section:developmentDomain(draft.values)}):undefined} columns={[
        {key:'name',header:'开发草稿',width:'minmax(200px,2fr)',render:draft=><ObjectCell thumb={<Thumb icon={Layers} />} name={maskDevText(draft.values.name)||'未命名草稿'} meta={maskDevText(draft.values.style)||(domain==='fabric'?'面料开发草稿':'待补客户款号')} />},
        {key:'customer',header:'客户',render:draft=>draft.values.customer?<span>{canReadCustomers?draft.values.customer:uiText('已隐藏')}</span>:uiText('待选择')},
        {key:'updated',header:'保存时间',render:draft=>businessWhen(draft.updatedAt)},
      ]} empty={<EmptyState icon={domainDrafts.length?SearchX:undefined} title={uiText(domainDrafts.length?'没有符合条件的草稿':'暂无'+tabConfig.label+'草稿')} description={uiText(domainDrafts.length?'试试清除筛选或换个关键词':'在'+tabConfig.create+'中保存草稿后，可在这里继续填写。')} action={domainDrafts.length?<TextLink onClick={clearDraftFilters}>{uiText("清除筛选")}</TextLink>:canWrite?<Button variant="primary" icon={Plus} disabled={!state||loading} data-ai-guide="development.create" data-ai-guide-label={uiText(tabConfig.create)} onClick={create}>{uiText(tabConfig.create)}</Button>:undefined} />} footer={<><span>{draftRows.length}{uiText(" 份草稿 · ")}{state?.settings.workspaceName||''}</span>{draftPages>1&&<Pagination page={draftPage} pages={draftPages} onChange={setDraftPage} />}</>} /></Card>:<>
      <div className="mist-split" data-dev-list><Card><DataTable ariaLabel={uiText(tabConfig.label+'案')} loading={loading} columns={columns} rows={rows} rowKey={dev=>dev.id} sort={sort} onSortChange={next=>{setSort(next);setPage(1);}} sortRowsExternally selectedKey={sel?.id} density="comfy" onRowClick={dev=>compact?open(dev):setSelected(dev.id)} onRowDoubleClick={open} empty={domainDevs.length?<EmptyState icon={SearchX} title={uiText("没有符合条件的开发案")} description={uiText("试试清除筛选或换个关键词")} action={<TextLink onClick={clearFilters}>{uiText("清除筛选")}</TextLink>} />:<EmptyState icon={Layers} title={uiText("暂无"+tabConfig.label+"案")} description={uiText(canWrite?'建立开发案后可跟进打样与确认':'当前账号仅只读，请联系业务建案')} action={canWrite?<Button variant="primary" icon={Plus} disabled={!state||loading} data-ai-guide="development.create" data-ai-guide-label={uiText(tabConfig.create)} onClick={create}>{uiText(tabConfig.create)}</Button>:undefined} />} footer={<><span>{filtered.length}{uiText(" 个")}{uiText(tabConfig.label)}{uiText("案 · ")}{state?.settings.workspaceName||''}</span><TextLink icon={Download} disabled={!sortedFiltered.length} onClick={()=>downloadDevelopmentCsv(sortedFiltered,tabConfig.label,canReadSuppliers,canReadCustomers,hiddenCounterparties)}>{uiText("导出")}</TextLink><Pagination page={currentPage} pages={pages} onChange={setPage} /></>} /></Card>
        <Card as="aside" className="mist-preview">{sel?<>{(mediaFile&&!picture)||developmentDomain(sel.values)==='fabric'&&!picture?<div className="mist-stage">{mediaFile&&!pictureError?<LoadingRows label="正在读取图片" rows={2} />:<EmptyState icon={Layers} title={uiText(mediaFile?'图片读取失败':'尚未上传实物图片')} description={mediaFile?.name?maskDevText(mediaFile.name):uiText('打开开发案查看准确版本与返样记录')} preserveDescription action={pictureError?<TextLink onClick={image.retry}>{uiText("重试")}</TextLink>:undefined} />}</div>:<ObjectStage src={picture||IMG[sel.img]||IMG.coat!} alt={maskDevText(sel.name)} preserveAlt topLeft={<Pill tone={sel.tone}>{sel.state}</Pill>} topRight={sel.ver} />}<div className="mist-preview-b"><div><span className="mist-mono mist-muted" style={{fontSize:12}}>{maskDevText(sel.style)}</span><div className="mist-h2" style={{fontSize:19,marginTop:4}}>{maskDevText(sel.name)}</div><p className="mist-sub" style={{fontSize:13,marginTop:8}}>{maskDevText(sel.goal)}</p></div><Facts items={[{label:'负责人',value:sel.owner},{label:'目标日期',value:shortDate(sel.due)},{label:'工厂',value:canReadSuppliers?sel.factory:uiText('已隐藏')},{label:'参与工厂',value:ui`${sel.fac} 家`}]} /><Button variant="primary" block iconRight={ArrowRight} onClick={()=>open(sel)}>{uiText("打开开发案")}</Button></div></>:<EmptyState icon={Layers} title={uiText("开发案预览")} description={uiText("从列表选择开发对象")} />}</Card>
      </div>
      </>}
    </>}
    <Dialog open={fabricOpen} onClose={requestCloseFabric} width={fabricId?680:undefined} title={uiText(fabricId?'面料寻样详情':'新建面料寻样')} description={selectedFabric?.code} preserveDescription footer={<>{recovery}<Button variant="quiet" disabled={busy} onClick={requestCloseFabric}>{uiText("关闭")}</Button>{canWrite&&(fabricId?<>{!sourcingEnded&&!fabricProtected&&<><Button variant="quiet" disabled={writeLocked||!fabricForm.cancelReason.trim()} data-ai-sensitive="true" onClick={()=>void saveFabric('cancel')}>{uiText("取消寻样")}</Button><Button variant="quiet" disabled={writeLocked||fabricDemandIncomplete} data-ai-sensitive="true" onClick={()=>void saveFabric('update')}>{uiText("保存需求修改")}</Button><Button variant="quiet" loading={busy} disabled={writeLocked||(!fabricForm.answer.trim()&&!(canEditCandidates&&fabricForm.candidates.some(c=>c.supplierId&&c.article.trim())))} data-ai-sensitive="true" onClick={()=>void saveFabric('answer')}>{uiText("保存寻样答复")}</Button><Button variant="quiet" disabled={writeLocked||!fabricForm.note.trim()} data-ai-sensitive="true" onClick={()=>void saveFabric('return')}>{uiText("补充要求")}</Button><Button variant="primary" loading={busy} disabled={writeLocked||(!selectedFabric?.answer&&!selectedFabric?.candidates?.length)} data-ai-sensitive="true" onClick={()=>void saveFabric('approve')}>{uiText("确认结果")}</Button></>}</>:<Button variant="primary" loading={busy} disabled={writeLocked||fabricDemandIncomplete} onClick={()=>void saveFabric('create')}>{uiText("创建寻样任务")}</Button>)}</>}>
      {failure&&<Banner tone="bad" title={uiText("寻样操作未完成")} preserveText>{uiText(failure)}</Banner>}
      <FormGrid>
        <Field label={uiText("面料需求")} required><TextInput readOnly={!sourcingEditable} disabled={writeLocked} value={fabricForm.name} onChange={event=>setFabricForm(form=>({...form,name:event.target.value}))} /></Field>
        <Field label={uiText("负责人")} required>{fabricId&&(sourcingEnded||fabricProtected)?<TextInput readOnly disabled={writeLocked} value={fabricForm.ownerName} />:<Select disabled={!canWrite||writeLocked} aria-label={uiText("负责人")} value={fabricForm.ownerId} placeholder={uiText("选择负责人")} onChange={event=>setFabricForm(form=>({...form,ownerId:event.target.value}))} options={memberSelectOptions(members)} />}</Field>
        <Field label={uiText("目标日期")} required><TextInput readOnly={!sourcingEditable} disabled={writeLocked} type="date" value={fabricForm.due} onChange={event=>setFabricForm(form=>({...form,due:event.target.value}))} /></Field>
        <Field label={uiText("具体要求")} full required><TextArea readOnly={!sourcingEditable} disabled={writeLocked} value={fabricForm.request} onChange={event=>setFabricForm(form=>({...form,request:event.target.value}))} /></Field>
        {fabricId&&<><Field label={uiText("寻样答复")} full><TextArea readOnly={!sourcingEditable} disabled={writeLocked} value={fabricForm.answer} onChange={event=>setFabricForm(form=>({...form,answer:event.target.value}))} /></Field><Field label={uiText("确认或补充说明")} full><TextArea readOnly={!sourcingEditable} disabled={writeLocked} value={fabricForm.note} onChange={event=>setFabricForm(form=>({...form,note:event.target.value}))} /></Field></>}
      </FormGrid>
      {fabricId&&<fieldset disabled={writeLocked} style={{border:0,padding:0,margin:0,minWidth:0}}><FabricCandidates state={state} rows={fabricForm.candidates} chosen={fabricForm.chosen} saved={selectedFabric?.candidates||[]} confirmedId={selectedFabric?.chosenCandidateId} readOnly={!sourcingEditable} canEditSuppliers={canReadSuppliers} canEditPrice={canEditCandidatePrice}
        onChange={candidates=>setFabricForm(form=>({...form,candidates}))} onChoose={chosen=>setFabricForm(form=>({...form,chosen}))} go={go} /></fieldset>}
      {fabricId&&sourcingEditable&&<Field label={uiText("取消原因")}><TextInput aria-label={uiText("取消原因")} disabled={writeLocked} value={fabricForm.cancelReason} onChange={event=>setFabricForm(form=>({...form,cancelReason:event.target.value}))} /></Field>}
      {selectedFabric?.cancelled&&<Banner tone="neutral" title={uiText("已取消")} preserveText>{maskDevText(selectedFabric.cancelled.reason)}</Banner>}
      {fabricId&&sourcingEditable&&<UploadZone disabled={writeLocked||!canWrite} hint={uiText("上传候选面料资料")} onFiles={files=>{if(!writeLocked&&canWrite)void uploadAnswer(files);}} />}
      {fabricForm.fileIds.map(id=>{const file=fileById.get(id);return file?<div className="mist-row mist-section" key={id}><FileName file={file} files={fabricForm.fileIds.map(x=>fileById.get(x))} formatName={maskDevText}/><TextLink disabled={busy} onClick={()=>void downloadFile({ ...file, name: maskDevText(file.name) }).catch(cause=>setFailure(String(cause)))}>{uiText("下载")}</TextLink>{sourcingEditable&&<TextLink disabled={writeLocked} onClick={()=>setFabricForm(form=>({...form,fileIds:form.fileIds.filter(item=>item!==id)}))}>{uiText("移除")}</TextLink>}</div>:<div className="mist-row mist-section" key={id}><span className="mist-muted">{ui`附件不可用（${id}）`}</span><span className="mist-spacer" />{sourcingEditable&&<TextLink disabled={writeLocked} onClick={()=>setFabricForm(form=>({...form,fileIds:form.fileIds.filter(item=>item!==id)}))}>{uiText("移除")}</TextLink>}</div>;})}
    </Dialog>
    {fabricUnsaved.dialog}
  </MistPage>;
}
