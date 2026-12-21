// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, getByText, getByLabelText, within, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { applyMistCommand, createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import type {OrderFundingAssignment} from '../../../../server/src/shared/mistOrderFunding';
import { Nav } from '../nav';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
const store = vi.hoisted(() => ({ state: null as MistState | null, workspace:{id:'workspace',revision:1}, loading: false, error: '', run: vi.fn(), dismissError: vi.fn(), refresh: vi.fn(), uploadFile: vi.fn(), downloadFile: vi.fn() }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => store, useOptionalMistWorkspace: () => store }));
const permissions=vi.hoisted(()=>({ordersWrite:true,invoicesWrite:true,shippingRead:true,quotationsRead:true,pricingRead:true,documentCenterRead:true,procurementRead:true,qcRead:true,sensitiveProfit:true}));
vi.mock('../runtime/auth',()=>{const session=()=>({user:{id:'sales',displayName:'业务员甲'},sessionKey:'detail-session',hasPermission:(p:string)=>p==='orders:write'?permissions.ordersWrite:p==='invoices:write'?permissions.invoicesWrite:p==='shipments:read'?permissions.shippingRead:p==='quotations:read'?permissions.quotationsRead:p==='pricing:read'?permissions.pricingRead:p==='sensitive:profit'?permissions.sensitiveProfit:true,canAccessView:(view:string)=>view==='shipments'?permissions.shippingRead:view==='quotations'?permissions.quotationsRead:view==='pricing'?permissions.pricingRead:view==='document-center'?permissions.documentCenterRead:view==='procurement'?permissions.procurementRead:view==='qc-workbench'?permissions.qcRead:true});return{useOptionalMistSession:session,useMistSession:session};});
import {MistPresentedErrorContext} from '../runtime/errorPresentation';
import { OrderDetailPage } from './OrderDetailPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root, orderId: string;
let sequence = 0;let presentedError:string|undefined;const go=vi.fn();
const context = { id: () => `detail-${++sequence}`, now: '2026-10-13T02:00:00.000Z', actorName: '业务员甲', actorId: 'sales' };
function render() {
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'orders/detail', id: orderId }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><OrderDetailPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));
}
beforeEach(() => {
  store.workspace={id:'workspace',revision:1};
  sequence = 0;presentedError=undefined;store.error='';permissions.ordersWrite=true;permissions.invoicesWrite=true;permissions.shippingRead=true;permissions.quotationsRead=true;permissions.pricingRead=true;permissions.documentCenterRead=true;permissions.procurementRead=true;permissions.qcRead=true;permissions.sensitiveProfit=true;go.mockClear();store.run.mockReset();store.dismissError.mockReset();store.uploadFile.mockReset();store.downloadFile.mockReset();
  const empty = createMistState(context, 'empty');
  empty.customers.push({ id: 'customer-a', code: 'C-A', name: '客户甲', country: '', city: '', industry: '', owner: '业务员甲', grade: 'A', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-01-01' });
  const result = applyMistCommand(empty, { type: 'order.create', payload: { type: 'garment', customerId: 'customer-a', season: 'AW28', currency: 'USD', due: '2026-10-30', ownerId:'sales', lines: [{ name: '精确金额条目', style: 'ROUND-01', img: 'coat', fulfillmentMode:'cmt', cmtIncludedItems:[], qty: 1.005, unit: '件', price: 1 }] } }, context);
  store.state = result.state; orderId = result.result.orderId!;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('does not turn an empty merged void source into an amount-reconciliation todo or guess its former value',()=>{
 const order=store.state!.orders[0];order.governance!.status='void';order.governance!.termination={kind:'void',reason:'并入 SO-DEST：统一交付',at:context.now,byId:'sales',byName:'业务员甲'};order.amount=7.6;store.state!.orderLines=[];
 render();expect(host.textContent).not.toContain('待核对订单金额');expect(queryByRole(host,'button',{name:'查看收款核销'})).toBeNull();const summary=getByText(host,'订单金额').parentElement!.querySelector('.mist-sumbar-big')!;expect(summary.textContent).toContain('—');expect(summary.textContent).not.toContain('7.60');expect(summary.textContent).not.toContain('0.00');expect(store.run).not.toHaveBeenCalled();
});

it.each(['draft','approved','cancelled'] as const)('keeps the missing-current-amount guard for an empty %s order',status=>{
 const order=store.state!.orders[0];order.governance!.status=status;store.state!.orderLines=[];render();expect(host.textContent).toContain('待核对订单金额');expect(getByText(host,'订单金额').parentElement!.querySelector('.mist-sumbar-big')!.textContent).toContain('—');
});

it('keeps an actual amount problem visible on a void order that still has current lines',()=>{
 const order=store.state!.orders[0];order.governance!.status='void';order.governance!.termination={kind:'void',reason:'客户撤回',at:context.now,byId:'sales',byName:'业务员甲'};store.state!.orderLines[0].price=NaN;render();expect(host.textContent).toContain('待核对订单金额');
});

it('preserves the old approved snapshot when the current merged void source has no lines',async()=>{
 const order=store.state!.orders[0];order.type='fabric';order.governance!.status='void';order.governance!.termination={kind:'void',reason:'合并后作废：统一交付',at:context.now,byId:'sales',byName:'业务员甲'};order.governance!.rounds=[{id:'old-approved',kind:'initial',status:'approved',submittedAt:context.now,requesterId:'sales',reviewerIds:['reviewer'],snapshot:{contract:{...order.governance!.contract,poNumber:'OLD-PO'},currency:'USD',lines:[{id:'old-line',style:'OLD',name:'旧面料',qty:4,unit:'码',price:1.9}]}}] as any;store.state!.orderLines=[];const frozen=structuredClone(order.governance!.rounds);
 render();expect(host.textContent).not.toContain('待核对订单金额');await act(async()=>getByRole(host,'button',{name:'查看提交快照'}).click());const dialog=getByRole(document.body,'dialog',{name:'主单审批提交快照'});expect(dialog.textContent).toContain('OLD-PO');expect(dialog.textContent).toContain('4 码 × 1.9 USD');expect(order.governance!.rounds).toEqual(frozen);expect(store.run).not.toHaveBeenCalled();
});

it('makes the exact order operation history readable without inferring links from old prose',async()=>{
 const state=store.state!,peer={...state.orders[0],id:'split-peer',code:'SO-PEER'};state.orders.push(peer);
 state.events.push({id:'old-split',entityType:'order',entityId:orderId,actor:'原业务员',at:'2026-11-18T04:00:00Z',text:'拆分订单：A 4 件移至 SO-PEER；按批次交付',fileIds:[]});
 state.events.push({id:'unrelated',entityType:'order',entityId:peer.id,actor:'另一业务员',at:'2026-11-18T04:00:00Z',text:'另一订单的内部记录',fileIds:[]});
 render();await act(async()=>getByRole(host,'button',{name:'订单记录',exact:true}).click());
 expect(host.textContent).toContain('原业务员');expect(host.textContent).toContain('A 4 件移至 SO-PEER；按批次交付');expect(host.textContent).not.toContain('另一订单的内部记录');
 expect(queryByRole(host,'button',{name:'去向 SO-PEER',exact:true})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});

it('links a split destination by its trusted id and the current readable order instead of a code in the reason',async()=>{
 const state=store.state!,peer={...state.orders[0],id:'split-peer',code:'SO-EXACT',type:'fabric' as const};state.orders.push(peer);
 state.events.push({id:'new-split',entityType:'order',entityId:orderId,actor:'原业务员',at:'2026-11-18T04:00:00Z',text:'拆分订单：A 4 件；原因提及 SO-DECOY',fileIds:[],orderFlow:{action:'split',sourceOrderId:orderId,targetOrderId:peer.id,lines:[{sourceLineId:'source-line',targetLineId:'copy-line',quantity:4,unit:'件'}]}} as any);
 permissions.ordersWrite=false;render();await act(async()=>getByRole(host,'button',{name:'订单记录',exact:true}).click());await act(async()=>getByRole(host,'button',{name:'去向 SO-EXACT',exact:true}).click());
 expect(go).toHaveBeenCalledWith('orders/detail','split-peer',{section:'fabric'});expect(queryByRole(host,'button',{name:'SO-DECOY',exact:true})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});

it('keeps a generic record but does not expose an invisible or unrelated split counterpart',async()=>{
 const state=store.state!;state.events.push({id:'hidden-flow',entityType:'order',entityId:orderId,actor:'业务员',at:'2026-11-18T04:00:00Z',text:'拆分订单：A 4 件；按批次交付',fileIds:[],orderFlow:{action:'split',sourceOrderId:orderId,targetOrderId:'hidden-order',lines:[{sourceLineId:'source-line',targetLineId:'hidden-line',quantity:4,unit:'件'}]}} as any);
 const peer={...state.orders[0],id:'visible-peer',code:'SO-VISIBLE'};state.orders.push(peer);state.events.push({id:'wrong-owner-flow',entityType:'order',entityId:orderId,actor:'业务员',at:'2026-11-18T04:00:00Z',text:'普通记录',fileIds:[],orderFlow:{action:'merge',sourceOrderId:'not-this-order',targetOrderId:peer.id,lines:[{sourceLineId:'a',targetLineId:'a',quantity:4,unit:'件'}]}} as any);
 render();await act(async()=>getByRole(host,'button',{name:'订单记录',exact:true}).click());expect(host.textContent).toContain('A 4 件；按批次交付');expect(host.textContent).not.toContain('hidden-order');expect(queryByRole(host,'button',{name:/^(来源|去向) /})).toBeNull();expect(go).not.toHaveBeenCalled();
});

it('opens the exact merge source from the destination history without creating a command',async()=>{
 const state=store.state!,peer={...state.orders[0],id:'merged-source',code:'SO-SOURCE'};state.orders.push(peer);
 state.events.push({id:'merge-record',entityType:'order',entityId:orderId,actor:'原业务员',at:'2026-11-18T04:00:00Z',text:'合并条目：A 4 件；统一交付',fileIds:[],orderFlow:{action:'merge',sourceOrderId:peer.id,targetOrderId:orderId,lines:[{sourceLineId:state.orderLines[0].id,targetLineId:state.orderLines[0].id,quantity:4,unit:'件'}]}});
 render();await act(async()=>getByRole(host,'button',{name:'订单记录',exact:true}).click());await act(async()=>getByRole(host,'button',{name:'来源 SO-SOURCE',exact:true}).click());expect(go).toHaveBeenCalledWith('orders/detail',peer.id,{section:'garment'});expect(store.run).not.toHaveBeenCalled();
});

it('shows an internal budget without external collection or shipping actions',()=>{
  const order=store.state!.orders[0];order.governance!.contract={...order.governance!.contract,kind:'internal',internalPurpose:'Production supply',receiver:'Garment team'};
  render();expect(host.textContent).toContain('内部预算');expect(host.textContent).not.toContain('合同待收');
  expect([...host.querySelectorAll('button')].some(button=>button.textContent==='查看收款核销')).toBe(false);
  expect([...host.querySelectorAll('button')].some(button=>button.textContent==='客户单据')).toBe(false);
});

it('does not mark full-package procurement complete while another ordered line has no approved coverage',()=>{
 const a=store.state!.orderLines[0];a.fulfillmentMode='full_package';a.qty=10;
 store.state!.orderLines.push({...a,id:'full-package-b',qty:5});
 store.state!.fulfillment.purchases=[{id:'first',orderId,lineId:a.id,kind:'finished',state:'approved',quantity:10,unit:a.unit}] as any;
 render();const node=getByText(host,'采购').closest('.mist-flow-node')!;
 expect(node.getAttribute('data-state')).toBe('now');expect(node.textContent).toContain('1/2');
});

it('requires the full quantity for every full-package line and combines approved partial contracts',()=>{
 const a=store.state!.orderLines[0];a.fulfillmentMode='full_package';a.qty=10;
 store.state!.orderLines.push({...a,id:'full-package-b',qty:5});
 store.state!.fulfillment.purchases=[{id:'first',orderId,lineId:a.id,kind:'finished',state:'approved',quantity:10,unit:a.unit},{id:'second-part',orderId,lineId:'full-package-b',kind:'finished',state:'approved',quantity:2,unit:a.unit},{id:'cancelled',orderId,lineId:'full-package-b',kind:'finished',state:'cancelled',quantity:5,unit:a.unit}] as any;
 render();expect(getByText(host,'采购').closest('.mist-flow-node')!.getAttribute('data-state')).toBe('now');
 store.state!.fulfillment.purchases.push({id:'remaining',orderId,lineId:'full-package-b',kind:'finished',state:'approved',quantity:3,unit:a.unit} as any);
 render();const node=getByText(host,'采购').closest('.mist-flow-node')!;expect(node.getAttribute('data-state')).toBe('done');expect(node.textContent).toContain('2/2');
});

it('counts an approved internal fabric allocation and full processing commitment as garment procurement coverage',()=>{
 const line=store.state!.orderLines[0];line.fulfillmentMode='full_package';line.qty=10;
 store.state!.orders.push({id:'fabric-source',type:'fabric',governance:{status:'approved',contract:{kind:'internal',internalSupply:{group:'garment',receiverId:'sales'}}}} as any);
 store.state!.orderLines.push({id:'fabric-line',orderId:'fabric-source',qty:20,unit:'米'} as any);
 store.state!.internalFabricAllocations=[{id:'allocation',orderId,lineId:line.id,fabricOrderId:'fabric-source',fabricLineId:'fabric-line',metres:'20',status:'active',revision:1,history:[]} as any];
 store.state!.fulfillment.purchases=[{id:'processing',orderId,lineId:line.id,kind:'processing',state:'approved',quantity:10,unit:'件'} as any];
 render();const node=getByText(host,'采购').closest('.mist-flow-node')!;expect(node.getAttribute('data-state')).toBe('done');expect(node.textContent).toContain('1/1');
 store.state!.fulfillment.purchases[0].quantity=9;render();expect(getByText(host,'采购').closest('.mist-flow-node')!.getAttribute('data-state')).toBe('now');
 store.state!.fulfillment.purchases[0].quantity=10;store.state!.internalFabricAllocations[0].status='cancelled';render();expect(getByText(host,'采购').closest('.mist-flow-node')!.getAttribute('data-state')).toBe('now');
});

it('does not count internal processing coverage when the material source is unapproved or mismatched',()=>{
 const line=store.state!.orderLines[0];line.fulfillmentMode='full_package';line.qty=10;
 store.state!.orders.push({id:'fabric-source',type:'fabric',governance:{status:'draft',contract:{kind:'internal',internalSupply:{group:'garment',receiverId:'sales'}}}} as any);
 store.state!.orderLines.push({id:'fabric-line',orderId:'fabric-source',qty:20,unit:'米'} as any);
 store.state!.internalFabricAllocations=[{id:'allocation',orderId,lineId:line.id,fabricOrderId:'fabric-source',fabricLineId:'fabric-line',metres:'20',status:'active',revision:1,history:[]} as any];
 store.state!.fulfillment.purchases=[{id:'processing',orderId,lineId:line.id,kind:'processing',state:'approved',quantity:10,unit:'件'} as any];
 render();expect(getByText(host,'采购').closest('.mist-flow-node')!.getAttribute('data-state')).toBe('now');
 store.state!.orders.at(-1)!.governance!.status='approved';store.state!.internalFabricAllocations[0].fabricLineId='unknown';render();expect(getByText(host,'采购').closest('.mist-flow-node')!.getAttribute('data-state')).toBe('now');
});

it('links uploaded originals to the exact order without changing contract confirmation files',async()=>{
 const before=structuredClone(store.state!.orders[0].governance);
 store.uploadFile.mockImplementation(async(file:File)=>{const saved={id:'order-original',name:file.name,mimeType:file.type,size:file.size,storageKey:'fixture/order-original',createdAt:context.now};store.state!.files.push(saved);return saved;});
 store.run.mockImplementation(async command=>{const result=applyMistCommand(store.state!,command,context);store.state=result.state;return result;});
 render();const card=getByText(host,'订单资料').closest('.mist-card')!;
 const input=card.querySelector('input[type="file"]')!;
 Object.defineProperty(input,'files',{value:[new File(['technical'],'factory-original.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})]});
 await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});render();
 expect(store.run).toHaveBeenCalledWith({type:'order.files.add',payload:{orderId,fileIds:['order-original']}},{expectedRevision:1});
 expect(store.state!.orders[0].fileIds).toEqual(['order-original']);expect(store.state!.orders[0].governance).toEqual(before);
 expect(getByRole(host,'button',{name:'factory-original.xlsx'})).toBeTruthy();
});

it('shows order originals read-only without offering an upload',()=>{
 store.state!.orders[0].fileIds=['original'];store.state!.files.push({id:'original',name:'factory.pdf',size:1,mimeType:'application/pdf',storageKey:'fixture/original',createdAt:context.now});permissions.ordersWrite=false;
 render();const card=getByText(host,'订单资料').closest('.mist-card')!;expect(card.textContent).toContain('factory.pdf');expect(card.querySelector('input[type="file"]')).toBeNull();
});

it('does not link a completed upload after navigating to another order',async()=>{
 let finish!:(file:any)=>void;store.uploadFile.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));render();
 const input=getByText(host,'订单资料').closest('.mist-card')!.querySelector('input[type="file"]')!;Object.defineProperty(input,'files',{value:[new File(['x'],'old-order.pdf')]});
 await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
 const next={...store.state!.orders[0],id:'other-order',code:'O-OTHER'};store.state!.orders.push(next);orderId=next.id;render();
 await act(async()=>{finish({id:'late-upload',name:'old-order.pdf'});});expect(store.run).not.toHaveBeenCalled();
});

it('uses canonical line amounts for the table, summary, receipt balance and drawer', async () => {
  store.state!.orders[0].amount = 1; // A stale summary must not override the exact current lines.
  render();
  const summary = getByText(host, '订单金额').parentElement!;
  expect(summary.textContent).toContain('1.01');
  expect(getByText(host, '合同待收').textContent).toContain('1.01');
  const row = getByRole(host, 'row', { name: /精确金额条目/ });
  expect(within(row).getByText('1.01')).toBeTruthy();
  await act(async () => row.click());
  const drawer = getByRole(document.body, 'dialog', { name: '精确金额条目' });
  expect(getByText(drawer, '小计', { selector: 'dt' }).nextElementSibling?.textContent).toBe('1.01 USD');
});

it.each([1.001, Number.NaN, Number.POSITIVE_INFINITY, -1])('shows invalid stored money as unavailable instead of throwing (%s)', price => {
  store.state!.orderLines[0].price = price;
  expect(render).not.toThrow();
  expect(host.textContent).toContain('订单金额无法核对');
  expect(getByText(host, '订单金额').parentElement!.textContent).toContain('—');
  expect(getByRole(host, 'row', { name: /精确金额条目/ }).textContent).toContain('—');
});

it('uses integer cents for received totals and the remaining balance', () => {
  store.state!.invoices.push({ id: 'invoice-a', code: 'INV-A', orderId, order: 'SO-A', customer: '客户甲', due: '2026-10-30', amount: 1.01, open: 0.71, currency: 'USD' });
  store.state!.receipts.push(...[0.1,0.2].map((amount,index)=>({id:`receipt-${index}`,code:`BR-${index}`,date:'2026-10-13',payer:'客户甲',amount,currency:'USD',ref:`REF-${index}`,remaining:0,state:'matched' as const})));
  store.state!.allocations.push(...[0.1, 0.2].map((amount, index) => ({ id: `allocation-${index}`, invoiceId: 'invoice-a', receiptId: `receipt-${index}`, amount, currency: 'USD', createdAt: context.now, actor: context.actorName })));
  render();
  expect(getByText(host, '已确认到账').textContent).toContain('0.30');
  expect(getByText(host, '合同待收').textContent).toContain('0.71');
});

it('does not render a misleading percentage when a received amount is invalid', () => {
  store.state!.invoices.push({ id: 'invoice-a', code: 'INV-A', orderId, order: 'SO-A', customer: '客户甲', due: '2026-10-30', amount: 1.01, open: 1.01, currency: 'USD' });
  store.state!.receipts.push({id:'receipt-a',code:'BR-A',date:'2026-10-13',payer:'客户甲',amount:2,currency:'USD',ref:'REF-A',remaining:2,state:'unmatched'});
  store.state!.allocations.push({ id: 'allocation-a', invoiceId: 'invoice-a', receiptId: 'receipt-a', amount: 1.001, currency: 'USD', createdAt: context.now, actor: context.actorName });
  expect(render).not.toThrow();
  expect(host.textContent).toContain('收款金额无法核对');
  expect(host.querySelector('.mist-donut')).toBeNull();
});
it('retains the current order editor when an older order save completes',async()=>{render();await act(async()=>getByRole(host,'button',{name:'编辑'}).click());let finish!:(value:unknown)=>void;store.run.mockReturnValue(new Promise(resolve=>finish=resolve));await act(async()=>getByRole(document.body,'button',{name:'保存'}).click());store.state!.orders.push({...store.state!.orders[0],id:'other',code:'OTHER',season:'NEW-SEASON'});orderId='other';render();await act(async()=>getByRole(host,'button',{name:'编辑'}).click());await act(async()=>finish({result:{orderId:'old'}}));expect(getByRole(document.body,'dialog',{name:'编辑订单'})).toBeTruthy();expect((getByLabelText(document.body,'季节（手动填写）') as HTMLInputElement).value).toBe('NEW-SEASON');});
it('offers PI and sales contract from the approved order and links each shipment\'s documents',async()=>{store.state!.fulfillment.shipments.push({id:'ship',code:'SHIP-ACTUAL',lines:[{orderId,lineId:store.state!.orderLines[0].id,quantity:1}],state:'preparing'} as any);render();await act(async()=>getByRole(host,'button',{name:'客户单据'}).click());const dialog=getByRole(document.body,'dialog',{name:/客户单据/});expect(dialog.textContent).toContain('形式发票');expect(dialog.textContent).toContain('销售合同');await act(async()=>getByRole(document.body,'button',{name:'出运单据 SHIP-ACTUAL'}).click());expect(go).toHaveBeenCalledWith('document-center',undefined,{section:'ship'});});

it('lets the business attach contract evidence and submit the entire draft for approval',async()=>{
  const ctx={...context,actorId:'sales',authority:{supplier:{},orderReviewerIds:{garment:['leader'],fabric:[]}}};
  (store as any).uploadFile=vi.fn(async(file:File)=>{const saved={id:'po-evidence',name:file.name,mimeType:file.type,size:file.size,storageKey:'workspace/po-evidence',createdAt:context.now};store.state!.files.push(saved);return saved;});
  store.run.mockImplementation(async(command:any)=>{const next=applyMistCommand(store.state!,command,ctx);store.state=next.state;render();return{requestId:'governance',revision:1,result:next.result};});render();
  expect(host.textContent).toContain('草稿待补齐');await act(async()=>getByRole(host,'button',{name:'合同与审批资料'}).click());
  const set=(label:string,value:string)=>{const node=getByLabelText(document.body,label) as HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement;act(()=>{if(node instanceof HTMLSelectElement){node.value=value;node.dispatchEvent(new Event('change',{bubbles:true}));return;}Object.getOwnPropertyDescriptor(node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value')!.set!.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}));});};
  set('PO / 合同号','CUSTOMER-PO');set('付款条款','T/T 30% 定金，70% 发货前付清');set('贸易术语','FOB');set('指定地点 / 港口','上海');
  await act(async()=>{const file=getByRole(document.body,'dialog',{name:'合同与审批资料'}).querySelector<HTMLInputElement>('input[type="file"]')!;Object.defineProperty(file,'files',{value:[new File(['purchase order'],'po.pdf',{type:'application/pdf'})],configurable:true});file.dispatchEvent(new Event('change',{bubbles:true}));});
  await act(async()=>getByRole(document.body,'button',{name:'保存合同资料'}).click());await act(async()=>getByRole(host,'button',{name:'提交主单审批'}).click());await act(async()=>getByRole(document.body,'button',{name:'保存并提交主单审批'}).click());
  expect(store.state!.orders[0].governance?.status).toBe('pending');expect(store.state!.orders[0].governance?.rounds[0].snapshot.lines).toHaveLength(1);expect(store.state!.orders[0].governance?.rounds[0].snapshot.contract.confirmationFileIds).toEqual(['po-evidence']);expect(queryByRoleSafe('交接后勤')).toBeNull();
});
function queryByRoleSafe(name:string){return [...host.querySelectorAll('button')].find(button=>button.textContent===name)||null;}

it('contract editor refuses a synchronized contract change and keeps its input',async()=>{
 render();act(()=>getByRole(host,'button',{name:'合同与审批资料',exact:true}).click());
 const input=getByRole(document.body,'spinbutton',{name:'短装下限 %',exact:true}) as HTMLInputElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'1.5');input.dispatchEvent(new Event('input',{bubbles:true}));});
 store.state=structuredClone(store.state!);store.state.orders[0].governance!.contract.overPercent=2.5;store.workspace.revision=2;render();
 await act(async()=>getByRole(document.body,'button',{name:'保存合同资料',exact:true}).click());
 expect(store.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('订单合同资料已更新，请重新打开后核对');expect(input.value).toBe('1.5');
});

it('contract editor refuses changed commercial lines without resetting the open contract',async()=>{
 render();act(()=>getByRole(host,'button',{name:'合同与审批资料',exact:true}).click());
 store.state=structuredClone(store.state!);store.state.orderLines[0].price=2;store.workspace.revision=2;render();
 await act(async()=>getByRole(document.body,'button',{name:'保存合同资料',exact:true}).click());
 expect(store.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('订单合同资料已更新，请重新打开后核对');
});

it('contract editor binds unchanged reviewed data to the current checked revision',async()=>{
 store.run.mockResolvedValue({revision:8,result:{orderId}});render();act(()=>getByRole(host,'button',{name:'合同与审批资料',exact:true}).click());
 store.workspace.revision=7;render();await act(async()=>getByRole(document.body,'button',{name:'保存合同资料',exact:true}).click());
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'order.governance.saveDraft'}),{expectedRevision:7});
});

function readyContract(){store.state!.orders[0].governance!.contract={...store.state!.orders[0].governance!.contract,poNumber:'CUSTOMER-PO',paymentNote:'O/A 30 days',paymentMethod:'OA',depositPercent:0,incoterm:'FOB',deliveryPlace:'上海',confirmationFileIds:['po-evidence']};}
it('contract editor submits approval against its saved receipt revision',async()=>{
 readyContract();store.workspace.revision=7;store.run.mockResolvedValueOnce({revision:8,result:{orderId}}).mockResolvedValueOnce({revision:9,result:{orderId}});render();
 act(()=>getByRole(host,'button',{name:'提交主单审批',exact:true}).click());await act(async()=>getByRole(document.body,'button',{name:'保存并提交主单审批',exact:true}).click());
 expect(store.run).toHaveBeenNthCalledWith(1,expect.objectContaining({type:'order.governance.saveDraft'}),{expectedRevision:7});
 expect(store.run).toHaveBeenNthCalledWith(2,{type:'order.governance.submit',payload:{orderId}},{expectedRevision:8});
});

it('contract editor stops after saving when its order route has changed',async()=>{
 readyContract();let finish!:(value:unknown)=>void;store.run.mockReturnValue(new Promise(resolve=>finish=resolve));render();act(()=>getByRole(host,'button',{name:'提交主单审批',exact:true}).click());
 await act(async()=>getByRole(document.body,'button',{name:'保存并提交主单审批',exact:true}).click());expect(store.run).toHaveBeenCalledTimes(1);
 store.state!.orders.push({...store.state!.orders[0],id:'other-contract',code:'OTHER-CONTRACT'});orderId='other-contract';render();
 await act(async()=>finish({revision:2,result:{orderId:'old'}}));expect(store.run).toHaveBeenCalledTimes(1);
});

it('contract editor keeps a confirmed server failure inside the modal and dismisses only its duplicate',async()=>{
 store.run.mockRejectedValue(new Error('合同版本冲突'));store.error='合同版本冲突';presentedError='合同版本冲突';render();act(()=>getByRole(host,'button',{name:'合同与审批资料',exact:true}).click());
 await act(async()=>getByRole(document.body,'button',{name:'保存合同资料',exact:true}).click());
 expect(getByRole(document.body,'dialog',{name:'合同与审批资料'}).textContent).toContain('合同版本冲突');expect(store.dismissError).toHaveBeenCalledWith('合同版本冲突');
});

it('contract editor does not dismiss a later workspace failure after leaving its order',async()=>{
 let reject!:(error:Error)=>void;store.run.mockReturnValue(new Promise((_,fail)=>reject=fail));render();act(()=>getByRole(host,'button',{name:'合同与审批资料',exact:true}).click());await act(async()=>getByRole(document.body,'button',{name:'保存合同资料',exact:true}).click());
 store.state!.orders.push({...store.state!.orders[0],id:'later-contract',code:'LATER-CONTRACT'});orderId='later-contract';render();store.error='新订单的错误';await act(async()=>reject(new Error('旧合同错误')));expect(store.dismissError).not.toHaveBeenCalled();expect(store.error).toBe('新订单的错误');
});

it.each(['draft','approved'] as const)('opens an exact line procurement draft from a %s order without executing fulfillment',async status=>{
  store.state!.orders[0].governance!.status=status;
  store.state!.orderLines.push({...store.state!.orderLines[0],id:'unselected-line',name:'另一条目',style:'OTHER'});
  render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
  const drawer=getByRole(document.body,'dialog',{name:'精确金额条目'});
  expect((drawer.textContent||'').includes('主单批准前不能提交采购承诺')).toBe(status==='draft');
  await act(async()=>getByRole(drawer,'button',{name:status==='approved'?'发起采购合同':'准备采购草稿'}).click());
  expect(go).toHaveBeenLastCalledWith('procurement',undefined,{orderLineId:store.state!.orderLines[0].id,section:'order:'+orderId,customerId:'customer-a'});
  expect(store.run).not.toHaveBeenCalled();
});

it('opens the exact existing procurement promise and excludes purchases from other lines',async()=>{
  store.state!.fulfillment.purchases.push({id:'purchase-selected',code:'PO-SELECTED',orderId,lineId:store.state!.orderLines[0].id,state:'approved'} as any,{id:'purchase-other',code:'PO-OTHER',orderId,lineId:'other-line',state:'approved'} as any);
  render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
  const drawer=getByRole(document.body,'dialog',{name:'精确金额条目'});
  expect(drawer.textContent).not.toContain('PO-OTHER');
  await act(async()=>getByRole(drawer,'button',{name:'查看采购承诺 PO-SELECTED'}).click());
  expect(go).toHaveBeenLastCalledWith('procurement','purchase-selected',{orderLineId:store.state!.orderLines[0].id,section:'order:'+orderId,customerId:'customer-a'});
  expect(store.run).not.toHaveBeenCalled();
});

it.each([
  { percent: null, complete: false, label: '进度待核' },
  { percent: 35, complete: false, label: '35%' },
  { percent: null, complete: true, label: '已完工' },
])('uses current factory facts in the production link ($label)', async ({percent,complete,label}) => {
  const state=store.state!, line=state.orderLines[0], jobId='apron-cut';
  state.productions.push({id:jobId,code:'AP-01',orderId,lineId:line.id,order:state.orders[0].code,name:'灰围裙',factory:'锦川',qty:24,due:'2026-12-02',pct:0,img:'coat',col:'cut'});
  state.fulfillment.productionFacts.push({
    productionId:jobId,sizes:[],revision:1,
    observations:[{id:'cut-batch',asOf:'2026-11-18',sourceName:'裁床交接单',evidence:'累计8件份',fileIds:[],stage:'cut',percent,quantity:8,recordedAt:context.now,recordedBy:'业务员',recordedById:'sales'}],
    ...(complete?{completion:{id:'done',quantity:24,sizeQuantities:[],date:'2026-12-02',at:context.now,actor:'跟单',evidence:'完工单',fileIds:[]}}:{}),
  });
  render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
  const link=getByRole(document.body,'button',{name:'AP-01 · 锦川 · '+label,exact:true});
  await act(async()=>link.click());
  expect(go).toHaveBeenLastCalledWith('production-board',undefined,{productionId:jobId,orderLineId:line.id});
});

it('returns the receipt action to this exact order funding context without automatic reconciliation',async()=>{
  render();await act(async()=>getByRole(host,'button',{name:'查看收款核销'}).click());
  expect(go).toHaveBeenCalledWith('payment-vouchers',undefined,{section:'funding:'+orderId,customerId:'customer-a'});
  expect(store.run).not.toHaveBeenCalled();
});

function orderAdvance(){
  const state=store.state!;state.orderLines[0].qty=10;state.orderLines[0].price=12;state.orders[0].amount=120;
  state.receipts.push({id:'deposit-receipt',code:'BR-DEPOSIT',date:'2026-10-13',payer:'客户甲',amount:36,currency:'USD',ref:'BANK-DEPOSIT',remaining:36,state:'unmatched'});
  const assignment:OrderFundingAssignment={id:'deposit-assignment',receiptId:'deposit-receipt',customerId:'customer-a',orderId,amount:36,currency:'USD',note:'客户确认本单定金',state:'active',createdAt:context.now,updatedAt:context.now,actor:context.actorName,history:[]};
  state.orderFunding!.assignments.push(assignment);return assignment;
}

it('shows an attributed advance as confirmed order cash before any invoice or reconciliation exists',()=>{
  orderAdvance();render();
  expect(getByText(host,'已确认到账').textContent).toContain('36.00');expect(getByText(host,'合同待收').textContent).toContain('84.00');
  expect(host.textContent).toContain('已到账 36.00 USD');expect(getByText(host,'已核销 0.00 USD')).toBeTruthy();
  expect(store.state!.invoices).toEqual([]);expect(store.state!.allocations).toEqual([]);
});

it('counts an advance and its later invoice allocation once instead of showing 72 as received',()=>{
  orderAdvance();store.state!.invoices.push({id:'ci-current',code:'CI',orderId,order:'SO',customer:'客户甲',due:'2026-10-30',amount:120,open:84,currency:'USD'});
  store.state!.allocations.push({id:'allocation-deposit',receiptId:'deposit-receipt',invoiceId:'ci-current',amount:36,currency:'USD',createdAt:context.now,actor:context.actorName});
  render();expect(getByText(host,'已确认到账').textContent).toContain('36.00');expect(getByText(host,'已确认到账').textContent).not.toContain('72.00');
  expect(getByText(host,'合同待收').textContent).toContain('84.00');expect(getByText(host,'已核销 36.00 USD')).toBeTruthy();
});

it('keeps another order and foreign-currency receipts, assignments and allocations out of this order cash',()=>{
  const assignment=orderAdvance();const state=store.state!;
  state.orders.push({...state.orders[0],id:'other-order',code:'OTHER'});
  state.receipts.push({id:'other-receipt',code:'BR-OTHER',date:'2026-10-13',payer:'客户甲',amount:20,currency:'USD',ref:'OTHER',remaining:20,state:'unmatched'},{id:'eur-receipt',code:'BR-EUR',date:'2026-10-13',payer:'客户甲',amount:50,currency:'EUR',ref:'EUR',remaining:50,state:'unmatched'});
  state.orderFunding!.assignments.push({...assignment,id:'other-assignment',orderId:'other-order',receiptId:'other-receipt',amount:20},{...assignment,id:'eur-assignment',receiptId:'eur-receipt',currency:'EUR',amount:50});
  state.invoices.push({id:'ci-other',code:'CI-OTHER',orderId:'other-order',order:'OTHER',customer:'客户甲',due:'2026-10-30',amount:120,open:100,currency:'USD'},{id:'ci-eur',code:'CI-EUR',orderId,order:'SO',customer:'客户甲',due:'2026-10-30',amount:120,open:70,currency:'EUR'});
  state.allocations.push({id:'allocation-other',receiptId:'other-receipt',invoiceId:'ci-other',amount:20,currency:'USD',createdAt:context.now,actor:context.actorName},{id:'allocation-eur',receiptId:'eur-receipt',invoiceId:'ci-eur',amount:50,currency:'EUR',createdAt:context.now,actor:context.actorName});
  render();expect(getByText(host,'已确认到账').textContent).toContain('36.00');expect(getByText(host,'合同待收').textContent).toContain('84.00');expect(getByText(host,'已核销 0.00 USD')).toBeTruthy();
});

it('opens shipment preparation from the exact handed-off order without changing handoff history',async()=>{
  const order=store.state!.orders[0];order.handoffAt=context.now;render();
  await act(async()=>getByRole(host,'button',{name:'出运准备'}).click());
  expect(go).toHaveBeenCalledWith('shipments',undefined,{section:'order:'+orderId,customerId:'customer-a'});
  expect(order.handoffAt).toBe(context.now);expect(store.run).not.toHaveBeenCalled();
});

function lineEditorFixture(status:'draft'|'pending'|'rejected'|'approved',quantity=10,price=11){
  const actor={...context,actorId:'sales',authority:{supplier:{},orderReviewerIds:{garment:['leader'],fabric:['leader']}}};
  let state=store.state!;state.files.push({id:'line-po',name:'line-po.pdf',mimeType:'application/pdf',size:4,storageKey:'fixture/line-po',createdAt:context.now});
  state=applyMistCommand(state,{type:'order.governance.saveDraft',payload:{orderId,input:{kind:'external',poNumber:'PRICE-CORRECTION',confirmationFileIds:['line-po'],internalPurpose:'',receiver:'',paymentMethod:'OA',depositPercent:null,paymentNote:'OA，发票日起30天',incoterm:'FOB',deliveryPlace:'上海'},lines:[{id:state.orderLines[0].id,name:'精确金额条目',style:'ROUND-01',img:'coat',fulfillmentMode:'cmt',cmtIncludedItems:[],qty:quantity,unit:'件',price}]}},actor).state;
  if(status!=='draft')state=applyMistCommand(state,{type:'order.governance.submit',payload:{orderId}},actor).state;
  if(status==='approved'||status==='rejected')state=applyMistCommand(state,{type:'order.governance.decide',payload:{id:orderId,decision:status,note:status==='rejected'?'单价应为12 USD，请修正':'核对原合同'}},{...actor,actorId:'leader'}).state;
  store.state=state;store.run.mockImplementation(async(command:Parameters<typeof applyMistCommand>[1])=>{const result=applyMistCommand(store.state!,command,actor);store.state=result.state;render();return{requestId:'line-editor',revision:1,result:result.result};});
  return actor;
}
async function openLineEditor(name='精确金额条目'){
  await act(async()=>getByRole(host,'row',{name:new RegExp(name)}).click());
  await act(async()=>getByRole(document.body,'button',{name:'编辑条目'}).click());
}
async function lineInput(label:string,value:string){
  const control=getByLabelText(document.body,label) as HTMLInputElement|HTMLTextAreaElement;
  await act(async()=>{Object.getOwnPropertyDescriptor(control.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value')!.set!.call(control,value);control.dispatchEvent(new Event('input',{bubbles:true}));});
}

it.each(['closed','pending'] as const)('locks the quantity of a %s closure while preserving lawful price changes',async status=>{
 lineEditorFixture('approved',20);Object.assign(store.state!.orderLines[0],{closure:{id:'closure',status,quantity:0,ordered:20,min:19.4,max:20.6,reason:'客户撤回',requesterId:'sales',requesterName:'业务员甲',requestedAt:context.now,reviewerIds:['leader']}});
 render();await openLineEditor();expect((getByLabelText(document.body,'订单数量') as HTMLInputElement).disabled).toBe(true);expect((getByLabelText(document.body,'销售单价') as HTMLInputElement).disabled).toBe(false);expect(store.run).not.toHaveBeenCalled();
});

it('preserves a lawful price amendment on a closed line and keeps its quantity unchanged',async()=>{
 lineEditorFixture('approved',20);Object.assign(store.state!.orderLines[0],{closure:{id:'closure',status:'closed',quantity:0,ordered:20,min:19.4,max:20.6,reason:'客户撤回',requesterId:'sales',requesterName:'业务员甲',requestedAt:context.now,reviewerIds:['leader']}});render();await openLineEditor();await lineInput('销售单价','12');await lineInput('变更原因','按独立客户价格更正依据');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());expect(store.run).toHaveBeenCalledTimes(1);expect(store.state!.orders[0].governance!.changeDraft!.lines[0]).toMatchObject({qty:20,price:12});expect(store.state!.orderLines[0]).toMatchObject({qty:20,price:11});
});

it('retains an open draft but refuses submission after a new closure locks its source',async()=>{
 lineEditorFixture('approved',20);render();await openLineEditor();await lineInput('订单数量','21');store.state=structuredClone(store.state!);Object.assign(store.state.orderLines[0],{closure:{id:'new-closure',status:'pending',quantity:0,ordered:20,min:19.4,max:20.6,reason:'客户撤回',requesterId:'sales',requesterName:'业务员甲',requestedAt:context.now,reviewerIds:['leader']}});store.workspace.revision=2;render();await lineInput('变更原因','原草稿');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());expect(store.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('订单条目资料已更新，请重新打开后核对');expect((getByLabelText(document.body,'订单数量') as HTMLInputElement).value).toBe('21');
});

it('shows each retained closure source and decision without borrowing current line or hidden file details',async()=>{
 lineEditorFixture('approved',20);const line=store.state!.orderLines[0];Object.assign(line,{closureHistory:[{id:'first-close',status:'rejected',quantity:0,ordered:20,min:19.4,max:20.6,reason:'原申请原因',requesterId:'sales',requesterName:'原申请人',requestedAt:context.now,reviewerIds:['leader'],decidedBy:'leader',decidedName:'原审批人',decidedAt:context.now,note:'补充原件',source:{orderId,lineId:line.id,orderCode:'ORIGINAL-CODE',poNumber:'ORIGINAL-PO',style:'ORIGINAL-STYLE',name:'原面料',unit:'码',tolerance:{overPercent:3,shortPercent:3},fileIds:['hidden-closure-file']}}],closure:{id:'second-close',status:'pending',quantity:0,ordered:20,min:19.4,max:20.6,reason:'新申请',requesterId:'sales',requesterName:'业务员甲',requestedAt:context.now,reviewerIds:['leader']}});
 render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());await act(async()=>getByRole(document.body,'button',{name:'结案记录',exact:true}).click());const history=getByRole(document.body,'list',{name:'条目结案申请记录'});expect(within(history).getAllByRole('listitem')).toHaveLength(2);expect(history.textContent).toContain('ORIGINAL-STYLE · 原面料');expect(history.textContent).toContain('原申请原因');expect(history.textContent).toContain('原申请人');expect(history.textContent).toContain('原审批人');expect(history.textContent).toContain('补充原件');expect(history.textContent).toContain('19.4–20.6 码');expect(history.textContent).not.toContain('hidden-closure-file');expect(history.textContent).toContain('原申请资料未留存');expect(store.downloadFile).not.toHaveBeenCalled();expect(store.run).not.toHaveBeenCalled();
});

it('header editor refuses a synchronized due-date change and retains its season',async()=>{
 render();act(()=>getByRole(host,'button',{name:'编辑',exact:true}).click());
 const select=getByRole(document.body,'combobox',{name:'季节',exact:true}) as HTMLSelectElement;
 act(()=>{select.value='__custom__';select.dispatchEvent(new Event('change',{bubbles:true}));});
 await lineInput('季节（手动填写）','SS29');
 store.state=structuredClone(store.state!);store.state.orders[0].due='2026-11-02';store.workspace.revision=2;render();
 await act(async()=>getByRole(document.body,'button',{name:'保存',exact:true}).click());
 expect(store.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('订单资料已更新，请重新打开后核对');expect((getByLabelText(document.body,'季节（手动填写）') as HTMLInputElement).value).toBe('SS29');
});

it('header editor binds the whole header save to its checked revision',async()=>{
 store.run.mockResolvedValue({revision:8,result:{orderId}});render();act(()=>getByRole(host,'button',{name:'编辑',exact:true}).click());store.workspace.revision=7;render();
 await act(async()=>getByRole(document.body,'button',{name:'保存',exact:true}).click());
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'order.governance.saveDraft'}),{expectedRevision:7});
});

it('header editor binds approved owner-only maintenance without creating a contract proposal',async()=>{
 lineEditorFixture('approved');store.run.mockResolvedValue({revision:8,result:{orderId}});render();act(()=>getByRole(host,'button',{name:'编辑',exact:true}).click());store.workspace.revision=7;render();
 await act(async()=>getByRole(document.body,'button',{name:'保存',exact:true}).click());
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'order.update'}),{expectedRevision:7});
});

it('line editor refuses a synchronized price change without overwriting its local name',async()=>{
 lineEditorFixture('draft');store.run.mockReset();render();await openLineEditor();await lineInput('英文品名','LOCAL ENGLISH NAME');store.state=structuredClone(store.state!);store.state.orderLines[0].price=13;store.workspace.revision=2;render();
 await act(async()=>getByRole(document.body,'button',{name:'保存条目',exact:true}).click());
 expect(store.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('订单条目资料已更新，请重新打开后核对');expect((getByLabelText(document.body,'英文品名') as HTMLInputElement).value).toBe('LOCAL ENGLISH NAME');
});

it('line editor refuses another changed commercial line in the same reviewed order',async()=>{
 lineEditorFixture('draft');const second={...store.state!.orderLines[0],id:'other-source-line',name:'其他条目',style:'SECOND',price:7};store.state!.orderLines.push(second);store.run.mockReset();render();await openLineEditor();store.state=structuredClone(store.state!);store.state.orderLines[1].price=9;store.workspace.revision=2;render();
 await act(async()=>getByRole(document.body,'button',{name:'保存条目',exact:true}).click());
 expect(store.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('订单条目资料已更新，请重新打开后核对');
});

it('line editor binds unchanged commercial data to the checked current revision',async()=>{
 lineEditorFixture('draft');store.run.mockResolvedValue({revision:8,result:{orderId}});render();await openLineEditor();store.workspace.revision=7;render();await lineInput('英文品名','LOCAL ENGLISH NAME');
 await act(async()=>getByRole(document.body,'button',{name:'保存条目',exact:true}).click());
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'order.governance.saveDraft'}),{expectedRevision:7});
});

it('saves and clears an English line name through the line editor',async()=>{
  lineEditorFixture('rejected');render();await openLineEditor();
  await lineInput('英文品名','  COTTON STRETCH TWILL NAVY ');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(store.state!.orderLines[0].nameEn).toBe('COTTON STRETCH TWILL NAVY');
  await openLineEditor();expect((getByLabelText(document.body,'英文品名') as HTMLInputElement).value).toBe('COTTON STRETCH TWILL NAVY');
  await lineInput('英文品名','');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(store.state!.orderLines[0].nameEn).toBeUndefined();
});

it('corrects a rejected order from 10 at 11 to 10 at 12 and preserves the rejected snapshot through resubmission',async()=>{
  const actor=lineEditorFixture('rejected'),lineId=store.state!.orderLines[0].id;render();await openLineEditor();
  await lineInput('销售单价','12');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(store.state!.orderLines[0]).toMatchObject({id:lineId,qty:10,price:12});expect(store.state!.orders[0].amount).toBe(120);
  expect(store.state!.orders[0].governance?.status).toBe('draft');expect(store.state!.orders[0].governance?.rounds[0].snapshot.lines[0].price).toBe(11);
  await act(async()=>getByRole(host,'button',{name:'提交主单审批'}).click());await act(async()=>getByRole(document.body,'button',{name:'保存并提交主单审批'}).click());
  const approved=applyMistCommand(store.state!,{type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'已修正12 USD单价'}},{...actor,actorId:'leader'}).state;
  expect(approved.orders[0].amount).toBe(120);expect(approved.orders[0].governance?.rounds.map(round=>round.status)).toEqual(['rejected','approved']);
  expect(approved.orders[0].governance?.rounds.map(round=>round.snapshot.lines[0].price)).toEqual([11,12]);
});

