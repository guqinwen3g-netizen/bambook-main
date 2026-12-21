// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getAllByRole,getByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {ModuleEditorSpec} from './ModuleWorkbench';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:{id:'workspace'} as {id:string;revision?:number},denied:new Set<string>(),saving:false,pending:null,uploadFile:vi.fn(),downloadFile:vi.fn(),recover:vi.fn()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
vi.mock('../../runtime/auth',()=>{const session=()=>({user:{id:'buyer',displayName:'Buyer'},sessionKey:'s',hasPermission:(p:string)=>!store.denied.has(p)});return{useMistSession:session,useOptionalMistSession:session};});
import {RfqLedger,rfqLedgerExport} from './SourcingRequests';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;const open=vi.fn(),run=vi.fn(),go=vi.fn();
const now='2026-11-14T01:00:00Z';
beforeEach(()=>{
 open.mockReset();run.mockReset();go.mockReset();store.downloadFile.mockReset();store.uploadFile.mockReset();store.denied=new Set();
 const state=createMistState({id:()=>crypto.randomUUID(),now,actorName:'Buyer'},'empty');
 state.orders=[{id:'order',code:'SO-G-1',type:'garment',customer:'Customer',ownerId:'buyer',governance:{status:'approved',contract:{kind:'external'}}}] as any;
 state.orderLines=[{id:'line',orderId:'order',name:'Coat',style:'C-01',qty:80,unit:'件',price:80} as any];
 state.market.suppliers=[{id:'supplier',code:'S',name:'Factory',type:'成衣加工',status:'active',contacts:[],fileIds:[],ratings:[]}] as any;
 state.rfqs=[{id:'rfq',code:'RFQ-1',orderId:'order',lineId:'line',kind:'processing',domain:'garment',description:'Coat CMT',quantity:80,unit:'件',currency:'CNY',due:'2099-01-31',destination:'Factory',deadline:'2099-01-10',supplierIds:['supplier'],quotes:[{id:'current',supplierId:'supplier',supplier:'Factory',declined:false,declineReason:'',price:131.25,currency:'CNY',moq:50,promisedDue:'2099-01-20',terms:'20% advance',validUntil:'2099-01-30',note:'',fileIds:['current-file'],at:now,actor:'Buyer'}],note:'',state:'open',createdAt:now,actor:'Buyer'}];
 state.files=[{id:'current-file',name:'Current quotation.pdf',mimeType:'application/pdf',size:5,storageKey:'current',createdAt:now}];store.state=state;
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(()=>{act(()=>root.unmount());host.remove();});
async function render(){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'procurement'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><RfqLedger state={store.state!} day="2026-11-14" domain="garment" needle="" can locked={false} loading={false} open={open} run={run} onPurchase={vi.fn()} onSupplier={vi.fn()}/></Nav.Provider></ToastProvider></MistRoot>));await act(async()=>getByRole(getByRole(host,'table',{name:'询价单列表'}),'row',{name:/RFQ-1/}).click());}
async function action(label:string){await act(async()=>getAllByRole(document.body,'button',{name:label,exact:true}).at(-1)!.click());return open.mock.calls.at(-1)![0] as ModuleEditorSpec;}
it('exports RFQs from the current domain, exact source and search rather than purchase orders',()=>{
 const state=store.state!,r=state.rfqs[0];state.rfqs.push({...r,id:'fabric',code:'RFQ-F',domain:'fabric'},{...r,id:'other-line',code:'RFQ-OTHER',lineId:'other-line'},{...r,id:'other-search',code:'RFQ-UNMATCHED',description:'Buttons',quotes:[]});
 state.fulfillment.purchases.push({id:'purchase',code:'PO-UNRELATED'} as any);
 const data=rfqLedgerExport(state,'garment','coat','2026-11-14','line');
 expect(data.name).toBe('询价台账');expect(data.rows).toHaveLength(1);expect(data.rows[0].slice(0,5)).toEqual(['RFQ-1','SO-G-1 · C-01','Coat CMT',80,'件']);
 expect(data.rows.flat()).not.toContain('PO-UNRELATED');
});
it('exports the current quoted price and currency while retaining the frozen award source',()=>{
 const state=store.state!,r=state.rfqs[0];r.quotes.unshift({...r.quotes[0],id:'old',price:1,supersededAt:now});
 r.state='awarded';r.award={quoteId:'current',supplierId:'supplier',supplier:'Factory',reason:'Reviewed',flags:[],purchaseId:'po',purchaseCode:'PO-42',at:now,actor:'Buyer'};
 const data=rfqLedgerExport(state,'garment','factory','2026-11-14');const record=Object.fromEntries(data.headers.map((key,i)=>[key,data.rows[0][i]]));
 expect(record).toMatchObject({'已报家数':1,'受邀家数':1,'最低报价':131.25,'币种':'CNY','中标供应商':'Factory','生成采购单':'PO-42'});
});
it('exports no rows for an unmatched search or another source',()=>{
 expect(rfqLedgerExport(store.state!,'garment','unmatched','2026-11-14').rows).toEqual([]);
 expect(rfqLedgerExport(store.state!,'garment','','2026-11-14','unavailable-line').rows).toEqual([]);
});
it('keeps uploaded quotation references on the quote command',async()=>{
 await render();const spec=await action('登记报价');expect(spec.fields.find(f=>f.key==='files')?.type).toBe('files');
 expect(spec.sections?.find(s=>s.id==='delivery')?.fields).toContain('files');
 await spec.submit({supplierId:'supplier',price:'131.25',currency:'CNY',moq:'50',promisedDue:'2099-01-20',terms:'20% advance',validUntil:'2099-01-30',note:'Revised offer',files:'current-file,another-file'});
 expect(run.mock.calls.at(-1)![0]).toMatchObject({type:'rfq.quote',payload:{id:'rfq',supplierId:'supplier',price:'131.25',fileIds:['current-file','another-file']}});
});
it('keeps an optional refusal source separate from the refusal reason',async()=>{
 await render();const spec=await action('登记谢绝');expect(spec.fields.find(f=>f.key==='files')?.type).toBe('files');
 await spec.submit({supplierId:'supplier',declineReason:'No capacity',files:'refusal-file'});
 expect(run.mock.calls.at(-1)![0]).toMatchObject({type:'rfq.quote',payload:{declined:true,declineReason:'No capacity',fileIds:['refusal-file']}});
});
it('shows current and superseded originals but does not reveal an unavailable file name',async()=>{
 const r=store.state!.rfqs[0];r.quotes.unshift({...r.quotes[0],id:'old',fileIds:['old-file','unavailable-file'],price:130,supersededAt:now});
 store.state!.files.push({id:'old-file',name:'Previous quotation.pdf',mimeType:'application/pdf',size:5,storageKey:'old',createdAt:now});
 await render();expect(getAllByRole(document.body,'button',{name:'Current quotation.pdf',exact:true}).length).toBeGreaterThan(0);expect(getAllByRole(document.body,'button',{name:'Previous quotation.pdf',exact:true}).length).toBeGreaterThan(0);
 expect(document.body.textContent).toContain('1份附件不可读');expect(queryByRole(document.body,'button',{name:'unavailable-file'})).toBeNull();expect(run).not.toHaveBeenCalled();
});
it('shows a clear-filter action in empty search state and triggers onClearFilter',async()=>{
 const clear=vi.fn();
 act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'procurement'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><RfqLedger state={store.state!} day="2026-11-14" domain="garment" needle="no-match-keyword" can locked={false} loading={false} open={open} run={run} onPurchase={vi.fn()} onSupplier={vi.fn()} onClearFilter={clear}/></Nav.Provider></ToastProvider></MistRoot>));
 const btn=getByRole(host,'button',{name:'清除筛选'});
 await act(async()=>btn.click());
 expect(clear).toHaveBeenCalledTimes(1);
});
it('S7: requires a new due date when reopening an RFQ whose original due date has passed, and omits unchanged due',async()=>{
 const r=store.state!.rfqs[0];r.state='cancelled';r.cancelled={reason:'paused',at:now,actor:'Buyer'};r.due='2026-11-01';
 await render();const expiredSpec=await action('重开询价');
 const dueField=expiredSpec.fields.find(f=>f.key==='due')!;
 expect(dueField.required).toBe(true);
 expect(expiredSpec.initialValues.due).toBe('');
 await expiredSpec.submit({deadline:'2026-11-20',due:'2026-11-30',reason:'revived'});
 expect(run.mock.calls.at(-1)![0]).toEqual({type:'rfq.reopen',payload:{id:'rfq',deadline:'2026-11-20',due:'2026-11-30',reason:'revived'}});

 r.due='2099-01-31';
 await render();const futureSpec=await action('重开询价');
 expect(futureSpec.fields.find(f=>f.key==='due')!.required).toBe(false);
 expect(futureSpec.initialValues.due).toBe('2099-01-31');
 await futureSpec.submit({deadline:'2099-01-10',due:'2099-01-31',reason:'revived'});
 expect(run.mock.calls.at(-1)![0]).toEqual({type:'rfq.reopen',payload:{id:'rfq',deadline:'2099-01-10',reason:'revived'}});
});
it('formats dev award price and guards email compose when no pending recipients have emails',async()=>{
 const r=store.state!.rfqs[0];r.devId='dev-1';r.orderId='';r.lineId='';r.state='awarded';
 r.award={quoteId:'current',supplierId:'supplier',supplier:'Factory',reason:'ok',flags:[],purchaseId:'',purchaseCode:'',at:now,actor:'Buyer',price:1234.5,currency:'CNY'};
 await render();
 expect(document.body.textContent).toContain('1,234.50 CNY/件');
 const emailBtn=getByRole(document.body,'button',{name:'用邮箱发询价函'}) as HTMLButtonElement;
 expect(emailBtn.disabled).toBe(true);

 r.state='open';delete r.award;r.quotes=[];
 await render();
 const pendingNoEmailBtn=getByRole(document.body,'button',{name:'用邮箱发询价函'}) as HTMLButtonElement;
 expect(pendingNoEmailBtn.disabled).toBe(true);
 expect(pendingNoEmailBtn.getAttribute('title')).toContain('未填邮箱');
});

