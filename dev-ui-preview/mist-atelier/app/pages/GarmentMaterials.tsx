import React from 'react';
import {Button,Card,CardHeader,Dialog,Facts,TextLink} from '../../../../components/mist';
import {TRIMMING_CATEGORIES,trimmingParameterFields} from '../../../../server/src/_shared/trimmingFields';
import {uiText,uiUnit} from '../../../../services/interfaceLanguage';
import {MATERIAL_COLORS,MATERIAL_NATURES,MATERIAL_PROVIDERS,materialChangeBlocker,type GarmentMaterialUse,type MaterialUseDetails} from '../../../../server/src/shared/mistGarmentMaterials';
import {relationHoldReason,supplierRelationArchivedReason} from '../../../../server/src/shared/mistRelationHold';
import {supplierBusinessDay,supplierUnavailableReason} from '../../../../server/src/shared/mistSupplierStatus';
import type {MistCommand,MistDev,MistState,MistVersion} from '../../../../server/src/shared/mistWorkspace';
import {businessNow} from '../runtime/businessClock';
import {useMistWorkspace} from '../runtime/workspace';
import {useMistSession,useOptionalMistSession} from '../runtime/auth';
import {View} from '../../../../types';
import {useNav} from '../nav';
import {FileName} from '../runtime/files';
import {ModuleEditorDialog,type ModuleEditorSpec,type ModuleField,type ModuleValues} from './modules/ModuleWorkbench';
import {useRevisionLock,validRevision,type RevisionLockSnapshot} from './modules/useRevisionLock';
import {isDevWritableInScope} from './DevListPage';
import {collectHiddenTextTokens,replaceHiddenCounterpartyNames} from '../runtime/riskPrivacy';
import {hiddenSideContactData} from './ConfirmationEmailPicker';

