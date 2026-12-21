// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { MistRoot } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { AgentProposalDialog, BatchProposalConfirmDialog, isBatchConfirmableDraftProposal, pendingProposalConfirmMatches, proposalFieldChanges } from './AgentProposalDialog';

function reopenProposalFixture(){
 const state=createMistState({id:()=>crypto.randomUUID(),now:'2026-11-18T04:00:00Z',actorName:'业务员'},'empty');
 state.devs=[{id:'dev-private',code:'DEV-27',name:'羊毛外套',currentVersionId:'version-private',versionIds:['version-private'],closure:{id:'close-private',kind:'archived',at:'2026-11-18T04:00:00Z',by:'业务员',reason:'样衣阶段已告结束'}}as any];state.versions=[{id:'version-private',devId:'dev-private',label:'R2-A-2'}as any];
 const proposal:any={id:'restore-proposal',ownerId:'owner',owner:'业务员',state:'pending',createdAt:'2026-11-18T04:00:00Z',summary:['development.reopen dev-private closureId close-private expectedVersionId version-private'],command:{type:'development.reopen',payload:{devId:'dev-private',closureId:'close-private',expectedVersionId:'version-private',reason:'继续下一轮版型核对'}}};
 return{state,proposal};
}
it('presents a restore proposal as the exact business case/version and both reasons without exposing or trusting technical tokens',()=>{
 const{state,proposal}=reopenProposalFixture();(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));const text=document.body.textContent!;
  for(const value of['恢复开发案','开发案 · DEV-27 · 羊毛外套','当前版本 · R2-A-2','关闭状态 · 已归档','原关闭原因 · 样衣阶段已告结束','本次恢复原因 · 继续下一轮版型核对','中风险'])expect(text).toContain(value);
  for(const value of['dev-private','close-private','version-private','devId','closureId','expectedVersionId','development.reopen'])expect(text).not.toContain(value);expect(getConfirm(host).disabled).toBe(false);
 }finally{act(()=>root.unmount());host.remove();}
});
it.each(['unread','case','version','foreign-version','closure','cycle','current-version','forged-token','empty-reason','extra-field'])('blocks restore confirmation after %s changes while keeping owner rejection available',async kind=>{
 const{state,proposal}=reopenProposalFixture();let visible:any=state;const run=vi.fn(async()=>({}));(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{const render=()=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={visible} run={run} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));render();expect(getConfirm(host).disabled).toBe(false);
  if(kind==='unread')visible=null;else if(kind==='case')state.devs=[];else if(kind==='version')state.versions=[];else if(kind==='foreign-version')state.versions[0].devId='another-case';else if(kind==='closure')delete state.devs[0].closure;else if(kind==='cycle')state.devs[0].closure!.id='new-close-same-clock';else if(kind==='current-version')state.devs[0].currentVersionId='new-version';else if(kind==='forged-token')proposal.command.payload.closureId='forged';else if(kind==='empty-reason')proposal.command.payload.reason=' ';else proposal.command.payload.hiddenChange='unreviewed';render();expect(getConfirm(host).disabled).toBe(true);
  const reject=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='拒绝')!;expect(reject.disabled).toBe(false);for(const value of['dev-private','close-private','version-private','closureId','expectedVersionId'])expect(document.body.textContent).not.toContain(value);
  if(kind==='unread'){await act(async()=>reject.click());expect(run).toHaveBeenCalledWith({type:'agent.proposal.reject',payload:{id:'restore-proposal'}},undefined);}
 }finally{act(()=>root.unmount());host.remove();}
});

function orderProposalFixture(){
 const state=createMistState({id:()=> 'id',now:'2026-11-15T00:00:00Z',actorName:'Test'},'empty');
 state.customers=[{id:'customer-private',name:'Harborline Brands',code:'HLB'} as any];
 state.members=[{userId:'owner-private',name:'沈禾'} as any];state.files=[{id:'file-private',name:'HLB-01.pdf'} as any];
 state.market.products=[{id:'product-private',name:'再生涤纶塔丝隆',sku:'HLB-T01'} as any];
 const command={type:'order.create',payload:{type:'fabric',customerId:'customer-private',season:'SS28',currency:'GBP',due:'2026-12-28',ownerId:'owner-private',governance:{kind:'external',poNumber:'HLB-01',confirmationFileIds:['file-private'],internalPurpose:'',receiver:'',paymentMethod:'TT',depositPercent:100,preShipmentPercent:100,paymentNote:'T/T 100% 预付',incoterm:'FOB',deliveryPlace:'上海',overPercent:0,shortPercent:0},lines:[{name:'再生涤纶塔丝隆',nameEn:'Recycled polyester taslon',style:'HLB-T01',img:'clay',qty:10,unit:'米',price:1.95,sourceProductId:'product-private',breakdown:{kind:'fabric',composition:'再生涤纶100%',width:150,weight:110,rows:[{color:'Navy / HB-N01',quantity:10}]}}]}};
 const proposal={id:'p',ownerId:'u',owner:'陆衡',summary:['创建订单'],state:'pending',createdAt:'2026-11-15',command};return{state,proposal};
}
function contractProposalFixture(){
 const{state,proposal:original}=orderProposalFixture(),contract={...original.command.payload.governance,confirmationFileIds:[] as string[]};
 state.orders=[{id:'order-private',code:'SO-G-22',governance:{status:'draft',contract}} as any];
 const proposal:any={id:'contract-proposal',ownerId:'u',owner:'顾言',summary:['保存订单合同草稿'],state:'pending',createdAt:'2026-11-18',command:{type:'order.governance.saveDraft',payload:{orderId:'order-private',input:{...contract,confirmationFileIds:['file-private']}}}};
 return{state,proposal};
}
it('identifies a contract proposal by its order and original filename without presenting unchanged inputs as changes',()=>{
 const{state,proposal}=contractProposalFixture();(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));const text=host.textContent!;
  expect(text).toContain('订单 · SO-G-22');expect(text).toContain('客户依据 · 第1项 · HLB-01.pdf');
  for(const value of ['order-private','file-private','input ·','付款方式 · TT','定金比例（%） · 100'])expect(text).not.toContain(value);
  expect(getConfirm(host).disabled).toBe(false);
 }finally{act(()=>root.unmount());host.remove();}
});
it.each(['order','file'])('blocks a saved contract proposal after its %s source becomes invisible',kind=>{
 const{state,proposal}=contractProposalFixture();(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{const render=()=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));render();expect(getConfirm(host).disabled).toBe(false);
  if(kind==='order')state.orders=[];else state.files=[];render();expect(getConfirm(host).disabled).toBe(true);expect(host.textContent).toContain('订单或来源资料已不可见，请重新核对');
 }finally{act(()=>root.unmount());host.remove();}
});
it('identifies the assigned owner and priced line, permits new proposed lines, and blocks another order line',()=>{
 const{state,proposal}=contractProposalFixture();state.orders[0].currency='GBP';state.orderLines=[{id:'line-private',orderId:'order-private',style:'HLB-T01',name:'塔丝隆',qty:10,unit:'米',price:1.95} as any];
 proposal.command.payload.orderPatch={ownerId:'owner-private'};proposal.command.payload.lines=[{...state.orderLines[0],price:2.25,img:'clay'}];
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{const render=()=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));render();
  expect(host.textContent).toContain('负责人 · 沈禾');expect(host.textContent).toContain('单价 · 2.25 GBP');expect(host.textContent).not.toContain('line-private');expect(host.textContent).not.toContain('owner-private');expect(host.textContent).not.toContain('img ·');
  state.orderLines=[];render();expect(getConfirm(host).disabled).toBe(false);expect(host.textContent).toContain('HLB-T01');expect(host.textContent).not.toContain('line-private');
  state.orderLines=[{id:'line-private',orderId:'another-order',style:'OTHER'} as any];render();expect(getConfirm(host).disabled).toBe(true);
 }finally{act(()=>root.unmount());host.remove();}
});
it('presents an order draft as named business objects, full terms and an exact currency total',()=>{
 const{state,proposal}=orderProposalFixture();(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal as any} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));const text=host.textContent!;
  for(const value of ['客户 · Harborline Brands','负责人 · 沈禾','客户依据 · 第1项 · HLB-01.pdf','订单总金额 · 19.50 GBP','来源产品 · 再生涤纶塔丝隆','面料','外部客户订单','门幅（cm） · 150','克重（g/m²） · 110','出运前累计收款（%） · 100'])expect(text).toContain(value);
  for(const value of ['customer-private','owner-private','file-private','product-private','governance','breakdown','img ·','clay','fabric','external'])expect(text).not.toContain(value);
  expect(getConfirm(host).disabled).toBe(false);
 }finally{act(()=>root.unmount());host.remove();}
});
it.each(['customer','member','file','product'])('blocks an order draft when its named %s reference is no longer visible',kind=>{
 const{state,proposal}=orderProposalFixture();(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{const render=()=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal as any} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));render();expect(getConfirm(host).disabled).toBe(false);
  if(kind==='customer')state.customers=[];if(kind==='member')state.members=[];if(kind==='file')state.files=[];if(kind==='product')state.market.products=[];render();expect(getConfirm(host).disabled).toBe(true);expect(host.textContent).toContain('订单或来源资料已不可见，请重新核对');
 }finally{act(()=>root.unmount());host.remove();}
});
it('shows all fields of a larger medium risk order and blocks confirmation when the display limit is exceeded',()=>{
 const{state,proposal}=orderProposalFixture();proposal.command.payload.lines=Array.from({length:4},(_,i)=>({...proposal.command.payload.lines[0],style:'款号'+i}));(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{const render=()=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal as any} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));render();expect(host.textContent).toContain('订单总金额 · 78.00 GBP');expect(host.textContent).toContain('款号3');expect(host.textContent).not.toContain('项未显示');expect(getConfirm(host).disabled).toBe(false);
  proposal.command.payload.lines=Array.from({length:40},()=>proposal.command.payload.lines[0]);render();expect(host.textContent).toContain('项未显示');expect(getConfirm(host).disabled).toBe(true);
 }finally{act(()=>root.unmount());host.remove();}
});

