// @vitest-environment jsdom
import {materialDeliveryFixture} from '../../../../../server/src/mist/__tests__/materialDelivery';
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getAllByRole,getByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import {applyDataScope,scopedMaterialIssueTargets} from '../../../../../server/src/shared/mistDataScope';
import type {FulfillmentStock,FulfillmentStockMovement} from '../../../../../server/src/shared/mistFulfillment';
import {Nav} from '../../nav';
import * as clock from '../../runtime/businessClock';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:null as any,loading:false,error:'',saving:false,pending:null,run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn()}));
const session=vi.hoisted(()=>({denied:new Set<string>()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store,useOptionalMistWorkspace:()=>store}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:'biz',displayName:'经办人'},sessionKey:'s',hasPermission:(p:string)=>!session.denied.has(p),canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
vi.mock('../../../../../services/apiService',()=>({apiService:{}}));
import {exactProductMinor,InventoryPage} from './InventoryPage';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;const go=vi.fn();
function render(id?:string){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'inventory',id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><InventoryPage/></Nav.Provider></ToastProvider></MistRoot>));}
async function click(node:HTMLElement){await act(async()=>node.click());}
function choose(select:HTMLSelectElement,value:string){act(()=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));});}
function typeInto(input:HTMLInputElement|HTMLTextAreaElement,value:string){act(()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
const stock=(id:string,patch:Partial<FulfillmentStock>={}):FulfillmentStock=>({id,sourceKind:'purchase',purchaseId:'po',receiptId:'rc',orderId:'og',lineId:'lg',name:'主唛',unit:'个',quantity:100,available:100,location:'A-1',owner:'公司货权',warehouseId:'wh',createdAt:'2026-10-10T08:00:00Z',...patch});
const movement=(id:string,stockId:string,kind:FulfillmentStockMovement['kind'],quantity:number,patch:Partial<FulfillmentStockMovement>={}):FulfillmentStockMovement=>({id,stockId,kind,quantity,location:'嘉兴厂',person:'江南成衣',note:'供料',at:'2026-10-11T08:00:00Z',actor:'经办人',...patch});
beforeEach(()=>{store.loading=false;store.error='';session.denied=new Set();store.workspace=null;const s=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T10:00:00Z',actorName:'经办人'},'empty');
  s.orders.push({id:'og',code:'SO-G',type:'garment',customerId:'c',currency:'USD'} as any,{id:'of',code:'SO-F',type:'fabric',customerId:'c',currency:'USD'} as any);
  s.orderLines.push({id:'lg',orderId:'og',name:'风衣',style:'TR-1',img:'coat',qty:100,unit:'件',price:10,made:0,qc:0},{id:'lf',orderId:'of',name:'府绸',style:'F-1',img:'fabric',qty:500,unit:'米',price:3,made:0,qc:0});
  s.fulfillment.warehouses.push({id:'wh',code:'WH-1',name:'松江仓',address:'上海',active:true});
  store.state=s;store.run.mockReset();store.run.mockResolvedValue({result:{}});go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it('shows warehouse and owned on-loan quantities separately and prevents ordinary release of physical sample debt',()=>{
 const s=stock('loan-source',{owner:'公司',available:60,reservations:[{id:'sample-hold',orderId:'og',lineId:'lg',purpose:'商业内样借出',quantity:40,at:'2026-10-13T10:00:00Z',actor:'业务员',sampleLoan:{sampleId:'sample',loanId:'loan',unit:'个',sourceLocation:'A-1',returned:0,owned:true}}]});
 store.state!.fulfillment.stock.push(s);store.state!.fulfillment.purchases.push({id:'po',code:'PO-1',price:2,currency:'CNY',unit:'个'}as any);render(s.id);
 expect(host.textContent).toContain('借样在外');expect(host.textContent).toContain('40 个');expect(host.textContent).toContain('200 CNY');expect(host.textContent).toContain('按原借出归还');expect(queryByRole(host,'button',{name:'释放',exact:true})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});

it.each([false,true])('blocks inventory entry before the workspace is read (loading %s)',loading=>{
 store.state=null;store.loading=loading;render();
 expect(host.textContent).toContain(loading?'正在读取库存资料':'库存资料未读取');
 for(const name of['导出','仓库目录','新增仓库','其他入库'])expect((getByRole(host,'button',{name,exact:true}) as HTMLButtonElement).disabled).toBe(true);
 expect(host.textContent).not.toContain('还没有库存');expect(host.querySelector('.mist-pipeline')).toBeNull();
 expect(queryByRole(host,'tablist',{name:'库存业务板块'})).toBeNull();
});
it('keeps genuinely read empty inventory actionable',()=>{
 render();expect(host.textContent).toContain('还没有库存');expect(host.textContent).not.toContain('库存资料未读取');
 for(const name of['仓库目录','新增仓库','其他入库'])expect((getByRole(host,'button',{name,exact:true}) as HTMLButtonElement).disabled).toBe(false);
});
it('does not present an unread warehouse catalog as an empty editable collection',async()=>{
 const state=store.state!;render();await click(getByRole(host,'button',{name:'仓库目录',exact:true}));
 store.state=null;render();expect(host.textContent).toContain('库存资料未读取');expect(queryByRole(host,'button',{name:'新建',exact:true})).toBeNull();
 store.state=state;render();expect(host.textContent).toContain('仓库目录');expect(host.textContent).toContain('松江仓');expect(store.run).not.toHaveBeenCalled();
});
it('retains the requested batch when the inventory read recovers',()=>{
 const state=store.state!;state.fulfillment.stock.push(stock('recover',{name:'面料批次'}));store.state=null;render('recover');expect(host.textContent).toContain('库存资料未读取');
 store.state=state;render('recover');expect(host.textContent).toContain('面料批次');expect(host.textContent).not.toContain('库存资料未读取');expect(store.run).not.toHaveBeenCalled();
});

it('summarises each business group per unit without ever adding different units together',async()=>{
  store.state!.fulfillment.stock.push(stock('a',{available:400}),stock('b',{name:'里布',unit:'米',available:860,quantity:860}),stock('c',{name:'主唛补单',available:20}),stock('f',{orderId:'of',lineId:'lf',name:'府绸坯布',unit:'米',available:300,quantity:300}));
  render();
  const tabs=getByRole(host,'tablist',{name:'库存业务板块'}),garment=getByRole(tabs,'tab',{name:/成衣业务/}),fabric=getByRole(tabs,'tab',{name:/面料业务/});
  expect(garment.getAttribute('aria-selected')).toBe('true');
  expect(garment.textContent).toContain('3 个批次');
  expect(garment.textContent).toContain('860米');expect(garment.textContent).toContain('420个');expect(garment.textContent).not.toContain('1280');
  expect(getByRole(host,'table',{name:'库存批次列表'}).textContent).not.toContain('府绸坯布');
  await click(fabric);
  expect(fabric.getAttribute('aria-selected')).toBe('true');
  expect(fabric.textContent).toContain('300米');
  expect(getByRole(host,'table',{name:'库存批次列表'}).textContent).toContain('府绸坯布');
});

it('puts isolated returns first, filters by recorded state and keeps the exact quantity wording',async()=>{
  store.state!.fulfillment.stock.push(stock('ok',{name:'可用批次'}),stock('ret',{sourceKind:'claimReturn',purchaseId:undefined,receiptId:undefined,name:'退回大衣',unit:'件',quantity:2,available:0,onHand:2,locked:2,batchNumber:'RET-1'}),stock('gone',{name:'已出库批次',available:0}));
  store.state!.fulfillment.stockMovements.push(movement('m1','gone','issue',100));
  render();
  const table=getByRole(host,'table',{name:'库存批次列表'}),rows=getAllByRole(table,'row').slice(1);
  expect(rows[0].textContent).toContain('退回大衣');expect(rows[0].textContent).toContain('可用 0 / 现存 2 / 隔离 2 件');expect(rows[0].textContent).toContain('隔离中');
  expect(rows[2].textContent).toContain('已出库批次');expect(rows[2].textContent).toContain('已出库 100 个');
  await click(getByRole(host,'button',{name:/隔离待处置/}));
  expect(getByRole(host,'table',{name:'库存批次列表'}).textContent).not.toContain('可用批次');
  choose(getByRole(host,'combobox',{name:'仓库筛选'}) as HTMLSelectElement,'wh');
  expect(getByRole(host,'table',{name:'库存批次列表'}).textContent).toContain('退回大衣');
});

it('explains blocked movements and records a return against the original issue in a dialog over the ledger',async()=>{
  store.state!.fulfillment.stock.push(stock('gone',{available:0}));
  store.state!.fulfillment.stockMovements.push(movement('m1','gone','issue',100),movement('m2','gone','return',30,{issueId:'m1'}));
  render('gone');
  const detail=host.querySelector('[data-stock-detail="gone"]') as HTMLElement;
  expect(detail.textContent).toContain('已全部出库 · 70 个');
  expect((getByRole(detail,'button',{name:'登记出库'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('登记出库：当前没有可用数量');
  expect(detail.textContent).not.toContain('服务端');
  expect(getByRole(detail,'table',{name:'出库去向'}).textContent).toContain('70 个');
  await click(getByRole(detail,'button',{name:'按原出库退回'}));
  const dialog=getByRole(document.body,'dialog');
  expect(getByRole(host,'table',{name:'库存批次列表'})).toBeTruthy();
  choose(getByRole(dialog,'combobox',{name:'原出库'}) as HTMLSelectElement,'m1');
  typeInto(getByRole(dialog,'spinbutton',{name:'数量（个）'}) as HTMLInputElement,'20');
  typeInto(getByRole(dialog,'textbox',{name:'交接地点'}) as HTMLInputElement,'A-1');
  typeInto(getByRole(dialog,'textbox',{name:'接收 / 交付方'}) as HTMLInputElement,'仓库');
  typeInto(getByRole(dialog,'textbox',{name:'交接依据'}) as HTMLTextAreaElement,'工厂退回余料实点');
  await click(getByRole(dialog,'button',{name:'登记退回'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.inventory.move',payload:expect.objectContaining({id:'gone',kind:'return',quantity:20,issueId:'m1',note:'工厂退回余料实点'})});
});

it('distinguishes same-person same-quantity issues by their recorded handover evidence',async()=>{
  store.state!.fulfillment.stock.push(stock('gone',{available:0}));
  store.state!.fulfillment.stockMovements.push(movement('a','gone','issue',2,{note:'批次 A',at:'2026-10-11T08:00:00Z'}),movement('b','gone','issue',2,{note:'批次 B',at:'2026-10-11T08:01:00Z'}));
  render('gone');await click(getByRole(host,'button',{name:'按原出库退回'}));
  const select=getByRole(document.body,'combobox',{name:'原出库'}) as HTMLSelectElement;
  expect([...select.options].find(o=>o.value==='a')?.textContent).toContain('批次 A');
  expect([...select.options].find(o=>o.value==='b')?.textContent).toContain('批次 B');
});

it('links an existing stock issue to its exact shipment with a required evidence field',async()=>{
  store.state!.fulfillment.stock.push(stock('gone',{available:0}));
  store.state!.fulfillment.stockMovements.push(movement('m1','gone','issue',100));
  store.state!.productions.push({id:'p',sourcePurchaseId:'po',orderId:'og',lineId:'lg'} as any);
  store.state!.fulfillment.shipments.push({id:'s',code:'SHP-1',state:'departed',lines:[{orderId:'og',lineId:'lg',productionId:'p',quantity:100}]} as any);
  render('gone'); await click(getByRole(host,'button',{name:'关联出运'}));
  const dialog=getByRole(document.body,'dialog',{name:'关联出运'});
  expect((getByRole(dialog,'combobox',{name:'出运单'}) as HTMLSelectElement).value).toBe('s');
  typeInto(getByRole(dialog,'textbox',{name:'核对依据'}) as HTMLTextAreaElement,'对照原出库单和装箱单');
  await click(getByRole(dialog,'button',{name:'确认关联'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.inventory.shipment.link',payload:{issueId:'m1',shipmentId:'s',evidence:'对照原出库单和装箱单'}});
});

it('keeps isolated return batches out of generic issue and move actions',()=>{
  store.state!.fulfillment.stock.push(stock('ret',{sourceKind:'claimReturn',purchaseId:undefined,receiptId:undefined,name:'退回大衣',unit:'件',quantity:2,available:0,onHand:2,locked:2,batchNumber:'RET-1'}));
  store.state!.fulfillment.receivedRecords.push({id:'rr',returnReceiptId:'rt',goodsId:'g',stockId:'ret',source:{shipmentId:'x'} as any,quantity:2,unit:'件',warehouseId:'wh',batchNumber:'RET-1',location:'R-1',ownership:'Owned',ownershipDate:'2026-10-12',ownershipEvidence:'确认',receivedAt:'2026-10-12',basis:'实点',fileIds:[],at:'2026-10-12T08:00:00Z',actorId:'biz',actor:'经办人',inboundMovementId:'i',holdMovementId:'h'});
  render('ret');
  const detail=host.querySelector('[data-stock-detail="ret"]') as HTMLElement;
  expect(detail.textContent).toContain('退回隔离库存');
  expect(queryByRole(detail,'button',{name:'登记出库'})).toBeNull();
  expect(queryByRole(detail,'button',{name:'登记移位'})).toBeNull();
  expect(detail.textContent).toContain('隔离数量');
});

it('shows rejected warehouse material as isolated and warns before return',async()=>{
  const f=materialDeliveryFixture(20),id=f.issue(20);
  f.run({type:'fulfillment.materials.confirm',payload:{kind:'issue',id,acceptedQuantity:16,rejectedQuantity:4,expectedReceivingRevision:0,evidence:'Counted'}},'garment');
  store.state=f.state;render(store.state.fulfillment.stock[0].id);
  await click(getByRole(host,'button',{name:'按原出库退回'}));
  expect(getByRole(document.body,'dialog').textContent).toContain('拒收料优先退回并隔离');
  await click(getByRole(document.body,'button',{name:'取消'}));
  f.run({type:'fulfillment.inventory.move',payload:{id:f.state.fulfillment.stock[0].id,kind:'return',issueId:id,quantity:4,location:'A-01',person:'factory',note:'Rejected'}});
  store.state=f.state;render(store.state.fulfillment.stock[0].id);
  const detail=host.querySelector('[data-stock-detail]') as HTMLElement;
  expect(detail.textContent).toContain('隔离待处置 4 米');expect(detail.textContent).toContain('隔离 4米');
  expect((getByRole(detail,'button',{name:'登记出库'}) as HTMLButtonElement).disabled).toBe(true);
});

it('starts inspection for the exact isolated return and requires its passing report for release',async()=>{
  const f=materialDeliveryFixture(20),id=f.issue(20);
  f.run({type:'fulfillment.materials.confirm',payload:{kind:'issue',id,acceptedQuantity:16,rejectedQuantity:4,expectedReceivingRevision:0,evidence:'Counted'}},'garment');
  const ret=f.run({type:'fulfillment.inventory.move',payload:{id:f.state.fulfillment.stock[0].id,kind:'return',issueId:id,quantity:4,location:'Hold A',person:'factory',note:'Rejected'}}).id!;
  store.state=f.state;render(store.state.fulfillment.stock[0].id);
  await click(getByRole(host,'button',{name:'送复检'}));
  const dialog=getByRole(document.body,'dialog',{name:'隔离料送复检'});await click(getByRole(dialog,'button',{name:'发起复检'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.inventory.quarantine.request',payload:{returnId:ret,due:expect.any(String)}});
  expect(queryByRole(host,'button',{name:'恢复可用'})).toBeNull();
});

it('shows failed quarantine disposal choices and records their evidence on the exact return',async()=>{
  const f=materialDeliveryFixture(20); f.context.members!.push({id:'qc',name:'QC',active:true,groups:[]});const id=f.issue(20);
  f.run({type:'fulfillment.materials.confirm',payload:{kind:'issue',id,acceptedQuantity:16,rejectedQuantity:4,expectedReceivingRevision:0,evidence:'Counted'}},'garment');
  const ret=f.run({type:'fulfillment.inventory.move',payload:{id:f.state.fulfillment.stock[0].id,kind:'return',issueId:id,quantity:4,location:'Hold A',person:'factory',note:'Rejected'}}).id!;
  const task=f.run({type:'fulfillment.inventory.quarantine.request',payload:{returnId:ret,due:'2026-10-24'}}).id!;
  f.run({type:'fulfillment.qc.claim',payload:{id:task,domain:'fabric'}},'qc');
  f.run({type:'fulfillment.qc.report',payload:{id:task,domain:'fabric',result:'reject',report:'FAIL-1',opinion:'Defect',location:'Hold A',reviewedAt:f.context.now,measurements:[],fileIds:[]}},'qc');
  store.state=f.state;render(f.state.fulfillment.stock[0].id);
  expect(getByRole(host,'button',{name:'报废'})).toBeTruthy();await click(getByRole(host,'button',{name:'退供应商'}));
  const dialog=getByRole(document.body,'dialog',{name:'登记退供应商'});typeInto(getByRole(dialog,'textbox',{name:'供应商接收依据'}) as HTMLTextAreaElement,'模拟供应商确认收回');await click(getByRole(dialog,'checkbox',{name:'退回后不可撤销'}));await click(getByRole(dialog,'button',{name:'确认登记'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.inventory.quarantine.dispose',payload:{returnId:ret,decision:'supplierReturn',evidence:'模拟供应商确认收回'}});
});

it('lets the owner choose recovery with the scrap reference amount prefilled and editable, or no recovery',async()=>{
  const f=materialDeliveryFixture(20); f.context.members!.push({id:'qc',name:'QC',active:true,groups:[]});const id=f.issue(20);
  f.run({type:'fulfillment.materials.confirm',payload:{kind:'issue',id,acceptedQuantity:16,rejectedQuantity:4,expectedReceivingRevision:0,evidence:'Counted'}},'garment');
  const ret=f.run({type:'fulfillment.inventory.move',payload:{id:f.state.fulfillment.stock[0].id,kind:'return',issueId:id,quantity:4,location:'Hold A',person:'factory',note:'Rejected'}}).id!;
  const task=f.run({type:'fulfillment.inventory.quarantine.request',payload:{returnId:ret,due:'2026-10-24'}}).id!;
  f.run({type:'fulfillment.qc.claim',payload:{id:task,domain:'fabric'}},'qc');
  f.run({type:'fulfillment.qc.report',payload:{id:task,domain:'fabric',result:'reject',report:'FAIL-1',opinion:'Defect',location:'Hold A',reviewedAt:f.context.now,measurements:[],fileIds:[]}},'qc');
  f.run({type:'fulfillment.inventory.quarantine.dispose',payload:{returnId:ret,decision:'scrap',evidence:'Scrapped'}});
  const purchase=f.state.fulfillment.purchases.find(p=>p.id===f.state.fulfillment.stock[0].purchaseId)!,reference=Math.round(4*purchase.price*100)/100;
  store.state=f.state;render(f.state.fulfillment.stock[0].id);
  await click(getByRole(host,'button',{name:'追偿决定'}));
  let dialog=getByRole(document.body,'dialog',{name:'追偿决定'});
  const amount=getByRole(dialog,'spinbutton',{name:new RegExp('追偿金额')}) as HTMLInputElement;expect(Number(amount.value)).toBe(reference);
  typeInto(amount,'12.5');typeInto(getByRole(dialog,'textbox',{name:'决定依据'}) as HTMLTextAreaElement,'按横档疵点向供应商追偿');await click(getByRole(dialog,'button',{name:'确认决定'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.inventory.quarantine.recovery',payload:{returnId:ret,amount:12.5,reason:'按横档疵点向供应商追偿'}});
  store.run.mockClear();await click(getByRole(host,'button',{name:'追偿决定'}));dialog=getByRole(document.body,'dialog',{name:'追偿决定'});
  const choice=getByRole(dialog,'combobox',{name:'决定'}) as HTMLSelectElement;act(()=>{choice.value='noRecovery';choice.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(queryByRole(dialog,'spinbutton',{name:new RegExp('追偿金额')})).toBeNull();
  typeInto(getByRole(dialog,'textbox',{name:'决定依据'}) as HTMLTextAreaElement,'小批量疵点，供应商已补货');await click(getByRole(dialog,'button',{name:'确认决定'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.inventory.quarantine.noRecovery',payload:{returnId:ret,evidence:'小批量疵点，供应商已补货'}});
});

it('allows an evidence-based correction of a departed link while displaying the original record',async()=>{
  store.state!.fulfillment.stock.push(stock('gone',{available:0}));
  store.state!.fulfillment.stockMovements.push(movement('m1','gone','issue',100,{shipmentLink:{shipmentId:'s',productionId:'p',evidence:'原依据',actor:'经办人',at:'2026-10-12'}}));
  store.state!.productions.push({id:'p',sourcePurchaseId:'po',orderId:'og',lineId:'lg'} as any);
  store.state!.fulfillment.shipments.push({id:'s',code:'SHP-1',state:'departed',lines:[{orderId:'og',lineId:'lg',productionId:'p',quantity:100}]} as any);
  render('gone');await click(getByRole(host,'button',{name:'更正'}));const dialog=getByRole(document.body,'dialog',{name:'更正已离港关联'});
  expect(dialog.textContent).toContain('暂未确认时保留待核对');
  typeInto(getByRole(dialog,'textbox',{name:'更正原因'}) as HTMLTextAreaElement,'补充核对信息');typeInto(getByRole(dialog,'textbox',{name:'核对依据'}) as HTMLTextAreaElement,'复核交接单');await click(getByRole(dialog,'button',{name:'确认更正'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.inventory.shipment.correct',payload:{issueId:'m1',shipmentId:'s',reason:'补充核对信息',evidence:'复核交接单'}});
});

it('distinguishes supplier returns from receiving rejection in the inventory timeline',()=>{
  store.state!.fulfillment.stock.push(stock('a',{available:0}));
  store.state!.fulfillment.stockMovements.push(movement('out','a','reject',2,{quarantineReturnId:'ret',note:'供应商已签收'}));
  render('a');expect(host.textContent).toContain('退供应商 2个');expect(host.textContent).not.toContain('转为拒收 2个');
});

it('stays readable without inventory authority and says why movements are unavailable',()=>{
  session.denied.add('inventory:write');
  store.state!.fulfillment.stock.push(stock('a'));
  render('a');
  expect(host.textContent).not.toContain('你的账号没有库存写权限');
  expect(queryByRole(host,'button',{name:'新增仓库'})).toBeNull();
  const detail=host.querySelector('[data-stock-detail="a"]') as HTMLElement;
  expect((getByRole(detail,'button',{name:'登记出库'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('登记出库：需要库存写权限');
  expect(store.run).not.toHaveBeenCalled();
});

it('binds a material issue to the existing processing branch instead of a free-text destination',async()=>{
  const f=materialDeliveryFixture();store.state=f.state;store.state.memberGroups!.push({userId:'biz',name:'Business',groups:['fabric'],updatedAt:'',updatedBy:'owner'});
  const stock=store.state.fulfillment.stock[0];render(stock.id);await click(getByRole(host,'button',{name:'登记出库',exact:true}));
  const dialog=getByRole(document.body,'dialog',{name:'登记发料'});expect((getByRole(dialog,'combobox',{name:'接收加工单'}) as HTMLSelectElement).value).toBe(f.productionId);
  typeInto(getByRole(dialog,'textbox',{name:'交接地点'}) as HTMLInputElement,'Factory');typeInto(getByRole(dialog,'textbox',{name:'交接联系人'}) as HTMLInputElement,'Factory receiver');typeInto(getByRole(dialog,'textbox',{name:'交接依据'}) as HTMLTextAreaElement,'Delivery note');
  await click(getByRole(dialog,'button',{name:'登记发料',exact:true}));expect(dialog.textContent).toContain('请勾选确认');expect(store.run).not.toHaveBeenCalled();
  await click(getByRole(dialog,'checkbox',{name:'出库后不能撤销，只能按原出库退回'}));await click(getByRole(dialog,'button',{name:'登记发料',exact:true}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.materials.issue',payload:expect.objectContaining({id:stock.id,targetProductionId:f.productionId,quantity:100.3})}));
});
it('uses the minimal authorized destination hint when the other team order is hidden',async()=>{
 const f=materialDeliveryFixture(20),scope={userIds:['owner'],teamIds:[]},stock=f.state.fulfillment.stock[0];
 store.workspace={materialIssueTargets:scopedMaterialIssueTargets(f.state,scope)};store.state=applyDataScope(f.state,scope,'owner');
 expect(store.state.orders.some(o=>o.id===f.target.orderId)).toBe(false);
 render(stock.id);await click(getByRole(host,'button',{name:'登记出库',exact:true}));
 const dialog=getByRole(document.body,'dialog',{name:'登记发料'});expect((getByRole(dialog,'combobox',{name:'接收加工单'}) as HTMLSelectElement).value).toBe(f.productionId);
});
it('lets a garment-line account handle internal fabric stock (P4: no line restriction)',()=>{
  const f=materialDeliveryFixture();store.state=f.state;store.state.memberGroups!.push({userId:'biz',name:'Business',groups:['garment'],updatedAt:'',updatedBy:'owner'});render(store.state.fulfillment.stock[0].id);
  expect((getByRole(host,'button',{name:'登记出库',exact:true}) as HTMLButtonElement).disabled).toBe(false);
});
it('shows dye lot, rolls, reservation and transit, and sends reserve, transfer and count commands',async()=>{
  store.state!.fulfillment.warehouses.push({id:'wh2',code:'WH-2',name:'宁波仓',address:'宁波',active:true});
  store.state!.fulfillment.stock.push(stock('r',{orderId:'of',lineId:'lf',name:'府绸',unit:'米',available:300,quantity:300,dyeLot:'D-7',rolls:[{roll:'R1',quantity:180,weightKg:21},{roll:'R2',quantity:120}],reservations:[{id:'res',orderId:'of',lineId:'lf',purpose:'SO-F 大货',quantity:100,at:'2026-10-11T08:00:00Z',actor:'经办人'}]}));
  store.state!.fulfillment.stockTransfers=[{id:'tr',code:'TR-2026-00001',stockId:'r',fromLocation:'A-1',toWarehouseId:'wh2',toLocation:'N-1',quantity:50,carrier:'车队',note:'调仓',state:'inTransit',sentAt:'2026-10-12T08:00:00Z',sentBy:'经办人'}];
  render('r');
  expect(host.textContent).toContain('缸号 D-7');expect(host.textContent).toContain('码单 · 2 卷');expect(host.textContent).toContain('已预留 100');expect(host.textContent).toContain('在途 50');
  await click(getByRole(host,'button',{name:'预留'}));
  let dialog=getByRole(document.body,'dialog',{name:'预留库存'});choose(getByRole(dialog,'combobox',{name:'预留给订单条目'}) as HTMLSelectElement,'lf');typeInto(getByRole(dialog,'textbox',{name:'用途 / 单号'}) as HTMLInputElement,'打样');
  expect((getByRole(dialog,'spinbutton',{name:'数量（米）'}) as HTMLInputElement).value).toBe('200');
  await click(getByRole(dialog,'button',{name:'确认预留'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.stock.reserve',payload:{stockId:'r',orderId:'of',lineId:'lf',quantity:200,purpose:'打样'}});
  await click(getByRole(host,'button',{name:'仓库调拨'}));
  dialog=getByRole(document.body,'dialog',{name:'仓库调拨'});expect((getByRole(dialog,'combobox',{name:'调入仓库'}) as HTMLSelectElement).value).toBe('wh2');
  typeInto(getByRole(dialog,'textbox',{name:'调入库位'}) as HTMLInputElement,'N-2');typeInto(getByRole(dialog,'textbox',{name:'承运 / 经手'}) as HTMLInputElement,'车队');typeInto(getByRole(dialog,'textbox',{name:'调拨依据'}) as HTMLTextAreaElement,'宁波出货');
  await click(getByRole(dialog,'button',{name:'登记调出'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.stock.transfer',payload:{stockId:'r',quantity:200,toWarehouseId:'wh2',toLocation:'N-2',carrier:'车队',note:'宁波出货'}});
  await click(getByRole(host,'button',{name:'到仓'}));
  dialog=getByRole(document.body,'dialog',{name:'调拨到仓'});typeInto(getByRole(dialog,'textbox',{name:'点收依据'}) as HTMLTextAreaElement,'点收无误');await click(getByRole(dialog,'button',{name:'确认到仓'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.stock.transfer.receive',payload:{id:'tr',note:'点收无误'}});
  await click(getByRole(host,'button',{name:'盘点'}));
  dialog=getByRole(document.body,'dialog',{name:'库存盘点'});typeInto(getByRole(dialog,'spinbutton',{name:/A-1 实盘/}) as HTMLInputElement,'297.5');typeInto(getByRole(dialog,'textbox',{name:'盘点说明'}) as HTMLTextAreaElement,'月末盘点');
  await click(getByRole(dialog,'button',{name:'提交盘点'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.stock.count',payload:{lines:[{stockId:'r',location:'A-1',counted:297.5}],note:'月末盘点'}});
});
it('records other receipts with source, evidence and packing list',async()=>{
  render();await click(getByRole(host,'button',{name:'其他入库'}));
  const form=document.body;
  choose(getByRole(form,'combobox',{name:'来源类型'}) as HTMLSelectElement,'customer');choose(getByRole(form,'combobox',{name:'订单条目'}) as HTMLSelectElement,'lf');
  typeInto(getByRole(form,'textbox',{name:'来源单位 / 单号'}) as HTMLInputElement,'客户来料 DN-88');typeInto(getByRole(form,'textbox',{name:'入库依据'}) as HTMLTextAreaElement,'送货单');
  expect(form.textContent).toContain('其他入库');
});
it('identifies a leftover receipt by its recorded source in the detail heading',()=>{
  store.state!.fulfillment.stock.push(stock('leftover',{sourceKind:'other',purchaseId:undefined,receiptId:undefined,orderId:'of',lineId:'lf',name:'府绸余料',otherReceipt:{reason:'leftover',source:'工厂退料 DN-89',evidence:'原供料 DN-88'}}));
  render('leftover');const detail=host.querySelector('[data-stock-detail="leftover"]') as HTMLElement;
  expect(detail.querySelector('.mist-mono')?.textContent).toBe('工厂退料 DN-89');expect(detail.textContent).not.toContain('来源采购不可用');
});

async function editWarehouseSource(){
 store.state!.fulfillment.warehouses[0].custodian='company';
 store.workspace={id:'workspace',revision:7};render();await click(getByRole(host,'button',{name:'仓库目录',exact:true}));
 const row=getAllByRole(host,'row').find(row=>row.textContent?.includes('松江仓'))!;expect(row).toBeTruthy();await click(row);await click(getByRole(host,'button',{name:'编辑',exact:true}));
 const address=getByRole(host,'textbox',{name:'仓库地址'}) as HTMLInputElement;typeInto(address,'上海松江备料区');
 return{address,save:async()=>{let next:HTMLElement|null;for(let i=0;i<8&&(next=queryByRole(host,'button',{name:'下一步',exact:true}));i++)await click(next);await click(getByRole(host,'button',{name:'确认保存',exact:true}));}};
}
it('preserves a warehouse address draft and refuses an updated warehouse source',async()=>{
 const{address,save}=await editWarehouseSource();store.state=structuredClone(store.state);store.state!.fulfillment.warehouses[0].name='松江周转仓';store.workspace={id:'workspace',revision:8};render();await save();
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('仓库资料已更新，请重新打开后核对');expect(host.textContent).toContain('上海松江备料区');
});
it('rechecks the warehouse custodian before saving an older form',async()=>{
 const{save}=await editWarehouseSource();store.state=structuredClone(store.state);Object.assign(store.state!.fulfillment.warehouses[0],{custodian:'supplier',supplierId:'supplier'});store.workspace={id:'workspace',revision:8};render();await save();
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('仓库资料已更新，请重新打开后核对');
});
it('allows unrelated workspace updates while binding a warehouse save to the checked revision',async()=>{
 const{save}=await editWarehouseSource();store.state=structuredClone(store.state);store.workspace={id:'workspace',revision:8};render();await save();
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.claimInventory.warehouse.save',payload:expect.objectContaining({id:'wh',name:'松江仓',address:'上海松江备料区'})}),{expectedRevision:8});
});

async function openCountSource(){
 store.workspace={id:'workspace',revision:7};store.state!.fulfillment.stock.push(stock('count-race',{quantity:12,available:12}));render('count-race');await click(getByRole(host,'button',{name:'盘点',exact:true}));
 const d=getByRole(document.body,'dialog',{name:'库存盘点',exact:true});const note=getByRole(d,'textbox',{name:'盘点说明'}) as HTMLTextAreaElement;typeInto(note,'本次按当前库位与实物点数，原记录保留。');
 return{d,note,submit:()=>click(getByRole(d,'button',{name:'提交盘点',exact:true}))};
}
it('refuses a stock count when the recorded balance changes after opening it',async()=>{
 const{d,submit}=await openCountSource();store.state=structuredClone(store.state);store.state!.fulfillment.stock[0].available=10;store.workspace={id:'workspace',revision:8};render('count-race');await submit();
 expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('库存已更新，请重新打开后复点');expect((getByRole(d,'textbox',{name:'盘点说明'})as HTMLTextAreaElement).value).toContain('原记录保留');
});
it('rechecks counted positions even when the total stock balance is unchanged',async()=>{
 const{d,submit}=await openCountSource();store.state=structuredClone(store.state);store.state!.fulfillment.stock[0].positions=[{location:'A-01',available:11},{location:'B-01',available:1}];store.workspace={id:'workspace',revision:8};render('count-race');await submit();
 expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('库存已更新，请重新打开后复点');
});
it('binds an unchanged stock count to the checked revision after an unrelated update',async()=>{
 const{submit}=await openCountSource();store.state=structuredClone(store.state);store.workspace={id:'workspace',revision:8};render('count-race');await submit();
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.stock.count'}),{expectedRevision:8});
});
it('ages an actual purchase receipt from its physical receipt date rather than its later registration time',()=>{
 const now=vi.spyOn(clock,'businessNow').mockReturnValue(new Date('2026-11-18T04:00:00Z'));
 try{store.state!.fulfillment.receipts.push({id:'rc-age',purchaseId:'po',date:'2026-11-10'} as any);store.state!.fulfillment.stock.push(stock('age',{receiptId:'rc-age',createdAt:'2026-11-13T12:00:00Z'}));render('age');expect(host.textContent).toContain('2026-11-10 · 8 天');}finally{now.mockRestore();}
});
it('refuses an older count form when another count is awaiting approval for that stock',async()=>{
 const{d,submit}=await openCountSource();store.state=structuredClone(store.state);(store.state!.fulfillment.stockCounts??=[]).push({id:'other-count',state:'pending',lines:[{stockId:'count-race',location:'A-1',book:12,counted:11,difference:-1}]} as any);store.workspace={id:'workspace',revision:8};render('count-race');await submit();
 expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('库存已更新，请重新打开后复点');
});
it('uses the Shanghai registration day consistently for receipts without a separate receipt date',()=>{
 const now=vi.spyOn(clock,'businessNow').mockReturnValue(new Date('2026-11-18T04:00:00Z'));
 try{store.state!.fulfillment.stock.push(stock('late',{sourceKind:'other',purchaseId:undefined,receiptId:undefined,createdAt:'2026-11-13T22:56:00Z',otherReceipt:{reason:'other',source:'DN-13',evidence:'点收'}}));render('late');expect(host.textContent).toContain('2026-11-14 · 4 天');}finally{now.mockRestore();}
});
it('shows the physical return receipt day and age independently of its audit timestamp',()=>{
 const now=vi.spyOn(clock,'businessNow').mockReturnValue(new Date('2026-11-18T04:00:00Z'));
 try{store.state!.fulfillment.stock.push(stock('returned-age',{sourceKind:'claimReturn',purchaseId:undefined,receiptId:undefined,available:0,onHand:2,locked:2,createdAt:'2026-11-18T04:00:00Z',goodsId:'g',claimId:'cl',returnReceiptId:'rt'}));store.state!.fulfillment.receivedRecords.push({id:'rr-age',stockId:'returned-age',receivedAt:'2026-11-17',fileIds:[],quantity:2,unit:'个',source:{shipmentId:'sh'}} as any);render('returned-age');expect(host.textContent).toContain('2026-11-17 · 1 天');}finally{now.mockRestore();}
});
it('keeps the stock action above the responsive detail drawer until it closes',async()=>{
 const previous=window.matchMedia,listeners=new Set<()=>void>(),media={matches:false,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)};
 Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:()=>media});
 try{const{d,note}=await openCountSource();store.state=structuredClone(store.state);store.state!.fulfillment.stock[0].available=10;store.workspace={id:'workspace',revision:8};render('count-race');await click(getByRole(d,'button',{name:'提交盘点',exact:true}));expect(d.textContent).toContain('库存已更新');act(()=>{media.matches=true;listeners.forEach(fn=>fn());});expect(queryByRole(document.body,'dialog',{name:'库存盘点',exact:true})).toBe(d);expect(queryByRole(document.body,'dialog',{name:'主唛',exact:true})).toBeNull();expect(note.value).toContain('原记录保留');await click(getByRole(d,'button',{name:'取消',exact:true}));await click(getByRole(document.body,'button',{name:'放弃更改离开',exact:true}));expect(queryByRole(document.body,'dialog',{name:'主唛',exact:true})).not.toBeNull();expect(store.run).not.toHaveBeenCalled();}finally{Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:previous});}
});
it('returns focus to the equivalent stock action after a mobile editor closes on desktop',async()=>{
 const previous=window.matchMedia,listeners=new Set<()=>void>(),media={matches:true,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)};Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:()=>media});
 try{store.state!.fulfillment.stock.push(stock('focus-count'));render('focus-count');const opener=getByRole(document.body,'button',{name:'盘点',exact:true});act(()=>opener.focus());await click(opener);const d=getByRole(document.body,'dialog',{name:'库存盘点',exact:true});act(()=>{media.matches=false;listeners.forEach(fn=>fn());});await click(getByRole(d,'button',{name:'取消',exact:true}));await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));});expect(document.activeElement).toBe(getByRole(host,'button',{name:'盘点',exact:true}));expect(store.run).not.toHaveBeenCalled();}finally{Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:previous});}
});
it('exposes Wave 11 inventory AI guide anchors, single primary action, and danger scrap actions',()=>{
 store.state!.fulfillment.stock.push(stock('w11-lot'));
 render();
 const otherBtn=host.querySelector<HTMLButtonElement>('[data-ai-guide="inventory.receive-other"]')!;
 expect(otherBtn).toBeTruthy();
 expect(otherBtn.getAttribute('data-variant')).toBe('primary');
 expect(host.querySelector('[data-ai-guide="inventory.search"]')).toBeTruthy();
 render('w11-lot');
 expect(host.querySelector<HTMLButtonElement>('[data-ai-guide="inventory.receive-other"]')?.getAttribute('data-variant')).toBeNull();
 expect(host.querySelector<HTMLButtonElement>('[data-ai-guide="inventory.issue"]')?.getAttribute('data-variant')).toBe('primary');
 expect(host.querySelector('[data-ai-guide="inventory.transfer"]')).toBeTruthy();
 expect(host.querySelector('[data-ai-guide="inventory.count"]')).toBeTruthy();
 // Return scrap uses danger variant instead of primary (immutable state snapshot)
 const next=structuredClone(store.state!);
 next.platform.claims.push({id:'cl-scrap',code:'CL-SCRAP',state:'Open',dispositions:[{id:'disp-s',kind:'Scrap'}]} as any);
 next.platform.claimGoods.push({id:'cg-scrap',claimId:'cl-scrap',dispositionId:'disp-s',destination:'Scrap'} as any);
 next.fulfillment.stock.push(stock('w11-scrap',{sourceKind:'claimReturn',purchaseId:undefined,receiptId:undefined,available:0,onHand:3,locked:3,goodsId:'cg-scrap',claimId:'cl-scrap',returnReceiptId:'rt-s'}));
 next.fulfillment.receivedRecords.push({id:'rr-s',stockId:'w11-scrap',goodsId:'cg-scrap',receivedAt:'2026-11-17',fileIds:[],quantity:3,unit:'个',source:{shipmentId:'sh'}} as any);
 store.state=next;
 render('w11-scrap');
 expect(getByRole(host,'button',{name:'登记本批报废',exact:true}).getAttribute('data-variant')).toBe('danger');
});

it('dynamically excludes the selected source position warehouse so split B-warehouse stock can transfer back to original warehouse A', async () => {
  store.state!.fulfillment.warehouses.push({ id: 'wh-b', code: 'WH-2', name: '昆山仓', address: '昆山', active: true, createdAt: '2026-10-10T08:00:00Z', updatedAt: '2026-10-10T08:00:00Z' });
  store.state!.fulfillment.stock.push(stock('split-lot', {
    warehouseId: 'wh',
    available: 100,
    location: '多个位置',
    positions: [
      { location: 'A-1', available: 60 },
      { location: '昆山仓 · B-1', available: 40 },
    ],
  }));
  render('split-lot');
  await click(getByRole(host, 'button', { name: '仓库调拨', exact: true }));
  const dialog = getByRole(document.body, 'dialog', { name: '仓库调拨', exact: true });
  const sourceSelect = getByRole(dialog, 'combobox', { name: '调出位置' }) as HTMLSelectElement;
  const targetSelect = getByRole(dialog, 'combobox', { name: '调入仓库' }) as HTMLSelectElement;

  // 选中 A 仓位置时，排除原仓 wh，仅允许调入 wh-b
  choose(sourceSelect, 'A-1');
  expect([...targetSelect.options].map(o => o.value)).toEqual(['', 'wh-b']);

  // 切换为 B 仓分仓位置「昆山仓 · B-1」时，动态排除 wh-b，允许调回原 A 仓（wh）
  choose(sourceSelect, '昆山仓 · B-1');
  expect([...targetSelect.options].map(o => o.value)).toEqual(['', 'wh']);
  expect(targetSelect.value).toBe('wh');

  typeInto(getByRole(dialog, 'spinbutton', { name: '数量（个）' }) as HTMLInputElement, '20');
  typeInto(getByRole(dialog, 'textbox', { name: '调入库位' }) as HTMLInputElement, 'A-1');
  typeInto(getByRole(dialog, 'textbox', { name: '承运 / 经手' }) as HTMLInputElement, '专车司机');
  typeInto(getByRole(dialog, 'textbox', { name: '调拨依据' }) as HTMLTextAreaElement, '分批调回原仓汇总发货');
  await click(getByRole(dialog, 'button', { name: '登记调出', exact: true }));
  expect(store.run).toHaveBeenCalledWith({
    type: 'fulfillment.stock.transfer',
    payload: {
      stockId: 'split-lot',
      quantity: 20,
      sourceLocation: '昆山仓 · B-1',
      toWarehouseId: 'wh',
      toLocation: 'A-1',
      carrier: '专车司机',
      note: '分批调回原仓汇总发货',
    },
  });
});

it('W25: pre-indexes qcTasks/movements/transfers for search, metrics and pipeline counts and refreshes on language switch', async () => {
  const s = store.state!;
  s.fulfillment.stock.push(
    stock('iqc-lot', { name: '待检纽扣', available: 0, locked: 50 }),
    stock('avail-lot', { name: '现货拉链', available: 80, quantity: 100 }),
  );
  s.fulfillment.qcTasks.push({ id: 'qc-1', kind: 'incoming', incoming: { stockId: 'iqc-lot' } } as any);
  s.fulfillment.stockMovements.push(
    movement('iss-1', 'avail-lot', 'issue', 20),
    movement('ret-1', 'avail-lot', 'return', 5, { issueId: 'iss-1' }),
  );
  s.fulfillment.stockTransfers = [{ id: 'trf-1', code: 'TRF-1', stockId: 'avail-lot', fromLocation: 'A-1', toWarehouseId: 'wh', toLocation: 'B-1', quantity: 12, carrier: '顺丰', note: '调拨', state: 'inTransit', sentAt: '2026-10-12T00:00:00Z', sentBy: '仓管' }];
  try {
    setInterfaceLanguage('zh-CN');
    render();
    expect(host.textContent).toContain('库存与仓储');
    expect(host.textContent).toContain('待检');
    expect(host.textContent).toContain('已出库 15 个');
    expect(host.textContent).toContain('在途 12 个');
    const search = getByRole(host, 'textbox', { name: /搜索名称/ }) as HTMLInputElement;
    typeInto(search, '现货拉链');
    expect(getByRole(host, 'table', { name: '库存批次列表' }).textContent).toContain('现货拉链');
    expect(getByRole(host, 'table', { name: '库存批次列表' }).textContent).not.toContain('待检纽扣');

    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    expect(host.textContent).not.toContain('库存与仓储');

    await act(async () => {
      setInterfaceLanguage('zh-CN');
    });
    expect(host.textContent).toContain('库存与仓储');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W31 (W30-V1): translates list quantity units, movement timeline labels/units, and keeps English search placeholder concise', async () => {
  const s = store.state!;
  s.fulfillment.stock.push(
    stock('w31-trim', { name: 'Horn Button', unit: '粒', quantity: 6600, available: 6600, location: 'A-2', owner: 'Company' }),
    stock('w31-fab', { orderId: 'of', lineId: 'lf', name: 'Poplin Fabric', unit: '米', quantity: 2380, available: 2380, location: 'B-1', owner: 'Company' }),
  );
  s.fulfillment.stockMovements.push(
    movement('mv-rec', 'w31-trim', 'receive', 6600, { location: 'A-2', note: 'PO-101', actor: 'Alice' }),
    movement('mv-adj', 'w31-trim', 'adjust', 5, { location: 'A-2', note: 'Count fix', actor: 'Alice', quarantinedQuantity: 2, onHandBefore: 6600, onHandAfter: 6605, lockedBefore: 0, lockedAfter: 2 }),
  );
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render('w31-trim');

    const table = getByRole(host, 'table', { name: 'Inventory batch list' });
    expect(table.textContent).toContain('Available 6600 / Total received 6600 pcs');
    expect(table.textContent).not.toContain('6600 粒');

    const search = host.querySelector('.mist-search input') as HTMLInputElement;
    expect(search.placeholder).toBe('Search name, batch, location, PO, or return');
    expect(search.placeholder.length).toBeLessThanOrEqual(45);

    const detail = host.querySelector('[data-stock-detail="w31-trim"]') as HTMLElement;
    const timeline = detail.querySelector('.mist-timeline') as HTMLElement;
    expect(timeline.textContent).toContain('Received 6600 pcs');
    expect(timeline.textContent).toContain('Count adjustment +5 pcs');
    expect(timeline.textContent).toContain('Quarantined 2 pcs');
    expect(timeline.textContent).toContain('On hand 6600→6605 / Quarantined 0→2');
    expect(/[\u4e00-\u9fff]/.test(timeline.textContent || '')).toBe(false);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W45-B: allows aftersales:approve without finance read permissions to revoke an unreviewed quarantine recovery decision', async () => {
  const f = materialDeliveryFixture(20);
  f.context.members!.push({ id: 'qc', name: 'QC', active: true, groups: [] });
  const id = f.issue(20);
  f.run({ type: 'fulfillment.materials.confirm', payload: { kind: 'issue', id, acceptedQuantity: 16, rejectedQuantity: 4, expectedReceivingRevision: 0, evidence: 'Counted' } }, 'garment');
  const ret = f.run({ type: 'fulfillment.inventory.move', payload: { id: f.state.fulfillment.stock[0].id, kind: 'return', issueId: id, quantity: 4, location: 'Hold A', person: 'factory', note: 'Rejected' } }).id!;
  const task = f.run({ type: 'fulfillment.inventory.quarantine.request', payload: { returnId: ret, due: '2026-10-24' } }).id!;
  f.run({ type: 'fulfillment.qc.claim', payload: { id: task, domain: 'fabric' } }, 'qc');
  f.run({ type: 'fulfillment.qc.report', payload: { id: task, domain: 'fabric', result: 'reject', report: 'FAIL-1', opinion: 'Defect', location: 'Hold A', reviewedAt: f.context.now, measurements: [], fileIds: [] } }, 'qc');
  f.run({ type: 'fulfillment.inventory.quarantine.dispose', payload: { returnId: ret, decision: 'scrap', evidence: 'Scrapped' } });
  f.run({ type: 'fulfillment.inventory.quarantine.recovery', payload: { returnId: ret, amount: 12.5, reason: '瑕疵追偿' } });

  // Only inventory:read + aftersales:approve (no invoices:read / vouchers:read / inventory:write)
  session.denied.add('invoices:read');
  session.denied.add('vouchers:read');
  session.denied.add('inventory:write');
  store.state = f.state;
  render(f.state.fulfillment.stock[0].id);

  const revokeBtn = getByRole(host, 'button', { name: '撤回决定' });
  expect(revokeBtn).toBeTruthy();
  await click(revokeBtn);
  const dialog = getByRole(document.body, 'dialog', { name: '撤回追偿决定' });
  typeInto(getByRole(dialog, 'textbox', { name: '撤回原因' }) as HTMLTextAreaElement, '金额核对有误');
  await click(getByRole(dialog, 'button', { name: '确认撤回' }));
  expect(store.run).toHaveBeenCalledWith({
    type: 'fulfillment.inventory.quarantine.recovery.revoke',
    payload: { returnId: ret, reason: '金额核对有误' },
  });

  // Once finance has reviewed, revoke button must be hidden
  const mv = f.state.fulfillment.stockMovements.find(m => m.id === ret)!;
  mv.quarantineDisposition!.financeReviews = [{ id: 'fr-1', at: f.context.now, actorId: 'fin', actor: '财务', note: '已核对' } as any];
  render(f.state.fulfillment.stock[0].id);
  expect(queryByRole(host, 'button', { name: '撤回决定' })).toBeNull();

  // Without aftersales:approve (even with finance permissions), revoke button must be hidden
  mv.quarantineDisposition!.financeReviews = [];
  session.denied.delete('invoices:read');
  session.denied.delete('vouchers:read');
  session.denied.add('aftersales:approve');
  render(f.state.fulfillment.stock[0].id);
  expect(queryByRole(host, 'button', { name: '撤回决定' })).toBeNull();
});

it('W46-D: renders inventory state pills, pipeline labels, and detail status badges in en-US with zero Chinese remnants', async () => {
  store.state!.orders[0] = { id: 'og', code: 'SO-G', type: 'garment', customerId: 'c', currency: 'USD' } as any;
  store.state!.orderLines[0] = { id: 'lg', orderId: 'og', name: 'Coat', style: 'TR-1', img: 'coat', qty: 100, unit: 'pcs', price: 10, made: 0, qc: 0 };
  store.state!.fulfillment.warehouses[0] = { id: 'wh', code: 'WH-1', name: 'Central WH', address: 'Shanghai', active: true };
  store.state!.fulfillment.purchases.push({ id: 'po', code: 'PO-46', domain: 'garment', supplier: 'Alpha Mill', price: 2, currency: 'USD', unit: 'pcs', description: 'Main Label', kind: 'finished', orderId: 'og', lineId: 'lg' } as any);
  store.state!.fulfillment.stock.push(
    stock('w46-avail', { name: 'Main Label', unit: 'pcs', owner: 'Company', available: 50, quantity: 50 }),
    stock('w46-iso', { name: 'Isolated Trim', unit: 'pcs', owner: 'Company', available: 0, locked: 10, quantity: 10 }),
    stock('w46-lent', { name: 'Loaned Trim', unit: 'pcs', owner: 'Company', available: 0, quantity: 20, reservations: [{ id: 'loan-1', orderId: 'og', lineId: 'lg', purpose: 'Sample loan', quantity: 20, at: '2026-10-13T10:00:00Z', actor: 'Sam', sampleLoan: { sampleId: 's1', loanId: 'l1', unit: 'pcs', sourceLocation: 'A-1', returned: 0, owned: true } }] }),
    stock('w46-cleared', { name: 'Cleared Trim', unit: 'pcs', owner: 'Company', available: 0, quantity: 30 }),
  );

  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render('w46-iso');

    const pipelineText = host.querySelector('.mist-pipeline')!.textContent || '';
    expect(pipelineText).toContain('Available');
    expect(pipelineText).toContain('Isolated awaiting processing');
    expect(pipelineText).toContain('Samples on loan');
    expect(pipelineText).toContain('Cleared');
    expect(pipelineText).not.toMatch(/[\u4e00-\u9fff]/);

    const table = getByRole(host, 'table');
    const tablePills = [...table.querySelectorAll('.mist-pill')].map(el => el.textContent || '');
    expect(tablePills).toContain('Available');
    expect(tablePills).toContain('Samples on loan');
    expect(tablePills).toContain('Cleared');
    for (const p of tablePills) expect(p).not.toMatch(/[\u4e00-\u9fff]/);

    const detailPills = [...host.querySelectorAll('[data-stock-detail="w46-iso"] .mist-pill')].map(el => el.textContent || '');
    expect(detailPills).toContain('Isolated awaiting processing');
    for (const p of detailPills) expect(p).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W68-Fix-C: blocks claim return receiving while workspace is saving without claiming warehouse is disabled', async () => {
  const s = store.state!;
  s.platform.claims.push({ id: 'cl-ret', code: 'CL-RET', orderId: 'og', customerId: 'c', problem: '瑕疵', state: 'Open', dispositions: [], fileIds: [], createdAt: '' } as any);
  s.fulfillment.returnReceipts.push({ id: 'rr-1', code: 'RR-1', claimId: 'cl-ret', warehouseId: 'wh' } as any);
  s.platform.claimGoods.push({ id: 'cg-1', claimId: 'cl-ret', returnReceiptId: 'rr-1', quantity: 5, receivedQuantity: 0, unit: '件', source: { style: 'TR-1', quantity: 5, unit: '件' } } as any);
  store.saving = true;
  try {
    act(() => root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'inventory', section: 'claim:cl-ret' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <InventoryPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ));
    choose(getByRole(host, 'combobox', { name: '退货条目' }) as HTMLSelectElement, 'cg-1');
    const receiveBtn = getByRole(host, 'button', { name: '登记收货' }) as HTMLButtonElement;
    expect(receiveBtn.disabled).toBe(true);
    expect(host.textContent).not.toContain('退货单仓库未启用');
  } finally {
    store.saving = false;
  }
});

it('W68-Fix-C: validates zero/zero and negative quantities in factory-to-warehouse intake dialog', async () => {
  store.state!.fulfillment.purchases.push({
    id: 'po-ft', code: 'PO-FT', orderId: 'og', lineId: 'lg', kind: 'finished', domain: 'garment',
    supplierId: 'sup', supplier: 'Alpha Factory', description: 'Coat', quantity: 20, unit: '件',
    state: 'approved', received: 0,
    warehouseTransfers: [{ id: 'wt-1', warehouseId: 'wh', quantity: 10, date: '2026-10-13', evidence: 'Shipped' }],
  } as any);
  render();
  await click(getByRole(host, 'button', { name: '登记入库' }));
  const dialog = getByRole(document.body, 'dialog', { name: '工厂发仓入库验收' });
  const qty = getByRole(dialog, 'spinbutton', { name: '实收数量（件）' }) as HTMLInputElement;
  const rej = getByRole(dialog, 'spinbutton', { name: '拒收数量（件）' }) as HTMLInputElement;
  typeInto(getByRole(dialog, 'textbox', { name: '入库库位' }) as HTMLInputElement, 'A-1');
  typeInto(getByRole(dialog, 'textbox', { name: '验收依据' }) as HTMLTextAreaElement, '实点验收');

  typeInto(qty, '0');
  typeInto(rej, '0');
  await click(getByRole(dialog, 'button', { name: '确认入库' }));
  expect(store.run).not.toHaveBeenCalled();
  expect(dialog.textContent).toContain('不能同时为 0');

  typeInto(qty, '-2');
  await click(getByRole(dialog, 'button', { name: '确认入库' }));
  expect(store.run).not.toHaveBeenCalled();

  typeInto(qty, '8');
  typeInto(rej, '2');
  await click(getByRole(dialog, 'button', { name: '确认入库' }));
  expect(store.run).toHaveBeenCalledWith({
    type: 'fulfillment.procurement.receive',
    payload: expect.objectContaining({ id: 'po-ft', factoryTransferId: 'wt-1', quantity: 8, rejected: 2 }),
  });
});

it('W68-Fix-C: guards non-finite target remaining so initial issue quantity never becomes NaN', async () => {
  const f = materialDeliveryFixture(20);
  const st = f.state.fulfillment.stock[0];
  store.state = f.state;
  store.workspace = {
    materialIssueTargets: {
      [st.id]: [{ value: f.productionId, label: 'PO-CMT · Factory', remaining: 'not-a-number' }],
    },
  };
  render(st.id);
  await click(getByRole(host, 'button', { name: '登记出库', exact: true }));
  const dialog = getByRole(document.body, 'dialog', { name: '登记发料' });
  const qty = getByRole(dialog, 'spinbutton', { name: /数量/ }) as HTMLInputElement;
  expect(qty.value).toBe('0');
  expect(qty.value).not.toBe('NaN');
});

it('W82-Fix-C: renders other-source stock safely when otherReceipt is missing', () => {
  store.state!.fulfillment.stock.push(stock('orphan-other', {
    sourceKind: 'other',
    purchaseId: undefined,
    receiptId: undefined,
    orderId: 'of',
    lineId: 'lf',
    name: '无明细其他入库',
    otherReceipt: undefined,
  }));
  expect(() => render('orphan-other')).not.toThrow();
  expect(host.textContent).toContain('其他入库');
  expect(host.textContent).toContain('无明细其他入库');
});

it('W82-Fix-C redteam: exactProductMinor handles >4 decimals accurately and returns null on overflow', () => {
  expect(exactProductMinor(1e12, 1)).toBeNull();
  expect(exactProductMinor(0.00001, 1_000_000)).toBe(1000);
});

it('W103: paginates inventory batch list at 20 rows per page and resets to page 1 on filter change', async () => {
  store.state!.fulfillment.stock = Array.from({ length: 24 }, (_, i) =>
    stock(`stk-pg-${i + 1}`, {
      name: `批次-${String(i + 1).padStart(3, '0')}`,
      batchNumber: `LOT-${String(i + 1).padStart(3, '0')}`,
      createdAt: `2026-10-${String(24 - i).padStart(2, '0')}T08:00:00Z`,
    }),
  );
  render();

  const table = () => getByRole(host, 'table', { name: '库存批次列表' });
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
  expect(table().textContent).not.toContain('批次-024');

  // 翻到第 2 页显示余下 4 条
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(4);
  expect(table().textContent).toContain('批次-024');
  expect(table().textContent).toContain('2 / 2');

  // 搜索筛选重置回第 1 页并隐藏分页器；清空搜索恢复 >20 条后页码必须仍是 1 / 2
  const search = host.querySelector<HTMLInputElement>('input[placeholder*="批号"]')!;
  typeInto(search, 'LOT-024');
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(1);
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  typeInto(search, '');
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W104: resets page 3 -> 1/2 instead of clamp-overriding to 2/2 when filtering 42->22, and clamps 22->20->21 to 1/2 without filter change', async () => {
  const grp = Array.from({ length: 22 }, (_, i) =>
    stock(`stk-fx-grp-${i + 1}`, {
      name: `GRP批次-${String(i + 1).padStart(3, '0')}`,
      batchNumber: `GRP-${String(i + 1).padStart(3, '0')}`,
      createdAt: `2026-10-${String(Math.min(i + 1, 28)).padStart(2, '0')}T08:00:00Z`,
    }),
  );
  const oth = Array.from({ length: 20 }, (_, i) =>
    stock(`stk-fx-oth-${i + 1}`, {
      name: `OTH批次-${String(i + 1).padStart(3, '0')}`,
      batchNumber: `OTH-${String(i + 1).padStart(3, '0')}`,
      createdAt: `2026-09-${String(Math.min(i + 1, 28)).padStart(2, '0')}T08:00:00Z`,
    }),
  );
  store.state!.fulfillment.stock = [...grp, ...oth];
  render();

  const table = () => getByRole(host, 'table', { name: '库存批次列表' });
  expect(table().textContent).toContain('1 / 3');
  await click(getByRole(table(), 'button', { name: '下一页' }));
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(2);
  expect(table().textContent).toContain('3 / 3');

  const search = host.querySelector<HTMLInputElement>('input[placeholder*="批号"]')!;
  typeInto(search, 'GRP-');
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');

  // 不改筛选：翻到 2 / 2 后数据从 22 缩至 20（clamp 到 1），再涨回 21 仍留 1 / 2
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(table().textContent).toContain('2 / 2');
  const sShrink = store.state!;
  store.state = { ...sShrink, fulfillment: { ...sShrink.fulfillment, stock: [...grp.slice(0, 20), ...oth] } };
  render();
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  const sGrow = store.state!;
  store.state = { ...sGrow, fulfillment: { ...sGrow.fulfillment, stock: [...grp.slice(0, 21), ...oth] } };
  render();
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W118: paginates in-transit factory transfers, resets on filter change, uses uiUnit, and drops nowrap on quantity cell', async () => {
  const po = {
    id: 'po-w118',
    code: 'PO-W118',
    domain: 'garment',
    kind: 'finished',
    orderId: 'o-1',
    lineId: 'l-1',
    supplier: '测试工厂',
    description: '计数成品',
    quantity: 110,
    unit: '个',
    price: 10,
    currency: 'USD',
    state: 'confirmed',
    warehouseTransfers: Array.from({ length: 22 }, (_, i) => ({
      id: `wt-${i + 1}`,
      warehouseId: i < 21 ? 'wh-1' : 'wh-2',
      quantity: 5,
      date: '2026-09-20',
      evidence: `TR-${i + 1}`,
      actor: '测试员',
      at: '2026-09-20T08:00:00Z',
    })),
  } as any;
  store.state!.fulfillment.purchases = [po];
  store.state!.fulfillment.warehouses = [
    { id: 'wh-1', code: 'W1', name: '一号仓', address: '地址1', custodian: 'company', active: true } as any,
    { id: 'wh-2', code: 'W2', name: '二号仓', address: '地址2', custodian: 'company', active: true } as any,
  ];
  store.state!.fulfillment.stock = [
    stock('stk-w118-pcs', { unit: '个', name: '计数批次', available: 10, quantity: 10, warehouseId: 'wh-1' }),
    stock('stk-w118-empty', { unit: '', name: '空单位批次', available: 3, quantity: 3, warehouseId: 'wh-1' }),
  ];
  render();

  const transferTable = () => getByRole(host, 'table', { name: '工厂发仓待入库' });
  expect(getAllByRole(transferTable(), 'row').slice(1)).toHaveLength(20);
  expect(transferTable().textContent).toContain('1 / 2');
  await click(getByRole(transferTable(), 'button', { name: '下一页' }));
  expect(getAllByRole(transferTable(), 'row').slice(1)).toHaveLength(2);
  expect(transferTable().textContent).toContain('2 / 2');

  const whSelect = host.querySelector<HTMLSelectElement>('select[aria-label="仓库筛选"]')!;
  await act(async () => {
    whSelect.value = 'wh-1';
    whSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(getAllByRole(transferTable(), 'row').slice(1)).toHaveLength(20);
  expect(transferTable().textContent).toContain('1 / 2');

  // 第 2 页行减少到 20 条时自动 clamp 回 1 / 1 并隐藏分页栏
  await click(getByRole(transferTable(), 'button', { name: '下一页' }));
  expect(transferTable().textContent).toContain('2 / 2');
  const prevState = store.state!;
  store.state = {
    ...prevState,
    fulfillment: {
      ...prevState.fulfillment,
      purchases: [{ ...po, warehouseTransfers: po.warehouseTransfers.slice(0, 20) }],
    },
  };
  render();
  expect(getAllByRole(transferTable(), 'row').slice(1)).toHaveLength(20);
  expect(queryByRole(transferTable(), 'button', { name: '下一页' })).toBeNull();

  const stockTableZh = getByRole(host, 'table', { name: '库存批次列表' });
  const qtySpan = stockTableZh.querySelector<HTMLSpanElement>('[role="cell"] .mist-num, td .mist-num');
  expect(qtySpan).not.toBeNull();
  expect(qtySpan?.style.whiteSpace).toBe('normal');

  localStorage.setItem('bambook.device.locale', '"en-US"');
  const { ensureEnglishCatalogue } = await import('../../../../../services/interfaceLanguage');
  await ensureEnglishCatalogue();
  try {
    render();
    const tables = [...host.querySelectorAll('[role="table"]')];
    expect(tables.length).toBeGreaterThanOrEqual(2);
    expect(tables[0].textContent).toContain('5 pcs');
    expect(tables[1].textContent).toContain('10 pcs');
    expect(tables[1].textContent).not.toContain('  ');
  } finally {
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W124: localizes Other receipt unit dropdown options dynamically while keeping original unit values', async () => {
  try {
    render();
    await click(getByRole(host, 'button', { name: '其他入库' }));
    choose(getByRole(host, 'combobox', { name: '来源类型' }) as HTMLSelectElement, 'customer');
    choose(getByRole(host, 'combobox', { name: '订单条目' }) as HTMLSelectElement, 'lf');
    typeInto(getByRole(host, 'textbox', { name: '来源单位 / 单号' }) as HTMLInputElement, 'DN-W124');
    typeInto(getByRole(host, 'textbox', { name: '入库依据' }) as HTMLTextAreaElement, '送货单 W124');
    await click(getByRole(host, 'button', { name: '下一步' }));
    // Switch to en-US while the wizard is already open (verifies dynamic optionsOf)
    await act(async () => { await ensureEnglishCatalogue(); setInterfaceLanguage('en-US'); });
    const unitSelect = getByRole(host, 'combobox', { name: 'Unit' }) as HTMLSelectElement;
    const unitOptions = [...unitSelect.options].filter(o => o.value && o.value !== '__custom__');
    expect(unitOptions.length).toBeGreaterThan(10);
    expect(unitOptions.find(o => o.value === '个')?.textContent).toBe('pcs');
    for (const opt of unitOptions) {
      expect(opt.textContent?.trim().length, opt.value).toBeGreaterThan(0);
      expect(/[\u4e00-\u9fff]/.test(opt.textContent || ''), `${opt.value} -> ${opt.textContent}`).toBe(false);
    }
    // Step 1 '来源单位 / 单号' must translate cleanly without matching '{0} 单{1}' pattern
    await click(getByRole(host, 'button', { name: 'Previous' }));
    const sourceField = getByRole(host, 'textbox', { name: 'Source / Ref no.' }) as HTMLInputElement;
    expect(sourceField.value).toBe('DN-W124');
    expect(host.textContent).not.toContain('orders · 号');
    expect(host.textContent).not.toContain('来源单位');
    await click(getByRole(host, 'button', { name: 'Next' }));
    // Switching back to zh-CN while open restores Chinese labels and preserves raw values
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    const zhUnitSelect = getByRole(host, 'combobox', { name: '单位' }) as HTMLSelectElement;
    const zhUnitOptions = [...zhUnitSelect.options].filter(o => o.value && o.value !== '__custom__');
    expect(zhUnitOptions.find(o => o.value === '个')?.textContent).toBe('个');
    expect(zhUnitOptions.find(o => o.value === '米')?.textContent).toBe('米');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W139: captures opened expectedRevision for transfer, transfer.receive, shipment link/unlink/correct, quarantine recovery, and procurement.receive (including 0 and failure retention)', async () => {
  const s = store.state!;
  s.fulfillment.warehouses.push({ id: 'wh2', code: 'WH-2', name: '宁波仓', address: '宁波', active: true });
  s.fulfillment.stock.push(stock('stk-lock', { available: 100, quantity: 100 }));
  s.fulfillment.stockTransfers = [{
    id: 'tr-lock', code: 'TR-LOCK', stockId: 'stk-lock', fromLocation: 'A-1', toWarehouseId: 'wh2', toLocation: 'B-1', quantity: 10, carrier: '专车', note: '调拨', state: 'inTransit', sentAt: '2026-10-12T00:00:00Z', sentBy: '经办人',
  }];
  s.fulfillment.purchases.push({
    id: 'po-tr', code: 'PO-TR', orderId: 'og', lineId: 'lg', kind: 'material', domain: 'garment', supplierId: 'sup', supplier: '华泰', description: '主唛', quantity: 50, unit: '个', price: 1, currency: 'CNY', due: '2026-10-30', terms: '月结', destination: '松江仓', note: '', fileIds: [], state: 'approved', requesterId: 'biz', createdBy: '经办人', createdAt: '2026-10-01T00:00:00Z', reviewerIds: [], configVersions: {}, received: 0,
    warehouseTransfers: [{ id: 'wt-1', warehouseId: 'wh', quantity: 20, evidence: '发仓单', actor: '经办人', at: '2026-10-11T00:00:00Z' }],
  } as any);
  s.fulfillment.stockMovements.push(movement('mv-lock', 'stk-lock', 'issue', 15));
  s.productions.push({ id: 'prod-lock', orderId: 'og', lineId: 'lg', sourcePurchaseId: 'po-tr' } as any);
  s.fulfillment.shipments.push({ id: 'sh-lock', code: 'SH-LOCK', customerId: 'c', customer: 'Cedar', domain: 'garment', consignee: 'DC', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'LA', incoterm: 'FOB', plannedDate: '2099-01-01', booking: '', lines: [{ orderId: 'og', lineId: 'lg', productionId: 'prod-lock', quantity: 15 }], note: '', fileIds: [], state: 'preparing', requestedBy: '业务', requesterId: 'biz', createdAt: '2026-10-08T00:00:00Z' } as any);

  // 1) transfer with revision 0, background bump to 5, failure keeps dialog & old revision
  store.workspace = { id: 'ws-inv', revision: 0 };
  render('stk-lock');
  await click(getByRole(host, 'button', { name: '仓库调拨', exact: true }));
  const trDlg = getByRole(document.body, 'dialog', { name: '仓库调拨' });
  typeInto(getByRole(trDlg, 'spinbutton', { name: '数量（个）' }) as HTMLInputElement, '10');
  typeInto(getByRole(trDlg, 'textbox', { name: '调入库位' }) as HTMLInputElement, 'B-1');
  typeInto(getByRole(trDlg, 'textbox', { name: '承运 / 经手' }) as HTMLInputElement, '专车');
  typeInto(getByRole(trDlg, 'textbox', { name: '调拨依据' }) as HTMLTextAreaElement, '补货');
  store.workspace = { id: 'ws-inv', revision: 5 };
  render('stk-lock');
  store.run.mockRejectedValueOnce(new Error('版本冲突'));
  await click(getByRole(trDlg, 'button', { name: '登记调出' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.stock.transfer' }),
    { expectedRevision: 0 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '仓库调拨' })).toBeTruthy();
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(trDlg, 'button', { name: '登记调出' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.stock.transfer' }),
    { expectedRevision: 0 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '仓库调拨' })).toBeNull();

  // 2) transfer.receive captures opened revision across background bump
  store.workspace = { id: 'ws-inv', revision: 2 };
  render('stk-lock');
  await click(getByRole(host, 'button', { name: '到仓', exact: true }));
  const trRcvDlg = getByRole(document.body, 'dialog', { name: '调拨到仓' });
  typeInto(getByRole(trRcvDlg, 'textbox', { name: '点收依据' }) as HTMLTextAreaElement, '点收无误');
  store.workspace = { id: 'ws-inv', revision: 8 };
  render('stk-lock');
  await click(getByRole(trRcvDlg, 'button', { name: '确认到仓' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.stock.transfer.receive', payload: { id: 'tr-lock', note: '点收无误' } },
    { expectedRevision: 2 },
  );

  // 3) factory-to-warehouse procurement.receive captures opened revision across background bump
  store.workspace = { id: 'ws-inv', revision: 3 };
  render();
  await click(getByRole(host, 'button', { name: '登记入库' }));
  const rcvDlg = getByRole(document.body, 'dialog', { name: '工厂发仓入库验收' });
  typeInto(getByRole(rcvDlg, 'textbox', { name: '入库库位' }) as HTMLInputElement, 'A-2');
  typeInto(getByRole(rcvDlg, 'textbox', { name: '验收依据' }) as HTMLTextAreaElement, '已验收');
  store.workspace = { id: 'ws-inv', revision: 9 };
  render();
  await click(getByRole(rcvDlg, 'button', { name: '确认入库' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.procurement.receive', payload: expect.objectContaining({ id: 'po-tr', factoryTransferId: 'wt-1', quantity: 20 }) }),
    { expectedRevision: 3 },
  );

  // 4) shipment.link captures opened revision across background bump
  store.state = {
    ...s,
    fulfillment: {
      ...s.fulfillment,
      stock: [...s.fulfillment.stock, stock('stk-link', { purchaseId: 'po-tr', available: 85, quantity: 100 })],
      stockMovements: [...s.fulfillment.stockMovements, movement('mv-link', 'stk-link', 'issue', 15)],
    },
  };
  store.workspace = { id: 'ws-inv', revision: 4 };
  render('stk-link');
  await click(getByRole(host, 'button', { name: '关联出运' }));
  const linkDlg = getByRole(document.body, 'dialog', { name: '关联出运' });
  typeInto(getByRole(linkDlg, 'textbox', { name: '核对依据' }) as HTMLTextAreaElement, '对照装箱单');
  store.workspace = { id: 'ws-inv', revision: 12 };
  render('stk-link');
  await click(getByRole(linkDlg, 'button', { name: '确认关联' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.inventory.shipment.link', payload: { issueId: 'mv-link', shipmentId: 'sh-lock', evidence: '对照装箱单' } },
    { expectedRevision: 4 },
  );

  // 5) quarantine.recovery captures opened revision across background bump
  const qf = materialDeliveryFixture(20);
  qf.context.members!.push({ id: 'qc', name: 'QC', active: true, groups: [] });
  const qIssueId = qf.issue(20);
  qf.run({ type: 'fulfillment.materials.confirm', payload: { kind: 'issue', id: qIssueId, acceptedQuantity: 16, rejectedQuantity: 4, expectedReceivingRevision: 0, evidence: 'Counted' } }, 'garment');
  const qRet = qf.run({ type: 'fulfillment.inventory.move', payload: { id: qf.state.fulfillment.stock[0].id, kind: 'return', issueId: qIssueId, quantity: 4, location: 'Hold A', person: 'factory', note: 'Rejected' } }).id!;
  const qTask = qf.run({ type: 'fulfillment.inventory.quarantine.request', payload: { returnId: qRet, due: '2026-10-24' } }).id!;
  qf.run({ type: 'fulfillment.qc.claim', payload: { id: qTask, domain: 'fabric' } }, 'qc');
  qf.run({ type: 'fulfillment.qc.report', payload: { id: qTask, domain: 'fabric', result: 'reject', report: 'FAIL-1', opinion: 'Defect', location: 'Hold A', reviewedAt: qf.context.now, measurements: [], fileIds: [] } }, 'qc');
  qf.run({ type: 'fulfillment.inventory.quarantine.dispose', payload: { returnId: qRet, decision: 'scrap', evidence: 'Scrapped' } });
  store.state = qf.state;
  store.workspace = { id: 'ws-inv', revision: 6 };
  render(qf.state.fulfillment.stock[0].id);
  await click(getByRole(host, 'button', { name: '追偿决定' }));
  const recDlg = getByRole(document.body, 'dialog', { name: '追偿决定' });
  typeInto(getByRole(recDlg, 'spinbutton', { name: /追偿金额/ }) as HTMLInputElement, '4');
  typeInto(getByRole(recDlg, 'textbox', { name: '决定依据' }) as HTMLTextAreaElement, '确认追偿');
  store.workspace = { id: 'ws-inv', revision: 14 };
  render(qf.state.fulfillment.stock[0].id);
  await click(getByRole(recDlg, 'button', { name: '确认决定' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.inventory.quarantine.recovery', payload: { returnId: qRet, amount: 4, reason: '确认追偿' } },
    { expectedRevision: 6 },
  );

  // 6) shipment.unlink & shipment.correct capture opened revision across background bump
  const s6 = store.state!;
  store.state = {
    ...s6,
    productions: [...s6.productions, { id: 'p-ul', sourcePurchaseId: 'po-ul', orderId: 'og', lineId: 'lg' } as any],
    fulfillment: {
      ...s6.fulfillment,
      shipments: [
        ...s6.fulfillment.shipments,
        { id: 'sh-open', code: 'SHP-OPEN', state: 'preparing', lines: [{ orderId: 'og', lineId: 'lg', productionId: 'p-ul', quantity: 10 }] } as any,
        { id: 'sh-dep', code: 'SHP-DEP', state: 'departed', lines: [{ orderId: 'og', lineId: 'lg', productionId: 'p-ul', quantity: 10 }] } as any,
      ],
      stock: [...s6.fulfillment.stock, stock('stk-ul', { purchaseId: 'po-ul', available: 0 })],
      stockMovements: [
        ...s6.fulfillment.stockMovements,
        movement('mv-ul', 'stk-ul', 'issue', 10, { shipmentLink: { shipmentId: 'sh-open', productionId: 'p-ul', evidence: '原依据', actor: '经办人', at: '2026-10-12' } }),
        movement('mv-cor', 'stk-ul', 'issue', 10, { shipmentLink: { shipmentId: 'sh-dep', productionId: 'p-ul', evidence: '原依据', actor: '经办人', at: '2026-10-12' } }),
      ],
    },
  };
  store.workspace = { id: 'ws-inv', revision: 7 };
  render('stk-ul');
  await click(getByRole(host, 'button', { name: '解除' }));
  const ulDlg = getByRole(document.body, 'dialog', { name: '解除出运关联' });
  typeInto(getByRole(ulDlg, 'textbox', { name: '解除原因' }) as HTMLTextAreaElement, '绑定错单');
  store.workspace = { id: 'ws-inv', revision: 16 };
  render('stk-ul');
  await click(getByRole(ulDlg, 'button', { name: '确认解除' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.inventory.shipment.unlink', payload: { issueId: 'mv-ul', reason: '绑定错单' } },
    { expectedRevision: 7 },
  );

  store.workspace = { id: 'ws-inv', revision: 8 };
  render('stk-ul');
  await click(getByRole(host, 'button', { name: '更正' }));
  const corDlg = getByRole(document.body, 'dialog', { name: '更正已离港关联' });
  typeInto(getByRole(corDlg, 'textbox', { name: '更正原因' }) as HTMLTextAreaElement, '核实柜号');
  typeInto(getByRole(corDlg, 'textbox', { name: '核对依据' }) as HTMLTextAreaElement, '复核提单');
  store.workspace = { id: 'ws-inv', revision: 17 };
  render('stk-ul');
  await click(getByRole(corDlg, 'button', { name: '确认更正' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.inventory.shipment.correct', payload: { issueId: 'mv-cor', shipmentId: 'sh-dep', reason: '核实柜号', evidence: '复核提单' } },
    { expectedRevision: 8 },
  );

  // 7) claimInventory.receive captures opened revision across background bump
  const s7 = store.state!;
  store.state = {
    ...s7,
    platform: {
      ...s7.platform,
      claims: [...s7.platform.claims, { id: 'cl-lock', code: 'CL-LOCK', orderId: 'og', customerId: 'c', problem: '瑕疵', state: 'Open', dispositions: [], fileIds: [], createdAt: '' } as any],
      claimGoods: [...s7.platform.claimGoods, { id: 'cg-lock', claimId: 'cl-lock', returnReceiptId: 'rr-lock', quantity: 5, receivedQuantity: 0, unit: '件', source: { style: 'TR-1', quantity: 5, unit: '件' } } as any],
    },
    fulfillment: {
      ...s7.fulfillment,
      warehouses: s7.fulfillment.warehouses.some(w => w.id === 'wh' && w.active)
        ? s7.fulfillment.warehouses
        : [...s7.fulfillment.warehouses, { id: 'wh', code: 'WH-1', name: '松江仓', address: '上海', active: true }],
      returnReceipts: [...s7.fulfillment.returnReceipts, { id: 'rr-lock', code: 'RR-LOCK', claimId: 'cl-lock', warehouseId: 'wh' } as any],
    },
  };
  store.workspace = { id: 'ws-inv', revision: 9 };
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <Nav.Provider value={{ route: { view: 'inventory', section: 'claim:cl-lock' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          <InventoryPage />
        </Nav.Provider>
      </ToastProvider>
    </MistRoot>,
  ));
  choose(getByRole(host, 'combobox', { name: '退货条目' }) as HTMLSelectElement, 'cg-lock');
  await click(getByRole(host, 'button', { name: '登记收货' }));
  typeInto(getByRole(host, 'spinbutton', { name: '本次实收数量（件）' }) as HTMLInputElement, '3');
  typeInto(getByRole(host, 'textbox', { name: '库位' }) as HTMLInputElement, 'R-1');
  typeInto(getByRole(host, 'textbox', { name: '退货批号' }) as HTMLInputElement, 'B-LOCK');
  choose(getByRole(host, 'combobox', { name: '货权' }) as HTMLSelectElement, 'Owned');
  await click(getByRole(host, 'button', { name: '下一步' }));
  typeInto(getByRole(host, 'textbox', { name: '货权依据' }) as HTMLTextAreaElement, '售后协议');
  typeInto(getByRole(host, 'textbox', { name: '收货依据' }) as HTMLTextAreaElement, '签收单');
  store.workspace = { id: 'ws-inv', revision: 19 };
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <Nav.Provider value={{ route: { view: 'inventory', section: 'claim:cl-lock' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          <InventoryPage />
        </Nav.Provider>
      </ToastProvider>
    </MistRoot>,
  ));
  await click(getByRole(host, 'button', { name: '下一步' }));
  await click(getByRole(host, 'button', { name: '确认保存' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.claimInventory.receive', payload: expect.objectContaining({ goodsId: 'cg-lock', quantity: 3 }) }),
    { expectedRevision: 9 },
  );

  // 8) legacy mock without revision stays compatible for shipment.unlink
  store.workspace = { id: 'ws-inv' } as any;
  render('stk-ul');
  await click(getByRole(host, 'button', { name: '解除' }));
  const legUlDlg = getByRole(document.body, 'dialog', { name: '解除出运关联' });
  typeInto(getByRole(legUlDlg, 'textbox', { name: '解除原因' }) as HTMLTextAreaElement, '旧mock兼容');
  await click(getByRole(legUlDlg, 'button', { name: '确认解除' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.inventory.shipment.unlink', payload: { issueId: 'mv-ul', reason: '旧mock兼容' } },
  );
});

it('W144: passes opened revision into repairRecordSpec, repairDispatchSpec, repairReturnSpec and repairHandbackSpec from InventoryPage (including 0 boundary)', async () => {
  const s = store.state!;
  s.customers.push({ id: 'c', name: '客户甲' } as any);
  s.market.suppliers.push({ id: 'sup-ext', name: '外修厂', status: 'active' } as any);
  s.fulfillment.warehouses.push({ id: 'wh-ext', code: 'WH-EXT', name: '外修仓', address: '苏州', active: true, supplierId: 'sup-ext' });
  s.platform.claims.push({ id: 'cl-rep', code: 'CL-REP', orderId: 'og', invoiceId: 'inv-1', state: 'Processing', fileIds: [], dispositions: [{ id: 'dp-rep', kind: 'Repair', state: 'Executed', returnDisposition: 'Repair', quantity: 2, unit: '件', fileIds: [] }] } as any);
  const goods: any = { id: 'cg-rep', claimId: 'cl-rep', dispositionId: 'dp-rep', destination: 'Repair', quantity: 2, receivedQuantity: 2, unit: '件', state: 'Received', source: { customerId: 'c', orderId: 'og', lineId: 'lg', style: 'TR-1', name: '风衣', quantity: 2, unit: '件' }, events: [], repairs: [], repairDispatches: [] };
  s.platform.claimGoods.push(goods);
  s.fulfillment.stock.push(stock('stk-rep', { sourceKind: 'claimReturn', claimId: 'cl-rep', dispositionId: 'dp-rep', goodsId: 'cg-rep', purchaseId: undefined, receiptId: undefined, name: '退回风衣', unit: '件', quantity: 2, available: 0, onHand: 2, locked: 2, batchNumber: 'RET-REP', owner: '客户货权' }));
  s.fulfillment.receivedRecords.push({ id: 'rec-rep', goodsId: 'cg-rep', stockId: 'stk-rep', warehouseId: 'wh', location: 'A-1', batchNumber: 'RET-REP', quantity: 2, unit: '件', ownership: 'Transferred', ownershipDate: '2026-10-13', ownershipEvidence: '协议', receivedAt: '2026-10-13', basis: '签收', fileIds: [], source: { orderId: 'og', lineId: 'lg', shipmentId: 'sh-1' }, at: '2026-10-13T08:00:00Z', actor: '仓库', actorId: 'w' } as any);

  // 1) repairRecordSpec at revision 0, then background advances to 6 before submit
  store.workspace = { id: 'ws-inv', revision: 0 };
  render('stk-rep');
  await click(getByRole(host, 'button', { name: '登记维修' }));
  store.workspace = { id: 'ws-inv', revision: 6 };
  render('stk-rep');
  choose(getByRole(host, 'combobox', { name: '维修工厂' }) as HTMLSelectElement, 'sup-ext');
  typeInto(getByRole(host, 'textbox', { name: '维修人员' }) as HTMLInputElement, '张师傅');
  typeInto(getByRole(host, 'textbox', { name: '维修记录' }) as HTMLTextAreaElement, '修好领口');
  await click(getByRole(host, 'button', { name: '下一步' }));
  await click(getByRole(host, 'button', { name: '下一步' }));
  await click(getByRole(host, 'button', { name: '确认保存' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.claimInventory.repair.record' }),
    { expectedRevision: 0 },
  );

  // 2) repairDispatchSpec at revision 6, advance to 9 before submit
  store.workspace = { id: 'ws-inv', revision: 6 };
  render('stk-rep');
  await click(getByRole(host, 'button', { name: '外送维修' }));
  store.workspace = { id: 'ws-inv', revision: 9 };
  render('stk-rep');
  choose(getByRole(host, 'combobox', { name: '外修地点' }) as HTMLSelectElement, 'wh-ext');
  typeInto(getByRole(host, 'textbox', { name: '外修库位' }) as HTMLInputElement, 'B-1');
  typeInto(getByRole(host, 'textbox', { name: '接收人' }) as HTMLInputElement, '李工');
  await click(getByRole(host, 'button', { name: '下一步' }));
  typeInto(getByRole(host, 'textbox', { name: '交接凭据' }) as HTMLInputElement, 'OUT-9');
  typeInto(getByRole(host, 'textbox', { name: '送修依据' }) as HTMLTextAreaElement, '外送返修');
  await click(getByRole(host, 'button', { name: '下一步' }));
  await click(getByRole(host, 'button', { name: '确认保存' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.claimInventory.repair.dispatch' }),
    { expectedRevision: 6 },
  );

  // 3) repairReturnSpec at revision 9, advance to 12 before submit
  goods.repairDispatches.push({ id: 'trip-rep', receivedEventId: 'rec-rep', stockId: 'stk-rep', batchNumber: 'RET-REP', originWarehouseId: 'wh', originWarehouseName: '松江仓', originLocation: 'A-1', quantity: 2, unit: '件', supplierId: 'sup-ext', supplierName: '外修厂', warehouseId: 'wh-ext', warehouseName: '外修仓', address: '苏州', location: 'B-1', date: '2026-10-13', recipient: '李工', reference: 'OUT-9', basis: '外送', fileIds: [], at: '2026-10-13T08:00:00Z', actor: '仓库', actorId: 'w', movementId: 'mv-out' });
  store.workspace = { id: 'ws-inv', revision: 9 };
  render('stk-rep');
  await click(getByRole(host, 'button', { name: '送修返库' }));
  store.workspace = { id: 'ws-inv', revision: 12 };
  render('stk-rep');
  typeInto(getByRole(host, 'textbox', { name: '收货人' }) as HTMLInputElement, '王仓管');
  typeInto(getByRole(host, 'textbox', { name: '返库凭据' }) as HTMLInputElement, 'IN-12');
  await click(getByRole(host, 'button', { name: '下一步' }));
  typeInto(getByRole(host, 'textbox', { name: '返库依据' }) as HTMLTextAreaElement, '修好返库');
  await click(getByRole(host, 'button', { name: '下一步' }));
  await click(getByRole(host, 'button', { name: '确认保存' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.claimInventory.repair.return' }),
    { expectedRevision: 9 },
  );

  // 4) repairHandbackSpec at revision 12, advance to 15 before submit
  goods.repairDispatches[0].returned = { date: '2026-10-14', warehouseId: 'wh', warehouseName: '松江仓', location: 'A-1', recipient: '王仓管', reference: 'IN-12', basis: '返库', fileIds: [], at: '2026-10-14T08:00:00Z', actor: '仓库', actorId: 'w', movementId: 'mv-in' };
  goods.repairs.push({ id: 'job-rep', receivedEventId: 'rec-rep', externalDispatchId: 'trip-rep', stockId: 'stk-rep', batchNumber: 'RET-REP', quantity: 2, unit: '件', domain: 'garment', warehouseId: 'wh', place: '松江仓', supplierId: 'sup-ext', supplierName: '外修厂', technician: '张师傅', completedAt: '2026-10-14', basis: '已修', fileIds: [], at: '2026-10-14T08:30:00Z', actor: '仓库', actorId: 'w', qc: { id: 'qc-pass', result: 'pass', checkedAt: '2026-10-14', basis: '复检合格', fileIds: [], at: '2026-10-14T09:00:00Z', actor: 'QC', actorId: 'qc' } });
  store.workspace = { id: 'ws-inv', revision: 12 };
  render('stk-rep');
  await click(getByRole(host, 'button', { name: '登记交还' }));
  store.workspace = { id: 'ws-inv', revision: 15 };
  render('stk-rep');
  typeInto(getByRole(host, 'textbox', { name: '客户接收人' }) as HTMLInputElement, '赵经理');
  typeInto(getByRole(host, 'textbox', { name: '交接凭据' }) as HTMLInputElement, 'HB-15');
  typeInto(getByRole(host, 'textbox', { name: '交接记录' }) as HTMLTextAreaElement, '交还客户');
  await click(getByRole(host, 'button', { name: '下一步' }));
  await click(getByRole(host, 'button', { name: '下一步' }));
  await click(getByRole(host, 'button', { name: '确认保存' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.claimInventory.repair.handback' }),
    { expectedRevision: 12 },
  );
});

it('W149: locks expectedRevision (incl. 0, failure retry, consumed revision, and legacy missing revision) for move, reserve, release, receiveOther, scrap, and warehouse create', async () => {
  // 1) move (return) + reserve + release capture opened revision across bump
  store.state!.fulfillment.stock.push(stock('stk-w149', {
    unit: '件',
    available: 80,
    reservations: [{ id: 'res-w149', orderId: 'og', lineId: 'lg', purpose: '试样预留', quantity: 10, at: '2026-10-13T10:00:00Z', actor: '经办人' }],
  }));
  store.workspace = { id: 'ws-inv149', revision: 0 };
  render('stk-w149');
  await click(getByRole(host, 'button', { name: '登记移位' }));
  const mvDlg = getByRole(document.body, 'dialog', { name: '登记库存移位' });
  typeInto(getByRole(mvDlg, 'textbox', { name: '移入位置' }) as HTMLInputElement, 'B-2');
  typeInto(getByRole(mvDlg, 'textbox', { name: '接收 / 交付方' }) as HTMLInputElement, '仓管');
  typeInto(getByRole(mvDlg, 'textbox', { name: '交接依据' }) as HTMLTextAreaElement, '移位单');
  store.workspace = { id: 'ws-inv149', revision: 4 };
  render('stk-w149');
  store.run.mockRejectedValueOnce(new Error('版本冲突'));
  await click(getByRole(mvDlg, 'button', { name: '登记移位' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.inventory.move', payload: expect.objectContaining({ id: 'stk-w149', kind: 'move' }) }),
    { expectedRevision: 0 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '登记库存移位' })).toBeTruthy();
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(mvDlg, 'button', { name: '登记移位' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.inventory.move', payload: expect.objectContaining({ id: 'stk-w149', kind: 'move' }) }),
    { expectedRevision: 0 },
  );

  // 2) reserve captures revision 4 (strictly > consumed 0) across bump to 9
  await click(getByRole(host, 'button', { name: '预留' }));
  const rsvDlg = getByRole(document.body, 'dialog', { name: '预留库存' });
  choose(getByRole(rsvDlg, 'combobox', { name: '预留给订单条目' }) as HTMLSelectElement, 'lg');
  typeInto(getByRole(rsvDlg, 'spinbutton', { name: /数量/ }) as HTMLInputElement, '10');
  typeInto(getByRole(rsvDlg, 'textbox', { name: '用途 / 单号' }) as HTMLInputElement, '备料');
  store.workspace = { id: 'ws-inv149', revision: 9 };
  render('stk-w149');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(rsvDlg, 'button', { name: '确认预留' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.stock.reserve', payload: expect.objectContaining({ stockId: 'stk-w149', quantity: 10 }) }),
    { expectedRevision: 4 },
  );

  // 3) release captures revision 9 across bump to 11
  await click(getByRole(host, 'button', { name: '释放', exact: true }));
  const relDlg = getByRole(document.body, 'dialog', { name: '释放预留' });
  typeInto(getByRole(relDlg, 'textbox', { name: '释放原因' }) as HTMLTextAreaElement, '取消试样');
  store.workspace = { id: 'ws-inv149', revision: 11 };
  render('stk-w149');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(relDlg, 'button', { name: '确认释放' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.stock.release', payload: { stockId: 'stk-w149', reservationId: 'res-w149', reason: '取消试样' } },
    { expectedRevision: 9 },
  );

  // 4) legacy mock without revision calls run with single arg
  store.workspace = { id: 'ws-inv149' };
  render('stk-w149');
  await click(getByRole(host, 'button', { name: '释放', exact: true }));
  const legDlg = getByRole(document.body, 'dialog', { name: '释放预留' });
  typeInto(getByRole(legDlg, 'textbox', { name: '释放原因' }) as HTMLTextAreaElement, '兼容旧mock');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(legDlg, 'button', { name: '确认释放' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.stock.release', payload: { stockId: 'stk-w149', reservationId: 'res-w149', reason: '兼容旧mock' } },
  );

  // 5) workspace switch closes open dialog
  store.workspace = { id: 'ws-inv149', revision: 12 };
  render('stk-w149');
  await click(getByRole(host, 'button', { name: '释放', exact: true }));
  expect(queryByRole(document.body, 'dialog', { name: '释放预留' })).toBeTruthy();
  store.workspace = { id: 'ws-inv-other', revision: 1 };
  render('stk-w149');
  expect(queryByRole(document.body, 'dialog', { name: '释放预留' })).toBeNull();
});

it('W149-R2 B2/B3: warehouse catalog captures revision on click (rev 5 -> 6) and repairSpec strips consumed revision without silent ack upgrade', async () => {
  // 1) B2: enter 仓库目录 at rev 5, bump to rev 6, then click 新建 -> must send expectedRevision: 6 (not render-time 5)
  store.workspace = { id: 'ws-wh-b2', revision: 5 };
  render();
  await click(getByRole(host, 'button', { name: '仓库目录', exact: true }));
  store.workspace = { id: 'ws-wh-b2', revision: 6 };
  render();
  await click(getByRole(host, 'button', { name: '新建', exact: true }));
  typeInto(getByRole(host, 'textbox', { name: '仓库代码' }) as HTMLInputElement, 'WH-B2');
  typeInto(getByRole(host, 'textbox', { name: '仓库名称' }) as HTMLInputElement, '新仓');
  typeInto(getByRole(host, 'textbox', { name: '仓库地址' }) as HTMLInputElement, '上海');
  await click(getByRole(host, 'button', { name: '下一步' }));
  store.run.mockResolvedValueOnce({ result: { id: 'wh-b2' } });
  await click(getByRole(host, 'button', { name: '确认保存' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.claimInventory.warehouse.save', payload: expect.objectContaining({ code: 'WH-B2' }) }),
    { expectedRevision: 6 },
  );
  await click(getByRole(host, 'button', { name: '返回库存台账', exact: true }));

  // 2) B3: consumed revision >= 3 -> opening move dialog sends NO expectedRevision field
  store.state = {
    ...store.state!,
    fulfillment: {
      ...store.state!.fulfillment,
      stock: [...store.state!.fulfillment.stock, stock('stk-b3', { available: 50 })],
    },
  };
  store.workspace = { id: 'ws-inv-b3', revision: 3 };
  render('stk-b3');
  await click(getByRole(host, 'button', { name: '登记移位' }));
  const mv1 = getByRole(document.body, 'dialog', { name: '登记库存移位' });
  typeInto(getByRole(mv1, 'textbox', { name: '移入位置' }) as HTMLInputElement, 'B-1');
  typeInto(getByRole(mv1, 'textbox', { name: '接收 / 交付方' }) as HTMLInputElement, '仓管');
  typeInto(getByRole(mv1, 'textbox', { name: '交接依据' }) as HTMLTextAreaElement, '移位1');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(mv1, 'button', { name: '登记移位' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.inventory.move' }),
    { expectedRevision: 3 },
  );
  // Same revision 3 is now consumed -> next move omits expectedRevision completely
  await click(getByRole(host, 'button', { name: '登记移位' }));
  const mv2 = getByRole(document.body, 'dialog', { name: '登记库存移位' });
  typeInto(getByRole(mv2, 'textbox', { name: '移入位置' }) as HTMLInputElement, 'B-2');
  typeInto(getByRole(mv2, 'textbox', { name: '接收 / 交付方' }) as HTMLInputElement, '仓管');
  typeInto(getByRole(mv2, 'textbox', { name: '交接依据' }) as HTMLTextAreaElement, '移位2');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(mv2, 'button', { name: '登记移位' }));
  expect(store.run.mock.calls.at(-1)).toHaveLength(1);
});

it('W4-C P0-6/P1-2: narrows canCost to procurement:write|reports:admin, hides priceMasked recovery cost, guards MOVE_LABEL prototype keys, and translates return-goods template', async () => {
  const s = store.state!;
  s.fulfillment.purchases.push({
    id: 'po-cost-1',
    code: 'PO-COST-1',
    orderId: 'og',
    lineId: 'lg',
    kind: 'material',
    domain: 'garment',
    supplier: '合成工厂',
    description: '里布',
    quantity: 100,
    unit: '米',
    price: 25,
    currency: 'CNY',
    state: 'approved',
  } as any);
  s.fulfillment.stock.push(stock('stk-cost-1', { purchaseId: 'po-cost-1', available: 100, quantity: 100, unit: '米' }));
  s.fulfillment.stockMovements.push(movement('mv-proto', 'stk-cost-1', 'toString' as any, 5));

  // Deny procurement:write & reports:admin (even with invoices:read / pricing:read granted) -> cost hidden
  session.denied.add('procurement:write');
  session.denied.add('reports:admin');
  render('stk-cost-1');
  expect(host.textContent).not.toContain('2,500');
  expect(host.textContent).not.toContain('25 CNY');
  expect(host.textContent).not.toContain('function toString');

  // Grant procurement:write, but mark purchase.priceMasked=true -> cost still hidden
  session.denied.delete('procurement:write');
  (s.fulfillment.purchases[0] as any).priceMasked = true;
  render('stk-cost-1');
  expect(host.textContent).not.toContain('2,500');

  // Return-goods select template in en-US uses en-US.json:3657 template with preserveLabel
  s.platform = {
    ...(s.platform || {}),
    claims: [{ id: 'cl-1', code: 'CL-001', state: 'Open' }],
    claimGoods: [{ id: 'rg-1', claimId: 'cl-1', returnReceiptId: 'rr-1', quantity: 10, receivedQuantity: 4, unit: '件', source: { orderId: 'og', lineId: 'lg', style: '订单管理' } }],
  } as any;
  s.fulfillment.returnReceipts = [{ id: 'rr-1', claimId: 'cl-1', code: 'RT-001' }] as any;
  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'inventory', section: 'claim:cl-1' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><InventoryPage /></Nav.Provider></ToastProvider></MistRoot>));
    const rgSel = host.querySelector('select') as HTMLSelectElement;
    expect(rgSel).toBeTruthy();
    const rgOpt = [...rgSel.options].find(o => o.value === 'rg-1');
    expect(rgOpt?.textContent).toContain('RT-001');
    expect(rgOpt?.textContent).toContain('订单管理');
    expect(rgOpt?.textContent).toMatch(/Approved/i);
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W5-C: syncs route.id with keepScroll when opening and closing a stock batch drawer', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
  }));
  try {
    const s = stock('stk-route-1', { name: '真丝缎', available: 50, quantity: 50, unit: '米' });
    store.state!.fulfillment.stock.push(s);
    render();
    go.mockClear();
    const rows = getAllByRole(getByRole(host, 'table', { name: '库存批次列表' }), 'row');
    await click(rows[1]);
    expect(go).toHaveBeenCalledWith('inventory', 'stk-route-1', undefined, { keepScroll: true });
    go.mockClear();
    const drawer = getByRole(document.body, 'dialog', { name: '真丝缎' });
    await click(getByRole(drawer, 'button', { name: '关闭' }));
    expect(go).toHaveBeenCalledWith('inventory', undefined, undefined, { keepScroll: true });
  } finally {
    vi.unstubAllGlobals();
  }
});
