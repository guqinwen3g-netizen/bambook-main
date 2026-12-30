import React from 'react';
import {Button,CardHeader,KeyValue} from '../../../../../components/mist';
import {uiText,useInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {TRIMMING_CATEGORIES,trimmingParameterFields,type TrimmingCategory} from '../../../../../server/src/_shared/trimmingFields';
import type {MarketProduct} from '../../../../../server/src/shared/mistMarket';
import {useMistWorkspace} from '../../runtime/workspace';
import {useMistSession} from '../../runtime/auth';
import {ModuleEditorDialog,type ModuleEditorSpec} from './ModuleWorkbench';
import {useRevisionLock,validRevision} from './useRevisionLock';

export function TrimCatalogDetails({product}:{product:MarketProduct}){
  useInterfaceLanguage();
  const workspace=useMistWorkspace(),session=useMistSession(),profile=product.trimProfile;
  const [editor,setEditor]=React.useState<ModuleEditorSpec|null>(null);
  const scopeKey=`${session.sessionKey ?? ''}\0${session.user?.id ?? ''}\0${workspace.workspace?.id ?? ''}\0${product.id}`;
  const lock=useRevisionLock(scopeKey,validRevision(workspace.workspace?.revision),()=>{setEditor(null);},workspace.getLiveRevision);
  const runRef=React.useRef(workspace.run);
  React.useLayoutEffect(()=>{runRef.current=workspace.run;},[workspace.run]);
  const relations=workspace.state?.market?.relations||[],canSeeMaker=session.hasPermission('relations:read');
  const canSeeSuppliers=session.hasPermission('suppliers:read');
  const manageableCustomers=workspace.workspace?.access?.manageableCustomerIds;
  const canEdit=session.hasPermission('products:write')&&product.status==='active';
  const locked=workspace.saving||!!workspace.pending||!!workspace.pendingCreate;
  const canEditRef=React.useRef(canEdit);
  const lockedRef=React.useRef(locked);
  React.useLayoutEffect(()=>{canEditRef.current=canEdit;lockedRef.current=locked;},[canEdit,locked]);
  React.useEffect(()=>{if(!canEdit&&!workspace.saving)setEditor(null);},[canEdit,workspace.saving]);
  const maker=profile?.manufacturerRelationId?relations.find(r=>r.id===profile.manufacturerRelationId):undefined;
  const makerHiddenBySupplier=Boolean(maker&&!canSeeSuppliers&&(maker.supplierId||maker.category==='Supplier'));
  const edit=()=>{
    if(!canEditRef.current||lockedRef.current)return;
    const snap=lock.capture();
    setEditor({title:'编辑辅料资料',submitLabel:'保存',
      initialValues:{category:profile?.category||'',manufacturer:maker?.id||'',
        ...Object.fromEntries(Object.entries(profile?.parameters||{}).map(([k,v])=>[profile!.category+'_'+k,v]))},
      fields:[
        {key:'category',label:'辅料分类',type:'select',required:true,options:[...TRIMMING_CATEGORIES]},
        ...(canSeeMaker?[{key:'manufacturer',label:'生产厂家',type:'select' as const,options:[{value:'',label:'未关联'},...relations.filter(r=>r.id===maker?.id||(r.status==='active'&&(!r.customerId||!manageableCustomers||manageableCustomers.includes(r.customerId))&&(canSeeSuppliers||(!r.supplierId&&r.category!=='Supplier')))).map(r=>({value:r.id,label:r.id===maker?.id&&makerHiddenBySupplier?uiText('已隐藏'):r.name,preserveLabel:true}))]}]:[]),
        ...TRIMMING_CATEGORIES.flatMap(c=>trimmingParameterFields(c.value).filter(f=>canSeeSuppliers||f.key!=='supplierInformation').map(f=>({key:c.value+'_'+f.key,label:f.label,when:{key:'category',values:[c.value]}}))),
      ],
      submit:async values=>{
        if(!canEditRef.current)throw new Error(uiText('当前无权编辑辅料资料'));
        if(!lock.isCurrent(snap.scope,snap.epoch))throw new Error(uiText('当前上下文已切换，请重新操作'));
        const category=values.category as TrimmingCategory,parameters:Record<string,string>={};
        for(const f of trimmingParameterFields(category)){const v=String(values[category+'_'+f.key]||'').trim();if(v)parameters[f.key]=v;}
        const manufacturer=String(values.manufacturer||'');
        try{
          const receipt=await runRef.current({type:'market.product.trimProfile.save',payload:{productId:product.id,category,parameters,
            ...(canSeeMaker&&manufacturer!==(maker?.id||'')?{manufacturerRelationId:manufacturer||null}:{})}},snap.expectedRevision===undefined?undefined:{expectedRevision:snap.expectedRevision});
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
    ...trimmingParameterFields(profile.category).filter(f=>profile.parameters[f.key]).map(f=>({label:f.label,value:f.key==='supplierInformation'&&!canSeeSuppliers?uiText('已隐藏'):profile.parameters[f.key]}))]:[];
  return <section className="mist-product-section" aria-label={uiText('辅料资料')}><CardHeader title={uiText('辅料资料')} tools={canEdit?<Button size="sm" disabled={locked} onClick={edit}>{uiText('编辑辅料资料')}</Button>:undefined}/>
    {items.length>0&&<KeyValue items={items}/>}<ModuleEditorDialog spec={canEdit||workspace.saving?editor:null} onClose={()=>setEditor(null)}/>
  </section>;
}
