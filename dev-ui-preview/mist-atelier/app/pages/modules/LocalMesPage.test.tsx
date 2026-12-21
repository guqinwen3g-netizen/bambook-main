// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState} from '../../../../../server/src/shared/mistWorkspace';
import {Nav} from '../../nav';
import {LocalMesPage} from './LocalMesPage';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
const state=vi.hoisted(()=>({workspace:null as any,denyViews:new Set<string>(),sessionKey:'mes-s1',userId:'mes-u1'}));
vi.mock('../../runtime/auth',()=>{const useMistSession=()=>({sessionKey:state.sessionKey,user:{id:state.userId},canAccessView:(v:string)=>!state.denyViews.has(v)});return{useMistSession,useOptionalMistSession:useMistSession};});
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>state.workspace}));
let host:HTMLElement,root:Root;const go=vi.fn();
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
beforeEach(()=>{state.denyViews.clear();state.sessionKey='mes-s1';state.userId='mes-u1';const workspace=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T00:00:00Z',actorName:'业务'},'empty');state.workspace={state:workspace,loading:false,saving:false,pending:null,error:'',refresh:vi.fn()};go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
function render(id?:string){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'mes',id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><LocalMesPage/></Nav.Provider></ToastProvider></MistRoot>));}
it('shows empty local history from workspace without calling legacy services',()=>{render();expect(host.textContent).toContain('暂无加工记录');expect(host.textContent).not.toContain('读取失败');});
it('reads true processing receipts and returns to exact order and production sources',async()=>{state.workspace.state.fulfillment.purchases.push({id:'p',code:'PO-1',orderId:'o',lineId:'l',kind:'processing',supplier:'加工厂',description:'加工内容',quantity:10,received:12,unit:'件',due:'2026-10-13',state:'approved',destination:'实际地点',terms:'真实条款'});state.workspace.state.fulfillment.receipts.push({id:'r',purchaseId:'p',date:'2026-10-13',quantity:12,rejected:1,location:'实际地点',evidence:'实际交付凭据'});state.workspace.state.productions.push({id:'prod',sourcePurchaseId:'p'});state.workspace.state.orders.push({id:'o',code:'SO-1'});render();expect(host.textContent).toContain('数量差异');render('p');expect(host.querySelector('[data-mes-detail="p"]')).not.toBeNull();expect(host.textContent).toContain('12 / 10 件');expect(getByRole(document.body,'table',{name:'加工实际交付'}).textContent).toContain('实收 12 · 拒收 1 件');await act(async()=>getByRole(document.body,'button',{name:'返回来源条目'}).click());expect(go).toHaveBeenCalledWith('orders/detail','o',{orderLineId:'l',productionId:'prod'});await act(async()=>getByRole(document.body,'button',{name:'打开加工合同'}).click());expect(go).toHaveBeenCalledWith('procurement','p');});
it('offers processor and due-year filters once there is more than one value, and filters the list by them',async()=>{
 const p=(id:string,supplier:string,due:string)=>({id,code:'PO-'+id,orderId:'o',lineId:'l',kind:'processing',supplier,description:'加工内容',quantity:10,received:0,unit:'件',due,state:'approved',destination:'实际地点',terms:'真实条款'});
 state.workspace.state.fulfillment.purchases.push(p('a','甲加工厂','2025-11-01'),p('b','乙加工厂','2026-10-20'),p('c','乙加工厂','2025-12-01'));state.workspace.state.orders.push({id:'o',code:'SO-1'});
 render();
 const choose=async(chip:string,option:string)=>{const trigger=[...host.querySelectorAll('button[aria-haspopup="menu"]')].find(b=>b.textContent?.includes(chip)) as HTMLButtonElement;expect(trigger,chip).toBeTruthy();await act(async()=>trigger.click());const item=[...document.querySelectorAll('[role="menuitemradio"]')].find(b=>b.textContent?.trim()===option) as HTMLButtonElement;expect(item,option).toBeTruthy();await act(async()=>item.click());};
 const codes=()=>['PO-a','PO-b','PO-c'].filter(c=>getByRole(host,'table',{name:'历史加工记录'}).textContent?.includes(c));
 expect(codes()).toEqual(['PO-a','PO-b','PO-c']);
 await choose('加工方','乙加工厂');expect(codes()).toEqual(['PO-b','PO-c']);
 await choose('交期年份','2025 年');expect(codes()).toEqual(['PO-c']);
});
it('hides the processor and year filters when there is only one of each',()=>{
 state.workspace.state.fulfillment.purchases.push({id:'a',code:'PO-a',orderId:'o',lineId:'l',kind:'processing',supplier:'甲加工厂',description:'加工内容',quantity:10,received:0,unit:'件',due:'2026-10-20',state:'approved',destination:'实际地点',terms:'真实条款'});
 render();
 const chips=[...host.querySelectorAll('button[aria-haspopup="menu"]')].map(b=>b.textContent||'');
 expect(chips.some(t=>t.includes('加工方'))).toBe(false);expect(chips.some(t=>t.includes('交期年份'))).toBe(false);
});
/** H10：数量差异同时覆盖短交与超耗；短交但仍在交付中的合同仍算履行中。 */
const contract=(id:string,quantity:number,received:number,extra:Record<string,unknown>={})=>({id,code:'PO-'+id,orderId:'o',lineId:'l',domain:'fabric' as const,kind:'processing' as const,supplier:'染整厂',description:'染整加工',quantity,received,unit:'米',due:'2026-12-20',state:'approved' as const,destination:'上海仓',terms:'月结30天',...extra});
const stageCount=(label:string)=>{const item=[...host.querySelectorAll('button')].find(b=>b.textContent?.includes(label));return Number((item?.textContent||'').replace(/[^\d]/g,''));};
it('counts over-allowance loss as a quantity variance, including a short delivery still in progress',()=>{
 const s=state.workspace.state;
 // 染整加工单：投入来料 / 回交成品 / 约定损耗，按 fabricStageBalance 的口径与采购详情一致。
 const feed=(processingId:string,accepted:number)=>{
  s.fulfillment.purchases.push({id:'g-'+processingId,code:'PO-g-'+processingId,orderId:'o',lineId:'l',domain:'fabric',kind:'material',materialKind:'greige',supplier:'织造厂',description:'坯布',quantity:accepted,received:accepted,unit:'米',price:65,currency:'CNY',due:'2026-11-10',state:'approved',destination:'染整厂',terms:''} as any);
  s.fulfillment.receipts.push({id:'r-'+processingId,purchaseId:'g-'+processingId,date:'2026-12-01',quantity:accepted,rejected:0,location:'染厂',evidence:'点收',materialDelivery:{contractId:processingId,orderId:'o',lineId:'l',supplierId:'w',supplier:'织造厂',receiverId:'sales',receiver:'业务',receivingChecks:[{id:'c-'+processingId,acceptedQuantity:String(accepted),rejectedQuantity:'0',previousQuantity:'0',previousRejected:'0',at:'2026-12-01T00:00:00Z',actorId:'sales',actor:'业务',evidence:'点收'}]}} as any);
 };
 // 实机 PO-2026-00004 口径：2100 投入 / 1950 回交 / 约定 5% → 实际 7.14%，短交且超耗。
 s.fulfillment.purchases.push(contract('short',2000,1950,{stageTerms:{lossPercent:5}}));feed('short',2100);
 // 交满合同数量但损耗仍超约定：2106 投入 / 2000 回交 → 5.03%。
 s.fulfillment.purchases.push(contract('full',2000,2000,{stageTerms:{lossPercent:5}}));feed('full',2106);
 // 未超耗且交满：2100 投入 / 2000 回交 → 4.76%，已交付。
 s.fulfillment.purchases.push(contract('ok',2000,2000,{stageTerms:{lossPercent:5}}));feed('ok',2100);
 render();
 expect(stageCount('数量差异')).toBe(2);
 expect(stageCount('已交付')).toBe(1);
 expect(stageCount('履行中')).toBe(0);
});
it('treats a short delivery as open until the contract is finally settled, then as a quantity variance',()=>{
 const s=state.workspace.state;
 s.fulfillment.purchases.push(contract('open',2000,1950),contract('closed',2000,1950));
 render();
 expect(stageCount('履行中')).toBe(2);expect(stageCount('数量差异')).toBe(0);
 s.payables={settlements:[{id:'st',purchaseId:'closed',state:'confirmed',final:true,disputes:[]} as any]} as any;
 act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'mes'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><LocalMesPage/></Nav.Provider></ToastProvider></MistRoot>));
 expect(stageCount('履行中')).toBe(1);expect(stageCount('数量差异')).toBe(1);
});

