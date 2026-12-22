// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {getAllByRole,getByLabelText,getByRole,queryByRole,within} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../components/mist';
import {applyMistCommand,createMistState,type MistContext,type MistCommand,type MistState} from '../../../../server/src/shared/mistWorkspace';
import {Nav,type Route} from '../nav';
import {businessDate} from '../runtime/businessClock';
import {ProductionPage,productionWindow,productionInWindow,parseProductionSizes,productionGanttPosition} from './ProductionPage';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../services/interfaceLanguage';

const bridge=vi.hoisted(()=>({state:null as MistState|null,workspace:{id:'ws-test'} as {id:string;revision?:number}|null,sessionKey:'sess-1',loading:false,error:'',run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn(),denied:new Set<string>()}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>bridge}));
vi.mock('../runtime/auth', () => { const useMistSession = ()=>({sessionKey:bridge.sessionKey,user:{id:'sales',displayName:'业务员'},hasPermission:(permission:string)=>!bridge.denied.has(permission)}); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host:HTMLDivElement,root:Root|undefined,context:MistContext,orderId:string,firstDue:string,lastDue:string;const go=vi.fn();
beforeEach(()=>{bridge.workspace={id:'ws-test'};bridge.sessionKey='sess-1';bridge.denied=new Set();(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;let sequence=0;context={id:()=>`production-test-${++sequence}`,now:new Date().toISOString(),actorName:'业务员',actorId:'sales',authority:{supplier:{},orderReviewerIds:{garment:['reviewer'],fabric:['reviewer']}}};const year=new Date().getFullYear()+2;firstDue=`${year}-02-10`;lastDue=`${year}-07-20`;const empty=createMistState(context,'empty');empty.customers.push({id:'customer-a',name:'新订单客户',code:'C-A',country:'',city:'',industry:'',owner:'业务员',grade:'A',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:1000,since:'2026-01-01'});const created=applyMistCommand(empty,{type:'order.create',payload:{type:'garment',customerId:'customer-a',season:'AW',currency:'USD',due:lastDue,ownerId:'sales',lines:[{fulfillmentMode:'cmt',cmtIncludedItems:[],name:'未来分支甲',style:'A',img:'coat',qty:10,unit:'件',price:10},{fulfillmentMode:'cmt',cmtIncludedItems:[],name:'未来分支乙',style:'B',img:'coat',qty:20,unit:'件',price:10}]}},context);bridge.state=created.state;orderId=created.result.orderId!;bridge.state.productions=bridge.state.orderLines.map((line,index)=>({id:index?'production-b':'production-a',code:index?'PROD-B':'PROD-A',orderId,lineId:line.id,order:bridge.state!.orders[0].code,name:line.name,factory:'订单工厂',qty:line.qty,due:index?lastDue:firstDue,pct:0,img:line.img,col:'cut'}));bridge.state.files.push({id:'contract',name:'contract.pdf',mimeType:'application/pdf',size:1,storageKey:'test/contract',createdAt:context.now});bridge.state=applyMistCommand(bridge.state,{type:'order.governance.saveDraft',payload:{orderId,input:{kind:'external',poNumber:'TEST',confirmationFileIds:['contract'],internalPurpose:'',receiver:'',paymentMethod:'TT',depositPercent:0,preShipmentPercent:0,paymentNote:'无定金',incoterm:'FOB',deliveryPlace:'上海'}}},context).state;bridge.state=applyMistCommand(bridge.state,{type:'order.governance.submit',payload:{orderId}},context).state;bridge.state=applyMistCommand(bridge.state,{type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'已核对'}},{...context,actorId:'reviewer'}).state;
for(const branch of bridge.state.productions){const sampleId='pp-'+branch.id,taskId='qc-'+branch.id,reportId='report-'+branch.id;bridge.state.fulfillment.productionFacts.push({productionId:branch.id,sizes:[{size:'M',quantity:branch.qty}],revision:1,release:{at:context.now,actor:'业务员',note:'已核对'}});bridge.state.fulfillment.samples.push({id:sampleId,code:sampleId,name:'产前实物',category:'成衣',form:'实物',unit:'件',quantity:1,available:1,location:'现场',size:'M',color:'蓝',source:{kind:'orderLine',orderId,lineId:branch.lineId,productionId:branch.id},role:'pp',qualityRevision:1,fileIds:[],note:'',createdAt:context.now});bridge.state.fulfillment.qcTasks.push({id:taskId,code:taskId,source:{kind:'orderLine',orderId,lineId:branch.lineId,productionId:branch.id},sampleId,domain:'garment',kind:'sample',factory:'工厂',location:'现场',contact:'',due:firstDue,requestedBy:'业务员',assignee:'QC',state:'reported',reportIds:[reportId],createdAt:context.now,businessConfirmation:{result:'approved',note:'已确认',actor:'业务员',at:context.now},businessContinued:{reportId,actor:'业务员',at:context.now,note:'明确继续'}});bridge.state.fulfillment.qcReports.push({id:reportId,taskId,result:'pass',report:reportId,opinion:'核对通过',measurements:[],fileIds:[],reviewer:'QC',reviewedAt:context.now,scopeRevision:1});}
bridge.loading=false;bridge.error='';bridge.refresh.mockReset();bridge.uploadFile.mockReset();bridge.downloadFile.mockReset();bridge.run.mockReset().mockImplementation(async(command:MistCommand)=>{const result=applyMistCommand(bridge.state!,command,context);bridge.state=result.state;return{requestId:'saved',revision:1,result:result.result};});go.mockReset();});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();});
async function mount(route:Route={view:'production-board'}){if(root){await act(async()=>root!.unmount());root=undefined;host?.remove();}host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{route,go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ProductionPage/></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));}
async function range(label:string){const group=getByRole(host,'group',{name:'范围'});await act(async()=>within(group).getByRole('button',{name:label}).click());}
async function click(label:string){await act(async()=>getByRole(document.body,'button',{name:label}).click());}
it.each([true,false])('does not turn an unread production workspace into zero work (loading %s)',async loading=>{
 bridge.state=null;bridge.loading=loading;bridge.error=loading?'':'读取失败';await mount();
 expect(host.textContent).toContain(loading?'正在读取生产资料':'生产资料未读取');expect(host.textContent).not.toContain('在手分支');expect(host.textContent).not.toContain('暂无在手数量');expect(host.textContent).not.toContain('没有计划中的生产单');expect(queryByRole(host,'button',{name:'甘特图'})).toBeNull();expect(bridge.run).not.toHaveBeenCalled();
});
it('keeps known production facts visible when a later read fails',async()=>{bridge.error='重新读取失败';await mount();await range('全部');expect(host.textContent).toContain('PROD-A');expect(host.textContent).toContain('PROD-B');expect(host.textContent).not.toContain('生产资料未读取');});
it('keeps the production action mounted and returns focus when a short operation is cancelled',async()=>{
 await mount({view:'production-board',id:'production-a'});const drawer=getByRole(document.body,'dialog',{name:'PROD-A',exact:true}),opener=getByRole(drawer,'button',{name:'登记延期',exact:true});act(()=>opener.focus());await act(async()=>opener.click());const dialog=getByRole(document.body,'dialog',{name:'登记延期',exact:true});expect(document.body.contains(opener)).toBe(true);await act(async()=>{getByRole(dialog,'button',{name:'取消',exact:true}).click();await new Promise(resolve=>setTimeout(resolve,0));});expect(document.activeElement).toBe(opener);expect(bridge.run).not.toHaveBeenCalled();
});
async function fill(label:string,value:string){const field=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent===label);const input=field?.querySelector('input') as HTMLInputElement;expect(input).toBeTruthy();await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});return input;}

describe('Mist production complete range',()=>{
 it('hands focus into a production intake opened from an eligible branch without writing facts',async()=>{
  const branch=bridge.state!.productions.find(p=>!p.closed)!;const fact=bridge.state!.fulfillment.productionFacts.find(f=>f.productionId===branch.id);if(fact)delete fact.release;
  await mount({view:'production-board',productionId:branch.id});await click('登记线下在制');expect(host.querySelector('.mist-wizard')!.contains(document.activeElement)).toBe(true);expect(bridge.run).not.toHaveBeenCalled();
 });
 it('keeps calendar week and month windows while deriving All from actual dates',()=>{const now=new Date(2026,9,13,12),week=productionWindow('week',now),month=productionWindow('month',now);expect([week.start.getDate(),week.end.getDate()]).toEqual([12,19]);expect([month.start.getMonth(),month.start.getDate(),month.end.getMonth()]).toEqual([9,1,10]);const source=[{due:'2028-07-20'},{startDate:'2028-01-05',due:'2028-02-10'}];const all=productionWindow('all',now,source);expect([all.start.getFullYear(),all.start.getMonth(),all.start.getDate()]).toEqual([2028,0,5]);expect([all.end.getFullYear(),all.end.getMonth(),all.end.getDate()]).toEqual([2028,6,21]);expect(source[0]).not.toHaveProperty('startDate');});
 it('shows future fresh-order jobs by default and restores them from narrow week/month empty states without inventing start dates',async()=>{for(const fact of bridge.state!.fulfillment.productionFacts)fact.release=undefined;await mount();expect(host.textContent).toContain('未来分支甲');expect(host.textContent).toContain('未来分支乙');await range('本周');expect(host.textContent).not.toContain('未来分支甲');await range('本月');expect(host.textContent).not.toContain('未来分支甲');await click('查看全部生产单');expect(host.textContent).toContain('未来分支甲');expect(host.textContent).toContain('未来分支乙');expect(bridge.state!.productions.every(job=>job.startDate===undefined)).toBe(true);expect(bridge.run).not.toHaveBeenCalled();});
 it('keeps already released ongoing production visible this week and month despite a future due date',async()=>{const before=structuredClone(bridge.state);await mount();await range('本周');expect(getByRole(host,'button',{name:/未来分支甲/})).toBeTruthy();expect(getByRole(host,'button',{name:/未来分支乙/})).toBeTruthy();await range('本月');expect(getByRole(host,'button',{name:/未来分支乙/})).toBeTruthy();expect(bridge.state).toEqual(before);expect(bridge.run).not.toHaveBeenCalled();});
 it('edits the exact future production branch and preserves the other branch',async()=>{await mount();await range('全部');await act(async()=>getByRole(host,'button',{name:/未来分支乙/}).click());const drawer=getByRole(document.body,'dialog',{name:'PROD-B'});expect(drawer.textContent).toContain('PROD-B');await fill('生产进度（%）','35');const start=lastDue.slice(0,7)+'-01';await fill('计划开始日',start);await click('保存进度');expect(bridge.run).toHaveBeenCalledWith({type:'production.update',payload:{id:'production-b',pct:35,risk:'',note:'',startDate:start,due:lastDue}});expect(bridge.state!.productions.find(job=>job.id==='production-b')).toMatchObject({pct:35,startDate:start,due:lastDue});expect(bridge.state!.productions.find(job=>job.id==='production-a')).toMatchObject({pct:0,due:firstDue});expect(queryByRole(document.body,'dialog',{name:'PROD-B'})).toBeNull();});
 it('locates route.productionId outside the current month and keeps unknown start empty',async()=>{await mount({view:'production-board',productionId:'production-b'});const group=getByRole(host,'group',{name:'范围'});expect(within(group).getByRole('button',{name:'全部'}).getAttribute('aria-pressed')).toBe('true');expect(getByRole(document.body,'dialog',{name:'PROD-B'})).toBeTruthy();const start=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent==='计划开始日')!.querySelector('input')!;expect(start.value).toBe('');await click('打开关联订单');expect(go).toHaveBeenCalledWith('orders/detail',orderId,{orderLineId:bridge.state!.productions[1].lineId,productionId:'production-b'});});
 it('draws unknown starts as distinct due points within the full Gantt date range',async()=>{await mount();await range('全部');await click('甘特图');const first=getByRole(host,'img',{name:`交期 ${firstDue}，未记录开始日`}),last=getByRole(host,'img',{name:`交期 ${lastDue}，未记录开始日`});expect(first.querySelector('line')).toBeNull();expect(last.querySelector('line')).toBeNull();const firstPosition=Number(first.querySelector('circle')!.getAttribute('cx')),lastPosition=Number(last.querySelector('circle')!.getAttribute('cx'));expect(firstPosition).toBeGreaterThanOrEqual(0);expect(lastPosition).toBeLessThan(100);expect(firstPosition).toBeLessThan(lastPosition);});
 it('keeps the exact branch and entered values visible after a rejected update',async()=>{bridge.run.mockRejectedValueOnce(new Error('计划更新被拒绝'));await mount({view:'production-board',productionId:'production-b'});const field=await fill('生产进度（%）','40');await click('保存进度');expect(getByRole(document.body,'dialog',{name:'PROD-B'}).textContent).toContain('计划更新被拒绝');expect(field.value).toBe('40');expect(bridge.state!.productions[1].pct).toBe(0);});
});

