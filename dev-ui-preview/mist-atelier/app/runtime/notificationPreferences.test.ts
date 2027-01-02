import {describe,it,expect} from 'vitest';
import {createMistState} from '../../../../server/src/shared/mistWorkspace';
import {mistDailyDigest,notificationPermissionView,visibleMistNotifications} from './notificationPreferences';
it('uses the assistant page permission for task reminders while retaining the exact Mist route',()=>{
 const state=fixture();state.notifications=[];const notice={id:'agent-task:task:key',title:'Agent待补充资料',detail:'核对交期',at:'2026-11-01T00:00:00Z',readAt:null,target:{view:'assistant',id:'task',section:'tasks'}};
 expect(visibleMistNotifications(state,view=>view==='assistant',[notice])).toEqual([{...notice,searchText:'Agent待补充资料 核对交期'}]);expect(visibleMistNotifications(state,()=>false,[notice])).toEqual([]);expect(notice.target.view).toBe('assistant');
});
const fixture=()=>createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T00:00:00Z',actorName:'测试'},'empty');
describe('workspace notification preferences',()=>{
 it('filters disabled categories and unreadable targets without deleting stored facts',()=>{
  const state=fixture();state.notifications=['qc','shipping','suggestion','general'].map(category=>({id:category,title:category,detail:'',at:'2026-10-13',readAt:null,category:category as any,target:{view:category==='shipping'?'shipments':'development/detail'}}));
  state.settings.notifications.qc=false;state.settings.notifications.suggestions=false;
  expect(visibleMistNotifications(state,()=>true).map(n=>n.id)).toEqual(['shipping','general']);
  expect(visibleMistNotifications(state,v=>v!=='shipments').map(n=>n.id)).toEqual(['general']);
  expect(state.notifications).toHaveLength(4);
 });
 it('generates no digest until enabled and never combines different currencies',()=>{
  const state=fixture();state.invoices=[{id:'usd-a',code:'a',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:0.1,open:0.1},{id:'usd-b',code:'b',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:0.2,open:0.2},{id:'cny',code:'c',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'CNY',amount:10,open:10}];
  expect(mistDailyDigest(state,'2026-10-13',()=>true)).toEqual([]);state.settings.notifications.digest=true;
  expect(mistDailyDigest(state,'2026-10-13',()=>true).map(n=>n.detail)).toEqual(['0.30 USD · 2 张发票','10.00 CNY · 1 张发票']);
  expect(mistDailyDigest(state,'2026-10-13',()=>false)).toEqual([]);
 });
 it('links due tasks to their exact source and excludes future or finished tasks',()=>{
  const state=fixture();state.settings.notifications.digest=true;state.tasks=[{id:'due',title:'准确任务',kind:'qc',due:'2026-10-13',done:false,target:{view:'development/detail',id:'dev',versionId:'version'}},{id:'future',title:'未来',kind:'qc',due:'2026-10-14',done:false,target:{view:'development/detail'}},{id:'done',title:'完成',kind:'qc',due:'2026-10-12',done:true,target:{view:'development/detail'}}];
  expect(mistDailyDigest(state,'2026-10-13',()=>true)).toEqual([{id:'task:due',label:'准确任务',detail:'今天到期',target:{view:'development/detail',id:'dev',versionId:'version'}}]);
 });
 it('keeps claim work without a deadline distinct from due or overdue work',()=>{
  const state=fixture();state.settings.notifications.digest=true;const target={view:'claims',id:'exact-claim'};
  state.tasks=[{id:'undated',title:'生成售后履行单据',kind:'claim-execution:disposition',due:'',done:false,target},{id:'today',title:'已约今天',kind:'business',due:'2026-10-13',done:false,target},{id:'overdue',title:'已约昨日',kind:'business',due:'2026-10-12',done:false,target},{id:'future',title:'未来期限',kind:'business',due:'2026-10-14',done:false,target}];
  expect(mistDailyDigest(state,'2026-10-13',()=>true).map(row=>row.detail)).toEqual(['未定期限','今天到期','已过期 · 2026-10-12']);expect(mistDailyDigest(state,'2026-10-13',view=>view!=='claims')).toEqual([]);
  expect(state.tasks[0].due).toBe('');
 });
 it('shows a readable general claim decision even when QC and shipping reminders are disabled',()=>{
  const state=fixture();state.settings.notifications.qc=false;state.settings.notifications.shipping=false;state.notifications=[{id:'claim-decision',category:'general',title:'售后处置已批准',detail:'实际负责人 · 核对通过',at:'2026-10-13',readAt:null,target:{view:'claims',id:'exact-claim'}}];
  expect(visibleMistNotifications(state,view=>view==='claims')).toHaveLength(1);expect(visibleMistNotifications(state,view=>view!=='claims')).toEqual([]);
 });
});

