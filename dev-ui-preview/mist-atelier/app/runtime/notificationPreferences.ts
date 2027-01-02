import {mistActivityTitle} from './activityLabels';
import {isRecognizedMistInvoice,mistMoneyMinor} from '../../../../server/src/shared/mistWorkspacePure';
import type {MistNotification,MistState,MistTarget} from '../../../../server/src/shared/mistWorkspace';
import {uiText} from '../../../../services/interfaceLanguage';
import {collectHiddenTextTokens,isRiskSourceHidden,replaceHiddenCounterpartyNames,stripHiddenCounterpartyNames} from './riskPrivacy';
import {hiddenSideContactData,messageTouchesHiddenSide} from '../pages/ConfirmationEmailPicker';

type CanRead=(view:string)=>boolean;
export type NotificationVisibilityOptions={
  me?:string;
  can?:(permission:string)=>boolean;
  canReadCustomers?:boolean;
  canReadSuppliers?:boolean;
  hiddenSections?:ReadonlySet<string>|readonly string[];
  payablesHidden?:boolean;
  claimsHidden?:boolean;
};
const EMPTY_HIDDEN_SECTIONS:ReadonlySet<string>=new Set();
const toHiddenSet=(hidden?:ReadonlySet<string>|readonly string[]):ReadonlySet<string>=>!hidden?EMPTY_HIDDEN_SECTIONS:hidden instanceof Set?hidden:new Set(hidden);
const PERSONAL_NOTIFICATION_VIEWS=new Set(['approvals','notifications','search']);
const isPersonalNotificationView=(view:string)=>PERSONAL_NOTIFICATION_VIEWS.has(view.split('/')[0]);
/** Mist's personal routes (account / approvals / notifications / search) map to the canonical authenticated personal view for permission checks. */
export const notificationPermissionView=(view:string)=>{const base=view.split('/')[0];return base==='account'||PERSONAL_NOTIFICATION_VIEWS.has(base)?'account-settings':base;};
const safeInvoiceOpenMinor = (value: number): number => {
  try {
    return mistMoneyMinor(value);
  } catch {
    const rounded = Math.round(value * 100);
    return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : 0;
  }
};
/** 早期应付提醒写成了不存在的 payables 视图；展示时改指财务管理的应付页，存量记录不改写。 */
const currentTarget=(item:MistNotification):MistNotification=>item?.target?.view==='payables'?{...item,target:{...item.target,view:'payment-vouchers',section:'payables'}}:item;
const targetBlockedByVisibility=(
  state:MistState,
  target:MistTarget,
  vis:{canReadCustomers:boolean;canReadSuppliers:boolean;canReadCrm:boolean;hiddenSet:ReadonlySet<string>;payablesHidden:boolean;claimsHidden:boolean;hiddenSide?:ReturnType<typeof hiddenSideContactData>},
):boolean=>{
  if(target.section==='payables'&&vis.payablesHidden)return true;
  const base=target.view.split('/')[0];
  if(base==='claims'&&vis.claimsHidden)return true;
  if(base==='suppliers'&&(!vis.canReadSuppliers||vis.hiddenSet.has('suppliers')))return true;
  if(base==='relations'){
    const rel=target.id?state.market?.relations?.find(r=>r.id===target.id):undefined;
    if(rel){
      const isSup=Boolean(rel.supplierId||rel.category==='Supplier');
      const isCust=Boolean(rel.customerId||rel.category==='Customer');
      if(isSup&&!isCust&&(!vis.canReadSuppliers||vis.hiddenSet.has('suppliers')))return true;
      if(isCust&&!isSup&&(!vis.canReadCustomers||vis.hiddenSet.has('relations')))return true;
      if(isSup&&isCust&&!(vis.canReadCustomers&&!vis.hiddenSet.has('relations'))&&!(vis.canReadSuppliers&&!vis.hiddenSet.has('suppliers')))return true;
    }else if(target.id&&(!vis.canReadCustomers||!vis.canReadSuppliers||vis.hiddenSet.has('relations')||vis.hiddenSet.has('suppliers'))){
      return true;
    }else if(!vis.canReadCustomers||vis.hiddenSet.has('relations')){
      return true;
    }
  }
  if(base==='emails'){
    if(vis.hiddenSet.has('email'))return true;
    if(target.id&&(!vis.canReadCustomers||!vis.canReadSuppliers)){
      const msg=state.email?.messages?.find(m=>m.id===target.id);
      if(msg){
        if(messageTouchesHiddenSide(state,msg,vis.canReadCustomers,vis.canReadSuppliers,vis.hiddenSide??hiddenSideContactData(state,vis.canReadCustomers,vis.canReadSuppliers)))return true;
      }else{
        const isAccountOrTemplate=Boolean(
          (state.email?.accounts||[]).some(a=>a.id===target.id)
          ||(state.email?.templates||[]).some(t=>t.id===target.id),
        );
        if(!isAccountOrTemplate)return true;
      }
    }
  }
  if(base==='crm'&&(!vis.canReadCustomers||!vis.canReadCrm||vis.hiddenSet.has('crm')))return true;
  if(base==='risks'){
    if(vis.hiddenSet.has('risks'))return true;
    const riskRow=target.id?state.platform?.risks?.find(r=>r.id===target.id):undefined;
    if(riskRow&&isRiskSourceHidden(state,riskRow.source,{canReadCustomers:vis.canReadCustomers,canReadSuppliers:vis.canReadSuppliers},riskRow.signalKey))return true;
    if(!riskRow&&target.id&&(isRiskSourceHidden(state,undefined,{canReadCustomers:vis.canReadCustomers,canReadSuppliers:vis.canReadSuppliers},target.id)||!vis.canReadCustomers||!vis.canReadSuppliers))return true;
  }
  return false;
};
export function visibleMistNotifications(state:MistState|null|undefined,canRead:CanRead,personal:MistNotification[]=[],options?:NotificationVisibilityOptions){
  if (!state) return [];
  const hiddenSet=toHiddenSet(options?.hiddenSections);
  const canReadCustomers=options?.canReadCustomers??(options?.can?options.can('relations:read'):true);
  const canReadSuppliers=options?.canReadSuppliers??(options?.can?options.can('suppliers:read'):true);
  const canReadCrm=options?.can?options.can('crm:read'):true;
  const payablesHidden=options?.payablesHidden??(hiddenSet.has('payables')||(options?.can?!options.can('invoices:read')||!options.can('vouchers:read'):false));
  const claimsHidden=options?.claimsHidden??(hiddenSet.has('claims')||(options?.can?!options.can('aftersales:read'):false));
  const hiddenSide=hiddenSideContactData(state,canReadCustomers,canReadSuppliers);
  const vis={canReadCustomers,canReadSuppliers,canReadCrm,hiddenSet,payablesHidden,claimsHidden,hiddenSide};
  const hiddenNames=collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers},hiddenSide.hiddenTerms);
  const seen = new Set<string>();
  const combined: MistNotification[] = [];
  for (const raw of [...(state.notifications || []), ...personal]) {
    if (!raw || typeof raw.target?.view !== 'string' || !raw.target.view) continue;
    if (raw.id) {
      if (seen.has(raw.id)) continue;
      seen.add(raw.id);
    }
    combined.push(raw);
  }
  return combined.map(currentTarget).filter(item=>{
    if(!isPersonalNotificationView(item.target.view)&&!canRead(notificationPermissionView(item.target.view)))return false;
    if(targetBlockedByVisibility(state,item.target,vis))return false;
    const category=item.category??'general',prefs=state.settings.notifications;
    return category==='qc'?prefs.qc:category==='shipping'?prefs.shipping:category==='suggestion'?prefs.suggestions:true;
  }).sort((a,b)=>b.at.localeCompare(a.at)).map(item=>{
    const stripPlaceholders=!canReadCustomers||!canReadSuppliers;
    let title=mistActivityTitle(state,item.title,item.target),detail=item.detail;
    let searchDetailSource=detail;
    // Compact the old generated notice in presentation; keep stored communication facts untouched.
    if(item.target.view==='claims'){
      title=title.replace(/ · 新客诉待关注$/,' · 新客诉');
      const legacy=/^业务员 (.+?) 已通知质检、跟单与工厂（(.+)）配合核实；通知工厂不代表认定责任或答应客户金额。$/.exec(detail);
      if(legacy){
        detail=legacy[1]+' · '+(canReadSuppliers?legacy[2]:uiText('已隐藏'));
        searchDetailSource=canReadSuppliers?`${legacy[1]} · ${legacy[2]}`:legacy[1];
      }
    }
    const searchText=[
      stripHiddenCounterpartyNames(title,hiddenNames,{stripPlaceholders}),
      stripHiddenCounterpartyNames(searchDetailSource,hiddenNames,{stripPlaceholders}),
    ].filter(Boolean).join(' ');
    if(hiddenNames.length){
      title=replaceHiddenCounterpartyNames(title,hiddenNames);
      detail=replaceHiddenCounterpartyNames(detail,hiddenNames);
    }
    return {...item,title,detail,searchText};
  });
}
export type MistDigestItem={id:string;label:string;detail:string;target:MistTarget};
/** A read-only, on-demand digest of current records. No email or scheduled side effects. */
export function mistDailyDigest(state:MistState|null|undefined,today:string,canRead:CanRead,options?:NotificationVisibilityOptions):MistDigestItem[]{
  if(!state||!state.settings.notifications.digest)return [];
  const hiddenSet=toHiddenSet(options?.hiddenSections);
  const canReadCustomers=options?.canReadCustomers??(options?.can?options.can('relations:read'):true);
  const canReadSuppliers=options?.canReadSuppliers??(options?.can?options.can('suppliers:read'):true);
  const canReadCrm=options?.can?options.can('crm:read'):true;
  const payablesHidden=options?.payablesHidden??(hiddenSet.has('payables')||(options?.can?!options.can('invoices:read')||!options.can('vouchers:read'):false));
  const claimsHidden=options?.claimsHidden??(hiddenSet.has('claims')||(options?.can?!options.can('aftersales:read'):false));
  const hiddenSide=hiddenSideContactData(state,canReadCustomers,canReadSuppliers);
  const vis={canReadCustomers,canReadSuppliers,canReadCrm,hiddenSet,payablesHidden,claimsHidden,hiddenSide};
  const hiddenNames=collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers},hiddenSide.hiddenTerms);
  const me=options?.me;
  const can=options?.can;
  const items:MistDigestItem[]=[];
  for(const task of (state.tasks||[]).filter(t=>{
    if(t.done||t.due>today||typeof t.target?.view!=='string'||!t.target.view)return false;
    if(!isPersonalNotificationView(t.target.view)&&!canRead(notificationPermissionView(t.target.view)))return false;
    if(targetBlockedByVisibility(state,t.target,vis))return false;
    if(me!==undefined){
      const assignees=t.assigneeIds??[];
      const mine=(Boolean(me)&&assignees.includes(me))||(!assignees.length&&Boolean(t.permission&&can?.(t.permission)));
      if(!mine)return false;
    }
    return true;
  }))items.push({id:'task:'+task.id,label:hiddenNames.length?replaceHiddenCounterpartyNames(task.title,hiddenNames):task.title,detail:!task.due?'未定期限':task.due===today?'今天到期':'已过期 · '+task.due,target:task.target});
  if(canRead('qc-workbench')&&!hiddenSet.has('qc'))for(const task of state.fulfillment.qcTasks.filter(t=>['pending','working'].includes(t.state)))items.push({id:'qc:'+task.id,label:'待处理 QC · '+task.code,detail:'当前尚未完成检验',target:{view:'qc-workbench',id:task.id}});
  if(canRead('shipments')&&!hiddenSet.has('shipments'))for(const shipment of state.fulfillment.shipments.filter(s=>s.plannedDate===today&&!['departed','cancelled'].includes(s.state)))items.push({id:'shipment:'+shipment.id,label:'今日计划出运 · '+shipment.code,detail:'以实际出运登记为准',target:{view:'shipments',id:shipment.id}});
  if(canRead('invoices')&&!hiddenSet.has('receivables')){
    const groups=new Map<string,{amount:number;count:number}>();
    for(const invoice of state.invoices.filter(i=>isRecognizedMistInvoice(i)&&typeof i.open==='number'&&Number.isFinite(i.open)&&i.open>0)){
      const minor=safeInvoiceOpenMinor(invoice.open);
      if(minor<=0)continue;
      const group=groups.get(invoice.currency)??{amount:0,count:0};
      group.amount+=minor;group.count++;groups.set(invoice.currency,group);
    }
    for(const [currency,group] of groups)items.push({id:'receivable:'+currency,label:'应收待核销 · '+currency,detail:`${(group.amount/100).toFixed(2)} ${currency} · ${group.count} 张发票`,target:{view:'invoices'}});
  }
  return items;
}
