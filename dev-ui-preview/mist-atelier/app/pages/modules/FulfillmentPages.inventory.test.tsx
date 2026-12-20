// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole,getByLabelText,queryByRole,queryByLabelText} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {applyMistCommand,createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {PlatformClaimGoodsSource} from '../../../../../server/src/shared/mistPlatform';
import {createClaimReturnReceipt} from '../../../../../server/src/shared/mistClaimInventory';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:{id:'isolated-ui',revision:0},loading:false,error:'',saving:false,pending:null,run:vi.fn(),downloadFile:vi.fn(),uploadFile:vi.fn()}));
const permissions=vi.hoisted(()=>({inventory:true}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store,useOptionalMistWorkspace:()=>store}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:'business'},sessionKey:'session',hasPermission:(permission:string)=>permission==='inventory:write'?permissions.inventory:true,canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
vi.mock('../../../../../services/apiService',()=>({apiService:{}}));
import {InventoryPage} from './FulfillmentPages';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root,sequence:number,route:{view:string;id?:string;section?:string};const go=vi.fn();
const context={id:()=>`ui-return-${++sequence}`,now:'2026-10-13T10:00:00.000Z',actorId:'business',actorName:'实际经手业务员',consumeBusinessNumber:(_prefix:string)=>'RT-2026-00001',can:(permission:string)=>permission==='inventory:write'?permissions.inventory:true};
function render(){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route,go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><InventoryPage/></Nav.Provider></ToastProvider></MistRoot>));}
async function click(element:HTMLElement){await act(async()=>element.click());}
async function enter(label:string,value:string){const element=getByLabelText(document.body,label) as HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement;await act(async()=>{if(element instanceof HTMLSelectElement){element.value=value;element.dispatchEvent(new Event('change',{bubbles:true}));}else{Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value')!.set!.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}));}});}
async function wizard(values:Record<string,string>){for(let stage=0;stage<5;stage++){for(const [label,value]of Object.entries(values))if(queryByLabelText(document.body,label))await enter(label,value);const next=queryByRole(document.body,'button',{name:'下一步'});if(!next)break;await click(next);}}
beforeEach(()=>{sequence=0;permissions.inventory=true;go.mockReset();store.run.mockReset();store.downloadFile.mockReset();store.state=createMistState(context,'empty');route={view:'inventory',section:'claim:case'};store.state.platform.claims.push({id:'case',code:'CLM-2026-00001',orderId:'order',invoiceId:'invoice',problem:'真实退回',fileIds:[],state:'Processing',createdAt:context.now,dispositions:[]});store.run.mockImplementation(async command=>{const result=applyMistCommand(store.state!,command,context);store.state=result.state;render();return{requestId:'actual-ui',revision:++store.workspace.revision,result:result.result};});host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
function physicalFixture(){
 store.state!.customers.push({id:'customer',name:'实际来源客户',code:'C',country:'CN',city:'',industry:'成衣',owner:'实际业务',grade:'A',currency:'USD',terms:'OA',incoterm:'FOB',categories:'成衣',creditLimit:0,since:'2026-10-13'});
 store.state!.orders.push({id:'order',code:'SO-EXACT',type:'garment',customerId:'customer',customer:'实际来源客户',season:'AW26',lines:1,qty:4,amount:60,currency:'USD',due:'2026-12-01',progress:100,state:'履行中',tone:'ok',owner:'实际业务',img:'coat',checklist:[],handoffAt:context.now,createdAt:context.now,updatedAt:context.now});store.state!.orderLines.push({id:'line',orderId:'order',name:'实际退回成衣',style:'RETURN-M',img:'coat',qty:4,unit:'件',price:15,made:4,qc:4});
 const source:PlatformClaimGoodsSource={schemaVersion:1,claimId:'case',dispositionId:'d',invoiceId:'invoice',documentId:'ci',orderId:'order',lineId:'line',shipmentId:'ship',productionId:'production',customerId:'customer',currency:'USD',name:'实际退回成衣',style:'RETURN-M',unit:'件',quantity:2,unitPrice:15,sourceQuantity:4,sourceAmount:60,orderApprovedVersion:1};
 const disposition={id:'d',kind:'ReturnRefund' as const,amount:30,quantity:2,unit:'件',returnDisposition:'Scrap' as const,basis:'真实批准处置',fileIds:[],state:'Executed' as const,reviewDecision:'approved' as const,requesterId:'business',reviewerId:'leader',submittedAt:context.now,goodsSource:source,snapshot:JSON.stringify({kind:'ReturnRefund',amount:30,quantity:2,unit:'件',destination:'Scrap',basis:'真实批准处置',goodsSource:source}),goodsId:'goods',creditNoteId:'cn'};store.state!.platform.claims[0].dispositions.push(disposition);store.state!.platform.claimGoods.push({id:'goods',claimId:'case',dispositionId:'d',orderId:'order',quantity:2,unit:'件',destination:'Scrap',source,state:'AwaitingReturn',events:[]});
 const created=applyMistCommand(store.state!,{type:'fulfillment.claimInventory.warehouse.save',payload:{code:'WH-EXACT',name:'真实退货仓库',address:'实际上海地址',active:true,custodian:'company'}},context);store.state=created.state;const rt=createClaimReturnReceipt(store.state,'goods',created.result.id!,context);route.id=rt.id;return rt;
}
const receiptValues={'本次实收数量（件）':'1','库位':'退货隔离区A','退货批号':'RETURN-LOT-1','货权':'Owned','货权确认日期':'2026-10-13','货权依据':'客户确认退回货权归我方','收货日期':'2026-10-13','收货依据':'实际点数一件并签收'};

it('keeps repair stock isolated through failed inspection and hands it back only after the latest repair passes',async()=>{
 const rt=physicalFixture(),state=store.state!,d=state.platform.claims[0].dispositions[0],goods=state.platform.claimGoods[0];
 Object.assign(d,{kind:'Repair',amount:0,returnDisposition:'Repair'});const snapshot=JSON.parse(d.snapshot!);d.snapshot=JSON.stringify({...snapshot,kind:'Repair',amount:0,destination:'Repair'});goods.destination='Repair';state.market.suppliers.push({id:'repair-factory',name:'维修工厂'} as any);
 store.state=applyMistCommand(state,{type:'fulfillment.claimInventory.receive',payload:{goodsId:goods.id,quantity:2,unit:'件',warehouseId:rt.warehouseId,location:'返修区',batchNumber:'REPAIR-LOT',ownership:'Transferred',ownershipDate:'2026-10-13',ownershipEvidence:'客户保留货权',receivedAt:'2026-10-13',basis:'签收两件返修',fileIds:[]}},context).state;render();
 await click(getByRole(host,'row',{name:/REPAIR-LOT/}));await click(getByRole(host,'button',{name:'登记维修'}));expect((getByRole(document.body,'textbox',{name:'返修批次'}) as HTMLInputElement).value).toBe('REPAIR-LOT · 2 件');
 await wizard({'维修工厂':'repair-factory','维修人员':'维修人员甲','维修日期':'2026-10-13','维修记录':'重缝完成'});await click(getByRole(document.body,'button',{name:'确认保存'}));expect(store.state!.fulfillment.stock[0]).toMatchObject({onHand:2,locked:2,available:0});expect(queryByRole(host,'button',{name:'登记交还'})).toBeNull();
 const inspect=(result:'pass'|'fail')=>{const repairId=store.state!.platform.claimGoods[0].repairs!.at(-1)!.id;store.state=applyMistCommand(store.state!,{type:'fulfillment.claimInventory.repair.qc',payload:{goodsId:goods.id,repairId,result,checkedAt:'2026-10-13',basis:result==='pass'?'复检合格':'仍需加固',fileIds:[]}},{...context,actorId:'qc',actorName:'QC',can:()=>true}).state;render();};
 inspect('fail');expect(host.textContent).toContain('复检不合格');expect(queryByRole(host,'button',{name:'登记交还'})).toBeNull();await click(getByRole(host,'button',{name:'登记维修'}));await wizard({'维修工厂':'repair-factory','维修人员':'维修人员甲','维修日期':'2026-10-13','维修记录':'重新加固完成'});await click(getByRole(document.body,'button',{name:'确认保存'}));inspect('pass');
 await click(getByRole(host,'button',{name:'登记交还'}));await wizard({'客户接收人':'客户代理','交还日期':'2026-10-13','交接凭据':'HANDOVER-1','交接记录':'交还原客户两件'});await click(getByRole(document.body,'button',{name:'确认保存'}));
 expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'fulfillment.claimInventory.repair.handback',payload:expect.objectContaining({goodsId:goods.id,reference:'HANDOVER-1',recipient:'客户代理'})}),{expectedRevision:2});expect(store.state!.fulfillment.stock[0]).toMatchObject({onHand:0,locked:0,available:0,ownership:'Transferred',ownerCustomerId:'customer'});expect(store.state!.platform.claimGoods[0].state).toBe('HandedBack');expect(store.state!.platform.claimGoods[0].repairs![0].qc?.result).toBe('fail');
});

it('registers a real warehouse with the existing Mist wizard and returns to the exact case without creating inventory',async()=>{
 render();expect(host.textContent).toContain('尚无真实仓库');await click(getByRole(host,'button',{name:'新增仓库'}));expect(host.querySelector('.mist-wizard')).not.toBeNull();await wizard({'仓库代码':'WH-NEW','仓库名称':'新增真实仓库','仓库地址':'实际上海地址'});await click(getByRole(document.body,'button',{name:'确认保存'}));expect(store.state!.fulfillment.warehouses[0]).toMatchObject({code:'WH-NEW',name:'新增真实仓库',active:true});expect(store.state!.fulfillment.stock).toEqual([]);await click(getByRole(host,'button',{name:'返回来源案件'}));expect(go).toHaveBeenCalledWith('claims','case');
});

it('requires explicit real goods selection, retains the fixed RT warehouse, and saves one piece as isolated stock',async()=>{
 const rt=physicalFixture();render();expect((getByRole(host,'button',{name:'登记收货'}) as HTMLButtonElement).disabled).toBe(true);expect((getByRole(host,'combobox',{name:'退货条目'}) as HTMLSelectElement).value).toBe('');await enter('退货条目','goods');await click(getByRole(host,'button',{name:'登记收货'}));const warehouse=getByRole(host,'combobox',{name:'收货仓库'}) as HTMLSelectElement;expect(warehouse.disabled).toBe(true);expect(warehouse.value).toBe(rt.warehouseId);await wizard(receiptValues);await click(getByRole(document.body,'button',{name:'确认保存'}));expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'fulfillment.claimInventory.receive',payload:expect.objectContaining({goodsId:'goods',quantity:1,warehouseId:rt.warehouseId,ownership:'Owned',unit:'件'})}),{expectedRevision:4});expect(store.state!.platform.claimGoods[0]).toMatchObject({receivedQuantity:1,state:'PartiallyReceived'});expect(host.textContent).toContain('可用 0 / 现存 1 / 隔离 1 件');
});

