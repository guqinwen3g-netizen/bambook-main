import { LoadingRows } from '../../PageLoading';
import { LeadPool } from './LeadPool';
import { activeCustomers } from '../../runtime/activeCustomers';
import type { QuoteFeedbackRecord } from '../../../../../server/src/shared/mistQuotationFeedback';
import { quotationPendingLines } from '../../../../../server/src/shared/mistQuotationLineConversion';
import { interfaceLocale } from '../../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
import { View as AppView } from '../../../../../types';
import {QuotationHistoryPage} from './QuotationHistoryPage';
import { BaseDataImportButton } from './BaseDataImport';
import {QuotationFeedbackPage} from './QuotationFeedbackPage';
import {QuotationCostingPage} from './QuotationCostingPage';
import React from 'react';
import {useEditorStepFocus} from '../../runtime/editorFocus';
import {stableJson} from '../../../../../server/src/shared/stableJson';
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { ArrowRight, CalendarDays, ClipboardList, Download, Factory, FileText, Package, Plus, Send, TrendingUp, Users } from 'lucide-react';
import { FormFooter, BackLink, Banner, Button, Card, CardBody, CardFooter, CardHeader, Checkbox, DataTable, Dialog, Dropdown, EmptyState, Field, FormGrid, FormSection, IdentityHeader, Kanban, KeyValue, MistPage, Mono, ObjectCell, ObjectStage, PageHeader, Pill, SearchField, Segmented, Select, Skeleton, StatCard, StatGrid, SummaryBar, Tabs, TextArea, TextInput, TextLink, Timeline, Toolbar, UploadZone, VerticalSteps, type Column } from '../../../../../components/mist';
import { useMistWorkspace } from '../../runtime/workspace';
import { useRecordFileUpload } from './fulfillmentKit';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { setComposeIntent } from '../../runtime/composeIntent';
import { businessEventText } from '../businessNames';
import { PRODUCT_SPEC_FIELDS, lookbookSnapshot, createMarketState, marketBusinessDate, marketLineAmount, marketSum, quotationNeedsApproval, quotationProductCost, legalQuoteUnit, quoteLineFamily, quoteUnitOptions, QUOTE_FAMILY_LABEL, type MarketCommand, type MarketState, type MarketProduct, type MarketSupplier, type MarketRelation, type MarketQuotation, type MarketQuoteLine, type MarketSeason, type MarketTrend, type MarketShow, type MarketCampaign, type MarketLead, type MarketLookbook } from '../../../../../server/src/shared/mistMarket';
import { QUOTE_MOQ_LABEL, QUOTE_SPEC_FIELDS, quoteMoqStatus, quoteSpecDefaults, type QuoteLineSpecs } from '../../../../../server/src/shared/mistQuotationSpecs';
import { developmentDomain as devDomain } from '../../../../../server/src/shared/mistDevelopmentDomain';
import { supplierBusinessDay, productionSupplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import { SupplierWorkbench } from './SuppliersPage';
import { RelationWorkbench } from './RelationsPage';
import { QuotationWorkbench } from './QuotationsPage';
import { ImageRoleTag, imageRole, imageUploadTitle } from './PrimaryImage';
import { withPrimaryImage } from '../../../../../server/src/shared/mistPrimaryImage';
import { SeasonWorkbench } from './SeasonsPage';
import { CampaignWorkbench, leadOverdue } from './MarketingPage';
import { ActionBar, businessWhen, DetailBlock } from './pageKit';
import { PRODUCT_CATEGORY_LABEL, ProductProfile, ProductThumb, useProductImage, productPriceText, productSpecSummary } from './ProductParts';
import { downloadModuleCsv, ModuleWorkbench, ModuleEditorDialog, ModuleEditorPage, type ModuleEditorSpec, type ModuleField, type ModuleValues } from './ModuleWorkbench';
import { FileName } from '../../runtime/files';
import { IncotermPlaceInput, OptionInput } from '../OptionInput';
import { CompositionInput, PresetTextInput, SizeRangeInput } from './SpecInputs';
import { CAMPAIGN_TYPES, COMMON_COLORS, CURRENCIES, CUSTOMER_PAYMENT_TERMS, FABRIC_WEIGHT_PRESETS, FABRIC_WIDTH_PRESETS, FINISHES, GARMENT_CATEGORIES, TRIM_SIZES, TRIM_TYPES, UNITS, WEAVES, YARN_COUNTS, seasonOptions, splitIncoterm, withCurrent } from '../../runtime/tradeOptions';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { FailureNotice } from '../../runtime/FailureNotice';
/** 选客户时带入档案里的默认贸易术语与付款条件；已填写的不覆盖。 */
const customerTerms=(h:{deliveryTerms:string;paymentTerms:string},customer?:{incoterm?:string;terms?:string})=>({...(!h.deliveryTerms.trim()&&customer?.incoterm?{deliveryTerms:customer.incoterm}:{}),...(!h.paymentTerms.trim()&&customer?.terms?{paymentTerms:customer.terms}:{})});

const labels:Record<string,string>={active:'使用中',archived:'已归档',Archived:'已归档',blocked:'已停用',garment:'成衣',fabric:'面料',trimming:'辅料',Customer:'客户',Supplier:'供应商',Agent:'代理商',Partner:'合作伙伴',Government:'政府机构',Internal:'内部',Other:'其他',Draft:'草稿',Sent:'已线下交付',Accepted:'客户已接受',Rejected:'客户未接受',Expired:'已过期',Planning:'计划中',Active:'进行中',Closed:'已关闭',Planned:'计划中',Ongoing:'展会中',Completed:'已完成',Cancelled:'已取消',Paused:'已暂停',New:'新线索',Contacted:'已联系',Qualified:'已确认需求',Following:'跟进中',Converted:'已转化',Lost:'已流失',Prepared:'资料已准备',pending:'待审批',approved:'审批通过',rejected:'审批退回'};
export function preferredMarketCurrency(state:MistState|null,source?:string){const value=source?.trim().toUpperCase();const fallback=state?.settings.companyProfile?.defaultCurrency?.trim().toUpperCase();return value&&/^[A-Z]{3}$/.test(value)?value:fallback&&/^[A-Z]{3}$/.test(fallback)?fallback:'USD';}
const opts=(values:string[])=>values.map(value=>({value,label:labels[value]||value}));
const field=(key:string,label:string,extra:Partial<ModuleField>={}):ModuleField=>({key,label,...extra});
const text=(v:ModuleValues,k:string)=>String(v[k]??'');
const formValues=(r:object):ModuleValues=>Object.fromEntries(Object.entries(r).filter(([,v])=>['string','number','boolean'].includes(typeof v))) as ModuleValues;
const csv=(name:string,headers:string[],rows:unknown[][])=>downloadModuleCsv(name+'.csv',headers,rows);
const status=(value:string)=><Pill tone={['active','Accepted','Completed','Converted','Prepared','approved'].includes(value)?'ok':['blocked','Rejected','Lost','rejected'].includes(value)?'bad':['pending','Sent','Active','Following'].includes(value)?'accent':'neutral'}>{labels[value]||value}</Pill>;
function useMarket(){const w=useMistWorkspace(),session=useMistSession(),nav=useNav(),scope=useRouteScope();const market=(w.state as typeof w.state&{market?:MarketState})?.market||createMarketState({id:()=>'',now:'',actorName:''},{});const command=async(c:MarketCommand,options?:{expectedRevision?:number})=>{if(!scope.isCurrent())throw new Error('页面目标已变更，请重新打开操作');const r=await(options?w.run(c,options):w.run(c));if(!r.result.id)throw new Error('保存回执未包含业务对象，请核对原请求');return r;};return {...w,...nav,go:((...args:Parameters<typeof nav.go>)=>{if(scope.isCurrent())nav.go(...args);}),session,market,command};}
function useOperation(){const scope=useRouteScope(),[error,setError]=useRouteDraft(''),[busy,setBusy]=useRouteDraft(false),lock=React.useRef<symbol|null>(null);const execute=async(action:()=>Promise<unknown>)=>{if(!scope.isCurrent()||lock.current===scope.version)return;lock.current=scope.version;setBusy(true);setError('');try{await action();}catch(e){setError(e instanceof Error?e.message:'操作未完成');}finally{if(lock.current===scope.version)lock.current=null;setBusy(false);}};return {error,busy,execute};}
function ActionEditor({spec,onClose}:{spec:ModuleEditorSpec|null;onClose:()=>void}){return spec&&spec.fields.length>3?<ModuleEditorPage spec={spec} onClose={onClose}/>:<ModuleEditorDialog spec={spec} onClose={onClose}/>;}
function History({id,domain}:{id:string;domain?:'market.relation'}){
 const {state,market}=useMarket();
 const relation=domain==='market.relation'?market.relations.find(r=>r.id===id):undefined,sourceIds=relation?.mergedRelationIds||[];
 const ids=new Set([id,...sourceIds]);
 // Contact commands use canonical parent IDs; the supplier financial stream stays in its own module.
 const events=(state?.events||[]).filter(e=>ids.has(e.entityId)||(!!relation?.customerId&&e.entityType==='customer'&&e.entityId===relation.customerId)||(!!relation?.supplierId&&e.entityType==='relation'&&e.entityId===relation.supplierId));
 return <Card><CardHeader title={uiText("操作记录")}/><CardBody><Timeline events={events.map(e=>({who:e.actor,when:new Date(e.at).toLocaleString(interfaceLocale(),{timeZone:'Asia/Shanghai',hour12:false}),text:businessEventText(e.text)}))}/></CardBody></Card>;
}
function MarketDetailCard({children,preview=false}:{children:React.ReactNode;preview?:boolean}){const {route}=useNav();return preview&&route.detail!=='full'?<>{uiText(children)}</>:<Card><div className="mist-card-body mist-col">{uiText(children)}</div></Card>;}
type AttachmentKind=Extract<MarketCommand,{type:'market.attachment.set'}>['payload']['kind'];
type MarketAttachmentsProps={kind:AttachmentKind;row:{id:string;fileIds:string[]};locked?:boolean};
function Attachments(props:MarketAttachmentsProps){
 return <MarketAttachmentEditor key={props.kind+':'+props.row.id} {...props}/>;
}
function MarketAttachmentEditor({kind,row,locked=false}:MarketAttachmentsProps){
 const w=useMarket(),op=useOperation();
 const expectedRevision=w.workspace?.revision;
 // Uploading advances the workspace, but a replacement list belongs to the render that supplied it.
 const save=(fileIds:string[])=>w.command({type:'market.attachment.set',payload:{kind,id:row.id,fileIds}},
  expectedRevision===undefined?undefined:{expectedRevision});
 const upload=useRecordFileUpload(row.fileIds,locked?undefined:added=>save([...new Set([...row.fileIds,...added])]));
 const staged=upload.staged.map(file=>file.id), ids=[...new Set([...row.fileIds,...staged])];
 const busy=op.busy||upload.busy||w.saving, canChange=!locked&&!busy&&!w.pending;
 const retry=staged.length>0&&!locked&&!w.pending;
 const replace=async(fileIds:string[])=>{await save(fileIds);upload.clearStaged();};
 return <Card><CardHeader title={uiText("附件与凭据")}/><CardBody>
  {upload.owned&&!w.saving&&<Banner tone="warn" title={uiText('附件上传结果待核对')} actions={<Button disabled={busy||locked} onClick={()=>void op.execute(upload.verify)}>{uiText('核对并关联')}</Button>}/>}
  {!upload.owned&&(upload.failure||op.error)&&<Banner tone="bad" title={uiText("附件未保存")}>{upload.failure||op.error}{retry&&<Button disabled={busy} onClick={()=>void op.execute(()=>upload.add([]))}>{uiText("重试关联已上传附件")}</Button>}</Banner>}
  {ids.map(id=>{const f=w.state?.files.find(f=>f.id===id),role=kind==='product'?imageRole(w.state?.files,ids,id):undefined;return f?<div className="mist-row" key={id}><FileName file={f} files={ids.map(x=>w.state?.files.find(y=>y.id===x))} label={uiText(staged.includes(id)?`${f.name} · 待关联`:undefined)}/>{kind==='product'&&<ImageRoleTag files={w.state?.files} ids={ids} id={id}/>}<span className="mist-spacer"/>{canChange&&role==='supplement'&&<TextLink onClick={()=>void op.execute(()=>replace(withPrimaryImage(ids,id)))}>{uiText("设为主图")}</TextLink>}<TextLink onClick={()=>void op.execute(()=>w.downloadFile(f))}>{uiText("下载")}</TextLink>{canChange&&<TextLink onClick={()=>void op.execute(()=>replace(ids.filter(x=>x!==id)))}>{uiText("移除")}</TextLink>}</div>:<p key={id}>{uiText("附件暂不可用")}</p>;})}
  {!locked&&<UploadZone title={uiText(busy?'附件处理中':kind==='product'?imageUploadTitle(w.state?.files,ids):'选择实际文件上传')} onFiles={files=>{if(canChange)void op.execute(()=>upload.add(files));}}/>}
 </CardBody></Card>;
}
/** Preview stage: the primary image only; the gallery and supplementary images live on the full record. */
function ProductStage({row}:{row:MarketProduct}){
 const {file,src,images,failed}=useProductImage(row,'cutout-display');
 if(!images.length||failed)return null;
 return src&&file?<ObjectStage src={src} alt={uiText(row.name)} topRight={images.length>1?images.length+' 张图':undefined}/>:<div className="mist-stage" role="status" aria-label={uiText("正在读取图片")}/>;
}
function ProductImage({row}:{row:MarketProduct}) {
 const [selected,setSelected]=React.useState<string>();
 React.useEffect(()=>setSelected(undefined),[row.id]);
 const {file,src,images,failed,retry}=useProductImage(row,'cutout-display',selected);
 if(!images.length)return null;
 return <section aria-label={uiText("产品图片")} className="mist-col">
  {src&&file?<ObjectStage src={src} alt={uiText(row.name)} caption={uiText(file.name)}/>:failed?<Banner tone="bad" title={uiText("图片未能加载")}><Button onClick={retry}>{uiText("重试")}</Button></Banner>:<LoadingRows label="正在读取图片…" rows={1} />}
  {images.length>1&&<div className="mist-product-gallery" role="group" aria-label={uiText("选择产品图片")}>{images.map((image,index)=><Button key={image.id} size="sm" aria-pressed={image.id===file?.id} onClick={()=>setSelected(image.id)}>{uiText(index===0?'主图':`补充图 ${index}`)} · {image.name}</Button>)}</div>}
 </section>;
}

function ProductLinks({kind,row,canWrite}:{kind:'trend'|'campaign'|'lookbook';row:MarketTrend|MarketCampaign|MarketLookbook;canWrite:boolean}){
 const w=useMarket(),op=useOperation(),[open,setOpen]=useRouteDraft(false),[selected,setSelected]=useRouteDraft<string[]>(()=>[...row.productIds]);
 const allowed=w.market.products.filter(p=>(kind!=='trend'||p.category==='fabric')&&(p.status==='active'||row.productIds.includes(p.id)));
 const save=async()=>{
  if(kind==='trend')await w.command({type:'market.trend.save',payload:{id:row.id,input:{...(row as MarketTrend),productIds:selected}}});
  else if(kind==='campaign')await w.command({type:'market.campaign.save',payload:{id:row.id,input:{...(row as MarketCampaign),productIds:selected}}});
  else await w.command({type:'market.lookbook.save',payload:{id:row.id,input:{name:row.name,customerId:(row as MarketLookbook).customerId,productIds:selected,note:row.note,fileIds:row.fileIds}}});
  setOpen(false);
 };
 return <><div className="mist-row mist-module-actions">{row.productIds.map(id=><Button key={id} onClick={()=>w.go('products',id)}>{w.market.products.find(p=>p.id===id)?.name||'产品档案'}</Button>)}{canWrite&&<Button onClick={()=>{setSelected([...row.productIds]);setOpen(true);}}>{uiText("管理关联产品")}</Button>}</div><Dialog open={open} title={uiText("管理关联产品")} onClose={()=>{if(!op.busy)setOpen(false);}} footer={<><Button disabled={op.busy} onClick={()=>setOpen(false)}>{uiText("取消")}</Button><Button variant="primary" loading={op.busy} onClick={()=>void op.execute(save)}>{uiText("保存关联")}</Button></>}>{op.error&&<Banner tone="bad" title={uiText("关联未保存")}>{op.error}</Banner>}{allowed.length?<FormGrid cols={1}>{allowed.map(p=><Checkbox key={p.id} label={uiText(`${p.sku} · ${p.name}${p.status==='archived'?'（已归档）':''}`)} checked={selected.includes(p.id)} disabled={op.busy||p.status==='archived'&&!selected.includes(p.id)} onChange={checked=>setSelected(ids=>checked?[...ids,p.id]:ids.filter(id=>id!==p.id))}/>)}</FormGrid>:<EmptyState title={uiText("没有可关联的产品")} description={uiText("先建立产品档案后再选择。")}/>}</Dialog></>;
}
function approvalHistory(q:MarketQuotation){return q.approvalHistory?.length?<Card><CardHeader title={uiText("历次报价审批")}/>{q.approvalHistory.map((a,i)=><CardBody key={a.id}><CardHeader title={ui`第 ${i+1} 次提交`} sub={uiText(a.submittedAt)} tools={status(a.status)}/><KeyValue items={a.details}/><p>{a.note||'未记录审批意见'}</p></CardBody>)}</Card>:null;}

function productInput(row:MarketProduct){const {id,createdAt,updatedAt,status,...input}=row;return input;}
function productSupplierOptions(suppliers:MarketSupplier[],currentId?:string){
 const day=supplierBusinessDay(businessNow());
 return suppliers.filter(s=>s.id===currentId||!productionSupplierUnavailableReason(s,day)).map(s=>{
  const reason=productionSupplierUnavailableReason(s,day);
  return {value:s.id,label:reason?`${s.name} · 原供应商（${reason}）`:s.name};
 });
}
function ProductPage(){const w=useMarket(),[filter,setFilter]=React.useState<'all'|MarketProduct['category']>('all'),[supplierFilter,setSupplierFilter]=React.useState('all'),[seasonFilter,setSeasonFilter]=React.useState('all'),[statusFilter,setStatusFilter]=React.useState<'active'|'archived'|'all'>('active'),[editor,setEditor]=useRouteDraft<ModuleEditorSpec|null>(null);const can=w.session.hasPermission('products:write');
 const input=(row?:MarketProduct):ModuleEditorSpec=>{
  const categories=['garment','fabric','trimming'] as const;
  const units={garment:'件',fabric:'米',trimming:'个'};
  const initialCategory=row?.category||(filter==='all'?'garment':filter);
  const fabricPresets=w.market.products.filter(p=>p.status==='active'&&p.category==='fabric').slice(0,8).map(p=>({value:p.name,label:p.name}));
  const productSpecField=(category:MarketProduct['category'],f:{key:string;label:string;unit?:string}):ModuleField=>{
   const label=f.label+(f.unit?`（${f.unit}）`:''),when={key:'category',values:[category]};
   if(f.key==='weight')return field('spec_'+f.key,label,{type:'preset',options:FABRIC_WEIGHT_PRESETS,suffix:f.unit,inputMode:'decimal',when});
   if(f.key==='width')return field('spec_'+f.key,label,{type:'preset',options:FABRIC_WIDTH_PRESETS,suffix:f.unit,inputMode:'decimal',when});
   if(f.key==='weave')return field('spec_'+f.key,label,{type:'preset',options:WEAVES,when});
   if(f.key==='yarn')return field('spec_'+f.key,label,{type:'preset',options:YARN_COUNTS,when});
   if(f.key==='finish')return field('spec_'+f.key,label,{type:'preset',options:FINISHES,when});
   if(f.key==='garmentCategory')return field('spec_'+f.key,label,{type:'preset',options:GARMENT_CATEGORIES,when});
   if(f.key==='sizeRange')return field('spec_'+f.key,label,{type:'sizeRange',when});
   if(f.key==='mainFabric'&&fabricPresets.length)return field('spec_'+f.key,label,{type:'preset',options:fabricPresets,when});
   if(f.key==='trimType')return field('spec_'+f.key,label,{type:'preset',options:TRIM_TYPES,when});
   if(f.key==='size')return field('spec_'+f.key,label,{type:'preset',options:TRIM_SIZES,when});
   return field('spec_'+f.key,label,{when});
  };
  return {
   title:row?'编辑数字档案':'新建数字档案',
   initialValues:{
    ...(row?formValues(row):{sku:'',name:'',category:initialCategory,season:'',supplierId:'',supplierCode:'',composition:'',specification:'',color:'',unit:units[initialCategory],cost:'0',currency:preferredMarketCurrency(w.state),note:''}),
    refPrice:row?.refPrice||'',unitManuallySelected:!!row&&row.unit!==units[initialCategory],
    ...Object.fromEntries(PRODUCT_SPEC_FIELDS[initialCategory].map(f=>['spec_'+f.key,row?.specs?.[f.key]||''])),
   },
   fields:[
    field('sku','公司产品编码',{required:true}),field('name','名称',{required:true}),
    field('category','类别',{required:true,type:'select',options:opts([...categories])}),
    ...categories.flatMap(category=>PRODUCT_SPEC_FIELDS[category].map(f=>productSpecField(category,f))),
    field('season','季节编码',{type:'choice',options:seasonOptions(businessNow().getFullYear(),w.market.seasons)}),
    field('supplierId','供应商',{type:'select',options:[{value:'',label:'未指定'},...productSupplierOptions(w.market.suppliers,row?.supplierId)]}),
    field('supplierCode','供应商产品编码'),field('composition','材质与成分',{type:'composition'}),field('specification','规格',{type:'textarea'}),
    field('color','颜色',{type:'preset',options:COMMON_COLORS}),field('unit','计量单位',{required:true,type:'choice',options:UNITS}),
    field('cost','成本单价',{required:true}),field('currency','币种',{required:true,type:'choice',options:CURRENCIES,strict:true}),
    field('refPrice','参考价'),field('note','备注',{type:'textarea'}),
   ],
   derive:(key,value,values)=>{
    if(key==='unit')return {unitManuallySelected:true};
    if(key==='category'&&!values.unitManuallySelected&&typeof value==='string'&&Object.hasOwn(units,value))return {unit:units[value as MarketProduct['category']]};
    return {};
   },
   submit:async values=>{
    const category=text(values,'category') as MarketProduct['category'];
    const specs=Object.fromEntries(PRODUCT_SPEC_FIELDS[category].map(f=>[f.key,text(values,'spec_'+f.key)]));
    return w.command({type:'market.product.save',payload:{id:row?.id,input:{
     ...(row?productInput(row):{sourceDevId:'',sourceVersionId:'',fileIds:[]}),
     sku:text(values,'sku'),name:text(values,'name'),category,season:text(values,'season'),supplierId:text(values,'supplierId'),
     supplierCode:text(values,'supplierCode'),composition:text(values,'composition'),specification:text(values,'specification'),
     color:text(values,'color'),unit:text(values,'unit'),cost:text(values,'cost'),currency:text(values,'currency'),note:text(values,'note'),specs,refPrice:text(values,'refPrice'),
    }}});
   },
  };
 };
 const versions=w.state?.versions.filter(v=>!!v.qc&&v.qc.result!=='reject'&&!v.qcDecision)||[];const fromVersion:ModuleEditorSpec={title:'从开发版本建档',initialValues:{versionId:versions[0]?.id||'',sku:'',name:''},fields:[field('versionId','准确开发版本',{type:'select',required:true,options:versions.map(v=>({value:v.id,label:`${w.state?.devs.find(d=>d.id===v.devId)?.code} / ${v.label} / ${v.factory}`}))}),field('sku','公司产品编码',{required:true}),field('name','产品名称',{required:true})],submit:async v=>{const version=versions.find(x=>x.id===v.versionId);if(!version)throw new Error('请选择一个 QC 通过或有保留通过的版本');const r=await w.command({type:'market.product.fromVersion',payload:{devId:version.devId,versionId:version.id,sku:text(v,'sku'),name:text(v,'name')}});w.go('products',String(r.result.id));}};
 // mar57：按供应商、季节、状态筛选，归档档案默认不混入。
 const statusRows=w.market.products.filter(p=>statusFilter==='all'||p.status===statusFilter);
 const rows=statusRows.filter(p=>(filter==='all'||p.category===filter)&&(supplierFilter==='all'||p.supplierId===supplierFilter)&&(seasonFilter==='all'||p.season===seasonFilter));if(editor)return <ActionEditor spec={editor} onClose={()=>setEditor(null)}/>;
 return <ModuleWorkbench title={uiText("数字档案")} eyebrow={uiText("订单履约 · 产品")} rows={rows} allRows={w.market.products} filtersActive={filter!=='all'||supplierFilter!=='all'||seasonFilter!=='all'||statusFilter!=='active'} onClearFilters={()=>{setFilter('all');setSupplierFilter('all');setSeasonFilter('all');setStatusFilter('active');}} preview create={can?input():undefined} edit={can?r=>r.status==='active'?input(r):undefined:undefined} headerActions={can?<><Button onClick={()=>setEditor(fromVersion)}>{uiText("从开发版本建档")}</Button><BaseDataImportButton kind="product"/></>:undefined} tabs={<Tabs value={filter} onChange={v=>setFilter(v as typeof filter)} options={[{value:'all',label:'全部',count:statusRows.length},...(['fabric','garment','trimming'] as const).map(c=>({value:c,label:PRODUCT_CATEGORY_LABEL[c],count:statusRows.filter(p=>p.category===c).length}))]} />} filters={<><Dropdown label={uiText('供应商')} value={supplierFilter} onChange={setSupplierFilter} options={[{value:'all',label:'全部'},...[...new Set(w.market.products.map(p=>p.supplierId).filter(Boolean))].map(id=>({value:id,label:w.market.suppliers.find(s=>s.id===id)?.name||id}))]}/><Dropdown label={uiText('季节')} value={seasonFilter} onChange={setSeasonFilter} options={[{value:'all',label:'全部'},...[...new Set(w.market.products.map(p=>p.season).filter(Boolean))].sort().map(v=>({value:v,label:v}))]}/><Dropdown label={uiText('状态')} value={statusFilter} onChange={v=>setStatusFilter(v as 'active'|'archived'|'all')} options={[{value:'active',label:'使用中'},{value:'archived',label:'已归档'},{value:'all',label:'全部'}]}/></>} columns={[{key:'name',header:'产品',width:'minmax(170px,1.2fr)',sortValue:r=>r.name,render:r=><ObjectCell thumb={<ProductThumb product={r}/>} name={r.name} meta={<><Mono>{r.sku}</Mono> · {uiText(labels[r.category])}</>}/>},{key:'codes',header:'供应商码 / 客户编码',width:'minmax(110px,0.7fr)',render:r=><span className="mist-col mist-product-codes"><span>{r.supplierCode?<Mono>{r.supplierCode}</Mono>:'—'}</span><small>{uiText(r.customerCodes?.length?`${r.customerCodes.length} 个客户编码`:'—')}</small></span>},{key:'spec',header:'关键规格',width:'minmax(120px,1fr)',render:r=>productSpecSummary(r)},{key:'price',header:'计价单位与参考价',width:'minmax(110px,0.8fr)',render:r=><span className="mist-num">{productPriceText(r)}</span>},{key:'status',header:'状态',width:'84px',render:r=>status(r.status)}]} summary={r=>({stage:<ProductStage row={r}/>,code:r.sku,status:status(r.status),title:r.name,description:uiText(labels[r.category]),facts:[{label:'关键规格',value:productSpecSummary(r)||'未填写'},{label:'颜色 / 单位',value:(r.color||'—')+' / '+(r.unit||'—')},{label:'参考价',value:productPriceText(r)},{label:'供应商',value:w.market.suppliers.find(s=>s.id===r.supplierId)?.name||'未指定'},{label:'供应商码',value:r.supplierCode||'未填写'},{label:'客户编码',value:r.customerCodes?.length?r.customerCodes.length+' 个':'无'}]})} openLabel="打开产品档案" exportRows={filtered=>csv('数字档案',['编码','名称','类别','供应商码','客户编码','关键规格','颜色','季节','计价单位','参考价','成本','币种','来源版本','状态'],filtered.map(r=>[r.sku,r.name,uiText(labels[r.category]),r.supplierCode,(r.customerCodes||[]).map(c=>(w.state?.customers.find(x=>x.id===c.customerId)?.name||c.customerId)+':'+c.code).join('; '),productSpecSummary(r),r.color,r.season,r.unit,r.refPrice||'',r.cost,r.currency,r.sourceVersionId?'是':'否',labels[r.status]]))} rowActions={can?[{label:r=>r.status==='active'?'归档':'恢复',confirmTitle:r=>`${r.status==='active'?'归档':'恢复'} ${r.name}`,run:r=>w.command({type:'market.product.status',payload:{id:r.id,status:r.status==='active'?'archived':'active'}})}]:[]} detailSurface="sections" detail={r=><><MarketDetailCard preview><ProductImage row={r}/><IdentityHeader title={uiText(r.name)} meta={[r.sku,uiText(labels[r.category])]}/><KeyValue items={[{label:'成分',value:r.composition||'未填写'},{label:'规格',value:r.specification||'未填写'},{label:'颜色 / 单位',value:[r.color,r.unit].filter(Boolean).join(' / ')||'—'},{label:'参考成本',value:Number(r.cost)>0?r.currency+' '+r.cost:'待核实'},{label:'供应商',value:w.market.suppliers.find(s=>s.id===r.supplierId)?.name||'未指定'},{label:'供应商编码',value:r.supplierCode||'未填写'},{label:'备注',value:r.note||'—'}]}/>{(r.supplierId||r.sourceVersionId)&&<div className="mist-row" style={{flexWrap:'wrap'}}>{r.supplierId&&<Button onClick={()=>w.go('suppliers',r.supplierId)}>{uiText("打开供应商")}</Button>}{r.sourceVersionId&&<Button onClick={()=>w.go('development/detail',r.sourceDevId,{versionId:r.sourceVersionId})}>{uiText("打开准确开发版本")}</Button>}</div>}<ProductProfile product={r}/></MarketDetailCard><Attachments kind="product" row={r} locked={!can||r.status==='archived'}/><History id={r.id}/></>}/>;
}
function contactSpec(w:ReturnType<typeof useMarket>,kind:'supplier'|'relation',parentId:string,contact?:MarketSupplier['contacts'][number]):ModuleEditorSpec{return {title:contact?'编辑联系人':'新增联系人',initialValues:contact?{...contact}:{name:'',role:'',email:'',phone:'',primary:false},fields:[field('name','联系人姓名',{required:true}),field('role','岗位'),field('email','邮箱'),field('phone','电话'),field('primary','主联系人',{type:'checkbox'})],submit:v=>w.command({type:'market.contact.save',payload:{kind,parentId,id:contact?.id,name:text(v,'name'),role:text(v,'role'),email:text(v,'email'),phone:text(v,'phone'),primary:!!v.primary}})};}
function SupplierPage(){return <SupplierWorkbench attachments={(r,locked)=><Attachments kind="supplier" row={r} locked={locked}/>} history={id=><History id={id}/>}/>;}
function RelationPage(){return <RelationWorkbench attachments={(r,locked)=><Attachments kind="relation" row={r} locked={locked}/>} history={id=><History id={id} domain="market.relation"/>}/>;}
function SeasonPage(){return <SeasonWorkbench attachments={(kind,row,locked)=><Attachments kind={kind} row={row} locked={locked}/>} history={id=><History id={id}/>}/>;}
function leadInput(w:ReturnType<typeof useMarket>,source:'campaign'|'show',parentId:string,r?:MarketLead):ModuleEditorSpec{return {title:r?'编辑线索':'录入线索',initialValues:r?formValues(r):{name:'',company:'',email:'',phone:'',demand:'',customerId:'',followUpDate:'',estimatedValue:'0',currency:preferredMarketCurrency(w.state,(source==='show'?w.market.shows:w.market.campaigns).find(parent=>parent.id===parentId)?.currency),note:''},fields:[field('name','联系人',{required:true}),field('company','公司',{required:true}),field('email','邮箱'),field('phone','电话'),field('demand','采购需求',{type:'textarea',required:true}),field('customerId','关联现有客户',{type:'select',options:[{value:'',label:'尚未关联'},...(w.state?.customers||[]).map(c=>({value:c.id,label:c.name}))]}),field('followUpDate','下次跟进日期',{type:'date'}),field('estimatedValue','预计金额',{required:true}),field('currency','币种',{required:true,type:'choice',options:CURRENCIES,strict:true}),field('note','跟进说明',{type:'textarea'})],submit:v=>w.command({type:source==='show'?'market.showLead.save':'market.lead.save',payload:{id:r?.id,input:{name:text(v,'name'),company:text(v,'company'),email:text(v,'email'),phone:text(v,'phone'),demand:text(v,'demand'),customerId:text(v,'customerId'),followUpDate:text(v,'followUpDate'),estimatedValue:text(v,'estimatedValue'),actualValue:r?.actualValue||'0',currency:text(v,'currency'),note:text(v,'note'),source,parentId,fileIds:r?.fileIds||[]}}})};}
function LeadList({source,parentId,onBack}:{source:'campaign'|'show';parentId:string;onBack:()=>void}){
 const w=useMarket(),[editor,setEditor]=useRouteDraft<ModuleEditorSpec|null>(null),[dialog,setDialog]=useRouteDraft<ModuleEditorSpec|null>(null);
 const can=w.session.hasPermission(source==='show'?'seasons:write':'marketing:write'),canCrm=w.session.hasPermission('relations:write');
 const day=marketBusinessDate(businessNow()),rows=w.market.leads.filter(l=>l.source===source&&l.parentId===parentId).sort((a,b)=>Number(leadOverdue(b,day))-Number(leadOverdue(a,day))||a.followUpDate.localeCompare(b.followUpDate));
 const parent=source==='campaign'?w.market.campaigns.find(x=>x.id===parentId):w.market.shows.find(x=>x.id===parentId);
 const convert=(r:MarketLead):ModuleEditorSpec=>{
  const same=w.state?.customers.find(c=>c.name.trim().toLowerCase()===r.company.trim().toLowerCase());
  return {title:'转入 CRM · '+r.company,submitLabel:'转入 CRM',description:same?'默认关联同名客户，不重复建档。':'选择新建客户时按线索公司与联系人建立档案；不代表成交或收到货款。',initialValues:{customerId:r.customerId||same?.id||'',withOpportunity:false,title:parent?.name?`${r.company} · ${parent.name}`:r.company,domain:'',amount:r.estimatedValue,currency:r.currency,expectedDate:''},
   fields:[field('customerId','客户',{type:'select',options:[...(same?[]:[{value:'',label:'新建客户：'+r.company}]),...(w.state?.customers||[]).map(c=>({value:c.id,label:c.name}))]}),field('withOpportunity','同时建立商机',{type:'checkbox'}),field('title','商机名称'),field('domain','业务板块',{type:'select',options:[{value:'',label:'请选择业务板块'},{value:'garment',label:'成衣'},{value:'fabric',label:'面料'}]}),field('amount','预计金额'),field('currency','币种',{type:'choice',options:CURRENCIES,strict:true}),field('expectedDate','预计成交日',{type:'date'})],
   submit:async v=>{if(v.withOpportunity&&(!text(v,'title').trim()||!['garment','fabric'].includes(text(v,'domain'))||!text(v,'expectedDate')))throw new Error('请填写商机名称、业务板块与预计成交日');return w.command({type:'market.lead.convertToCrm',payload:{id:r.id,customerId:text(v,'customerId')||undefined,opportunity:v.withOpportunity?{title:text(v,'title'),domain:text(v,'domain') as 'garment'|'fabric',amount:text(v,'amount'),currency:text(v,'currency'),expectedDate:text(v,'expectedDate')}:null}});}};
 };
 const progress=(r:MarketLead):ModuleEditorSpec=>{const today=marketBusinessDate(businessNow()),week=new Date(Date.parse(today+'T00:00:00Z')+7*86400000).toISOString().slice(0,10);return{title:'记录线索进展',initialValues:{status:r.status,note:'',followUpDate:r.followUpDate&&r.followUpDate>=today?r.followUpDate:week},fields:[field('status','状态',{type:'select',options:opts(source==='show'?['New','Following','Lost']:['New','Contacted','Qualified','Lost'])}),field('note','实际进展依据',{required:true,type:'textarea'}),field('followUpDate','下次跟进',{type:'date'})],submit:v=>{const status=text(v,'status') as MarketLead['status'];return w.command({type:source==='show'?'market.showLead.transition':'market.lead.transition',payload:{id:r.id,status,note:text(v,'note'),...(status==='Lost'?{}:{followUpDate:text(v,'followUpDate')})}});}};};
 if(editor)return <ActionEditor spec={editor} onClose={()=>setEditor(null)}/>;
 return <><BackLink onClick={onBack}>{uiText("返回")}{uiText(source==='campaign'?'营销活动':'展会')}</BackLink>
 {!parent&&<Banner tone="warn" title={uiText("来源活动不存在")}>{uiText("请返回列表选择有效活动，不可在未知来源下新建线索。")}</Banner>}
 {!can&&<Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("没有此来源的线索写权限。")}</Banner>}
 <ModuleWorkbench title={uiText((parent?.name||'来源未找到')+' · 线索')} rows={rows} create={can&&parent?leadInput(w,source,parentId):undefined} edit={can?r=>r.status!=='Converted'?leadInput(w,source,parentId,r):undefined:undefined}
 columns={[{key:'name',header:'联系人',width:'minmax(180px,1fr)',render:r=><ObjectCell name={r.name} meta={r.company}/>},{key:'demand',header:'需求',width:'minmax(150px,1fr)',render:r=>r.demand},{key:'follow',header:'下次跟进',width:'120px',sortValue:r=>r.followUpDate,render:r=><span className={leadOverdue(r,day)?'mist-tone-bad':''}>{r.followUpDate||'未计划'}{leadOverdue(r,day)&&' · 逾期'}</span>},{key:'status',header:'状态',width:'100px',render:r=>status(r.status)}]}
 exportRows={filtered=>csv('线索',['联系人','公司','邮箱','电话','需求','状态','预计金额','实际金额','币种'],filtered.map(r=>[r.name,r.company,r.email,r.phone,r.demand,labels[r.status],r.estimatedValue,r.actualValue,r.currency]))}
 detailSurface="sections" detail={r=><><MarketDetailCard><KeyValue items={[{label:'公司',value:r.company},{label:'来源活动',value:parent?.name||'来源未找到'},{label:'邮箱 / 电话',value:[r.email,r.phone].filter(Boolean).join(' / ')||'未填写'},{label:'需求',value:r.demand},{label:'预计金额',value:r.currency+' '+r.estimatedValue},{label:'录入说明',value:r.note||'未填写'},...(r.followUps?.length?[{label:'跟进记录',value:<div className="mist-col" style={{gap:2}} data-lead-followups>{r.followUps.map((f,i)=><span key={i}>{f.actor} · {businessWhen(f.at)} · {uiText(labels[f.status as MarketLead['status']]||f.status)}{f.note?' · '+f.note:''}</span>)}</div>}]:[])]}/>
 <ActionBar busy={w.saving||!!w.pending} actions={[
 {label:'记录进展',onClick:()=>setDialog(progress(r)),reason:!can?'没有线索写权限':r.status==='Converted'?'已转 CRM，请从客户主线跟进':false},
 {label:'转入 CRM',onClick:()=>setDialog(convert(r)),reason:!canCrm?'需要客户关系写权限':r.status==='Converted'?'已转 CRM，无需重复转入':r.status==='Lost'?'请先恢复联系，再转入 CRM':false},
 ...(r.customerId?[{label:'客户业务 · 商机',onClick:()=>w.go('crm',r.customerId,{customerId:r.customerId,section:'opportunities'})},{label:'从客户发起开发',onClick:()=>w.go('development/new',undefined,{customerId:r.customerId}),reason:!w.session.hasPermission('products:write')?'需要开发写权限':false as const}]:[{label:'从客户发起开发',onClick:()=>{},reason:'请先转入 CRM，确定客户后再发起开发'}])
 ]}/></MarketDetailCard><Attachments kind={source==='show'?'showLead':'lead'} row={r} locked={!can||r.status==='Converted'}/><History id={r.id}/></>}/>
 <ModuleEditorDialog spec={dialog} onClose={()=>setDialog(null)}/></>;
}
function LookbookActions({row,can}:{row:MarketLookbook;can:boolean}){
 const w=useMarket(),op=useOperation(),docs=row.documents||[],latest=docs.at(-1);
 const current=row.status!=='Draft'?docs.find(doc=>doc.id===row.currentDocumentId):undefined;
 const currentFile=current&&w.state?.files.find(f=>f.id===current.fileId),file=currentFile||(latest&&w.state?.files.find(f=>f.id===latest.fileId));
 const customer=w.state?.customers.find(c=>c.id===row.customerId),contact=w.state?.contacts.find(c=>c.customerId===row.customerId&&c.email);
 const prepared=row.status==='Prepared';
 return <>{op.error&&<FailureNotice title={'操作未完成'} detail={op.error} />}<ActionBar busy={op.busy||w.saving||!!w.pending} actions={[
  {label:latest?'重新生成 PDF':'生成画册 PDF',icon:FileText,primary:!currentFile,onClick:()=>void op.execute(async()=>{const r=await w.run({type:'market.lookbook.document',payload:{id:row.id}});if(typeof r.result.fileId==='string')await w.downloadFile({id:r.result.fileId,name:`${row.name}.pdf`,mimeType:'application/pdf',size:0,storageKey:'',createdAt:''});}),reason:!can?'需要营销写权限':!prepared?'请先准备画册':false},
  {label:currentFile?'下载 PDF':'下载历史 PDF',icon:Download,onClick:()=>{if(file)void op.execute(()=>w.downloadFile(file));},hidden:!file},
  {label:'用邮箱发送',icon:Send,primary:!!currentFile,onClick:()=>{if(!current||!currentFile)return;setComposeIntent({to:contact?.email||'',subject:`${row.name}${customer?' · '+customer.name:''}`,fileIds:[current.fileId],links:customer?[{kind:'customer',id:customer.id}]:[]});w.go('emails');},reason:row.status==='Draft'?'请先准备画册':!currentFile?'请先生成本版画册 PDF':!w.session.hasPermission('emails:write')?'需要邮件权限':false},
 ]}/></>;
}
function MarketingPage(){const w=useMarket(),tab=w.route.section==='lookbooks'?'lookbooks':w.route.section==='leads'?'leads':'campaigns',leadParent=w.route.section?.startsWith('campaign-leads:')?w.route.section.slice('campaign-leads:'.length):null;const [editor,setEditor]=useRouteDraft<ModuleEditorSpec|null>(null);const can=w.session.hasPermission('marketing:write');const productOptions=[{value:'',label:'未选择'},...w.market.products.filter(p=>p.status==='active').map(p=>({value:p.id,label:p.sku+' '+p.name}))];
 const campaignInput=(r?:MarketCampaign):ModuleEditorSpec=>({title:r?'编辑营销活动':'创建营销活动',sections:[{id:'purpose',label:'活动目标与来源',fields:['name','type','seasonId','showId','target','owner']},{id:'budget',label:'期间与预算',fields:['startDate','endDate','budget','actualCost','currency']},{id:'products',label:'产品与说明',fields:['productId','note']}],initialValues:r?{...formValues(r),productId:r.productIds[0]||''}:{name:'',type:'产品画册',seasonId:'',showId:'',startDate:'',endDate:'',target:'',budget:'0',actualCost:'0',currency:preferredMarketCurrency(w.state),owner:w.state?.settings.profileName||'',productId:'',note:''},fields:[field('name','活动名称',{required:true}),field('type','活动类型',{required:true,type:'choice',options:CAMPAIGN_TYPES}),field('seasonId','关联季节',{type:'select',options:[{value:'',label:'未关联'},...w.market.seasons.map(s=>({value:s.id,label:s.code+' '+s.name}))]}),field('showId','关联展会',{type:'select',options:[{value:'',label:'未关联'},...w.market.shows.map(s=>({value:s.id,label:s.name}))]}),field('startDate','开始日期',{type:'date',required:true}),field('endDate','结束日期',{type:'date',required:true}),field('target','目标客户群',{required:true}),field('budget','预算金额',{required:true}),field('actualCost','实际费用',{required:true}),field('currency','币种',{required:true,type:'choice',options:CURRENCIES,strict:true}),field('owner','负责人',{required:true}),field('productId','主推产品',{type:'select',options:productOptions}),field('note','活动说明',{type:'textarea'})],submit:v=>w.command({type:'market.campaign.save',payload:{id:r?.id,input:{name:text(v,'name'),type:text(v,'type'),seasonId:text(v,'seasonId'),showId:text(v,'showId'),startDate:text(v,'startDate'),endDate:text(v,'endDate'),target:text(v,'target'),budget:text(v,'budget'),actualCost:text(v,'actualCost'),currency:text(v,'currency'),owner:text(v,'owner'),productIds:[...(text(v,'productId')?[text(v,'productId')]:[]),...(r?.productIds.slice(1)||[])],note:text(v,'note'),fileIds:r?.fileIds||[]}}})});
 const lookbookInput=(r?:MarketLookbook):ModuleEditorSpec=>({title:r?'编辑画册':'创建画册',initialValues:r?{...formValues(r),productId:r.productIds[0]||''}:{name:'',customerId:'',productId:'',note:''},fields:[field('name','画册名称',{required:true}),field('customerId','目标客户',{type:'select',options:[{value:'',label:'通用资料'},...(w.state?.customers||[]).map(c=>({value:c.id,label:c.name}))]}),field('productId','产品',{type:'select',options:productOptions,required:true}),field('note','介绍与说明',{type:'textarea'})],submit:v=>w.command({type:'market.lookbook.save',payload:{id:r?.id,input:{name:text(v,'name'),customerId:text(v,'customerId'),productIds:[...(text(v,'productId')?[text(v,'productId')]:[]),...(r?.productIds.slice(1)||[])],note:text(v,'note'),fileIds:r?.fileIds||[]}}})});
 if(editor)return <ActionEditor spec={editor} onClose={()=>setEditor(null)}/>;
 if(leadParent&&w.state)return <LeadList key={leadParent} source="campaign" parentId={leadParent} onBack={()=>w.go('marketing',leadParent,{section:'campaigns'})}/>;
 const tabs=<Tabs<'campaigns'|'lookbooks'|'leads'> value={tab} onChange={value=>w.go('marketing',undefined,{section:value})} options={[{value:'campaigns',label:'营销活动',count:w.state?w.market.campaigns.length:undefined},{value:'leads',label:'全部线索',count:w.state?w.market.leads.filter(l=>l.status!=='Converted'&&l.status!=='Lost').length||undefined:undefined},{value:'lookbooks',label:'产品画册',count:w.state?w.market.lookbooks.length:undefined}]}/>;
 if(!w.state)return <MistPage>
  <PageHeader eyebrow={uiText('客户与市场 · 营销')} title={uiText('营销推广')}/>
  {tabs}
  {w.error&&<FailureNotice title="数据未加载" detail={w.error} retry={()=>void w.refresh()} />}
  {w.loading&&<div className="mist-col" style={{ gap: 12, padding: '16px 0', maxWidth: 680 }} role="status" aria-busy="true" aria-label={uiText('正在加载…')}><Skeleton height={18} width="36%" /><Skeleton height={12} /><Skeleton height={12} width="72%" /></div>}
 </MistPage>;
 if(tab==='leads')return <MistPage><PageHeader eyebrow={uiText('客户与市场 · 线索')} title={uiText('营销推广')}/>{tabs}<LeadPool state={w.state} today={marketBusinessDate(businessNow())} onOpen={l=>l.source==='campaign'?w.go('marketing',undefined,{section:'campaign-leads:'+l.parentId}):w.go('seasons',l.parentId,{section:'shows'})}/></MistPage>;
 if(tab==='lookbooks')return <ModuleWorkbench title={uiText("营销推广")} eyebrow={uiText("客户与市场 · 产品画册")} tabs={tabs} rows={w.market.lookbooks} preview create={can?lookbookInput():undefined} edit={can?r=>r.status==='Draft'?lookbookInput(r):undefined:undefined} columns={[{key:'name',header:'画册',width:'minmax(170px,1fr)',sortValue:r=>r.name,render:r=><ObjectCell name={r.name} meta={r.productIds.length+' 个产品'}/>},{key:'customer',header:'目标客户',width:'140px',render:r=>w.state?.customers.find(c=>c.id===r.customerId)?.name||'通用资料'},{key:'status',header:'状态',width:'120px',render:r=>status(r.status)}]} rowActions={[...(can?[{label:'准备资料',disabled:(r:MarketLookbook)=>r.status!=='Draft',run:(r:MarketLookbook)=>w.command({type:'market.lookbook.status',payload:{id:r.id,status:'Prepared'}})},{label:'退回草稿',disabled:(r:MarketLookbook)=>r.status!=='Prepared',run:(r:MarketLookbook)=>w.command({type:'market.lookbook.status',payload:{id:r.id,status:'Draft'}})},{label:'归档',confirmTitle:(r:MarketLookbook)=>`归档画册 ${r.name}，归档后不能再修改`,disabled:(r:MarketLookbook)=>r.status==='Archived',run:(r:MarketLookbook)=>w.command({type:'market.lookbook.status',payload:{id:r.id,status:'Archived'}})}]:[]),{label:'导出资料 CSV',disabled:r=>r.status==='Draft'||!r.snapshots.length,run:r=>csv(r.name,['产品编码','客户款号','产品名称','成分','颜色','规格'],r.snapshots.map(p=>[p.sku,p.customerCode||'',p.name,p.composition||'',p.color||'',p.specification]))}]} summary={r=>({title:r.name,status:status(r.status),description:r.note||undefined,facts:[{label:'目标客户',value:w.state?.customers.find(c=>c.id===r.customerId)?.name||'通用资料'},{label:'产品',value:(r.status==='Draft'?r.productIds.length:r.snapshots.length)+' 个'},{label:'准备时间',value:r.preparedAt?businessWhen(r.preparedAt):'尚未准备'},{label:'附件',value:r.fileIds.length+' 个'}]})} openLabel="打开画册" detailSurface="sections" detail={r=><><MarketDetailCard preview><KeyValue items={[{label:'状态',value:status(r.status)},{label:'介绍与说明',value:r.note||'—'},{label:'准备时间',value:r.preparedAt?businessWhen(r.preparedAt):'尚未准备'}]}/><ProductLinks kind="lookbook" row={r} canWrite={can&&r.status==='Draft'}/><DetailBlock title={uiText(r.status==='Draft'?'资料预览 · 未冻结':'资料预览 · 已冻结快照')}>{(r.status==='Draft'?r.productIds.map(id=>w.market.products.find(p=>p.id===id)).filter((p):p is MarketProduct=>!!p).map(p=>lookbookSnapshot(p,r.customerId)):r.snapshots).map(p=><div key={p.id} className="mist-col"><Mono>{[p.sku,p.customerCode].filter(Boolean).join(' · ')}</Mono><b>{p.name}</b><span className="mist-note">{[p.composition,p.color,p.specification].filter(Boolean).join(' · ')||'规格未填写'}</span></div>)}{!(r.status==='Draft'?r.productIds:r.snapshots).length&&<span className="mist-note">{uiText("尚未选择产品。")}</span>}</DetailBlock><LookbookActions row={r} can={can}/></MarketDetailCard><Attachments kind="lookbook" row={r} locked={!can||r.status!=='Draft'}/></>}/>;
 return <CampaignWorkbench tabs={tabs} input={campaignInput} onEdit={setEditor} products={(r,can)=><ProductLinks kind="campaign" row={r} canWrite={can}/>} attachments={(r,locked)=><Attachments kind="campaign" row={r} locked={locked}/>} history={id=><History id={id}/>}/>;
}
/** Explicit customer context wins. Product/development origins and unique customer codes are exact references; list order is not. */
function quotationSourceCustomer(state: MistState | null, product: MarketProduct | undefined, requested?: string, manageableCustomerIds?: string[], dev?: { customerId?: string }): string {
 const customers=(state?.customers||[]).filter(customer=>!manageableCustomerIds||manageableCustomerIds.includes(customer.id)),exists=(id:string|undefined)=>customers.some(customer=>customer.id===id);
 if(requested)return exists(requested)?requested:'';
 if(dev?.customerId&&exists(dev.customerId))return dev.customerId;
 if(product){
  const source=state?.devs.find(dev=>dev.id===product.sourceDevId)?.customerId;
  if(exists(source))return source!;
  const ids=[...new Set((product.customerCodes||[]).map(row=>row.customerId).filter(exists))];
  return ids.length===1?ids[0]:'';
 }
 return customers.length===1?customers[0].id:'';
}
type QuoteDraftLine=Omit<MarketQuoteLine,'id'|'amount'>;
const blankLine=():QuoteDraftLine=>({productId:'',sourceDevId:'',sourceVersionId:'',name:'',style:'',specification:'',qty:'1',unit:'',price:'0',cost:''});
function quotationVersionFields(dev: MistState['devs'][number], version: MistState['versions'][number], currentUnit?: string) {
 const family = devDomain(dev.values);
 const unit = legalQuoteUnit(family, currentUnit) || (family === 'fabric' ? '米' : '件');
 return {
  productId: '',
  sourceDevId: dev.id,
  sourceVersionId: version.id,
  name: dev.name,
  style: dev.style,
  specification: [version.size, version.fabric].map(x => (x || '').trim()).filter(Boolean).join(' / '),
  unit,
  specs: quoteSpecDefaults(family, { version, devFabricRequirements: dev.values.fabricRequirements }),
 };
}
function quotationProductFields(product: MarketProduct, currency: string) {
 const family = product.category === 'trimming' ? undefined : product.category;
 const sameCurrency = currency === product.currency;
 return {
  productId: product.id,
  sourceDevId: product.sourceDevId,
  sourceVersionId: product.sourceVersionId,
  name: product.name,
  style: product.specs?.style || product.sku,
  specification: product.specification || productSpecSummary(product),
  unit: legalQuoteUnit(family, product.unit),
  specs: quoteSpecDefaults(family, { product }),
  price: sameCurrency ? product.refPrice || product.cost : '',
  cost: sameCurrency && Number(product.cost) > 0 ? product.cost : '',
 };
}
/** 新报价的商业条件默认：沿用该客户最近一张报价的贸易术语与付款条件，没有则取客户档案；业务员可改。 */
export function quoteTermDefaults(state: { customers: Array<{ id: string; incoterm?: string; terms?: string }> } | null | undefined, quotations: MarketQuotation[], customerId: string) {
  const last = quotations.filter(q => q.customerId === customerId).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0], customer = state?.customers.find(c => c.id === customerId);
  return { deliveryTerms: last?.deliveryTerms || customer?.incoterm || '', paymentTerms: last?.paymentTerms || customer?.terms || '' };
}
/** 报价有效期默认 30 天（外贸报价常用）。 */
export const defaultQuoteValidUntil = (day: string) => { const [y, m, d] = day.split('-').map(Number), at = new Date(Date.UTC(y, m - 1, d + 30)), pad = (n: number) => String(n).padStart(2, '0'); return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`; };
export function QuotationEditor({existing,previous,counter,onClose}:{existing?:MarketQuotation;/** 基于此报价新建版本（不改写原报价） */previous?:MarketQuotation;/** ord21：按此客户还价预填单价与数量 */counter?:QuoteFeedbackRecord;onClose:()=>void}){const w=useMarket(),manageableCustomers=w.workspace?.access?.manageableCustomerIds,seedProduct=!existing&&!previous&&w.route.section?.startsWith('product:')?w.market.products.find(p=>p.id===w.route.section!.slice('product:'.length)&&p.status==='active'):undefined,seedVersion=!existing&&!previous&&w.route.section?.startsWith('version:')?w.state?.versions.find(v=>v.id===w.route.section!.slice('version:'.length)):undefined,seedDev=seedVersion?w.state?.devs.find(d=>d.id===seedVersion.devId):undefined,sourceCustomerId=quotationSourceCustomer(w.state,seedProduct,w.route.customerId,manageableCustomers,seedDev),[step,setStep]=React.useState(0),[header,setHeader]=React.useState({customerId:(existing||previous)?.customerId||sourceCustomerId,currency:(existing||previous)?.currency||seedProduct?.currency||preferredMarketCurrency(w.state,w.state?.customers.find(c=>c.id===sourceCustomerId)?.currency),season:(existing||previous)?.season||seedProduct?.season||seedDev?.values.season||'',validUntil:existing?.validUntil||(previous?'':defaultQuoteValidUntil(marketBusinessDate(businessNow()))),deliveryTerms:(existing||previous)?.deliveryTerms||quoteTermDefaults(w.state,w.market.quotations,sourceCustomerId||'').deliveryTerms,paymentTerms:(existing||previous)?.paymentTerms||quoteTermDefaults(w.state,w.market.quotations,sourceCustomerId||'').paymentTerms,fxRate:(existing||previous)?.fxRate||'',note:existing?.note||(previous?`基于 ${previous.code}${counter?` 客户还价（${counter.input.receivedOn}）`:''} 调整：`:'')}),[lines,setLines]=React.useState<QuoteDraftLine[]>((existing?existing.lines:previous?quotationPendingLines(previous):undefined)?.map(({id,amount,conversion,skipped,...line})=>{const c=counter?.input.lines.find(x=>x.lineId===id);return c?{...line,...(c.price?{price:c.price}:{}),...(c.quantity?{qty:c.quantity}:{})}:line;})||[seedProduct?{...blankLine(),...quotationProductFields(seedProduct,header.currency)}:seedVersion&&seedDev?{...blankLine(),...quotationVersionFields(seedDev,seedVersion)}:blankLine()]);const op=useOperation();const [currencyEdited,setCurrencyEdited]=React.useState(false);const quoteCustomers=activeCustomers(w.state,header.customerId).filter(c=>!manageableCustomers||manageableCustomers.includes(c.id)||c.id===(existing||previous)?.customerId);const noManageableCustomers=!!manageableCustomers&&!existing&&!previous&&quoteCustomers.length===0;const update=(key:keyof typeof header,value:string)=>{if(key==='currency'){setCurrencyEdited(true);setLines(old=>old.map(line=>({...line,cost:quotationProductCost(w.market.products.find(p=>p.id===line.productId),value,line.unit)??''})));}setHeader(h=>{const nextCurrency=key==='customerId'&&!existing&&!currencyEdited&&!lines.some(line=>line.productId||line.sourceVersionId||line.price!=='0')?preferredMarketCurrency(w.state,w.state?.customers.find(c=>c.id===value)?.currency):undefined;const currencyChanged=(key==='currency'&&value!==h.currency)||(nextCurrency!==undefined&&nextCurrency!==h.currency);return {...h,[key]:value,...(currencyChanged?{fxRate:''}:{}),...(key==='customerId'&&!existing&&!previous?(()=>{const was=quoteTermDefaults(w.state,w.market.quotations,h.customerId),next=quoteTermDefaults(w.state,w.market.quotations,value);return {...(h.deliveryTerms===was.deliveryTerms?{deliveryTerms:next.deliveryTerms}:{}),...(h.paymentTerms===was.paymentTerms?{paymentTerms:next.paymentTerms}:{})};})():{}),...(nextCurrency!==undefined?{currency:nextCurrency}:{}),...(key==='customerId'?customerTerms(h,w.state?.customers.find(c=>c.id===value)):{})};});};const patch=(i:number,changes:Partial<QuoteDraftLine>)=>setLines(old=>old.map((l,j)=>i!==j?l:{...l,...changes,...(changes.unit!==undefined&&changes.unit!==l.unit?{cost:quotationProductCost(w.market.products.find(p=>p.id===(changes.productId??l.productId)),header.currency,changes.unit)??''}:{})}));
 const stepRef=useEditorStepFocus(step),stepName=step===0?'商业条件':step===1?'报价条目':'核对保存';
 // Keep the editor's source fixed while workspace synchronization preserves its local input.
 const source=React.useRef(existing||previous?{id:(existing||previous)!.id,fingerprint:stableJson(existing||previous)}:null);
 const archiveCost=(line:QuoteDraftLine)=>quotationProductCost(w.market.products.find(p=>p.id===line.productId),header.currency,line.unit);
 // 客户专属开发案（含由它建立的产品档案）只列给该客户；与服务端 quoteSourceCustomerProblem 同一口径。
 const fitsCustomer=(devId?:string)=>{const d=devId?w.state?.devs.find(x=>x.id===devId):undefined;return !d?.customerId||!header.customerId||d.customerId===header.customerId;};
 const sourceOptions=[{value:'',label:'选择产品或准确开发版本'},...w.market.products.filter(p=>p.status==='active'&&fitsCustomer(p.sourceDevId)).map(p=>({value:'p:'+p.id,label:p.sku+' · '+p.name})),...(w.state?.versions||[]).filter(v=>fitsCustomer(v.devId)).map(v=>({value:'v:'+v.id,label:`${w.state?.devs.find(d=>d.id===v.devId)?.code} / ${v.label} / ${v.factory}`}))];
 const choose=(i:number,value:string)=>{const [kind,id]=value.split(':');if(kind==='p'){const p=w.market.products.find(p=>p.id===id);if(p)patch(i,quotationProductFields(p,header.currency));}else{const v=w.state?.versions.find(v=>v.id===id),d=w.state?.devs.find(d=>d.id===v?.devId);if(v&&d)patch(i,quotationVersionFields(d,v,lines[i]?.unit));}};
 const familyOf=(l:QuoteDraftLine)=>w.state?quoteLineFamily(w.state,w.market,l):undefined;const unitIssue=(l:QuoteDraftLine)=>{const family=familyOf(l),units=quoteUnitOptions(family);if(!l.unit.trim())return units?`请从 ${units.join(' / ')} 中选择`:'请填写计价单位';return units&&!units.includes(l.unit)?`原单位“${l.unit}”不适用于${QUOTE_FAMILY_LABEL[family!]}，请从 ${units.join(' / ')} 中选择`:'';};
 const moqHint=(l:QuoteDraftLine)=>{const r=quoteMoqStatus(familyOf(l),l);return r.state==='below'||r.state==='unitMismatch'?r.text:'';};const amount=(l:QuoteDraftLine)=>{try{return marketLineAmount(l.qty,l.price);}catch{return '—';}};const total=()=>{try{return marketSum(lines.map(l=>marketLineAmount(l.qty,l.price)));}catch{return '—';}};
 const held=w.state&&header.customerId&&relationHoldReason(w.state,{customerId:header.customerId})?'客户往来已冻结':'';
 const validate=()=>{if(held)throw new Error(held);if(step===0&&(!header.customerId||!header.validUntil||!splitIncoterm(header.deliveryTerms).code||!header.paymentTerms.trim()))throw new Error('请填写客户、有效期、贸易术语与付款条件');if(step===0&&header.currency.trim().toUpperCase()!=='CNY'&&header.fxRate.trim()&&(!/^\d{1,6}(\.\d{1,6})?$/.test(header.fxRate.trim())||!(Number(header.fxRate)>0)))throw new Error('报价汇率须为正数，最多 6 位小数');if(step===1){if(!lines.length||lines.some(l=>(!l.productId&&!l.sourceVersionId)||!l.name.trim()||!l.style.trim()))throw new Error('每个条目须有准确来源、品名和款号');const badUnit=lines.findIndex(l=>!!unitIssue(l));if(badUnit>=0)throw new Error(`第 ${badUnit+1} 个条目计价单位：${unitIssue(lines[badUnit])}`);lines.forEach(l=>marketLineAmount(l.qty,l.price));}};
 const saveQuotation=async()=>{
  // Validate and submit against one rendered workspace snapshot, even if run() has synced again.
  const expectedRevision=w.workspace?.revision;
  if(source.current){
   const current=w.market.quotations.find(q=>q.id===source.current!.id);
   if(!current||stableJson(current)!==source.current.fingerprint)throw new Error('报价已更新，请重新打开后核对');
  }
  const result=await w.command({type:'market.quotation.save',payload:{id:existing?.id,input:{...header,lines:lines.map(line=>({...line,cost:archiveCost(line)??line.cost})),fileIds:existing?.fileIds||[],...(previous?{previousId:previous.id}:{})}}},source.current&&w.workspace?{expectedRevision}:undefined);
  onClose();w.go('quotations',String(result.result.id));
 };
 const activeFabricPresets=w.market.products.filter(p=>p.status==='active'&&p.category==='fabric').slice(0,8).map(p=>({value:p.name,label:p.name}));
 return <MistPage><BackLink onClick={onClose}>{uiText("返回报价")}</BackLink><PageHeader title={uiText(existing?'编辑报价 '+existing.code:previous?`新建版本 V${(previous.revision||1)+1} · ${previous.code.replace(/-V\d+$/,'')}`:'新建报价')}/>{op.error&&<FailureNotice title={"报价未保存"} detail={op.error} />}{noManageableCustomers&&<Banner tone="warn" title={uiText('当前账号暂无可报价的管辖客户')}/>}<div ref={stepRef} className="mist-wizard" role="group" aria-label={uiText(stepName)} tabIndex={-1}><VerticalSteps current={String(step)} onSelect={id=>{if(Number(id)<=step)setStep(Number(id));}} steps={[{id:'0',label:'商业条件'},{id:'1',label:'报价条目'},{id:'2',label:'核对保存'}]}/><Card>{step===0?<FormSection title={uiText("客户与商业条件")}><FormGrid><Field label={uiText("客户")} required error={held?uiText(held):undefined}><Select aria-label={uiText("客户")} placeholder={uiText('选择客户')} options={quoteCustomers.map(c=>({value:c.id,label:c.name}))} value={header.customerId} disabled={!!previous||noManageableCustomers} onChange={e=>update('customerId',e.target.value)}/></Field><Field label={uiText("币种")} required><Select aria-label={uiText("币种")} value={header.currency} options={withCurrent(CURRENCIES,header.currency)} onChange={e=>update('currency',e.target.value)}/></Field><Field label={uiText("季节")}><OptionInput ariaLabel="季节" options={seasonOptions(businessNow().getFullYear(),w.market.seasons)} value={header.season} onChange={v=>update('season',v)}/></Field><Field label={uiText("有效期")} required><TextInput aria-label={uiText("有效期")} type="date" value={header.validUntil} onChange={e=>update('validUntil',e.target.value)}/></Field><Field label={uiText("贸易术语")} required><IncotermPlaceInput value={header.deliveryTerms} onChange={v=>update('deliveryTerms',v)}/></Field><Field label={uiText("付款条件")} required><OptionInput ariaLabel="付款条件" options={CUSTOMER_PAYMENT_TERMS} value={header.paymentTerms} onChange={v=>update('paymentTerms',v)}/></Field>{header.currency.trim().toUpperCase()!=='CNY'&&<Field label={ui`汇率（CNY / ${header.currency.trim().toUpperCase()}）`}><TextInput aria-label={uiText("报价汇率")} inputMode="decimal" placeholder={uiText("例如 7.10")} value={header.fxRate} onChange={e=>update('fxRate',e.target.value)}/></Field>}<Field label={uiText("报价备注")} full><TextArea aria-label={uiText("报价备注")} value={header.note} onChange={e=>update('note',e.target.value)}/></Field></FormGrid></FormSection>:step===1?<><CardHeader title={uiText("报价条目")} tools={<Button onClick={()=>setLines(ls=>[...ls,blankLine()])}>{uiText("增加条目")}</Button>}/>{sourceOptions.length===1&&<Banner tone="warn" title={uiText('还没有可报价的产品或开发版本')} actions={<>{w.session.canAccessView(AppView.Products)&&<Button size="sm" onClick={()=>w.go('products')}>{uiText('建立产品档案')}</Button>}{w.session.canAccessView(AppView.Development)&&<Button size="sm" onClick={()=>w.go('development')}>{uiText('新建开发')}</Button>}</>}/>}{lines.map((l,i)=><FormSection key={i} title={ui`第 ${i+1} 个条目`}><FormGrid><Field label={uiText("产品或版本来源")} full required><Select aria-label={ui`条目${i+1}来源`} value={l.productId?'p:'+l.productId:l.sourceVersionId?'v:'+l.sourceVersionId:''} options={sourceOptions} onChange={e=>choose(i,e.target.value)}/></Field><Field label={uiText("品名")} required><TextInput aria-label={ui`条目${i+1}品名`} value={l.name} onChange={e=>patch(i,{name:e.target.value})}/></Field><Field label={uiText("款号")} required><TextInput aria-label={ui`条目${i+1}款号`} value={l.style} onChange={e=>patch(i,{style:e.target.value})}/></Field><Field label={uiText("数量")} required hint={uiText(moqHint(l)||undefined)}><TextInput aria-label={ui`条目${i+1}数量`} inputMode="decimal" value={l.qty} onChange={e=>patch(i,{qty:e.target.value})}/></Field>{(()=>{const family=familyOf(l),units=quoteUnitOptions(family),issue=l.unit?unitIssue(l):'';return <Field label={uiText("单位")} required error={issue||undefined}>{units?<Select aria-label={ui`条目${i+1}单位`} placeholder={uiText("请选择单位")} options={[...units]} value={units.includes(l.unit)?l.unit:''} onChange={e=>patch(i,{unit:e.target.value})}/>:<TextInput aria-label={ui`条目${i+1}单位`} value={l.unit} onChange={e=>patch(i,{unit:e.target.value})}/>}</Field>;})()}<Field label={uiText("单价")} required><TextInput aria-label={ui`条目${i+1}单价`} inputMode="decimal" value={l.price} onChange={e=>patch(i,{price:e.target.value})}/></Field><Field label={uiText("成本依据单价")}><TextInput aria-label={ui`条目${i+1}成本`} inputMode="decimal" readOnly={archiveCost(l)!==null} value={archiveCost(l)??l.cost} onChange={e=>patch(i,{cost:e.target.value})}/></Field><Field label={uiText("规格")} full><TextArea aria-label={ui`条目${i+1}规格`} value={l.specification} onChange={e=>patch(i,{specification:e.target.value})}/></Field>{(()=>{const family=familyOf(l),units=quoteUnitOptions(family);if(!family||!units)return null;const sp=l.specs||{},set=(k:keyof QuoteLineSpecs,v:string)=>patch(i,{specs:{...sp,[k]:v}});const moq=QUOTE_MOQ_LABEL[family];return <>{QUOTE_SPEC_FIELDS[family].map(f=><Field key={f.key} full={f.key==='composition'} label={uiText(f.unit?`${f.label}（${f.unit}）`:f.label)}>{f.key==='composition'?<CompositionInput ariaLabel={`条目${i+1}${f.label}`} value={sp.composition||''} onChange={v=>set('composition',v)}/>:f.key==='sizeRange'?<SizeRangeInput ariaLabel={`条目${i+1}${f.label}`} placeholder="未填写" value={sp.sizeRange||''} onChange={v=>set('sizeRange',v)}/>:f.key==='weight'?<PresetTextInput ariaLabel={`条目${i+1}${f.label}`} presets={FABRIC_WEIGHT_PRESETS} suffix={f.unit} inputMode="decimal" placeholder="未填写" value={sp.weight||''} onChange={v=>set('weight',v)}/>:f.key==='width'?<PresetTextInput ariaLabel={`条目${i+1}${f.label}`} presets={FABRIC_WIDTH_PRESETS} suffix={f.unit} inputMode="decimal" placeholder="未填写" value={sp.width||''} onChange={v=>set('width',v)}/>:f.key==='mainFabric'&&activeFabricPresets.length?<PresetTextInput ariaLabel={`条目${i+1}${f.label}`} presets={activeFabricPresets} placeholder="未填写" value={sp.mainFabric||''} onChange={v=>set('mainFabric',v)}/>:<TextInput aria-label={ui`条目${i+1}${f.label}`} inputMode={f.unit?'decimal':undefined} placeholder={uiText("未填写")} value={sp[f.key]||''} onChange={e=>set(f.key,e.target.value)}/>}</Field>)}<Field label={ui`${moq} 数量`} ><TextInput aria-label={ui`条目${i+1}${moq}数量`} inputMode="decimal" placeholder={uiText("未填写")} value={sp.moqQty||''} onChange={e=>set('moqQty',e.target.value)}/></Field><Field label={ui`${moq} 单位`}><Select aria-label={ui`条目${i+1}${moq}单位`} placeholder={uiText("请选择单位")} options={[...units]} value={sp.moqUnit&&units.includes(sp.moqUnit)?sp.moqUnit:''} onChange={e=>set('moqUnit',e.target.value)}/></Field></>;})()}</FormGrid><CardFooter><span>{uiText("条目金额 ")}{header.currency} {amount(l)}</span><span className="mist-spacer"/><Button disabled={lines.length===1} onClick={()=>setLines(ls=>ls.filter((_,j)=>j!==i))}>{uiText("移除此条目")}</Button></CardFooter></FormSection>)}</>:<><CardHeader title={uiText("核对报价")}/><CardBody><KeyValue items={[{label:'客户',value:w.state?.customers.find(c=>c.id===header.customerId)?.name||'未选择'},{label:'有效期',value:header.validUntil},{label:'贸易术语 / 付款条件',value:header.deliveryTerms+' / '+header.paymentTerms},...(header.currency.trim().toUpperCase()!=='CNY'?[{label:'报价汇率',value:header.fxRate.trim()?`1 ${header.currency.trim().toUpperCase()} = ${header.fxRate.trim()} CNY`:'未填写'}]:[]),{label:'条目数',value:lines.length},{label:'报价总额',value:header.currency+' '+total()}]}/></CardBody><DataTable ariaLabel={uiText("待保存报价条目")} rowKey={l=>l.id} rows={lines.map((l,i)=>({...l,id:String(i)}))} columns={[{key:'name',header:'品名',width:'1fr',render:l=>l.name},{key:'qty',header:'数量',width:'90px',render:l=>l.qty+' '+l.unit},{key:'moq',header:'MOQ',width:'110px',render:l=>{const r=quoteMoqStatus(familyOf(l),l);return r.state==='below'?<Pill tone="warn">{uiText("低于 MOQ")}</Pill>:l.specs?.moqQty?`${l.specs.moqQty} ${l.specs.moqUnit||''}`:'未填写';}},{key:'price',header:'单价',width:'90px',render:l=>l.price},{key:'amount',header:'金额',width:'100px',render:amount}]}/></>}
 <FormFooter><span className="mist-note">{uiText("第 ")}{uiText(step+1)}{uiText(" / 3 步")}</span><span className="mist-spacer"/>{step>0&&<Button disabled={op.busy} onClick={()=>setStep(s=>s-1)}>{uiText("上一步")}</Button>}{step<2?<Button variant="primary" data-ai-guide="quotation-editor.next" data-ai-guide-label={uiText("下一步")} disabled={op.busy||!!held||noManageableCustomers} onClick={()=>void op.execute(async()=>{validate();setStep(s=>s+1);})}>{uiText("下一步")}</Button>:<Button variant="primary" loading={op.busy} disabled={w.saving||!!w.pending||!!held||noManageableCustomers} onClick={()=>void op.execute(async()=>{await saveQuotation();})}>{uiText("保存报价草稿")}</Button>}</FormFooter></Card></div></MistPage>;
}
type QuoteEditing={mode:'new'}|{mode:'edit'|'revise';id:string};
function QuotationPage(){const w=useMarket(),[editing,setEditing]=useRouteDraft<QuoteEditing|null>(null),canWrite=w.session.hasPermission('quotations:write');
 if(w.route.section?.startsWith('compare:'))return <QuotationHistoryPage key={(w.session.user?.id||'')+':'+(w.workspace?.id||'')+':'+JSON.stringify(w.route)}/>;
 if(w.route.section?.startsWith('feedback'))return <QuotationFeedbackPage key={(w.session.user?.id||'')+':'+(w.workspace?.id||'')+':'+JSON.stringify(w.route)}/>;
 if(w.route.section==='cost-history'||w.route.section?.startsWith('costing:'))return <QuotationCostingPage key={(w.session.user?.id||'')+':'+(w.workspace?.id||'')+':'+JSON.stringify(w.route)}/>;
 if(canWrite&&!editing&&!w.route.id&&(w.route.section?.startsWith('product:')||w.route.section?.startsWith('version:')||w.route.section==='new-for-customer'))return <QuotationEditor key={w.route.section+':'+(w.route.customerId||'')} onClose={()=>w.go('quotations',undefined,w.route.customerId?{customerId:w.route.customerId}:{})}/>;
 if(canWrite&&!editing&&w.route.id&&w.route.section?.startsWith('revise-from:')){const source=w.market.quotations.find(q=>q.id===w.route.id),feedback=source?.feedback?.find(f=>f.id===w.route.section!.slice('revise-from:'.length));if(source)return <QuotationEditor key={w.route.section} previous={source} counter={feedback} onClose={()=>w.go('quotations',source.id,{detail:'full'})}/>;}
 const target=editing&&editing.mode!=='new'?w.market.quotations.find(q=>q.id===editing.id):undefined;
 if(canWrite&&editing&&(editing.mode==='new'||target))return <QuotationEditor key={editing.mode+(target?.id||'')} existing={editing.mode==='edit'?target:undefined} previous={editing.mode==='revise'?target:undefined} onClose={()=>setEditing(null)}/>;
 return <QuotationWorkbench onCreate={()=>setEditing({mode:'new'})} onEdit={q=>setEditing({mode:'edit',id:q.id})} onRevise={q=>setEditing({mode:'revise',id:q.id})} attachments={(q,locked)=><Attachments kind="quotation" row={q} locked={locked}/>} history={id=><History id={id}/>}/>;
}
export const MARKET_PAGES:Record<string,React.FC>={products:ProductPage,quotations:QuotationPage,suppliers:SupplierPage,relations:RelationPage,seasons:SeasonPage,marketing:MarketingPage};
