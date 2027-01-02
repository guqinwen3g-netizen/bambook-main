import {TRIMMING_CATEGORIES,validateTrimmingCategoryParameters,type TrimmingCategory,type TrimmingCategoryParameters} from '../_shared/trimmingFields';
import {isCalendarDay,mistBusinessDate} from './mistBusinessClock';
import {isServiceSupplier,productionSupplierUnavailableReason} from './mistSupplierStatus';
import { MistCommandError } from './mistWorkspacePure';
import type { MistContext, MistState } from './mistWorkspace';
import type {MarketProduct,ProductSource} from './mistMarket';

export type TrimCatalogProfile={category:TrimmingCategory;manufacturerRelationId?:string;parameters:TrimmingCategoryParameters};
export type TrimQuoteTerms={date:string;unit:string;moqUnit?:string;conditions?:string;fileIds:string[]};
export type TrimProfileInput={productId:string;category:TrimmingCategory;manufacturerRelationId?:string|null;parameters:TrimmingCategoryParameters};

const ALLOWED_MANUFACTURER_CATEGORIES = new Set(['Supplier', 'Agent', 'Partner']);

export function saveTrimProfile(root:MistState,ctx:MistContext,product:MarketProduct,input:TrimProfileInput):void{
  if(product.category!=='trimming'||product.status!=='active')throw new MistCommandError('PRECONDITION','请选择在用的辅料档案');
  if(!TRIMMING_CATEGORIES.some(c=>c.value===input.category))throw new MistCommandError('VALIDATION','请选择辅料分类');
  const result=validateTrimmingCategoryParameters(input.category,input.parameters);
  if(!result.ok)throw new MistCommandError('VALIDATION',result.message);
  const canReadSuppliers=typeof ctx.can!=='function'||ctx.can('suppliers:read');
  if(!canReadSuppliers&&result.value.supplierInformation)throw new MistCommandError('FORBIDDEN','没有供应信息维护权限',403);
  const parameters=!canReadSuppliers&&input.category==='other'&&product.trimProfile?.category==='other'&&product.trimProfile.parameters?.supplierInformation
    ?{...result.value,supplierInformation:product.trimProfile.parameters.supplierInformation}
    :result.value;
  let manufacturerRelationId=product.trimProfile?.manufacturerRelationId;
  if(input.manufacturerRelationId!==undefined){
    if(!ctx.can?.('relations:read'))throw new MistCommandError('FORBIDDEN','没有生产厂家资料读取权限',403);
    if(input.manufacturerRelationId===null)manufacturerRelationId=undefined;
    else{
      const relation=root.market.relations.find(r=>r.id===input.manufacturerRelationId);
      const isSupplierRelation=Boolean(relation&&(relation.supplierId||relation.category==='Supplier'));
      const isAllowedManufacturer=Boolean(relation&&(isSupplierRelation||ALLOWED_MANUFACTURER_CATEGORIES.has(relation.category)));
      const retainingSame=input.manufacturerRelationId===product.trimProfile?.manufacturerRelationId;
      if(!relation||relation.status!=='active'||!isAllowedManufacturer||(isSupplierRelation&&!canReadSuppliers))throw new MistCommandError('PRECONDITION','所选生产厂家资料不可用');
      if(!retainingSame&&relation.hold)throw new MistCommandError('PRECONDITION',`${relation.name} 往来已冻结：${relation.hold.reason}`);
      if(relation.supplierId){
        const sup=root.market.suppliers.find(s=>s.id===relation.supplierId);
        if(!sup)throw new MistCommandError('PRECONDITION','所选生产厂家资料不可用');
        if(isServiceSupplier(sup))throw new MistCommandError('PRECONDITION','服务商不能作为生产供应商');
        if(!retainingSame){
          const supReason=productionSupplierUnavailableReason({...sup,status:sup.status||'active'},mistBusinessDate(ctx.now));
          if(supReason)throw new MistCommandError('PRECONDITION',supReason);
        }
      }
      manufacturerRelationId=relation.id;
    }
  }
  product.trimProfile={category:input.category,parameters,...(manufacturerRelationId?{manufacturerRelationId}:{})};
  product.updatedAt=ctx.now;
}