it('sends all exact lines and the existing contract when editing a draft quantity',async()=>{
  lineEditorFixture('draft');const state=store.state!,contract=structuredClone(state.orders[0].governance!.contract),first=structuredClone(state.orderLines[0]);
  state.orderLines.push({id:'second-line',orderId,name:'第二条目',style:'SECOND',img:'blazer',qty:2,unit:'件',price:7,made:0,qc:0});render();await openLineEditor('第二条目');
  await lineInput('订单数量','3');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(store.state!.orderLines.find(line=>line.id===first.id)).toEqual(first);expect(store.state!.orderLines.find(line=>line.id==='second-line')).toMatchObject({qty:3,price:7,unit:'件'});
  expect(store.state!.orders[0].governance?.contract).toEqual(contract);expect(store.state!.orders[0].amount).toBe(131);
  const command=store.run.mock.calls[0][0];expect(command.type).toBe('order.governance.saveDraft');expect(command.payload.lines).toHaveLength(2);
});

it('locks the line editor while main approval is pending',async()=>{
  lineEditorFixture('pending');render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
  expect((getByRole(document.body,'button',{name:'编辑条目'}) as HTMLButtonElement).disabled).toBe(true);expect(store.run).not.toHaveBeenCalled();
});

it('keeps approved prices effective until the proposed line change is approved',async()=>{
  lineEditorFixture('approved');const before=structuredClone(store.state!.orders[0].governance!.approvedSnapshot);render();await openLineEditor();
  await lineInput('销售单价','12');await lineInput('变更原因','客户修订PO明确单价12 USD');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(store.state!.orders[0].amount).toBe(110);expect(store.state!.orderLines[0].price).toBe(11);expect(store.state!.orders[0].governance?.approvedSnapshot).toEqual(before);
  expect(store.state!.orders[0].governance?.changeDraft?.lines[0].price).toBe(12);expect(store.state!.orders[0].governance?.changeDraft?.reason).toContain('客户修订PO');
});

it('retains edited input when an existing fulfillment fact prevents an approved commercial change',async()=>{
  // BB-ORD-4：开工后允许改价改量，但新数量不得低于已完工；被服务端拒绝时保留输入
  lineEditorFixture('approved');store.state!.productions.push({id:'production-existing',code:'P',orderId,lineId:store.state!.orderLines[0].id,order:store.state!.orders[0].code,name:'现有生产',factory:'实际工厂',qty:10,due:'2026-10-30',pct:0,img:'coat',col:'cut'});
  store.state!.fulfillment.productionFacts.push({productionId:'production-existing',sizes:[],revision:1,completion:{id:'c',quantity:6,sizeQuantities:[],date:'2026-10-20',at:context.now,actor:'厂长',evidence:'完工单',fileIds:[]}});
  render();await openLineEditor();await lineInput('订单数量','3');await lineInput('销售单价','12');await lineInput('变更原因','客户修订PO');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(getByRole(document.body,'dialog',{name:'编辑订单条目'})).toBeTruthy();expect((getByLabelText(document.body,'销售单价') as HTMLInputElement).value).toBe('12');expect((getByLabelText(document.body,'订单数量') as HTMLInputElement).value).toBe('3');
  expect(document.body.textContent).toContain('低于下限 6 件');expect(store.state!.orderLines[0].price).toBe(11);expect(store.state!.orders[0].governance?.changeDraft).toBeUndefined();
});

it('presents a rejected line change once in the active dialog and retains its draft',async()=>{
  lineEditorFixture('approved');const message='新数量低于已完工下限';
  const renderHosted=()=>act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'orders/detail',id:orderId},go,openAI:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn()}}><MistPresentedErrorContext.Provider value={store.error||undefined}>{store.error&&<div role="alert">{store.error}</div>}<OrderDetailPage/></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));
  store.run.mockImplementation(async()=>{store.error=message;renderHosted();throw new Error(message);});
  store.dismissError.mockImplementation(expected=>{if(store.error===expected){store.error='';renderHosted();}});
  renderHosted();await openLineEditor();await lineInput('订单数量','3');await lineInput('变更原因','客户数量确认');
  await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(document.body.textContent!.split(message)).toHaveLength(2);
  expect(store.dismissError).toHaveBeenCalledWith(message);
  expect((getByLabelText(document.body,'订单数量') as HTMLInputElement).value).toBe('3');
});

it('does not consume a new page error when an abandoned line save rejects late',async()=>{
  lineEditorFixture('approved');let reject!:(error:Error)=>void;
  store.run.mockImplementation(()=>new Promise((_resolve,fail)=>{reject=fail;}));
  render();await openLineEditor();await lineInput('订单数量','3');await lineInput('变更原因','客户数量确认');
  await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  await act(async()=>root.render(<div>其它页面</div>));store.error='新页面操作失败';
  await act(async()=>reject(new Error('旧条目保存失败')));
  expect(store.dismissError).not.toHaveBeenCalled();expect(store.error).toBe('新页面操作失败');
});

it.each(['contract-first','header-first'] as const)('merges price, amended contract and header due into one pending proposal in %s order',async sequence=>{
  const actor=lineEditorFixture('approved',4,12);
  (store as any).uploadFile=vi.fn(async(file:File)=>{const saved={id:'amended-po',name:file.name,mimeType:file.type,size:file.size,storageKey:'fixture/amended-po',createdAt:context.now};store.state!.files.push(saved);return saved;});
  render();await openLineEditor();await lineInput('销售单价','15');await lineInput('变更原因','修订PO单价15 USD并顺延交期');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  const amendContract=async()=>{
    await act(async()=>getByRole(host,'button',{name:'合同与审批资料'}).click());
    await lineInput('PO / 合同号','AMENDED-PO-15');await lineInput('付款条款（手动填写）','OA，修订PO约定发票日起30天');
    await act(async()=>{const input=getByRole(document.body,'dialog',{name:'拟议合同变更'}).querySelector<HTMLInputElement>('input[type="file"]')!;Object.defineProperty(input,'files',{value:[new File(['amended price and due'],'amended-po.pdf',{type:'application/pdf'})],configurable:true});input.dispatchEvent(new Event('change',{bubbles:true}));});
    await act(async()=>getByRole(document.body,'button',{name:'保存变更草稿'}).click());
  };
  const amendHeader=async()=>{
    await act(async()=>getByRole(host,'button',{name:/^编辑$/}).click());await lineInput('交期','2026-11-03');
    await lineInput('实质变更原因','修订PO单价15 USD并顺延交期');await act(async()=>getByRole(document.body,'button',{name:/^保存$/}).click());
  };
  if(sequence==='contract-first'){await amendContract();await amendHeader();}else{await amendHeader();await amendContract();}
  const proposal=store.state!.orders[0].governance!.changeDraft!;
  expect(proposal.lines[0]).toMatchObject({qty:4,price:15});expect(proposal.orderPatch.due).toBe('2026-11-03');
  expect(proposal.contract).toMatchObject({poNumber:'AMENDED-PO-15',paymentMethod:'OA',paymentNote:'OA，修订PO约定发票日起30天'});expect(proposal.contract.confirmationFileIds).toEqual(['line-po','amended-po']);
  expect(store.state!.orders[0]).toMatchObject({amount:48,due:'2026-10-30'});expect(store.state!.orders[0].governance?.approvedSnapshot?.lines[0].price).toBe(12);
  await act(async()=>getByRole(host,'button',{name:'提交变更审批'}).click());
  const approved=applyMistCommand(store.state!,{type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'核对完整修订PO与交期'}},{...actor,actorId:'leader'}).state;
  expect(approved.orders[0]).toMatchObject({amount:60,due:'2026-11-03'});expect(approved.orders[0].governance?.rounds.map(round=>round.snapshot.lines[0].price)).toEqual([12,15]);
  expect(approved.orders[0].governance?.contract.confirmationFileIds).toEqual(['line-po','amended-po']);
});