it('parses actual size entries without inventing a default size',()=>{expect(parseProductionSizes('M:4\nL：6')).toEqual([{size:'M',quantity:4},{size:'L',quantity:6}]);expect(parseProductionSizes('')).toEqual([]);expect(()=>parseProductionSizes('M = ten')).toThrow('逐行');});
it('keeps overdue active work, excludes future starts and uses completion dates only for completed work',()=>{
 const state=bridge.state!,item=state.productions[1],fact=state.fulfillment.productionFacts.find(f=>f.productionId===item.id)!;
 const week={start:new Date(2026,9,26),end:new Date(2026,10,2)},month={start:new Date(2026,9,1),end:new Date(2026,10,1)};
 item.startDate='2026-09-01';item.due='2026-10-20';expect(productionInWindow(state,item,week)).toBe(true);
 item.startDate='2026-11-10';item.due='2026-11-20';expect(productionInWindow(state,item,week)).toBe(false);expect(productionInWindow(state,item,month)).toBe(false);
 item.startDate='2026-09-01';item.col='done';fact.completion={id:'done',quantity:item.qty,sizeQuantities:[],date:'2026-10-20',at:'2026-10-20T02:00:00Z',actor:'业务员',evidence:'完工记录',fileIds:[]};
 expect(productionInWindow(state,item,week)).toBe(false);expect(productionInWindow(state,item,month)).toBe(true);
 item.col='qc';expect(productionInWindow(state,item,week)).toBe(true);
});
it('uses known offline evidence without inventing a start date, including zero-control progress and held work',()=>{
 const state=bridge.state!,item=state.productions[1],fact=state.fulfillment.productionFacts.find(f=>f.productionId===item.id)!;fact.release=undefined;
 const before=structuredClone(item),snapshot={id:'obs',asOf:'2026-10-28',stage:null,percent:null,quantity:null,sourceName:'工厂',evidence:'已开产',fileIds:[],recordedAt:'2026-10-29T02:00:00Z',recordedBy:'业务员',recordedById:'sales'};
 fact.intakes=[{id:'intake',status:'pending',requesterId:'sales',reviewerIds:['reviewer'],submittedAt:snapshot.recordedAt,snapshot,scope:{orderId:item.orderId,lineId:item.lineId,factory:item.factory,quantity:item.qty,unit:'件'}}];
 const week={start:new Date(2026,9,26),end:new Date(2026,10,2)};fact.hold={at:snapshot.recordedAt,actor:'业务员',category:'quality',reason:'待复验'};
 expect(productionInWindow(state,item,week)).toBe(true);expect(item).toEqual(before);
 item.closed={at:snapshot.recordedAt,actor:'业务员',reason:'已关闭'};expect(productionInWindow(state,item,week)).toBe(false);
});
it('resolves release day in the company timezone at a month boundary',()=>{
 const state=bridge.state!,item=state.productions[1],fact=state.fulfillment.productionFacts.find(f=>f.productionId===item.id)!;fact.release!.at='2026-10-31T16:30:00Z';
 expect(productionInWindow(state,item,{start:new Date(2026,9,1),end:new Date(2026,10,1)})).toBe(false);
 expect(productionInWindow(state,item,{start:new Date(2026,10,1),end:new Date(2026,11,1)})).toBe(true);
});
it('opens the exact original branch from an approval target id',async()=>{await mount({view:'production-board',id:'production-b'});expect(getByRole(document.body,'dialog',{name:'PROD-B'})).toBeTruthy();});

it('records offline intake through the real editor with unknown progress and returns to its original branch',async()=>{
 const branch=bridge.state!.productions[1];bridge.state!.fulfillment.productionFacts.find(f=>f.productionId===branch.id)!.release=undefined;bridge.state!.orders[0].fileIds=['contract'];
 await mount({view:'production-board',productionId:branch.id});await click('登记线下在制');
 expect(host.textContent).toContain(branch.code);expect(host.textContent).toContain(branch.factory);expect(getByRole(document.body,'spinbutton',{name:'本工序已完成数量（件）',exact:true})).toBeTruthy();
 expect(getByRole(document.body,'spinbutton',{name:'工厂进度（%）'}).getAttribute('value')).toBe('');
 await click('下一步');
 expect(getByRole(document.body,'checkbox',{name:'contract.pdf',exact:true})).toBeTruthy();expect(document.querySelector('label label')).toBeNull();
 await act(async()=>{const source=getByRole(document.body,'textbox',{name:'资料来源'}) as HTMLInputElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(source,'工厂反馈');source.dispatchEvent(new Event('input',{bubbles:true}));const evidence=getByRole(document.body,'textbox',{name:'事实依据'}) as HTMLTextAreaElement;Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(evidence,'工厂已开产，当前工序待核');evidence.dispatchEvent(new Event('input',{bubbles:true}));});
 await click('下一步');await click('提交承接');
 expect(bridge.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.production.intake',payload:expect.objectContaining({productionId:branch.id,percent:null,stage:null,quantity:null,sourceName:'工厂反馈'})}));
 expect(getByRole(document.body,'dialog',{name:'PROD-B'}).textContent).toContain('进度待核');
 expect(queryByRole(document.body,'spinbutton',{name:'生产进度（%）'})).toBeNull();
});


it('shows fabric quantities in their source unit and never asks for garment size planning',async()=>{
 bridge.state!.orders[0].type='fabric';for(const line of bridge.state!.orderLines)line.unit='码';for(const sample of bridge.state!.fulfillment.samples)sample.role='pioneer';const snapshot=(bridge.state!.orders[0] as {governance?:{approvedSnapshot?:{type:string;lines:Array<{unit:string}>}}}).governance?.approvedSnapshot;if(snapshot){snapshot.type='fabric';for(const line of snapshot.lines)line.unit='码';}const branch=bridge.state!.productions[1];bridge.state!.fulfillment.productionFacts.find(fact=>fact.productionId===branch.id)!.release=undefined;
 await mount({view:'production-board',productionId:branch.id});await range('全部');expect(getByRole(host,'button',{name:/未来分支乙/}).textContent).toContain('20 码');expect(queryByRole(document.body,'button',{name:'登记生产尺码'})).toBeNull();expect(document.body.textContent).not.toContain('计划尺码');await click('放行量产');expect(getByRole(document.body,'dialog',{name:'放行量产'})).toBeTruthy();expect(getByRole(document.body,'textbox',{name:'放行依据'})).toBeTruthy();
});
it('records fabric final quantity without a garment size matrix',async()=>{
 bridge.state!.orders[0].type='fabric';bridge.state!.orderLines[1].unit='米';await mount({view:'production-board',productionId:'production-b'});await click('登记最终完工数量');expect(getByRole(document.body,'dialog',{name:'登记最终实际完工'})).toBeTruthy();expect(queryByRole(document.body,'textbox',{name:/各实际尺码数量/})).toBeNull();expect(getByRole(document.body,'spinbutton',{name:/最终实际完工数量/})).toBeTruthy();
});
it.each(['件','米','码','公斤'])('labels final completion with its actual source unit %s',async unit=>{
 bridge.state!.orders[0].type=unit==='件'?'garment':'fabric';bridge.state!.orderLines[1].unit=unit;const g=bridge.state!.orders[0].governance!;for(const contract of [g.contract,g.approvedSnapshot!.contract]){contract.quantityBasis='total';contract.quantityBasisNote='按当前订单单位核对总量';}await mount({view:'production-board',productionId:'production-b'});await click('登记最终完工数量');expect(getByRole(document.body,'spinbutton',{name:'最终实际完工数量（'+unit+'）',exact:true})).toBeTruthy();expect(bridge.run).not.toHaveBeenCalled();
});
it('does not invent a unit when the intake source has no recorded unit',async()=>{
 const branch=bridge.state!.productions[1];bridge.state!.fulfillment.productionFacts.find(f=>f.productionId===branch.id)!.release=undefined;bridge.state!.orderLines[1].unit='';await mount({view:'production-board',productionId:branch.id});await click('登记线下在制');expect(getByRole(document.body,'spinbutton',{name:'本工序已完成数量（单位未记录）',exact:true})).toBeTruthy();expect(bridge.run).not.toHaveBeenCalled();
});

describe('Mist production gates, delay and pause',()=>{
 it('reads back saved follow-up text with its author after reopening the same branch',async()=>{
  await mount({view:'production-board',productionId:'production-b'});
  const note=getByLabelText(document.body,'跟进记录') as HTMLTextAreaElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(note,'工厂排产信息已收，开产日期待核对');note.dispatchEvent(new Event('input',{bubbles:true}));});await click('保存进度');
  await act(async()=>root!.unmount());root=undefined;host.remove();await mount({view:'production-board',productionId:'production-b'});await click('跟进与操作记录');
  expect(document.body.textContent).toContain('工厂排产信息已收，开产日期待核对');expect(document.body.textContent).toContain('业务员');
 });
 it.each([90,89.99])('reads a scoped deposit summary of %s without requiring the hidden bank ledger',async amount=>{
  const s=bridge.state!,g=s.orders[0].governance!;
  for(const contract of [g.contract,g.approvedSnapshot!.contract])contract.depositPercent=30;
  s.fulfillment.productionFacts.find(fact=>fact.productionId==='production-b')!.release=undefined;
  s.receipts=[];
  s.partialReceipts=[{id:'deposit',code:'RC-1',date:'2026-10-29',payer:'新订单客户',currency:'USD',visibleAllocatedAmount:0,hiddenCount:0}];
  s.orderFunding.assignments=[{id:'funding',receiptId:'deposit',customerId:'customer-a',orderId,amount,currency:'USD',state:'active',note:'定金',actor:'财务',createdAt:context.now,updatedAt:context.now,history:[]}];
  await mount({view:'production-board',productionId:'production-b'});
  const gate=document.querySelector('[data-release-gate]')!;
  expect(gate.textContent).toContain(amount===90?'定金已覆盖':'定金订单定金尚不足：要求 90，已确认归属 89.99');
  expect(gate.textContent).not.toContain('到账来源不存在');
 });
 it('mirrors the server release gate and keeps release disabled until the exact pre-production sample is confirmed',async()=>{
  const f=bridge.state!.fulfillment;f.productionFacts.find(fact=>fact.productionId==='production-b')!.release=undefined;f.samples=f.samples.filter(sample=>sample.source.kind!=='orderLine'||sample.source.productionId!=='production-b');
  await mount({view:'production-board',productionId:'production-b'});
  const gate=document.querySelector('[data-release-gate]')!;expect(gate.textContent).toContain('主单已批准');expect(gate.textContent).toContain('生产尺码');expect(gate.textContent).toContain('未登记');
  const release=within(gate as HTMLElement).getByRole('button',{name:'放行开产'});expect(release.hasAttribute('disabled')).toBe(true);expect(release.getAttribute('title')).toContain('产前样');
  expect(host.querySelector('.mist-sumbar')!.textContent).toContain('待业务放行1');
  expect(queryByRole(document.body,'button',{name:'异常暂停'})).toBeNull();
  // 未满足的核对项直接给出去处，不让人自己找模块。
  const links=[...gate.querySelectorAll('button')].filter(button=>button.textContent==='去处理');expect(links.length).toBeGreaterThan(0);
  go.mockClear();await act(async()=>links[0].click());expect(go).toHaveBeenCalledTimes(1);
 });
 it('records a delay with new date, reason and customer notice into the branch risk',async()=>{
  await mount({view:'production-board',productionId:'production-b'});await click('登记延期');
  const due=lastDue.slice(0,4)+'-08-01';const dueInput=getByLabelText(document.body,/^新交期/) as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(dueInput,due);dueInput.dispatchEvent(new Event('input',{bubbles:true}));});
  const reason=getByRole(getByRole(document.body,'dialog',{name:'登记延期',exact:true}),'textbox',{name:'延期原因',exact:true}) as HTMLTextAreaElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(reason,'面料复染');reason.dispatchEvent(new Event('input',{bubbles:true}));});
  await click('保存延期');
  expect(bridge.run).toHaveBeenCalledWith({type:'production.update',payload:{id:'production-b',pct:0,due,risk:`延期 ${lastDue} → ${due}：面料复染（尚未告知客户）`}});
  expect(bridge.state!.productions.find(job=>job.id==='production-b')).toMatchObject({due,risk:`延期 ${lastDue} → ${due}：面料复染（尚未告知客户）`});
 });
 it('pauses a released branch with a category and reason, then resumes it with evidence',async()=>{
  const fill=async(value:string)=>{const area=getByRole(document.body,'dialog',{name:value==='复染合格'?'恢复生产':'异常暂停生产',exact:true}).querySelector('textarea') as HTMLTextAreaElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(area,value);area.dispatchEvent(new Event('input',{bubbles:true}));});};
  await mount({view:'production-board',productionId:'production-b'});await click('异常暂停');await fill('面料色差待复染');await click('确认暂停');
  expect(bridge.run).toHaveBeenCalledWith({type:'fulfillment.production.hold',payload:{productionId:'production-b',category:'quality',reason:'面料色差待复染'}});
  act(()=>root!.unmount());host.remove();await mount({view:'production-board',productionId:'production-b'});expect(document.body.textContent).toContain('生产已异常暂停');expect(queryByRole(document.body,'button',{name:'异常暂停'})).toBeNull();
  await click('恢复生产');await fill('复染合格');await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'恢复生产',exact:true}),'button',{name:'恢复生产'}).click());
  expect(bridge.run).toHaveBeenLastCalledWith({type:'fulfillment.production.resume',payload:{productionId:'production-b',note:'复染合格'}});
 });
});

it('retains frozen conditional sample findings after production is released',async()=>{
 const fact=bridge.state!.fulfillment.productionFacts.find(row=>row.productionId==='production-b')!;
 fact.release!.sampleChecks=[{sampleId:'stone',sampleCode:'SMP-STONE',color:'Stone',form:'米样',reportId:'r',reportNumber:'PP-STONE',result:'conditional',opinion:'卷边须在首批大货复核'}];
 await mount({view:'production-board',productionId:'production-b'});
 expect(document.body.textContent).toContain('样品关注项');expect(document.body.textContent).toContain('SMP-STONE');expect(document.body.textContent).not.toContain('卷边须在首批大货复核');await click('查看关注项');expect(document.body.textContent).toContain('卷边须在首批大货复核');
});
it('keeps a current conditional production report visible after business continuation without changing its state',async()=>{
 const state=bridge.state!,branch=state.productions[1],fact=state.fulfillment.productionFacts.find(row=>row.productionId===branch.id)!;
 state.fulfillment.qcTasks.push({id:'bulk-condition',code:'QC-CONDITION',kind:'production',domain:'garment',source:{kind:'orderLine',orderId:branch.orderId,lineId:branch.lineId,productionId:branch.id},factory:branch.factory,location:'现场',contact:'',due:branch.due,requestedBy:'业务员',assignee:'QC',state:'reported',reportIds:['condition-report'],createdAt:context.now,businessContinued:{reportId:'condition-report',actor:'业务员',at:context.now,note:'保留首批复核要求'}});
 state.fulfillment.qcReports.push({id:'condition-report',taskId:'bulk-condition',result:'conditional',report:'R-CONDITION',opinion:'首批复核色差',measurements:[],fileIds:[],reviewer:'QC',reviewedAt:context.now,scopeRevision:fact.revision,sizeChecks:[]});
 const before=structuredClone(state);await mount({view:'production-board',productionId:branch.id});
 expect(getByRole(document.body,'dialog',{name:'PROD-B'}).textContent).toContain('生产 QC 有保留');await click('查看 QC 结论');expect(go).toHaveBeenCalledWith('qc-workbench','bulk-condition',{productionId:branch.id,orderLineId:branch.lineId,section:'production'});expect(bridge.state).toEqual(before);expect(bridge.run).not.toHaveBeenCalled();
 await act(async()=>root!.unmount());root=undefined;host.remove();
 state.fulfillment.qcReports.push({...state.fulfillment.qcReports.at(-1)!,id:'clear-report',result:'pass'});state.fulfillment.qcTasks.at(-1)!.reportIds.push('clear-report');
 await mount({view:'production-board',productionId:branch.id});expect(getByRole(document.body,'dialog',{name:'PROD-B'}).textContent).not.toContain('生产 QC 有保留');
});