function textField(value:unknown,max:number,label:string):string{
  if(typeof value!=='string'||value.length>max)throw new MistCommandError('VALIDATION',label+'格式无效');
  return value.trim();
}
export function trimQuoteTerms(root:MistState,input:TrimQuoteTerms,hasMinimum:boolean):TrimQuoteTerms{
  if(!input||typeof input!=='object'||!isCalendarDay(input.date))throw new MistCommandError('VALIDATION','请选择有效的报价日期');
  const unit=textField(input.unit,40,'计价单位'),moqUnit=textField(input.moqUnit??'',40,'起订量单位');
  if(!unit)throw new MistCommandError('VALIDATION','请填写计价单位');
  if(hasMinimum&&!moqUnit)throw new MistCommandError('VALIDATION','请填写起订量单位');
  const conditions=textField(input.conditions??'',2000,'适用条件');
  if(!Array.isArray(input.fileIds)||input.fileIds.length>100)throw new MistCommandError('VALIDATION','报价依据附件格式无效');
  const fileIds=[...new Set(input.fileIds)];
  if(fileIds.some(id=>!root.files.some(f=>f.id===id)))throw new MistCommandError('NOT_FOUND','报价依据附件不可用',404);
  return {date:input.date,unit,...(moqUnit?{moqUnit}:{}),...(conditions?{conditions}:{}),fileIds};
}
export const sourcePriceLabel=(source:ProductSource)=>source.price+' '+source.currency+(source.quoteTerms?' / '+source.quoteTerms.unit:'');

/** Keep referenced company-directory and supplier documents within the viewer's projection. */
export function projectTrimCatalog(state:MistState,options?:{hideSupplierTerms?:boolean;hideSupplierIdentity?:boolean}):void{
  if(!state.market?.products?.some(p=>p.trimProfile||p.sources?.some(s=>s.quoteTerms)||p.priceHistory?.some(h=>h.previousTerms||h.newTerms)))return;
  const relations=new Set((state.market.relations||[]).map(r=>r.id)),suppliers=new Set((state.market.suppliers||[]).map(s=>s.id));
  const hideAllSupplierTerms=options?.hideSupplierTerms===true;
  const hideSupplierIdentity=options?.hideSupplierIdentity===true;
  const products=state.market.products.map(product=>{
    const profile=product.trimProfile;
    const hideMaker=Boolean(profile?.manufacturerRelationId&&!relations.has(profile.manufacturerRelationId));
    const hideSupplierInfo=Boolean(hideSupplierIdentity&&profile?.parameters?.supplierInformation);
    const hideTerms=product.sources?.some(s=>s.quoteTerms&&(hideAllSupplierTerms||!suppliers.has(s.supplierId)));
    const hideHistory=product.priceHistory?.some(v=>(v.previousTerms||v.newTerms)&&(hideAllSupplierTerms||!suppliers.has(v.supplierId)));
    if(!hideMaker&&!hideSupplierInfo&&!hideTerms&&!hideHistory)return product;
    const p={...product};
    if((hideMaker||hideSupplierInfo)&&profile){
      p.trimProfile={...profile,...(hideSupplierInfo?{parameters:{...profile.parameters}}:{})};
      if(hideMaker)delete p.trimProfile.manufacturerRelationId;
      if(hideSupplierInfo)delete p.trimProfile.parameters.supplierInformation;
    }
    if(hideTerms)p.sources=product.sources?.map(source=>{if(!hideAllSupplierTerms&&suppliers.has(source.supplierId))return source;const row={...source};delete row.quoteTerms;return row;});
    if(hideHistory)p.priceHistory=product.priceHistory?.map(h=>{if(!hideAllSupplierTerms&&suppliers.has(h.supplierId))return h;const row={...h};delete row.previousTerms;delete row.newTerms;return row;});
    return p;
  });
  state.market={...state.market,products};
}