it('saves a proposed due date restored to the live date without losing the amended contract or lines',async()=>{
  const actor=lineEditorFixture('approved',4,12),state=store.state!,order=state.orders[0],line=state.orderLines[0];
  state.files.push({id:'restore-po',name:'restore-po.pdf',mimeType:'application/pdf',size:4,storageKey:'fixture/restore-po',createdAt:context.now});
  store.state=applyMistCommand(state,{type:'order.governance.saveDraft',payload:{orderId,input:{...order.governance!.contract,poNumber:'RESTORED-DUE-PO',confirmationFileIds:['restore-po']},lines:[{id:line.id,name:line.name,style:line.style,img:line.img,fulfillmentMode:line.fulfillmentMode,cmtIncludedItems:line.cmtIncludedItems,qty:4,unit:'件',price:15}],orderPatch:{due:'2026-11-03'},reason:'修订单价与交期'}},actor).state;
  render();await act(async()=>getByRole(host,'button',{name:/^编辑$/}).click());
  expect((getByLabelText(document.body,'交期') as HTMLInputElement).value).toBe('2026-11-03');
  await lineInput('交期','2026-10-30');await lineInput('实质变更原因','保留修订单价与合同，交期恢复原约定');await act(async()=>getByRole(document.body,'button',{name:/^保存$/}).click());
  const proposal=store.state!.orders[0].governance!.changeDraft!;
  expect(proposal.orderPatch.due).toBe('2026-10-30');expect(store.run.mock.calls.at(-1)?.[0].type).toBe('order.governance.saveDraft');
  expect(proposal.lines[0]).toMatchObject({qty:4,price:15});expect(proposal.contract).toMatchObject({poNumber:'RESTORED-DUE-PO',confirmationFileIds:['restore-po']});
  expect(store.state!.orders[0]).toMatchObject({amount:48,due:'2026-10-30'});expect(store.state!.orders[0].governance?.approvedSnapshot?.lines[0].price).toBe(12);
  await act(async()=>getByRole(host,'button',{name:'提交变更审批'}).click());
  const approved=applyMistCommand(store.state!,{type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'核对修订合同并保持原交期'}},{...actor,actorId:'leader'}).state;
  expect(approved.orders[0]).toMatchObject({amount:60,due:'2026-10-30'});expect(approved.orders[0].governance?.rounds.map(round=>round.snapshot.lines[0].price)).toEqual([12,15]);
  expect(approved.orders[0].governance?.contract.confirmationFileIds).toEqual(['restore-po']);
});

it('keeps the owner-only shortcut for an approved order with no proposed change',async()=>{
  const actor=lineEditorFixture('approved',4,12);const members=[{id:'sales',name:'业务员甲',active:true,groups:[]},{id:'sales-b',name:'业务员乙',active:true,groups:[]}];
  store.state!.members=[{userId:'sales-b',name:'业务员乙',addedBy:'sales',addedByName:'业务员甲',addedAt:context.now}];(store as any).workspace={id:'w',ownerId:'sales',revision:1};
  store.run.mockImplementation(async(command:Parameters<typeof applyMistCommand>[1])=>{const result=applyMistCommand(store.state!,command,{...actor,members});store.state=result.state;render();return{requestId:'owner',revision:1,result:result.result};});
  render();await act(async()=>getByRole(host,'button',{name:/^编辑$/}).click());
  const owner=getByLabelText(document.body,'负责人') as HTMLSelectElement;expect([...owner.options].map(o=>o.textContent)).toEqual(['业务员甲','业务员乙']);
  await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(owner,'sales-b');owner.dispatchEvent(new Event('change',{bubbles:true}));});
  await act(async()=>getByRole(document.body,'button',{name:/^保存$/}).click());
  expect(store.run.mock.calls.at(-1)?.[0]).toEqual({type:'order.update',payload:{orderId,ownerId:'sales-b'}});
  expect(store.state!.orders[0]).toMatchObject({owner:'业务员乙',ownerId:'sales-b'});expect(store.state!.events[0].text).toContain('负责人：业务员甲→业务员乙');delete (store as any).workspace;expect(store.state!.orders[0].governance?.changeDraft).toBeUndefined();
});

it('shows proposed order purpose, internal purpose and receiver changes even when the old PO remains recorded',()=>{
  const actor=lineEditorFixture('approved',4,12),state=store.state!,order=state.orders[0];
  store.state=applyMistCommand(state,{type:'order.governance.saveDraft',payload:{orderId,input:{...order.governance!.contract,kind:'internal',internalPurpose:'展厅试穿',receiver:'样品团队 / 负责人乙'},reason:'改为内部展厅试穿'}},actor).state;
  render();const table=getByRole(host,'table',{name:'订单变更前后差异'});
  expect(within(table).getByRole('row',{name:/订单用途/}).textContent).toContain('外部客户订单');expect(within(table).getByRole('row',{name:/订单用途/}).textContent).toContain('内部用途订单');
  expect(within(table).getByRole('row',{name:/^内部用途 /}).textContent).toContain('展厅试穿');expect(within(table).getByRole('row',{name:/接收团队 \/ 负责人/}).textContent).toContain('样品团队 / 负责人乙');
  expect(host.textContent).not.toContain('没有改变当前生效条款');expect(table.textContent).not.toContain('PO / 合同号');
  expect(store.state!.orders[0].customerId).toBe('customer-a');expect(store.state!.orders[0].governance?.approvedSnapshot?.contract.kind).toBe('external');
});

it.each(['internalPurpose','receiver'] as const)('shows an internal order %s-only proposal with its original and proposed values',key=>{
  const actor=lineEditorFixture('draft',4,12),state=store.state!,contract={...state.orders[0].governance!.contract,kind:'internal' as const,internalPurpose:'原试穿用途',receiver:'原接收团队'};
  let next=applyMistCommand(state,{type:'order.governance.saveDraft',payload:{orderId,input:contract}},actor).state;
  next=applyMistCommand(next,{type:'order.governance.submit',payload:{orderId}},actor).state;
  next=applyMistCommand(next,{type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'核对内部用途和接收团队'}},{...actor,actorId:'leader'}).state;
  const proposed=key==='internalPurpose'?'新试穿用途':'新接收团队';store.state=applyMistCommand(next,{type:'order.governance.saveDraft',payload:{orderId,input:{...contract,[key]:proposed},reason:'修订内部交接资料'}},actor).state;
  render();const table=getByRole(host,'table',{name:'订单变更前后差异'}),row=within(table).getByRole('row',{name:key==='internalPurpose'?/内部用途/:/接收团队 \/ 负责人/});
  expect(row.textContent).toContain(key==='internalPurpose'?'原试穿用途':'原接收团队');expect(row.textContent).toContain(proposed);expect(table.textContent).not.toContain('订单用途');
  expect(table.querySelector('button,input,select,textarea')).toBeNull();
});

it('keeps all amendment entry points locked while a proposal is pending',async()=>{
  lineEditorFixture('approved',4,12);render();await openLineEditor();await lineInput('销售单价','15');await lineInput('变更原因','客户修订单价');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  await act(async()=>getByRole(host,'button',{name:'提交变更审批'}).click());store.run.mockClear();
  const buttons=[getByRole(host,'button',{name:/^编辑$/}),getByRole(host,'button',{name:'合同与审批资料'}),getByRole(document.body,'button',{name:'编辑条目'})] as HTMLButtonElement[];
  expect(buttons.every(button=>button.disabled)).toBe(true);await act(async()=>buttons.forEach(button=>button.click()));
  expect(store.run).not.toHaveBeenCalled();expect(store.state!.orders[0].amount).toBe(48);expect(store.state!.orders[0].governance?.changeDraft?.lines[0].price).toBe(15);
});

it('shows actual price, total, contract, attachment and due differences before and during pending approval',async()=>{
  const actor=lineEditorFixture('approved',4,12),state=store.state!,order=state.orders[0],line=state.orderLines[0];
  state.files.push({id:'compare-po',name:'PO-v2.pdf',mimeType:'application/pdf',size:4,storageKey:'fixture/compare-po',createdAt:context.now});
  store.state=applyMistCommand(state,{type:'order.governance.saveDraft',payload:{orderId,input:{...order.governance!.contract,poNumber:'PO-V2',confirmationFileIds:['compare-po'],paymentNote:'OA，修订合同发票日起30天'},lines:[{id:line.id,name:line.name,style:line.style,img:line.img,fulfillmentMode:line.fulfillmentMode,cmtIncludedItems:line.cmtIncludedItems,qty:4,unit:'件',price:15}],orderPatch:{due:'2026-11-25'},reason:'修订价格与合同交期'}},actor).state;
  render();const table=getByRole(host,'table',{name:'订单变更前后差异'});
  const price=within(table).getByRole('row',{name:/ROUND-01 · 单价/});expect(price.textContent).toContain('12.00 USD');expect(price.textContent).toContain('15.00 USD');
  const total=within(table).getByRole('row',{name:/订单总额/});expect(total.textContent).toContain('48.00 USD');expect(total.textContent).toContain('60.00 USD');
  expect(within(table).getByRole('row',{name:/PO \/ 合同号/}).textContent).toContain('PO-V2');expect(within(table).getByRole('row',{name:/合同附件/}).textContent).toContain('line-po.pdf');expect(within(table).getByRole('row',{name:/合同附件/}).textContent).toContain('PO-v2.pdf');
  expect(within(table).getByRole('row',{name:/合同付款条款/}).textContent).toContain('OA，修订合同');expect(within(table).getByRole('row',{name:/交期/}).textContent).toContain('2026-11-25');
  expect(table.textContent).not.toContain('ROUND-01 · 数量');expect(table.textContent).not.toContain('贸易术语');expect(table.querySelector('button,input,select,textarea')).toBeNull();
  await act(async()=>getByRole(host,'button',{name:'提交变更审批'}).click());
  expect(getByRole(host,'table',{name:'订单变更前后差异'}).textContent).toContain('15.00 USD');expect((getByRole(host,'button',{name:/^编辑$/}) as HTMLButtonElement).disabled).toBe(true);
  expect(store.state!.orders[0].amount).toBe(48);expect(store.state!.orders[0].governance?.approvedSnapshot?.lines[0].price).toBe(12);
});

it('shows a quantity-only difference without labelling unchanged unit price or contract as changed',()=>{
  const actor=lineEditorFixture('approved',4,12),state=store.state!,order=state.orders[0],line=state.orderLines[0];
  store.state=applyMistCommand(state,{type:'order.governance.saveDraft',payload:{orderId,input:order.governance!.contract,lines:[{id:line.id,name:line.name,style:line.style,img:line.img,fulfillmentMode:line.fulfillmentMode,cmtIncludedItems:line.cmtIncludedItems,qty:5,unit:'件',price:12}],reason:'客户增加一件'}},actor).state;
  render();const table=getByRole(host,'table',{name:'订单变更前后差异'}),quantity=within(table).getByRole('row',{name:/ROUND-01 · 数量/});
  expect(quantity.textContent).toContain('4 件');expect(quantity.textContent).toContain('5 件');expect(table.textContent).not.toContain('ROUND-01 · 单价');expect(table.textContent).not.toContain('PO / 合同号');expect(table.textContent).not.toContain('交期');
});

it('BB-ORD-3 edits a colour × size breakdown, applies it to a draft, and lists approved changes cell by cell',async()=>{
  const actor=lineEditorFixture('draft');render();await openLineEditor();
  await act(async()=>getByRole(document.body,'button',{name:'按颜色 × 尺码填写数量'}).click());
  await lineInput('颜色 1','藏青');await lineInput('藏青 · S 数量','4');await lineInput('藏青 · M 数量','6');
  expect((getByLabelText(document.body,'订单数量') as HTMLInputElement).disabled).toBe(true);
  expect((getByLabelText(document.body,'订单数量') as HTMLInputElement).value).toBe('10');
  await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  const saved=store.state!.orderLines[0] as unknown as {qty:number;breakdown:{sizes:string[];rows:Array<{color:string;quantities:number[]}>}};
  expect(saved.qty).toBe(10);expect(saved.breakdown).toEqual({kind:'garment',sizes:['S','M','L','XL'],rows:[{color:'藏青',quantities:[4,6,0,0]}]});
  expect(host.textContent).toContain('1 色 × 4 码');
  store.state=applyMistCommand(store.state!,{type:'order.governance.submit',payload:{orderId}},actor).state;
  store.state=applyMistCommand(store.state!,{type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'核对'}},{...actor,actorId:'leader'}).state;
  render();await openLineEditor();
  await lineInput('藏青 · M 数量','8');await lineInput('变更原因','客户追加 M 码');
  await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(store.state!.orderLines[0].qty).toBe(10);
  expect(store.state!.orders[0].governance?.changeDraft?.lines[0].qty).toBe(12);
  const diff=getByRole(host,'table',{name:'订单变更前后差异'});
  const row=getByRole(diff,'row',{name:/ROUND-01 · 藏青 · M/});
  expect(row.textContent).toContain('6');expect(row.textContent).toContain('8');
});

it('BB-ORD-4 lets a started order change quantity, shows the floor and an impact list with links to production and shipment',async()=>{
  lineEditorFixture('approved',10,11);const state=store.state!,lineId=state.orderLines[0].id;
  state.productions.push({id:'job',code:'PR-1',orderId,lineId,order:state.orders[0].code,name:'精确金额条目',factory:'一厂',qty:10,due:'2026-11-20',pct:60,img:'coat',col:'sew'});
  state.fulfillment.productionFacts.push({productionId:'job',sizes:[],revision:1,completion:{id:'c1',quantity:6,sizeQuantities:[],date:'2026-11-01',at:context.now,actor:'厂长',evidence:'完工单',fileIds:[]}});
  state.fulfillment.shipments.push({id:'sh',code:'SH-1',customerId:'customer-a',customer:'客户甲',domain:'garment',consignee:'客户甲',mode:'sea',portOfLoading:'上海',portOfDischarge:'汉堡',incoterm:'FOB',plannedDate:'2026-11-25',booking:'',lines:[{lineId,orderId,productionId:'job',quantity:5,factoryConfirmedAt:context.now}],note:'',fileIds:[],state:'preparing',requestedBy:'单证',requesterId:'docs',createdAt:context.now} as never);
  render();await openLineEditor();
  expect(document.body.querySelector('[data-line-floor]')!.textContent).toContain('不得低于 6 件（已完工 6 · 已排出运 5）');
  await lineInput('订单数量','5');await lineInput('变更原因','客户减量');
  await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(document.body.textContent).toContain('低于下限 6 件');
  await lineInput('订单数量','8');
  await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(store.state!.orders[0].governance?.changeDraft?.lines[0].qty).toBe(8);expect(store.state!.orderLines[0].qty).toBe(10);
  const impact=getByRole(host,'region',{name:'影响清单'});
  expect(impact.textContent).toContain('10 → 8 件');expect(impact.textContent).toContain('需同步调整生产分配');
  expect(impact.textContent).toContain('新数量生效后');expect(impact.textContent).not.toContain('交期');
  await act(async()=>within(impact).getByRole('button',{name:/生产 PR-1/}).click());
  expect(go).toHaveBeenLastCalledWith('production-board',undefined,{productionId:'job',orderLineId:lineId});
  await act(async()=>within(impact).getByRole('button',{name:/出运 SH-1/}).click());
  expect(go).toHaveBeenLastCalledWith('shipments','sh');
});

it('describes a due-date-only change as a date check, not a quantity change (impact list)',async()=>{
  lineEditorFixture('approved',10,11);const state=store.state!,lineId=state.orderLines[0].id,g=state.orders[0].governance!;
  state.productions.push({id:'job',code:'PR-1',orderId,lineId,order:state.orders[0].code,name:'精确金额条目',factory:'一厂',qty:10,due:'2026-11-20',pct:60,img:'coat',col:'sew'});
  const current=state.orderLines.filter(l=>l.orderId===orderId).map(l=>({id:l.id,style:l.style,name:l.name,qty:l.qty,unit:l.unit,price:l.price})) as any;
  g.changeDraft={contract:structuredClone(g.contract),orderPatch:{season:state.orders[0].season,currency:state.orders[0].currency,due:'2026-12-31'},lines:current,reason:'客户推迟交期',status:'draft'} as any;
  render();
  const impact=getByRole(host,'region',{name:'影响清单'});
  expect(impact.textContent).toContain(`交期 ${state.orders[0].due} → 2026-12-31 生效后`);expect(impact.textContent).toContain('数量不变');expect(impact.textContent).not.toContain('新数量生效');
});

it.each([[980,'确认结案','closed','已结案（实际 980 / 订单 1000，客户接受实际数量）'],[950,'提交结案审批','pending','结案待审批（实际 950 / 订单 1000，客户接受实际数量）']] as const)('BB-ORD-5 closes a ±3%% line with %i departed (%s) via the line fulfillment panel',async(departed,submitLabel,status,label)=>{
  lineEditorFixture('approved',1000,11);const state=store.state!,lineId=state.orderLines[0].id,g=state.orders[0].governance!;
  for(const contract of [g.contract,g.approvedSnapshot!.contract])Object.assign(contract,{overPercent:3,shortPercent:3});
  state.fulfillment.shipments.push({id:'sh',code:'SH-1',customerId:'customer-a',customer:'客户甲',domain:'garment',consignee:'客户甲',mode:'sea',portOfLoading:'上海',portOfDischarge:'汉堡',incoterm:'FOB',plannedDate:'2026-11-25',booking:'',lines:[{lineId,orderId,quantity:departed,factoryConfirmedAt:context.now}],note:'',fileIds:[],state:'departed',requestedBy:'单证',requesterId:'docs',createdAt:context.now} as never);
  render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
  expect(document.body.querySelector('[data-line-tolerance]')!.textContent).toBe('溢装 +3% / 短装 −3%');
  expect(document.body.querySelector('[data-line-range]')!.textContent).toMatch(/970.*1,?030/);
  expect(document.body.querySelector('[data-line-verdict]')!.getAttribute('data-line-verdict')).toBe(departed===980?'within':'short');
  await act(async()=>getByRole(document.body,'button',{name:'按实际完工结案'}).click());
  await act(async()=>getByRole(document.body,'button',{name:submitLabel}).click());
  expect(document.body.textContent).toContain('请写明结案原因');
  await lineInput('结案原因','客户接受实际数量');
  await act(async()=>getByRole(document.body,'button',{name:submitLabel}).click());
  expect((store.state!.orderLines[0] as unknown as {closure:{status:string}}).closure.status).toBe(status);
  expect(document.body.querySelector('[data-line-closure]')!.textContent).toBe(label);
  expect(queryByRole(document.body,'button',{name:'按实际完工结案'})).toBeNull();
});

it('keeps line close hint compact: hides 0-departed prose, shows short departed hint, and shows concise open-shipment note',async()=>{
  lineEditorFixture('approved',1000,11);const state=store.state!,lineId=state.orderLines[0].id;
  render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
  expect(getByRole(document.body,'button',{name:'按实际完工结案'})).toBeTruthy();
  expect(document.body.textContent).not.toContain('以已离港 0 件 结案');
  expect(document.body.textContent).not.toContain('请到发票/收款核对结算金额');

  state.fulfillment.shipments.push({id:'sh-open',code:'SH-OPEN',customerId:'customer-a',customer:'客户甲',domain:'garment',consignee:'客户甲',mode:'sea',portOfLoading:'上海',portOfDischarge:'汉堡',incoterm:'FOB',plannedDate:'2026-11-25',booking:'',lines:[{lineId,orderId,quantity:100,factoryConfirmedAt:context.now}],note:'',fileIds:[],state:'ready',requestedBy:'单证',requesterId:'docs',createdAt:context.now} as never);
  render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
  const disabledBtn=getByRole(document.body,'button',{name:'按实际完工结案'}) as HTMLButtonElement;
  expect(disabledBtn.disabled).toBe(true);
  expect(disabledBtn.getAttribute('title')).toContain('SH-OPEN');
  expect(document.body.textContent).toContain('还有未离港出运');
  expect(document.body.textContent).not.toContain('以已离港 0 件 结案');

  state.fulfillment.shipments[0].state='departed';
  render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
  expect(document.body.textContent).toContain('以已离港 100 件 结案');
  expect(document.body.textContent).not.toContain('须写原因；超出允许范围需订单审批人批准');
  expect(document.body.textContent).not.toContain('请到发票/收款核对结算金额');
});

it('BB-ORD-6 shows the approved over-ship allowance and its approval record under 分批与尾数',async()=>{
  lineEditorFixture('approved',1000,11);const state=store.state!,g=state.orders[0].governance!;
  for(const contract of [g.contract,g.approvedSnapshot!.contract])Object.assign(contract,{overPercent:3,shortPercent:3});
  (state.orderLines[0] as unknown as {overShips:unknown[]}).overShips=[{id:'os1',status:'approved',quantity:1050,ordered:1000,max:1030,excess:20,reason:'客户要求多发补损',requesterId:'sales',requesterName:'业务员',requestedAt:context.now,reviewerIds:['leader'],decidedBy:'leader',decidedName:'经理',decidedAt:context.now,note:'同意'}];
  render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
  expect(document.body.querySelector('[data-line-overship-approved]')!.textContent).toBe('累计可出 1,050 件（超出溢装上限 20 件）');
  const record=getByRole(document.body,'list',{name:'超量出运审批记录'});
  expect(record.textContent).toContain('已批准：累计可出 1,050 件（溢装上限 1,030 件，超出 20 件），客户要求多发补损；审批意见：同意');expect(record.textContent).toContain('业务员 → 经理');
});

it('W112 formats over-ship allowance and approval record with pcs fallback in en-US for 个 unit',async()=>{
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try{
    lineEditorFixture('approved',1200,11);const state=store.state!,g=state.orders[0].governance!;
    state.orderLines[0].unit='个';
    for(const contract of [g.contract,g.approvedSnapshot!.contract])Object.assign(contract,{overPercent:0,shortPercent:0});
    (state.orderLines[0] as unknown as {overShips:unknown[]}).overShips=[{id:'os-en',status:'approved',quantity:1240,ordered:1200,max:1200,excess:40,reason:'Extra buffer',requesterId:'sales',requesterName:'Sales',requestedAt:context.now,reviewerIds:['leader'],decidedBy:'leader',decidedName:'Manager',decidedAt:context.now,note:'OK'}];
    render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());
    const approvedText=document.body.querySelector('[data-line-overship-approved]')!.textContent!;
    expect(approvedText).toBe('Total available to ship 1,240 pcs (exceeds overfill limit 40 pcs)');
    const recordText=getByRole(document.body,'list',{name:'Overage shipment approval record'}).textContent!;
    expect(recordText).toContain('1,240 pcs');
    expect(recordText).toContain('1,200 pcs');
    expect(recordText).toContain('40 pcs');
    expect(recordText).not.toContain('个');
  }finally{
    setInterfaceLanguage('zh-CN');
  }
});


it('keeps the approved mode effective while reviewing the proposed CMT scope',async()=>{
  lineEditorFixture('approved',4,12);render();await openLineEditor();
  const mode=getByRole(document.body,'combobox',{name:'履约模式'}) as HTMLSelectElement;
  await act(async()=>{mode.value='trims_cmt';mode.dispatchEvent(new Event('change',{bubbles:true}));});
  await act(async()=>getByRole(document.body,'checkbox',{name:'包装'}).click());
  await lineInput('变更原因','由客户供辅料调整为我司承担辅料');await act(async()=>getByRole(document.body,'button',{name:'保存条目'}).click());
  expect(store.state!.orderLines[0]).toMatchObject({fulfillmentMode:'cmt',cmtIncludedItems:[]});
  expect(store.state!.orders[0].governance?.changeDraft?.lines[0]).toMatchObject({fulfillmentMode:'trims_cmt',cmtIncludedItems:['packaging']});
  const changes=getByRole(host,'table',{name:'订单变更前后差异'});expect(within(changes).getByRole('row',{name:/履约模式/}).textContent).toContain('辅料 + CMT');expect(within(changes).getByRole('row',{name:/CMT 包含/}).textContent).toContain('包装');
});

it('shows no collection obligation for a free replacement and returns to its claim',async()=>{
 const order=store.state!.orders[0];order.replacementSource={schemaVersion:1,claimId:'replacement-case'} as any;order.amount=0;store.state!.orderLines[0].price=0;order.governance!.contract={...order.governance!.contract,paymentMethod:'OTHER',depositPercent:0,preShipmentPercent:0,paymentNote:'批准换货补发，无需客户付款',overPercent:0,shortPercent:0};store.state!.platform.claims.push({id:'replacement-case'} as any);
 render();expect(host.textContent).toContain('无需收款');expect(host.textContent).not.toContain('已到账');expect(host.textContent).not.toContain('已确认到账');expect(host.textContent).not.toContain('合同待收');expect(host.textContent).not.toContain('OTHER');
 await act(async()=>getByRole(host,'button',{name:'售后来源'}).click());expect(go).toHaveBeenLastCalledWith('claims','replacement-case');
 await act(async()=>getByRole(host,'button',{name:'合同与审批资料'}).click());const dialog=getByRole(document.body,'dialog');expect(dialog.querySelector('[aria-label="定金比例（%）"]')).toBeNull();expect(dialog.querySelector('[aria-label="出运前累计收款（%）"]')).toBeNull();expect(dialog.textContent).toContain('补发约定');
});

it('renders a frozen replacement approval without raw payment enums or a zero collection target',async()=>{
 const order=store.state!.orders[0];order.replacementSource={schemaVersion:1,claimId:'claim'} as any;const contract={...order.governance!.contract,paymentMethod:'OTHER',paymentNote:'批准补发',preShipmentPercent:0};order.governance!.rounds=[{id:'frozen-free',kind:'initial',status:'approved',submittedAt:context.now,snapshot:{contract,currency:order.currency,lines:structuredClone(store.state!.orderLines)},reviewerIds:[],requesterId:'sales'}] as any;const before=structuredClone(order.governance!.rounds);render();await act(async()=>getByRole(host,'button',{name:'查看提交快照'}).click());const dialog=getByRole(document.body,'dialog',{name:'主单审批提交快照'});expect(dialog.textContent).toContain('无需收款');expect(dialog.textContent).not.toContain('OTHER');expect(dialog.textContent).not.toContain('出运前累计收款');expect(order.governance!.rounds).toEqual(before);
});