it('W108: paginates RFQ ledger at 20/page with filter reset 42->3/3->22->1/2 and immutable clamp 22->20->21->1/2', async () => {
 const base = store.state!.rfqs[0];
 const grp = Array.from({ length: 22 }, (_, i) => ({
  ...base,
  id: `rfq-grp-${i + 1}`,
  code: `RFQ-G-${String(i + 1).padStart(3, '0')}`,
  description: `GRP外套-${String(i + 1).padStart(3, '0')}`,
  deadline: `2099-01-${String((i % 28) + 1).padStart(2, '0')}`,
 }));
 const oth = Array.from({ length: 20 }, (_, i) => ({
  ...base,
  id: `rfq-oth-${i + 1}`,
  code: `RFQ-O-${String(i + 1).padStart(3, '0')}`,
  description: `OTH衬衫-${String(i + 1).padStart(3, '0')}`,
  deadline: `2099-02-${String((i % 28) + 1).padStart(2, '0')}`,
 }));
 const renderWith = async (nextState: MistState, needle = '') => {
  store.state = nextState;
  await act(async () => root.render(
   <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'procurement' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
    <RfqLedger state={nextState} day="2026-11-14" domain="garment" needle={needle} can locked={false} loading={false} open={open} run={run} onPurchase={vi.fn()} onSupplier={vi.fn()} />
   </Nav.Provider></ToastProvider></MistRoot>
  ));
 };
 const table = () => getByRole(host, 'table', { name: '询价单列表' });
 const dataRows = () => getAllByRole(table(), 'row').slice(1);

 await renderWith({ ...store.state!, rfqs: [...grp, ...oth] });
 expect(host.textContent).toContain('询价比价 · 42');
 expect(dataRows()).toHaveLength(20);
 expect(table().textContent).toContain('1 / 3');
 await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
 await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
 expect(dataRows()).toHaveLength(2);
 expect(table().textContent).toContain('3 / 3');

 // Filter 42 -> 22: must reset to 1/2
 await renderWith({ ...store.state!, rfqs: [...grp, ...oth] }, 'grp外套');
 expect(dataRows()).toHaveLength(20);
 expect(table().textContent).toContain('1 / 2');

 // Immutable clamp: 2/2 -> shrink 22->20 (hide pager) -> grow 21 (stay 1/2)
 await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
 expect(table().textContent).toContain('2 / 2');
 await renderWith({ ...store.state!, rfqs: [...grp.slice(0, 20), ...oth] }, 'grp外套');
 expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
 await renderWith({ ...store.state!, rfqs: [...grp.slice(0, 21), ...oth] }, 'grp外套');
 expect(dataRows()).toHaveLength(20);
 expect(table().textContent).toContain('1 / 2');
});

