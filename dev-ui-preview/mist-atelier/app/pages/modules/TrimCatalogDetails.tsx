import React from 'react';
import {Button,CardHeader,KeyValue} from '../../../../../components/mist';
import {uiText,useInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {TRIMMING_CATEGORIES,trimmingParameterFields,type TrimmingCategory} from '../../../../../server/src/_shared/trimmingFields';
import type {MarketProduct} from '../../../../../server/src/shared/mistMarket';
import {isServiceSupplier,productionSupplierUnavailableReason,supplierBusinessDay} from '../../../../../server/src/shared/mistSupplierStatus';
import {businessNow} from '../../runtime/businessClock';
import {useMistWorkspace} from '../../runtime/workspace';
import {useMistSession} from '../../runtime/auth';
import {collectHiddenTextTokens,replaceHiddenCounterpartyNames} from '../../runtime/riskPrivacy';
import {ModuleEditorDialog,type ModuleEditorSpec} from './ModuleWorkbench';
import {useRevisionLock,validRevision} from './useRevisionLock';

const ALLOWED_MANUFACTURER_CATEGORIES = new Set(['Supplier', 'Agent', 'Partner']);

export function TrimCatalogDetails({product}:{product:MarketProduct}){
  useInterfaceLanguage();
  const workspace=useMistWorkspace(),session=useMistSession(),profile=product.trimProfile;
  const [editor,setEditor]=React.useState<ModuleEditorSpec|null>(null);
  const scopeKey=`${session.sessionKey ?? ''}\0${session.user?.id ?? ''}\0${workspace.workspace?.id ?? ''}\0${product.id}`;
  const lock=useRevisionLock(scopeKey,validRevision(workspace.workspace?.revision),()=>{setEditor(null);},workspace.getLiveRevision);
  const runRef=React.useRef(workspace.run);
  React.useLayoutEffect(()=>{runRef.current=workspace.run;},[workspace.run]);
  const relations=workspace.state?.market?.relations||[],suppliers=workspace.state?.market?.suppliers||[],canSeeMaker=session.hasPermission('relations:read');
  const canSeeSuppliers=session.hasPermission('suppliers:read');
  const manageableCustomers=workspace.workspace?.access?.manageableCustomerIds;
  const hiddenNames=React.useMemo(
    ()=>collectHiddenTextTokens(workspace.state,{canReadCustomers:canSeeMaker,canReadSuppliers:canSeeSuppliers}),
    [workspace.state,canSeeMaker,canSeeSuppliers],
  );
  const maskTrimText=React.useCallback((raw?:string|null)=>{
    if(!raw)return '';
    return hiddenNames.length?replaceHiddenCounterpartyNames(raw,hiddenNames):raw;
  },[hiddenNames]);
  const canEdit=session.hasPermission('products:write')&&product.status==='active';
  const locked=workspace.saving||!!workspace.pending||!!workspace.pendingCreate;
  const canEditRef=React.useRef(canEdit);
  const canSeeMakerRef=React.useRef(canSeeMaker);
  const canSeeSuppliersRef=React.useRef(canSeeSuppliers);
  const relationsRef=React.useRef(relations);
  const suppliersRef=React.useRef(suppliers);
  const manageableCustomersRef=React.useRef(manageableCustomers);
  const lockedRef=React.useRef(locked);
  React.useLayoutEffect(()=>{
    canEditRef.current=canEdit;
    canSeeMakerRef.current=canSeeMaker;
    canSeeSuppliersRef.current=canSeeSuppliers;
    relationsRef.current=relations;
    suppliersRef.current=suppliers;
    manageableCustomersRef.current=manageableCustomers;
    lockedRef.current=locked;
  },[canEdit,canSeeMaker,canSeeSuppliers,relations,suppliers,manageableCustomers,locked]);
  React.useEffect(()=>{if(!canEdit&&!workspace.saving)setEditor(null);},[canEdit,workspace.saving]);
  const maker=profile?.manufacturerRelationId?relations.find(r=>r.id===profile.manufacturerRelationId):undefined;
  const makerHiddenBySupplier=Boolean(maker&&!canSeeSuppliers&&(maker.supplierId||maker.category==='Supplier'));
  const edit=()=>{
    if(!canEditRef.current||lockedRef.current)return;
    const snap=lock.capture();
    const origCategory=profile?.category||'';
    const origParams=profile?.parameters||{};
    const hiddenParamKeys=new Set<string>();
    const initialParamEntries: Array<[string, string]> = [];
    for(const [k,v] of Object.entries(origParams)){
      if(!origCategory)continue;
      const isHidden=Boolean(v)&&(maskTrimText(v)!==v||(!canSeeSuppliers&&k==='supplierInformation'));
      if(isHidden){
        hiddenParamKeys.add(k);
        initialParamEntries.push([origCategory+'_'+k,'']);
      }else{
        initialParamEntries.push([origCategory+'_'+k,v]);
      }
    }
    const isRelationEligibleMaker=(r:typeof relations[number],liveSuppliers:typeof suppliers,liveCanSup:boolean,liveManageable:typeof manageableCustomers,day:string)=>{
      if(r.status!=='active'||r.hold)return false;
      const isSupplierRelation=Boolean(r.supplierId||r.category==='Supplier');
      const isAllowedManufacturer=isSupplierRelation||ALLOWED_MANUFACTURER_CATEGORIES.has(r.category);
      if(!isAllowedManufacturer)return false;
      if(isSupplierRelation&&!liveCanSup)return false;
      if(r.customerId&&liveManageable&&!liveManageable.includes(r.customerId))return false;
      if(r.supplierId){
        const sup=liveSuppliers.find(s=>s.id===r.supplierId);
        if(!sup||isServiceSupplier(sup))return false;
        if(productionSupplierUnavailableReason({...sup,status:sup.status||'active'},day))return false;
      }
      return true;
    };
    const buildMakerOptions=()=>{
      const liveRelations=relationsRef.current;
      const liveSuppliers=suppliersRef.current;
      const liveCanSup=canSeeSuppliersRef.current;
      const liveManageable=manageableCustomersRef.current;
      const day=supplierBusinessDay(businessNow());
      const liveMaker=profile?.manufacturerRelationId?liveRelations.find(r=>r.id===profile.manufacturerRelationId):undefined;
      const liveMakerHidden=Boolean(liveMaker&&!liveCanSup&&(liveMaker.supplierId||liveMaker.category==='Supplier'));
      return [
        {value:'',label:'未关联'},
        ...liveRelations
          .filter(r=>r.id===liveMaker?.id||isRelationEligibleMaker(r,liveSuppliers,liveCanSup,liveManageable,day))
          .map(r=>({value:r.id,label:r.id===liveMaker?.id&&liveMakerHidden?uiText('已隐藏'):r.name,preserveLabel:true})),
      ];
    };
    setEditor({title:'编辑辅料资料',submitLabel:'保存',
      initialValues:{category:origCategory,manufacturer:maker?.id||'',...Object.fromEntries(initialParamEntries)},
      fields:[
        {key:'category',label:'辅料分类',type:'select',required:true,options:[...TRIMMING_CATEGORIES]},
        ...(canSeeMaker?[{key:'manufacturer',label:'生产厂家',type:'select' as const,options:buildMakerOptions(),optionsOf:buildMakerOptions}]:[]),
        ...TRIMMING_CATEGORIES.flatMap(c=>trimmingParameterFields(c.value).filter(f=>canSeeSuppliers||f.key!=='supplierInformation').map(f=>{
          const fieldHidden=c.value===origCategory&&hiddenParamKeys.has(f.key);
          return {key:c.value+'_'+f.key,label:f.label,when:{key:'category',values:[c.value]},...(fieldHidden?{readonly:true,placeholder:uiText('已隐藏')}:{})};
        })),
      ],
      submit:async values=>{
        if(!canEditRef.current)throw new Error(uiText('当前无权编辑辅料资料'));
        if(!lock.isCurrent(snap.scope,snap.epoch))throw new Error(uiText('当前上下文已切换，请重新操作'));
        const category=values.category as TrimmingCategory,parameters:Record<string,string>={};
        for(const f of trimmingParameterFields(category)){
          if(category===origCategory&&hiddenParamKeys.has(f.key)){
            if(f.key!=='supplierInformation'||canSeeSuppliersRef.current){
              const origVal=origParams[f.key];
              if(origVal)parameters[f.key]=origVal;
            }
            continue;
          }
          const v=String(values[category+'_'+f.key]||'').trim();
          if(v)parameters[f.key]=v;
        }
        const manufacturer=String(values.manufacturer||'');
        const liveCanMaker=canSeeMakerRef.current;
        const liveCanSup=canSeeSuppliersRef.current;
        const liveManageable=manageableCustomersRef.current;
        if(liveCanMaker&&manufacturer&&manufacturer!==(maker?.id||'')){
          const picked=relationsRef.current.find(r=>r.id===manufacturer);
          const validMaker=Boolean(picked&&isRelationEligibleMaker(picked,suppliersRef.current,liveCanSup,liveManageable,supplierBusinessDay(businessNow())));
          if(!validMaker)throw new Error(uiText('所选生产厂家不可用，请重新选择'));
        }
        try{
          const receipt=await runRef.current({type:'market.product.trimProfile.save',payload:{productId:product.id,category,parameters,
            ...(liveCanMaker&&manufacturer!==(maker?.id||'')?{manufacturerRelationId:manufacturer||null}:{})}},snap.expectedRevision===undefined?undefined:{expectedRevision:snap.expectedRevision});
          lock.recordReceipt(snap.expectedRevision,receipt,snap.scope,snap.epoch);
          return receipt;
        }catch(err){
          lock.refreshOnConflict(snap,err);
          throw err;
        }
      },
    });
  };
  const items=profile?[{label:'辅料分类',value:uiText(TRIMMING_CATEGORIES.find(c=>c.value===profile.category)?.label||profile.category)},
    ...(maker?[{label:'生产厂家',value:(!canSeeMaker||makerHiddenBySupplier)?uiText('已隐藏'):maker.name}]:[]),
    ...trimmingParameterFields(profile.category).filter(f=>profile.parameters[f.key]).map(f=>({label:f.label,value:f.key==='supplierInformation'&&!canSeeSuppliers?uiText('已隐藏'):maskTrimText(profile.parameters[f.key])}))]:[];
  return <section className="mist-product-section" aria-label={uiText('辅料资料')}><CardHeader title={uiText('辅料资料')} tools={canEdit?<Button size="sm" disabled={locked} onClick={edit}>{uiText('编辑辅料资料')}</Button>:undefined}/>
    {items.length>0&&<KeyValue items={items}/>}<ModuleEditorDialog spec={canEdit||workspace.saving?editor:null} onClose={()=>setEditor(null)}/>
  </section>;
}
