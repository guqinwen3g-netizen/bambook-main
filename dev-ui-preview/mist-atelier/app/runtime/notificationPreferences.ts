import {mistActivityTitle} from './activityLabels';
import {isRecognizedMistInvoice,mistMoneyMinor} from '../../../../server/src/shared/mistWorkspacePure';
import type {MistNotification,MistState,MistTarget} from '../../../../server/src/shared/mistWorkspace';

type CanRead=(view:string)=>boolean;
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
export function visibleMistNotifications(state:MistState|null|undefined,canRead:CanRead,personal:MistNotification[]=[]){
  if (!state) return [];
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
    const category=item.category??'general',prefs=state.settings.notifications;
    return category==='qc'?prefs.qc:category==='shipping'?prefs.shipping:category==='suggestion'?prefs.suggestions:true;
  }).sort((a,b)=>b.at.localeCompare(a.at)).map(item=>{
    let title=mistActivityTitle(state,item.title,item.target),detail=item.detail;
    // Compact the old generated notice in presentation; keep stored communication facts untouched.
    if(item.target.view==='claims'){
      title=title.replace(/ · 新客诉待关注$/,' · 新客诉');
      const legacy=/^业务员 (.+?) 已通知质检、跟单与工厂（(.+)）配合核实；通知工厂不代表认定责任或答应客户金额。$/.exec(detail);
      if(legacy)detail=legacy[1]+' · '+legacy[2];
    }
    return title===item.title&&detail===item.detail?item:{...item,title,detail};
  });
}
export type MistDigestItem={id:string;label:string;detail:string;target:MistTarget};
/** A read-only, on-demand digest of current records. No email or scheduled side effects. */
export function mistDailyDigest(state:MistState|null|undefined,today:string,canRead:CanRead):MistDigestItem[]{
  if(!state||!state.settings.notifications.digest)return [];
  const items:MistDigestItem[]=[];
  for(const task of (state.tasks||[]).filter(t=>!t.done&&t.due<=today&&typeof t.target?.view==='string'&&t.target.view&&(isPersonalNotificationView(t.target.view)||canRead(notificationPermissionView(t.target.view)))))items.push({id:'task:'+task.id,label:task.title,detail:!task.due?'未定期限':task.due===today?'今天到期':'已过期 · '+task.due,target:task.target});
  if(canRead('qc-workbench'))for(const task of state.fulfillment.qcTasks.filter(t=>['pending','working'].includes(t.state)))items.push({id:'qc:'+task.id,label:'待处理 QC · '+task.code,detail:'当前尚未完成检验',target:{view:'qc-workbench',id:task.id}});
  if(canRead('shipments'))for(const shipment of state.fulfillment.shipments.filter(s=>s.plannedDate===today&&!['departed','cancelled'].includes(s.state)))items.push({id:'shipment:'+shipment.id,label:'今日计划出运 · '+shipment.code,detail:'以实际出运登记为准',target:{view:'shipments',id:shipment.id}});
  if(canRead('invoices')){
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
