import {type MarketProduct,type ProductSource} from './mistMarket';
import {developmentDomain} from './mistDevelopmentDomain';
import {developmentFactoryWorkBlocker} from './mistDevelopmentTaskLifecycle';
import { MistCommandError } from './mistWorkspacePure';
import type { MistContext, MistState, MistVersion, MistDev } from './mistWorkspace';
import type {TrimCatalogProfile,TrimQuoteTerms} from './mistTrimCatalog';
import {productionSupplierUnavailableReason} from './mistSupplierStatus';
import {relationHoldReason,supplierRelationArchivedReason} from './mistRelationHold';
import {mistBusinessDate as platformBusinessDate} from './mistBusinessClock';

export type MaterialProvider='company'|'factory';
export type MaterialColorMode='dtm'|'specified'|'contrast'|'unspecified';
export type MaterialNature='existing'|'substitute'|'developed';
export const MATERIAL_PROVIDERS={company:'我方提供',factory:'工厂自配'} as const;
export const MATERIAL_COLORS={dtm:'配同色',specified:'指定色',contrast:'撞色',unspecified:'未指定'} as const;
export const MATERIAL_NATURES={existing:'现成料',substitute:'替代料',developed:'开发料'} as const;
export type MaterialUseDetails={position:string;specification:string;color:string;perPiece:string;unit:string;provider:MaterialProvider;colorMode:MaterialColorMode;colorReference:string};
export type FrozenTrimCatalog={id:string;sku:string;name:string;supplierCode:string;composition:string;specification:string;color:string;unit:string;specs:Record<string,string>;fileIds:string[];profile?:TrimCatalogProfile;manufacturerName?:string};
export type FrozenTrimOffer={supplierId:string;supplierName:string;supplierCode:string;price:string;currency:string;moq:string;leadDays:number;terms:TrimQuoteTerms};
export type GarmentMaterialUse=MaterialUseDetails & {id:string;nature:MaterialNature;catalog:FrozenTrimCatalog;offer?:FrozenTrimOffer;trimTaskId?:string;selectedAt:string;selectedBy:string};
export type GarmentMaterialCommand=
  | {type:'development.material.add';payload:MaterialUseDetails & {devId:string;versionId:string;nature:'existing'|'substitute';productId:string;offerSupplierId?:string}}
  | {type:'development.material.addDeveloped';payload:MaterialUseDetails & {devId:string;versionId:string;trimTaskId:string}}
  | {type:'development.material.edit';payload:MaterialUseDetails & {devId:string;versionId:string;useId:string}}
  | {type:'development.material.remove';payload:{devId:string;versionId:string;useId:string}};
function fail(message:string,code='VALIDATION'):never{throw new MistCommandError(code,message);}
function text(v:unknown,label:string,required=false,max=240):string{
  if(typeof v!=='string'||v.length>max||(required&&!v.trim()))return fail(label+'格式无效');
  return v.trim();
}
function details(p:MaterialUseDetails):MaterialUseDetails{
  const perPiece=text(p.perPiece,'每件用量',true,24);
  if(!/^\d{1,9}(?:\.\d{1,4})?$/.test(perPiece)||Number(perPiece)<=0)return fail('每件用量须为正数，最多四位小数');
  if(!Object.prototype.hasOwnProperty.call(MATERIAL_PROVIDERS,p.provider)||!Object.prototype.hasOwnProperty.call(MATERIAL_COLORS,p.colorMode))return fail('请选择提供方式与配色要求');
  const colorReference=text(p.colorReference,'配色参照'),color=text(p.color,'选定颜色');
  if((p.colorMode==='specified'||p.colorMode==='contrast')&&!color)return fail('指定色或撞色须填写具体颜色');
  if(p.colorMode==='dtm'&&!colorReference)return fail('配同色须填写对色参照');
  return {position:text(p.position,'使用部位',true),specification:text(p.specification,'选定规格'),color,perPiece,unit:text(p.unit,'用量单位',true,40),provider:p.provider,colorMode:p.colorMode,colorReference};
}
export function materialChangeBlocker(state:MistState,dev:MistDev,v:MistVersion):string|null{
  if(developmentDomain(dev.values)!=='garment')return '仅成衣开发可登记用料';
  const stop=developmentFactoryWorkBlocker(state,dev,v);if(stop)return stop;
  if(dev.closure||dev.billing?.request||v.returnedAt||v.archivedAt||v.qc||v.qcDecision||v.confirmations.length||v.minor)return '本版用料已冻结';
  return null;
}