it('W110: adds safe bottom clearance on detail, avoids duplicate email disabled reason, and derives fields on source selection without leaking or clobbering', async () => {
 const state = store.state!;
 state.orders = [
  { id: 'order', code: 'SO-G-1', type: 'garment', customer: 'Customer', ownerId: 'buyer', due: '2099-02-10', governance: { status: 'approved', contract: { kind: 'external', deliveryPlace: '上海仓库' } } },
  { id: 'order-2', code: 'SO-G-2', type: 'garment', customer: 'Customer B', ownerId: 'buyer', due: '2099-03-15', governance: { status: 'approved', contract: { kind: 'external', deliveryPlace: '苏州工厂' } } },
  { id: 'order-3', code: 'SO-G-3', type: 'garment', customer: 'Customer C', ownerId: 'buyer', due: '', governance: { status: 'approved', contract: { kind: 'external', deliveryPlace: '' } } },
 ] as any;
 state.orderLines = [
  { id: 'line', orderId: 'order', name: ' Coat ', style: 'C-01', qty: 80, unit: '件', price: 80, due: ' 2099-02-01 ' },
  { id: 'line-2', orderId: 'order-2', name: 'Jacket', style: 'J-02', qty: 120, unit: '套', price: 95 },
  { id: 'line-3', orderId: 'order-3', name: 'Vest', style: 'V-03', qty: 0, unit: '', price: 60 },
 ] as any;
 state.devs = [
  { id: 'dev-1', code: 'DEV-1', name: 'Spring Trench', due: '2099-04-01', values: { domain: 'garment' } },
  { id: 'dev-2', code: 'DEV-2', name: 'Autumn Cape', due: '', values: { domain: 'garment' } },
 ] as any;

 await render();
 const detailEl = host.querySelector('[data-rfq-detail="rfq"]') as HTMLElement;
 expect(detailEl.style.paddingBottom).toBe('84px');
 expect(detailEl.style.scrollMarginBottom).toBe('96px');

 // All suppliers already quoted -> email button disabled with tooltip only, no duplicate data-action-reasons line
 const emailBtn = getByRole(detailEl, 'button', { name: '用邮箱发询价函' }) as HTMLButtonElement;
 expect(emailBtn.disabled).toBe(true);
 expect(emailBtn.getAttribute('title')).toBe('无待报价供应商');
 expect(detailEl.textContent).not.toContain('用邮箱发询价函：无待报价供应商');

 // Open createSpec and verify source derive auto-fills line fields and trims whitespace
 const spec = await action('发起询价');
 expect(spec.derive).toBeDefined();
 const filledLine1 = { ...spec.initialValues, ...spec.derive!('source', 'line:line', spec.initialValues) };
 expect(filledLine1).toMatchObject({ description: 'Coat', quantity: 80, unit: '件', due: '2099-02-01', destination: '上海仓库' });

 // StrictMode double invocation with same input must be idempotent
 const replayLine1 = { ...spec.initialValues, ...spec.derive!('source', 'line:line', spec.initialValues) };
 expect(replayLine1).toMatchObject({ description: 'Coat', quantity: 80, unit: '件', due: '2099-02-01', destination: '上海仓库' });

 // Switching line:A -> line:B with missing deliveryPlace/due/qty=0 clears auto-derived fields
 const clearedLine3 = { ...filledLine1, ...spec.derive!('source', 'line:line-3', filledLine1) };
 expect(clearedLine3).toMatchObject({ description: 'Vest', quantity: '', unit: '件', due: '', destination: '' });

 // Switching line:A -> dev:D (without due) clears quantity/destination/due and updates description
 const backToLine2 = { ...clearedLine3, ...spec.derive!('source', 'line:line-2', clearedLine3) };
 expect(backToLine2).toMatchObject({ description: 'Jacket', quantity: 120, unit: '套', due: '2099-03-15', destination: '苏州工厂' });
 const toDevNoDue = { ...backToLine2, ...spec.derive!('source', 'dev:dev-2', backToLine2) };
 expect(toDevNoDue).toMatchObject({ description: 'Autumn Cape', quantity: '', unit: '件', due: '', destination: '' });

 // Switching to '' clears all still-auto fields
 const clearedEmpty = { ...toDevNoDue, ...spec.derive!('source', '', toDevNoDue) };
 expect(clearedEmpty).toMatchObject({ description: '', quantity: '', unit: '件', due: '', destination: '' });

 // Manual edit on destination (even if matching another order's deliveryPlace) must be preserved when switching to line:3 or dev:2
 const seededLine1 = { ...clearedEmpty, ...spec.derive!('source', 'line:line', clearedEmpty) };
 const manuallyEdited = { ...seededLine1, destination: '苏州工厂', description: 'Custom Spec', quantity: 999 };
 const afterLine3 = { ...manuallyEdited, ...spec.derive!('source', 'line:line-3', manuallyEdited) };
 expect(afterLine3).toMatchObject({ description: 'Custom Spec', quantity: 999, destination: '苏州工厂', unit: '件', due: '' });
 const afterDev2 = { ...afterLine3, ...spec.derive!('source', 'dev:dev-2', afterLine3) };
 expect(afterDev2).toMatchObject({ description: 'Custom Spec', quantity: 999, destination: '苏州工厂', unit: '件', due: '' });

 // Selecting a dev with due on fresh initialValues fills description & due
 const devSpec = await action('发起询价');
 const filledDev = { ...devSpec.initialValues, ...devSpec.derive!('source', 'dev:dev-1', devSpec.initialValues) };
 expect(filledDev).toMatchObject({ description: 'Spring Trench', due: '2099-04-01', quantity: '', destination: '' });

 // initialValues.due prefers line.due over order.due when sourceLineId is provided
 await act(async () => root.render(
  <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'procurement' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
   <RfqLedger state={state} day="2026-11-14" domain="garment" needle="" can locked={false} loading={false} sourceLineId="line" open={open} run={run} onPurchase={vi.fn()} onSupplier={vi.fn()} />
  </Nav.Provider></ToastProvider></MistRoot>,
 ));
 const presetSpec = await action('发起询价');
 expect(presetSpec.initialValues).toMatchObject({ source: 'line:line', description: 'Coat', quantity: 80, unit: '件', due: '2099-02-01', destination: '上海仓库' });
});