it.each([false,true])('keeps a rejected confirmation local while preserving an uncertain original request (%s)',async(uncertain)=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const proposal:any={id:'failure-proposal',ownerId:'u',owner:'User',summary:['Update customer'],state:'pending',createdAt:'2026-11-15T00:00:00Z',command:{type:'customer.update',payload:{id:'customer',patch:{city:'York'}}}};
 const failure=Object.assign(new Error('Confirmation failed'),uncertain?{mistPendingCommand:true}:{}),onRejection=vi.fn(),run=vi.fn().mockRejectedValue(failure);
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try{
  act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} run={run} onRejection={onRejection} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));
  await act(async()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='确认执行')!.click();});
  expect(document.body.textContent).toContain(uncertain?'结果待核对':'没有执行');
  expect(document.body.textContent).toContain('Confirmation failed');
  expect(onRejection.mock.calls).toEqual(uncertain?[]:[['Confirmation failed']]);
  if(uncertain)for(const label of ['确认执行','拒绝'])expect([...document.querySelectorAll('button')].find(b=>b.textContent===label)!.disabled).toBe(true);
 }finally{act(()=>root.unmount());host.remove();}
});

it('keeps a missing receipt open for read-only retry and closes only after confirmation',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const proposal:any={id:'p',ownerId:'u',owner:'User',summary:['Update customer'],state:'pending',createdAt:'2026-11-15T00:00:00Z',command:{type:'customer.update',payload:{id:'c',patch:{city:'York'}}}};
 const run=vi.fn(),onClose=vi.fn(),onDone=vi.fn(),onRecoverOriginal=vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try{
  act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} pendingRequestId="original-receipt" onRecoverOriginal={onRecoverOriginal} run={run} onClose={onClose} onDone={onDone}/></MistRoot>));
  const check=()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='核对原请求')!;
  expect([...document.querySelectorAll('button')].find(b=>b.textContent==='确认执行')!.disabled).toBe(true);
  await act(async()=>check().click());
  expect(document.body.textContent).toContain('暂未查到原回执');
  expect(onClose).not.toHaveBeenCalled();
  await act(async()=>check().click());
  expect(onRecoverOriginal.mock.calls).toEqual([['original-receipt'],['original-receipt']]);
  expect(run).not.toHaveBeenCalled();
  expect(onDone).toHaveBeenCalledExactlyOnceWith('已核对原请求');
  expect(onClose).toHaveBeenCalledTimes(1);
 }finally{act(()=>root.unmount());host.remove();}
});

it.each(['ordinary','protected','blocked'])('offers explicit replay only when the original confirmation is eligible (%s)',async(mode)=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const proposal:any={id:'p',ownerId:'u',owner:'User',summary:['Update'],state:'pending',createdAt:'2026-11-15T00:00:00Z',
  command:mode==='protected'?{type:'payable.payment.register',payload:{requestId:'r',amount:10}}:{type:'customer.update',payload:{id:'c',patch:{city:'York'}}},
  ...(mode==='blocked'?{taskBlocked:'原任务已停止'}:{})};
 const run=vi.fn(),onClose=vi.fn(),onRecoverOriginal=vi.fn().mockResolvedValue(false);
 const onReplayOriginal=vi.fn().mockResolvedValue(true);
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 const find=(name:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent===name);
 try{
  act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} pendingRequestId="original-receipt" pendingDecision="confirm"
    onRecoverOriginal={onRecoverOriginal} onReplayOriginal={onReplayOriginal} run={run} onClose={onClose} onDone={()=>{}}/></MistRoot>));
  expect(find('重试原操作')).toBeUndefined();
  await act(async()=>find('核对原请求')!.click());
  expect(onReplayOriginal).not.toHaveBeenCalled();
  if(mode==='ordinary'){
    await act(async()=>find('重试原操作')!.click());
    expect(onReplayOriginal).toHaveBeenCalledExactlyOnceWith('original-receipt');
    expect(onClose).toHaveBeenCalledOnce();
  }else expect(find('重试原操作')).toBeUndefined();
  expect(run).not.toHaveBeenCalled();
 }finally{act(()=>root.unmount());host.remove();}
});

it.each(['proposal','company'])('does not report a late rejection in a different %s or consume its global failure',async(change)=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const make=(id:string):any=>({id,ownerId:'u',owner:'User',summary:[id],state:'pending',createdAt:'2026-11-15T00:00:00Z',command:{type:'customer.update',payload:{id:'customer',patch:{city:'York'}}}});
 let reject!:(error:Error)=>void;const run=vi.fn(()=>new Promise((_ok,no)=>{reject=no;})),onRejection=vi.fn();
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 const show=(id:string,scope='a')=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={make(id)} scopeKey={scope} run={run} onRejection={onRejection} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));
 try{show('old');await act(async()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='确认执行')!.click();});show(change==='proposal'?'new':'old',change==='company'?'b':'a');await act(async()=>reject(new Error('Old failure')));expect(document.body.textContent).not.toContain('Old failure');expect(onRejection).not.toHaveBeenCalled();expect([...document.querySelectorAll('button')].find(b=>b.textContent==='确认执行')!.disabled).toBe(false);}
 finally{act(()=>root.unmount());host.remove();}
});

it('identifies supplier quote sources and filenames before allowing confirmation',()=>{
 const state=createMistState({id:()=> 'id',now:'2026-11-14T00:00:00Z',actorName:'Test'},'empty');
 state.market.suppliers=[{id:'supplier-private',name:'江南成衣'} as any];state.files=[{id:'file-private',name:'CMT-V2.pdf'} as any];state.rfqs=[{id:'rfq-private',code:'RFQ-2026-0003',state:'open',unit:'件',supplierIds:['supplier-private'],quotes:[]} as any];
 const proposal={id:'p',ownerId:'u',owner:'顾言',summary:['更新供应报价'],state:'pending',createdAt:'2026-11-14',command:{type:'rfq.quote',payload:{id:'rfq-private',supplierId:'supplier-private',price:'131.25',currency:'CNY',moq:'50',promisedDue:'2026-12-20',validUntil:'2026-11-30',terms:'20%预付',fileIds:['file-private']}}};
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{const render=()=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal as any} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));const confirmButton=()=>getConfirm(host);render();const text=host.textContent!;
  for(const value of ['询价单 · RFQ-2026-0003','供应商 · 江南成衣','CMT-V2.pdf','承诺交期 · 2026-12-20','报价有效期 · 2026-11-30','单价 · 131.25'])expect(text).toContain(value);
  for(const value of ['rfq-private','supplier-private','file-private','fileIds','promisedDue','validUntil','moq ·'])expect(text).not.toContain(value);expect(confirmButton().disabled).toBe(false);
  const files=state.files;state.files=[];render();expect(confirmButton().disabled).toBe(true);state.files=files;state.rfqs=[];render();expect(confirmButton().disabled).toBe(true);
 }finally{act(()=>root.unmount());host.remove();}
});
it('identifies the exact awarded quote and blocks a superseded quote source',()=>{
 const state=createMistState({id:()=> 'id',now:'2026-11-14T00:00:00Z',actorName:'Test'},'empty'),quote={id:'quote-private',supplierId:'supplier-private',supplier:'江南成衣',price:131.25,currency:'CNY',fileIds:[],declined:false};state.rfqs=[{id:'rfq-private',code:'RFQ-2026-0003',state:'open',unit:'件',supplierIds:['supplier-private'],quotes:[quote]} as any];
 const proposal={id:'p',ownerId:'u',owner:'顾言',summary:['定标'],state:'pending',createdAt:'2026-11-14',command:{type:'rfq.award',payload:{id:'rfq-private',quoteId:'quote-private',reason:'按有效报价'}}};(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{const render=()=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal as any} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));render();expect(host.textContent).toContain('江南成衣 · 131.25 CNY/件');expect(host.textContent).not.toContain('quote-private');(quote as any).supersededAt='2026-11-14T01:00:00Z';render();expect(getConfirm(host).disabled).toBe(true);
 }finally{act(()=>root.unmount());host.remove();}
});
function getConfirm(host:HTMLElement){return [...host.querySelectorAll('button')].find(b=>b.textContent==='确认执行')!;}

it('shows precise proposed mail values and evidence, and disables confirmation when the analyzed source is stale', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const state = createMistState({ id: () => 'id', now: '2026-11-01T00:00:00Z', actorName: 'Test' }, 'demo'), mail = state.email.messages[0];
  mail.analysis = { id: 'a', at: '', actor: '', sourceHash: '', category: '订单往来', summary: '', fields: [{ id: 'qty', field: '数量', value: '120 pcs', source: 'body', quote: 'Quantity: 120 pcs.' }], warnings: [], truncated: false, attachmentCount: 0 };
  const proposal = { id: 'p', ownerId: 'u', owner: '顾言', summary: ['复核邮件资料'], state: 'pending' as const, createdAt: '2026-11-01T00:00:00Z', command: { type: 'email.extraction.review', payload: { id: mail.id, analysisId: 'a', category: '订单往来', fields: [{ id: 'qty', value: '120 pcs（待确认）' }], note: '保留请求语气' } } };
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host), run = vi.fn().mockResolvedValue({});
  const render = () => root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={state} run={run} onClose={() => {}} onDone={() => {}} /></MistRoot>);
  try {
    act(render); expect(document.body.textContent).toContain('120 pcs（待确认）'); expect(document.body.textContent).toContain('Quantity: 120 pcs.'); expect(document.body.textContent).toContain('保留请求语气');
    mail.analysis.id = 'changed'; act(render);
    expect(document.body.textContent).toContain('邮件或整理版本已变化');
    const confirm = [...document.querySelectorAll('button')].find(b => b.textContent === '确认执行')!;
    expect(confirm.disabled).toBe(true); await act(async () => confirm.click()); expect(run).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); host.remove(); }
});