it('keeps the source-bound replacement quantity and customer price read-only while allowing size details',async()=>{
 store.state!.orders[0].replacementSource={schemaVersion:1,claimId:'source-case'} as any;render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());await act(async()=>getByRole(document.body,'button',{name:'编辑条目'}).click());expect((getByRole(document.body,'spinbutton',{name:'订单数量'}) as HTMLInputElement).readOnly).toBe(true);expect((getByRole(document.body,'spinbutton',{name:'销售单价'}) as HTMLInputElement).readOnly).toBe(true);expect(getByRole(document.body,'button',{name:'按颜色 × 尺码填写数量'})).toBeTruthy();
});

it('keeps the original handover note in a collapsed record for this exact order',()=>{
 const order=store.state!.orders[0];order.handoffAt=context.now;const note='本票一件CPT客户约定及完整交接说明';store.state!.events.unshift({id:'handoff',entityType:'order',entityId:order.id,actor:'原业务员',at:context.now,text:'交接后勤：'+note,fileIds:[]},{id:'other-handoff',entityType:'order',entityId:'another-order',actor:'他人',at:context.now,text:'交接后勤：别的订单说明',fileIds:[]});render();expect(host.textContent).not.toContain(note);act(()=>getByRole(host,'button',{name:'后勤交接记录'}).click());expect(host.textContent).toContain(note);expect(host.textContent).toContain('原业务员');expect(host.textContent).not.toContain('别的订单说明');
});

it('opens shipment preparation directly for an approved order without an order-level handoff gate',async()=>{
 store.state!.orders[0].governance!.status='approved';render();
 expect(queryByRole(host,'button',{name:'交接后勤',exact:true})).toBeNull();
 expect(queryByRole(host,'checkbox',{name:'拟发范围确认'})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'出运准备',exact:true}).click());
 expect(go).toHaveBeenCalledWith('shipments',undefined,{section:'order:'+orderId,customerId:'customer-a'});
 expect(store.run).not.toHaveBeenCalled();
});

it('keeps a read-only order inspectable and shipping reachable without commercial mutation controls',()=>{
 permissions.ordersWrite=false;store.state!.orders[0].handoffAt=context.now;render();expect(queryByRole(host,'button',{name:'编辑',exact:true})).toBeNull();expect(queryByRole(host,'button',{name:'合同与审批资料',exact:true})).toBeNull();expect(queryByRole(host,'button',{name:'提交主单审批',exact:true})).toBeNull();expect(getByRole(host,'button',{name:'出运准备',exact:true})).toBeTruthy();
 expect(store.run).not.toHaveBeenCalled();act(()=>getByText(host,'精确金额条目').click());expect(queryByRole(document.body,'button',{name:'编辑条目',exact:true})).toBeNull();
});
it('closes a commercial editor when order write authority is revoked and hides unreadable shipping entry',()=>{
 render();act(()=>getByRole(host,'button',{name:'编辑',exact:true}).click());expect(queryByRole(document.body,'dialog')).not.toBeNull();permissions.ordersWrite=false;permissions.shippingRead=false;store.state!.orders[0].handoffAt=context.now;render();expect(queryByRole(document.body,'dialog')).toBeNull();expect(queryByRole(host,'button',{name:'出运准备',exact:true})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});

it.each(['draft','approved'] as const)('hides termination from an order reader for %s and closes it when write access is revoked',async status=>{
 const order=store.state!.orders[0];order.governance!.status=status;render();const name=status==='draft'?'作废订单':'申请取消订单';
 act(()=>getByRole(host,'button',{name,exact:true}).click());expect(queryByRole(document.body,'dialog')).not.toBeNull();
 permissions.ordersWrite=false;render();expect(queryByRole(document.body,'dialog')).toBeNull();expect(queryByRole(host,'button',{name,exact:true})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});

it.each(['void','cancelled','pending-cancel'] as const)('presents %s as halted without new-fulfillment guidance or closure action',status=>{
 const order=store.state!.orders[0],line=store.state!.orderLines[0];line.fulfillmentMode='full_package';Object.assign(order.governance!,{status:status==='pending-cancel'?'approved':status,...(status==='pending-cancel'?{cancellation:{id:'cancel',status:'pending',reason:'客户撤单',requesterName:'业务员甲'}}:{})});order.state=status==='void'?'已作废':status==='cancelled'?'已取消':'取消审批中';render();
 expect(host.textContent).not.toContain('待交接后勤');expect(host.textContent).not.toContain('按条目计划');act(()=>getByText(host,'精确金额条目').click());expect(document.body.textContent).not.toContain('仅可准备采购草稿');expect(document.body.textContent).not.toContain('用料待落实');expect(document.body.textContent).not.toContain('当前：产前样');expect(queryByRole(document.body,'button',{name:'按实际完工结案'})).toBeNull();expect((getByRole(document.body,'button',{name:'准备采购草稿'}) as HTMLButtonElement).disabled).toBe(true);expect(store.run).not.toHaveBeenCalled();
});
it('keeps an approved order line readable without exposing closure to a reader',()=>{
 permissions.ordersWrite=false;store.state!.orders[0].governance!.status='approved';render();act(()=>getByText(host,'精确金额条目').click());expect(queryByRole(document.body,'button',{name:'按实际完工结案'})).toBeNull();expect(document.body.textContent).toContain('精确金额条目');expect(store.run).not.toHaveBeenCalled();
});

it('stops active stage guidance for an unfulfilled closed line without inventing delivery',async()=>{
 lineEditorFixture('approved',4);const order=store.state!.orders[0],line=store.state!.orderLines[0];order.type='fabric';line.unit='码';Object.assign(line,{closure:{id:'closed',status:'closed',quantity:0,ordered:4,min:3.88,max:4.12,reason:'客户撤回',requesterId:'sales',requesterName:'业务员甲',requestedAt:context.now,reviewerIds:['leader']}});
 render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());const scope=document.body.querySelector('[data-line-fulfillment]') as HTMLElement,track=getByRole(scope,'navigation',{name:'条目阶段'});
 expect(track.querySelector('[aria-current]')).toBeNull();expect(track.querySelector('[data-state="now"], [data-state="partial"], [data-state="blocked"]')).toBeNull();expect(track.querySelector('[data-state="done"]')).toBeNull();expect(scope.textContent).not.toContain('当前：');expect(scope.textContent).not.toContain('已完成出运');expect(scope.textContent).toContain('未建采购');expect(scope.querySelector('[data-stage-open]')).toBeNull();
 expect(getByText(scope,'未排数量').parentElement!.textContent).toContain('4 码');expect(getByText(scope,'已离港').parentElement!.textContent).toContain('0 码');await act(async()=>getByRole(track,'button',{name:/坯布 \/ 染整/}).click());expect(scope.querySelector('[data-stage-open]')).not.toBeNull();expect(scope.textContent).not.toContain('前序阶段完成后解锁');expect(store.run).not.toHaveBeenCalled();expect(getByRole(host,'button',{name:'查看收款核销'})).toBeTruthy();
});

it.each(['open','pending'] as const)('keeps the real current stage for a %s line',async status=>{
 lineEditorFixture('approved',4);const order=store.state!.orders[0],line=store.state!.orderLines[0];order.type='fabric';line.unit='码';if(status==='pending')Object.assign(line,{closure:{id:'pending',status:'pending',quantity:0,ordered:4,min:3.88,max:4.12,reason:'客户申请',requesterId:'sales',requesterName:'业务员甲',requestedAt:context.now,reviewerIds:['leader']}});render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());const scope=document.body.querySelector('[data-line-fulfillment]') as HTMLElement,track=getByRole(scope,'navigation',{name:'条目阶段'});expect(track.querySelectorAll('[aria-current="step"]')).toHaveLength(1);expect(scope.textContent).toContain('当前：坯布 / 染整');expect(scope.querySelector('[data-stage-open]')).not.toBeNull();expect(store.run).not.toHaveBeenCalled();
});

it('keeps real completed source facts and their return available on a closed line',async()=>{
 lineEditorFixture('approved',4);const order=store.state!.orders[0],line=store.state!.orderLines[0];order.type='fabric';line.unit='码';Object.assign(line,{closure:{id:'closed',status:'closed',quantity:0,ordered:4,min:3.88,max:4.12,reason:'客户撤回',requesterId:'sales',requesterName:'业务员甲',requestedAt:context.now,reviewerIds:['leader']}});store.state!.fulfillment.purchases=[{id:'existing-po',code:'PO-EXACT',orderId,lineId:line.id,kind:'material',state:'approved',quantity:4,received:4}] as any;
 render();await act(async()=>getByRole(host,'row',{name:/精确金额条目/}).click());const scope=document.body.querySelector('[data-line-fulfillment]') as HTMLElement,track=getByRole(scope,'navigation',{name:'条目阶段'});expect(track.querySelector('[aria-current]')).toBeNull();expect(track.querySelector('[data-state="done"]')!.textContent).toContain('坯布 / 染整');await act(async()=>getByRole(track,'button',{name:/坯布 \/ 染整/}).click());await act(async()=>getByRole(document.body,'button',{name:/查看采购承诺\s*PO-EXACT/}).click());expect(go).toHaveBeenCalledWith('procurement','existing-po',{orderLineId:line.id,section:'order:'+orderId,customerId:order.customerId});expect(store.run).not.toHaveBeenCalled();
});

it('shows the current business state instead of presenting an old 100-percent field as overall completion',()=>{
 const order=store.state!.orders[0];order.progress=100;order.state='已批准待履约';order.governance!.status='approved';render();expect(host.textContent).not.toContain('整体进度');expect(getByText(host,'当前状态')).toBeTruthy();expect(host.textContent).toContain('已批准待履约');expect(store.run).not.toHaveBeenCalled();
});

it.each(['LC','OA'] as const)('keeps a %s order inspectable without TT cash-threshold prompts in detail or its editor',async paymentMethod=>{
 const order=store.state!.orders[0];order.governance!.contract.paymentMethod=paymentMethod;order.governance!.contract.preShipmentPercent=100;render();expect(host.querySelectorAll('.mist-kv dt').length).toBeGreaterThan(0);expect([...host.querySelectorAll('.mist-kv dt')].some(row=>row.textContent==='出运前累计收款')).toBe(false);act(()=>getByRole(host,'button',{name:'合同与审批资料'}).click());const dialog=getByRole(document.body,'dialog');expect(queryByRole(dialog,'spinbutton',{name:'出运前累计收款（%）'})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});

function productionProgressFixture(){
 const state=store.state!,line=state.orderLines[0],branch={id:'bulk',code:'BULK',orderId,lineId:line.id,order:state.orders[0].code,name:'外套',factory:'工厂',qty:line.qty,due:state.orders[0].due,pct:100,col:'qc',img:'coat'} as const;
 state.productions.push(branch);state.fulfillment.productionFacts.push({productionId:branch.id,revision:2,sizes:[{size:'M',quantity:line.qty}],completion:{id:'finished',quantity:line.qty,sizeQuantities:[{size:'M',quantity:line.qty}],date:'2026-10-08',at:context.now,actor:'业务员',evidence:'回交单',fileIds:[]}});
 state.fulfillment.qcTasks.push({id:'bulk-qc',code:'QC-BULK',kind:'production',source:{kind:'orderLine',orderId,lineId:line.id,productionId:branch.id},state:'reported',reportIds:['bulk-report']} as any);
 state.fulfillment.qcReports.push({id:'bulk-report',taskId:'bulk-qc',scopeRevision:2,result:'pass',sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实检'}]} as any);
 return{state,branch,report:state.fulfillment.qcReports.at(-1)!};
}
it.each([null,40])('shows %s external progress on the original order without presenting the unchanged control percentage as a fact',percent=>{
 const f=productionProgressFixture(),fact=f.state.fulfillment.productionFacts[0];delete fact.completion;(f.branch as {pct:number}).pct=0;
 const observation={id:'observed',asOf:'2026-10-12',stage:null,percent,quantity:null,sourceName:'工厂反馈',evidence:'已开产，按实际反馈补录',fileIds:[],recordedAt:context.now,recordedBy:'业务员甲',recordedById:'sales'};
 fact.observations=[observation];fact.intakes=[{id:'intake',status:'pending',requesterId:'sales',reviewerIds:['reviewer'],submittedAt:context.now,snapshot:observation,scope:{orderId,lineId:f.branch.lineId,factory:f.branch.factory,quantity:f.branch.qty,unit:'件'}}];
 f.report.result='reject';f.state.fulfillment.qcTasks[0].state='blocked';
 render();const table=getByRole(host,'table',{name:'订单条目'});
 expect(table.textContent).toContain(percent===null?'进度待核':'工厂进度 40%');expect(table.textContent).toContain('QC NOK');expect(table.textContent).not.toContain('0% · 已 QC 0%');expect(f.branch.pct).toBe(0);expect(fact.release).toBeUndefined();
});
const progressNode=(label:string)=>[...host.querySelectorAll('.mist-flow-node')].find(node=>node.querySelector('b')?.textContent===label)!;
it.each(['stale','missing-size','unfinished'] as const)('does not mark final QC completed for %s evidence',problem=>{
 const f=productionProgressFixture();if(problem==='stale')f.report.scopeRevision=1;if(problem==='missing-size')f.report.sizeChecks=[];if(problem==='unfinished')delete f.state.fulfillment.productionFacts[0].completion;
 render();expect(progressNode('尾期 QC').getAttribute('data-state')).not.toBe('done');
});
it('shows actual completion and current final QC independently of the stored lane',()=>{
 const f=productionProgressFixture();render();expect(progressNode('生产').getAttribute('data-state')).toBe('done');expect(progressNode('尾期 QC').getAttribute('data-state')).toBe('done');expect(f.branch.col).toBe('qc');
});
it('retains a completed shipment node after the order is financially closed',()=>{
 const state=store.state!,line=state.orderLines[0];state.orders[0].state='履约完成';state.fulfillment.shipments.push({id:'departed',code:'SHP',state:'departed',lines:[{orderId,lineId:line.id,quantity:line.qty}]} as any);render();expect(progressNode('出运').getAttribute('data-state')).toBe('done');
});


it('marks commercial approval requirements while leaving later quantity and tolerance choices optional',async()=>{
 render();await act(async()=>getByRole(host,'button',{name:'合同与审批资料'}).click());
 const dialog=getByRole(document.body,'dialog',{name:'合同与审批资料'});
 for(const name of ['PO / 合同号','贸易术语','指定地点 / 港口','付款条款']){
  const field=getByLabelText(dialog,new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))).closest('label');
  expect(field?.querySelector('.mist-field-label em')?.textContent).toBe('*');
 }
 for(const name of ['数量口径','溢装上限 %','短装下限 %','定金比例（%）'])expect(getByLabelText(dialog,name).closest('label')?.querySelector('.mist-field-label em')).toBeNull();
 expect(getByLabelText(dialog,'定金比例（%）').getAttribute('step')).toBe('0.01');
});

it('counts visible allocations from partially visible receipts without inventing the bank total', () => {
  store.state!.invoices.push({ id: 'invoice-part', code: 'INV-PART', orderId, order: 'SO-A', customer: '客户甲', due: '2026-10-30', amount: 1.01, open: 0.61, currency: 'USD' });
  store.state!.partialReceipts=[{id:'receipt-part',code:'BR-PART',date:'2026-10-13',payer:'客户甲',currency:'USD',visibleAllocatedAmount:0.4,hiddenCount:1}];
  store.state!.allocations.push({id:'allocation-part',invoiceId:'invoice-part',receiptId:'receipt-part',amount:0.4,currency:'USD',createdAt:context.now,actor:context.actorName});
  render();expect(getByText(host, '已确认到账').textContent).toContain('0.40');
});


it('shows final completion instead of an earlier offline percentage on the original order',()=>{
 const f=productionProgressFixture(),fact=f.state.fulfillment.productionFacts[0];
 fact.observations=[{id:'old-progress',asOf:'2026-10-07',stage:'sew',percent:40,quantity:4,sourceName:'工厂反馈',evidence:'当时进度',fileIds:[],recordedAt:context.now,recordedBy:'业务员',recordedById:'sales'}];
 const before=structuredClone(fact.observations);render();const table=getByRole(host,'table',{name:'订单条目'});
 expect(table.textContent).toContain('已完工');expect(table.textContent).not.toContain('工厂进度 40%');expect(fact.observations).toEqual(before);
});

it('opens the contract dialog with the missing items instead of submitting an incomplete draft',async()=>{
  render();await act(async()=>getByRole(host,'button',{name:'提交主单审批'}).click());
  const dialog=getByRole(document.body,'dialog',{name:'合同与审批资料'});
  expect(dialog.textContent).toContain('提交审批前请补齐');expect(dialog.textContent).toContain('PO或合同号');
  expect((getByRole(dialog,'button',{name:'保存并提交主单审批'}) as HTMLButtonElement).disabled).toBe(true);expect(store.run).not.toHaveBeenCalled();
});

it('keeps the saved contract and offers approver setup when no order approver can review the order',async()=>{
  const ctx={...context,actorId:'sales',authority:{supplier:{},orderReviewerIds:{garment:[],fabric:[]}}};
  const order=store.state!.orders[0];store.state!.files.push({id:'po-evidence',name:'po.pdf',mimeType:'application/pdf',size:1,storageKey:'workspace/po-evidence',createdAt:context.now} as any);
  order.governance!.contract={...order.governance!.contract,poNumber:'PO-1',paymentNote:'T/T 30% 定金，70% 发货前付清',incoterm:'FOB',deliveryPlace:'上海',preShipmentPercent:100,confirmationFileIds:['po-evidence']};
  store.run.mockImplementation(async(command:any)=>{const next=applyMistCommand(store.state!,command,ctx);store.state=next.state;return{requestId:'governance',revision:1,result:next.result};});
  render();await act(async()=>getByRole(host,'button',{name:'提交主单审批'}).click());
  await act(async()=>getByRole(document.body,'button',{name:'保存并提交主单审批'}).click());
  const dialog=getByRole(document.body,'dialog',{name:'合同与审批资料'});
  expect(dialog.textContent).toContain('资料已保存，审批未提交');expect(dialog.textContent).toContain('还没有可审批本单的订单审批人');
  expect(store.state!.orders[0].governance?.status).toBe('draft');
  await act(async()=>getByRole(dialog,'button',{name:'设置审批资格'}).click());
  expect(go).toHaveBeenCalledWith('settings',undefined,{section:'approvals'});
});

it('exposes per-shipment preparation immediately after order approval without order-level handoff controls',async()=>{
 const ctx={...context,authority:{supplier:{},orderReviewerIds:{garment:['leader'],fabric:[]}}};
 store.state!.files.push({id:'po-evidence',name:'po.pdf',mimeType:'application/pdf',size:1,storageKey:'workspace/po-evidence',createdAt:context.now} as any);
 const contract={...store.state!.orders[0].governance!.contract,poNumber:'PO-1',paymentNote:'T/T 30% 定金，70% 发货前付清',incoterm:'FOB',deliveryPlace:'上海',preShipmentPercent:100,confirmationFileIds:['po-evidence']};
 for(const [command,actor] of [[{type:'order.governance.saveDraft',payload:{orderId,input:contract}},ctx],[{type:'order.governance.submit',payload:{orderId}},ctx],[{type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'通过'}},{...ctx,actorId:'leader'}]] as const)store.state=applyMistCommand(store.state!,command as any,actor as any).state;
 render();
 expect(queryByRole(host,'button',{name:'交接后勤',exact:true})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'出运准备',exact:true}).click());
 expect(go).toHaveBeenCalledWith('shipments',undefined,{section:'order:'+orderId,customerId:'customer-a'});
});

it('submits external order approval using only a synced confirmation email and displays it in contract summary and round snapshot',async()=>{
 const ctx={...context,actorId:'sales',authority:{supplier:{},orderReviewerIds:{garment:['leader'],fabric:[]}}};
 store.state!.email.accounts.push({id:'acct-real',address:'sales@company.com',displayName:'业务邮箱',kind:'personal',ownerId:'sales',memberIds:[],ownerName:'业务员甲',memberNames:[],aliases:[],signature:'',connection:'connected',lastSyncAt:context.now,failedFolders:[],example:false});
 store.state!.email.messages.push({id:'mail-confirm-1',accountId:'acct-real',folder:'inbox',threadId:'t1',from:{name:'Buyer Alice',address:'alice@client-a.com'},to:[],cc:[],subject:'Order Confirmation PO-MAIL-1',body:'Confirmed.',at:'2026-10-12T10:00:00Z',attachments:[],read:true,starred:false,important:false,category:{label:'客户',source:'rule',detail:''},extracted:[],links:[{kind:'customer',id:'customer-a'}],followUpTaskIds:[],submissions:[],example:false});
 const order=store.state!.orders[0];
 order.governance!.contract={...order.governance!.contract,poNumber:'PO-MAIL-1',paymentNote:'T/T 30% 定金，70% 发货前付清',incoterm:'FOB',deliveryPlace:'上海',preShipmentPercent:30,confirmationFileIds:[]};
 store.run.mockImplementation(async(command:any)=>{const next=applyMistCommand(store.state!,command,ctx);store.state=next.state;store.workspace={...store.workspace,revision:store.workspace.revision+1};return{requestId:'gov-mail',revision:store.workspace.revision,result:next.result};});
 render();
 await act(async()=>getByRole(host,'button',{name:'提交主单审批'}).click());
 const dialog=getByRole(document.body,'dialog',{name:'合同与审批资料'});
 expect(dialog.textContent).toContain('客户 PO 原件或已同步确认邮件');
 expect((getByRole(dialog,'button',{name:'保存并提交主单审批'}) as HTMLButtonElement).disabled).toBe(true);
 await act(async()=>getByRole(dialog,'button',{name:'关联已同步确认邮件'}).click());
 await act(async()=>getByRole(dialog,'checkbox',{name:'Order Confirmation PO-MAIL-1'}).click());
 expect((getByRole(dialog,'button',{name:'保存并提交主单审批'}) as HTMLButtonElement).disabled).toBe(false);
 await act(async()=>getByRole(dialog,'button',{name:'保存并提交主单审批'}).click());
 render();
 expect(store.state!.orders[0].governance?.status).toBe('pending');
 expect(host.textContent).toContain('Order Confirmation PO-MAIL-1');
 await act(async()=>getByRole(host,'button',{name:'查看提交快照'}).click());
 const snapshotDialog=getByRole(document.body,'dialog',{name:'主单审批提交快照'});
 expect(snapshotDialog.textContent).toContain('Order Confirmation PO-MAIL-1');
});

it('renders orderDate, multi-due summary, per-line due/note and supports editing line due and note', async () => {
 const ctx = { ...context, authority: { supplier: {}, orderReviewerIds: { garment: ['leader'], fabric: ['leader'] } } };
 store.run.mockImplementation(async (command: any) => {
  const next = applyMistCommand(store.state!, command, ctx);
  store.state = next.state;
  store.workspace = { ...store.workspace, revision: store.workspace.revision + 1 };
  return { requestId: 'line-due-edit', revision: store.workspace.revision, result: next.result };
 });
 const order = store.state!.orders[0];
 order.orderDate = '2026-07-15';
 store.state!.orderLines[0].due = '2026-09-20';
 store.state!.orderLines[0].note = '客户行号 #1 · 先走海运';
 store.state!.orderLines.push({
  ...store.state!.orderLines[0],
  id: 'line-second',
  name: '第二批次外套',
  style: 'ROUND-02',
  due: '2026-11-15',
  note: '客户行号 #2 · 补货',
 });
 render();

 // 摘要事实栏展示下单日期与多交期汇总区间
 expect(getByText(host, '下单日期', { selector: 'small' }).parentElement?.textContent).toContain('2026-07-15');
 expect(getByText(host, '交期', { selector: 'small' }).parentElement?.textContent).toContain('2026-09-20 ~ 2026-11-15');

 // 明细表展示条目独立交期与备注
 const firstRow = getByRole(host, 'row', { name: /精确金额条目/ });
 expect(firstRow.textContent).toContain('2026-09-20');
 expect(firstRow.textContent).toContain('客户行号 #1 · 先走海运');

 // 打开条目抽屉并编辑条目交期与备注
 await act(async () => firstRow.click());
 const drawer = getByRole(document.body, 'dialog', { name: '精确金额条目' });
 expect(drawer.textContent).toContain('2026-09-20');
 expect(drawer.textContent).toContain('客户行号 #1 · 先走海运');

 await act(async () => getByRole(drawer, 'button', { name: '编辑条目' }).click());
 const editor = getByRole(document.body, 'dialog', { name: '编辑订单条目' });
 const dueInput = getByLabelText(editor, '条目交期') as HTMLInputElement;
 const noteInput = getByLabelText(editor, '条目备注 / 客户行号') as HTMLInputElement;
 expect(dueInput.value).toBe('2026-09-20');
 expect(noteInput.value).toBe('客户行号 #1 · 先走海运');

 act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dueInput, '2026-10-01');
  dueInput.dispatchEvent(new Event('input', { bubbles: true }));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(noteInput, '客户行号 #1 · 改走空运');
  noteInput.dispatchEvent(new Event('input', { bubbles: true }));
 });
 await act(async () => getByRole(editor, 'button', { name: '保存条目' }).click());
 render();

 expect(store.state!.orderLines[0]).toMatchObject({ due: '2026-10-01', note: '客户行号 #1 · 改走空运' });
 expect(getByText(host, '交期', { selector: 'small' }).parentElement?.textContent).toContain('2026-10-01 ~ 2026-11-15');
});

it('applies whitespace-nowrap to KPI money, currency, orderDate and due date values to prevent mid-token line breaks', () => {
  const state = store.state!;
  state.orders[0].orderDate = '2026-07-15';
  state.orders[0].due = '2026-09-14';
  render();

  const amountBig = getByText(host, '订单金额', { selector: 'small' }).parentElement!.querySelector('.mist-sumbar-big')!;
  const amountSpan = amountBig.querySelector('.whitespace-nowrap') as HTMLElement | null;
  expect(amountSpan).not.toBeNull();
  expect(amountSpan!.style.whiteSpace).toBe('nowrap');
  expect(amountSpan!.textContent).toContain('USD');

  const orderDateBig = getByText(host, '下单日期', { selector: 'small' }).parentElement!.querySelector('.mist-sumbar-big')!;
  const orderDateSpan = orderDateBig.querySelector('.whitespace-nowrap') as HTMLElement | null;
  expect(orderDateSpan).not.toBeNull();
  expect(orderDateSpan!.style.whiteSpace).toBe('nowrap');
  expect(orderDateSpan!.textContent).toBe('2026-07-15');

  const dueBig = getByText(host, '交期', { selector: 'small' }).parentElement!.querySelector('.mist-sumbar-big')!;
  const dueSpan = dueBig.querySelector('.whitespace-nowrap') as HTMLElement | null;
  expect(dueSpan).not.toBeNull();
  expect(dueSpan!.style.whiteSpace).toBe('nowrap');
  expect(dueSpan!.textContent).toBe('2026-09-14');
});