const options=(labels:Record<string,string>)=>Object.entries(labels).map(([value,label])=>({value,label}));
const usageFields:ModuleField[]=[
  {key:'position',label:'使用部位',required:true},{key:'specification',label:'选定规格'},{key:'color',label:'选定颜色'},
  {key:'perPiece',label:'每件用量',required:true},{key:'unit',label:'用量单位',required:true},
  {key:'provider',label:'提供方式',type:'select',required:true,options:options(MATERIAL_PROVIDERS)},
  {key:'colorMode',label:'配色要求',type:'select',required:true,options:options(MATERIAL_COLORS)},{key:'colorReference',label:'配色参照'},
];
function details(values:ModuleValues):MaterialUseDetails{
  return {position:String(values.position||''),specification:String(values.specification||''),color:String(values.color||''),perPiece:String(values.perPiece||''),
    unit:String(values.unit||''),provider:values.provider as MaterialUseDetails['provider'],colorMode:values.colorMode as MaterialUseDetails['colorMode'],colorReference:String(values.colorReference||'')};
}
export function MaterialFacts({use}:{use:GarmentMaterialUse}){
  const {state}=useMistWorkspace(),session=useOptionalMistSession(),{go}=useNav();
  const canOpenProducts=!session?.canAccessView||session.canAccessView(View.Products);
  const canReadCustomers=!session||session.hasPermission('relations:read');
  const canReadSuppliers=!session||session.hasPermission('suppliers:read');
  const canReadCost=!session||session.hasPermission('sensitive:cost');
  const hiddenNames=React.useMemo(()=>collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers},state?hiddenSideContactData(state,canReadCustomers,canReadSuppliers).hiddenTerms:undefined),[state,canReadCustomers,canReadSuppliers]);
  const maskText=(raw?:string|null)=>(raw&&hiddenNames.length?replaceHiddenCounterpartyNames(raw,hiddenNames):raw||'');
  const q=use.offer,p=use.catalog,source=state?.market?.products?.find(s=>s.id===p.id);
  const priceHidden=!canReadCost||Boolean((q as {priceMasked?:boolean}|undefined)?.priceMasked);
  const showOfferTerms=Boolean(q?.terms.conditions&&!priceHidden&&canReadSuppliers);
  return <div className="mist-col"><Facts items={[
    {label:use.trimTaskId?'辅料任务':'辅料档案',value:source&&canOpenProducts?<TextLink onClick={()=>go('products',p.id,{detail:'full'})}>{p.sku} · {maskText(p.name)}</TextLink>:p.sku+' · '+maskText(p.name)},
    {label:'使用部位',value:maskText(use.position)},{label:'每件用量',value:`${use.perPiece} ${uiUnit(use.unit)}`.trim()},
    {label:'选定规格',value:maskText(use.specification||p.specification)||'—'},{label:'选定颜色',value:maskText(use.color)||'—'},
    {label:'配色要求',value:uiText(MATERIAL_COLORS[use.colorMode])},{label:'配色参照',value:maskText(use.colorReference)||'—'},
    {label:'提供方式',value:uiText(MATERIAL_PROVIDERS[use.provider])},{label:'材料来源',value:uiText(MATERIAL_NATURES[use.nature])},
    ...(p.composition?[{label:'材质与成分',value:maskText(p.composition)}]:[]),
    ...(p.profile?[{label:'辅料分类',value:uiText(TRIMMING_CATEGORIES.find(c=>c.value===p.profile?.category)?.label||p.profile.category)},
      ...trimmingParameterFields(p.profile.category).filter(f=>p.profile!.parameters[f.key]&&(canReadSuppliers||f.key!=='supplierInformation')).map(f=>({label:f.label,value:maskText(p.profile!.parameters[f.key])}))]:[]),
    ...(p.manufacturerName?[{label:'生产厂家',value:canReadSuppliers?maskText(p.manufacturerName):uiText('已隐藏')}]:[]),
    ...(q?[{label:'报价供应商',value:canReadSuppliers?q.supplierName:uiText('已隐藏')},{label:'供应商品号',value:canReadSuppliers?(q.supplierCode||'—'):uiText('已隐藏')},
      {label:'供应报价',value:priceHidden?uiText('已隐藏'):`${q.currency} ${q.price} / ${uiUnit(q.terms.unit)}`},{label:'报价日期',value:q.terms.date},
      ...(q.moq?[{label:'起订量',value:`${q.moq} ${uiUnit(q.terms.moqUnit||'')}`.trim()}]:[]),...(showOfferTerms?[{label:'适用条件',value:maskText(q.terms.conditions)}]:[])]:[]),
  ]}/>{p.fileIds.map(id=>{const f=state?.files.find(x=>x.id===id);return f?<FileName key={id} file={f} label={maskText(f.name)} formatName={maskText}/>:null;})}{canReadSuppliers&&!priceHidden&&q?.terms.fileIds.map(id=>{const f=state?.files.find(x=>x.id===id);return f?<FileName key={id} file={f} label={maskText(f.name)} formatName={maskText}/>:null;})}</div>;
}
export function GarmentMaterialRows({rows,edit,remove}:{rows:GarmentMaterialUse[];edit?:(m:GarmentMaterialUse)=>void;remove?:(m:GarmentMaterialUse)=>void}){
  const {state}=useMistWorkspace(),session=useOptionalMistSession();
  const canReadCustomers=!session||session.hasPermission('relations:read');
  const canReadSuppliers=!session||session.hasPermission('suppliers:read');
  const hiddenNames=React.useMemo(()=>collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers},state?hiddenSideContactData(state,canReadCustomers,canReadSuppliers).hiddenTerms:undefined),[state,canReadCustomers,canReadSuppliers]);
  const maskText=(raw?:string|null)=>(raw&&hiddenNames.length?replaceHiddenCounterpartyNames(raw,hiddenNames):raw||'');
  const [selected,setSelected]=React.useState<string|null>(null),detail=rows.find(m=>m.id===selected);
  return <div className="mist-col">{rows.map(m=><div key={m.id} className="mist-row" data-wrap="" data-material-use={m.id}>
    <TextLink onClick={()=>setSelected(m.id)}>{maskText(m.position)} · {m.catalog.sku} · {maskText(m.catalog.name)}</TextLink>
    <span className="mist-num">{m.perPiece} {uiUnit(m.unit)}</span><span>{uiText(MATERIAL_PROVIDERS[m.provider])}</span><span className="mist-spacer"/>
    {edit&&<Button size="sm" onClick={()=>edit(m)}>{uiText('修改用法')}</Button>}{remove&&<Button size="sm" onClick={()=>remove(m)}>{uiText('移除')}</Button>}
  </div>)}{detail&&<Dialog open title={maskText(detail.position)+' · '+maskText(detail.catalog.name)} preserveTitle onClose={()=>setSelected(null)}><MaterialFacts use={detail}/></Dialog>}</div>;
}
export function GarmentMaterials({dev,version}:{dev:MistDev;version:MistVersion}){
  const w=useMistWorkspace(),session=useMistSession(),[editor,setEditor]=React.useState<ModuleEditorSpec|null>(null);
  const scopeKey=`${session.sessionKey ?? ''}\0${session.user?.id ?? ''}\0${w.workspace?.id ?? ''}\0${dev.id}\0${version.id}`;
  const lock=useRevisionLock(scopeKey,validRevision(w.workspace?.revision),()=>{setEditor(null);},w.getLiveRevision);
  const runRef=React.useRef(w.run);
  React.useLayoutEffect(()=>{runRef.current=w.run;},[w.run]);
  const runLocked=async(command:MistCommand,snap:RevisionLockSnapshot)=>{
    if(!lock.isCurrent(snap.scope,snap.epoch))throw new Error(uiText('当前上下文已切换，请重新操作'));
    const options=snap.expectedRevision===undefined?undefined:{expectedRevision:snap.expectedRevision};
    try{
      const receipt=await runRef.current(command,options);
      lock.recordReceipt(snap.expectedRevision,receipt,snap.scope,snap.epoch);
      return receipt;
    }catch(err){
      lock.refreshOnConflict(snap,err);
      throw err;
    }
  };
  const products=(w.state?.market?.products||[]).filter(p=>p.status==='active'&&p.category==='trimming');
  const confirmedTasks=(dev.trimTasks ?? []).filter(task=>task.confirmed);
  const devWritable=isDevWritableInScope(dev,w.state,w.workspace?.access,session.user?.id||'');
  const allowed=session.hasPermission('products:write')&&session.hasPermission('products:read')&&devWritable,stop=w.state?materialChangeBlocker(w.state,dev,version):'正在读取';
  const canReadCustomers=session.hasPermission('relations:read');
  const canReadSuppliers=session.hasPermission('suppliers:read');
  const canReadCost=session.hasPermission('sensitive:cost');
  const liveStateRef=React.useRef<MistState|null|undefined>(w.state);
  liveStateRef.current=w.state;
  const liveDevRef=React.useRef(dev);
  liveDevRef.current=dev;
  const liveCanReadCustomersRef=React.useRef(canReadCustomers);
  liveCanReadCustomersRef.current=canReadCustomers;
  const liveCanReadSuppliersRef=React.useRef(canReadSuppliers);
  liveCanReadSuppliersRef.current=canReadSuppliers;
  const liveCanReadCostRef=React.useRef(canReadCost);
  liveCanReadCostRef.current=canReadCost;
  const maskForLive=(raw?:string|null)=>{
    if(!raw)return '';
    const liveSt=liveStateRef.current;
    const hidden=collectHiddenTextTokens(liveSt,{canReadCustomers:liveCanReadCustomersRef.current,canReadSuppliers:liveCanReadSuppliersRef.current},liveSt?hiddenSideContactData(liveSt,liveCanReadCustomersRef.current,liveCanReadSuppliersRef.current).hiddenTerms:undefined);
    return hidden.length?replaceHiddenCounterpartyNames(raw,hidden):raw;
  };
  const liveTrimProducts=()=>(liveStateRef.current?.market?.products||[]).filter(p=>p.status==='active'&&p.category==='trimming');
  const liveConfirmedTasks=()=>{
    const liveDev=liveStateRef.current?.devs?.find(d=>d.id===liveDevRef.current.id)||liveDevRef.current;
    return (liveDev.trimTasks ?? []).filter(task=>task.confirmed);
  };
  const supplierOfferBlocker=(liveState:MistState|null|undefined,supplierId:string,hideName:boolean):string=>{
    if(!liveState||!supplierId)return '';
    const supplier=liveState.market?.suppliers?.find(r=>r.id===supplierId);
    if(!supplier)return '所选供应商不可用';
    const unavail=supplierUnavailableReason(supplier,supplierBusinessDay(businessNow()));
    if(unavail)return hideName?'所选供应商当前不可用':unavail;
    const archived=supplierRelationArchivedReason(liveState,supplierId,hideName);
    if(archived)return archived;
    const held=relationHoldReason(liveState,{supplierId},hideName);
    if(held)return held;
    return '';
  };
  const wsBusy=Boolean(w.saving||w.pending||w.pendingCreate);
  const canEditMaterials=allowed&&!stop;
  const canEditMaterialsRef=React.useRef(canEditMaterials);
  canEditMaterialsRef.current=canEditMaterials;
  React.useEffect(()=>{if(!canEditMaterials&&!wsBusy)setEditor(null);},[canEditMaterials,wsBusy]);
  const write=(use?:GarmentMaterialUse)=>{
    const snap=lock.capture(),base={devId:dev.id,versionId:version.id};
    const buildProductOptions=()=>[{value:'',label:'请选择'},...liveTrimProducts().map(p=>({value:p.id,label:`${p.sku} · ${maskForLive(p.name)}`,preserveLabel:true}))];
    const buildTrimTaskOptions=()=>liveConfirmedTasks().map(task=>({value:task.id,label:`${task.code} · ${maskForLive(task.confirmed!.name)}`,preserveLabel:true}));
    const fields:ModuleField[]=use?[]:[
      {key:'nature',label:'材料来源',type:'select',required:true,options:options({
        existing:MATERIAL_NATURES.existing,substitute:MATERIAL_NATURES.substitute,
        ...(confirmedTasks.length ? { developed: MATERIAL_NATURES.developed } : {}),
      }),optionsOf:()=>options({
        existing:MATERIAL_NATURES.existing,substitute:MATERIAL_NATURES.substitute,
        ...(liveConfirmedTasks().length ? { developed: MATERIAL_NATURES.developed } : {}),
      })},
      {key:'productId',label:'选用辅料',type:'select',required:true,when:{key:'nature',values:['existing','substitute']},
        options:buildProductOptions(),optionsOf:buildProductOptions},
      {key:'trimTaskId',label:'已确认辅料',type:'select',required:true,when:{key:'nature',values:['developed']},
        options:buildTrimTaskOptions(),optionsOf:buildTrimTaskOptions},
      ...(canReadSuppliers&&canReadCost?products.flatMap(p=>{
        const eligibleSources=(liveState:MistState|null|undefined,hideName:boolean)=>{
          const prod=liveState?.market?.products?.find(x=>x.id===p.id)||p;
          return (prod.sources||[]).filter(s=>s.quoteTerms&&!s.priceMasked&&!supplierOfferBlocker(liveState,s.supplierId,hideName));
        };
        const initialSources=eligibleSources(w.state,!canReadSuppliers);
        const quoteOptions=()=>{
          const liveState=liveStateRef.current;
          const liveCanRead=liveCanReadSuppliersRef.current;
          const liveCanCost=liveCanReadCostRef.current;
          if(!liveCanRead||!liveCanCost)return [{value:'',label:'未选报价'}];
          return [{value:'',label:'未选报价'},...eligibleSources(liveState,!liveCanRead).map(s=>{
            const name=liveState?.market?.suppliers?.find(r=>r.id===s.supplierId)?.name||uiText('已隐藏');
            return {value:s.supplierId,label:`${name} · ${s.price} ${s.currency}/${s.quoteTerms!.unit} · ${s.quoteTerms!.date}`,preserveLabel:true};
          })];
        };
        return initialSources.length?[{key:'quote_'+p.id,label:'供应报价',type:'select' as const,when:[{key:'productId',values:[p.id]},{key:'nature',values:['existing','substitute']}],optionsOf:quoteOptions}]:[];
      }):[]),
    ];
    const hasHiddenText=(raw?:string|null)=>Boolean(raw&&maskForLive(raw)!==raw);
    const posHidden=Boolean(use&&hasHiddenText(use.position));
    const specHidden=Boolean(use&&hasHiddenText(use.specification));
    const colorHidden=Boolean(use&&hasHiddenText(use.color));
    const colorRefHidden=Boolean(use&&hasHiddenText(use.colorReference));
    const guardedUsageFields:ModuleField[]=usageFields.map(f=>{
      if((f.key==='position'&&posHidden)||(f.key==='specification'&&specHidden)||(f.key==='color'&&colorHidden)||(f.key==='colorReference'&&colorRefHidden)){
        return {...f,required:false,readonly:true,hint:'含保密信息，当前不可改写'};
      }
      return f;
    });
    const safePrefill=(raw?:string|null)=>hasHiddenText(raw)?'':(raw||'');
    setEditor({title:use?'修改用法':'选用辅料',submitLabel:'保存用料',initialValues:{productId:'',trimTaskId:'',nature:'existing',position:posHidden?'':(use?.position||''),perPiece:use?.perPiece||'',unit:use?.unit||'',
      provider:use?.provider||'',colorMode:use?.colorMode||'unspecified',colorReference:colorRefHidden?'':(use?.colorReference||''),color:colorHidden?'':(use?.color||''),specification:specHidden?'':(use?.specification||'')},
      fields:[...fields,...guardedUsageFields],
      derive:(key,value)=>{
        if (key==='trimTaskId') {
          const task=liveConfirmedTasks().find(row=>row.id===value);
          return {unit:task?.unit??'',specification:safePrefill(task?.confirmed?.specification),color:safePrefill(task?.confirmed?.color)};
        }
        if (key==='nature') return {productId:'',trimTaskId:'',unit:'',specification:'',color:''};
        if (key!=='productId') return {};
        const product=liveTrimProducts().find(row=>row.id===value);
        return {unit:product?.unit??'',specification:safePrefill(product?.specification),color:safePrefill(product?.color)};
      },
      submit:values=>{
        if(!canEditMaterialsRef.current)throw new Error('当前不能维护本版辅料');
        const usage=details(values),id=String(values.productId||''),supplier=String(values['quote_'+id]||'');
        const rawPerPiece=usage.perPiece.trim(),perPieceNum=Number(rawPerPiece);
        if(!/^\d+(?:\.\d{1,4})?$/.test(rawPerPiece)||!Number.isFinite(perPieceNum)||!(perPieceNum>0)||perPieceNum>1e6){
          throw new Error('每件用量须为大于 0 且不超过 1,000,000 的有效数字');
        }
        const normalizedUsage={
          ...usage,
          perPiece:rawPerPiece,
          ...(posHidden&&use?{position:use.position}:{}),
          ...(specHidden&&use?{specification:use.specification}:{}),
          ...(colorHidden&&use?{color:use.color}:{}),
          ...(colorRefHidden&&use?{colorReference:use.colorReference}:{}),
        };
        if (use) return runLocked({type:'development.material.edit',payload:{...base,useId:use.id,...normalizedUsage}},snap);
        if (values.nature==='developed') {
          const trimTaskId=String(values.trimTaskId||'');
          if(!liveConfirmedTasks().some(t=>t.id===trimTaskId))throw new Error('所选已确认辅料任务不可用，请重新选择');
          return runLocked({type:'development.material.addDeveloped',
            payload:{...base,trimTaskId,...normalizedUsage}},snap);
        }
        if(!liveTrimProducts().some(p=>p.id===id))throw new Error('所选辅料档案不可用或已归档，请重新选择');
        if (supplier) {
          if(!liveCanReadSuppliersRef.current||!liveCanReadCostRef.current)throw new Error('当前账号没有查看供应报价权限，不能指定供应报价');
          const blocked=supplierOfferBlocker(liveStateRef.current,supplier,!liveCanReadSuppliersRef.current);
          if(blocked)throw new Error(blocked);
        }
        return runLocked({type:'development.material.add',payload:{...base,productId:id,nature:values.nature as 'existing'|'substitute',
          ...(supplier?{offerSupplierId:supplier}:{}),...normalizedUsage}},snap);
      }});
  };
  const remove=(use:GarmentMaterialUse)=>{const snap=lock.capture();setEditor({title:'移除用料',description:maskForLive(use.position)+' · '+maskForLive(use.catalog.name),submitLabel:'移除',submitVariant:'danger',fields:[],initialValues:{},
    submit:()=>{
      if(!canEditMaterialsRef.current)throw new Error('当前不能移除本版辅料');
      return runLocked({type:'development.material.remove',payload:{devId:dev.id,versionId:version.id,useId:use.id}},snap);
    }});};
  if(!version.materialUses?.length&&(!allowed||stop)&&!editor&&!wsBusy)return null;
  return <Card><CardHeader title={uiText('本版辅料')} tools={allowed?<Button size="sm" disabled={!!stop||wsBusy} title={stop?uiText(stop):wsBusy?uiText('正在保存，请稍候'):undefined} onClick={()=>write()}>{uiText('选用辅料')}</Button>:undefined}/>
    <GarmentMaterialRows rows={version.materialUses||[]} edit={allowed&&!stop&&!wsBusy?write:undefined} remove={allowed&&!stop&&!wsBusy?remove:undefined}/>
    <ModuleEditorDialog spec={(canEditMaterials||wsBusy)?editor:null} onClose={()=>setEditor(null)}/>
  </Card>;
}