it('W146: locks open-moment expectedRevision across background advances, retries, 0 boundary, monotonic consumption, legacy mock, and scope changes', async () => {
 try {
  // 1) Legacy mock without revision keeps single-arg run(command)
  store.workspace = { id: 'workspace' };
  run.mockResolvedValue({ result: { id: 'rfq' } });
  await render();
  const legacySpec = await action('登记报价');
  await legacySpec.submit({ supplierId: 'supplier', price: '100', currency: 'CNY', moq: '10', promisedDue: '2099-01-20', terms: 'T/T', validUntil: '2099-01-30', note: '', files: '' });
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // 2) revision === 0 boundary is locked explicitly
  store.workspace = { id: 'workspace', revision: 0 };
  await render();
  const zeroSpec = await action('修改需求');
  await zeroSpec.submit({ quantity: '90', due: '2099-01-31', deadline: '2099-01-10', reason: 'zero' });
  expect(run.mock.calls.at(-1)).toEqual([
   expect.objectContaining({ type: 'rfq.update' }),
   { expectedRevision: 0 },
  ]);

  // 3) Consumed revision 0 is not reused on stale revision 0, clears only on strictly > 0
  const stillZeroSpec = await action('取消询价');
  await stillZeroSpec.submit({ reason: 'still-zero' });
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // 4) Open at revision 5, background advances to 6 -> submit & failed retry STILL send 5
  store.workspace = { id: 'workspace', revision: 5 };
  await render();
  const lockedSpec = await action('登记报价');
  store.workspace = { id: 'workspace', revision: 6 };
  await render();
  run.mockRejectedValueOnce(new Error('conflict'));
  await expect(lockedSpec.submit({ supplierId: 'supplier', price: '101', currency: 'CNY', moq: '10', promisedDue: '2099-01-20', terms: 'T/T', validUntil: '2099-01-30', note: '', files: '' })).rejects.toThrow('conflict');
  expect(run.mock.calls.at(-1)).toEqual([
   expect.objectContaining({ type: 'rfq.quote' }),
   { expectedRevision: 5 },
  ]);
  run.mockResolvedValueOnce({ revision: 6, result: { id: 'rfq' } });
  await lockedSpec.submit({ supplierId: 'supplier', price: '101', currency: 'CNY', moq: '10', promisedDue: '2099-01-20', terms: 'T/T', validUntil: '2099-01-30', note: '', files: '' });
  expect(run.mock.calls.at(-1)).toEqual([
   expect.objectContaining({ type: 'rfq.quote' }),
   { expectedRevision: 5 },
  ]);

  // 5) Rollback of workspace.revision to 4 still keeps monotonic receipt revision 6
  store.state!.market.suppliers.push({ id: 'supplier-2', code: 'S2', name: 'Factory 2', type: '成衣加工', status: 'active', contacts: [], fileIds: [], ratings: [] } as any);
  store.workspace = { id: 'workspace', revision: 4 };
  await render();
  const monoSpec = await action('追加邀请');
  await monoSpec.submit({ 's:supplier-2': true });
  expect(run.mock.calls.at(-1)).toEqual([
   expect.objectContaining({ type: 'rfq.invite' }),
   { expectedRevision: 6 },
  ]);

  // 6) Stale spec closure is blocked after scope change (workspace switch)
  store.workspace = { id: 'workspace-2', revision: 2 };
  await render();
  await expect(lockedSpec.submit({ supplierId: 'supplier', price: '102', currency: 'CNY', moq: '10', promisedDue: '2099-01-20', terms: 'T/T', validUntil: '2099-01-30', note: '', files: '' })).rejects.toThrow('页面上下文已变更');
 } finally {
  store.workspace = { id: 'workspace' };
 }
});