/** Older minor versions may lack a copy. Their exact physical parent has already frozen its material use. */
export function garmentMaterialUses(state: Pick<MistState, 'versions'>, version: MistVersion): GarmentMaterialUse[] {
  if (version.materialUses) return version.materialUses;
  if (!version.minor) return [];
  const parentId = version.minor.parentVersionId;
  const parent = state.versions.find(row => row.id === parentId && row.devId === version.devId && !row.minor);
  return parent?.materialUses ?? [];
}
function freezeCatalog(state:MistState,p:MarketProduct):FrozenTrimCatalog{
  const profile=p.trimProfile,manufacturer=profile?.manufacturerRelationId?state.market.relations.find(r=>r.id===profile.manufacturerRelationId):undefined;
  return {id:p.id,sku:p.sku,name:p.name,supplierCode:p.supplierCode,composition:p.composition,specification:p.specification,color:p.color,unit:p.unit,specs:{...p.specs},fileIds:[...p.fileIds],
    ...(profile?{profile:structuredClone(profile)}:{}),...(manufacturer?{manufacturerName:manufacturer.name}:{})};
}
function freezeOffer(state:MistState,p:MarketProduct,sourceId:string,ctx:MistContext):FrozenTrimOffer{
  if(!ctx.can?.('suppliers:read')||!(ctx.can?.('procurement:write')||ctx.can?.('reports:admin')||ctx.can?.('pricing:read')||ctx.can?.('sensitive:cost')))throw new MistCommandError('FORBIDDEN','没有供应商报价读取权限',403);
  const offer:ProductSource|undefined=p.sources?.find(s=>s.supplierId===sourceId),supplier=state.market.suppliers.find(s=>s.id===sourceId);
  if(!supplier||!offer?.quoteTerms)return fail('所选供应报价缺少有效来源、报价日期或计价单位','PRECONDITION');
  const blocked=productionSupplierUnavailableReason({...supplier,status:supplier.status||'active'},platformBusinessDate(ctx.now));
  if(blocked)return fail(blocked,'PRECONDITION');
  const archived=supplierRelationArchivedReason(state,supplier.id);
  if(archived)return fail(archived,'PRECONDITION');
  const held=relationHoldReason(state,{supplierId:supplier.id});
  if(held)return fail(held,'PRECONDITION');
  return {supplierId:supplier.id,supplierName:supplier.name,supplierCode:offer.supplierCode,price:offer.price,currency:offer.currency,moq:offer.moq,leadDays:offer.leadDays,terms:structuredClone(offer.quoteTerms)};
}
export function applyGarmentMaterial(state:MistState,command:GarmentMaterialCommand,ctx:MistContext){
  if(!command||typeof command.type!=='string'||!command.payload||typeof command.payload!=='object'||Array.isArray(command.payload))return fail('请求参数格式无效');
  const p=command.payload,dev=state.devs.find(d=>d.id===p.devId),version=state.versions.find(v=>v.id===p.versionId);
  if(!dev||!version||version.devId!==dev.id||!dev.versionIds.includes(version.id))return fail('所选工厂版本不属于本开发案','NOT_FOUND');
  const stop=materialChangeBlocker(state,dev,version);if(stop)return fail(stop,'PRECONDITION');
  if(!ctx.can?.('products:read'))throw new MistCommandError('FORBIDDEN','没有读取辅料档案的权限',403);
  const materials=version.materialUses||[];
  let use:GarmentMaterialUse,action:string;
  if (command.type === 'development.material.addDeveloped') {
    if (materials.length >= 200) return fail('单个版本最多登记 200 条辅料用料');
    const task = dev.trimTasks?.find(row => row.id === command.payload.trimTaskId);
    if (!task?.confirmed) return fail('请选择本案已确认的开发料', 'PRECONDITION');
    const final = task.confirmed;
    const catalog: FrozenTrimCatalog = {
      id: task.catalogProductId ?? task.id, sku: task.code, name: final.name, supplierCode: '',
      composition: '', specification: final.specification, color: final.color, unit: task.unit,
      specs: {}, fileIds: [...final.fileIds],
    };
    use = {
      ...details(command.payload), id: ctx.id(), nature: 'developed', catalog, trimTaskId: task.id,
      selectedAt: ctx.now, selectedBy: ctx.actorName,
    };
    version.materialUses = [...materials, use];
    action = '选用开发料';
  } else if(command.type==='development.material.add'){
    if (materials.length >= 200) return fail('单个版本最多登记 200 条辅料用料');
    const input=command.payload;
    const product=state.market.products.find(row=>row.id===input.productId);
    if(!product||product.category!=='trimming'||product.status!=='active')return fail('请选择在用的独立辅料档案','PRECONDITION');
    if(input.nature!=='existing'&&input.nature!=='substitute')return fail('请选择现成料或替代料');
    const offer=input.offerSupplierId?freezeOffer(state,product,input.offerSupplierId,ctx):undefined;
    use={...details(input),id:ctx.id(),nature:input.nature,catalog:freezeCatalog(state,product),...(offer?{offer}:{}),selectedAt:ctx.now,selectedBy:ctx.actorName};
    version.materialUses=[...materials,use];action='选用辅料';
  }else{
    const prior=materials.find(m=>m.id===command.payload.useId);if(!prior)return fail('本版用料不存在','NOT_FOUND');
    if(command.type==='development.material.remove'){use=prior;version.materialUses=materials.filter(m=>m.id!==prior.id);action='移除用料';}
    else{use={...prior,...details(command.payload)};version.materialUses=materials.map(m=>m.id===prior.id?use:m);action='修改用法';}
  }
  dev.updatedAt=ctx.now;
  state.events.unshift({id:ctx.id(),entityType:'development',entityId:dev.id,at:ctx.now,actor:ctx.actorName,text:`${version.label} ${action} ${use.catalog.sku} · ${use.position}`,fileIds:[]});
  return {id:use.id,devId:dev.id,versionId:version.id};
}
/** Only commercial details visible on the current source directory can appear in a projected frozen copy. */
export function projectGarmentMaterials(state:MistState,options?:{hideSupplierOffers?:boolean;hideSupplierIdentity?:boolean}):void{
  const visibleMakers=new Set(state.market?.relations?.map(r=>r.id)||[]),visibleSuppliers=new Set(state.market?.suppliers?.map(s=>s.id)||[]);
  const hideAllOffers=options?.hideSupplierOffers===true,hideSupplierIdentity=options?.hideSupplierIdentity===true;
  const project=(use:GarmentMaterialUse)=>{
    const maker=use.catalog.profile?.manufacturerRelationId;
    const hideMaker=!!maker&&!visibleMakers.has(maker);
    const hideOffer=!!use.offer&&(hideAllOffers||!visibleSuppliers.has(use.offer.supplierId));
    const hideSupplierCode=hideSupplierIdentity&&Boolean(use.catalog.supplierCode);
    const hideSupplierInfo=hideSupplierIdentity&&Boolean(use.catalog.profile?.parameters?.supplierInformation);
    if(!hideMaker&&!hideOffer&&!hideSupplierCode&&!hideSupplierInfo)return use;
    const out={...use};
    if(hideMaker||hideSupplierCode||hideSupplierInfo){
      const nextProfile=(hideMaker||hideSupplierInfo)&&use.catalog.profile
        ?{...use.catalog.profile,...(hideSupplierInfo?{parameters:{...use.catalog.profile.parameters}}:{})}
        :use.catalog.profile;
      out.catalog={...use.catalog,...(nextProfile?{profile:nextProfile}:{}),...(hideSupplierCode?{supplierCode:''}:{})};
      if(hideMaker){delete out.catalog.profile!.manufacturerRelationId;delete out.catalog.manufacturerName;}
      if(hideSupplierInfo&&out.catalog.profile?.parameters)delete out.catalog.profile.parameters.supplierInformation;
    }
    if(hideOffer)delete out.offer;
    return out;
  };
  if (state.versions?.some(v => v.materialUses?.length)) state.versions = state.versions.map(v => {
    const uses = garmentMaterialUses(state, v);
    return uses.length ? { ...v, materialUses: uses.map(project) } : v;
  });
  if(state.market?.products?.some(p=>p.materialUses?.length))state.market={...state.market,products:state.market.products.map(p=>p.materialUses?{...p,materialUses:p.materialUses.map(project)}:p)};
}