it('preserves failed real receipt input and retries the original goods without silently substituting another source',async()=>{
 physicalFixture();render();await enter('退货条目','goods');await click(getByRole(host,'button',{name:'登记收货'}));await wizard(receiptValues);store.run.mockRejectedValueOnce(new Error('库存版本已变化，数量未保存'));await click(getByRole(document.body,'button',{name:'确认保存'}));expect(host.textContent).toContain('库存版本已变化');expect(host.textContent).toContain('RETURN-LOT-1');expect(store.state!.fulfillment.stock).toEqual([]);await click(getByRole(document.body,'button',{name:'确认保存'}));expect(store.state!.fulfillment.stock).toHaveLength(1);expect(store.state!.fulfillment.stock[0].goodsId).toBe('goods');
});

it('shows original inbound and current physical/isolated balances, scraps the exact received event and opens the exact case and CN',async()=>{
 physicalFixture();const received=applyMistCommand(store.state!,{type:'fulfillment.claimInventory.receive',payload:{goodsId:'goods',quantity:1,unit:'件',warehouseId:store.state!.fulfillment.warehouses[0].id,location:'退货隔离区A',batchNumber:'RETURN-LOT-1',ownership:'Owned',ownershipDate:'2026-10-13',ownershipEvidence:'客户确认',receivedAt:'2026-10-13',basis:'实际点数一件',fileIds:[]}},context);store.state=received.state;route.id=String(received.result.stockId);render();expect(host.textContent).toContain('累计入库');expect(host.textContent).toContain('在库数量');expect(host.textContent).toContain('隔离数量');expect(host.textContent).toContain('隔离锁定');expect(host.textContent).toContain('退回隔离库存');
 await click(getByRole(host,'button',{name:'查看案件'}));expect(go).toHaveBeenCalledWith('claims','case');await click(getByRole(host,'button',{name:'查看来源CN'}));expect(go).toHaveBeenCalledWith('claims','case',{section:'credit:cn'});await click(getByRole(host,'button',{name:'登记本批报废'}));await enter('报废依据','按批准去向实际报废本批');await click(getByRole(document.body,'button',{name:'保存'}));expect(store.run).not.toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.claimInventory.scrap'}));await click(getByRole(document.body,'checkbox',{name:'报废后不可撤销'}));await click(getByRole(document.body,'button',{name:'保存'}));expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.claimInventory.scrap',payload:{goodsId:'goods',receivedEventId:received.result.receivedEventId,basis:'按批准去向实际报废本批',fileIds:[]}},{expectedRevision:6});expect(store.state!.fulfillment.stock[0]).toMatchObject({quantity:1,onHand:0,locked:0,available:0});expect(host.textContent).toContain('报废出库');
});