it('keeps release evidence on demand and omits obsolete implementation notes',async()=>{
 const fact=bridge.state!.fulfillment.productionFacts.find(row=>row.productionId==='production-b')!;
 fact.release!.note='完整的放行核对依据';
 await mount({view:'production-board',productionId:'production-b'});
 expect(document.body.textContent).not.toContain('尚未接入');expect(document.body.textContent).not.toContain('完整的放行核对依据');
 await click('放行记录');expect(document.body.textContent).toContain('完整的放行核对依据');
});

it('shows a short paused status and keeps completion evidence out of status values',async()=>{
 const fact=bridge.state!.fulfillment.productionFacts.find(row=>row.productionId==='production-b')!;
 fact.hold={at:context.now,actor:'业务员',category:'quality',reason:'复检中'};
 fact.completion={id:'completion',quantity:20,sizeQuantities:[],date:context.now.slice(0,10),at:context.now,actor:'业务员',evidence:'完整完工交接依据',fileIds:[]};
 await mount({view:'production-board',productionId:'production-b'});
 expect(document.body.textContent).toContain('已暂停');expect(document.body.textContent).toContain('已完工');
 expect(document.body.textContent).not.toContain('完整完工交接依据');
 await click('完工记录');expect(document.body.textContent).toContain('完整完工交接依据');
});

it('keeps fractional metres visible on production cards',async()=>{
  bridge.state!.orders[0].type='fabric';bridge.state!.orderLines[0].unit='米';bridge.state!.productions[0].qty=1359.6;
  await mount();await range('全部');
  const card=getByRole(host,'button',{name:/PROD-A/});expect(card.textContent).toContain('1,359.6 米');expect(card.textContent).not.toContain('1,360 米');
});

it('shows each current PP standard and the actual pending customer step',async()=>{
  const state=bridge.state!,baseSample=state.fulfillment.samples[0],baseTask=state.fulfillment.qcTasks[0],baseReport=state.fulfillment.qcReports[0];
  delete state.fulfillment.productionFacts.find(f=>f.productionId==='production-a')!.release;
  for(const size of ['S','L']){
    const sampleId='pp-'+size,taskId='qc-'+size,reportId='report-'+size;
    state.fulfillment.samples.push({...baseSample,id:sampleId,code:sampleId,size});
    const task={...baseTask,id:taskId,code:taskId,sampleId,reportIds:[reportId],businessContinued:{...baseTask.businessContinued!,reportId}};
    if(size==='L'){delete task.businessConfirmation;delete (task as any).businessContinued;}
    state.fulfillment.qcTasks.push(task);state.fulfillment.qcReports.push({...baseReport,id:reportId,taskId,report:reportId});
  }
  await mount({view:'production-board',productionId:'production-a'});
  const gate=document.querySelector('[data-release-gate]')!;expect(gate.textContent).toContain('产前样 · L');expect(gate.textContent).toContain('待客户确认');expect(gate.textContent).not.toContain('尚未完成准确实物');
  expect((getByRole(document.body,'button',{name:'放行开产'}) as HTMLButtonElement).disabled).toBe(true);
});


it('blocks unknown garment quantity basis and only requests an actual size matrix for an approved size basis',async()=>{
 await mount({view:'production-board',productionId:'production-b'});let button=getByRole(document.body,'button',{name:'登记最终完工数量'});expect(button.hasAttribute('disabled')).toBe(true);expect(button.title).toContain('数量口径');
 await act(async()=>root!.unmount());root=undefined;host.remove();const g=bridge.state!.orders[0].governance!;for(const c of [g.contract,g.approvedSnapshot!.contract]){c.quantityBasis='total';c.quantityBasisNote='客户按总量核验';}
 await mount({view:'production-board',productionId:'production-b'});await click('登记最终完工数量');expect(queryByRole(document.body,'group',{name:/各实际尺码数量/})).toBeNull();
 await act(async()=>root!.unmount());root=undefined;host.remove();for(const c of [g.contract,g.approvedSnapshot!.contract])c.quantityBasis='size';
 await mount({view:'production-board',productionId:'production-b'});await click('登记最终完工数量');expect(getByRole(document.body,'group',{name:/各实际尺码数量/})).toBeTruthy();
});

it('counts genuine production risks without a wall of ordinary workflow reminders',async()=>{
 bridge.state!.productions[0].risk='待合同确认、产前样与业务开产放行';bridge.state!.productions[1].risk='面料复染延期';
 await mount({view:'production-board'});await range('全部');expect(host.querySelector('.mist-sumbar')!.textContent).toContain('生产风险1');expect(host.textContent).not.toContain('待合同确认、产前样与业务开产放行');expect(host.textContent).toContain('面料复染延期');
 await click('查看生产单');expect((getByRole(document.body,'textbox',{name:'风险'}) as HTMLInputElement).value).toBe('面料复染延期');
});

it('labels finished-fabric purchase release as supply while preserving the release gate',async()=>{
 const branch=bridge.state!.productions[1];branch.sourcePurchaseId='finished';bridge.state!.orders[0].type='fabric';bridge.state!.orderLines[1].unit='米';bridge.state!.fulfillment.productionFacts.find(row=>row.productionId===branch.id)!.release=undefined;
 bridge.state!.fulfillment.purchases.push({id:'finished',kind:'finished',state:'approved',offlineSend:{},supplierConfirmation:{}} as any);
 await mount({view:'production-board',productionId:branch.id});expect(document.body.textContent).toContain('供货核对');expect(document.body.textContent).toContain('供货状态');expect(queryByRole(document.body,'button',{name:'放行量产'})).toBeNull();expect((getByRole(document.body,'button',{name:'放行供货'}) as HTMLButtonElement).disabled).toBe(true);expect(bridge.run).not.toHaveBeenCalled();
});

it('labels a completed fabric supply as complete and uses fabric stages without shipment wording',async()=>{
 bridge.state!.orders[0].type='fabric';const state=bridge.state!,branch=state.productions[0],fact=state.fulfillment.productionFacts.find(row=>row.productionId===branch.id)!;branch.col='done';branch.pct=100;fact.completion={id:'fabric-final',quantity:branch.qty,sizeQuantities:[],date:context.now.slice(0,10),at:context.now,actor:'业务员',evidence:'完工单',fileIds:[]};state.fulfillment.qcTasks.push({id:'fabric-qc',kind:'production',source:{kind:'orderLine',orderId,lineId:branch.lineId,productionId:branch.id},state:'reported',reportIds:['fabric-report']} as any);state.fulfillment.qcReports.push({id:'fabric-report',taskId:'fabric-qc',result:'pass',scopeRevision:fact.revision} as any);
 await mount();await range('全部');
 expect(host.textContent).toContain('坯布');expect(host.textContent).toContain('后整理');expect(host.textContent).not.toContain('裁剪');expect(host.textContent).not.toContain('车缝');expect(host.textContent).not.toContain('待出运');
 expect(host.querySelector('.mist-sumbar')!.textContent).toContain('已完成1');expect(host.textContent).toContain('已完成');expect(bridge.run).not.toHaveBeenCalled();
});
it('keeps a read-only production user out of editing and drag actions while retaining records and return navigation',async()=>{
 bridge.denied=new Set(['production:write','orders:write']);await mount({view:'production-board',productionId:'production-b'});
 expect(queryByRole(document.body,'button',{name:'保存进度'})).toBeNull();expect(queryByRole(document.body,'spinbutton',{name:'生产进度（%）'})).toBeNull();expect(getByRole(document.body,'button',{name:'打开关联订单'})).toBeTruthy();expect(document.body.textContent).toContain('完工状态');
 await click('关闭');const cards=[...host.querySelectorAll<HTMLButtonElement>('.mist-kb-card')];expect(cards.length).toBeGreaterThan(0);expect(cards.every(card=>!card.draggable)).toBe(true);expect(bridge.run).not.toHaveBeenCalled();
});

it('places a completed branch with current all-size production QC in the done lane without rewriting it',async()=>{
 const state=bridge.state!,branch=state.productions[1],f=state.fulfillment,fact=f.productionFacts.find(row=>row.productionId===branch.id)!;
 branch.col='qc';branch.pct=100;fact.completion={id:'finished',quantity:20,sizeQuantities:[{size:'M',quantity:20}],date:context.now.slice(0,10),at:context.now,actor:'业务员',evidence:'回交点数',fileIds:[]};
 f.qcTasks.push({id:'final',code:'QC-FINAL',kind:'production',source:{kind:'orderLine',orderId,lineId:branch.lineId,productionId:branch.id},state:'reported',reportIds:['final-report']} as any);
 f.qcReports.push({id:'final-report',taskId:'final',scopeRevision:fact.revision,result:'pass',sizeChecks:[{size:'M',inspected:2,result:'pass',evidence:'实检'}]} as any);
 await mount();await range('全部');const card=getByRole(host,'button',{name:/未来分支乙/});expect(card.closest('.mist-kb-col')?.querySelector('.mist-kb-h')?.textContent).toContain('已完成');expect(branch.col).toBe('qc');
});


it('moves completed offline production out of the old observation list without rewriting its history',async()=>{
 const state=bridge.state!,branch=state.productions[1],fact=state.fulfillment.productionFacts.find(row=>row.productionId===branch.id)!;
 const observed={id:'old-progress',asOf:'2026-10-28',stage:'sew' as const,percent:40,quantity:8,sourceName:'工厂反馈',evidence:'当时进度',fileIds:[],recordedAt:context.now,recordedBy:'业务员',recordedById:'sales'};
 fact.observations=[observed];fact.intakes=[{id:'intake',status:'approved',requesterId:'sales',reviewerIds:['reviewer'],submittedAt:context.now,snapshot:observed,scope:{orderId:branch.orderId,lineId:branch.lineId,factory:branch.factory,quantity:branch.qty,unit:'件'}}];
 fact.completion={id:'completed',quantity:20,sizeQuantities:[],date:context.now.slice(0,10),at:context.now,actor:'业务员',evidence:'最终点数',fileIds:[]};branch.pct=100;branch.col='qc';
 await mount();await range('全部');
 expect(queryByRole(host,'table',{name:'线下在制生产'})).toBeNull();
 const card=getByRole(host,'button',{name:/未来分支乙/});expect(card.textContent).toContain('已完工');expect(card.textContent).not.toContain('40%');
 await act(async()=>card.click());expect(getByRole(document.body,'dialog',{name:'PROD-B'}).textContent).toContain('上次工厂进度');
 expect(fact.observations[0]).toEqual(observed);expect(bridge.run).not.toHaveBeenCalled();
});

it('disables final completion during a hold and displays its Shanghai business date consistently',async()=>{
 const state=bridge.state!,fact=state.fulfillment.productionFacts.find(row=>row.productionId==='production-b')!;
 const g=state.orders[0].governance!;for(const contract of [g.contract,g.approvedSnapshot!.contract]){contract.quantityBasis='total';contract.quantityBasisNote='客户按总量核验';}
 fact.hold={at:'2026-10-29T16:30:00Z',actor:'业务员',category:'material',reason:'合格拉链待到厂'};
 await mount({view:'production-board',productionId:'production-b'});
 const detail=getByRole(document.body,'dialog',{name:'PROD-B'});
 const complete=getByRole(detail,'button',{name:'登记最终完工数量'}) as HTMLButtonElement;
 expect(complete.disabled).toBe(true);expect(complete.title).toContain('暂停');
 expect(detail.textContent).toContain('2026-10-30');expect(detail.textContent).not.toContain('2026-10-29');
 await click('恢复生产');expect(getByRole(document.body,'dialog',{name:'恢复生产'}).textContent).toContain('2026-10-30');
 expect(bridge.run).not.toHaveBeenCalled();
});

it('keeps the held percentage and stage fixed while follow-up stays editable',async()=>{
 const state=bridge.state!,branch=state.productions[1];
 await mount({view:'production-board',productionId:branch.id});
 await fill('生产进度（%）','35');
 await click('异常暂停');
 const dialog=getByRole(document.body,'dialog',{name:'异常暂停生产'});
 const reason=getByRole(dialog,'textbox',{name:'暂停原因'}) as HTMLTextAreaElement;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(reason,'核对当前技术资料');reason.dispatchEvent(new Event('input',{bubbles:true}));});
 await click('确认暂停');
 const drawer=getByRole(document.body,'dialog',{name:'PROD-B'}),field=getByRole(drawer,'spinbutton',{name:'生产进度（%）'}) as HTMLInputElement;
 expect(field.disabled).toBe(true);expect(field.value).toBe('0');
 const card=getByRole(host,'button',{name:/未来分支乙/}) as HTMLButtonElement;
 expect(card.draggable).toBe(false);expect((getByRole(host,'button',{name:/未来分支甲/}) as HTMLButtonElement).draggable).toBe(true);
 const note=getByLabelText(drawer,'跟进记录') as HTMLTextAreaElement;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(note,'技术资料正在核对');note.dispatchEvent(new Event('input',{bubbles:true}));});
 await click('保存计划与跟进');
 expect(bridge.run.mock.calls.at(-1)?.[0]).toMatchObject({type:'production.update',payload:{id:branch.id,pct:0,note:'技术资料正在核对'}});
 expect(bridge.state!.productions[1].risk).toContain('核对当前技术资料');
});

it('does not resubmit a stale percentage after recording final completion in the same drawer',async()=>{
 const state=bridge.state!,branch=state.productions[1],g=state.orders[0].governance!;branch.pct=90;
 for(const contract of [g.contract,g.approvedSnapshot!.contract]){contract.quantityBasis='total';contract.quantityBasisNote='按总量';}
 await mount({view:'production-board',productionId:branch.id});await click('登记最终完工数量');await act(async()=>{const input=getByRole(document.body,'spinbutton',{name:'最终实际完工数量（件）'}) as HTMLInputElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'20');input.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>{const input=getByRole(document.body,'textbox',{name:'最终点数及完工依据'}) as HTMLTextAreaElement;Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'工厂最终点数20件');input.dispatchEvent(new Event('input',{bubbles:true}));});
 await click('保存');expect(bridge.state!.productions[1].pct).toBe(100);
 expect(queryByRole(document.body,'spinbutton',{name:'生产进度（%）'})).toBeNull();
 await click('保存计划与跟进');expect(bridge.run.mock.calls.at(-1)?.[0]).toMatchObject({type:'production.update',payload:{id:branch.id,pct:100}});
});