it('summarizes known handover and production actions without changing archived notes or visibility',()=>{
 const state=fixture();state.orders.push({id:'order',code:'SO-G-1'} as any);state.productions.push({id:'production',code:'FUL-1'} as any);const note='客户确认的完整交接说明，应留在原始记录';state.notifications=[{id:'handoff',title:'交接后勤：'+note,detail:'业务员',at:'2026-10-13',readAt:null,category:'shipping',target:{view:'orders/detail',id:'order'}},{id:'move',title:'更新工序为 done',detail:'业务员',at:'2026-10-13',readAt:null,category:'general',target:{view:'production-board',id:'production'}}];const before=structuredClone(state.notifications);const rows=visibleMistNotifications(state,()=>true);expect(rows.map(row=>row.title)).toEqual(['SO-G-1 · 后勤交接','FUL-1 · 待出运']);expect(rows[0].detail).toBe('业务员');expect(state.notifications).toEqual(before);expect(visibleMistNotifications(state,view=>view!=='orders').map(row=>row.id)).toEqual(['move']);
});

it('keeps a QC continuation note in the source while showing a short task identity',()=>{
 const state=fixture();state.fulfillment.qcTasks.push({id:'ship-qc',code:'QC-SHIP'} as any);const note='已核对一件船样及需求方确认，按本票继续出运';state.notifications=[{id:'continued',title:'业务确认继续：'+note,detail:'林澈',at:'2026-10-13',readAt:null,category:'qc',target:{view:'qc-workbench',id:'ship-qc'}},{id:'user',title:'客户要求：'+note,detail:'林澈',at:'2026-10-13',readAt:null,category:'qc',target:{view:'qc-workbench',id:'ship-qc'}}];const before=structuredClone(state.notifications);expect(visibleMistNotifications(state,()=>true).map(row=>row.title)).toEqual(['QC-SHIP · 业务已继续','客户要求：'+note]);expect(state.notifications).toEqual(before);
});

it('summarises the legacy generated claim notice without rewriting the stored message or target',()=>{
 const state=fixture(),detail='业务员 林澈 已通知质检、跟单与工厂（平湖启程服饰）配合核实；通知工厂不代表认定责任或答应客户金额。';state.notifications=[{id:'claim-notice',title:'CLM-1 · 新客诉待关注',detail,at:'2026-10-13',readAt:null,category:'general',target:{view:'claims',id:'claim'}}];const before=structuredClone(state.notifications);
 expect(visibleMistNotifications(state,()=>true)[0]).toMatchObject({title:'CLM-1 · 新客诉',detail:'林澈 · 平湖启程服饰',target:{view:'claims',id:'claim'}});expect(state.notifications).toEqual(before);
});
it('opens legacy payables reminders on the finance payables tab and checks that page permission',()=>{
 const state=fixture();state.notifications=[{id:'n',title:'付款申请待审批',detail:'陈沐',at:'2026-11-10T00:00:00Z',readAt:null,target:{view:'payables',id:'pr'}} as any];
 expect(visibleMistNotifications(state,view=>view==='payment-vouchers').map(item=>item.target)).toEqual([{view:'payment-vouchers',section:'payables',id:'pr'}]);
 expect(state.notifications[0].target.view).toBe('payables');
 expect(visibleMistNotifications(state,view=>view==='payables')).toEqual([]);
});