it.each(['unknown-rt','foreign-stock'])('does not fall back from an invalid exact incoming return identity %s',id=>{
 physicalFixture();store.state!.fulfillment.stock.push({id:'foreign-stock',sourceKind:'claimReturn',claimId:'another-case',name:'不可回落库存',orderId:'other',lineId:'other-line',quantity:1,available:0,onHand:1,locked:1,unit:'件',location:'另一区',owner:'公司',createdAt:context.now});route.id=id;render();expect(host.textContent).toContain('退货来源不匹配');expect(host.textContent).not.toContain('不可回落库存');expect(queryByRole(host,'combobox',{name:'退货条目'})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});

it('keeps inventory read-only without inventory authority while preserving source return navigation',()=>{physicalFixture();permissions.inventory=false;render();expect(queryByRole(host,'button',{name:'新增仓库'})).toBeNull();expect(queryByRole(host,'button',{name:'登记收货'})).toBeNull();expect(getByRole(host,'button',{name:'返回来源案件'})).toBeTruthy();expect(store.run).not.toHaveBeenCalled();});

it('opens and edits the real warehouse catalog locally while preserving the exact case return context',async()=>{
 const rt=physicalFixture();render();await click(getByRole(host,'button',{name:'仓库目录'}));await click(getByRole(host,'row',{name:/WH-EXACT/}));expect(host.textContent).toContain('实际上海地址');await click(getByRole(host,'button',{name:'编辑'}));await wizard({'仓库名称':'核实后的真实仓库名称'});await click(getByRole(document.body,'button',{name:'确认保存'}));expect(store.state!.fulfillment.warehouses[0].name).toBe('核实后的真实仓库名称');expect(store.state!.fulfillment.returnReceipts[0].warehouseId).toBe(rt.warehouseId);expect(route.id).toBe(rt.id);expect(go).not.toHaveBeenCalled();await click(getByRole(host,'button',{name:'返回仓库目录'}));await click(getByRole(host,'button',{name:'返回来源案件'}));expect(go).toHaveBeenCalledWith('claims','case');
});

it('filters the actual ledger by a catalog warehouse without changing stock or treating a location as an ID',async()=>{
 physicalFixture();const first=store.state!.fulfillment.warehouses[0].id;store.state=applyMistCommand(store.state!,{type:'fulfillment.claimInventory.warehouse.save',payload:{code:'WH-OTHER',name:'另一真实仓库',address:'另一实址',active:true}},context).state;
 store.state!.fulfillment.stock.push({id:'first-stock',purchaseId:'purchase-a',receiptId:'receipt-a',warehouseId:first,name:'第一仓真实库存',orderId:'order',lineId:'line',unit:'件',quantity:10,available:10,location:'A',owner:'公司',createdAt:context.now},{id:'other-stock',purchaseId:'purchase-b',receiptId:'receipt-b',warehouseId:store.state!.fulfillment.warehouses[1].id,name:'第二仓真实库存',orderId:'order',lineId:'line',unit:'件',quantity:5,available:5,location:'A',owner:'公司',createdAt:context.now});route={view:'inventory'};render();await enter('仓库筛选',first);expect(host.textContent).toContain('第一仓真实库存');expect(host.textContent).not.toContain('第二仓真实库存');expect(store.run).not.toHaveBeenCalled();expect(store.state!.fulfillment.stock).toHaveLength(2);
});

it('resolves an exact return-order deep link without a section query back to its original case and fixed warehouse',()=>{
 physicalFixture();route={view:'inventory',id:store.state!.fulfillment.returnReceipts[0].id};render();expect(host.textContent).toContain('退货收货');expect(getByLabelText(host,'退货条目')).toBeTruthy();expect(getByRole(host,'button',{name:'登记收货'})).toBeTruthy();expect(host.textContent).toContain('CLM-2026-00001');
});

it('follows a real external repair transfer and return before recording repair and handback',async()=>{
 const rt=physicalFixture(),state=store.state!,d=state.platform.claims[0].dispositions[0],goods=state.platform.claimGoods[0];Object.assign(d,{kind:'Repair',amount:0,returnDisposition:'Repair'});d.snapshot=JSON.stringify({...JSON.parse(d.snapshot!),kind:'Repair',amount:0,destination:'Repair'});goods.destination='Repair';
 state.market.suppliers.push({id:'repair-factory',name:'维修工厂',status:'active',type:'成衣加工'} as any);
 store.state=applyMistCommand(state,{type:'fulfillment.claimInventory.warehouse.save',payload:{code:'WH-REPAIR',name:'工厂维修点',address:'工厂实际地址',active:true,supplierId:'repair-factory'}},context).state;const site=store.state.fulfillment.warehouses.find(w=>w.code==='WH-REPAIR')!;
 store.state=applyMistCommand(store.state,{type:'fulfillment.claimInventory.receive',payload:{goodsId:goods.id,quantity:2,unit:'件',warehouseId:rt.warehouseId,location:'返修区',batchNumber:'EXTERNAL-LOT',ownership:'Transferred',ownershipDate:'2026-10-13',ownershipEvidence:'客户保留货权',receivedAt:'2026-10-13',basis:'签收两件返修',fileIds:[]}},context).state;render();
 await click(getByRole(host,'row',{name:/EXTERNAL-LOT/}));await click(getByRole(host,'button',{name:'外送维修'}));
 expect((getByRole(document.body,'combobox',{name:'外修地点'}) as HTMLSelectElement).value).toBe('');
 await wizard({'外修地点':site.id,'外修库位':'维修组','送修日期':'2026-10-13','接收人':'工厂接收人','交接凭据':'OUT-1','送修依据':'整批两件交给工厂维修'});await click(getByRole(document.body,'button',{name:'确认保存'}));
 expect(store.state!.fulfillment.stock[0]).toMatchObject({warehouseId:site.id,location:'维修组',onHand:2,locked:2,available:0,ownership:'Transferred'});expect(host.textContent).toContain('外修中');expect(queryByRole(host,'button',{name:'登记维修'})).toBeNull();expect(queryByRole(host,'button',{name:'登记交还'})).toBeNull();
 permissions.inventory=false;render();expect(queryByRole(host,'button',{name:'送修返库'})).toBeNull();expect(queryByRole(host,'button',{name:'外送维修'})).toBeNull();permissions.inventory=true;render();
 await click(getByRole(host,'button',{name:'送修返库'}));expect((getByRole(document.body,'textbox',{name:'返库地点'}) as HTMLInputElement).value).toContain('真实退货仓库');
 await wizard({'返库日期':'2026-10-13','收货人':'仓库收货人','返库凭据':'BACK-1','返库依据':'两件已返库'});await click(getByRole(document.body,'button',{name:'确认保存'}));
 expect(store.state!.fulfillment.stock[0]).toMatchObject({warehouseId:rt.warehouseId,location:'返修区',locked:2,available:0});expect(queryByRole(host,'button',{name:'登记交还'})).toBeNull();
 await click(getByRole(host,'button',{name:'登记维修'}));expect((getByRole(document.body,'combobox',{name:'维修工厂'}) as HTMLSelectElement).disabled).toBe(true);expect((getByRole(document.body,'textbox',{name:'维修地点'}) as HTMLInputElement).value).toBe('工厂维修点 · 维修组');
 await wizard({'维修人员':'维修人员甲','维修日期':'2026-10-13','维修记录':'工厂修复完成'});await click(getByRole(document.body,'button',{name:'确认保存'}));const job=store.state!.platform.claimGoods[0].repairs![0];expect(job.externalDispatchId).toBe(store.state!.platform.claimGoods[0].repairDispatches![0].id);
 store.state=applyMistCommand(store.state!,{type:'fulfillment.claimInventory.repair.qc',payload:{goodsId:goods.id,repairId:job.id,result:'pass',checkedAt:'2026-10-13',basis:'返库后专业复检合格',fileIds:[]}},{...context,actorId:'qc',actorName:'QC',can:()=>true}).state;render();expect(getByRole(host,'button',{name:'登记交还'})).toBeTruthy();
});

it('W92 R2 B1: hides scrap button in InventoryPage for historical incompatible Repair+Scrap return stock',()=>{
 const rt=physicalFixture(),state=store.state!,d=state.platform.claims[0].dispositions[0],goods=state.platform.claimGoods[0];
 Object.assign(d,{kind:'Repair',amount:0});d.snapshot=JSON.stringify({...JSON.parse(d.snapshot!),kind:'Repair',amount:0,destination:'Scrap'});
 const received=applyMistCommand(state,{type:'fulfillment.claimInventory.receive',payload:{goodsId:goods.id,quantity:1,unit:'件',warehouseId:rt.warehouseId,location:'隔离区',batchNumber:'BAD-REPAIR-SCRAP',ownership:'Transferred',ownershipDate:'2026-10-13',ownershipEvidence:'客户保留货权',receivedAt:'2026-10-13',basis:'历史入库',fileIds:[]}},context);
 store.state=received.state;route.id=String(received.result.stockId);render();
 expect(queryByRole(host,'button',{name:'登记本批报废'})).toBeNull();
});

it('records a supplier custodian through the real warehouse catalog form without creating stock',async()=>{
 physicalFixture();store.state!.market.suppliers.push({id:'repair-factory',name:'维修工厂',status:'active'} as any);render();await click(getByRole(host,'button',{name:'仓库目录'}));await click(getByRole(host,'button',{name:'新建'}));
 await wizard({'仓库代码':'WH-PARTNER','仓库名称':'工厂维修点','仓库地址':'实际工厂地址','保管方':'supplier','保管单位':'repair-factory'});await click(getByRole(document.body,'button',{name:'确认保存'}));
 expect(store.state!.fulfillment.warehouses.find(w=>w.code==='WH-PARTNER')).toMatchObject({supplierId:'repair-factory',name:'工厂维修点'});expect(store.state!.fulfillment.stock).toEqual([]);expect(host.textContent).toContain('维修工厂');
});