it('W4-C P0-3: masks prices across list, comparison table, history, award banner, and export when priceMasked or read-price permission absent', async () => {
  const s = store.state!;
  const r = s.rfqs[0];
  r.priceMasked = true;
  r.quotes = [
    { ...r.quotes[0], id: 'hist-1', price: 0, supersededAt: now },
    { ...r.quotes[0], id: 'cur-1', price: 0 },
  ];
  r.state = 'awarded';
  r.award = { quoteId: 'cur-1', supplierId: 'supplier', supplier: 'Factory', reason: '已审核', flags: [], purchaseId: 'po', purchaseCode: 'PO-99', at: now, actor: 'Buyer' };
  store.denied.add('procurement:write');
  store.denied.add('reports:admin');

  await render();
  const listTable = getByRole(host, 'table', { name: '询价单列表' });
  expect(listTable.textContent).toContain('已隐藏');
  expect(listTable.textContent).not.toContain('0 CNY');
  expect(document.body.textContent).not.toContain('0 CNY');
  const cmpTable = getByRole(document.body, 'table', { name: 'RFQ-1 比价' });
  expect(cmpTable.textContent).toContain('已隐藏');
  expect(cmpTable.textContent).toContain('—');
  expect(cmpTable.textContent).not.toContain('最低');
  expect(queryByRole(cmpTable, 'button', { name: /选定|定标/ })).toBeNull();

  // Ledger export with priceMasked or canSeePrice=false outputs 已隐藏
  const expMasked = rfqLedgerExport(s, 'garment', '', '2026-11-14', undefined, false);
  const rec = Object.fromEntries(expMasked.headers.map((k, i) => [k, expMasked.rows[0][i]]));
  expect(rec['最低报价']).toBe('已隐藏');
  const expMaskedFlag = rfqLedgerExport(s, 'garment', '', '2026-11-14', undefined, true);
  const recFlag = Object.fromEntries(expMaskedFlag.headers.map((k, i) => [k, expMaskedFlag.rows[0][i]]));
  expect(recFlag['最低报价']).toBe('已隐藏');
});