/** Source records read while freezing a selection must still match the editor's workspace revision. */
export function materialReadKeys(state:MistState,command:{type:string;payload:unknown}|undefined):string[][]{
  if(!command||typeof command.type!=='string'||!command.type.startsWith('development.material.'))return [];
  if(!command.payload||typeof command.payload!=='object'||Array.isArray(command.payload))return [['k:devs'],['k:versions']];
  const c=command as GarmentMaterialCommand,p=c.payload as Record<string,unknown>;
  const devId=typeof p.devId==='string'&&p.devId?p.devId:'';
  const versionId=typeof p.versionId==='string'&&p.versionId?p.versionId:'';
  const keys:string[][]=[
    ...(devId?[['k:devs','i:'+devId,'k:closure'],['k:devs','i:'+devId,'k:billing']]:[['k:devs']]),
    ...(versionId?[['k:versions','i:'+versionId]]:[['k:versions']]),
  ];
  if(c.type==='development.material.add'){
    const productId=typeof p.productId==='string'&&p.productId?p.productId:'';
    const offerSupplierId=typeof p.offerSupplierId==='string'&&p.offerSupplierId?p.offerSupplierId:'';
    if(productId)keys.push(['k:market','k:products','i:'+productId]);
    else keys.push(['k:market','k:products']);
    if(offerSupplierId)keys.push(['k:market','k:suppliers','i:'+offerSupplierId],['k:market','k:relations']);
    const product=productId?state.market?.products?.find(row=>row.id===productId):undefined;
    if(product?.trimProfile?.manufacturerRelationId)keys.push(['k:market','k:relations','i:'+product.trimProfile.manufacturerRelationId]);
  }
  if (c.type === 'development.material.addDeveloped') keys.push(devId ? ['k:devs', 'i:' + devId, 'k:trimTasks'] : ['k:devs']);
  return keys;
}