it('shows the risk tier; medium lists fields to change, high requires the login password and sends it only with the confirmation', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const base = { id: 'p', ownerId: 'u', owner: '林舒', summary: ['Agent 提议'], state: 'pending' as const, createdAt: '2026-11-01T00:00:00Z' };
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host), run = vi.fn().mockResolvedValue({});
  const show = (proposal: any) => act(() => root.render(<MistRoot><AgentProposalDialog proposal={proposal} run={run} onClose={() => {}} onDone={() => {}} /></MistRoot>));
  const confirmButton = () => [...document.querySelectorAll('button')].find(b => b.textContent === '确认执行')!;
  try {
    show({ ...base, command: { type: 'customer.update', payload: { id: 'c1', patch: { name: '新客户名', terms: 'T/T 30%' } } } });
    expect(document.querySelector('[data-agent-proposal-risk]')?.getAttribute('data-agent-proposal-risk')).toBe('medium');
    const changes = document.querySelector('[data-agent-proposal-changes]')?.textContent || '';
    expect(changes).toContain('名称 · 新客户名'); expect(changes).toContain('条款 · T/T 30%'); expect(changes).not.toContain('patch');
    expect(document.querySelector('input[type="password"]')).toBeNull(); expect(confirmButton().disabled).toBe(false);

    show({ ...base, id: 'p2', command: { type: 'payable.payment.register', payload: { requestId: 'r', amount: 100 } } });
    expect(document.querySelector('[data-agent-proposal-risk]')?.getAttribute('data-agent-proposal-risk')).toBe('high');
    // 权限码是实现细节，界面只显示风险等级（服务端仍校验 ai:write:high）。
    expect(document.body.textContent).not.toContain('ai:write');
    // 高风险同样列出将要执行的内容，不能只给摘要和密码框。
    expect(document.querySelector('[data-agent-proposal-changes]')?.textContent).toContain('金额 · 100');
    const input = document.querySelector('input[type="password"]') as HTMLInputElement; expect(input).toBeTruthy();
    expect(confirmButton().disabled).toBe(true);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Secret-1'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(confirmButton().disabled).toBe(false);
    await act(async () => confirmButton().click());
    expect(run).toHaveBeenCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p2' } }, { reauth: { password: 'Secret-1' } });

    // 目录外的普通写入按规则为中风险（用户 2026-11-02 定案：只有付款、核销、审批类为高风险），不要求密码。
    run.mockClear(); show({ ...base, id: 'p3', command: { type: 'unregistered.command', payload: {} } });
    expect(document.querySelector('[data-agent-proposal-risk]')?.getAttribute('data-agent-proposal-risk')).toBe('medium');
    expect(document.querySelector('input[type="password"]')).toBeNull();
  } finally { act(() => root.unmount()); host.remove(); }
});

it('high-risk bank account changes show the full new account beside the current one before the password is entered', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const state = createMistState({ id: () => 'id', now: '2026-11-01T00:00:00Z', actorName: 'Test' }, 'demo');
  state.bankAccounts = [{ id: 'ba1', code: 'BA-001', name: '美元户', bankName: '中国银行上海分行', accountNo: '4567000011112222', currency: 'USD', openingDate: '2026-10-01', openingBalance: 0, createdAt: '', actor: '' }];
  const base = { ownerId: 'u', owner: '林舒', summary: ['修改银行账户 BA-001'], state: 'pending' as const, createdAt: '2026-11-01T00:00:00Z' };
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const show = (proposal: any) => act(() => root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={state} run={vi.fn()} onClose={() => {}} onDone={() => {}} /></MistRoot>));
  try {
    show({ ...base, id: 'b1', command: { type: 'finance.account.save', payload: { id: 'ba1', name: '美元户', bankName: '招商银行苏州分行', accountNo: '6214 8899 0000 1234', currency: 'usd', openingDate: '2026-10-01', openingBalance: 0 } } });
    expect(document.querySelector('[data-agent-proposal-risk]')?.getAttribute('data-agent-proposal-risk')).toBe('high');
    const account = document.querySelector('[data-agent-proposal-account]')!;
    expect(account.textContent).toContain('6214889900001234'); expect(account.textContent).toContain('4567000011112222');
    expect(account.textContent).toContain('招商银行苏州分行'); expect(account.textContent).toContain('中国银行上海分行');
    expect(account.querySelectorAll('[data-changed]').length).toBe(2);
    expect(document.querySelector('[data-agent-proposal-changes]')).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeTruthy();

    state.market.suppliers[0].bankAccounts = [{ id: 'sb1', currency: 'CNY', accountName: '江南成衣', bankName: '工商银行', accountNo: '1111222233334444', verification: '电话核实', addedAt: '', addedBy: '', state: 'active' }];
    show({ ...base, id: 'b2', command: { type: 'market.supplier.bank.save', payload: { supplierId: state.market.suppliers[0].id, currency: 'CNY', accountName: '江南成衣', bankName: '农业银行', accountNo: '9999888877776666', verification: '按合同电话回拨核实' } } });
    const supplier = document.querySelector('[data-agent-proposal-account]')!;
    expect(supplier.textContent).toContain(state.market.suppliers[0].name); expect(supplier.textContent).toContain('9999888877776666');
    expect(supplier.textContent).toContain('1111222233334444'); expect(supplier.textContent).toContain('按合同电话回拨核实');
  } finally { act(() => root.unmount()); host.remove(); }
});

it('high-risk proposals list every array item untruncated, and block confirmation when the content exceeds what the dialog can show', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const state = createMistState({ id: () => 'id', now: '2026-11-01T00:00:00Z', actorName: 'Test' }, 'demo');
  const base = { ownerId: 'u', owner: '林舒', summary: ['分配付款'], state: 'pending' as const, createdAt: '2026-11-01T00:00:00Z' };
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const show = (proposal: any) => act(() => root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={state} run={vi.fn()} onClose={() => {}} onDone={() => {}} /></MistRoot>));
  const confirmButton = () => [...document.querySelectorAll('button')].find(b => b.textContent === '确认执行')!;
  const fill = () => { const input = document.querySelector('input[type="password"]') as HTMLInputElement; act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Secret-1'); input.dispatchEvent(new Event('input', { bubbles: true })); }); };
  try {
    const allocations = Array.from({ length: 5 }, (_, i) => ({ billId: 'AP-' + (i + 1), amount: 1000 + i }));
    const longNote = '核对依据'.repeat(80);
    show({ ...base, id: 'a1', command: { type: 'payable.payment.allocate', payload: { paymentId: 'PAY-1', allocations, note: longNote } } });
    const text = document.querySelector('[data-agent-proposal-changes]')!.textContent!;
    for (let i = 1; i <= 5; i++) expect(text).toContain('分配 · 第' + i + '项 · 应付单 · AP-' + i);
    expect(text).toContain(longNote); expect(text).not.toContain('…');
    fill(); expect(confirmButton().disabled).toBe(false);

    show({ ...base, id: 'a2', command: { type: 'payable.payment.allocate', payload: { paymentId: 'PAY-2', allocations: Array.from({ length: 150 }, (_, i) => ({ billId: 'AP-' + i, amount: i })) } } });
    expect(document.body.textContent).toContain('内容过多，无法在此完整核对');
    fill(); expect(confirmButton().disabled).toBe(true);

    state.settings.companyProfile = { ...(state.settings.companyProfile as any), bankName: '中国银行苏州分行', bankAccount: '1111222233334444', swift: 'BKCHCNBJ' };
    show({ ...base, id: 'a3', command: { type: 'settings.update', payload: { companyProfile: { bankName: '招商银行苏州分行', bankAccount: '9999 8888 7777 6666', swift: 'CMBCCNBS' } } } });
    const account = document.querySelector('[data-agent-proposal-account]')!.textContent!;
    expect(account).toContain('9999888877776666'); expect(account).toContain('1111222233334444'); expect(account).toContain('CMBCCNBS'); expect(account).toContain('BKCHCNBJ');
    expect(document.querySelector('[data-agent-proposal-changes]')).toBeNull();
  } finally { act(() => root.unmount()); host.remove(); }
});

describe('signature on Agent-drafted approvals', () => {
 it('requires the confirming person to sign a contract or money approval before it can run', async () => {
  const { commandRequiresSignature } = await import('../runtime/signatureRules');
  expect(commandRequiresSignature({ type: 'fulfillment.procurement.decide', payload: { id: 'p', decision: 'approved', note: 'ok' } })).toBe(true);
  expect(commandRequiresSignature({ type: 'fulfillment.procurement.decide', payload: { id: 'p', decision: 'rejected', note: 'no' } })).toBe(false);
  expect(commandRequiresSignature({ type: 'finance.receivable.writeoff', payload: { kind: 'badDebt' } })).toBe(true);
  expect(commandRequiresSignature({ type: 'finance.receivable.writeoff', payload: { kind: 'rounding' } })).toBe(false);
  expect(commandRequiresSignature({ type: 'payable.settlement.confirm', payload: {} })).toBe(true);
  expect(commandRequiresSignature({ type: 'market.quotation.decide', payload: { decision: 'approved' } })).toBe(false);
 });
});

it('shows development draft business fields and source filenames without internal wrapper paths',()=>{
 const state=createMistState({id:()=> 'id',now:'2026-11-11T00:00:00Z',actorName:'Test'},'empty');state.drafts=[{id:'draft-private',values:{name:'羊毛大衣'},fileIds:['file-private']} as any];state.files=[{id:'file-private',name:'RFQ.docx'} as any];
 const p={id:'p',ownerId:'u',owner:'顾言',summary:['保存开发草稿'],state:'pending',createdAt:'2026-11-11',command:{type:'development.saveDraft',payload:{draftId:'draft-private',values:{name:'羊毛大衣',style:'NW-31',fabric:'80% wool',kind:'new',target:'',factories:[],sampleQuantity:2},fileIds:['file-private']}}};
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{
  const render=()=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={p as any} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));
  const confirmButton=()=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='确认执行')!;
  render();const text=host.textContent||'';expect(text).toContain('客户款号 · NW-31');expect(text).toContain('面料 · 80% wool');expect(text).toContain('RFQ.docx');expect(text).not.toContain('draft-private');expect(text).not.toContain('file-private');expect(text).not.toContain('values');expect(confirmButton().disabled).toBe(false);
  const drafts=state.drafts;state.drafts=[];render();expect(host.textContent).toContain('草稿或附件已不可见，请重新核对');expect(confirmButton().disabled).toBe(true);
  state.drafts=drafts;state.files=[];render();expect(host.textContent).toContain('附件已不可见');expect(confirmButton().disabled).toBe(true);
 }
 finally{act(()=>root.unmount());host.remove();}
});