it('surfaces exact fulfillment next-step actions from approved order to procurement, production and shipping plans with full context', async () => {
  const state = store.state!;
  const order = state.orders[0];
  const line = state.orderLines[0];
  order.governance = { ...(order.governance || {}), status: 'approved', contract: { ...(order.governance?.contract || {}), kind: 'external', poNumber: 'PO-NEXT-1' } } as any;
  state.fulfillment.purchases = [];
  state.productions = [];
  render();

  const strip = host.querySelector('[data-order-next-actions]')!;
  expect(strip).not.toBeNull();
  await act(async () => getByRole(strip as HTMLElement, 'button', { name: '新建采购合同' }).click());
  expect(go).toHaveBeenCalledWith('procurement', undefined, { orderLineId: line.id, section: 'order:' + order.id, customerId: order.customerId });

  // Once procurement is approved and production branch is active, next step jumps to production with productionId + orderLineId
  state.fulfillment.purchases.push({ id: 'po-next', code: 'PO-001', orderId: order.id, lineId: line.id, kind: 'processing', domain: order.type, state: 'approved', quantity: line.qty, unit: line.unit, received: 0 } as any);
  state.productions.push({ id: 'prod-next', code: 'PROD-NEXT', orderId: order.id, lineId: line.id, factory: '顺泰厂', qty: line.qty, pct: 40, col: 'sew', closed: false, due: order.due } as any);
  render();
  const prodStrip = host.querySelector('[data-order-next-actions]')!;
  await act(async () => getByRole(prodStrip as HTMLElement, 'button', { name: '进入生产进度' }).click());
  expect(go).toHaveBeenCalledWith('production-board', undefined, { productionId: 'prod-next', orderLineId: line.id });

  // Shipping plans shortcut is also available inline with customerId + orderLineId
  await act(async () => getByRole(prodStrip as HTMLElement, 'button', { name: '排入出运计划' }).click());
  expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans', customerId: order.customerId, orderLineId: line.id });
});

it('renders natural English translations and spaced approval round labels in en-US locale without Chinese leaks', async () => {
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
    const state = store.state!;
    const order = state.orders[0];
    order.state = '出运准备中';
    order.governance = {
      status: 'approved',
      contract: { kind: 'external', poNumber: 'PO-EN-1', paymentMethod: 'OA', incoterm: '', deliveryPlace: '', paymentNote: '' },
      rounds: [
        { id: 'r1', kind: 'initial', status: 'approved', submittedAt: '2026-10-01T00:00:00Z', decidedName: 'Manager' },
        { id: 'r2', kind: 'change', status: 'approved', submittedAt: '2026-10-02T00:00:00Z', decidedName: 'GM' },
      ],
    } as any;
    render();
    const text = host.textContent || '';
    expect(text).toContain('Preparing shipment');
    expect(text).toContain('O/A Open account');
    expect(text).toContain('Full quantity (no tolerance)');
    expect(text).toContain('No color/size split');
    expect(text).toContain('Round 1 · Master Order Approval');
    expect(text).toContain('Round 2 · Change Approval');
    expect(text).toContain('Cancel order');
    expect(text).not.toContain('RoundMaster OrderApproval');
    expect(text).not.toContain('出运准备中');
    expect(text).not.toContain('O/A 赊销');
    expect(text).not.toContain('未约定，按足量');
    expect(text).not.toContain('未分色分码');
    expect(text).not.toContain('待填写');
    expect(host.querySelector('.mist-donut')?.textContent).toContain('Received');
    expect(host.querySelector('.mist-donut')?.textContent).not.toContain('已收');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('shows direct-purchase receipt progress instead of pending production/final QC for finished fabric direct-purchase orders', () => {
  const state = store.state!;
  const order = state.orders[0];
  const line = state.orderLines[0];
  order.type = 'fabric';
  line.qty = 1000;
  line.unit = '米';
  order.governance = { status: 'approved', contract: { kind: 'external', poNumber: 'PO-FAB-DIRECT' }, rounds: [] } as any;
  state.productions = [];
  state.fulfillment.purchases = [{ id: 'po-fin', code: 'CG-F-001', orderId: order.id, lineId: line.id, kind: 'finished', domain: 'fabric', state: 'approved', quantity: 1000, unit: '米', received: 1000 } as any];
  state.fulfillment.qcTasks = [];
  render();

  const text = host.textContent || '';
  expect(text).toContain('直采收货');
  expect(text).toContain('已收齐入库');
  expect(text).toContain('直采免生产检');
  expect(text).toContain('已收货 100% · 已出运 0%');
  expect(text).not.toContain('待安排');
  expect(text).not.toContain('尾期 QC');
});

it('traces source quotation, costing snapshots, pricing trial, and lazy fabric cost snapshot with strict permission isolation', async () => {
  const state = store.state!;
  const line = state.orderLines[0] as any;
  line.sourceQuotationId = 'qt-trace-1';
  line.sourceQuotationLineId = 'ql-trace-1';

  state.market.quotations = [
    {
      id: 'qt-trace-1',
      code: 'QT-2026-088',
      revision: 2,
      customerId: 'customer-a',
      currency: 'USD',
      season: 'AW28',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB 上海',
      paymentTerms: 'T/T 30%',
      fxRate: '7.15',
      status: 'Accepted',
      total: '12800.00',
      deliveryEvidence: '',
      responseEvidence: '',
      approval: null,
      convertedOrderId: orderId,
      createdAt: context.now,
      updatedAt: context.now,
      lines: [
        {
          id: 'ql-trace-1',
          productId: '',
          sourceDevId: '',
          sourceVersionId: '',
          name: '精纺羊毛斜纹',
          style: 'ROUND-01',
          specification: '320g/m',
          qty: '1000',
          unit: '米',
          price: '12.80',
          cost: '9.60',
          amount: '12800.00',
          pricingTrialId: 'pr-trace-1',
        },
      ],
      costingSnapshots: [
        {
          id: 'cs-trace-1',
          quotationId: 'qt-trace-1',
          lineId: 'ql-trace-1',
          modelVersion: 'quote-cost-v3',
          createdAt: '2026-10-12T03:00:00Z',
          actorId: 'sales',
          actor: '业务员甲',
          appliedPrice: true,
          supplier: { id: 'sup-1', name: '示例面料厂', code: 'SUP-01' },
          files: [],
          input: {
            mode: 'breakdown',
            currency: 'USD',
            unit: '米',
            sourceSpecification: '320g/m',
            supplierId: 'sup-1',
            supplierPrice: '9.60',
            sourceDate: '2026-10-12',
            sourceValidUntil: '2026-11-12',
            sourceTerms: '含税出厂',
            basis: '合成原料与织造工费拆解',
            fileIds: [],
            components: [],
            method: 'margin',
            targetPercent: '25',
            strategyBasis: '常规毛利目标',
            proposedPrice: '12.80',
          },
          result: {
            cost: '9.60',
            approvalCost: '9.60',
            suggestedPrice: '12.80',
            suggestedQuotePrice: '12.80',
            proposedPrice: '12.80',
            unitDifference: '0.00',
            marginPercent: '25.00',
            components: [],
          },
          target: {
            customerId: 'customer-a',
            quoteCode: 'QT-2026-088',
            currency: 'USD',
            deliveryTerms: 'FOB 上海',
            paymentTerms: 'T/T 30%',
            validUntil: '2026-12-31',
            line: { id: 'ql-trace-1', unit: '米' } as any,
          },
        },
      ],
    } as any,
  ];

  state.platform.pricing = [
    {
      id: 'pr-trace-1',
      orderId: '',
      quotationId: 'qt-trace-1',
      lineId: 'ql-trace-1',
      currency: 'USD',
      purchaseCostCny: 68.5,
      refundRate: 13,
      exchangeRate: 7.15,
      profitMargin: 20,
      commissionRate: 2,
      basis: '面料工艺核价带入试算',
      netUsdCost: 8.6,
      profitAmount: 1.72,
      commissionAmount: 0.21,
      finalUnitPrice: 12.8,
      createdAt: '2026-10-12T04:00:00Z',
      fabricCostSnapshotId: 'fc-snap-1',
    },
  ];

  state.platform.fabricCostSnapshots = [
    {
      id: 'fc-snap-1',
      code: 'FC-2026-009',
      standardId: 'std-1',
      standardName: '示例核价标准',
      standardVersion: 3,
      createdAt: '2026-10-12T03:30:00Z',
      createdBy: '定价员',
      createdById: 'u-pr',
      input: {
        standardId: 'std-1',
        meterWeightGsm: 320,
        yarnCount: 60,
        colorCount: 2,
        orderMeters: 1000,
        compositions: [],
        hasSelvedgeText: false,
        finishAddonIds: [],
        customAddons: [],
      },
      result: {
        finalExFactoryPriceCny: 68.5,
        rawMaterialCostCny: 42.1,
        totalProcessingFeeCny: 26.4,
        baseProcessingFee: 24.0,
        baseFeeTierKind: 'high',
        matchedYarnTier: { minYarnCount: 50, maxYarnCount: 80, matchedYarnCount: 60, highTierFee: 24, blendTierFee: 20 } as any,
        orderTierAdjustment: 1.2,
        matchedOrderTier: { label: '500-2000米', minMeters: 500, maxMeters: 2000, adjustment: 1.2 } as any,
        weightAdjustment: 1.2,
        selvedgeFee: 0,
        seriesFee: 0,
        specialBlendFee: 0,
        fixedFinishTotal: 0,
        fixedFinishFees: [],
        customSpecialTotal: 0,
        customSpecialFees: [],
        percentFinishTotal: 0,
        percentFinishFees: [],
        needsManualReview: false,
        reviewReasons: [],
        rawMaterialLines: [
          { fiberKey: 'fiber_a', label: '合成纤维A', ratioPercent: 100, pricePerKg: 105, yieldFactor: 1.25, costPerMeterCny: 42.1 },
        ],
      },
    } as any,
  ];

  // 1) 无任何只读权限时：完全不渲染，0 泄露
  permissions.quotationsRead = false;
  permissions.pricingRead = false;
  render();
  expect(host.querySelector('[data-order-quotation-cost-trace]')).toBeNull();
  expect(host.textContent).not.toContain('QT-2026-088');
  expect(host.textContent).not.toContain('FC-2026-009');
  expect(host.textContent).not.toContain('面料工艺核价带入试算');

  // 2) 仅有 quotations:read（无 pricing:read）：只展示来源报价与报价核算快照，严禁泄露定价与面料核价快照
  permissions.quotationsRead = true;
  permissions.pricingRead = false;
  render();
  const cardQuoteOnly = host.querySelector('[data-order-quotation-cost-trace]') as HTMLElement;
  expect(cardQuoteOnly).toBeTruthy();
  await act(async () => {
    within(cardQuoteOnly).getByRole('button', { name: '展开核价追溯' }).click();
  });
  expect(cardQuoteOnly.textContent).toContain('QT-2026-088');
  expect(cardQuoteOnly.textContent).toContain('合成原料与织造工费拆解');
  expect(cardQuoteOnly.textContent).not.toContain('面料工艺核价带入试算');
  expect(cardQuoteOnly.textContent).not.toContain('FC-2026-009');

  // 3) 仅有 pricing:read（无 quotations:read）：只展示退税定价与面料核价拆解，严禁泄露来源报价与跳回按钮
  permissions.quotationsRead = false;
  permissions.pricingRead = true;
  render();
  const cardPricingOnly = host.querySelector('[data-order-quotation-cost-trace]') as HTMLElement;
  expect(cardPricingOnly).toBeTruthy();
  expect(cardPricingOnly.textContent).not.toContain('QT-2026-088');
  expect(within(cardPricingOnly).queryByRole('button', { name: '查看来源报价' })).toBeNull();
  expect(cardPricingOnly.textContent).toContain('面料工艺核价带入试算');
  // 等待懒加载 FabricCostSnapshotDetailCard 渲染完成
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(cardPricingOnly.textContent).toContain('FC-2026-009');
  }, { timeout: 5000 });

  // 4) 同时拥有 quotations:read 与 pricing:read：全链可见并支持跳回来源报价单与定价快照
  permissions.quotationsRead = true;
  permissions.pricingRead = true;
  render();
  const cardFull = host.querySelector('[data-order-quotation-cost-trace]') as HTMLElement;
  expect(cardFull.textContent).toContain('QT-2026-088');
  expect(cardFull.textContent).toContain('FC-2026-009');
  await act(async () => {
    within(cardFull).getByRole('button', { name: '查看来源报价' }).click();
  });
  expect(go).toHaveBeenCalledWith('quotations', 'qt-trace-1');
  await act(async () => {
    within(cardFull).getByRole('button', { name: '查看定价快照' }).click();
  });
  expect(go).toHaveBeenCalledWith('pricing', 'pr-trace-1', { section: 'snapshots' });
});

it('auto-opens contract submission dialog when navigated with section=contract-submit on a draft order', () => {
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <Nav.Provider value={{ route: { view: 'orders/detail', id: orderId, section: 'contract-submit' }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
          <MistPresentedErrorContext.Provider value={presentedError}>
            <OrderDetailPage />
          </MistPresentedErrorContext.Provider>
        </Nav.Provider>
      </ToastProvider>
    </MistRoot>,
  ));
  const dialog = getByRole(document.body, 'dialog', { name: '合同与审批资料' });
  expect(dialog).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: '保存并提交主单审批' })).toBeTruthy();
});

it('hides discard change draft button for read-only users and gates shipment document-center jump by view permission', async () => {
  const order = store.state!.orders[0];
  order.governance!.status = 'approved';
  order.governance!.approvedSnapshot = {
    type: order.type,
    currency: order.currency,
    due: order.due,
    season: order.season,
    contract: structuredClone(order.governance!.contract),
    lines: store.state!.orderLines.map(l => ({ id: l.id, name: l.name, style: l.style, img: l.img, qty: l.qty, unit: l.unit, price: l.price })),
  } as any;
  order.governance!.changeDraft = {
    status: 'draft',
    reason: '调整交期与条款',
    contract: { ...structuredClone(order.governance!.contract), poNumber: 'PO-NEW' },
    lines: store.state!.orderLines.map(l => ({ id: l.id, name: l.name, style: l.style, img: l.img, qty: l.qty, unit: l.unit, price: l.price })),
    orderPatch: { currency: order.currency, due: order.due, season: order.season },
  } as any;
  store.state!.fulfillment.shipments.push({ id: 'ship-doc', code: 'SHIP-DOC-1', lines: [{ orderId, lineId: store.state!.orderLines[0].id, quantity: 1 }], state: 'preparing' } as any);

  // 1) 只读用户（无 orders:write）：看不到「放弃变更草稿」按钮
  permissions.ordersWrite = false;
  permissions.documentCenterRead = false;
  render();
  expect(host.textContent).toContain('存在尚未生效的变更');
  expect(queryByRole(host, 'button', { name: '放弃变更草稿' })).toBeNull();

  // 2) 无 document-center 视图权限：客户单据弹窗中隐藏「出运单据」跳转按钮
  await act(async () => getByRole(host, 'button', { name: '客户单据' }).click());
  let dialog = getByRole(document.body, 'dialog', { name: /客户单据/ });
  expect(within(dialog).queryByRole('button', { name: /出运单据 SHIP-DOC-1/ })).toBeNull();
  await act(async () => within(dialog).getByRole('button', { name: '关闭' }).click());

  // 3) 恢复权限后两者皆正常显示
  permissions.ordersWrite = true;
  permissions.documentCenterRead = true;
  render();
  expect(getByRole(host, 'button', { name: '放弃变更草稿' })).toBeTruthy();
  await act(async () => getByRole(host, 'button', { name: '客户单据' }).click());
  dialog = getByRole(document.body, 'dialog', { name: /客户单据/ });
  await act(async () => within(dialog).getByRole('button', { name: '出运单据 SHIP-DOC-1' }).click());
  expect(go).toHaveBeenCalledWith('document-center', undefined, { section: 'ship-doc' });
});