it('P0-2 allows personal views (approvals / notifications / search) in visibleMistNotifications and mistDailyDigest even when canRead returns false for non-View routes',()=>{
 const state=fixture();
 state.settings.notifications.digest=true;
 const escalation={id:'n-esc',title:'审批提级上报：SO-1 主单审批（金额超限）',detail:'张主管',at:'2026-12-10T09:00:00Z',readAt:null,category:'general' as const,target:{view:'approvals',id:'order:o-1'}};
 const personalNotices=[
  escalation,
  {id:'n-noti',title:'系统通知提醒',detail:'系统',at:'2026-12-10T08:00:00Z',readAt:null,category:'general' as const,target:{view:'notifications'}},
  {id:'n-search',title:'全局搜索快捷入口',detail:'系统',at:'2026-12-10T07:00:00Z',readAt:null,category:'general' as const,target:{view:'search'}},
  {id:'n-inv-blocked',title:'未授权发票提醒',detail:'财务',at:'2026-12-10T06:00:00Z',readAt:null,category:'general' as const,target:{view:'invoices',id:'inv-1'}},
 ];
 state.notifications=personalNotices;
 // 模拟真实 canAccessView：即使 SUPER_ADMIN，不在 View 枚举中的 approvals/notifications/search 也恒返回 false
 const realCanAccessViewLike=(view:string)=>view==='account-settings'||view==='orders';
 expect(visibleMistNotifications(state,realCanAccessViewLike).map(n=>n.id)).toEqual(['n-esc','n-noti','n-search']);
 expect(visibleMistNotifications(state,()=>false).map(n=>n.id)).toEqual(['n-esc','n-noti','n-search']);
 // 不改写原目标路由，同时 notificationPermissionView 映射到公开个人视图使通知中心「打开」按钮可用
 expect(visibleMistNotifications(state,realCanAccessViewLike)[0].target).toEqual({view:'approvals',id:'order:o-1'});
 for(const personalView of ['approvals','notifications','search','account']){
  expect(notificationPermissionView(personalView)).toBe('account-settings');
  expect(realCanAccessViewLike(notificationPermissionView(personalView))).toBe(true);
 }
 // 每日摘要中指向审批中心的到期任务同样不被误杀
 state.tasks=[
  {id:'t-ap',title:'跟进提级审批',kind:'approval',due:'2026-12-10',done:false,target:{view:'approvals',id:'order:o-1'}},
  {id:'t-inv',title:'无权发票任务',kind:'finance',due:'2026-12-10',done:false,target:{view:'invoices',id:'inv-1'}},
 ];
 expect(mistDailyDigest(state,'2026-12-10',()=>false).map(item=>item.id)).toEqual(['task:t-ap']);
});

it('W75-Fix-A excludes voided, pending, rejected, non-positive, and non-finite invoices and sums minor units accurately',()=>{
 const state=fixture();
 state.settings.notifications.digest=true;
 state.invoices=[
  {id:'usd-legacy',code:'1',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:0.1,open:0.1},
  {id:'usd-confirmed',code:'2',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:0.2,open:0.2,financeStatus:'confirmed'},
  {id:'usd-exact',code:'3',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:19.99,open:19.99,financeStatus:'confirmed'},
  {id:'usd-voided',code:'4',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:100,open:100,voidedAt:'2026-10-13T01:00:00Z'},
  {id:'usd-pending',code:'5',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:200,open:200,financeStatus:'pending'},
  {id:'usd-rejected',code:'6',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:300,open:300,financeStatus:'rejected'},
  {id:'usd-zero',code:'7',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:50,open:0},
  {id:'usd-neg',code:'8',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:50,open:-5},
  {id:'usd-nan',code:'9',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:50,open:Number.NaN},
  {id:'usd-inf',code:'10',orderId:'o',order:'o',customer:'c',due:'2026-10-13',currency:'USD',amount:50,open:Number.POSITIVE_INFINITY},
 ] as any;
 expect(mistDailyDigest(state,'2026-10-13',()=>true).map(n=>n.detail)).toEqual(['20.29 USD · 3 张发票']);
});