it('shows quotation business references and exact version, and blocks missing sources',()=>{
 const state=createMistState({id:()=> 'id',now:'2026-11-11T00:00:00Z',actorName:'Test'},'empty');
 state.customers=[{id:'customer-private',name:'Cedar & Crown'} as any];state.devs=[{id:'dev-private',code:'DEV-31',currentVersionId:'current-private'} as any];state.versions=[{id:'version-private',devId:'dev-private',label:'R2-B-1'} as any];state.files=[{id:'file-private',name:'RFQ.docx'} as any];state.market.quotations=[{id:'quote-private',code:'QT-2026-0007',revision:1} as any];
 const proposal={id:'p',ownerId:'u',owner:'顾言',summary:['更新报价'],state:'pending',createdAt:'2026-11-11',command:{type:'market.quotation.save',payload:{id:'quote-private',input:{customerId:'customer-private',currency:'USD',fxRate:'7.10',season:'AW27',validUntil:'2026-11-30',deliveryTerms:'FOB Shanghai',paymentTerms:'T/T',fileIds:['file-private'],lines:[{productId:'',sourceDevId:'dev-private',sourceVersionId:'version-private',name:'羊毛大衣',style:'GA-2711',qty:'640',unit:'件',price:'72.50',cost:'58.00',specs:{sizeRange:'M',mainFabric:'双面羊毛'},costBasis:'unverified',family:'garment',marginFloor:{id:'floor-private',version:1,minMarginPercent:'15'}}],approvalHistory:[],requiresApproval:false}}}};
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{
  const render=()=>act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal as any} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));
  const confirmButton=()=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='确认执行')!;
  render();const text=host.textContent||'';for(const value of ['报价草稿 · QT-2026-0007','客户 · Cedar & Crown','有效期 · 2026-11-30','报价汇率 · 7.10','来源开发案 · DEV-31','来源版本 · R2-B-1','数量 · 640','单价 · 72.50','RFQ.docx'])expect(text).toContain(value);
  for(const value of ['input','sourceVersionId','-private','marginFloor','costBasis'])expect(text).not.toContain(value);expect(confirmButton().disabled).toBe(false);
  for(const [owner,key]of [[state.market,'quotations'],[state,'customers'],[state,'devs'],[state,'versions'],[state,'files']] as const){const rows=owner[key as keyof typeof owner];(owner as any)[key]=[];render();expect(host.textContent).toContain('报价或来源资料已不可见，请重新核对');expect(confirmButton().disabled).toBe(true);(owner as any)[key]=rows;}
 }
 finally{act(()=>root.unmount());host.remove();}
});

it('shows a customer credit grant with the exact old/new currency values and requires the existing high-risk password',()=>{
 const state=createMistState({id:()=> 'id',now:'2026-11-18T04:00:00Z',actorName:'Test'},'empty');state.customers=[{id:'customer-private',code:'BCS',name:'Birchline',grade:'B',creditLimit:1000,currency:'GBP'} as any];
 const proposal:any={id:'credit-proposal',ownerId:'u',owner:'Manager',summary:['调整信用额度'],state:'pending',createdAt:'2026-11-18',risk:'high',command:{type:'market.customer.update',payload:{id:'customer-private',patch:{creditLimit:2000}}}};
 const host=document.createElement('div'),root=createRoot(host);document.body.append(host);try{act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));const body=document.body.textContent!;for(const text of ['Birchline · BCS','原信用额度','1000.00 GBP','拟设信用额度','2000.00 GBP','高风险','本人登录密码'])expect(body).toContain(text);expect(body).not.toContain('customer-private');expect(body).not.toContain('creditLimit');expect(getConfirm(host).disabled).toBe(true);}finally{act(()=>root.unmount());host.remove();}
});

it('labels customer acceptance facts in an existing finance confirmation proposal',()=>{
 const {state}=orderProposalFixture();state.invoices=[{id:'ar-private',code:'CI-ACCEPTANCE',orderId:'',order:'',customer:'Buyer',currency:'USD',amount:100,open:0,due:'',financeStatus:'pending'}];
 const proposal:any={id:'accept-proposal',ownerId:'u',owner:'财务',summary:['确认应收'],state:'pending',createdAt:'2026-11-18',command:{type:'finance.receivable.due',payload:{invoiceId:'ar-private',acceptanceDate:'2026-11-18',acceptanceBasis:'Customer AC-1 and POD-1'}}};
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{act(()=>root.render(<MistRoot><AgentProposalDialog proposal={proposal} state={state} run={vi.fn()} onClose={()=>{}} onDone={()=>{}}/></MistRoot>));expect(host.textContent).toContain('客户验收日');expect(host.textContent).toContain('验收依据');expect(host.textContent).toContain('Customer AC-1 and POD-1');expect(host.textContent).not.toContain('acceptanceDate');expect(host.textContent).not.toContain('acceptanceBasis');}finally{act(()=>root.unmount());host.remove();}
});

it('resolves business labels for procurement receipt reversals, quotation void, shipment return, review escalation, and claim deduction without leaking UUIDs or mislabeling receiptId', () => {
  const state = createMistState({ id: () => 'id', now: '2026-12-10T00:00:00Z', actorName: 'Test' }, 'empty');
  state.fulfillment.purchases = [{ id: 'po-1', code: 'CG-F-2612-001', unit: '米' } as any];
  state.fulfillment.receipts = [{ id: 'rec-1', purchaseId: 'po-1', quantity: 500 } as any];
  state.market.quotations = [{ id: 'qt-1', code: 'QT-26-009' } as any];
  state.fulfillment.shipments = [{ id: 'shp-1', code: 'SHP-2612-001' } as any];
  state.payables!.bills = [{ id: 'bill-1', code: 'AP-2612-001' } as any];
  state.platform.claims = [{ id: 'clm-1', code: 'CLM-2026-0013', coordination: { recoveries: [{ id: 'recov-1' }] } } as any];

  const r1 = proposalFieldChanges({ type: 'fulfillment.procurement.receive.reverse', payload: { receiptId: 'rec-1', reason: '数量录错' } } as any, true, state);
  expect(r1.rows.find(r => r.path === 'receiptId')).toMatchObject({ field: '收货记录', value: 'CG-F-2612-001 · 500 米' });

  const r2 = proposalFieldChanges({ type: 'market.quotation.void', payload: { id: 'qt-1', reason: '客户取消' } } as any, false, state);
  expect(r2.rows.find(r => r.path === 'id')).toMatchObject({ field: '报价单', value: 'QT-26-009' });

  const r3 = proposalFieldChanges({ type: 'fulfillment.shipments.return', payload: { id: 'shp-1', reason: '条款待核对' } } as any, false, state);
  expect(r3.rows.find(r => r.path === 'id')).toMatchObject({ field: '出运批次', value: 'SHP-2612-001' });

  const r4 = proposalFieldChanges({ type: 'review.escalate', payload: { reviewId: 'quotation:qt-1', reason: '低于参考毛利' } } as any, false, state);
  expect(r4.rows.find(r => r.path === 'reviewId')).toMatchObject({ field: '审批事项', value: 'QT-26-009' });

  const r5 = proposalFieldChanges({ type: 'payable.deduction.register', payload: { recoveryId: 'recov-1', billId: 'bill-1', amount: 1400, reference: 'REF-1' } } as any, true, state);
  expect(r5.rows.find(r => r.path === 'recoveryId')).toMatchObject({ field: '索赔追偿', value: 'CLM-2026-0013 追偿' });
  expect(r5.rows.find(r => r.path === 'billId')).toMatchObject({ field: '应付单', value: 'AP-2612-001' });
  expect(r5.rows.find(r => r.path === 'reference')).toMatchObject({ field: '参考号', value: 'REF-1' });
});