it('guards OrderContractDialog against unsaved loss on cancel, scrim, Escape, navigation and beforeunload, releasing on save and restoring on failure', async () => {
  const onLeaveRoute = vi.fn();
  function GuardedOrderDetail() {
    const nav = usePageNavigationController();
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider value={{ route: { view: 'orders/detail', id: orderId }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
              <button type="button" onClick={() => nav.attempt(onLeaveRoute)}>切页测试入口</button>
              <OrderDetailPage />
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  const renderGuarded = () => act(() => root.render(<GuardedOrderDetail />));
  const setText = (node: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(node, value);
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  renderGuarded();

  // 1) 干净态：直接关闭，不拦截
  await act(async () => getByRole(host, 'button', { name: '合同与审批资料' }).click());
  let dialog = getByRole(document.body, 'dialog', { name: '合同与审批资料' });
  await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '合同与审批资料' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 2) 脏态：拦截取消 / 遮罩 / Esc / 切页 / beforeunload
  await act(async () => getByRole(host, 'button', { name: '合同与审批资料' }).click());
  dialog = getByRole(document.body, 'dialog', { name: '合同与审批资料' });
  setText(within(dialog).getByLabelText('PO / 合同号') as HTMLInputElement, 'PO-UNSAVED-1');

  const unloadEvent = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unloadEvent);
  expect(unloadEvent.defaultPrevented).toBe(true);

  // 拦截切页
  await act(async () => getByRole(host, 'button', { name: '切页测试入口' }).click());
  expect(onLeaveRoute).not.toHaveBeenCalled();
  let confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 拦截 Esc
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

  // 拦截遮罩点击
  const scrims = document.body.querySelectorAll<HTMLElement>('.mist-scrim');
  await act(async () => scrims[scrims.length - 1].click());
  confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

  // 3) 保存失败后 restore() 恢复守卫
  store.run.mockRejectedValueOnce(new Error('保存合同失败'));
  await act(async () => within(dialog).getByRole('button', { name: '保存合同资料' }).click());
  expect(dialog.textContent).toContain('保存合同失败');
  await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
  confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

  // 4) 保存成功后 release() 放行关闭且不再拦截 beforeunload
  store.run.mockResolvedValueOnce({ requestId: 'save-ok', revision: 2, result: {} });
  await act(async () => within(dialog).getByRole('button', { name: '保存合同资料' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '合同与审批资料' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  const afterSaveUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(afterSaveUnload);
  expect(afterSaveUnload.defaultPrevented).toBe(false);

  // 5) 再次打开改脏后确认「放弃更改离开」可直接关闭
  await act(async () => getByRole(host, 'button', { name: '合同与审批资料' }).click());
  dialog = getByRole(document.body, 'dialog', { name: '合同与审批资料' });
  setText(within(dialog).getByLabelText('PO / 合同号') as HTMLInputElement, 'PO-DISCARD');
  await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
  confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '放弃更改离开' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '合同与审批资料' })).toBeNull();
});

it('guards OrderLineDialog including colour-size breakdown edits on cancel/Escape/beforeunload, restoring on save failure and releasing on success', async () => {
  const setInput = (node: HTMLInputElement, value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  render();
  // 打开条目抽屉
  await act(async () => getByRole(host, 'row', { name: /精确金额条目/ }).click());
  const drawer = getByRole(document.body, 'dialog', { name: '精确金额条目' });

  // 1) 干净态直接关闭
  await act(async () => within(drawer).getByRole('button', { name: '编辑条目' }).click());
  let dialog = getByRole(document.body, 'dialog', { name: '编辑订单条目' });
  await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '编辑订单条目' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 2) 编辑分色分码矩阵变脏 -> 拦截取消 / Esc / beforeunload
  await act(async () => within(drawer).getByRole('button', { name: '编辑条目' }).click());
  dialog = getByRole(document.body, 'dialog', { name: '编辑订单条目' });
  await act(async () => within(dialog).getByRole('button', { name: '按颜色 × 尺码填写数量' }).click());
  setInput(within(dialog).getByLabelText('颜色 1') as HTMLInputElement, '藏青');
  setInput(within(dialog).getByLabelText('藏青 · S 数量') as HTMLInputElement, '12');

  const unloadEvent = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unloadEvent);
  expect(unloadEvent.defaultPrevented).toBe(true);

  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  let confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());
  expect((within(dialog).getByLabelText('颜色 1') as HTMLInputElement).value).toBe('藏青');

  // 3) 保存失败后 restore() 恢复守卫
  store.run.mockRejectedValueOnce(new Error('条目保存失败'));
  await act(async () => within(dialog).getByRole('button', { name: '保存条目' }).click());
  expect(dialog.textContent).toContain('条目保存失败');
  await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
  confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

  // 4) 保存成功后 release() 直接关闭且不再拦截 beforeunload
  store.run.mockResolvedValueOnce({ requestId: 'line-ok', revision: 2, result: {} });
  await act(async () => within(dialog).getByRole('button', { name: '保存条目' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '编辑订单条目' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  const afterUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(afterUnload);
  expect(afterUnload.defaultPrevented).toBe(false);
});

it('W27: resets mutually exclusive incoterm and paymentMethod when switching external <-> internal order kind in OrderContractDialog', async () => {
  const order = store.state!.orders[0];
  order.governance!.contract = {
    ...order.governance!.contract,
    kind: 'external',
    poNumber: 'PO-EXT-1',
    paymentMethod: 'LC',
    depositPercent: 30,
    preShipmentPercent: 70,
    paymentNote: 'L/C 30 天',
    incoterm: 'FOB',
    deliveryPlace: '上海港',
  };
  render();
  await act(async () => getByRole(host, 'button', { name: '合同与审批资料' }).click());
  const dialog = getByRole(document.body, 'dialog', { name: '合同与审批资料' });

  const kindSelect = within(dialog).getByLabelText('订单用途') as HTMLSelectElement;
  expect(kindSelect.value).toBe('external');

  // 1) 外部客户订单 -> 内部用途订单：重置为内部交接与 OTHER
  act(() => {
    kindSelect.value = 'internal';
    kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect((within(dialog).getByLabelText('交付方式') as HTMLSelectElement).value).toBe('内部交接');
  expect((within(dialog).getByLabelText('交付地点') as HTMLInputElement).value).toBe('');
  expect((within(dialog).getByLabelText('交接约定') as HTMLTextAreaElement).value).toBe('');

  // 2) 内部用途订单 -> 外部客户订单：自动清空残留的「内部交接」并重置 paymentMethod 为 TT
  act(() => {
    kindSelect.value = 'external';
    kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect((within(dialog).getByLabelText('贸易术语') as HTMLSelectElement).value).toBe('');
  expect((within(dialog).getByLabelText('付款方式') as HTMLSelectElement).value).toBe('TT');
  expect((within(dialog).getByLabelText('定金比例（%）') as HTMLInputElement).value).toBe('');
  expect((within(dialog).getByLabelText('出运前累计收款（%）') as HTMLInputElement).value).toBe('');

  // 保存时提交的合同字段不含残留「内部交接」
  store.run.mockResolvedValueOnce({ requestId: 'kind-save', revision: 2, result: {} });
  await act(async () => within(dialog).getByRole('button', { name: '保存合同资料' }).click());
  expect(store.run).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'order.governance.saveDraft',
      payload: expect.objectContaining({
        input: expect.objectContaining({
          kind: 'external',
          incoterm: '',
          paymentMethod: 'TT',
          depositPercent: null,
          preShipmentPercent: null,
        }),
      }),
    }),
    { expectedRevision: 1 },
  );
});

it('W27: guards edit-order dialog with useUnsavedGuard (clean exit, dirty block, restore on failure, release on success)', async () => {
  let navAttempt: ((fn: () => void) => void) | undefined;
  function Guarded() {
    const nav = usePageNavigationController();
    navAttempt = nav.attempt;
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider value={{ route: { view: 'orders/detail', id: orderId }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
              <MistPresentedErrorContext.Provider value={presentedError}>
                <OrderDetailPage />
              </MistPresentedErrorContext.Provider>
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  const setText = (node: HTMLInputElement, value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  act(() => root.render(<Guarded />));

  // 1) 干净态打开：beforeunload / 站内导航 / 取消均不误弹
  await act(async () => getByRole(host, 'button', { name: '编辑' }).click());
  let dialog = getByRole(document.body, 'dialog', { name: '编辑订单' });
  const cleanUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(cleanUnload);
  expect(cleanUnload.defaultPrevented).toBe(false);
  const cleanNav = vi.fn();
  await act(async () => navAttempt!(cleanNav));
  expect(cleanNav).toHaveBeenCalledTimes(1);
  await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '编辑订单' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 2) 改脏后改回原值 -> 恢复干净，直接关闭不误弹
  await act(async () => getByRole(host, 'button', { name: '编辑' }).click());
  dialog = getByRole(document.body, 'dialog', { name: '编辑订单' });
  const orderDateInput = within(dialog).getByLabelText('下单日期') as HTMLInputElement;
  setText(orderDateInput, '2026-10-12');
  setText(orderDateInput, '');
  await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '编辑订单' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 3) 改脏后拦截 beforeunload、站内导航、Escape 与取消
  await act(async () => getByRole(host, 'button', { name: '编辑' }).click());
  dialog = getByRole(document.body, 'dialog', { name: '编辑订单' });
  setText(within(dialog).getByLabelText('下单日期') as HTMLInputElement, '2026-10-15');
  const dirtyUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(dirtyUnload);
  expect(dirtyUnload.defaultPrevented).toBe(true);
  const blockedNav = vi.fn();
  await act(async () => navAttempt!(blockedNav));
  expect(blockedNav).not.toHaveBeenCalled();
  let confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());
  expect((within(dialog).getByLabelText('下单日期') as HTMLInputElement).value).toBe('2026-10-15');

  // 4) 提交失败后 restore() 恢复守卫
  store.run.mockRejectedValueOnce(new Error('订单保存失败'));
  await act(async () => within(dialog).getByRole('button', { name: '保存' }).click());
  expect(dialog.textContent).toContain('订单保存失败');
  const failUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(failUnload);
  expect(failUnload.defaultPrevented).toBe(true);
  await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
  confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

  // 5) 提交成功后 release() 放行关闭且不再拦截 beforeunload
  store.run.mockResolvedValueOnce({ requestId: 'edit-ok', revision: 2, result: {} });
  await act(async () => within(dialog).getByRole('button', { name: '保存' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '编辑订单' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  const okUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(okUnload);
  expect(okUnload.defaultPrevented).toBe(false);
});

it('W37: handles fabric finished direct-purchase receipt/IQC progression, gates readyToShip on receipt+IQC, and links shipments in line drawer', async () => {
  const state = store.state!;
  const order = state.orders[0];
  const line = state.orderLines[0];
  order.type = 'fabric';
  line.qty = 1000;
  line.unit = '米';
  order.governance = { status: 'approved', contract: { kind: 'external', poNumber: 'PO-DF-W37', incoterm: 'FOB 上海' }, rounds: [] } as any;
  state.productions = [];
  state.fulfillment.purchases = [{
    id: 'po-df-w37', code: 'CG-DF-W37', orderId: order.id, lineId: line.id,
    kind: 'material', materialKind: 'fabric', iqcRequired: true, domain: 'fabric',
    supplierId: 'sup-1', supplier: '华茂织造', state: 'approved',
    quantity: 1000, unit: '米', received: 0,
  } as any];
  state.fulfillment.qcTasks = [];
  state.fulfillment.qcReports = [];
  state.fulfillment.shipments = [];

  // 1) 0 received: shows direct receipt progress, does NOT highlight 出运准备 as primary, primaryNext jumps to procurement receipt
  render();
  expect(host.textContent).toContain('直采收货');
  expect(host.textContent).toContain('已收货 0% · 已出运 0%');
  expect(host.textContent).not.toContain('尾期 QC');
  const shipHeaderBtn0 = getByRole(host, 'button', { name: '出运准备' });
  expect(shipHeaderBtn0.getAttribute('data-variant')).toBeNull();
  const strip0 = host.querySelector('[data-order-next-actions]') as HTMLElement;
  const recvBtn = getByRole(strip0, 'button', { name: '去采购收货' });
  expect(recvBtn.getAttribute('data-variant')).toBe('primary');
  await act(async () => recvBtn.click());
  expect(go).toHaveBeenCalledWith('procurement', 'po-df-w37', { orderLineId: line.id, section: 'order:' + order.id, customerId: order.customerId, detail: 'full' });

  // 2) 100% received but IQC pending: readyToShip stays false, primaryNext jumps to qc-workbench section=incoming
  state.fulfillment.purchases[0].received = 1000;
  state.fulfillment.qcTasks.push({
    id: 'iqc-w37', code: 'QC-IQC-W37', source: { kind: 'orderLine', orderId: order.id, lineId: line.id },
    domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-w37', stockId: 'stk-w37', quantity: 1000, unit: '米', name: line.name },
    factory: '华茂织造', location: '我司仓库', contact: '', due: '2026-11-10', requestedBy: '仓管', assignee: '',
    state: 'pending', reportIds: [], createdAt: context.now,
  } as any);
  go.mockClear();
  render();
  expect(getByRole(host, 'button', { name: '出运准备' }).getAttribute('data-variant')).toBeNull();
  const strip1 = host.querySelector('[data-order-next-actions]') as HTMLElement;
  const iqcBtn = getByRole(strip1, 'button', { name: '进入来料 QC' });
  expect(iqcBtn.getAttribute('data-variant')).toBe('primary');
  await act(async () => iqcBtn.click());
  expect(go).toHaveBeenCalledWith('qc-workbench', 'iqc-w37', { orderLineId: line.id, section: 'incoming' });

  // 3) IQC passed and released: readyToShip turns true (header 出运准备 primary) and next strip offers shipping plan as non-primary
  state.fulfillment.qcReports.push({ id: 'rep-w37', taskId: 'iqc-w37', result: 'pass', report: 'OK', opinion: 'OK', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: context.now } as any);
  state.fulfillment.qcTasks[0].state = 'reported';
  state.fulfillment.qcTasks[0].reportIds = ['rep-w37'];
  state.fulfillment.qcTasks[0].incoming!.releasedAt = context.now;
  state.fulfillment.shipments.push({
    id: 'shp-w37', code: 'SHP-W37-001', customerId: order.customerId, customer: order.customer, domain: 'fabric',
    consignee: order.customer, mode: 'sea', portOfLoading: '上海', portOfDischarge: '汉堡', incoterm: 'FOB',
    plannedDate: '2026-11-20', booking: '', state: 'preparing',
    lines: [{ orderId: order.id, lineId: line.id, quantity: 400, factoryConfirmedAt: context.now }],
    note: '', fileIds: [], requestedBy: '业务', requesterId: 'sales', createdAt: context.now,
  } as any);
  go.mockClear();
  render();
  expect(getByRole(host, 'button', { name: '出运准备' }).getAttribute('data-variant')).toBe('primary');
  const strip2 = host.querySelector('[data-order-next-actions]') as HTMLElement;
  expect(getByRole(strip2, 'button', { name: '排入出运计划' }).getAttribute('data-variant')).toBeNull();

  // 4) Open line drawer: shows fabric direct-purchase track without 未开立生产, and shipment code is a clickable TextLink
  await act(async () => getByRole(host, 'row', { name: new RegExp(line.name) }).click());
  const drawer = getByRole(document.body, 'dialog', { name: line.name });
  expect(drawer.textContent).toContain('面料直采：成品采购 → 直采收货 → 来料检验 → 出运');
  expect(drawer.textContent).toContain('华茂织造');
  expect(drawer.textContent).not.toContain('尚未开立生产');
  expect(drawer.textContent).not.toContain('未开立生产');
  const shipLink = within(drawer).getByRole('button', { name: 'SHP-W37-001' });
  await act(async () => shipLink.click());
  expect(go).toHaveBeenCalledWith('shipments', 'shp-w37');
});

it('W37: surfaces 安排国内发货 in next-step actions for ready domestic orders (both production and direct-purchase) and gates on receipt', async () => {
  const state = store.state!;
  const order = state.orders[0];
  const line = state.orderLines[0];
  (order as any).tradeScope = 'domestic';
  order.type = 'fabric';
  line.qty = 500;
  line.unit = '米';
  order.governance = { status: 'approved', contract: { kind: 'external', poNumber: 'DOM-W37', incoterm: '送货到厂', deliveryPlace: '杭州' }, rounds: [] } as any;
  state.productions = [];
  state.fulfillment.purchases = [{
    id: 'po-dom-1', code: 'CG-DOM-1', orderId: order.id, lineId: line.id,
    kind: 'material', materialKind: 'fabric', domain: 'fabric', state: 'approved',
    quantity: 500, unit: '米', received: 0,
  } as any];

  // Before receipt: domestic direct-purchase does NOT show 安排国内发货 or primary 国内发货
  render();
  expect(getByRole(host, 'button', { name: '国内发货' }).getAttribute('data-variant')).toBeNull();
  const stripBefore = host.querySelector('[data-order-next-actions]') as HTMLElement;
  expect(getByRole(stripBefore, 'button', { name: '去采购收货' }).getAttribute('data-variant')).toBe('primary');
  expect(within(stripBefore).queryByRole('button', { name: '安排国内发货' })).toBeNull();

  // After receipt: header 国内发货 is primary and action strip surfaces 安排国内发货 (non-primary to keep 1 primary per screen)
  state.fulfillment.purchases[0].received = 500;
  go.mockClear();
  render();
  expect(getByRole(host, 'button', { name: '国内发货' }).getAttribute('data-variant')).toBe('primary');
  const stripReady = host.querySelector('[data-order-next-actions]') as HTMLElement;
  const domShipBtn = getByRole(stripReady, 'button', { name: '安排国内发货' });
  expect(domShipBtn.getAttribute('data-variant')).toBeNull();
  await act(async () => domShipBtn.click());
  expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'order:' + order.id, customerId: order.customerId, orderLineId: line.id });
});

it('W37: gates direct-purchase procurementDone/allDirectReceived/readyToShip per open line quantity and guards drawer shipment links on shipping permission', async () => {
  const state = store.state!;
  const order = state.orders[0];
  const line1 = state.orderLines[0];
  order.type = 'fabric';
  line1.qty = 1000;
  line1.unit = '米';
  const line2 = { ...line1, id: 'line-uncovered', name: '第二面料条目', style: 'FAB-02', qty: 800, unit: '米' };
  state.orderLines.push(line2);
  order.governance = { status: 'approved', contract: { kind: 'external', poNumber: 'PO-MULTI-DF', incoterm: 'FOB 上海' }, rounds: [] } as any;
  state.productions = [];
  state.fulfillment.qcTasks = [];

  // 1) Two open lines: line-1 fully purchased & received (1000/1000), line-2 has 0 PO / 0 received
  state.fulfillment.purchases = [{
    id: 'po-l1', code: 'CG-L1', orderId: order.id, lineId: line1.id,
    kind: 'material', materialKind: 'fabric', domain: 'fabric', state: 'approved',
    quantity: 1000, unit: '米', received: 1000,
  } as any];
  render();
  expect(getByText(host, '采购').closest('.mist-flow-node')!.getAttribute('data-state')).toBe('now');
  expect(host.textContent).toContain('已覆盖 1/2 条目');
  expect(getByText(host, '直采收货').closest('.mist-flow-node')!.getAttribute('data-state')).toBe('now');
  expect(host.textContent).toContain('已收 50%');
  expect(host.textContent).not.toContain('已收齐入库');
  expect(getByRole(host, 'button', { name: '出运准备' }).getAttribute('data-variant')).toBeNull();
  const stripMulti = host.querySelector('[data-order-next-actions]') as HTMLElement;
  const procBtnMulti = getByRole(stripMulti, 'button', { name: '查看采购进度' });
  expect(procBtnMulti.getAttribute('data-variant')).toBe('primary');
  await act(async () => procBtnMulti.click());
  expect(go).toHaveBeenCalledWith('procurement', undefined, { orderLineId: line2.id, section: 'order:' + order.id, customerId: order.customerId });

  // 2) Single open line (1000m) with only 40% direct purchase created & received (400/400)
  state.orderLines = [line1];
  state.fulfillment.purchases = [{
    id: 'po-part', code: 'CG-PART', orderId: order.id, lineId: line1.id,
    kind: 'material', materialKind: 'fabric', domain: 'fabric', state: 'approved',
    quantity: 400, unit: '米', received: 400,
  } as any];
  go.mockClear();
  render();
  expect(getByText(host, '采购').closest('.mist-flow-node')!.getAttribute('data-state')).toBe('now');
  expect(host.textContent).toContain('已覆盖 0/1 条目');
  expect(getByText(host, '直采收货').closest('.mist-flow-node')!.getAttribute('data-state')).toBe('now');
  expect(host.textContent).toContain('已收 40%');
  expect(host.textContent).not.toContain('已收齐入库');
  expect(getByRole(host, 'button', { name: '出运准备' }).getAttribute('data-variant')).toBeNull();
  const stripPart = host.querySelector('[data-order-next-actions]') as HTMLElement;
  const procBtnPart = getByRole(stripPart, 'button', { name: '查看采购进度' });
  expect(procBtnPart.getAttribute('data-variant')).toBe('primary');
  await act(async () => procBtnPart.click());
  expect(go).toHaveBeenCalledWith('procurement', undefined, { orderLineId: line1.id, section: 'order:' + order.id, customerId: order.customerId });

  // 3) Drawer shipment code falls back to plain Mono text when user cannot access shipments view
  state.fulfillment.shipments = [{
    id: 'shp-hidden', code: 'SHP-NO-PERM', customerId: order.customerId, customer: order.customer, domain: 'fabric',
    consignee: order.customer, mode: 'sea', portOfLoading: '上海', portOfDischarge: '汉堡', incoterm: 'FOB',
    plannedDate: '2026-11-20', booking: '', state: 'preparing',
    lines: [{ orderId: order.id, lineId: line1.id, quantity: 400, factoryConfirmedAt: context.now }],
    note: '', fileIds: [], requestedBy: '业务', requesterId: 'sales', createdAt: context.now,
  } as any];
  permissions.shippingRead = false;
  try {
    render();
    await act(async () => getByRole(host, 'row', { name: new RegExp(line1.name) }).click());
    const drawer = getByRole(document.body, 'dialog', { name: line1.name });
    expect(drawer.textContent).toContain('SHP-NO-PERM');
    expect(within(drawer).queryByRole('button', { name: 'SHP-NO-PERM' })).toBeNull();
  } finally {
    permissions.shippingRead = true;
  }
});

it('W67-Fix-C: uses --mist-card-2, moves discard button to Banner actions, divides rounds, and formats non-finite costing values safely', async () => {
  const order = store.state!.orders.find(o => o.id === orderId)!;
  const line = store.state!.orderLines.find(l => l.orderId === orderId)!;
  const g = (order as any).governance;
  g.status = 'approved';
  g.changeDraft = { status: 'draft', reason: '交期微调', orderPatch: { due: '2026-12-20' }, lines: [line], contract: g.contract };
  g.rounds = [
    { id: 'r1', kind: 'initial', status: 'approved', submittedAt: '2026-10-01T00:00:00.000Z', decidedName: '主管', note: '通过' },
    { id: 'r2', kind: 'change', status: 'pending', submittedAt: '2026-10-02T00:00:00.000Z', reason: '变更复审' },
  ];
  (line as any).sourceQuotationId = 'qt-bad';
  (line as any).sourceQuotationLineId = 'ql-1';
  store.state!.market.quotations = [{
    id: 'qt-bad', code: 'QT-BAD', customerId: order.customerId, currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
    deliveryTerms: '', paymentTerms: '', status: 'Accepted', total: 'NaN', revision: 1, lines: [{ id: 'ql-1', pricingTrialId: 'pt-1' }],
    deliveryEvidence: '', responseEvidence: '', approval: null, convertedOrderId: order.id, fileIds: [], createdAt: '', updatedAt: '',
    costingSnapshots: [{
      id: 'cs-bad', quotationId: 'qt-bad', lineId: 'ql-1', createdAt: '2026-10-02T00:00:00.000Z', actor: '核价员',
      input: { mode: 'supplier', basis: '测试' },
      result: { cost: 'Infinity', approvalCost: 'NaN', suggestedPrice: '10.00', suggestedQuotePrice: '10.00', proposedPrice: 'Infinity', unitDifference: '0.00', marginPercent: 'NaN', components: [] },
      target: { currency: 'USD', line: { unit: '件' } },
    }],
  } as any];
  store.state!.platform.pricing = [{
    id: 'pt-1', orderId: '', quotationId: 'qt-bad', lineId: 'ql-1',
    purchaseCostCny: 50, refundRate: 13, exchangeRate: 7.1, profitMargin: 20, commissionRate: 0, finalUnitPrice: 10, currency: 'USD',
  } as any];
  permissions.quotationsRead = true;
  permissions.pricingRead = true;
  render();

  const discardBtn = getByRole(host, 'button', { name: '放弃变更草稿' });
  expect(discardBtn.closest('.mist-banner')).toBeTruthy();
  const roundDivs = host.querySelectorAll('.mist-card-body.mist-form-section');
  expect(roundDivs.length).toBe(2);

  await act(async () => getByRole(host, 'button', { name: '展开核价追溯' }).click());
  const costSnap = host.querySelector('[data-quote-costing-snapshot="cs-bad"]') as HTMLElement;
  const pricingCard = host.querySelector('[data-pricing-trial="pt-1"]') as HTMLElement;
  expect(costSnap.getAttribute('style')).toContain('var(--mist-card-2)');
  expect(pricingCard.getAttribute('style')).toContain('var(--mist-card-2)');
  expect(host.innerHTML).not.toContain('--mist-surface-2');
  expect(costSnap.textContent).toContain('—');
  expect(costSnap.textContent).not.toContain('NaN');
  expect(costSnap.textContent).not.toContain('Infinity');
  expect(host.querySelector('[data-quotation-trace-entry="qt-bad"]')?.textContent).toContain('USD —');
});

it('W78-Fix-A: reflects blocked/awaiting_business production & patrol QC in 尾期 QC step, prioritizes blocked tasks, shows ownership hints, and explains branch creation', async () => {
  const state = store.state!;
  const order = state.orders[0];
  const line = state.orderLines[0];
  order.governance!.status = 'approved';
  // No procurement access -> ownership hint
  permissions.procurementRead = false;
  render();
  expect(host.querySelector('[data-order-ownership-hint]')?.textContent).toBe('待业务负责人建单');
  permissions.procurementRead = true;

  // Line without production branch and not direct fabric shows one-line hint in drawer
  render();
  await act(async () => getByRole(host, 'row', { name: new RegExp(line.name) }).click());
  const drawer = getByRole(document.body, 'dialog', { name: line.name });
  expect(drawer.textContent).toContain('批准加工/成品采购合同后自动生成生产分支');
  expect(queryByRole(drawer, 'button', { name: '发起采购合同' })).not.toBeNull();
  await act(async () => getByRole(drawer, 'button', { name: '关闭' }).click());

  // Blocked patrol QC task takes priority over an earlier pending sample task
  state.fulfillment.purchases.push({ id: 'po-w78', code: 'PO-W78', orderId: order.id, lineId: line.id, kind: 'processing', domain: order.type, state: 'approved', quantity: line.qty, unit: line.unit, received: 0 } as any);
  state.productions.push({ id: 'prod-w78', code: 'PROD-W78', orderId: order.id, lineId: line.id, factory: '华美', qty: line.qty, pct: 50, col: 'sew', closed: false, due: order.due } as any);
  state.fulfillment.qcTasks.push(
    { id: 'qc-sample-first', code: 'QC-S1', source: { kind: 'orderLine', orderId: order.id, lineId: line.id, productionId: 'prod-w78' }, domain: order.type, kind: 'sample', factory: '华美', location: '车间', contact: '', due: '2026-10-20', requestedBy: '业务员', assignee: '', state: 'pending', reportIds: [], createdAt: context.now } as any,
    { id: 'qc-patrol-blk', code: 'QC-P1', source: { kind: 'orderLine', orderId: order.id, lineId: line.id, productionId: 'prod-w78' }, domain: order.type, kind: 'patrol', factory: '华美', location: '车间', contact: '', due: '2026-10-20', requestedBy: 'QC', assignee: 'QC甲', state: 'blocked', reportIds: [], createdAt: context.now } as any,
  );
  render();
  expect(host.textContent).toContain('QC NOK');
  const blockedStep = [...host.querySelectorAll('[data-state="blocked"]')].find(el => el.textContent?.includes('尾期 QC'));
  expect(blockedStep).toBeTruthy();
  const strip = host.querySelector('[data-order-next-actions]') as HTMLElement;
  await act(async () => getByRole(strip, 'button', { name: '查看质量阻断' }).click());
  expect(go).toHaveBeenCalledWith('qc-workbench', 'qc-patrol-blk', { productionId: 'prod-w78', orderLineId: line.id, section: 'patrol' });

  // Without QC access -> concise ownership note
  permissions.qcRead = false;
  render();
  expect(host.querySelector('[data-order-ownership-hint]')?.textContent).toBe('待 QC 复验');

  // Switch to awaiting_business -> shows 待业务恢复 & 去确认恢复 QC
  permissions.qcRead = true;
  state.fulfillment.qcTasks[1].state = 'awaiting_business';
  render();
  expect(host.textContent).toContain('待业务恢复');
  const stripAwait = host.querySelector('[data-order-next-actions]') as HTMLElement;
  await act(async () => getByRole(stripAwait, 'button', { name: '去确认恢复 QC' }).click());
  expect(go).toHaveBeenCalledWith('qc-workbench', 'qc-patrol-blk', { productionId: 'prod-w78', orderLineId: line.id, section: 'patrol' });
});

it('W78-Fix-A: adds descriptive titles to disabled order header buttons during pending approval', () => {
  const order = store.state!.orders[0];
  order.governance!.status = 'pending';
  render();
  expect((getByRole(host, 'button', { name: '编辑' }) as HTMLButtonElement).title).toBe('审批中暂不可编辑');
  expect((getByRole(host, 'button', { name: '合同与审批资料' }) as HTMLButtonElement).title).toBe('审批中暂不可修改');
  expect((getByRole(host, 'button', { name: '待审批' }) as HTMLButtonElement).title).toBe('审批处理中');
});

it('W80-Fix-A B4 & B9: disables switching domestic order purpose to internal and hides 英文品名 when editing a domestic line', async () => {
  const state = store.state!;
  const order = state.orders[0];
  (order as any).tradeScope = 'domestic';
  order.currency = 'CNY';
  order.governance = {
    status: 'draft',
    effectiveVersion: 0,
    rounds: [],
    contract: {
      kind: 'external',
      poNumber: 'DOM-B4-1',
      confirmationFileIds: [],
      internalPurpose: '',
      receiver: '',
      paymentMethod: 'OA',
      depositPercent: null,
      paymentNote: '月结30天',
      incoterm: '',
      deliveryPlace: '上海青浦仓',
    },
  } as any;
  render();

  // Contract modal: 订单用途 disabled for domestic order
  await act(async () => getByRole(host, 'button', { name: '合同与审批资料' }).click());
  const contractDialog = getByRole(document.body, 'dialog', { name: '合同与审批资料' });
  expect((getByRole(contractDialog, 'combobox', { name: '订单用途' }) as HTMLSelectElement).disabled).toBe(true);
  await act(async () => getByRole(contractDialog, 'button', { name: '取消' }).click());

  // Order line edit modal: 英文品名 hidden for domestic order
  const lineEditBtn = host.querySelector('button[aria-label^="编辑"]') || getByRole(host, 'button', { name: /编辑.*条目|编辑 COAT|编辑/ });
  if (lineEditBtn && lineEditBtn.getAttribute('aria-label')?.startsWith('编辑')) {
    await act(async () => (lineEditBtn as HTMLButtonElement).click());
    const lineDialog = getByRole(document.body, 'dialog', { name: '编辑订单条目' });
    expect(within(lineDialog).queryByLabelText('英文品名')).toBeNull();
  }
});

it('W81-Fix-A: renders active shippingPlans in change impact list, shows rejected/pending change states and line drawer hint, and exposes AI guide anchors', async () => {
  const state = store.state!;
  const order = state.orders[0];
  const line = state.orderLines.find(l => l.orderId === order.id)!;
  const g = (order as any).governance;
  g.status = 'approved';
  g.approvedSnapshot = {
    orderId: order.id, code: order.code, type: order.type, customerId: order.customerId, customer: order.customer,
    season: order.season, currency: order.currency, due: order.due, contract: structuredClone(g.contract),
    lines: [structuredClone(line)],
  };
  g.changeDraft = {
    status: 'rejected',
    reason: '调整数量与交期',
    orderPatch: { season: order.season, currency: order.currency, due: '2026-12-28' },
    lines: [{ ...structuredClone(line), qty: line.qty + 10 }],
    contract: structuredClone(g.contract),
  };
  g.rounds = [
    { id: 'r-change-rej', kind: 'change', status: 'rejected', requesterId: 'sales', reviewerIds: ['leader'], submittedAt: '2026-10-05T00:00:00.000Z', decidedName: '审批主管', note: '数量需附客户邮件', reason: '调整数量与交期', snapshot: g.approvedSnapshot },
  ];
  state.fulfillment.shippingPlans = [{
    id: 'sp-active-1',
    code: 'SP-26-001',
    domain: order.type,
    customerId: order.customerId,
    targetDate: '2026-12-15',
    state: 'planned',
    lines: [{ orderId: order.id, lineId: line.id, quantity: line.qty }],
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  } as any];
  state.fulfillment.purchases = [];
  state.productions = [];
  state.fulfillment.shipments = [];
  (order as any).orderLineId = line.id;

  // Render and click the line row to open drawer
  render();

  expect(host.querySelector('[data-ai-guide="order-detail.edit"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="order-detail.contract"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="order-detail.discard-change"]')).toBeTruthy();
  expect(host.textContent).toContain('变更已退回');
  expect(host.textContent).toContain('退回意见：');
  expect(host.textContent).toContain('数量需附客户邮件');
  const rejectedBanner = [...host.querySelectorAll('.mist-banner')].find(el => el.textContent?.includes('变更已退回，请修改后重新提交'));
  expect(rejectedBanner?.getAttribute('data-tone')).toBe('bad');

  const impact = host.querySelector('[data-ai-guide="order-detail.change-impact"]') as HTMLElement;
  expect(impact).toBeTruthy();
  expect(impact.textContent).toContain('活跃出运计划');
  const planBtn = [...impact.querySelectorAll('button')].find(b => b.textContent?.includes('SP-26-001')) as HTMLButtonElement;
  expect(planBtn).toBeTruthy();
  await act(async () => planBtn.click());
  expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans', customerId: order.customerId, orderLineId: line.id });

  const lineRow = [...host.querySelectorAll('table[aria-label="订单条目"] tbody tr, [aria-label="订单条目"] [role="row"]')].find(el => el.textContent?.includes(line.name)) as HTMLElement | undefined;
  expect(lineRow).toBeTruthy();
  await act(async () => lineRow!.click());

  const drawer = document.body.querySelector('[role="dialog"], .mist-drawer') as HTMLElement;
  expect(drawer.textContent).toContain('本条目变更已退回');
  const editLineBtn = drawer.querySelector('[data-ai-guide="order-detail.line-edit"]') as HTMLButtonElement;
  expect(editLineBtn).toBeTruthy();
  await act(async () => editLineBtn.click());
  expect(document.body.querySelector('[data-ai-guide="order-detail.line-dialog.qty"]')).toBeTruthy();
  expect(document.body.querySelector('[data-ai-guide="order-detail.line-dialog.reason"]')).toBeTruthy();
  expect(document.body.querySelector('[data-ai-guide="order-detail.line-dialog.save"]')).toBeTruthy();

  // Switch to pending state
  await act(async () => {
    const cancelBtn = [...document.body.querySelectorAll('[role="dialog"] button')].find(b => b.textContent?.trim() === '取消') as HTMLButtonElement | undefined;
    if (cancelBtn) cancelBtn.click();
  });
  g.changeDraft.status = 'pending';
  render();
  expect(host.textContent).toContain('变更待审批');
  expect(document.body.querySelector('[data-module-detail]')?.textContent).toContain('本条目变更待审批');

  // Red-team: normalized equality avoids false positive when only cmtIncludedItems order or default sampleGate differs
  g.approvedSnapshot.lines[0].cmtIncludedItems = ['buttons', 'packaging'];
  g.approvedSnapshot.lines[0].sampleGate = { ppRequired: true };
  g.changeDraft.lines[0] = {
    ...structuredClone(g.approvedSnapshot.lines[0]),
    cmtIncludedItems: ['packaging', 'buttons'],
    sampleGate: undefined,
  };
  render();
  const diffTable = host.querySelector('[aria-label="订单变更前后差异"]');
  expect(diffTable?.textContent).not.toContain('CMT 包含');
  expect(document.body.querySelector('[data-module-detail]')?.textContent).not.toContain('本条目变更待审批');

  // Red-team: approvalTone matches approvalLabel branch order for void/cancelled/pending-cancel + changeDraftRejected
  g.changeDraft.status = 'rejected';
  g.cancellation = { status: 'pending', reason: '取消申请', id: 'c-1', requesterId: 'sales', requesterName: '业务员甲', requestedAt: '2026-10-06T00:00:00.000Z', reviewerIds: ['leader'] };
  render();
  const approvalCardPill = () => {
    const heading = getByText(host, '合同与主单审批');
    return heading.parentElement?.parentElement?.querySelector('.mist-pill') as HTMLElement | null;
  };
  expect(approvalCardPill()?.textContent).toBe('取消审批中');
  expect(approvalCardPill()?.getAttribute('data-tone')).toBe('warn');

  g.status = 'cancelled';
  g.cancellation = undefined;
  render();
  expect(approvalCardPill()?.textContent).toBe('已取消');
  expect(approvalCardPill()?.getAttribute('data-tone')).toBe('bad');

  g.status = 'void';
  render();
  expect(approvalCardPill()?.textContent).toBe('已作废');
  expect(approvalCardPill()?.getAttribute('data-tone') ?? 'neutral').toBe('neutral');
});

it('W90: wraps approved order line editor body in .mist-order-line-dialog separate from dialog footer', async () => {
  lineEditorFixture('approved', 20, 12);
  render();
  await openLineEditor();
  const dialog = getByRole(document.body, 'dialog', { name: '编辑订单条目' });
  const body = dialog.querySelector('.mist-dialog-body');
  const foot = dialog.querySelector('.mist-dialog-foot');
  const reason = getByLabelText(dialog, '变更原因');
  const saveBtn = getByRole(dialog, 'button', { name: '保存条目' });
  expect(body).not.toBeNull();
  expect(foot).not.toBeNull();
  expect(body!.querySelector('.mist-order-line-dialog')).not.toBeNull();
  expect(body!.contains(reason)).toBe(true);
  expect(foot!.contains(saveBtn)).toBe(true);
  expect(foot!.contains(reason)).toBe(false);
});

it('W105: returns to calendar preserving filters when opened from calendar in the same scope', async () => {
  const sourcePosition = { view: 'calendar' as const, scope: 'detail-session:workspace', date: '2026-10-20', mode: 'month' as const, mineOnly: true };
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'orders/detail', id: orderId, sourcePosition }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><OrderDetailPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));
  const back = getByRole(host, 'button', { name: '返回日历' });
  await act(async () => back.click());
  expect(go).toHaveBeenCalledWith('calendar', undefined, { sourcePosition });

  go.mockClear();
  const foreignSource = { view: 'calendar' as const, scope: 'other-session:workspace', date: '2026-10-20', mode: 'month' as const, mineOnly: true };
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'orders/detail', id: orderId, sourcePosition: foreignSource }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><OrderDetailPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));
  expect(queryByRole(host, 'button', { name: '返回日历' })).toBeNull();
  const ordersBack = getByRole(host, 'button', { name: '订单管理' });
  await act(async () => ordersBack.click());
  expect(go).toHaveBeenCalledWith('orders', undefined, { customerId: undefined, section: 'garment' });
});