it('W72: renders FailureNotice even when cached rows exist, resets filters/selection on workspace change, and reacts to language switch',async()=>{
 const s=state.workspace.state;
 s.fulfillment.purchases.push(contract('p1',100,50,{domain:'fabric',supplier:'甲染厂',due:'2025-11-01'}),contract('p2',100,50,{domain:'fabric',supplier:'乙染厂',due:'2026-11-01'}));
 state.workspace={...state.workspace,workspace:{id:'ws-a'},error:'刷新失败，显示缓存数据'};
 render('p1');
 expect(host.textContent).toContain('刷新失败，显示缓存数据');
 expect(host.textContent).toContain('PO-p1');
 expect(host.querySelector('[data-mes-detail="p1"]')).not.toBeNull();

 // Switch workspace -> clears selection/drawer and resets domain/supplier/year filters
 const nextState=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T00:00:00Z',actorName:'业务'},'empty');
 state.workspace={...state.workspace,workspace:{id:'ws-b'},state:nextState,error:''};
 render();
 expect(host.querySelector('[data-mes-detail="p1"]')).toBeNull();

 // Switch language to en-US -> reacts via useInterfaceLanguage
 await act(async()=>{setInterfaceLanguage('en-US');await ensureEnglishCatalogue();});
 try{
  expect(host.textContent).toContain('Processing Record Details');
 }finally{
  act(()=>{setInterfaceLanguage('zh-CN');});
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W95 S9: hides procurement navigation buttons when procurement view is inaccessible',()=>{
 state.denyViews.add('procurement');
 render();
 expect(host.textContent).not.toContain('前往采购管理');
 state.workspace.state.fulfillment.purchases.push(contract('p-no-proc',100,50));
 render('p-no-proc');
 expect(host.querySelector('[data-mes-detail="p-no-proc"]')).not.toBeNull();
 expect(host.textContent).not.toContain('打开加工合同');
});

it('W107: paginates local MES processing records at 20/page with filter reset and immutable clamp', async () => {
 const makeBatch = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => {
   const n = String(i + 1).padStart(2, '0');
   return contract(`pg-${prefix}-${n}`, 100, 50, {
    domain: 'garment',
    code: `PO-${prefix}-${n}`,
    due: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
   });
  });
 const setPurchases = (purchases: any[]) => {
  const prev = state.workspace.state;
  state.workspace = {
   ...state.workspace,
   workspace: { id: 'ws-mes' },
   state: { ...prev, fulfillment: { ...prev.fulfillment, purchases } },
  };
 };
 setPurchases([...makeBatch(22, 'KEEP'), ...makeBatch(20, 'DROP')]);
 render();
 const table = () => getByRole(host, 'table', { name: '历史加工记录' });
 const rowsOf = () => [...table().querySelectorAll('.mist-tr')];
 expect(rowsOf()).toHaveLength(20);
 expect(host.textContent).toContain('1 / 3');
 expect(stageCount('全部合同')).toBe(42);

 await act(async () => getByRole(host, 'button', { name: '下一页' }).click());
 await act(async () => getByRole(host, 'button', { name: '下一页' }).click());
 expect(host.textContent).toContain('3 / 3');
 expect(rowsOf()).toHaveLength(2);

 // Filter 42 -> 22 => resets immediately to 1 / 2
 const search = host.querySelector('input[placeholder*="搜索加工合同"]') as HTMLInputElement;
 await act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'PO-KEEP-');
  search.dispatchEvent(new Event('input', { bubbles: true }));
 });
 expect(host.textContent).toContain('1 / 2');
 expect(rowsOf()).toHaveLength(20);

 // Move to 2/2 then immutably shrink 22 -> 20 -> 21 without changing filter
 await act(async () => getByRole(host, 'button', { name: '下一页' }).click());
 expect(host.textContent).toContain('2 / 2');
 expect(rowsOf()).toHaveLength(2);

 setPurchases([...makeBatch(20, 'KEEP'), ...makeBatch(20, 'DROP')]);
 render();
 expect(host.querySelector('.mist-tfoot-pg')).toBeNull();
 expect(rowsOf()).toHaveLength(20);

 setPurchases([...makeBatch(21, 'KEEP'), ...makeBatch(20, 'DROP')]);
 render();
 expect(host.textContent).toContain('1 / 2');
 expect(rowsOf()).toHaveLength(20);
});