it('renders domestic invoice, quotation convert, company bank update, and order/shipping basis proposals with Chinese labels and zero raw UUIDs or technical keys', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const state = createMistState({ id: () => 'id', now: '2026-12-10T00:00:00Z', actorName: 'Test' }, 'empty');
  state.members = [{ userId: 'u-sales-uuid', name: '陈明' } as any];
  state.customers = [{ id: 'c-dom-uuid', name: '华东品牌商' } as any];
  state.orders = [{ id: 'o-dom-uuid', code: 'SO-DOM-2026-001', currency: 'CNY' } as any];
  state.fulfillment.shipments = [{ id: 'shp-dom-uuid', code: 'SHP-DOM-001' } as any];
  state.files = [{ id: 'file-vat-uuid', name: '国内专票扫描件.pdf' } as any, { id: 'file-po-uuid', name: '客户确认函.pdf' } as any];
  state.email.messages = [{ id: 'mail-vis-uuid', subject: '确认 2026 秋季订单 PO-88' } as any];
  state.market.quotations = [{ id: 'qt-conv-uuid', code: 'QT-2026-0088', lines: [{ id: 'ql-uuid-1', name: '双面羊绒大衣', style: 'CT-88' }] } as any];
  state.settings.companyProfile = { legalName: '旧公司名', bankName: '中国银行', bankAccount: '11112222', swift: 'BKCHCNBJ' } as any;

  const base = { ownerId: 'u-sales-uuid', owner: '陈明', summary: ['提议'], state: 'pending' as const, createdAt: '2026-12-10T00:00:00Z' };
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const renderProposal = (id: string, command: any) => {
    act(() => root.render(<MistRoot><AgentProposalDialog proposal={{ ...base, id, command }} state={state} run={vi.fn()} onClose={() => {}} onDone={() => {}} /></MistRoot>));
    return document.body.textContent || '';
  };

  try {
    // 1. finance.domesticInvoice.issue
    const t1 = renderProposal('p-dvi', {
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'o-dom-uuid', shipmentId: 'shp-dom-uuid', amount: 11300, vatRate: 13, due: '2026-12-30', issuedAt: '2026-12-10', vatInvoiceNo: '263100088', fileIds: ['file-vat-uuid'] },
    });
    for (const s of ['SO-DOM-2026-001', 'SHP-DOM-001', '增值税率（%）', '开票日期', '税务发票号', '国内专票扫描件.pdf']) expect(t1).toContain(s);
    for (const raw of ['o-dom-uuid', 'shp-dom-uuid', 'file-vat-uuid', 'vatRate', 'issuedAt', 'vatInvoiceNo', 'fileIds']) expect(t1).not.toContain(raw);

    // 2. market.quotation.convert（含可见与不可见确认邮件、报价条目、成员、枚举）
    const t2 = renderProposal('p-conv', {
      type: 'market.quotation.convert',
      payload: {
        id: 'qt-conv-uuid', type: 'garment', tradeScope: 'domestic', ownerId: 'u-sales-uuid', poNumber: 'PO-88', season: 'AW26',
        lineIds: ['ql-uuid-1'], confirmationFileIds: ['file-po-uuid'], confirmationEmailIds: ['mail-vis-uuid', 'mail-hidden-uuid'],
      },
    });
    for (const s of ['QT-2026-0088', '成衣', '国内贸易（内销）', '陈明', '双面羊绒大衣', '客户确认函.pdf', '确认 2026 秋季订单 PO-88', '已关联确认邮件（不可查看）']) expect(t2).toContain(s);
    for (const raw of ['qt-conv-uuid', 'u-sales-uuid', 'ql-uuid-1', 'file-po-uuid', 'mail-vis-uuid', 'mail-hidden-uuid', 'tradeScope', 'lineIds', 'confirmationEmailIds', 'poNumber']) expect(t2).not.toContain(raw);

    // 3. settings.update（含 companyProfile + bankChangeReason + workspaceName）
    const t3 = renderProposal('p-set', {
      type: 'settings.update',
      payload: {
        workspaceName: '竹简纺织',
        companyProfile: { legalName: '竹简纺织有限公司', bankName: '招商银行', bankAccount: '6225999900001111', swift: 'CMBCCNBS' },
        bankChangeReason: '切换基本户银行',
      },
    });
    for (const s of ['公司显示名称', '竹简纺织', '公司全称', '竹简纺织有限公司', '银行信息变更原因', '切换基本户银行', '6225999900001111']) expect(t3).toContain(s);
    for (const raw of ['workspaceName', 'companyProfile', 'bankChangeReason', 'legalName']) expect(t3).not.toContain(raw);

    // 4. 出运/船样数量口径字段
    const t4 = renderProposal('p-ship', {
      type: 'fulfillment.shipments.save',
      payload: {
        orderId: 'o-dom-uuid', tradeScope: 'export', shippingQuantityBasisKind: 'independent',
        shippingQuantityBasisEvidence: '已单独留样不扣大货', shippingQuantityBasisSource: '版房独立样衣间',
      },
    });
    for (const s of ['外贸出口', '船样数量口径', '另做/额外样品，不扣大货', '船样数量依据', '独立船样来源']) expect(t4).toContain(s);
    for (const raw of ['o-dom-uuid', 'shippingQuantityBasisKind', 'shippingQuantityBasisEvidence', 'shippingQuantityBasisSource']) expect(t4).not.toContain(raw);

    // 5. 提议详情参数全部转为中文标签，并对重复 summary 去重
    const t5 = renderProposal('p-proc-cn', {
      type: 'fulfillment.procurement.save',
      payload: {
        supplier: '华鹿纺织',
        description: '144750 RD7302/PBLK',
        quantity: 5000,
        unit: '米',
        price: 18,
        currency: 'CNY',
        due: '2026-10-20',
        destination: '指定仓库',
        note: '先发 2000 米',
      },
    });
    for (const cn of ['供应商', '品名说明', '数量', '单位', '单价', '币种', '交期', '交付地点', '备注']) {
      expect(t5).toContain(cn);
    }
    for (const raw of ['description', 'supplier', 'destination', 'unit', 'due', 'note', 'currency', 'quantity', 'price']) {
      expect(t5).not.toContain(`${raw} ·`);
    }

    const t6 = renderProposal('p-plan-cn', {
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2026-11-10',
        consignee: 'PT. DAESE',
        portOfDischarge: 'Jakarta',
        mode: 'sea',
        note: '整柜直发',
      },
    });
    for (const cn of ['目标出运日', '收货人', '目的港', '运输方式', '海运']) {
      expect(t6).toContain(cn);
    }
    for (const raw of ['targetDate', 'consignee', 'portOfDischarge', 'mode']) {
      expect(t6).not.toContain(`${raw} ·`);
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('deduplicates summary lines in AgentProposalDialog and BatchProposalConfirmDialog', async () => {
  const { BatchProposalConfirmDialog } = await import('./AgentProposalDialog');
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const state = createMistState({ id: () => 'id', now: '2026-12-11T00:00:00Z', actorName: 'Tester' }, 'empty');
  state.market.suppliers.push({ id: 'sup-hl', code: 'SUP-1', name: '华鹿', type: '织造', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 15, status: 'active', blockReason: '', contacts: [], createdAt: '', updatedAt: '', fileIds: [], note: '' });
  const dupTitle = '创建合并采购草稿 CG-F-26-009（共 3 项）';
  const batchProposal = {
    id: 'p-batch',
    ownerId: 'u',
    owner: '林舒',
    summary: [dupTitle, dupTitle, dupTitle],
    state: 'pending' as const,
    createdAt: '2026-12-11T00:00:00Z',
    command: {
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        supplierId: 'sup-hl',
        currency: 'CNY',
        items: [{ quantity: 1000, price: 10 }, { quantity: 2000, price: 10 }, { quantity: 500, price: 10 }],
      },
    },
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<MistRoot><AgentProposalDialog proposal={batchProposal as any} state={state} run={vi.fn()} onClose={() => {}} onDone={() => {}} /></MistRoot>));
    const singleMatches = (document.body.textContent || '').match(new RegExp(dupTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || [];
    expect(singleMatches.length).toBe(1);

    act(() => root.render(<MistRoot><BatchProposalConfirmDialog open proposals={[batchProposal as any]} state={state} busy={false} onClose={() => {}} run={vi.fn()} onDone={() => {}} /></MistRoot>));
    const batchText = document.body.textContent || '';
    expect(batchText).toContain('1. 创建合并采购草稿 CG-F-26-009 · 华鹿 · 共 3 项 · 35,000 CNY');
    const batchMatches = batchText.match(/创建合并采购草稿/g) || [];
    expect(batchMatches.length).toBe(1);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('handles 22+ batch proposals smoothly with select-all, category counts, live progress, and failure highlighting/jump', async () => {
  const { BatchProposalConfirmDialog } = await import('./AgentProposalDialog');
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const state = createMistState({ id: () => 'id', now: '2026-12-11T00:00:00Z', actorName: 'Tester' }, 'empty');
  state.customers.push({
    id: 'cust-1', code: 'C-01', name: 'Nordic Loom', country: 'SE', city: 'Stockholm',
    industry: 'Apparel', owner: '林舒', grade: 'A', currency: 'USD', terms: 'T/T 30%',
    incoterm: 'FOB Shanghai', categories: 'Fabric', creditLimit: 50000, since: '2026-01-01',
  });
  const proposals = [
    ...Array.from({ length: 18 }, (_, i) => ({
      id: `p-order-${i + 1}`,
      ownerId: 'u',
      owner: '林舒',
      summary: [`创建订单 PO-${i + 1}`],
      state: 'pending' as const,
      createdAt: '2026-12-11T00:00:00Z',
      command: {
        type: 'order.create',
        payload: { customerId: 'cust-1', currency: 'USD', governance: { poNumber: `PO-${i + 1}` }, lines: [{ qty: 100, price: 10 }] },
      },
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `p-dev-${i + 1}`,
      ownerId: 'u',
      owner: '林舒',
      summary: [`保存开发草稿 D-${i + 1}`],
      state: 'pending' as const,
      createdAt: '2026-12-11T00:00:00Z',
      command: {
        type: 'development.saveDraft',
        payload: { values: { name: `样衣-${i + 1}`, style: `ST-${i + 1}`, customer: 'Nordic Loom' }, fileIds: [] },
      },
    })),
  ];

  let rev = 10;
  const run = vi.fn(async (cmd: any) => {
    if (cmd.payload.id === 'p-order-3') throw new Error('PO-3 交期格式无效');
    rev += 1;
    return { revision: rev };
  });
  const onPartialFailure = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(
      <MistRoot>
        <BatchProposalConfirmDialog
          open
          proposals={proposals as any}
          state={state}
          busy={false}
          onClose={() => {}}
          run={run}
          getRevision={() => rev}
          onDone={() => {}}
          onPartialFailure={onPartialFailure}
        />
      </MistRoot>,
    ));

    // Category count pills & select-all checkbox rendered for 22 items
    const countsText = document.body.querySelector('[data-batch-proposal-counts]')?.textContent || '';
    expect(countsText).toContain('订单草稿 · 18');
    expect(countsText).toContain('开发草稿 · 4');
    expect(document.body.textContent).toContain('全选（22 / 22）');

    // Scroll container bounded for >8 items
    const itemsBox = document.body.querySelector('[data-batch-proposal-items]') as HTMLElement;
    expect(itemsBox.style.overflowY).toBe('auto');

    // Trigger batch confirm: fails on #3 after confirming #1 and #2
    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('确认执行'))!;
    await act(async () => {
      confirmBtn.click();
    });

    expect(run).toHaveBeenCalledTimes(3);
    expect(onPartialFailure).toHaveBeenCalledWith(['p-order-1', 'p-order-2'], expect.stringContaining('第 3 条失败'));
    expect(document.body.textContent).toContain('批量确认已中止');
    expect(document.body.textContent).toContain('定位失败项');
    expect(document.body.querySelector('[data-batch-proposal-row="p-order-1"]')?.getAttribute('data-batch-proposal-status')).toBe('confirmed');
    expect(document.body.querySelector('[data-batch-proposal-row="p-order-2"]')?.getAttribute('data-batch-proposal-status')).toBe('confirmed');
    expect(document.body.querySelector('[data-batch-proposal-row="p-order-3"]')?.getAttribute('data-batch-proposal-status')).toBe('failed');
    expect(document.body.querySelector('[data-batch-proposal-row="p-order-3"]')?.textContent).toContain('PO-3 交期格式无效');
    expect(document.body.querySelector('[data-batch-proposal-progress]')?.textContent).toContain('已确认 2 / 22，第 3 条失败');
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('preserves failure banner, progress, confirmed rows, and retries only remaining items when parent shrinks proposals prop mid-run', async () => {
  const { BatchProposalConfirmDialog } = await import('./AgentProposalDialog');
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const state = createMistState({ id: () => 'id', now: '2026-12-11T00:00:00Z', actorName: 'Tester' }, 'empty');
  const initialProposals = Array.from({ length: 5 }, (_, i) => ({
    id: `p-live-${i + 1}`,
    ownerId: 'u',
    owner: '林舒',
    summary: [`保存开发草稿 L-${i + 1}`],
    state: 'pending' as const,
    createdAt: '2026-12-11T00:00:00Z',
    command: {
      type: 'development.saveDraft',
      payload: { values: { name: `实机款-${i + 1}`, style: `LIVE-${i + 1}` }, fileIds: [] },
    },
  }));

  let failThirdOnce = true;
  const executedIds: string[] = [];
  const onDone = vi.fn();
  const Host = () => {
    const [open, setOpen] = React.useState(true);
    const [pending, setPending] = React.useState(initialProposals);
    const revRef = React.useRef(20);
    const run = async (cmd: any) => {
      const id = String(cmd.payload.id);
      executedIds.push(id);
      if (id === 'p-live-3' && failThirdOnce) {
        failThirdOnce = false;
        throw new Error('第 3 条校验未通过');
      }
      revRef.current += 1;
      // 模拟真实 ApprovalsPage / XiaozhuNav：每确认一条即刻从父组件 proposals 列表移除
      setPending(prev => prev.filter(item => item.id !== id));
      return { revision: revRef.current };
    };
    return (
      <MistRoot>
        <BatchProposalConfirmDialog
          open={open}
          proposals={pending as any}
          state={state}
          busy={false}
          onClose={() => setOpen(false)}
          run={run}
          getRevision={() => revRef.current}
          onDone={onDone}
          onPartialFailure={confirmedIds => {
            const done = new Set(confirmedIds);
            setPending(prev => prev.filter(item => !done.has(item.id)));
          }}
        />
      </MistRoot>
    );
  };

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<Host />));
    const confirmBtn = () => Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('确认执行'))!;
    await act(async () => { confirmBtn().click(); });

    // 父组件已收缩掉 p-live-1 与 p-live-2，但弹窗仍完整保留 Banner、进度条、已确认行与失败行定位
    expect(document.body.textContent).toContain('批量确认已中止');
    expect(document.body.textContent).toContain('定位失败项');
    expect(document.body.querySelector('[data-batch-proposal-progress]')?.textContent).toContain('已确认 2 / 5，第 3 条失败');
    expect(document.body.querySelector('[data-batch-proposal-row="p-live-1"]')?.getAttribute('data-batch-proposal-status')).toBe('confirmed');
    expect(document.body.querySelector('[data-batch-proposal-row="p-live-2"]')?.getAttribute('data-batch-proposal-status')).toBe('confirmed');
    expect(document.body.querySelector('[data-batch-proposal-row="p-live-3"]')?.getAttribute('data-batch-proposal-status')).toBe('failed');
    expect(document.body.querySelector('[data-batch-proposal-row="p-live-3"]')?.textContent).toContain('第 3 条校验未通过');

    // 再次点击确认执行：仅执行剩余 3 条（p-live-3/4/5），不重复执行前 2 条
    await act(async () => { confirmBtn().click(); });
    expect(executedIds).toEqual(['p-live-1', 'p-live-2', 'p-live-3', 'p-live-3', 'p-live-4', 'p-live-5']);
    expect(onDone).toHaveBeenCalledWith('已批量确认 3 条草稿提议', ['p-live-3', 'p-live-4', 'p-live-5']);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('replaces unknown camelCase internal field keys with neutral Chinese label and enforces sync busyRef locks', async () => {
  const { proposalFieldLabel, BatchProposalConfirmDialog } = await import('./AgentProposalDialog');
  expect(proposalFieldLabel('patch.internalSecretCode')).toBe('补充项');
  const devChanges = proposalFieldChanges({ type: 'development.saveDraft', payload: { values: { internalCamelKey: 'x' } } } as any);
  expect(devChanges.rows[0].field).toBe('补充项');
  expect(devChanges.rows[0].value).toBe('x');
  const quoteChanges = proposalFieldChanges({ type: 'market.quotation.save', payload: { input: { internalQuoteFlag: true } } } as any);
  expect(quoteChanges.rows[0].field).toBe('补充项');
  const rfqChanges = proposalFieldChanges({ type: 'rfq.quote', payload: { input: { internalRfqKey: 'y' } } } as any);
  expect(rfqChanges.rows[0].field).toBe('补充项');
  const orderChanges = proposalFieldChanges({ type: 'order.create', payload: { internalOrderKey: 'z', lines: [] } } as any);
  expect(orderChanges.rows.find(r => r.path === 'internalOrderKey')?.field).toBe('补充项');

  // 单条提案确认锁：同步双点只调用一次，且 busy 时拒绝原因框禁用
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  let releaseRun!: () => void;
  const run = vi.fn(() => new Promise<void>(resolve => { releaseRun = resolve; }));
  const proposal: any = {
    id: 'p-lock', ownerId: 'u', owner: '林舒', summary: ['更新客户'], state: 'pending', createdAt: '2026-12-10T00:00:00Z',
    command: { type: 'customer.update', payload: { id: 'c1', patch: { city: '宁波' } } },
  };
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    act(() => root.render(<MistRoot><AgentProposalDialog proposal={proposal} scopeKey="s1" run={run} onClose={() => {}} onDone={() => {}} /></MistRoot>));
    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === '确认执行')!;
    await act(async () => {
      confirmBtn.click();
      confirmBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(1);
    const noteBox = document.body.querySelector('textarea[aria-label="拒绝原因"]') as HTMLTextAreaElement;
    expect(noteBox.disabled).toBe(true);
    await act(async () => { releaseRun(); });

    // 批量确认同步锁：双点只调用一次
    let releaseBatch!: () => void;
    const batchRun = vi.fn(() => new Promise(resolve => { releaseBatch = () => resolve({ revision: 2 }); }));
    const batchProposal: any = {
      id: 'p-b1', ownerId: 'u', owner: '林舒', summary: ['保存草稿'], state: 'pending', createdAt: '2026-12-10T00:00:00Z',
      command: { type: 'development.saveDraft', payload: { values: { name: '测试款' }, fileIds: [] } },
    };
    act(() => root.render(<MistRoot><BatchProposalConfirmDialog open proposals={[batchProposal]} onClose={() => {}} run={batchRun} onDone={() => {}} /></MistRoot>));
    const batchBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('确认执行'))!;
    await act(async () => {
      batchBtn.click();
      batchBtn.click();
    });
    expect(batchRun).toHaveBeenCalledTimes(1);
    await act(async () => { releaseBatch(); });
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('Wave 80 Red Team SF5: formats domestic and land transport modes in proposal field changes', () => {
  const land = proposalFieldChanges({ type: 'fulfillment.shipments.sourceTerms', payload: { orderId: 'o1', mode: 'land' } } as any);
  expect(land.rows.find(r => r.path === 'mode')?.value).toBe('汽运 / 陆运');
  const domestic = proposalFieldChanges({ type: 'fulfillment.shipments.sourceTerms', payload: { orderId: 'o1', mode: 'domestic' } } as any);
  expect(domestic.rows.find(r => r.path === 'mode')?.value).toBe('国内物流');
  const sea = proposalFieldChanges({ type: 'fulfillment.shipments.sourceTerms', payload: { orderId: 'o1', mode: 'sea' } } as any);
  expect(sea.rows.find(r => r.path === 'mode')?.value).toBe('海运');
  const air = proposalFieldChanges({ type: 'fulfillment.shipments.sourceTerms', payload: { orderId: 'o1', mode: 'air' } } as any);
  expect(air.rows.find(r => r.path === 'mode')?.value).toBe('空运');
});

it('W81-Fix-B: supports in-place recovery on uncertain batch confirm failure, P3 source checks, and data-ai-guide selectors', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const state = createMistState({ id: () => 'id', now: '2026-12-11T00:00:00Z', actorName: 'Tester' }, 'empty');
  state.customers.push({
    id: 'cust-1', code: 'C01', name: 'Nordic Loom', ownerId: 'u', country: 'UK', city: 'Leeds',
    industry: 'Apparel', owner: '林舒', grade: 'A', currency: 'USD', terms: 'T/T 30%',
    incoterm: 'FOB Shanghai', categories: 'Fabric', creditLimit: 50000, since: '2026-01-01',
  });
  state.orders.push({ id: 'o-1', code: 'SO-1', type: 'fabric', customerId: 'cust-1', season: '2026AW', currency: 'USD', due: '2026-12-30', ownerId: 'u', owner: '林舒', stage: 0, state: 'active' } as any);
  state.orderLines.push({ id: 'l-1', orderId: 'o-1', style: 'ST-1', name: 'Linen', qty: 100, unit: '米', price: 10, made: 0, qc: 0 } as any);
  state.orderLines.push({ id: 'l-2', orderId: 'o-1', style: 'ST-2', name: 'Wool', qty: 100, unit: '米', price: 12, made: 0, qc: 0 } as any);
  state.market.suppliers.push({ id: 'sup-1', code: 'SUP-1', name: 'Mill One', type: '面料厂', country: 'CN', status: 'active', contacts: [] } as any);
  state.email.accounts.push({ id: 'acc-real', label: 'Sales', address: 'sales@example.com', connection: 'imap' } as any);
  state.email.accounts.push({ id: 'acc-demo', label: 'Demo', address: 'demo@example.com', connection: 'example', example: true } as any);
  state.email.messages.push({ id: 'mail-real', accountId: 'acc-real', subject: 'PO confirm', example: false } as any);
  state.email.messages.push({ id: 'mail-ex', accountId: 'acc-demo', subject: 'Demo PO', example: true } as any);

  const mk = (id: string, type: string, payload: Record<string, unknown>) => ({
    id, ownerId: 'u', owner: '林舒', summary: [id], state: 'pending' as const, createdAt: '2026-12-11T00:00:00Z',
    command: { type, payload },
  });

  // P3 source-missing prechecks
  expect(isBatchConfirmableDraftProposal(mk('po-ok', 'fulfillment.procurement.save', { orderId: 'o-1', lineId: 'l-1', supplierId: 'sup-1' }), 'u', state)).toBe(true);
  expect(isBatchConfirmableDraftProposal(mk('po-bad-sup', 'fulfillment.procurement.save', { orderId: 'o-1', lineId: 'l-1', supplierId: 'missing' }), 'u', state)).toBe(false);
  expect(isBatchConfirmableDraftProposal(mk('po-bad-line', 'fulfillment.procurement.save', { orderId: 'o-1', lineId: 'missing', supplierId: 'sup-1' }), 'u', state)).toBe(false);
  expect(isBatchConfirmableDraftProposal(mk('batch-ok', 'fulfillment.procurement.saveBatch', { supplierId: 'sup-1', items: [{ orderId: 'o-1', lineId: 'l-1' }, { orderId: 'o-1', lineId: 'l-2' }] }), 'u', state)).toBe(true);
  expect(isBatchConfirmableDraftProposal(mk('batch-bad', 'fulfillment.procurement.saveBatch', { supplierId: 'sup-1', items: [{ orderId: 'o-1', lineId: 'l-1' }] }), 'u', state)).toBe(false);
  expect(isBatchConfirmableDraftProposal(mk('sup-new', 'market.supplier.save', { input: { name: 'New Mill', type: '面料厂' } }), 'u', state)).toBe(true);
  expect(isBatchConfirmableDraftProposal(mk('sup-missing', 'market.supplier.save', { id: 'missing', input: { name: 'New Mill', type: '面料厂' } }), 'u', state)).toBe(false);
  expect(isBatchConfirmableDraftProposal(mk('plan-ok', 'fulfillment.shippingPlans.save', { lines: [{ orderId: 'o-1', lineId: 'l-1', quantity: 10 }] }), 'u', state)).toBe(true);
  expect(isBatchConfirmableDraftProposal(mk('plan-bad-id', 'fulfillment.shippingPlans.save', { id: 'missing-plan', lines: [{ orderId: 'o-1', lineId: 'l-1', quantity: 10 }] }), 'u', state)).toBe(false);
  expect(isBatchConfirmableDraftProposal(mk('ord-mail-ok', 'order.create', { customerId: 'cust-1', currency: 'USD', governance: { confirmationEmailIds: ['mail-real'] }, lines: [{ qty: 10, price: 5 }] }), 'u', state)).toBe(true);
  expect(isBatchConfirmableDraftProposal(mk('ord-mail-missing', 'order.create', { customerId: 'cust-1', currency: 'USD', governance: { confirmationEmailIds: ['no-mail'] }, lines: [{ qty: 10, price: 5 }] }), 'u', state)).toBe(false);
  expect(isBatchConfirmableDraftProposal(mk('ord-mail-ex', 'order.create', { customerId: 'cust-1', currency: 'USD', governance: { confirmationEmailIds: ['mail-ex'] }, lines: [{ qty: 10, price: 5 }] }), 'u', state)).toBe(false);

  // Batch uncertain recovery + data-ai-guide selectors
  const p1 = mk('b1', 'development.saveDraft', { values: { name: '样衣1' }, fileIds: [] });
  const p2 = mk('b2', 'development.saveDraft', { values: { name: '样衣2' }, fileIds: [] });
  const uncertainErr = Object.assign(new Error('回执未收到'), { mistPendingCommand: { requestId: 'req-b2' } });
  const run = vi.fn(async (cmd: any) => {
    if (cmd.payload.id === 'b2') throw uncertainErr;
    return { revision: 2 };
  });
  const onRecoverOriginal = vi.fn(async () => true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(
      <MistRoot>
        <BatchProposalConfirmDialog
          open
          proposals={[p1, p2] as any}
          state={state}
          onClose={() => {}}
          run={run}
          onDone={() => {}}
          onRecoverOriginal={onRecoverOriginal}
        />
      </MistRoot>,
    ));
    expect(document.body.querySelector('[data-ai-guide="agent-proposal.batch-dialog"]')).not.toBeNull();
    const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!;
    expect(confirmBtn).not.toBeNull();
    await act(async () => { confirmBtn.click(); });
    expect(document.body.textContent).toContain('结果待核对');
    expect(confirmBtn.disabled).toBe(true);
    const recoverBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('核对原请求'))!;
    expect(recoverBtn).toBeTruthy();
    await act(async () => { recoverBtn.click(); });
    expect(onRecoverOriginal).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[data-batch-proposal-row="b2"]')?.getAttribute('data-batch-proposal-status')).toBe('confirmed');

    // Single dialog data-ai-guide selectors (high risk with password)
    const highProposal = mk('h1', 'finance.account.save', { name: '主账户', bankName: 'Test Bank', accountNo: '123456', currency: 'USD', openingDate: '2026-12-01', openingBalance: 0 });
    act(() => root.render(<MistRoot><AgentProposalDialog proposal={highProposal as any} state={state} run={vi.fn()} onClose={() => {}} onDone={() => {}} /></MistRoot>));
    expect(document.body.querySelector('[data-ai-guide="agent-proposal.dialog"]')).not.toBeNull();
    expect(document.body.querySelector('[data-ai-guide="agent-proposal.risk"]')).not.toBeNull();
    expect(document.body.querySelector('[data-ai-guide="agent-proposal.password"]')).not.toBeNull();
    expect(document.body.querySelector('[data-ai-guide="agent-proposal.confirm"]')).not.toBeNull();
    expect(document.body.querySelector('[data-ai-guide="agent-proposal.reject"]')).not.toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('W81-Fix-B red-team: clears uncertain deadlock on false/deterministic recovery error, closes when last recovered, and validates pending match', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  expect(pendingProposalConfirmMatches({ kind: 'command', command: { type: 'agent.proposal.confirm', payload: { id: 'p1' } } }, 'p1')).toBe(true);
  expect(pendingProposalConfirmMatches({ kind: 'command', command: { type: 'agent.proposal.confirm', payload: { id: 'p2' } } }, 'p1')).toBe(false);
  expect(pendingProposalConfirmMatches({ kind: 'command', command: { type: 'order.create', payload: { id: 'p1' } } }, 'p1')).toBe(false);

  const mk = (id: string) => ({
    id, ownerId: 'u', owner: '林舒', summary: [id], state: 'pending' as const, createdAt: '2026-12-11T00:00:00Z',
    command: { type: 'development.saveDraft', payload: { values: { name: id }, fileIds: [] } },
  });
  const uncertainErr = Object.assign(new Error('回执丢失'), { mistPendingCommand: { requestId: 'req-1' } });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    // 1. recovered === false clears uncertain deadlock and advises refresh
    const runFalse = vi.fn().mockRejectedValueOnce(uncertainErr);
    const recoverFalse = vi.fn(async () => false);
    act(() => root.render(<MistRoot><BatchProposalConfirmDialog open proposals={[mk('p1')] as any} onClose={() => {}} run={runFalse} onDone={() => {}} onRecoverOriginal={recoverFalse} /></MistRoot>));
    const confirmBtn1 = document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!;
    await act(async () => { confirmBtn1.click(); });
    expect(confirmBtn1.disabled).toBe(true);
    const recoverBtn1 = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('核对原请求'))!;
    await act(async () => { recoverBtn1.click(); });
    expect(recoverFalse).toHaveBeenCalledWith('p1');
    expect(document.body.textContent).toContain('暂未查到原回执，请刷新核对当前提议状态后再处理');
    expect(document.body.textContent).toContain('批量确认已中止');
    expect(confirmBtn1.disabled).toBe(false);

    // 2. Deterministic error on recover clears uncertain; Escape/onClose blocked while recovering
    act(() => root.render(<MistRoot><BatchProposalConfirmDialog open={false} proposals={[]} onClose={() => {}} run={vi.fn()} onDone={() => {}} /></MistRoot>));
    let rejectRecover!: (e: Error) => void;
    const onClose = vi.fn();
    const runDet = vi.fn().mockRejectedValueOnce(uncertainErr);
    const recoverDet = vi.fn(() => new Promise<boolean>((_, rej) => { rejectRecover = rej; }));
    act(() => root.render(<MistRoot><BatchProposalConfirmDialog open proposals={[mk('p2')] as any} onClose={onClose} run={runDet} onDone={() => {}} onRecoverOriginal={recoverDet} /></MistRoot>));
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!.click(); });
    await act(async () => { Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('核对原请求'))!.click(); });
    const cancelWhileRecovering = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === '取消') as HTMLButtonElement;
    expect(cancelWhileRecovering.disabled).toBe(true);
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { rejectRecover(new Error('业务校验未通过')); });
    expect(document.body.textContent).toContain('批量确认已中止');
    expect(document.body.textContent).toContain('业务校验未通过');
    expect(document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!.disabled).toBe(false);

    // 3. Recovering the final item calls onDone and onClose
    act(() => root.render(<MistRoot><BatchProposalConfirmDialog open={false} proposals={[]} onClose={() => {}} run={vi.fn()} onDone={() => {}} /></MistRoot>));
    const onDone = vi.fn();
    const onCloseDone = vi.fn();
    const runLast = vi.fn().mockRejectedValueOnce(uncertainErr);
    const recoverLast = vi.fn(async () => true);
    act(() => root.render(<MistRoot><BatchProposalConfirmDialog open proposals={[mk('p3')] as any} onClose={onCloseDone} run={runLast} onDone={onDone} onRecoverOriginal={recoverLast} /></MistRoot>));
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!.click(); });
    await act(async () => { Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('核对原请求'))!.click(); });
    expect(onDone).toHaveBeenCalledWith(expect.stringContaining('已核对并确认 1 条草稿提议'), ['p3']);
    expect(onCloseDone).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