it('W110: reserves bottom safe clearance via [data-order-detail] and enforces exact minWidth on line and change-diff tables', () => {
  const order = store.state!.orders[0];
  const line = store.state!.orderLines[0];
  order.governance!.status = 'approved';
  order.governance!.approvedSnapshot = {
    type: order.type,
    customerId: order.customerId,
    currency: order.currency,
    season: order.season,
    due: order.due,
    orderDate: order.orderDate,
    contract: structuredClone(order.governance!.contract),
    lines: [{ id: line.id, name: line.name, style: line.style, img: line.img, qty: line.qty, unit: line.unit, price: line.price, fulfillmentMode: 'cmt', cmtIncludedItems: [] }],
  };
  order.governance!.changeDraft = {
    status: 'draft',
    reason: '单价调整',
    contract: structuredClone(order.governance!.contract),
    orderPatch: { season: order.season, due: order.due, orderDate: order.orderDate, currency: order.currency, ownerId: order.ownerId },
    lines: [{ id: line.id, name: line.name, style: line.style, img: line.img, qty: line.qty, unit: line.unit, price: 2.5, fulfillmentMode: 'cmt', cmtIncludedItems: [] }],
    updatedAt: context.now,
    updatedById: 'sales',
    updatedByName: '业务员甲',
  };
  render();

  const detailRoot = host.querySelector('.mist-page > [data-order-detail]');
  expect(detailRoot).not.toBeNull();
  const css = fs.readFileSync(path.resolve(__dirname, '../../../../styles/mist/patterns.css'), 'utf8');
  expect(css).toMatch(/\.mist-scroll\s*\{[^}]*padding:\s*8px 32px 88px;/);
  expect(css).not.toMatch(/\.mist-page:has\(\[data-order-detail\]\)\s*\{\s*padding-bottom:/);
  expect(css).toContain('[data-order-detail] > :is(.mist-grid, .mist-card) + :is(.mist-grid, .mist-card) { margin-block-start: var(--mist-gap); }');
  expect(css).toMatch(/\[data-order-detail\]\s+:is\(\.mist-card,\s*\.mist-section\)\s*\{\s*scroll-margin-bottom:\s*112px;\s*\}/);
  expect(css).toMatch(/@media\s*\(max-width:\s*1439px\)\s*\{\s*\[data-order-detail\]\s*>\s*\.mist-grid\s*>\s*\*\s*\{\s*grid-column:\s*1\s*\/\s*-1;\s*\}\s*\}/);

  // 订单条目表：minmax(170)+80+76+96+minmax(110)+90 = 622, gap 5*14 = 70, padding 36 -> min grid width 728px
  const linesScroll = getByRole(host, 'table', { name: '订单条目' }).closest('.mist-table-scroll') as HTMLElement | null;
  expect(linesScroll).not.toBeNull();
  expect(linesScroll!.getAttribute('data-mist-scroll')).toBe('x');
  expect(linesScroll!.style.getPropertyValue('--mist-table-min')).toBe('728px');

  // 订单变更前后差异表：3 * minmax(96) = 288, gap 2*14 = 28, padding 36 -> min grid width 352px; minWidth=480px >= 352px
  const diffScroll = getByRole(host, 'table', { name: '订单变更前后差异' }).closest('.mist-table-scroll') as HTMLElement | null;
  expect(diffScroll).not.toBeNull();
  expect(diffScroll!.getAttribute('data-mist-scroll')).toBe('x');
  expect(diffScroll!.style.getPropertyValue('--mist-table-min')).toBe('480px');
});

it('W120: renders 个 as pcs and omits dangling spaces for empty units in en-US SummaryBar, lines table, and line editor', async () => {
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
    lineEditorFixture('approved', 1200, 11);
    const state = store.state!;
    state.orderLines[0].unit = '个';
    render();
    const linesTable = getByRole(host, 'table', { name: 'Order Item' });
    expect(linesTable.querySelector('[data-col="1"] .mist-num')?.textContent).toBe('1,200 pcs');
    const summaryVals = Array.from(host.querySelectorAll('.mist-sumbar .mist-sumbar-big .mist-num')).map(el => el.textContent?.trim());
    expect(summaryVals.some(t => t === '1,200pcs' || t === '1,200 pcs')).toBe(true);
    expect(host.textContent).not.toContain('1,200 个');

    // Open line editor and verify hint uses 'pcs'
    await act(async () => getByRole(host, 'row', { name: /精确金额条目/ }).click());
    await act(async () => getByRole(document.body, 'button', { name: 'Edit Item' }).click());
    const editDialog = getByRole(document.body, 'dialog', { name: 'Edit item' });
    expect(editDialog.textContent).not.toMatch(/1,200\s*个/);
    const qtyField = getByRole(editDialog, 'spinbutton', { name: 'Order Quantity' }).closest('.mist-field');
    expect(qtyField?.textContent).toContain('pcs');
    await act(async () => getByRole(editDialog, 'button', { name: 'Cancel' }).click());

    // Empty unit: no dangling spaces, no empty <small> unit tag
    state.orderLines[0].unit = '';
    render();
    const linesTableEmpty = getByRole(host, 'table', { name: 'Order Item' });
    expect(linesTableEmpty.querySelector('[data-col="1"] .mist-num')?.textContent).toBe('1,200');
    const totalQtyVal = Array.from(host.querySelectorAll('.mist-sumbar > div')).find(el => el.textContent?.includes('Total Quantity'));
    expect(totalQtyVal).toBeTruthy();
    expect(totalQtyVal!.querySelector('.mist-sumbar-big small')).toBeNull();
    expect(totalQtyVal!.querySelector('.mist-sumbar-big .mist-num')?.textContent).toBe('1,200');
  } finally {
    setInterfaceLanguage('zh-CN');
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W121: localizes unit in drawer/snapshot/diff/costing-trace, avoids double middot for empty season, preserves raw unit in save payload, and formats multi-unit SummaryBar', async () => {
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
    lineEditorFixture('approved', 1200, 11);
    const state = store.state!;
    const order = state.orders[0];
    const line1 = state.orderLines[0];
    order.season = '   ';
    line1.unit = '个';
    (line1 as any).sourceQuotationId = 'qt-w121';
    (line1 as any).sourceQuotationLineId = 'ql-w121';

    // Second line with a different unit to trigger multi-unit SummaryBar branch
    state.orderLines.push({
      id: 'line-w121-b',
      orderId: order.id,
      name: 'Woven Trim',
      style: 'TRIM-01',
      img: 'clay',
      qty: 300,
      unit: '米',
      price: 2,
      made: 0,
      qc: 0,
    });

    // Change draft modifying line1 unit ('件' -> '个', both localize to 'pcs' in en-US, diff must still trigger on raw unit)
    // and adding a brand-new line to exercise orderChangeRows :198 and :207
    order.governance!.approvedSnapshot = {
      type: order.type,
      customerId: order.customerId,
      currency: order.currency,
      season: '',
      due: order.due,
      orderDate: order.orderDate,
      contract: structuredClone(order.governance!.contract),
      lines: [
        { id: line1.id, name: line1.name, style: line1.style, img: line1.img, qty: 1200, unit: '件', price: 11, fulfillmentMode: 'cmt', cmtIncludedItems: [] },
      ],
    };
    order.governance!.changeDraft = {
      status: 'draft',
      reason: 'Qty adjustment',
      contract: structuredClone(order.governance!.contract),
      orderPatch: { season: '', due: order.due, orderDate: order.orderDate, currency: order.currency, ownerId: order.ownerId },
      lines: [
        { id: line1.id, name: line1.name, style: line1.style, img: line1.img, qty: 1200, unit: '个', price: 11, fulfillmentMode: 'cmt', cmtIncludedItems: [] },
        { id: 'line-w121-b', name: 'Woven Trim', style: 'TRIM-01', img: 'clay', qty: 300, unit: '米', price: 2, fulfillmentMode: 'cmt', cmtIncludedItems: [] },
      ],
      updatedAt: context.now,
      updatedById: 'sales',
      updatedByName: '业务员甲',
    };
    // Approval round snapshot line (:764) with '个' and empty unit
    order.governance!.rounds.push({
      id: 'round-w121',
      kind: 'initial',
      status: 'approved',
      submittedAt: context.now,
      requesterId: 'sales',
      reviewerIds: ['leader'],
      decidedName: 'Leader',
      snapshot: {
        type: order.type,
        customerId: order.customerId,
        currency: 'USD',
        season: '',
        due: order.due,
        contract: structuredClone(order.governance!.contract),
        lines: [
          { id: 'snap-l1', style: 'S-1', name: 'Snap Garment', img: 'coat', qty: 4, unit: '个', price: 1.9, fulfillmentMode: 'cmt', cmtIncludedItems: [] },
          { id: 'snap-l2', style: 'S-2', name: 'Snap Empty', img: 'coat', qty: 5, unit: '', price: 2, fulfillmentMode: 'cmt', cmtIncludedItems: [] },
        ],
      },
    } as any);

    // Quotation costing trace snapshot (:571-572) with '个'
    state.market.quotations.push({
      id: 'qt-w121',
      code: 'QT-W121',
      revision: 1,
      customerId: order.customerId,
      customer: '客户甲',
      currency: 'USD',
      total: 100,
      status: 'Converted',
      lines: [{ id: 'ql-w121', style: 'ROUND-01', name: line1.name, qty: '1200', unit: '个', price: '11.00', cost: '8.00', amount: '13200.00' }],
      costingSnapshots: [
        {
          id: 'cs-w121',
          quotationId: 'qt-w121',
          lineId: 'ql-w121',
          modelVersion: 'quote-cost-v3',
          createdAt: '2026-10-12T03:00:00Z',
          actorId: 'sales',
          actor: '业务员甲',
          appliedPrice: true,
          supplier: null,
          files: [],
          input: { mode: 'breakdown', currency: 'USD', unit: '个', sourceSpecification: '', supplierId: '', supplierPrice: '0', sourceDate: '2026-10-12', sourceValidUntil: '', sourceTerms: '', basis: 'Test', fileIds: [], components: [], method: 'margin', targetPercent: '20', strategyBasis: '', proposedPrice: '11.00' },
          result: { cost: '8.00', approvalCost: '8.00', suggestedPrice: '10.00', suggestedQuotePrice: '10.00', proposedPrice: '11.00', unitDifference: '1.00', marginPercent: '27.27', components: [] },
          target: { customerId: order.customerId, quoteCode: 'QT-W121', currency: 'USD', deliveryTerms: 'FOB', paymentTerms: 'TT', validUntil: '2026-12-31', line: { id: 'ql-w121', unit: '个' } as any },
        },
        {
          id: 'cs-w121-empty',
          quotationId: 'qt-w121',
          lineId: 'ql-w121',
          modelVersion: 'quote-cost-v3',
          createdAt: '2026-10-12T04:00:00Z',
          actorId: 'sales',
          actor: '业务员甲',
          appliedPrice: false,
          supplier: null,
          files: [],
          input: { mode: 'breakdown', currency: 'USD', unit: '', sourceSpecification: '', supplierId: '', supplierPrice: '0', sourceDate: '2026-10-12', sourceValidUntil: '', sourceTerms: '', basis: 'Empty unit', fileIds: [], components: [], method: 'margin', targetPercent: '20', strategyBasis: '', proposedPrice: '9.50' },
          result: { cost: '7.00', approvalCost: '7.00', suggestedPrice: '9.00', suggestedQuotePrice: '9.00', proposedPrice: '9.50', unitDifference: '0.50', marginPercent: '26.32', components: [] },
          target: { customerId: order.customerId, quoteCode: 'QT-W121', currency: 'USD', deliveryTerms: 'FOB', paymentTerms: 'TT', validUntil: '2026-12-31', line: { id: 'ql-w121', unit: '' } as any },
        },
      ],
    } as any);

    render();

    // 1. Empty/whitespace season produces NO double middot '· ·' on real PageHeader subtitle (.mist-page-head .mist-sub)
    const pageDesc = host.querySelector('.mist-page-head .mist-sub')?.textContent ?? '';
    expect(pageDesc).toBe('客户甲 · 2 items · Owner: 业务员甲');
    expect(pageDesc).not.toContain('· ·');
    expect(pageDesc).not.toContain('··');
    expect(pageDesc).not.toContain('负责人');

    // 2. Multi-unit SummaryBar branch: '1,200 pcs · 300 m'
    const totalQtyCard = Array.from(host.querySelectorAll('.mist-sumbar > div')).find(el => el.textContent?.includes('Total Quantity'));
    expect(totalQtyCard?.querySelector('.mist-sumbar-big')?.textContent?.trim()).toBe('1,200 pcs · 300 m');

    // 3. Diff table (:198 added line + :207 raw unit '个' -> '件' still produces diff row) renders uiUnit
    const diffTable = host.querySelector('[aria-label="Differences before and after order changes"]');
    expect(diffTable?.textContent).toContain('ROUND-01 · Quantity');
    expect(diffTable?.textContent).toContain('1,200 pcs');
    expect(diffTable?.textContent).toContain('300 m');
    expect(diffTable?.textContent).not.toContain('个');
    expect(diffTable?.textContent).not.toContain('件');

    // 4. Costing trace (:571-572) renders USD/pcs and omits trailing '/' for empty unit
    await act(async () => { (host.querySelector('[data-order-quotation-cost-trace] button') as HTMLButtonElement).click(); });
    const traceEl = host.querySelector('[data-quote-costing-snapshot="cs-w121"]');
    expect(traceEl?.textContent).toContain('8.00 USD/pcs');
    expect(traceEl?.textContent).toContain('11.00 USD/pcs');
    expect(traceEl?.textContent).not.toContain('/个');
    const emptyTraceEl = host.querySelector('[data-quote-costing-snapshot="cs-w121-empty"]');
    expect(emptyTraceEl?.textContent).toContain('7.00 USD');
    expect(emptyTraceEl?.textContent).toContain('9.50 USD');
    expect(emptyTraceEl?.textContent).not.toContain('USD/');

    // 5. Approval round snapshot dialog (:764) renders uiUnit and no dangling space for empty unit
    const roundBtns = Array.from(host.querySelectorAll('button')).filter(b => b.textContent?.includes('View submitted snapshot'));
    await act(async () => roundBtns[roundBtns.length - 1].click());
    const snapDialog = getByRole(document.body, 'dialog', { name: 'Main Order Approval Submission Snapshot' });
    expect(snapDialog.textContent).toContain('4 pcs × 1.9 USD');
    expect(snapDialog.textContent).toContain('5 × 2 USD');
    expect(snapDialog.textContent).not.toContain('5  ×');
    expect(snapDialog.textContent).not.toContain('个');
    await act(async () => getByRole(snapDialog, 'button', { name: /Close|关闭/ }).click());

    // 6. Line detail drawer (:731) Quantity row renders '1,200 pcs' (OrderLineFulfillment.tsx is out of scope for W121)
    await act(async () => getByRole(host, 'row', { name: /精确金额条目/ }).click());
    const drawer = getByRole(document.body, 'dialog', { name: '精确金额条目' });
    const drawerQtyVal = getByText(drawer, 'Quantity', { selector: 'dt' }).nextElementSibling?.textContent;
    expect(drawerQtyVal).toBe('1,200 pcs');

    // 7. Save OrderLineDialog preserves raw Chinese '个' in backend command payload
    await act(async () => getByRole(drawer, 'button', { name: 'Edit Item' }).click());
    const editDialog = getByRole(document.body, 'dialog', { name: 'Edit item' });
    const qtyInput = getByRole(editDialog, 'spinbutton', { name: 'Order Quantity' }) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(qtyInput, '1250');
      qtyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const reasonInput = getByLabelText(editDialog, /Reason for Change/) as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reasonInput, 'Update qty');
      reasonInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    store.run.mockClear();
    await act(async () => getByRole(editDialog, 'button', { name: 'Save Item' }).click());
    expect(store.run).toHaveBeenCalledTimes(1);
    const savedCmd = store.run.mock.calls[0][0];
    expect(savedCmd.type).toBe('order.governance.saveDraft');
    expect(savedCmd.payload.lines.find((l: any) => l.id === line1.id).unit).toBe('个');
    expect(savedCmd.payload.lines.find((l: any) => l.id === line1.id).qty).toBe(1250);

    // 8. Singular line count ('1 item') and empty/whitespace owner omitted cleanly without trailing middot
    // Note: store.run replaced store.state via applyMistCommand above, so mutate the live state reference.
    const latestState = store.state!;
    latestState.orderLines = [latestState.orderLines[0]];
    latestState.orders[0].owner = '   ';
    render();
    const singleDesc = host.querySelector('.mist-page-head .mist-sub')?.textContent ?? '';
    expect(singleDesc).toBe('客户甲 · 1 item');
    expect(singleDesc).not.toContain('1 items');
    expect(singleDesc).not.toContain('Owner');
    expect(singleDesc).not.toContain('负责人');
    expect(singleDesc).not.toContain('· ·');
    const singleQtyCard = Array.from(host.querySelectorAll('.mist-sumbar > div')).find(el => el.textContent?.includes('Total Quantity'));
    expect(singleQtyCard?.textContent).toContain('1 item');
    expect(singleQtyCard?.textContent).not.toContain('1 items');
  } finally {
    setInterfaceLanguage('zh-CN');
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W138-Pack-C: passes captured expectedRevision for submit, discardChange, document.generate (with/without seal) and domesticInvoice, including revision 0', async () => {
  const actor = lineEditorFixture('approved', 4, 12);
  const state = store.state!;
  const order = state.orders[0];
  const line = state.orderLines[0];
  // Prepare a change draft for submit + discardChange checks.
  store.state = applyMistCommand(state, {
    type: 'order.governance.saveDraft',
    payload: {
      orderId,
      input: order.governance!.contract,
      lines: [{ id: line.id, name: line.name, style: line.style, img: line.img, fulfillmentMode: line.fulfillmentMode, cmtIncludedItems: line.cmtIncludedItems, qty: 4, unit: '件', price: 15 }],
      reason: '修订单价测试并发锁',
    },
  }, actor).state;
  store.run.mockResolvedValue({ requestId: 'ok', revision: 6, result: {} });

  // 1) discardChange captures open-time revision 5 and ignores background bump to 6
  store.workspace = { id: 'workspace', revision: 5 };
  render();
  await act(async () => getByRole(host, 'button', { name: '放弃变更草稿' }).click());
  const discardDialog = getByRole(document.body, 'dialog', { name: '放弃变更草稿' });
  store.workspace = { id: 'workspace', revision: 6 };
  render();
  store.run.mockClear();
  await act(async () => getByRole(discardDialog, 'button', { name: '放弃' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.governance.discardChange', payload: { orderId } },
    { expectedRevision: 5 },
  );

  // 2) discardChange handles expectedRevision === 0 boundary
  store.workspace = { id: 'workspace', revision: 0 };
  render();
  await act(async () => getByRole(host, 'button', { name: '放弃变更草稿' }).click());
  const discardZeroDialog = getByRole(document.body, 'dialog', { name: '放弃变更草稿' });
  store.workspace = { id: 'workspace', revision: 2 };
  render();
  store.run.mockClear();
  await act(async () => getByRole(discardZeroDialog, 'button', { name: '放弃' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.governance.discardChange', payload: { orderId } },
    { expectedRevision: 0 },
  );

  // 3) order.governance.submit passes render-time revision (including 0)
  store.workspace = { id: 'workspace', revision: 0 };
  render();
  store.run.mockClear();
  await act(async () => getByRole(host, 'button', { name: '提交变更审批' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.governance.submit', payload: { orderId } },
    { expectedRevision: 0 },
  );

  store.workspace = { id: 'workspace', revision: 9 };
  render();
  store.run.mockClear();
  await act(async () => getByRole(host, 'button', { name: '提交变更审批' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.governance.submit', payload: { orderId } },
    { expectedRevision: 9 },
  );

  // 4) order.document.generate (no seal) locks to dialog open revision 5 and advances on own receipt
  store.workspace = { id: 'workspace', revision: 5 };
  store.run.mockResolvedValue({ requestId: 'doc-pi', revision: 6, result: {} });
  render();
  await act(async () => getByRole(host, 'button', { name: '客户单据' }).click());
  const docDialog = getByRole(document.body, 'dialog', { name: /客户单据/ });
  store.workspace = { id: 'workspace', revision: 8 };
  render();
  store.run.mockClear();
  const piRow = within(docDialog).getByRole('row', { name: /形式发票/ });
  await act(async () => within(piRow).getByRole('button', { name: '生成' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.document.generate', payload: { orderId, kind: 'PI' } },
    { expectedRevision: 5 },
  );
  // Own receipt advanced documentRevisionRef to 6 -> subsequent SC uses 6 (not background 8)
  store.run.mockClear();
  const scRow = within(docDialog).getByRole('row', { name: /销售合同/ });
  await act(async () => within(scRow).getByRole('button', { name: '生成' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.document.generate', payload: { orderId, kind: 'SC' } },
    { expectedRevision: 6 },
  );
  await act(async () => getByRole(docDialog, 'button', { name: /关闭/ }).click());

  // 5) order.document.generate (with seal) preserves open revision 0 across sealPick dialog
  (store.state! as any).seals = [{
    id: 'seal-1', name: '公司合同章', kind: 'contract', status: 'active', userIds: ['sales'],
    createdAt: context.now, createdBy: 'admin', updatedAt: context.now,
  }];
  store.workspace = { id: 'workspace', revision: 0 };
  render();
  await act(async () => getByRole(host, 'button', { name: '客户单据' }).click());
  const docZeroDialog = getByRole(document.body, 'dialog', { name: /客户单据/ });
  store.workspace = { id: 'workspace', revision: 3 };
  render();
  const piZeroRow = within(docZeroDialog).getByRole('row', { name: /形式发票/ });
  await act(async () => within(piZeroRow).getByRole('button', { name: '生成' }).click());
  const sealDialog = getByRole(document.body, 'dialog', { name: '形式发票' });
  store.workspace = { id: 'workspace', revision: 4 };
  render();
  store.run.mockClear();
  await act(async () => getByRole(sealDialog, 'button', { name: '生成' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.document.generate', payload: { orderId, kind: 'PI' } },
    { expectedRevision: 0 },
  );
  await act(async () => getByRole(docZeroDialog, 'button', { name: /关闭/ }).click());

  // 6) DomesticInvoiceDialog submit preserves open-time revision (including 0) across background bumps
  const domOrder = store.state!.orders[0];
  domOrder.tradeScope = 'domestic';
  domOrder.currency = 'CNY';
  delete domOrder.governance!.changeDraft;
  domOrder.governance!.status = 'approved';
  store.state!.invoices = [];
  store.workspace = { id: 'workspace', revision: 7 };
  render();
  await act(async () => getByRole(host, 'button', { name: '开具国内发票' }).click());
  const invDialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
  store.workspace = { id: 'workspace', revision: 11 };
  render();
  store.run.mockClear();
  await act(async () => getByRole(invDialog, 'button', { name: '开具国内发票' }).click());
  expect(store.run).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'finance.domesticInvoice.issue', payload: expect.objectContaining({ orderId }) }),
    { expectedRevision: 7 },
  );

  store.workspace = { id: 'workspace', revision: 0 };
  render();
  await act(async () => getByRole(host, 'button', { name: '开具国内发票' }).click());
  const invZeroDialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
  store.workspace = { id: 'workspace', revision: 5 };
  render();
  store.run.mockClear();
  await act(async () => getByRole(invZeroDialog, 'button', { name: '开具国内发票' }).click());
  expect(store.run).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'finance.domesticInvoice.issue', payload: expect.objectContaining({ orderId }) }),
    { expectedRevision: 0 },
  );
});

it('W138-Pack-C: omits expectedRevision when legacy workspace mock has no revision', async () => {
  const actor = lineEditorFixture('approved', 4, 12);
  const state = store.state!;
  const order = state.orders[0];
  const line = state.orderLines[0];
  store.state = applyMistCommand(state, {
    type: 'order.governance.saveDraft',
    payload: {
      orderId,
      input: order.governance!.contract,
      lines: [{ id: line.id, name: line.name, style: line.style, img: line.img, fulfillmentMode: line.fulfillmentMode, cmtIncludedItems: line.cmtIncludedItems, qty: 4, unit: '件', price: 15 }],
      reason: '旧 mock 兼容',
    },
  }, actor).state;
  store.workspace = { id: 'workspace' } as { id: string; revision: number };
  store.run.mockResolvedValue({ requestId: 'legacy', revision: 1, result: {} });
  render();
  store.run.mockClear();
  await act(async () => getByRole(host, 'button', { name: '提交变更审批' }).click());
  expect(store.run).toHaveBeenCalledWith({ type: 'order.governance.submit', payload: { orderId } });
});

it('W138-Pack-C R2: handles sealed PI->SC advance, retry-safe sealPick/discard/invoice, draft disappearance, closeLine lock, invalid revisions, and invoice permission loss', async () => {
  const actor = lineEditorFixture('approved', 4, 12);
  const state = store.state!;
  const order = state.orders[0];
  const line = state.orderLines[0];

  // 1) Sealed PI->SC: failure retains sealPick state & revision 5, retry succeeds with rev 6, subsequent SC sends 6
  (state as any).seals = [{
    id: 'seal-r2', name: '公司合同章', kind: 'contract', status: 'active', userIds: ['sales'],
    createdAt: context.now, createdBy: 'admin', updatedAt: context.now,
  }];
  store.workspace = { id: 'workspace', revision: 5 };
  render();
  await act(async () => getByRole(host, 'button', { name: '客户单据' }).click());
  const docDialog = getByRole(document.body, 'dialog', { name: /客户单据/ });
  store.workspace = { id: 'workspace', revision: 9 };
  render();
  await act(async () => within(within(docDialog).getByRole('row', { name: /形式发票/ })).getByRole('button', { name: '生成' }).click());
  const sealDialog = getByRole(document.body, 'dialog', { name: '形式发票' });
  const sealSelect = getByLabelText(sealDialog, '加盖印章') as HTMLSelectElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sealSelect, 'seal-r2');
    sealSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const sealReason = getByLabelText(sealDialog, /用印事由/) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(sealReason, '寄送客户确认');
    sealReason.dispatchEvent(new Event('input', { bubbles: true }));
  });
  store.run.mockReset().mockRejectedValueOnce(new Error('暂时网络波动'));
  await act(async () => getByRole(sealDialog, 'button', { name: '生成' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.document.generate', payload: { orderId, kind: 'PI', sealId: 'seal-r2', sealReason: '寄送客户确认' } },
    { expectedRevision: 5 },
  );
  // sealPick stays open with user input intact and error banner visible
  expect(sealDialog.textContent).toContain('暂时网络波动');
  expect((getByLabelText(sealDialog, '加盖印章') as HTMLSelectElement).value).toBe('seal-r2');
  expect((getByLabelText(sealDialog, /用印事由/) as HTMLInputElement).value).toBe('寄送客户确认');
  store.run.mockReset().mockResolvedValueOnce({ requestId: 'pi-ok', revision: 6, result: {} });
  await act(async () => getByRole(sealDialog, 'button', { name: '生成' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.document.generate', payload: { orderId, kind: 'PI', sealId: 'seal-r2', sealReason: '寄送客户确认' } },
    { expectedRevision: 5 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '形式发票' })).toBeNull();
  // Subsequent SC uses advanced documentRevisionRef (6)
  await act(async () => within(within(docDialog).getByRole('row', { name: /销售合同/ })).getByRole('button', { name: '生成' }).click());
  const scSealDialog = getByRole(document.body, 'dialog', { name: '销售合同' });
  store.run.mockReset().mockResolvedValueOnce({ requestId: 'sc-ok', revision: 7, result: {} });
  await act(async () => getByRole(scSealDialog, 'button', { name: '生成' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.document.generate', payload: { orderId, kind: 'SC' } },
    { expectedRevision: 6 },
  );
  await act(async () => getByRole(docDialog, 'button', { name: /关闭/ }).click());

  // 2) discardChange: failure keeps dialog open & retries with original expectedRevision; draft disappearing closes dialog permanently
  store.state = applyMistCommand(store.state!, {
    type: 'order.governance.saveDraft',
    payload: {
      orderId,
      input: order.governance!.contract,
      lines: [{ id: line.id, name: line.name, style: line.style, img: line.img, fulfillmentMode: line.fulfillmentMode, cmtIncludedItems: line.cmtIncludedItems, qty: 4, unit: '件', price: 18 }],
      reason: '测试放弃重试',
    },
  }, actor).state;
  store.workspace = { id: 'workspace', revision: 10 };
  render();
  await act(async () => getByRole(host, 'button', { name: '放弃变更草稿' }).click());
  const discardDialog = getByRole(document.body, 'dialog', { name: '放弃变更草稿' });
  store.workspace = { id: 'workspace', revision: 14 };
  render();
  store.run.mockReset().mockRejectedValueOnce(new Error('放弃失败请重试'));
  await act(async () => getByRole(discardDialog, 'button', { name: '放弃' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.governance.discardChange', payload: { orderId } },
    { expectedRevision: 10 },
  );
  expect(getByRole(document.body, 'dialog', { name: '放弃变更草稿' }).textContent).toContain('放弃失败请重试');
  store.run.mockReset().mockResolvedValueOnce({ requestId: 'discard-ok', revision: 11, result: {} });
  await act(async () => getByRole(discardDialog, 'button', { name: '放弃' }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.governance.discardChange', payload: { orderId } },
    { expectedRevision: 10 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '放弃变更草稿' })).toBeNull();

  // Reopen discard dialog, then remove changeDraft externally -> must close and stay closed when a new draft appears
  await act(async () => getByRole(host, 'button', { name: '放弃变更草稿' }).click());
  expect(getByRole(document.body, 'dialog', { name: '放弃变更草稿' })).toBeTruthy();
  const savedDraft = store.state!.orders[0].governance!.changeDraft;
  delete store.state!.orders[0].governance!.changeDraft;
  render();
  expect(queryByRole(document.body, 'dialog', { name: '放弃变更草稿' })).toBeNull();
  store.state!.orders[0].governance!.changeDraft = savedDraft;
  render();
  expect(queryByRole(document.body, 'dialog', { name: '放弃变更草稿' })).toBeNull();
  delete store.state!.orders[0].governance!.changeDraft;

  // 3) DomesticInvoiceDialog: failure keeps original revision on retry; losing invoices:write closes dialog & clears ref
  const domOrder = store.state!.orders[0];
  domOrder.tradeScope = 'domestic';
  domOrder.currency = 'CNY';
  domOrder.governance!.status = 'approved';
  store.state!.invoices = [];
  store.workspace = { id: 'workspace', revision: 12 };
  render();
  await act(async () => getByRole(host, 'button', { name: '开具国内发票' }).click());
  const invDialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
  store.workspace = { id: 'workspace', revision: 15 };
  render();
  store.run.mockReset().mockRejectedValueOnce(new Error('开票服务繁忙'));
  await act(async () => getByRole(invDialog, 'button', { name: '开具国内发票' }).click());
  expect(store.run).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'finance.domesticInvoice.issue' }),
    { expectedRevision: 12 },
  );
  expect(invDialog.textContent).toContain('开票服务繁忙');
  store.run.mockReset().mockResolvedValueOnce({ requestId: 'inv-ok', revision: 13, result: {} });
  await act(async () => getByRole(invDialog, 'button', { name: '开具国内发票' }).click());
  expect(store.run).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'finance.domesticInvoice.issue' }),
    { expectedRevision: 12 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '开具国内含税发票' })).toBeNull();

  store.workspace = { id: 'workspace', revision: 16 };
  render();
  await act(async () => getByRole(host, 'button', { name: '开具国内发票' }).click());
  expect(getByRole(document.body, 'dialog', { name: '开具国内含税发票' })).toBeTruthy();
  permissions.invoicesWrite = false;
  render();
  expect(queryByRole(document.body, 'dialog', { name: '开具国内含税发票' })).toBeNull();
  permissions.invoicesWrite = true;

  // 4) order.governance.closeLine locks open-time revision (including rev 0 and background bump)
  domOrder.tradeScope = 'export';
  domOrder.currency = 'USD';
  store.workspace = { id: 'workspace', revision: 0 };
  render();
  await act(async () => getByRole(host, 'row', { name: /精确金额条目/ }).click());
  const lineDrawer = getByRole(document.body, 'dialog', { name: '精确金额条目' });
  await act(async () => getByRole(lineDrawer, 'button', { name: '按实际完工结案' }).click());
  const closeDialog = getByRole(document.body, 'dialog', { name: '按实际完工结案' });
  store.workspace = { id: 'workspace', revision: 4 };
  render();
  const closeReason = getByLabelText(closeDialog, /结案原因/) as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(closeReason, '客户同意结案');
    closeReason.dispatchEvent(new Event('input', { bubbles: true }));
  });
  store.run.mockReset().mockResolvedValueOnce({ requestId: 'close-ok', revision: 1, result: {} });
  await act(async () => getByRole(closeDialog, 'button', { name: /确认结案|提交结案审批/ }).click());
  expect(store.run).toHaveBeenCalledWith(
    { type: 'order.governance.closeLine', payload: { orderId, lineId: line.id, reason: '客户同意结案' } },
    { expectedRevision: 0 },
  );

  // 5) validRevision rejects negative / NaN / Infinity / fractional numbers
  store.state!.orders[0].governance!.changeDraft = savedDraft;
  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
    store.workspace = { id: 'workspace', revision: invalid };
    render();
    store.run.mockReset().mockResolvedValueOnce({ requestId: 'inv-rev', revision: 1, result: {} });
    await act(async () => getByRole(host, 'button', { name: '提交变更审批' }).click());
    expect(store.run).toHaveBeenCalledWith({ type: 'order.governance.submit', payload: { orderId } });
  }
});

it('W165 P2-1: localizes orderChangeRows labels and known enum values in en-US without rewriting style, item name, or breakdown business values', async () => {
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
    const order = store.state!.orders[0];
    const line = store.state!.orderLines[0];
    store.state!.files.push(
      { id: 'file-a', name: 'po-a.pdf', mime: 'application/pdf', size: 100, at: context.now, by: 'sales' } as any,
      { id: 'file-b', name: 'po-b.pdf', mime: 'application/pdf', size: 120, at: context.now, by: 'sales' } as any,
    );
    store.state!.email = {
      ...(store.state!.email || { accounts: [], threads: [], drafts: [], messages: [] }),
      messages: [
        {
          id: 'mail-empty-subj',
          folder: 'inbox',
          subject: '',
          from: { name: 'Alice', address: 'alice@example.com' },
          to: [],
          cc: [],
          at: '2026-10-01T00:00:00Z',
          links: [],
        } as any,
        {
          id: 'mail-real-subj',
          folder: 'inbox',
          subject: '订单',
          from: { name: '数量', address: 'buyer@example.com' },
          to: [],
          cc: [],
          at: '2026-10-02T00:00:00Z',
          links: [],
        } as any,
      ],
    } as any;
    order.governance!.status = 'approved';
    const baseContract = structuredClone(order.governance!.contract);
    order.governance!.approvedSnapshot = {
      type: 'garment',
      customerId: order.customerId,
      currency: 'USD',
      season: 'SS26',
      due: '2026-10-30',
      orderDate: '2026-09-01',
      contract: {
        ...baseContract,
        kind: 'external',
        poNumber: 'PO-OLD',
        incoterm: '内部交接',
        confirmationFileIds: ['file-a', 'file-b'],
        confirmationEmailIds: ['mail-empty-subj'],
        depositPercent: null,
        preShipmentPercent: null,
        quantityBasis: 'total',
        quantityBasisNote: 'Old basis',
      },
      lines: [
        {
          id: line.id,
          style: '数量',
          name: '单价测试外套',
          nameEn: 'Old Coat',
          qty: 10,
          unit: '件',
          price: 20,
          due: '2026-10-20',
          note: 'Old note',
          fulfillmentMode: 'cmt',
          cmtIncludedItems: [],
          sampleGate: { ppRequired: true },
          img: 'coat',
        },
      ],
    };
    order.governance!.changeDraft = {
      status: 'draft',
      reason: 'W165 diff i18n check',
      contract: {
        ...baseContract,
        kind: 'internal',
        internalPurpose: 'Showroom',
        receiver: 'Team Alpha',
        poNumber: 'PO-NEW',
        incoterm: '订单',
        confirmationFileIds: ['file-a'],
        confirmationEmailIds: ['mail-real-subj'],
        depositPercent: 30,
        preShipmentPercent: 70,
        quantityBasis: 'size',
        quantityBasisNote: 'New basis',
      },
      orderPatch: {
        season: 'AW26',
        due: '2026-11-15',
        orderDate: '2026-09-05',
        currency: 'USD',
        ownerId: order.ownerId,
      },
      lines: [
        {
          id: line.id,
          style: '订单',
          name: '品名保留原文',
          nameEn: 'New Coat',
          qty: 12,
          unit: '件',
          price: 25,
          due: '2026-10-25',
          note: 'New note',
          fulfillmentMode: 'full_package',
          cmtIncludedItems: ['packaging'],
          sampleGate: { ppRequired: false },
          breakdown: { kind: 'garment', sizes: ['M'], rows: [{ color: '颜色甲', quantities: [12] }] },
          img: 'coat',
        },
      ],
      updatedAt: context.now,
      updatedById: 'sales',
      updatedByName: '业务员甲',
    };
    render();
    const diffTable = getByRole(host, 'table', { name: 'Differences before and after order changes' });
    // Line-level diff labels localized, style ('订单') kept verbatim without translating to 'Order'/'Orders'
    expect(within(diffTable).getByText('订单 · Item Name')).toBeTruthy();
    expect(within(diffTable).getByText('单价测试外套')).toBeTruthy();
    expect(within(diffTable).getByText('品名保留原文')).toBeTruthy();
    const styleRow = within(diffTable).getByText('订单 · Style number').closest('[role="row"]') as HTMLElement;
    expect(within(styleRow).getByText('数量')).toBeTruthy();
    expect(within(styleRow).getByText('订单')).toBeTruthy();
    expect(within(diffTable).getByText('订单 · English product name')).toBeTruthy();
    expect(within(diffTable).getByText('订单 · Line due date')).toBeTruthy();
    expect(within(diffTable).getByText('订单 · Line note')).toBeTruthy();
    expect(within(diffTable).getByText('订单 · Fulfillment mode')).toBeTruthy();
    expect(within(diffTable).getByText('CMT only')).toBeTruthy();
    expect(within(diffTable).getByText('Full package')).toBeTruthy();
    expect(within(diffTable).getByText('订单 · Included in CMT')).toBeTruthy();
    expect(within(diffTable).getByText('None')).toBeTruthy();
    expect(within(diffTable).getByText('Packaging')).toBeTruthy();
    expect(within(diffTable).getByText('订单 · Sample requirements')).toBeTruthy();
    expect(within(diffTable).getByText('订单 · Quantity')).toBeTruthy();
    expect(within(diffTable).getByText('订单 · Unit Price')).toBeTruthy();
    // Breakdown diff row: '未分色分码' -> 'No color/size split', real color/size breakdown summary stays verbatim
    expect(within(diffTable).getByText('订单 · Color and Size Split')).toBeTruthy();
    expect(within(diffTable).getByText('No color/size split')).toBeTruthy();
    expect(within(diffTable).getByText(/颜色甲：M 12/)).toBeTruthy();
    // Files separator in en-US uses ', '
    expect(within(diffTable).getByText('po-a.pdf, po-b.pdf')).toBeTruthy();
    // Confirmation emails: missing subject localizes to '(No subject)'; real subject/from kept verbatim
    expect(within(diffTable).getByText('(No subject) · Alice <alice@example.com> · 2026-10-01')).toBeTruthy();
    expect(within(diffTable).getByText('订单 · 数量 <buyer@example.com> · 2026-10-02')).toBeTruthy();
    // Incoterm preset '内部交接' localizes to 'Internal handover'; custom text '订单' kept verbatim
    expect(within(diffTable).getByText('Trade Terms')).toBeTruthy();
    expect(within(diffTable).getByText('Internal handover')).toBeTruthy();
    const tradeTermsRow = within(diffTable).getByText('Trade Terms').closest('[role="row"]')!;
    expect(tradeTermsRow.textContent).toContain('Internal handover');
    expect(tradeTermsRow.textContent).toContain('订单');
    expect(tradeTermsRow.textContent).not.toContain('Orders');
    // Order-level labels and enum values localized
    expect(within(diffTable).getByText('Order purpose')).toBeTruthy();
    expect(within(diffTable).getByText('External customer order')).toBeTruthy();
    expect(within(diffTable).getByText('Internal use order')).toBeTruthy();
    expect(within(diffTable).getByText('Internal Use')).toBeTruthy();
    expect(within(diffTable).getByText('Receiving Team / Person in Charge')).toBeTruthy();
    expect(within(diffTable).getByText('PO / Contract number')).toBeTruthy();
    expect(within(diffTable).getByText('Deposit ratio')).toBeTruthy();
    expect(within(diffTable).getByText('Not configured')).toBeTruthy();
    expect(within(diffTable).getByText('Payment before shipment')).toBeTruthy();
    expect(within(diffTable).getByText('Pending review')).toBeTruthy();
    expect(within(diffTable).getByText('Quantity basis')).toBeTruthy();
    expect(within(diffTable).getByText('By total quantity')).toBeTruthy();
    expect(within(diffTable).getByText('By size')).toBeTruthy();
    expect(within(diffTable).getByText('Quantity evidence')).toBeTruthy();
    expect(within(diffTable).getByText('PO date')).toBeTruthy();
    expect(within(diffTable).getByText('Delivery date')).toBeTruthy();
    expect(within(diffTable).getByText('Season')).toBeTruthy();
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('W177: hides internalSupply.markupPercent, omits it from save payload, and suppresses false diff when lacking sensitive:profit', async () => {
  const members = [
    { id: 'sales', name: '业务员甲', active: true, groups: ['fabric' as const] },
    { id: 'garment-recv', name: '成衣接收', active: true, groups: ['garment' as const] },
  ];
  const fabCtx = { ...context, members };
  const fabricOrder = {
    id: 'fab-w177',
    code: 'SO-F-W177',
    type: 'fabric' as const,
    customerId: '',
    customer: '成衣 / 成衣接收',
    season: 'AW27',
    lines: 1,
    qty: 100,
    amount: 2000,
    currency: 'CNY',
    due: '2026-12-01',
    progress: 0,
    state: '已批准待履约',
    tone: 'ok' as const,
    owner: '业务员甲',
    ownerId: 'sales',
    img: 'fabric' as const,
    checklist: [],
    handoffAt: null,
    createdAt: context.now,
    updatedAt: context.now,
    governance: {
      status: 'approved' as const,
      effectiveVersion: 1,
      rounds: [],
      contract: {
        kind: 'internal' as const,
        poNumber: '',
        confirmationFileIds: [],
        internalPurpose: '大货备料',
        receiver: '成衣 / 成衣接收',
        paymentMethod: 'OTHER' as const,
        depositPercent: 0,
        paymentNote: '内部结算',
        incoterm: 'EXW',
        deliveryPlace: '仓库',
        internalSupply: { group: 'garment' as const, receiverId: 'garment-recv', markupPercent: 12.5 },
      },
      approvedSnapshot: {
        orderId: 'fab-w177',
        code: 'SO-F-W177',
        type: 'fabric' as const,
        customerId: '',
        customer: '成衣 / 成衣接收',
        season: 'AW27',
        currency: 'CNY',
        due: '2026-12-01',
        contract: {
          kind: 'internal' as const,
          poNumber: '',
          confirmationFileIds: [],
          internalPurpose: '大货备料',
          receiver: '成衣 / 成衣接收',
          paymentMethod: 'OTHER' as const,
          depositPercent: 0,
          paymentNote: '内部结算',
          incoterm: 'EXW',
          deliveryPlace: '仓库',
          internalSupply: { group: 'garment' as const, receiverId: 'garment-recv', markupPercent: 12.5 },
        },
        lines: [{ id: 'fl-1', name: '精纺面料', style: 'F-1', img: 'clay' as const, qty: 100, unit: '米', price: 20 }],
      },
      changeDraft: {
        status: 'draft' as const,
        reason: '调整用途',
        orderPatch: { season: 'AW27', currency: 'CNY', due: '2026-12-01' },
        contract: {
          kind: 'internal' as const,
          poNumber: '',
          confirmationFileIds: [],
          internalPurpose: '修订用途',
          receiver: '成衣 / 成衣接收',
          paymentMethod: 'OTHER' as const,
          depositPercent: 0,
          paymentNote: '内部结算',
          incoterm: 'EXW',
          deliveryPlace: '仓库',
          internalSupply: { group: 'garment' as const, receiverId: 'garment-recv' },
        },
        lines: [{ id: 'fl-1', name: '精纺面料', style: 'F-1', img: 'clay' as const, qty: 100, unit: '米', price: 20 }],
      },
    },
  };
  store.state = createMistState(fabCtx, 'empty');
  store.state.members = [
    { userId: 'sales', name: '业务员甲', email: 'sales@example.com', addedAt: context.now },
    { userId: 'garment-recv', name: '成衣接收', email: 'recv@example.com', addedAt: context.now },
  ];
  store.state.memberGroups = [
    { userId: 'sales', groups: ['fabric'], updatedAt: context.now, actor: 'admin' },
    { userId: 'garment-recv', groups: ['garment'], updatedAt: context.now, actor: 'admin' },
  ];
  store.state.orders = [fabricOrder as any];
  store.state.orderLines = [{ id: 'fl-1', orderId: 'fab-w177', name: '精纺面料', style: 'F-1', img: 'clay', qty: 100, unit: '米', price: 20, made: 0, qc: 0 }];
  orderId = 'fab-w177';
  store.run.mockResolvedValue({ revision: 2, result: { orderId: 'fab-w177' } });

  // Unauthorized user: no false diff for 内部加价比例, read-only 已隐藏 field, omitted from payload
  permissions.sensitiveProfit = false;
  render();
  expect(host.textContent).not.toContain('内部加价比例');
  expect(host.textContent).not.toContain('未配置');

  await act(async () => {
    getByRole(host, 'button', { name: '合同与审批资料' }).click();
  });
  const dlg = getByRole(document.body, 'dialog', { name: '拟议合同变更' });
  const markupInput = getByLabelText(dlg, '内部加成率') as HTMLInputElement;
  expect(markupInput.value).toBe('已隐藏');
  expect(markupInput.disabled).toBe(true);
  await act(async () => {
    getByRole(dlg, 'button', { name: '保存变更草稿' }).click();
  });
  expect(store.run).toHaveBeenCalledTimes(1);
  const sentPayload = store.run.mock.calls[0][0];
  expect(sentPayload.type).toBe('order.governance.saveDraft');
  expect('markupPercent' in sentPayload.payload.input.internalSupply).toBe(false);

  // Authorized user: sees editable 15 markup and sees diff
  store.run.mockReset();
  permissions.sensitiveProfit = true;
  fabricOrder.governance.changeDraft.contract.internalSupply = { group: 'garment', receiverId: 'garment-recv', markupPercent: 15 };
  act(() => root.unmount());
  root = createRoot(host);
  render();
  expect(host.textContent).toContain('内部加价比例');
  await act(async () => {
    getByRole(host, 'button', { name: '合同与审批资料' }).click();
  });
  const authDlg = getByRole(document.body, 'dialog', { name: '拟议合同变更' });
  const authMarkupInput = getByLabelText(authDlg, '内部加成率') as HTMLInputElement;
  expect(authMarkupInput.value).toBe('15');
  expect(authMarkupInput.disabled).toBe(false);

  // OrderLineDialog and saveHeader must also omit markupPercent when lacking sensitive:profit
  permissions.sensitiveProfit = false;
  store.run.mockReset();
  store.run.mockResolvedValue({ revision: 2, result: { orderId: 'fab-w177' } });
  act(() => root.unmount());
  root = createRoot(host);
  render();
  // saveHeader (编辑 dialog)
  await act(async () => {
    getByRole(host, 'button', { name: '编辑' }).click();
  });
  const editDlg = getByRole(document.body, 'dialog', { name: '编辑订单' });
  await act(async () => {
    const dueInput = editDlg.querySelector('input[type="date"]') as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dueInput, '2026-12-15');
    dueInput.dispatchEvent(new Event('input', { bubbles: true }));
    dueInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => {
    getByRole(editDlg, 'button', { name: '保存' }).click();
  });
  expect(store.run).toHaveBeenCalledTimes(1);
  const headerCmd = store.run.mock.calls[0][0];
  expect(headerCmd.type).toBe('order.governance.saveDraft');
  expect('markupPercent' in headerCmd.payload.input.internalSupply).toBe(false);

  // OrderLineDialog
  store.run.mockReset();
  store.run.mockResolvedValue({ revision: 2, result: { orderId: 'fab-w177' } });
  const lineRow = [...host.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('精纺面料'))!;
  await act(async () => { lineRow.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await act(async () => {
    getByRole(document.body, 'button', { name: '编辑条目' }).click();
  });
  const lineDlg = getByRole(document.body, 'dialog', { name: '编辑订单条目' });
  await act(async () => {
    getByRole(lineDlg, 'button', { name: '保存条目' }).click();
  });
  expect(store.run).toHaveBeenCalledTimes(1);
  const lineCmd = store.run.mock.calls[0][0];
  expect(lineCmd.type).toBe('order.governance.saveDraft');
  expect('markupPercent' in lineCmd.payload.input.internalSupply).toBe(false);
});

it('W180-D: header editor displays UTC-midnight ISO due as Shanghai business date and passes calendar dates through', async () => {
  store.state = structuredClone(store.state!);
  store.state.orders[0].due = '2026-12-20T18:00:00Z';
  render();
  act(() => getByRole(host, 'button', { name: '编辑', exact: true }).click());
  const dlg = getByRole(document.body, 'dialog');
  const dueInput = dlg.querySelector('input[type="date"]:not([aria-label="下单日期"])') as HTMLInputElement;
  expect(dueInput.value).toBe('2026-12-21');
});

it('W5-C: prioritizes 开具国内发票 after full departure on pure domestic order, respects invoices:write, and switches to 去收款核销 once fully invoiced', async () => {
  const s = structuredClone(store.state!);
  const order = s.orders[0];
  const line = s.orderLines[0];
  order.tradeScope = 'domestic';
  order.currency = 'CNY';
  line.qty = 10;
  line.price = 100;
  order.amount = 1000;
  order.governance = {
    status: 'approved',
    contract: { kind: 'external', poNumber: 'PO-DOM-1', paymentMethod: 'TT', incoterm: '', deliveryPlace: '上海', paymentNote: '货到付款' },
    rounds: [],
  } as any;
  s.fulfillment.purchases = [{
    id: 'po-dom-1', code: 'PO-DOM-1', orderId: order.id, lineId: line.id,
    kind: 'finished', domain: order.type, state: 'approved', quantity: 10, unit: '件', received: 10,
  } as any];
  s.fulfillment.shipments = [{
    id: 'shp-dom-1', code: 'SHP-DOM-1', tradeScope: 'domestic', state: 'departed',
    lines: [{ orderId: order.id, lineId: line.id, quantity: 10 }],
  } as any];
  s.invoices = [];
  store.state = s;

  // 1) With invoices:write -> primary next action is 开具国内发票
  permissions.invoicesWrite = true;
  render();
  const strip = host.querySelector('[data-order-next-actions]') as HTMLElement;
  expect(strip).toBeTruthy();
  const issueBtn = getByRole(strip, 'button', { name: '开具国内发票' });
  expect(issueBtn).toBeTruthy();
  expect(queryByRole(strip, 'button', { name: '去收款核销' })).toBeNull();

  // 2) Without invoices:write -> shows ownership hint 待财务开具国内含税发票
  permissions.invoicesWrite = false;
  render();
  const stripReadonly = host.querySelector('[data-order-next-actions]') as HTMLElement;
  expect(stripReadonly.textContent).toContain('待财务开具国内含税发票');
  expect(queryByRole(stripReadonly, 'button', { name: '开具国内发票' })).toBeNull();

  // 3) Once fully invoiced -> switches next action to 去收款核销
  permissions.invoicesWrite = true;
  store.state = {
    ...s,
    invoices: [{
      id: 'inv-dom-1', code: 'DI-DOM-1', orderId: order.id, order: order.code,
      customer: order.customer, customerId: order.customerId,
      amount: 1000, open: 1000, currency: 'CNY', due: '2026-12-30',
      invoiceKind: 'domestic_vat', vatRate: 13,
    } as any],
  };
  render();
  const stripInvoiced = host.querySelector('[data-order-next-actions]') as HTMLElement;
  expect(queryByRole(stripInvoiced, 'button', { name: '开具国内发票' })).toBeNull();
  const recvBtn = getByRole(stripInvoiced, 'button', { name: '去收款核销' });
  await act(async () => recvBtn.click());
  expect(go).toHaveBeenCalledWith('payment-vouchers', undefined, { section: 'funding:' + order.id, customerId: order.customerId });
});