it('registers a missing gate sample inline via quick dialog with prefilled branch context',async()=>{
 const state=bridge.state!,f=state.fulfillment,branch=state.productions[1];
 f.productionFacts.find(row=>row.productionId===branch.id)!.release=undefined;
 f.samples=f.samples.filter(s=>s.source.kind!=='orderLine'||s.source.productionId!==branch.id);
 await mount({view:'production-board',productionId:branch.id});
 const gate=document.querySelector('[data-release-gate]') as HTMLElement;
 await act(async()=>within(gate).getByRole('button',{name:'快捷登记',exact:true}).click());
 const dialog=getByRole(document.body,'dialog',{name:'快捷登记产前样'});
 expect((getByRole(dialog,'textbox',{name:'名称'}) as HTMLInputElement).value).toContain(branch.name);
 expect((getByRole(dialog,'textbox',{name:'尺码'}) as HTMLInputElement).value).toBe('M');
 await act(async()=>getByRole(dialog,'button',{name:'登记样品',exact:true}).click());
 expect(bridge.run).toHaveBeenCalledWith({type:'fulfillment.samples.create',payload:expect.objectContaining({category:'成衣',role:'pp',unit:'件',quantity:1,size:'M',source:{kind:'orderLine',orderId:branch.orderId,lineId:branch.lineId,productionId:branch.id}})});
});