describe('W149 AgentProposalDialog single proposal expectedRevision locking', () => {
  const mkProposal = (id: string) => ({
    id,
    state: 'pending' as const,
    owner: '测试员',
    ownerId: 'u1',
    createdAt: '2026-10-16T08:00:00Z',
    summary: [`提议 ${id}`],
    command: { type: 'development.saveDraft', payload: { draftId: 'd1', name: '样衣草稿' } },
  });

  it('captures open-time expectedRevision (including 0), retains on failure retry, re-captures on proposal switch, respects consumed > rule, and omits invalid revisions', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let rev: number | undefined = 0;
    const getRevision = () => rev;
    const run = vi.fn();
    const onDone = vi.fn();
    const onClose = vi.fn();
    const render = (proposal: ReturnType<typeof mkProposal> | undefined, scopeKey = 'ws-a:u1') => {
      const node = <React.StrictMode><MistRoot><AgentProposalDialog proposal={proposal as any} scopeKey={scopeKey} run={run} getRevision={getRevision} onDone={onDone} onClose={onClose} /></MistRoot></React.StrictMode>;
      return act(async () => { root.render(node); });
    };
    const clickBtn = (name: string) => act(async () => {
      Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === name)!.click();
    });
    try {
      // 1) StrictMode double mount + revision 0 captured at open, background bump to 3 ignored while open
      await render(mkProposal('p-zero'), 'ws-a:u1');
      rev = 3;
      await render(mkProposal('p-zero'), 'ws-a:u1');
      run.mockRejectedValueOnce(new Error('临时校验失败'));
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-zero' } }, { expectedRevision: 0 });
      expect(onClose).not.toHaveBeenCalled();

      // 2) Failure retains original open-time revision (0) on retry; success without receipt revision consumes 0
      run.mockResolvedValueOnce(undefined);
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-zero' } }, { expectedRevision: 0 });
      expect(onDone).toHaveBeenCalledTimes(1);

      // 3) Reopening at same stale consumed revision (0) omits expectedRevision; strictly greater (4) clears consumed and sends 4
      rev = 0;
      await render(mkProposal('p-stale'), 'ws-a:u1');
      run.mockResolvedValueOnce({ revision: 5 });
      await clickBtn('拒绝');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.reject', payload: { id: 'p-stale' } }, undefined);

      // 4) Next proposal sees monotonic receipt revision 5 even if parent prop is still 4
      rev = 4;
      await render(mkProposal('p-mono'), 'ws-a:u1');
      run.mockResolvedValueOnce({ revision: 6 });
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-mono' } }, { expectedRevision: 5 });

      // 5) Scope switch resets monotonic receipt & consumed refs; invalid revisions (-1 / NaN) stay single-arg
      rev = -1 as number;
      await render(mkProposal('p-neg'), 'ws-b:u1');
      run.mockResolvedValueOnce(undefined);
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-neg' } }, undefined);

      rev = 2;
      await render(mkProposal('p-two'), 'ws-b:u1');
      run.mockResolvedValueOnce(undefined);
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-two' } }, { expectedRevision: 2 });

      // 6) Consumed 2: reopen at 2 omits; advance strictly to 3 sends 3
      rev = 2;
      await render(mkProposal('p-consumed'), 'ws-b:u1');
      run.mockResolvedValueOnce(undefined);
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-consumed' } }, undefined);

      rev = 3;
      await render(mkProposal('p-fresh'), 'ws-b:u1');
      run.mockResolvedValueOnce(undefined);
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-fresh' } }, { expectedRevision: 3 });
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('W149-R2: handles NaN revision, same proposal.id across scope switch with getRevision, controlled revision prop, and A->B->A in-flight discard', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const clickBtn = (name: string) => act(async () => {
      Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === name)!.click();
    });
    try {
      // 1) True NaN revision via getRevision stays undefined (omitted)
      let rev: number | undefined = Number.NaN;
      const run = vi.fn().mockResolvedValue(undefined);
      const onDone = vi.fn();
      const onClose = vi.fn();
      const renderGetter = (scopeKey: string, id = 'same-id') => act(async () => {
        root.render(
          <React.StrictMode>
            <MistRoot>
              <AgentProposalDialog proposal={mkProposal(id) as any} scopeKey={scopeKey} run={run} getRevision={() => rev} onDone={onDone} onClose={onClose} />
            </MistRoot>
          </React.StrictMode>,
        );
      });
      await renderGetter('ws-nan:u1');
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'same-id' } }, undefined);

      // 2) Same proposal.id while scopeKey switches from ws-a (5) to ws-b (1) via getRevision: captures 1, never stale 5
      rev = 5;
      await renderGetter('ws-a:u1', 'same-id');
      rev = 1;
      await renderGetter('ws-b:u1', 'same-id');
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'same-id' } }, { expectedRevision: 1 });

      // 3) Controlled revision prop with explicit undefined stays single-arg (never leaks fallback)
      await act(async () => {
        root.render(
          <React.StrictMode>
            <MistRoot>
              <AgentProposalDialog proposal={mkProposal('p-ctrl') as any} scopeKey="ws-ctrl:u1" revision={undefined} run={run} onDone={onDone} onClose={onClose} />
            </MistRoot>
          </React.StrictMode>,
        );
      });
      await clickBtn('确认执行');
      expect(run).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-ctrl' } }, undefined);

      // 4) A -> B -> A in-flight decide is discarded cleanly by scopeEpochRef
      let resolveOld!: (v: unknown) => void;
      const runSlow = vi.fn(() => new Promise(r => { resolveOld = r; }));
      const onDoneEpoch = vi.fn();
      const onCloseEpoch = vi.fn();
      const renderEpoch = (scopeKey: string) => act(async () => {
        root.render(
          <React.StrictMode>
            <MistRoot>
              <AgentProposalDialog proposal={mkProposal('p-epoch') as any} scopeKey={scopeKey} revision={4} run={runSlow} onDone={onDoneEpoch} onClose={onCloseEpoch} />
            </MistRoot>
          </React.StrictMode>,
        );
      });
      await renderEpoch('ws-A:u1');
      await clickBtn('确认执行');
      await renderEpoch('ws-B:u1');
      await renderEpoch('ws-A:u1');
      await act(async () => { resolveOld({ revision: 99 }); });
      expect(onDoneEpoch).not.toHaveBeenCalled();
      expect(onCloseEpoch).not.toHaveBeenCalled();

      // 5) Controlled revision prop is strictly single source of truth:
      //    receipt { revision: 9 } MUST NOT override parent dropping revision to undefined.
      const runCtrl = vi.fn().mockResolvedValueOnce({ revision: 9 }).mockResolvedValueOnce(undefined);
      const renderCtrl = (id: string, revision: number | undefined) => act(async () => {
        root.render(
          <React.StrictMode>
            <MistRoot>
              <AgentProposalDialog proposal={mkProposal(id) as any} scopeKey="ws-single:u1" revision={revision} run={runCtrl} onDone={() => {}} onClose={() => {}} />
            </MistRoot>
          </React.StrictMode>,
        );
      });
      await renderCtrl('p-c1', 5);
      await clickBtn('确认执行');
      expect(runCtrl).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-c1' } }, { expectedRevision: 5 });
      await renderCtrl('p-c2', undefined);
      await clickBtn('确认执行');
      expect(runCtrl).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-c2' } }, undefined);

      // 6) Uncontrolled mode with no environment revision must NOT record a phantom receipt revision.
      const runUnc = vi.fn().mockResolvedValueOnce({ revision: 7 }).mockResolvedValueOnce(undefined);
      const renderUnc = (id: string) => act(async () => {
        root.render(
          <React.StrictMode>
            <MistRoot>
              <AgentProposalDialog proposal={mkProposal(id) as any} scopeKey="ws-unc:u1" run={runUnc} onDone={() => {}} onClose={() => {}} />
            </MistRoot>
          </React.StrictMode>,
        );
      });
      await renderUnc('p-u1');
      await clickBtn('确认执行');
      expect(runUnc).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-u1' } }, undefined);
      await renderUnc('p-u2');
      await clickBtn('确认执行');
      expect(runUnc).toHaveBeenLastCalledWith({ type: 'agent.proposal.confirm', payload: { id: 'p-u2' } }, undefined);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('Track C P1-1: marks removed, non-pending, taskBlocked, and unavailable proposals as skipped instead of falling back to stale snapshots', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const mk = (id: string, extra: Record<string, unknown> = {}) => ({
      id, ownerId: 'u', owner: '林舒', summary: [`草稿 ${id}`], state: 'pending' as const, createdAt: '2026-12-20T00:00:00Z',
      command: { type: 'development.saveDraft', payload: { values: { name: id }, fileIds: [] } },
      ...extra,
    });
    const pValid = mk('p-valid');
    const pRemoved = mk('p-removed');
    const pConfirmed = mk('p-confirmed');
    const pBlocked = mk('p-blocked');
    const pUnavailable = mk('p-unavail');

    const run = vi.fn(async () => ({ revision: 10 }));
    const onDone = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      // Open with all 5 proposals pending
      act(() => root.render(
        <MistRoot>
          <BatchProposalConfirmDialog open proposals={[pValid, pRemoved, pConfirmed, pBlocked, pUnavailable] as any} onClose={() => {}} run={run} onDone={onDone} />
        </MistRoot>,
      ));

      // Live workspace updates before user clicks confirm:
      // - pRemoved disappears from live list
      // - pConfirmed becomes 'confirmed'
      // - pBlocked gets taskBlocked
      // - pUnavailable gets unavailable: true
      act(() => root.render(
        <MistRoot>
          <BatchProposalConfirmDialog
            open
            proposals={[
              pValid,
              mk('p-confirmed', { state: 'confirmed' }),
              mk('p-blocked', { taskBlocked: '原任务已取消' }),
              mk('p-unavail', { unavailable: true }),
            ] as any}
            onClose={() => {}}
            run={run}
            onDone={onDone}
          />
        </MistRoot>,
      ));

      expect(document.body.querySelector('[data-batch-proposal-row="p-removed"]')?.getAttribute('data-batch-proposal-status')).toBe('skipped');
      expect(document.body.querySelector('[data-batch-proposal-row="p-confirmed"]')?.getAttribute('data-batch-proposal-status')).toBe('skipped');
      expect(document.body.querySelector('[data-batch-proposal-row="p-blocked"]')?.getAttribute('data-batch-proposal-status')).toBe('skipped');
      expect(document.body.querySelector('[data-batch-proposal-row="p-unavail"]')?.getAttribute('data-batch-proposal-status')).toBe('skipped');
      expect(document.body.textContent).toContain('状态已变化，已跳过');
      expect(document.body.textContent).toContain('原任务已取消');
      expect(document.body.textContent).toContain('提议暂不可执行，已跳过');

      const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!;
      await act(async () => { confirmBtn.click(); });

      // ONLY p-valid is executed
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0][0]).toEqual({ type: 'agent.proposal.confirm', payload: { id: 'p-valid' } });
      expect(onDone).toHaveBeenCalledWith(expect.stringContaining('1 条草稿提议'), ['p-valid']);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