it('W130: preserves dynamic processor names in en-US while translating All Processors option', async () => {
 state.workspace.state.fulfillment.purchases.push(
  contract('w130-a', 100, 50, { domain: 'garment', supplier: '订单管理', due: '2026-11-01' }),
  contract('w130-b', 100, 50, { domain: 'garment', supplier: '采购管理', due: '2026-12-01' }),
 );
 try {
  await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
  render();
  const trigger = [...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(b => b.textContent?.includes('Processor'));
  expect(trigger).toBeTruthy();
  await act(async () => trigger!.click());
  const items = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map(el => el.textContent?.trim());
  expect(items).toEqual(['All Processors', '订单管理', '采购管理']);
 } finally {
  act(() => { setInterfaceLanguage('zh-CN'); });
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W4-C P1-5/P2-6: excludes reversed receipts from detail & rejected total, resets year on domain switch, and resets selection on sessionKey change', async () => {
 const s = state.workspace.state;
 s.orders.push({ id: 'o-rev', code: 'SO-REV' } as any);
 s.fulfillment.purchases.push(
  contract('p-g-25', 100, 40, { domain: 'garment', orderId: 'o-rev', due: '2025-11-01' }),
  contract('p-g-26', 100, 40, { domain: 'garment', orderId: 'o-rev', due: '2026-11-01' }),
  contract('p-f-26', 100, 40, { domain: 'fabric', orderId: 'o-rev', due: '2026-11-01' }),
 );
 s.fulfillment.receipts.push(
  { id: 'r-ok', purchaseId: 'p-g-25', date: '2026-10-10', quantity: 40, rejected: 2, location: '一号仓', evidence: '有效交付单' } as any,
  { id: 'r-rev', purchaseId: 'p-g-25', date: '2026-10-11', quantity: 50, rejected: 9, location: '一号仓', evidence: '误记已冲回', reversed: { at: '2026-10-12T00:00:00Z', actor: '采购', reason: '录入错误' } } as any,
 );
 state.workspace = { ...state.workspace, workspace: { id: 'ws-mes-1' } };
 render('p-g-25');
 const detailTable = getByRole(document.body, 'table', { name: '加工实际交付' });
 expect(detailTable.textContent).toContain('有效交付单');
 expect(detailTable.textContent).not.toContain('误记已冲回');
 expect(host.textContent).toContain('2 米');
 expect(host.textContent).not.toContain('11 米');

 // Filter garment by 2025, then switch to fabric -> year resets so 2026 fabric contract is visible
 const yearTrigger = [...host.querySelectorAll('button[aria-haspopup="menu"]')].find(b => b.textContent?.includes('交期年份')) as HTMLButtonElement;
 await act(async () => yearTrigger.click());
 const y2025 = [...document.querySelectorAll('[role="menuitemradio"]')].find(b => b.textContent?.trim() === '2025 年') as HTMLButtonElement;
 await act(async () => y2025.click());
 expect(getByRole(host, 'table', { name: '历史加工记录' }).textContent).not.toContain('PO-p-g-26');
 const fabricBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('面料业务')) as HTMLButtonElement;
 await act(async () => fabricBtn.click());
 expect(getByRole(host, 'table', { name: '历史加工记录' }).textContent).toContain('PO-p-f-26');

 // Switch sessionKey with same workspace.id -> clears picked detail
 render('p-f-26');
 expect(host.querySelector('[data-mes-detail="p-f-26"]')).not.toBeNull();
 state.sessionKey = 'mes-s2';
 render();
 expect(host.querySelector('[data-mes-detail="p-f-26"]')).toBeNull();
});