it('reviews the latest sample QC report inline, completes customer confirmation and business continuation, and enables release',async()=>{
 const state=bridge.state!,f=state.fulfillment,branch=state.productions[1];
 f.productionFacts.find(row=>row.productionId===branch.id)!.release=undefined;
 const task=f.qcTasks.find(t=>t.source.kind==='orderLine'&&t.source.productionId===branch.id)!;
 delete task.businessConfirmation;
 delete task.businessContinued;
 await mount({view:'production-board',productionId:branch.id});
 const gate=document.querySelector('[data-release-gate]') as HTMLElement;
 expect((within(gate).getByRole('button',{name:'放行开产'}) as HTMLButtonElement).disabled).toBe(true);
 await act(async()=>within(gate).getByRole('button',{name:'查看报告并确认',exact:true}).click());
 const dialog=getByRole(document.body,'dialog',{name:`${task.code} · QC 报告与处理`});
 expect(dialog.textContent).toContain('核对通过');
 const confirmNote=getByRole(dialog,'textbox',{name:'客户确认依据'}) as HTMLTextAreaElement;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(confirmNote,'客户邮件确认产前样');confirmNote.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>getByRole(dialog,'button',{name:'记录客户确认',exact:true}).click());
 expect(bridge.run).toHaveBeenCalledWith({type:'fulfillment.qc.confirm',payload:{id:task.id,result:'approved',note:'客户邮件确认产前样'}});
 // Re-render with updated state so dialog smoothly transitions to business continue
 await act(async()=>root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{route:{view:'production-board',productionId:branch.id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ProductionPage/></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
 const continueNote=getByRole(dialog,'textbox',{name:'业务处理与恢复依据'}) as HTMLTextAreaElement;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(continueNote,'已核对报告与客户确认，放行开产');continueNote.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>getByRole(dialog,'button',{name:'业务确认继续',exact:true}).click());
 expect(bridge.run).toHaveBeenLastCalledWith({type:'fulfillment.qc.continue',payload:{id:task.id,note:'已核对报告与客户确认，放行开产'}});
 await act(async()=>root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{route:{view:'production-board',productionId:branch.id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ProductionPage/></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
 expect((within(document.querySelector('[data-release-gate]') as HTMLElement).getByRole('button',{name:'放行开产'}) as HTMLButtonElement).disabled).toBe(false);
});

it('hides quick sample registration without products:write and keeps inline QC dialog read-only without orders:write',async()=>{
 const state=bridge.state!,f=state.fulfillment,branch=state.productions[1];
 f.productionFacts.find(row=>row.productionId===branch.id)!.release=undefined;
 bridge.denied=new Set(['products:write','orders:write']);
 const task=f.qcTasks.find(t=>t.source.kind==='orderLine'&&t.source.productionId===branch.id)!;
 delete task.businessConfirmation;delete task.businessContinued;
 await mount({view:'production-board',productionId:branch.id});
 const gate=document.querySelector('[data-release-gate]') as HTMLElement;
 expect(within(gate).queryByRole('button',{name:'快捷登记',exact:true})).toBeNull();
 await act(async()=>within(gate).getByRole('button',{name:'查看报告并确认',exact:true}).click());
 const dialog=getByRole(document.body,'dialog',{name:`${task.code} · QC 报告与处理`});
 expect(dialog.textContent).toContain('核对通过');
 expect(within(dialog).queryByRole('button',{name:'记录客户确认',exact:true})).toBeNull();
 expect(within(dialog).queryByRole('button',{name:'业务确认继续',exact:true})).toBeNull();
});

it('displays line independent due and note in production drawer and navigates to shipping plans with shipments:read',async()=>{
 const state=bridge.state!,branch=state.productions[0];
 const line=state.orderLines.find(l=>l.id===branch.lineId)! as any;
 line.due='2028-02-01';
 line.note='需优先加急出首批，采用环保纸箱';
 await mount({view:'production-board',productionId:branch.id});
 const drawer=getByRole(document.body,'dialog',{name:'PROD-A',exact:true});
 expect(drawer.textContent).toContain('客户条目交期');
 expect(drawer.textContent).toContain('2028-02-01');
 expect(drawer.textContent).toContain('条目备注');
 expect(drawer.textContent).toContain('需优先加急出首批，采用环保纸箱');
 await act(async()=>within(drawer).getByRole('button',{name:'查看出运计划',exact:true}).click());
 expect(go).toHaveBeenCalledWith('shipments',undefined,{section:'plans',customerId:'customer-a',orderLineId:line.id,productionId:branch.id});

 // 当条目交期等于表头交期且无备注时隐藏，且无 shipments:read 时隐藏出运计划入口
 line.due=state.orders[0].due;
 line.note='';
 bridge.denied=new Set(['shipments:read']);
 await act(async()=>root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{route:{view:'production-board',productionId:branch.id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ProductionPage/></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
 expect(drawer.textContent).not.toContain('客户条目交期');
 expect(drawer.textContent).not.toContain('条目备注');
 expect(within(drawer).queryByRole('button',{name:'查看出运计划',exact:true})).toBeNull();
});

it('guides completed production directly to final QC and then to shipping plans / formal shipment with full context', async () => {
 const state=bridge.state!,branch=state.productions[0],order=state.orders.find(o=>o.id===branch.orderId)!,line=state.orderLines.find(l=>l.id===branch.lineId)!;
 branch.sourcePurchaseId='po-src-1';
 const fact=state.fulfillment.productionFacts.find(row=>row.productionId===branch.id)!;
 fact.release={at:'2026-10-05T00:00:00Z',actor:'经办人',note:'放行'};
 fact.completion={id:'comp-1',quantity:branch.qty,sizeQuantities:[{size:'M',quantity:branch.qty}],date:'2026-10-12',evidence:'点数完工',actor:'经办人',at:'2026-10-12T00:00:00Z',fileIds:[]};
 state.fulfillment.qcTasks=[{id:'qc-fin',code:'QC-FIN',kind:'production',state:'pending',source:{kind:'orderLine',orderId:order.id,lineId:line.id,productionId:branch.id},factory:branch.factory,location:branch.factory,reportIds:[],createdAt:'2026-10-12T01:00:00Z'} as any];
 await mount({view:'production-board',productionId:branch.id});
 const drawer=getByRole(document.body,'dialog',{name:branch.code,exact:true});
 expect(drawer.textContent).toContain('已登记完工 · 待完成尾期 QC');
 await act(async()=>within(drawer).getByRole('button',{name:'进入尾期 QC'}).click());
 expect(go).toHaveBeenCalledWith('qc-workbench','qc-fin',{productionId:branch.id,orderLineId:line.id,section:'production'});

 // Source purchase contract shortcut
 await act(async()=>within(drawer).getByRole('button',{name:'来源采购合同'}).click());
 expect(go).toHaveBeenCalledWith('procurement','po-src-1',{orderLineId:line.id,detail:'full'});

 // Once final QC passes, offers both 排入出运计划 and 发起正式出运 with full context
 state.fulfillment.qcReports=[{id:'rep-pass',taskId:'qc-fin',scopeRevision:fact.revision,report:'R-1',result:'pass',sizeChecks:[{size:'M',inspected:2,result:'pass',evidence:'实检'}],reviewer:'许安',reviewedAt:'2026-10-12T05:00:00Z',opinion:'通过',fileIds:[]} as any];
 state.fulfillment.qcTasks[0].state='reported';
 state.fulfillment.qcTasks[0].reportIds=['rep-pass'];
 bridge.state={...state};
 await act(async()=>root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{route:{view:'production-board',productionId:branch.id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ProductionPage/></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
 expect(drawer.textContent).toContain('已完工且 QC 放行 · 可排入出运');
 await act(async()=>within(drawer).getByRole('button',{name:'排入出运计划'}).click());
 expect(go).toHaveBeenCalledWith('shipments',undefined,{section:'plans',customerId:order.customerId,orderLineId:line.id,productionId:branch.id});
 await act(async()=>within(drawer).getByRole('button',{name:'发起正式出运'}).click());
 expect(go).toHaveBeenCalledWith('shipments',undefined,{section:'order:'+order.id,customerId:order.customerId,orderLineId:line.id,productionId:branch.id});
});

it('W24: refreshes memoized release gate labels immediately when switching interface language between zh-CN and en-US', async () => {
 const state=bridge.state!,branch=state.productions[1];
 state.fulfillment.productionFacts.find(row=>row.productionId===branch.id)!.release=undefined;
 state.fulfillment.samples=state.fulfillment.samples.filter(s=>s.source.kind!=='orderLine'||s.source.productionId!==branch.id);
 try{
  setInterfaceLanguage('zh-CN');
  await mount({view:'production-board',productionId:branch.id});
  const gate=()=>document.querySelector('[data-release-gate]')!;
  expect(gate().textContent).toContain('产前样');
  expect(gate().textContent).toContain('未登记');

  await act(async()=>{
   setInterfaceLanguage('en-US');
   await ensureEnglishCatalogue();
  });
  expect(gate().textContent).not.toContain('产前样');
  expect(gate().textContent).toContain('Pre-production sample');
  expect(gate().textContent).toContain('Not registered');

  await act(async()=>{
   setInterfaceLanguage('zh-CN');
  });
  expect(gate().textContent).toContain('产前样');
  expect(gate().textContent).toContain('未登记');
  expect(gate().textContent).not.toContain('Pre-production sample');
 }finally{
  act(()=>{setInterfaceLanguage('zh-CN');});
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W59A S5: hides production size planning, final completion, and completion reversal actions from standard QC without orders:write', async () => {
 const state=bridge.state!,branch=state.productions[1];
 const fact=state.fulfillment.productionFacts.find(row=>row.productionId===branch.id)!;
 // Standard QC holds production:write but NOT orders:write
 bridge.denied=new Set(['orders:write']);

 // Before release: cannot plan garment sizes
 fact.release=undefined;fact.completion=undefined;
 await mount({view:'production-board',productionId:branch.id});
 expect(queryByRole(document.body,'button',{name:'登记生产尺码'})).toBeNull();

 // After release before completion: cannot record final completion, can still trigger hold / QC
 fact.release={at:context.now,actor:'业务员',note:'已放行',sampleChecks:[]};
 await mount({view:'production-board',productionId:branch.id});
 expect(queryByRole(document.body,'button',{name:'登记最终完工数量'})).toBeNull();
 expect(getByRole(document.body,'button',{name:'异常暂停'})).toBeTruthy();

 // After completion: cannot reverse final completion
 fact.completion={id:'comp-1',quantity:20,sizeQuantities:[],date:firstDue,at:context.now,actor:'业务员',evidence:'完工',fileIds:[],quantityBasis:{scope:'total',basis:'exact',note:''}} as any;
 await mount({view:'production-board',productionId:branch.id});
 expect(queryByRole(document.body,'button',{name:'撤回误登记完工'})).toBeNull();
});

describe('W67-Fix-B ProductionPage hardening', () => {
 it('does not deadlock the drawer or drop the unsaved guard when saving an invalid pct', async () => {
  await mount({view:'production-board',productionId:'production-b'});
  const drawer=getByRole(document.body,'dialog',{name:'PROD-B'});
  await fill('生产进度（%）','120');
  await click('保存进度');
  expect(drawer.textContent).toContain('请填写 0 到 100 之间的生产进度');
  expect(bridge.run).not.toHaveBeenCalled();

  const saveBtn=getByRole(drawer,'button',{name:'保存进度'}) as HTMLButtonElement;
  expect(saveBtn.disabled).toBe(false);
  expect(saveBtn.getAttribute('aria-busy')).not.toBe('true');

  // Unsaved guard remains active because release() was never called before validation failed
  await act(async()=>getByRole(drawer,'button',{name:'关闭',exact:true}).click());
  expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
  await click('继续编辑');

  // User can fix pct and save cleanly without reopening the drawer
  await fill('生产进度（%）','45');
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(expect.objectContaining({type:'production.update',payload:expect.objectContaining({id:'production-b',pct:45})}));
  expect(queryByRole(document.body,'dialog',{name:'PROD-B'})).toBeNull();
 });

 it('renders load error details and triggers refresh on retry when workspace state is unread', async () => {
  bridge.state=null;bridge.loading=false;bridge.error='服务暂时不可用';
  await mount();
  expect(host.textContent).toContain('生产资料未读取');
  expect(host.textContent).toContain('服务暂时不可用');
  await click('重试');
  expect(bridge.refresh).toHaveBeenCalledTimes(1);
 });

 it('guards productionGanttPosition against zero or negative window spans', () => {
  const day=new Date(2026,10,1,0,0,0,0);
  expect(productionGanttPosition('2026-11-01',{start:day,end:day})).toBe(0);
  expect(productionGanttPosition('2026-11-01',{start:new Date(2026,10,5),end:new Date(2026,10,1)})).toBe(0);
  expect(Number.isFinite(productionGanttPosition('invalid',{start:day,end:new Date(2026,10,2)}))).toBe(true);
 });

 it('renders at most one primary button in the production drawer for blocked and unblocked release states', async () => {
  const fact=bridge.state!.fulfillment.productionFacts.find(row=>row.productionId==='production-b')!;
  fact.release=undefined;
  // Unblocked release: release button is primary, footer save is default
  await mount({view:'production-board',productionId:'production-b'});
  let drawer=getByRole(document.body,'dialog',{name:'PROD-B'});
  let primaries=drawer.querySelectorAll('button[data-variant="primary"]');
  expect(primaries).toHaveLength(1);
  expect(primaries[0].textContent).toContain('放行开产');

  // Blocked release: save button is primary, disabled release button is default
  await act(async()=>root!.unmount());root=undefined;host.remove();
  bridge.state!.fulfillment.samples=bridge.state!.fulfillment.samples.filter(s=>s.source.kind!=='orderLine'||s.source.productionId!=='production-b');
  await mount({view:'production-board',productionId:'production-b'});
  drawer=getByRole(document.body,'dialog',{name:'PROD-B'});
  primaries=drawer.querySelectorAll('button[data-variant="primary"]');
  expect(primaries).toHaveLength(1);
  expect(primaries[0].textContent).toContain('保存进度');
 });

 it('W78-Fix-A: handles patrol blocked/awaiting_business, distinguishes 质量阻断 vs 已暂停, and disables completion with reason', async () => {
  const state = bridge.state!;
  const branch = state.productions.find(p => p.id === 'production-b')!;
  const fact = state.fulfillment.productionFacts.find(f => f.productionId === branch.id)!;
  fact.completion = undefined;
  state.fulfillment.qcReports.push({ id: 'rep-patrol', taskId: 'qc-patrol', result: 'pass', report: 'OK', opinion: 'OK', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: context.now } as any);
  state.fulfillment.qcTasks.push({ id: 'qc-patrol', code: 'QC-PATROL-1', source: { kind: 'orderLine', orderId: branch.orderId, lineId: branch.lineId, productionId: branch.id }, domain: 'garment', kind: 'patrol', factory: branch.factory, location: '车间', contact: '', due: '2026-10-15', requestedBy: 'QC', assignee: 'QC', state: 'blocked', reportIds: [], createdAt: context.now } as any);
  await mount({ view: 'production-board', productionId: branch.id });
  let drawer = getByRole(document.body, 'dialog', { name: 'PROD-B' });
  expect(drawer.textContent).toContain('巡检 QC NOK');
  expect(drawer.textContent).toContain('质量阻断');
  expect(drawer.textContent).not.toContain('已暂停');
  const completeBlocked = within(drawer).getByRole('button', { name: '登记最终完工数量' }) as HTMLButtonElement;
  expect(completeBlocked.disabled).toBe(true);
  expect(completeBlocked.title).toContain('阻断');

  await act(async () => root!.unmount()); root = undefined; host.remove();
  state.fulfillment.qcTasks.at(-1)!.state = 'awaiting_business';
  state.fulfillment.qcTasks.at(-1)!.reportIds = ['rep-patrol'];
  await mount({ view: 'production-board', productionId: branch.id });
  drawer = getByRole(document.body, 'dialog', { name: 'PROD-B' });
  expect(drawer.textContent).toContain('复验已回传 · 待业务确认继续');
  expect(drawer.textContent).toContain('质量阻断');
  const completeAwait = within(drawer).getByRole('button', { name: '登记最终完工数量' }) as HTMLButtonElement;
  expect(completeAwait.disabled).toBe(true);
  expect(completeAwait.title).toContain('复验及业务恢复');
  await click('查看报告并继续');
  expect(getByRole(document.body, 'dialog', { name: /QC-PATROL-1/ }).textContent).toContain('确认继续生产');
 });

 it('W78-Fix-A: adds title on disabled 登记实际进度 when intakeScopeChanged is true', async () => {
  const branch = bridge.state!.productions.find(p => p.id === 'production-b')!;
  const fact = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === branch.id)!;
  fact.intakes = [{ id: 'in-1', status: 'approved', scope: { factory: '旧厂', quantity: branch.qty, orderId: branch.orderId, lineId: branch.lineId }, snapshot: { startedOn: '2026-10-01', recordedBy: '甲', recordedAt: context.now, sourceName: '微信', evidence: '核对', fileIds: [] } }] as any;
  fact.observations = [{ id: 'ob-1', asOf: '2026-10-10', percent: 40, stage: 'sew', quantity: 10, sourceName: '微信', recordedBy: '甲', recordedAt: context.now, evidence: '进度', fileIds: [] }] as any;
  await mount({ view: 'production-board', productionId: branch.id });
  const btn = within(getByRole(document.body, 'dialog', { name: 'PROD-B' })).getByRole('button', { name: '登记实际进度' }) as HTMLButtonElement;
  expect(btn.disabled).toBe(true);
  expect(btn.title).toBe('生产范围已变更，请重新核对在制承接');
 });

 it('W78-Fix-R2 B1: historical blocked sample NOK neither blocks completion nor shadows active production NOK', async () => {
  const state = bridge.state!;
  const g = state.orders[0].governance!;
  for (const contract of [g.contract, g.approvedSnapshot!.contract]) {
   contract.quantityBasis = 'total';
   contract.quantityBasisNote = '按当前订单单位核对总量';
  }
  const branch = state.productions.find(p => p.id === 'production-b')!;
  const fact = state.fulfillment.productionFacts.find(f => f.productionId === branch.id)!;
  fact.completion = undefined;
  state.fulfillment.qcReports.push({ id: 'rep-pp-v1', taskId: 'qc-pp-v1', result: 'reject', report: 'NG', opinion: 'PP v1 rejected', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: context.now } as any);
  // Prepend old blocked PP v1 sample task so it appears before the active production task
  state.fulfillment.qcTasks.unshift({
   id: 'qc-pp-v1', code: 'QC-PP-V1',
   source: { kind: 'orderLine', orderId: branch.orderId, lineId: branch.lineId, productionId: branch.id },
   sampleId: 'pp-v1', domain: 'garment', kind: 'sample', factory: branch.factory, location: '现场', contact: '', due: '2026-10-05',
   requestedBy: '业务员', assignee: 'QC', state: 'blocked', reportIds: ['rep-pp-v1'], createdAt: context.now,
  } as any);

  // (a) Old blocked PP v1 sample NOK + existing passed PP v2 -> completion remains enabled and 开产状态 is 已放行
  await mount({ view: 'production-board', productionId: branch.id });
  let drawer = getByRole(document.body, 'dialog', { name: 'PROD-B' });
  expect(drawer.textContent).toContain('已放行');
  expect(drawer.textContent).not.toContain('质量阻断');
  const completeEnabled = within(drawer).getByRole('button', { name: '登记最终完工数量' }) as HTMLButtonElement;
  expect(completeEnabled.disabled).toBe(false);

  // (b) Old sample NOK + active production NOK -> shows 生产 QC NOK (never shadowed) and blocks completion
  await act(async () => root!.unmount()); root = undefined; host.remove();
  state.fulfillment.qcReports.push({ id: 'rep-prod-nok', taskId: 'qc-prod-nok', result: 'reject', report: 'NG', opinion: 'Prod NOK', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: context.now } as any);
  state.fulfillment.qcTasks.push({
   id: 'qc-prod-nok', code: 'QC-PROD-NOK',
   source: { kind: 'orderLine', orderId: branch.orderId, lineId: branch.lineId, productionId: branch.id },
   domain: 'garment', kind: 'production', factory: branch.factory, location: '车间', contact: '', due: '2026-10-16',
   requestedBy: 'QC', assignee: 'QC', state: 'blocked', reportIds: ['rep-prod-nok'], createdAt: context.now,
  } as any);
  await mount({ view: 'production-board', productionId: branch.id });
  drawer = getByRole(document.body, 'dialog', { name: 'PROD-B' });
  expect(drawer.textContent).toContain('生产 QC NOK');
  expect(drawer.textContent).not.toContain('样品 QC NOK');
  expect(drawer.textContent).toContain('质量阻断');
  const completeBlocked = within(drawer).getByRole('button', { name: '登记最终完工数量' }) as HTMLButtonElement;
  expect(completeBlocked.disabled).toBe(true);
  expect(completeBlocked.title).toContain('阻断');
 });

 describe('W83-Fix-C guards', () => {
  it('resets local UI state and ignores late save response after workspace switch', async () => {
   let resolveSave!: (v: any) => void;
   bridge.run.mockImplementationOnce(() => new Promise(resolve => { resolveSave = resolve; }));
   await mount({ view: 'production-board', productionId: 'production-b' });
   const search = host.querySelector('input[placeholder*="款式"]') as HTMLInputElement;
   expect(search).toBeTruthy();
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '乙');
    search.dispatchEvent(new Event('input', { bubbles: true }));
   });
   await fill('生产进度（%）', '55');
   const saveBtn = getByRole(document.body, 'button', { name: '保存进度' });
   await act(async () => { saveBtn.click(); });
   expect(bridge.run).toHaveBeenCalledTimes(1);

   bridge.workspace = { id: 'ws-other' };
   await act(async () => root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'production-board', productionId: 'production-b' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><ProductionPage /></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
   expect(queryByRole(document.body, 'dialog', { name: 'PROD-B' })).toBeNull();
   expect((host.querySelector('input[placeholder*="款式"]') as HTMLInputElement).value).toBe('');

   await act(async () => { resolveSave({ requestId: 'late', revision: 2, result: {} }); });
   expect(document.body.textContent).not.toContain('生产记录已保存');
  });

  it('prevents double-submit on drawer save via synchronous busyRef lock', async () => {
   let resolveSave!: (v: any) => void;
   bridge.run.mockImplementationOnce(() => new Promise(resolve => { resolveSave = resolve; }));
   await mount({ view: 'production-board', productionId: 'production-b' });
   const saveBtn = getByRole(document.body, 'button', { name: '保存进度' });
   await act(async () => { saveBtn.click(); saveBtn.click(); });
   expect(bridge.run).toHaveBeenCalledTimes(1);
   await act(async () => { resolveSave({ requestId: 'ok', revision: 1, result: {} }); });
  });

  it('waits for fresh task prop after QC confirm instead of forging an empty actor/at baseline', async () => {
   const state = bridge.state!, f = state.fulfillment, branch = state.productions[1];
   f.productionFacts.find(row => row.productionId === branch.id)!.release = undefined;
   const task = f.qcTasks.find(t => t.source.kind === 'orderLine' && t.source.productionId === branch.id)!;
   delete task.businessConfirmation;
   delete task.businessContinued;
   bridge.run.mockImplementationOnce(async () => ({ requestId: 'confirm-only', revision: 1, result: {} }));
   await mount({ view: 'production-board', productionId: branch.id });
   const gate = document.querySelector('[data-release-gate]') as HTMLElement;
   await act(async () => within(gate).getByRole('button', { name: '查看报告并确认', exact: true }).click());
   const dialog = getByRole(document.body, 'dialog', { name: `${task.code} · QC 报告与处理` });
   const confirmNote = getByRole(dialog, 'textbox', { name: '客户确认依据' }) as HTMLTextAreaElement;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(confirmNote, '邮件确认');
    confirmNote.dispatchEvent(new Event('input', { bubbles: true }));
   });
   const confirmBtn = getByRole(dialog, 'button', { name: '记录客户确认', exact: true }) as HTMLButtonElement;
   await act(async () => { confirmBtn.click(); });
   expect(dialog.textContent).toContain('正在等待最新确认记录刷新');
   expect(confirmBtn.disabled).toBe(true);
   await act(async () => { confirmBtn.click(); });
   expect(bridge.run).toHaveBeenCalledTimes(1);
  });

  it('fails closed when workspaceId is missing in QC review dialog (prevents undefined === undefined)', async () => {
   bridge.workspace = null;
   const state = bridge.state!, f = state.fulfillment, branch = state.productions[1];
   f.productionFacts.find(row => row.productionId === branch.id)!.release = undefined;
   const task = f.qcTasks.find(t => t.source.kind === 'orderLine' && t.source.productionId === branch.id)!;
   delete task.businessConfirmation;
   delete task.businessContinued;
   await mount({ view: 'production-board', productionId: branch.id });
   const gate = document.querySelector('[data-release-gate]') as HTMLElement;
   await act(async () => within(gate).getByRole('button', { name: '查看报告并确认', exact: true }).click());
   const dialog = getByRole(document.body, 'dialog', { name: `${task.code} · QC 报告与处理` });
   const confirmNote = getByRole(dialog, 'textbox', { name: '客户确认依据' }) as HTMLTextAreaElement;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(confirmNote, '邮件确认');
    confirmNote.dispatchEvent(new Event('input', { bubbles: true }));
   });
   await act(async () => getByRole(dialog, 'button', { name: '记录客户确认', exact: true }).click());
   expect(bridge.run).not.toHaveBeenCalled();
   expect(dialog.textContent).toContain('QC资料已更新，请重新打开后核对');
  });

  it('B1: never contaminates unheld record B draft when switching from held record A', async () => {
   const state = bridge.state!;
   const branchA = state.productions[0];
   const branchB = state.productions[1];
   branchA.pct = 12; branchA.risk = '旧暂停风险';
   branchB.pct = 45; branchB.risk = 'B自身风险';
   const factA = state.fulfillment.productionFacts.find(row => row.productionId === branchA.id)!;
   factA.hold = { at: context.now, actor: '业务员', category: 'quality', reason: '暂停核验' };

   await mount({ view: 'production-board', productionId: branchA.id });
   const noteA = getByLabelText(document.body, '跟进记录') as HTMLTextAreaElement;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(noteA, 'A的草稿跟进');
    noteA.dispatchEvent(new Event('input', { bubbles: true }));
   });

   await act(async () => root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'production-board', productionId: branchB.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><ProductionPage /></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
   expect((getByRole(document.body, 'spinbutton', { name: '生产进度（%）' }) as HTMLInputElement).value).toBe('45');
   expect((getByRole(document.body, 'textbox', { name: '风险' }) as HTMLInputElement).value).toBe('B自身风险');
   expect((getByLabelText(document.body, '跟进记录') as HTMLTextAreaElement).value).toBe('');
  });

  it('SF1: exits pendingConfirm and reports conflict when a concurrent QC update mismatches submitted confirm', async () => {
   const state = bridge.state!, f = state.fulfillment, branch = state.productions[1];
   f.productionFacts.find(row => row.productionId === branch.id)!.release = undefined;
   const task = f.qcTasks.find(t => t.source.kind === 'orderLine' && t.source.productionId === branch.id)!;
   delete task.businessConfirmation;
   delete task.businessContinued;
   bridge.run.mockImplementationOnce(async () => ({ requestId: 'confirm-only', revision: 1, result: {} }));
   await mount({ view: 'production-board', productionId: branch.id });
   const gate = document.querySelector('[data-release-gate]') as HTMLElement;
   await act(async () => within(gate).getByRole('button', { name: '查看报告并确认', exact: true }).click());
   const dialog = getByRole(document.body, 'dialog', { name: `${task.code} · QC 报告与处理` });
   const confirmNote = getByRole(dialog, 'textbox', { name: '客户确认依据' }) as HTMLTextAreaElement;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(confirmNote, '邮件确认');
    confirmNote.dispatchEvent(new Event('input', { bubbles: true }));
   });
   await act(async () => getByRole(dialog, 'button', { name: '记录客户确认', exact: true }).click());
   expect(dialog.textContent).toContain('正在等待最新确认记录刷新');

   // Simulate a concurrent rewrite with a DIFFERENT confirmation note (new task object, matching immutable state)
   const idx = state.fulfillment.qcTasks.findIndex(t => t.id === task.id);
   state.fulfillment.qcTasks = state.fulfillment.qcTasks.map((t, i) => i === idx ? { ...t, businessConfirmation: { result: 'approved', note: '他人并发改写', reportId: task.reportIds[0], actor: '同事', at: '2026-12-19T12:00:00Z' } } : t);
   bridge.state = { ...state, fulfillment: { ...state.fulfillment } };
   await act(async () => root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'production-board', productionId: branch.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><ProductionPage /></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
   expect(dialog.textContent).not.toContain('正在等待最新确认记录刷新');
   expect(dialog.textContent).toContain('QC资料已更新，请重新打开后核对');

   // Attempting to continue must fail closed against stale baseline (must not send command)
   const continueNote = getByRole(dialog, 'textbox', { name: '业务处理与恢复依据' }) as HTMLTextAreaElement;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(continueNote, '尝试继续');
    continueNote.dispatchEvent(new Event('input', { bubbles: true }));
   });
   await act(async () => getByRole(dialog, 'button', { name: '业务确认继续', exact: true }).click());
   expect(bridge.run).toHaveBeenCalledTimes(1);
  });

  it('SF4: preserves initial deep-link when workspace cold-hydrates from null to real id for same user', async () => {
   bridge.workspace = null;
   await mount({ view: 'production-board', productionId: 'production-b' });
   expect(getByRole(document.body, 'dialog', { name: 'PROD-B' })).toBeTruthy();

   bridge.workspace = { id: 'ws-hydrated' };
   await act(async () => root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'production-board', productionId: 'production-b' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><ProductionPage /></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
   expect(getByRole(document.body, 'dialog', { name: 'PROD-B' })).toBeTruthy();
  });

  it('W105: paginates Gantt and offline-intake production tables at 20 rows, resets 3->1/2 on filter 42->22, and clamps 22->20->21 to 1/2', async () => {
   const s = bridge.state!;
   const baseProd = s.productions[0];
   const makeProd = (i: number, prefix: string) => ({
    ...baseProd,
    id: `prod-w105-${prefix}-${i}`,
    code: `PR-${prefix}-${String(i).padStart(3, '0')}`,
    name: `${prefix}分支-${String(i).padStart(3, '0')}`,
    factory: `${prefix}厂`,
    startDate: '2026-10-01',
    due: '2026-12-20',
    pct: 20,
    col: 'sew' as const,
   });
   const grp = Array.from({ length: 22 }, (_, i) => makeProd(i + 1, 'GRP'));
   const oth = Array.from({ length: 20 }, (_, i) => makeProd(i + 1, 'OTH'));
   const allProds = [...grp, ...oth];
   const makeOfflineFact = (p: typeof baseProd) => ({
    productionId: p.id,
    sizes: [{ size: 'M', quantity: p.qty }],
    revision: 1,
    intakes: [{
     id: `intake-${p.id}`,
     status: 'pending' as const,
     requesterId: 'sales',
     reviewerIds: ['reviewer'],
     submittedAt: '2026-10-10T00:00:00Z',
     snapshot: { id: `obs-${p.id}`, asOf: '2026-10-10', stage: null, percent: 30, quantity: null, sourceName: '工厂', evidence: '已开产', fileIds: [], recordedAt: '2026-10-10T00:00:00Z', recordedBy: '业务员', recordedById: 'sales' },
     scope: { orderId: p.orderId, lineId: p.lineId, factory: p.factory, quantity: p.qty, unit: '件' },
    }],
   });
   bridge.state = {
    ...s,
    productions: allProds,
    fulfillment: { ...s.fulfillment, productionFacts: allProds.map(makeOfflineFact) },
   };
   await mount();

   // Offline-intake table (default board view)
   const offlineTable = () => getByRole(host, 'table', { name: '线下在制生产' });
   expect(getAllByRole(offlineTable(), 'row').slice(1)).toHaveLength(20);
   expect(offlineTable().textContent).toContain('1 / 3');
   await act(async () => getByRole(offlineTable(), 'button', { name: '下一页' }).click());
   await act(async () => getByRole(offlineTable(), 'button', { name: '下一页' }).click());
   expect(getAllByRole(offlineTable(), 'row').slice(1)).toHaveLength(2);
   expect(offlineTable().textContent).toContain('3 / 3');

   // Filter search to GRP (42 -> 22): must reset to 1/2
   const search = host.querySelector<HTMLInputElement>('input[placeholder*="生产单"]')!;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'PR-GRP-');
    search.dispatchEvent(new Event('input', { bubbles: true }));
   });
   expect(getAllByRole(offlineTable(), 'row').slice(1)).toHaveLength(20);
   expect(offlineTable().textContent).toContain('1 / 2');

   // Without changing filter: go to 2/2, shrink 22 -> 20 (clamps to 1), grow back to 21 (stays on 1/2)
   await act(async () => getByRole(offlineTable(), 'button', { name: '下一页' }).click());
   expect(offlineTable().textContent).toContain('2 / 2');
   const shrunk = [...grp.slice(0, 20), ...oth];
   bridge.state = { ...bridge.state!, productions: shrunk, fulfillment: { ...bridge.state!.fulfillment, productionFacts: shrunk.map(makeOfflineFact) } };
   await act(async () => root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'production-board' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><ProductionPage /></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
   expect(queryByRole(offlineTable(), 'button', { name: '下一页' })).toBeNull();
   const grown = [...grp.slice(0, 21), ...oth];
   bridge.state = { ...bridge.state!, productions: grown, fulfillment: { ...bridge.state!.fulfillment, productionFacts: grown.map(makeOfflineFact) } };
   await act(async () => root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'production-board' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><ProductionPage /></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
   expect(getAllByRole(offlineTable(), 'row').slice(1)).toHaveLength(20);
   expect(offlineTable().textContent).toContain('1 / 2');

   // Flip to 2/2 BEFORE switching to Gantt view, then verify Gantt keeps its own 1/2 page and offline retains 2/2
   await act(async () => getByRole(offlineTable(), 'button', { name: '下一页' }).click());
   expect(offlineTable().textContent).toContain('2 / 2');
   await click('甘特图');
   const ganttTable = () => getByRole(host, 'table', { name: '生产甘特图' });
   expect(getAllByRole(ganttTable(), 'row').slice(1)).toHaveLength(20);
   expect(ganttTable().textContent).toContain('1 / 2');
   await click('看板');
   expect(getAllByRole(offlineTable(), 'row').slice(1)).toHaveLength(1);
   expect(offlineTable().textContent).toContain('2 / 2');
  });
 });

 it('W118 R2: keeps openReverseComplete 4-slot EN translation zero-CJK, uses ASCII parens in openComplete, and translates QC banners & 个 unit', async () => {
  await act(async () => {
   setInterfaceLanguage('en-US');
   await ensureEnglishCatalogue();
  });
  try {
   const s = bridge.state!;
   s.orders[0].type = 'garment';
   s.orderLines[1].unit = '个';
   const g = s.orders[0].governance!;
   for (const contract of [g.contract, g.approvedSnapshot!.contract]) {
    contract.quantityBasis = 'total';
    contract.quantityBasisNote = 'count';
   }
   const branch = s.productions[1];
   const fact = s.fulfillment.productionFacts.find(row => row.productionId === branch.id)!;

   // openComplete uses half-width parens in en-US and maps 个 -> pcs
   fact.completion = undefined;
   await mount({ view: 'production-board', productionId: branch.id });
   await click('Register final completed quantity');
   expect(getByRole(document.body, 'spinbutton', { name: 'Final Actual Completion Quantity (pcs)', exact: true })).toBeTruthy();

   // openReverseComplete retains 4-slot EN translation with zero CJK
   fact.completion = { quantity: 12, date: '2026-09-20', evidence: 'ok', actor: 'Tester', at: '2026-09-20T08:00:00Z' } as any;
   await mount({ view: 'production-board', productionId: branch.id });
   await click('Withdraw erroneous completion');
   const revDialog = getByRole(document.body, 'dialog', { name: 'Withdraw erroneous completion' });
   expect(revDialog.textContent).toContain('Original completed qty 12 pcs (2026-09-20). The original record remains in the reversal log.');
   expect(revDialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);

   // QC banners zero-leading-space fix
   const baseTask = {
    id: 'qc-w118', code: 'QC-W118', domain: 'garment' as const, kind: 'production' as const,
    source: { kind: 'orderLine' as const, orderId: branch.orderId, lineId: branch.lineId, productionId: branch.id },
    location: 'Factory', due: '2026-09-25', reportIds: ['qcr-w118'], createdAt: '2026-09-20T08:00:00Z',
   };
   const makeReport = (result: 'reject' | 'conditional') => ({
    id: 'qcr-w118', taskId: 'qc-w118', report: 'R-W118', result, reviewer: 'QC', reviewedAt: '2026-09-20T08:00:00Z', opinion: 'note', fileIds: [],
   });

   // 1. NOK banner + KeyValue status values ('质量阻断' / '已完工' / '待确认')
   fact.customerAcceptance = undefined;
   s.fulfillment.qcTasks = [{ ...baseTask, state: 'blocked' } as any];
   s.fulfillment.qcReports = [makeReport('reject') as any];
   await mount({ view: 'production-board', productionId: branch.id });
   expect(document.body.textContent).toContain('QC-W118 · Awaiting re-inspection and business confirmation');
   const kvText = [...document.querySelectorAll('.mist-kv dd')].map(el => el.textContent?.trim());
   expect(kvText).toContain('Quality block');
   expect(kvText).toContain('Completed');
   expect(kvText).toContain('Awaiting confirmation');

   // 2. awaitingBusiness (distinct from conditionalQc)
   s.fulfillment.qcTasks = [
    { ...baseTask, id: 'qc-cond-first', code: 'QC-COND', state: 'reported', reportIds: ['qcr-cond'], businessContinued: { actor: 'Sales', at: '2026-09-20T09:00:00Z', note: 'ok', reportId: 'qcr-cond' } } as any,
    { ...baseTask, state: 'awaiting_business' } as any,
   ];
   s.fulfillment.qcReports = [
    { ...makeReport('conditional'), id: 'qcr-cond', taskId: 'qc-cond-first' } as any,
    makeReport('reject') as any,
   ];
   await mount({ view: 'production-board', productionId: branch.id });
   expect(document.body.textContent).toContain('QC-W118 · Awaiting business confirmation to resume');

   // 3. awaitingBusiness + conditionalQc
   s.fulfillment.qcTasks = [{ ...baseTask, state: 'awaiting_business' } as any];
   s.fulfillment.qcReports = [makeReport('conditional') as any];
   await mount({ view: 'production-board', productionId: branch.id });
   expect(document.body.textContent).toContain('QC-W118 · QC conditional');

   // 4. conditionalQc handled by business
   s.fulfillment.qcTasks = [{ ...baseTask, state: 'reported', businessContinued: { actor: 'Sales', at: '2026-09-20T09:00:00Z', note: 'ok', reportId: 'qcr-w118' } } as any];
   s.fulfillment.qcReports = [makeReport('conditional') as any];
   await mount({ view: 'production-board', productionId: branch.id });
   expect(document.body.textContent).toContain('QC-W118 · Handled by business');
  } finally {
   await act(async () => {
    setInterfaceLanguage('zh-CN');
   });
   localStorage.removeItem('bambook.device.locale');
  }
 });

 it('W120: translates offline intake status, pending placeholders, and unregistered sizes in en-US', async () => {
  await act(async () => {
   setInterfaceLanguage('en-US');
   await ensureEnglishCatalogue();
  });
  try {
   const s = bridge.state!;
   s.orders[0].type = 'garment';
   const branch = s.productions[1];
   const fact = s.fulfillment.productionFacts.find(row => row.productionId === branch.id)!;
   fact.release = undefined;
   fact.completion = undefined;
   fact.sizes = [];
   const obs = {
    id: 'obs-w120', asOf: '2026-09-10', sourceName: 'Factory phone call', evidence: 'Checked floor',
    fileIds: [], stage: null, percent: null, quantity: null,
    recordedAt: '2026-09-10T08:00:00Z', recordedBy: 'Sales', recordedById: 'sales',
   };
   fact.observations = [obs];
   const cases: Array<{ status: 'pending' | 'approved' | 'rejected'; expected: string }> = [
    { status: 'pending', expected: 'Awaiting confirmation' },
    { status: 'approved', expected: 'Confirmed' },
    { status: 'rejected', expected: 'Returned' },
   ];
   for (const { status, expected } of cases) {
    fact.intakes = [{
     id: `intake-w120-${status}`, status, requesterId: 'sales', reviewerIds: ['reviewer'],
     submittedAt: '2026-09-10T08:00:00Z', snapshot: obs,
     scope: { orderId: branch.orderId, lineId: branch.lineId, factory: branch.factory, quantity: branch.qty, unit: '件' },
    }];
    await mount({ view: 'production-board', productionId: branch.id });
    const kvValues = [...document.querySelectorAll('.mist-kv dd')].map(el => el.textContent?.trim());
    expect(kvValues).toContain('In production');
    expect(kvValues).toContain(expected);
    expect(kvValues).toContain('Pending review');
    expect(kvValues).toContain('Progress pending');
    expect(kvValues).toContain('Not registered');
    expect(kvValues).not.toContain('已开产');
    expect(kvValues).not.toContain('待确认');
    expect(kvValues).not.toContain('已确认');
    expect(kvValues).not.toContain('已退回');
    expect(kvValues).not.toContain('待核');
    expect(kvValues).not.toContain('进度待核');
    expect(kvValues).not.toContain('未登记');
   }
  } finally {
   await act(async () => {
    setInterfaceLanguage('zh-CN');
   });
   localStorage.removeItem('bambook.device.locale');
  }
 });

 it('W138-Pack-C: captures open-time expectedRevision for drawer update, kanban move, and all operation dialogs including revision 0', async () => {
  const fillArea = async (dialog: HTMLElement, label: string, value: string) => {
   const area = getByRole(dialog, 'textbox', { name: label }) as HTMLTextAreaElement;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
    area.dispatchEvent(new Event('input', { bubbles: true }));
   });
  };
  const fillInput = async (dialog: HTMLElement, label: string, value: string) => {
   const input = getByLabelText(dialog, label) as HTMLInputElement;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
   });
  };
  const dragEvent = (node: HTMLElement, type: string) => {
   const e = new Event(type, { bubbles: true, cancelable: true });
   node.dispatchEvent(e);
  };
  const rerenderWithRev = async (rev: number, route: Route = { view: 'production-board', productionId: 'production-b' }) => {
   bridge.workspace = { id: 'ws-test', revision: rev };
   await act(async () => {
    root!.render(
     <React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><ProductionPage /></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>,
    );
   });
  };
  const setQuantityBasisTotal = () => {
   const g = bridge.state!.orders[0].governance!;
   for (const contract of [g.contract, g.approvedSnapshot!.contract]) {
    contract.quantityBasis = 'total';
    contract.quantityBasisNote = '按总量核对';
   }
  };
  bridge.run.mockResolvedValue({ requestId: 'ok', revision: 1, result: {} });

  // 1) Drawer production.update captures open-time rev 4 (and ignores background bump to 7)
  bridge.workspace = { id: 'ws-test', revision: 4 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await rerenderWithRev(7);
  await fill('生产进度（%）', '30');
  bridge.run.mockClear();
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.update', payload: expect.objectContaining({ id: 'production-b', pct: 30 }) }),
   { expectedRevision: 4 },
  );

  // 1b) Drawer production.update expectedRevision === 0 boundary
  bridge.workspace = { id: 'ws-test', revision: 0 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await rerenderWithRev(3);
  await fill('生产进度（%）', '10');
  bridge.run.mockClear();
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.update', payload: expect.objectContaining({ id: 'production-b', pct: 10 }) }),
   { expectedRevision: 0 },
  );

  // 2) Kanban production.move captures drag-open rev 5 (and ignores background bump to 8)
  bridge.workspace = { id: 'ws-test', revision: 5 };
  await mount({ view: 'production-board' });
  await range('全部');
  const card = getByRole(host, 'button', { name: /未来分支乙/ });
  const targetCol = host.querySelectorAll<HTMLElement>('.mist-kb-col')[1];
  act(() => { dragEvent(card, 'dragstart'); dragEvent(targetCol, 'dragover'); dragEvent(targetCol, 'drop'); });
  const moveDialog = getByRole(document.body, 'dialog', { name: /PROD-B 移至/ });
  await rerenderWithRev(8, { view: 'production-board' });
  bridge.run.mockClear();
  await act(async () => getByRole(moveDialog, 'button', { name: '确认移动' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.move', payload: expect.objectContaining({ id: 'production-b' }) }),
   { expectedRevision: 5 },
  );

  // 3) Unreleased branch: plan (rev 0 boundary) & release (rev 6 -> 9)
  const fact = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-b')!;
  const savedRelease = fact.release;
  fact.release = undefined;
  bridge.workspace = { id: 'ws-test', revision: 0 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('登记生产尺码');
  const planDialog = getByRole(document.body, 'dialog', { name: '登记生产分支尺码' });
  await rerenderWithRev(2);
  bridge.run.mockClear();
  await act(async () => getByRole(planDialog, 'button', { name: '保存' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.production.plan', payload: expect.objectContaining({ productionId: 'production-b' }) }),
   { expectedRevision: 0 },
  );

  bridge.workspace = { id: 'ws-test', revision: 6 };
  await rerenderWithRev(6);
  const gate = document.querySelector('[data-release-gate]') as HTMLElement;
  await act(async () => within(gate).getByRole('button', { name: '放行开产' }).click());
  const releaseDialog = getByRole(document.body, 'dialog', { name: '放行开产' });
  await fillArea(releaseDialog, '放行依据', '样衣确认');
  await rerenderWithRev(9);
  bridge.run.mockClear();
  await act(async () => getByRole(releaseDialog, 'button', { name: '保存' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.production.release', payload: { productionId: 'production-b', note: '样衣确认' } }),
   { expectedRevision: 6 },
  );

  // 4) Released branch: delay (rev 10 -> 12), hold (rev 11 -> 13), resume (rev 12 -> 14), complete (rev 13 -> 15)
  fact.release = savedRelease;
  setQuantityBasisTotal();
  bridge.workspace = { id: 'ws-test', revision: 10 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('登记延期');
  const delayDialog = getByRole(document.body, 'dialog', { name: '登记延期' });
  const nextDue = `${Number(lastDue.slice(0, 4))}-08-10`;
  await fillInput(delayDialog, '新交期', nextDue);
  await fillArea(delayDialog, '延期原因', '面料复染');
  await rerenderWithRev(12);
  bridge.run.mockClear();
  await act(async () => getByRole(delayDialog, 'button', { name: '保存延期' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.update', payload: expect.objectContaining({ id: 'production-b', due: nextDue }) }),
   { expectedRevision: 10 },
  );

  bridge.workspace = { id: 'ws-test', revision: 11 };
  await rerenderWithRev(11);
  await click('异常暂停');
  const holdDialog = getByRole(document.body, 'dialog', { name: '异常暂停生产' });
  await fillArea(holdDialog, '暂停原因', '色差待复染');
  await rerenderWithRev(13);
  bridge.run.mockClear();
  await act(async () => getByRole(holdDialog, 'button', { name: '确认暂停' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.production.hold', payload: { productionId: 'production-b', category: 'quality', reason: '色差待复染' } }),
   { expectedRevision: 11 },
  );

  fact.hold = { at: context.now, actor: '业务员', category: 'quality', reason: '色差待复染' };
  bridge.workspace = { id: 'ws-test', revision: 12 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('恢复生产');
  const resumeDialog = getByRole(document.body, 'dialog', { name: '恢复生产' });
  await fillArea(resumeDialog, '恢复依据', '复染通过');
  await rerenderWithRev(14);
  bridge.run.mockClear();
  await act(async () => getByRole(resumeDialog, 'button', { name: '恢复生产' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.production.resume', payload: { productionId: 'production-b', note: '复染通过' } }),
   { expectedRevision: 12 },
  );

  fact.hold = undefined;
  bridge.workspace = { id: 'ws-test', revision: 13 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('登记最终完工数量');
  const completeDialog = getByRole(document.body, 'dialog', { name: '登记最终实际完工' });
  await fillInput(completeDialog, '最终实际完工数量（件）', '18');
  await fillArea(completeDialog, '最终点数及完工依据', '点数 18 件');
  await rerenderWithRev(15);
  bridge.run.mockClear();
  await act(async () => getByRole(completeDialog, 'button', { name: '保存' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.production.complete', payload: expect.objectContaining({ productionId: 'production-b', quantity: 18 }) }),
   { expectedRevision: 13 },
  );

  // 5) Completed branch with quantity diff: acceptCompletion (rev 14 -> 16) & complete.reverse (rev 15 -> 17)
  fact.completion = { quantity: 18, sizeQuantities: [], date: '2026-10-10', evidence: '点数 18 件', fileIds: [], actor: '业务员', at: context.now };
  bridge.workspace = { id: 'ws-test', revision: 14 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('客户接受数量差异');
  const acceptDialog = getByRole(document.body, 'dialog', { name: '登记客户接受数量差异' });
  await fillArea(acceptDialog, '客户明确接受最终数量的依据', '客户邮件同意');
  await rerenderWithRev(16);
  bridge.run.mockClear();
  await act(async () => getByRole(acceptDialog, 'button', { name: '保存' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.production.acceptCompletion', payload: { productionId: 'production-b', note: '客户邮件同意' } }),
   { expectedRevision: 14 },
  );

  bridge.workspace = { id: 'ws-test', revision: 15 };
  await rerenderWithRev(15);
  await click('撤回误登记完工');
  const reverseDialog = getByRole(document.body, 'dialog', { name: '撤回误登记完工' });
  await fillArea(reverseDialog, '撤回原因', '点数录入有误');
  await rerenderWithRev(17);
  bridge.run.mockClear();
  await act(async () => getByRole(reverseDialog, 'button', { name: '确认撤回' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.production.complete.reverse', payload: { productionId: 'production-b', reason: '点数录入有误' } }),
   { expectedRevision: 15 },
  );
 });

 it('W156 B3.8: uploads optional evidence files in AcceptCompletionDialog, locks actions while uploading, and submits fileIds', async () => {
  const fact = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-b')!;
  fact.completion = { id: 'comp-b', quantity: 18, sizeQuantities: [], date: '2026-10-10', evidence: '点数 18 件', fileIds: [], actor: '业务员', at: context.now };
  bridge.workspace = { id: 'ws-test', revision: 20 };

  let resolveUpload!: (file: { id: string; name: string }) => void;
  bridge.uploadFile.mockImplementationOnce(() => new Promise(resolve => { resolveUpload = resolve; }));

  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('客户接受数量差异');
  const dialog = getByRole(document.body, 'dialog', { name: '登记客户接受数量差异' });
  const area = getByRole(dialog, 'textbox', { name: '客户明确接受最终数量的依据' }) as HTMLTextAreaElement;
  await act(async () => {
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '客户邮件确认接受 18 件');
   area.dispatchEvent(new Event('input', { bubbles: true }));
  });

  const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement;
  expect(fileInput).toBeTruthy();
  const file = new File(['ok'], 'customer-confirm.pdf', { type: 'application/pdf' });
  await act(async () => {
   Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
   fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  });

  // While uploading: Save and Cancel are disabled
  expect((getByRole(dialog, 'button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
  expect((getByRole(dialog, 'button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true);

  await act(async () => {
   bridge.state!.files.push({ id: 'accept-file-1', name: 'customer-confirm.pdf', mimeType: 'application/pdf', size: 2, storageKey: 'k/accept-file-1', createdAt: context.now });
   resolveUpload({ id: 'accept-file-1', name: 'customer-confirm.pdf' });
   await Promise.resolve();
  });

  expect((getByRole(dialog, 'button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false);
  bridge.run.mockClear();
  await act(async () => { getByRole(dialog, 'button', { name: '保存' }).click(); });
  expect(bridge.run).toHaveBeenCalledWith(
   { type: 'fulfillment.production.acceptCompletion', payload: { productionId: 'production-b', note: '客户邮件确认接受 18 件', fileIds: ['accept-file-1'] } },
   { expectedRevision: 20 },
  );
  expect(bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-b')?.customerAcceptance?.fileIds).toEqual(['accept-file-1']);
 });

 it('W156 B3.8 red-team: keeps unsaved guard active while busy and on failure, and releases only after success', async () => {
  const fact = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-b')!;
  fact.completion = { id: 'comp-b', quantity: 18, sizeQuantities: [], date: '2026-10-10', evidence: '点数 18 件', fileIds: [], actor: '业务员', at: context.now };
  const fireBeforeUnload = () => {
   const ev = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
   window.dispatchEvent(ev);
   return ev.defaultPrevented;
  };

  let rejectFirst!: (err: Error) => void;
  let resolveSecond!: (res: unknown) => void;
  bridge.run
   .mockImplementationOnce(() => new Promise((_res, rej) => { rejectFirst = rej; }))
   .mockImplementationOnce(() => new Promise(res => { resolveSecond = res; }));

  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('客户接受数量差异');
  const dialog = getByRole(document.body, 'dialog', { name: '登记客户接受数量差异' });
  const area = getByRole(dialog, 'textbox', { name: '客户明确接受最终数量的依据' }) as HTMLTextAreaElement;
  await act(async () => {
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '客户接受差异依据');
   area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(fireBeforeUnload()).toBe(true);

  // Start submit -> busy: guard MUST stay active (not prematurely released)
  await act(async () => { getByRole(dialog, 'button', { name: '保存' }).click(); });
  expect((getByRole(dialog, 'button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true);
  expect(fireBeforeUnload()).toBe(true);

  // Failure -> note & dirty guard stay active
  await act(async () => { rejectFirst(new Error('服务繁忙')); await Promise.resolve(); });
  expect(dialog.textContent).toContain('服务繁忙');
  expect(area.value).toBe('客户接受差异依据');
  expect(fireBeforeUnload()).toBe(true);

  // Retry & succeed -> dialog closes and guard is released
  await act(async () => { getByRole(dialog, 'button', { name: '保存' }).click(); });
  expect(fireBeforeUnload()).toBe(true);
  await act(async () => { resolveSecond({ requestId: 'ok', revision: 2, result: { id: 'production-b' } }); await Promise.resolve(); });
  expect(queryByRole(document.body, 'dialog', { name: '登记客户接受数量差异' })).toBeNull();
  expect(fireBeforeUnload()).toBe(false);
 });

 it('W156 B3.8 red-team: isolates AcceptCompletionDialog across sessionKey and productionId switches so stale settlements cannot clobber', async () => {
  const factA = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-a')!;
  const factB = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-b')!;
  factA.completion = { id: 'comp-a', quantity: 9, sizeQuantities: [], date: '2026-10-10', evidence: '点数 9 件', fileIds: [], actor: '业务员', at: context.now };
  factB.completion = { id: 'comp-b', quantity: 18, sizeQuantities: [], date: '2026-10-10', evidence: '点数 18 件', fileIds: [], actor: '业务员', at: context.now };
  const rerender = async (route: Route) => {
   await act(async () => root!.render(<React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><ProductionPage /></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>));
  };

  let resolveStaleSession!: (res: unknown) => void;
  let rejectStaleBranch!: (err: Error) => void;
  bridge.run
   .mockImplementationOnce(() => new Promise(res => { resolveStaleSession = res; }))
   .mockImplementationOnce(() => new Promise((_res, rej) => { rejectStaleBranch = rej; }));

  // 1) sessionKey switch while submit in flight
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('客户接受数量差异');
  const dialog1 = getByRole(document.body, 'dialog', { name: '登记客户接受数量差异' });
  const area1 = getByRole(dialog1, 'textbox', { name: '客户明确接受最终数量的依据' }) as HTMLTextAreaElement;
  await act(async () => {
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area1, '旧会话草稿');
   area1.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { getByRole(dialog1, 'button', { name: '保存' }).click(); });

  bridge.sessionKey = 'sess-2';
  await rerender({ view: 'production-board', productionId: 'production-b' });
  expect(queryByRole(document.body, 'dialog', { name: '登记客户接受数量差异' })).toBeNull();

  // Reopen in sess-2 by clicking the branch card (scope reset cleared selectedId as expected)
  await act(async () => getByRole(host, 'button', { name: /未来分支乙/ }).click());
  await click('客户接受数量差异');
  const dialog2 = getByRole(document.body, 'dialog', { name: '登记客户接受数量差异' });
  const area2 = getByRole(dialog2, 'textbox', { name: '客户明确接受最终数量的依据' }) as HTMLTextAreaElement;
  await act(async () => {
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area2, '新会话依据');
   area2.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { resolveStaleSession({ requestId: 'stale', revision: 9, result: { id: 'production-b' } }); await Promise.resolve(); });
  expect(getByRole(document.body, 'dialog', { name: '登记客户接受数量差异' })).toBeTruthy();
  expect(area2.value).toBe('新会话依据');

  // 2) productionId switch while submit in flight
  await act(async () => { getByRole(dialog2, 'button', { name: '保存' }).click(); });
  await rerender({ view: 'production-board', productionId: 'production-a' });
  expect(queryByRole(document.body, 'dialog', { name: '登记客户接受数量差异' })).toBeNull();
  await click('客户接受数量差异');
  const dialogA = getByRole(document.body, 'dialog', { name: '登记客户接受数量差异' });
  const areaA = getByRole(dialogA, 'textbox', { name: '客户明确接受最终数量的依据' }) as HTMLTextAreaElement;
  await act(async () => {
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(areaA, '分支A独立依据');
   areaA.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { rejectStaleBranch(new Error('旧分支报错')); await Promise.resolve(); });
  expect(getByRole(document.body, 'dialog', { name: '登记客户接受数量差异' })).toBeTruthy();
  expect(areaA.value).toBe('分支A独立依据');
  expect(dialogA.textContent).not.toContain('旧分支报错');
 });

 it('W156 B3.8 red-team: translates empty note validation error in en-US locale', async () => {
  const fact = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-b')!;
  fact.completion = { id: 'comp-b', quantity: 18, sizeQuantities: [], date: '2026-10-10', evidence: '点数 18 件', fileIds: [], actor: '业务员', at: context.now };
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
   await mount({ view: 'production-board', productionId: 'production-b' });
   await click('Customer accepted quantity differences');
   const dialog = getByRole(document.body, 'dialog', { name: 'Record customer accepted quantity differences' });
   await act(async () => { getByRole(dialog, 'button', { name: 'Save' }).click(); });
   expect(dialog.textContent).toContain('Please enter basis of customer confirmation');
   expect(dialog.textContent).not.toContain('请填写客户确认依据');
  } finally {
   setInterfaceLanguage('zh-CN');
  }
 });

 it('W138-Pack-C R2: rebases clean drawer after own child ops, keeps dirty drawer un-rebased, clears missing-rev baseline, and locks openQuickSample', async () => {
  const fillArea = async (dialog: HTMLElement, label: string, value: string) => {
   const area = getByRole(dialog, 'textbox', { name: label }) as HTMLTextAreaElement;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
    area.dispatchEvent(new Event('input', { bubbles: true }));
   });
  };
  const fillInput = async (dialog: HTMLElement, label: string, value: string) => {
   const input = getByLabelText(dialog, label) as HTMLInputElement;
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
   });
  };
  const rerenderWithRev = async (rev: number, route: Route = { view: 'production-board', productionId: 'production-b' }) => {
   bridge.workspace = { id: 'ws-test', revision: rev };
   await act(async () => {
    root!.render(
     <React.StrictMode><MistRoot><ToastProvider><Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><ProductionPage /></Nav.Provider></ToastProvider></MistRoot></React.StrictMode>,
    );
   });
  };
  const runAndAdvance = (nextRev: number) =>
   bridge.run.mockImplementationOnce(async (command: MistCommand) => {
    const result = applyMistCommand(bridge.state!, command, context);
    bridge.state = result.state;
    bridge.workspace = { id: 'ws-test', revision: nextRev };
    return { requestId: `r-${nextRev}`, revision: nextRev, result: result.result };
   });

  // 1) Clean drawer: release (10 -> 11) -> immediate save sends rev 11 and keeps release risk
  const branch = bridge.state!.productions.find(p => p.id === 'production-b')!;
  const fact = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-b')!;
  const savedRelease = fact.release;
  fact.release = undefined;
  branch.risk = '旧风险说明';
  bridge.workspace = { id: 'ws-test', revision: 10 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  const gate = document.querySelector('[data-release-gate]') as HTMLElement;
  await act(async () => within(gate).getByRole('button', { name: '放行开产' }).click());
  const releaseDialog = getByRole(document.body, 'dialog', { name: '放行开产' });
  await fillArea(releaseDialog, '放行依据', '产前样确认');
  bridge.run.mockReset();
  runAndAdvance(11);
  await act(async () => getByRole(releaseDialog, 'button', { name: '保存' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.production.release' }),
   { expectedRevision: 10 },
  );
  // Save immediately in the same drawer -> must use rev 11 and synced risk ('')
  bridge.run.mockReset().mockResolvedValueOnce({ requestId: 'save-12', revision: 12, result: {} });
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.update', payload: expect.objectContaining({ id: 'production-b', risk: '' }) }),
   { expectedRevision: 11 },
  );

  // 2) Clean drawer: hold -> resume (20 -> 21) -> immediate save sends rev 21 and clears hold risk
  const fact2 = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-b')!;
  fact2.release = savedRelease;
  fact2.hold = { at: context.now, actor: '业务员', category: 'quality', reason: '色差待复染' };
  bridge.state!.productions.find(p => p.id === 'production-b')!.risk = '异常暂停（质量问题）：色差待复染';
  bridge.workspace = { id: 'ws-test', revision: 20 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('恢复生产');
  const resumeDialog = getByRole(document.body, 'dialog', { name: '恢复生产' });
  await fillArea(resumeDialog, '恢复依据', '复染通过');
  bridge.run.mockReset();
  runAndAdvance(21);
  await act(async () => getByRole(resumeDialog, 'button', { name: '恢复生产' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.production.resume' }),
   { expectedRevision: 20 },
  );
  bridge.run.mockReset().mockResolvedValueOnce({ requestId: 'save-22', revision: 22, result: {} });
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.update', payload: expect.objectContaining({ id: 'production-b', risk: '' }) }),
   { expectedRevision: 21 },
  );

  // 3) Clean drawer: delay (30 -> 31) -> immediate save sends rev 31 and preserves new due/risk
  bridge.workspace = { id: 'ws-test', revision: 30 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('登记延期');
  const delayDialog = getByRole(document.body, 'dialog', { name: '登记延期' });
  const nextDue = `${Number(lastDue.slice(0, 4))}-08-15`;
  await fillInput(delayDialog, '新交期', nextDue);
  await fillArea(delayDialog, '延期原因', '辅料晚到');
  bridge.run.mockReset();
  runAndAdvance(31);
  await act(async () => getByRole(delayDialog, 'button', { name: '保存延期' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.update', payload: expect.objectContaining({ due: nextDue }) }),
   { expectedRevision: 30 },
  );
  bridge.run.mockReset().mockResolvedValueOnce({ requestId: 'save-32', revision: 32, result: {} });
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({
    type: 'production.update',
    payload: expect.objectContaining({
     id: 'production-b',
     due: nextDue,
     risk: expect.stringContaining('辅料晚到'),
    }),
   }),
   { expectedRevision: 31 },
  );

  // 4) Dirty drawer: user edited pct=45 -> openDelay succeeds (40 -> 41) -> must NOT overwrite draft or rebase drawerRevisionRef
  bridge.workspace = { id: 'ws-test', revision: 40 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  const pctInput = await fill('生产进度（%）', '45');
  await click('登记延期');
  const dirtyDelayDialog = getByRole(document.body, 'dialog', { name: '登记延期' });
  const nextDue2 = `${Number(lastDue.slice(0, 4))}-09-01`;
  await fillInput(dirtyDelayDialog, '新交期', nextDue2);
  await fillArea(dirtyDelayDialog, '延期原因', '船期调整');
  bridge.run.mockReset();
  runAndAdvance(41);
  await act(async () => getByRole(dirtyDelayDialog, 'button', { name: '保存延期' }).click());
  expect(pctInput.value).toBe('45');
  bridge.run.mockReset().mockResolvedValueOnce({ requestId: 'save-dirty', revision: 42, result: {} });
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({
    type: 'production.update',
    payload: expect.objectContaining({ id: 'production-b', pct: 45, due: nextDue }),
   }),
   { expectedRevision: 40 },
  );

  // 5) Clean drawer: missing receipt.revision clears drawerRevisionRef instead of pinning stale rev 50
  bridge.workspace = { id: 'ws-test', revision: 50 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('登记延期');
  const noRevDelayDialog = getByRole(document.body, 'dialog', { name: '登记延期' });
  const nextDue3 = `${Number(lastDue.slice(0, 4))}-09-10`;
  await fillInput(noRevDelayDialog, '新交期', nextDue3);
  await fillArea(noRevDelayDialog, '延期原因', '补货确认');
  bridge.run.mockReset().mockResolvedValueOnce(undefined);
  await act(async () => getByRole(noRevDelayDialog, 'button', { name: '保存延期' }).click());
  bridge.run.mockReset().mockResolvedValueOnce({ requestId: 'after-missing-rev', revision: 52, result: {} });
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.update', payload: expect.objectContaining({ id: 'production-b', due: nextDue3 }) }),
  );

  // 6) openQuickSample locks open-time expectedRevision across background bumps
  const quickFact = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-b')!;
  quickFact.release = undefined;
  bridge.state!.fulfillment.samples = bridge.state!.fulfillment.samples.filter(s => s.source.kind !== 'orderLine' || s.source.productionId !== 'production-b');
  bridge.workspace = { id: 'ws-test', revision: 60 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('快捷登记');
  const sampleDialog = getByRole(document.body, 'dialog', { name: /快捷登记/ });
  await rerenderWithRev(64);
  bridge.run.mockReset().mockResolvedValueOnce({ requestId: 'sample-rebase', revision: 62, result: {} });
  await act(async () => getByRole(sampleDialog, 'button', { name: '登记样品' }).click());
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'fulfillment.samples.create' }),
   { expectedRevision: 60 },
  );
  // 60 -> 62 auto-rebase proves a concurrent commit interleaved at 61, so drawer lock must stay at 60
  bridge.run.mockReset().mockResolvedValueOnce({ requestId: 'save-after-rebase', revision: 63, result: {} });
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.update', payload: expect.objectContaining({ id: 'production-b' }) }),
   { expectedRevision: 60 },
  );

  // 6b) openQuickSample 60 -> 61 (no interleaved commit) cleanly advances drawer lock to 61
  bridge.workspace = { id: 'ws-test', revision: 60 };
  await mount({ view: 'production-board', productionId: 'production-b' });
  await click('快捷登记');
  const sampleDialogSeq = getByRole(document.body, 'dialog', { name: /快捷登记/ });
  bridge.run.mockReset().mockResolvedValueOnce({ requestId: 'sample-seq', revision: 61, result: {} });
  await act(async () => getByRole(sampleDialogSeq, 'button', { name: '登记样品' }).click());
  bridge.run.mockReset().mockResolvedValueOnce({ requestId: 'save-after-seq', revision: 62, result: {} });
  await click('保存进度');
  expect(bridge.run).toHaveBeenCalledWith(
   expect.objectContaining({ type: 'production.update', payload: expect.objectContaining({ id: 'production-b' }) }),
   { expectedRevision: 61 },
  );
 });
});

it('W180-D: renders drawer hold date, reversed completion date and due input safely in Shanghai time', async () => {
  const prod = bridge.state!.productions.find(p => p.id === 'production-a')!;
  prod.due = '2026-12-20T18:00:00Z';
  const fact = bridge.state!.fulfillment.productionFacts.find(f => f.productionId === 'production-a')!;
  fact.hold = { at: '2026-01-bad', actor: '跟单', category: 'material', reason: '面料延迟' } as any;
  fact.reversedCompletions = [{ id: 'rc-1', date: '2026-12-19', quantity: 10, reversedAt: '2026-12-20T18:00:00Z', reversedBy: '主管', reason: '误登记' }] as any;
  await mount({ view: 'production-board', id: 'production-a' });
  const drawer = getByRole(document.body, 'dialog', { name: 'PROD-A', exact: true });
  expect(drawer.textContent).toContain('2026-01-ba');
  await act(async () => getByRole(drawer, 'button', { name: '已撤回完工记录' }).click());
  expect(drawer.textContent).toContain('2026-12-21');
  const dueInput = [...drawer.querySelectorAll('input[type="date"]')][1] as HTMLInputElement;
  expect(dueInput.value).toBe('2026-12-21');
});

it('W5-C: syncs route.id with keepScroll on open/close, uses Shanghai business day for week/month windows, and guides empty state to procurement', async () => {
  // 1. Shanghai business day boundary: 2026-10-12T17:00:00Z is 2026-10-13 01:00+08:00 (Tuesday in Shanghai)
  const utcEveningMon = new Date('2026-10-12T17:00:00Z');
  const shWeek = productionWindow('week', utcEveningMon);
  expect([businessDate(shWeek.start), businessDate(shWeek.end)]).toEqual(['2026-10-12', '2026-10-19']);
  const utcMonthEdge = new Date('2026-10-31T17:00:00Z'); // 2026-11-01 01:00+08:00
  const shMonth = productionWindow('month', utcMonthEdge);
  expect([businessDate(shMonth.start), businessDate(shMonth.end)]).toEqual(['2026-11-01', '2026-12-01']);

  // 2. Open/close drawer syncs route.id with keepScroll: true
  await mount({ view: 'production-board' });
  await range('全部');
  go.mockClear();
  await act(async () => getByRole(host, 'button', { name: /未来分支乙/ }).click());
  expect(go).toHaveBeenCalledWith('production-board', 'production-b', undefined, { keepScroll: true });
  const drawer = getByRole(document.body, 'dialog', { name: 'PROD-B' });
  go.mockClear();
  await act(async () => getByRole(drawer, 'button', { name: '关闭' }).click());
  expect(go).toHaveBeenCalledWith('production-board', undefined, undefined, { keepScroll: true, replace: true });

  // 3. Empty state shows concise prerequisite and permission-gated procurement jump
  bridge.state!.productions = [];
  await mount({ view: 'production-board' });
  expect(host.textContent).toContain('批准加工或成品采购合同后自动生成');
  const toProc = getByRole(host, 'button', { name: '前往采购管理' });
  go.mockClear();
  await act(async () => toProc.click());
  expect(go).toHaveBeenCalledWith('procurement');

  bridge.denied.add('procurement:read');
  await mount({ view: 'production-board' });
  expect(host.textContent).toContain('批准加工或成品采购合同后自动生成');
  expect(queryByRole(host, 'button', { name: '前往采购管理' })).toBeNull();
});
