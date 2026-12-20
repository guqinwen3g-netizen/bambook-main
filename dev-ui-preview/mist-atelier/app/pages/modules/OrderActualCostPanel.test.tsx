// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole,getAllByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {applyMistCommand,createMistState,type MistCommand,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import {OrderActualCostPanel} from './OrderActualCostPanel';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root,state:MistState;const run=vi.fn();
const ctx={id:(()=>{let i=0;return()=>'c'+(++i);})(),now:'2026-10-18T02:00:00Z',actorName:'财务',actorId:'demo-reviewer'} as any;
function render(canWrite=true){act(()=>root.render(<MistRoot><ToastProvider><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite={canWrite} busy={false} run={run}/></ToastProvider></MistRoot>));}
async function click(node:Element){await act(async()=>(node as HTMLElement).click());}
function type(node:Element,value:string){act(()=>{const set=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value')!.set!;set.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));});}
beforeEach(()=>{state=createMistState(ctx,'demo');(state as any).fxPeriodRates=[{id:'fx',currency:'USD',month:'2026-10',rate:'7.100000'},{id:'fx2',currency:'EUR',month:'2026-10',rate:'7.800000'}];run.mockReset();run.mockResolvedValue({result:{id:'x'}});host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it('does not show or export a margin when hidden aftersales totals are unavailable',()=>{
 act(()=>root.render(<MistRoot><ToastProvider><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={false} run={run} claimCostBasis={null}/></ToastProvider></MistRoot>));
 expect(host.textContent).toContain('售后核算依据未读取');expect(queryByRole(host,'table',{name:'订单实际核算'})).toBeNull();expect(queryByRole(host,'button',{name:'导出 CSV'})).toBeNull();expect(run).not.toHaveBeenCalled();
});

it('keeps server validation inside the expense dialog without repeating the same shell error',async()=>{
 const message='手工分摊合计 899.99 与费用金额 900.00 不一致';
 function Frame(){const [shared,setShared]=React.useState('');const fail=async()=>{setShared(message);throw new Error(message);};return <>{shared&&<div role="alert">{shared}</div>}<OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={false} run={fail} onErrorPresented={text=>setShared(current=>current===text?'':current)}/></>;}
 act(()=>root.render(<MistRoot><ToastProvider><Frame/></ToastProvider></MistRoot>));
 await click(getByRole(host,'button',{name:'登记费用'}));const dialog=getByRole(document.body,'dialog',{name:'登记费用'});
 type(getByRole(dialog,'textbox',{name:'费用金额'}),'900');type(getByRole(dialog,'combobox',{name:'出运'}),state.fulfillment.shipments[0].id);
 await click(getByRole(dialog,'button',{name:'登记并分摊'}));
 expect(getAllByRole(document.body,'alert')).toHaveLength(1);expect(getByRole(dialog,'alert').textContent).toContain(message);expect((getByRole(dialog,'textbox',{name:'费用金额'}) as HTMLInputElement).value).toBe('900');
});

it('does not dismiss a late failure after its expense dialog has left the screen',async()=>{
 let reject!:(error:Error)=>void;run.mockReturnValueOnce(new Promise((_yes,no)=>{reject=no;}));const dismissed=vi.fn();
 act(()=>root.render(<MistRoot><ToastProvider><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={false} run={run} onErrorPresented={dismissed}/></ToastProvider></MistRoot>));
 await click(getByRole(host,'button',{name:'登记费用'}));const dialog=getByRole(document.body,'dialog',{name:'登记费用'});type(getByRole(dialog,'textbox',{name:'费用金额'}),'900');type(getByRole(dialog,'combobox',{name:'出运'}),state.fulfillment.shipments[0].id);await click(getByRole(dialog,'button',{name:'登记并分摊'}));
 act(()=>root.render(<div>已离开</div>));await act(async()=>{reject(new Error('保存失败'));});expect(dismissed).not.toHaveBeenCalled();
});

it('lists every effective order with actual revenue, purchase, expenses and margin, and opens the line detail',async()=>{
  state=applyMistCommand(state,{type:'cost.expense.register',payload:{category:'freight',date:'2026-10-15',currency:'USD',amount:800,scope:'shipment',shipmentId:state.fulfillment.shipments[0].id,basis:'volume'}} as MistCommand,ctx).state;
  render();
  const table=getByRole(host,'table',{name:'订单实际核算'});
  expect(table.textContent).toContain('SO-G-2026-017');
  expect(getByRole(host,'table',{name:'费用台账'}).textContent).toContain('FY-2026-0001');
  const row=[...table.querySelectorAll('[role="row"]')].find(r=>r.textContent?.includes('SO-G-2026-017'))!;
  await click(row);
  const detail=document.querySelector('[data-order-cost-detail]') as HTMLElement;
  expect(getByRole(detail,'table',{name:'分摊费用'}).textContent).toContain('海运/空运费');
  expect(getByRole(detail,'table',{name:'采购成本'}).textContent).toContain('CG-G-2610-003');
});
it('registers an expense split across picked orders and voids one with a reason',async()=>{
  state=applyMistCommand(state,{type:'cost.expense.register',payload:{category:'bank',date:'2026-10-15',currency:'CNY',amount:30,scope:'orders',orderIds:[state.orders[1].id],basis:'equal'}} as MistCommand,ctx).state;
  render();
  await click(getByRole(host,'button',{name:'登记费用'}));
  const dialog=getByRole(document.body,'dialog',{name:'登记费用'});
  type(getByRole(dialog,'combobox',{name:'分摊范围'}),'orders');
  type(getByRole(dialog,'combobox',{name:'费用类别'}),'commission');
  type(getByRole(dialog,'textbox',{name:'费用金额'}),'500');
  const group=getByRole(dialog,'group',{name:'选择订单'});
  const boxes=group.querySelectorAll('input[type="checkbox"]');
  await click(boxes[1]);await click(boxes[2]);
  await click(getByRole(dialog,'button',{name:'登记并分摊'}));
  expect(run).toHaveBeenCalledWith({type:'cost.expense.register',payload:expect.objectContaining({category:'commission',scope:'orders',basis:'value',amount:'500',orderIds:[state.orders[1].id,state.orders[2].id]})});
  await click(getByRole(host,'button',{name:'作废此条 FY-2026-0001'}));
  const v=getByRole(document.body,'dialog',{name:/作废 FY-2026-0001/});
  type(getByRole(v,'textbox',{name:'作废原因'}),'重复登记');
  await click(getByRole(v,'button',{name:'作废此条'}));
  expect(run).toHaveBeenLastCalledWith({type:'cost.expense.void',payload:{id:expect.any(String),reason:'重复登记'}});
});
it('hides registering and voiding for read-only viewers',()=>{
  render(false);
  expect(queryByRole(host,'button',{name:'登记费用'})).toBeNull();
});
it('requires an explicit shipment before an expense can be registered instead of silently using the oldest shipment',async()=>{
  render();await click(getByRole(host,'button',{name:'登记费用'}));const dialog=getByRole(document.body,'dialog',{name:'登记费用'}),shipment=getByRole(dialog,'combobox',{name:'出运'}) as HTMLSelectElement,submit=getByRole(dialog,'button',{name:'登记并分摊'}) as HTMLButtonElement;
  type(getByRole(dialog,'textbox',{name:'费用金额'}),'65');expect(shipment.value).toBe('');expect(submit.disabled).toBe(true);await click(submit);expect(run).not.toHaveBeenCalled();const selected=state.fulfillment.shipments.at(-1)!;type(shipment,selected.id);expect(submit.disabled).toBe(false);await click(submit);expect(run).toHaveBeenCalledWith({type:'cost.expense.register',payload:expect.objectContaining({scope:'shipment',shipmentId:selected.id,amount:'65'})});
});
it('turns an expense into a payable bill and then only shows the bill code',async()=>{
  const supplier=state.market.suppliers[0];
  state=applyMistCommand(state,{type:'cost.expense.register',payload:{category:'freight',vendor:supplier.name,ref:'FW-1',date:'2026-10-15',currency:'USD',amount:800,scope:'shipment',shipmentId:state.fulfillment.shipments[0].id,basis:'volume'}} as MistCommand,ctx).state;
  render();
  await click(getByRole(host,'button',{name:'转应付 FY-2026-0001'}));
  const dialog=getByRole(document.body,'dialog',{name:'转应付 FY-2026-0001'});
  expect((getByRole(dialog,'combobox',{name:'收款供应商'}) as HTMLSelectElement).value).toBe(supplier.id);
  type(dialog.querySelector('input[aria-label="付款到期日"]')!,'2026-11-15');
  await click(getByRole(dialog,'button',{name:'转应付'}));
  expect(run).toHaveBeenCalledWith({type:'cost.expense.payable',payload:{id:state.orderCosts!.expenses[0].id,supplierId:supplier.id,invoiceNo:'FW-1',due:'2026-11-15',taxAmount:''}});
  state=applyMistCommand(state,run.mock.calls[0][0],ctx).state;act(()=>root.unmount());root=createRoot(host);render();
  expect(queryByRole(host,'button',{name:'转应付 FY-2026-0001'})).toBeNull();expect(queryByRole(host,'button',{name:'作废此条 FY-2026-0001'})).toBeNull();
  expect(getByRole(host,'table',{name:'费用台账'}).textContent).toMatch(/AP-/);
});

it('keeps estimate status and the resolved exchange source visible in the detail',async()=>{
  state.orders.push({...state.orders[0],id:'free',code:'SO-FREE',currency:'USD',amount:0});
  (state as any).orderCosts={expenses:[{id:'fx-expense',code:'FY-FX',category:'freight',date:'2026-10-18',vendor:'物流',ref:'AIR',currency:'USD',amount:65,scope:'orders',basis:'equal',shares:[{orderId:'free',orderCode:'SO-FREE',basisValue:1,amount:65}],createdAt:ctx.now,createdBy:'财务'}]};
  render();const list=getByRole(host,'table',{name:'订单实际核算'}),row=[...list.querySelectorAll('[role="row"]')].find(r=>r.textContent?.includes('SO-FREE'))!;expect(row.textContent).toContain('含暂估');await click(row);
  const detail=document.querySelector('[data-order-cost-detail="free"]')!;const fees=getByRole(detail as HTMLElement,'table',{name:'分摊费用'});
  expect(fees.textContent).toContain('暂估');expect(detail.textContent).toContain('汇率依据');expect(detail.textContent).toContain('2026-10 月末 7.100000');expect(fees.textContent).toContain('461.50');
});
it('opens the order it was sent for',()=>{
  const order=state.orders.find(o=>o.code==='SO-G-2026-017')!;
  act(()=>root.render(<MistRoot><ToastProvider><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={false} run={run} initialOrderId={order.id}/></ToastProvider></MistRoot>));
  expect(document.querySelector(`[data-order-cost-detail="${order.id}"]`)).not.toBeNull();
});

it('shows only visible expense shares when full cost basis is unavailable',()=>{state.partialExpenses=[{id:'e',code:'EX-P',category:'freight',date:'2026-10-18',currency:'USD',shares:[{orderId:'o',orderCode:'SO-OWN',basisValue:1,amount:40}],hiddenCount:1,voided:false}];act(()=>root.render(<MistRoot><ToastProvider><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite={false} busy={false} run={run} materialCostBasis={null}/></ToastProvider></MistRoot>));const list=getByRole(host,'list',{name:'部分可见费用'});expect(list.textContent).toContain('SO-OWN');expect(list.textContent).toContain('40.00');expect(list.textContent).toContain('另含其他范围业务');expect(list.textContent).not.toContain('100.00');});
it('shows an internal order as cost only and keeps it out of the business revenue and margin totals',async()=>{
  render();const external=getStatValue();expect(external).toContain('实际毛利');
  state=structuredClone(state);
  state.orders.push({id:'int-order',code:'INT-2026-0001',customer:'成衣组',currency:'CNY',amount:500,state:'备料',governance:{status:'approved',contract:{kind:'internal'}}} as any);
  (state as any).orderCosts={expenses:[...((state as any).orderCosts?.expenses||[]),{id:'int-exp',code:'FY-INT',category:'trucking',currency:'CNY',amount:134,shares:[{orderId:'int-order',orderCode:'INT-2026-0001',basisValue:1,amount:134}],scope:'orders',basis:'manual',vendor:'内部'}]};
  act(()=>root.unmount());root=createRoot(host);render();
  const row=[...getByRole(host,'table',{name:'订单实际核算'}).querySelectorAll('[role="row"]')].find(r=>r.textContent?.includes('INT-2026-0001'))!;
  expect(row.textContent).toContain('内部订单');expect(row.textContent).toContain('134.00');expect(row.textContent).not.toContain('-134');
  const internalCount=state.orders.filter(o=>(o as any).governance?.contract?.kind==='internal'&&(!o.governance||o.governance.status==='approved')).length;
  expect(internalCount).toBeGreaterThan(1);expect(host.textContent).toContain(`内部订单成本 · ${internalCount} 单`);
  expect((host.querySelector('.mist-stats') as HTMLElement).style.getPropertyValue('--mist-stat-cols')).toBe('5');
  const fiveCardSpans = [...host.querySelectorAll('.mist-stat-v > span')] as HTMLElement[];
  expect(fiveCardSpans.length).toBeGreaterThan(0);
  for (const sp of fiveCardSpans) {
    expect(sp.style.whiteSpace).toBe('nowrap');
  }
  expect(getStatValue()).toBe(external);
  await click(row);
  const detail=document.querySelector('[data-order-cost-detail="int-order"]') as HTMLElement;
  expect(queryByRole(detail,'table',{name:'收入'})).toBeNull();expect(detail.textContent).not.toContain('出口退税');expect(detail.textContent).not.toContain('毛利');expect(detail.textContent).toContain('实际成本');
  function getStatValue(){return [...host.querySelectorAll('.mist-stat')].find(n=>n.textContent?.includes('实际毛利'))?.textContent;}
});

it('hides the export rebate and the rebate-inclusive margin when the rebate amounts are masked or not readable',async()=>{
  let n=0;const c={...ctx,id:()=>'rbm-'+(++n)};
  const customs=state.fulfillment.customs.find(x=>state.fulfillment.shipments.find(s=>s.id===x.shipmentId)?.state==='departed')!;
  const {rebateCandidateBills}=await import('../../../../../server/src/shared/mistExportRebate');
  state=applyMistCommand(state,{type:'rebate.claim.file',payload:{customsId:customs.id,billIds:rebateCandidateBills(state,customs).map(b=>b.id),filedAt:'2026-10-16',batchRef:'B-1'}} as MistCommand,c).state;
  render();const rebateText=()=>{const table=getByRole(host,'table',{name:'订单实际核算'}),headers=[...table.querySelectorAll('[role="columnheader"]')].map(h=>h.textContent),row=[...table.querySelectorAll('[role="row"]')].find(r=>r.textContent?.includes('SO-G-2026-017'))!;return row.querySelectorAll('[role="cell"],[role="gridcell"]')[headers.indexOf('退税')]!.textContent!;};
  expect(rebateText()).toBe('26,000.00');
  // 服务端按 sensitive:tax_base 掩码后的投影：金额为 0 并标 taxMasked
  state=structuredClone(state);state.exportRebate!.claims=state.exportRebate!.claims.map(x=>({...x,taxable:0,expected:0,taxMasked:true,lines:x.lines.map(l=>({...l,taxable:0,rebate:0}))}));
  act(()=>root.unmount());root=createRoot(host);render();
  expect(rebateText()).toContain('已隐藏');expect(rebateText()).not.toContain('26,000.00');
  expect(host.textContent).toContain('实际毛利（不含退税）');expect(host.textContent).not.toContain('实际毛利 · 含退税');
  const row=[...getByRole(host,'table',{name:'订单实际核算'}).querySelectorAll('[role="row"]')].find(r=>r.textContent?.includes('SO-G-2026-017'))!;await click(row);
  const detail=document.querySelector('[data-order-cost-detail]') as HTMLElement;
  expect(detail.textContent).toContain('已隐藏');expect(detail.textContent).not.toMatch(/应退 [\d,]+/);
  // 整段退税不可读（无 tax:read）
  act(()=>root.unmount());root=createRoot(host);
  act(()=>root.render(<MistRoot><ToastProvider><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite={false} busy={false} run={run} rebate="denied"/></ToastProvider></MistRoot>));
  expect(rebateText()).toContain('无权查看');
});

it('shows 内销不适用 for export rebate in table and drawer for pure domestic orders', async () => {
  state.orders.push({ id: 'dom-order', code: 'SO-DOM-99', customer: '华东品牌商', currency: 'CNY', amount: 11300, tradeScope: 'domestic' } as any);
  state.invoices.push({ id: 'dvi-99', code: 'DVI-2026-099', orderId: 'dom-order', order: 'SO-DOM-99', customer: '华东品牌商', due: '2026-11-30', issuedAt: '2026-10-10', amount: 11300, open: 11300, currency: 'CNY', financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 1300 } as any);
  state.fulfillment.purchases.push({ id: 'po-dom-99', code: 'PO-DOM-99', orderId: 'dom-order', supplier: '国内工厂', state: 'approved', quantity: 100, price: 90.4, currency: 'CNY', kind: 'finished', domain: 'garment' } as any);
  state.payables!.bills.push({ id: 'bill-dom-99', code: 'AP-DOM-99', state: 'open', invoiceType: 'vat-special', supplierId: 's1', supplier: '国内工厂', invoiceNo: 'V-99', invoiceDate: '2026-10-10', currency: 'CNY', amount: 9040, taxAmount: 1040, taxRate: '13%', lines: [{ purchaseId: 'po-dom-99', purchaseCode: 'PO-DOM-99', kind: 'finished', amount: 9040 }], terms: [], due: '2026-11-10', dueBasis: '月结', fileIds: [], note: '', registeredAt: ctx.now, registeredBy: '财务' } as any);
  render();
  const table = getByRole(host, 'table', { name: '订单实际核算' });
  const headers = [...table.querySelectorAll('[role="columnheader"]')].map(h => h.textContent);
  const row = [...table.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('SO-DOM-99'))!;
  const cells = row.querySelectorAll('[role="cell"],[role="gridcell"]');
  expect(cells[headers.indexOf('退税')]!.textContent).toBe('内销不适用');
  expect(cells[headers.indexOf('收入 CNY')]!.textContent).toBe('10,000.00');
  expect(cells[headers.indexOf('采购 CNY')]!.textContent).toBe('8,000.00');
  await click(row);
  const detail = document.querySelector('[data-order-cost-detail="dom-order"]') as HTMLElement;
  expect(detail.textContent).toContain('内销不适用');
  expect(detail.textContent).not.toContain('应退 0.00');
});

it('W28: displays explicit error banners when voiding or converting an expense to payable fails and clears them on close or retry', async () => {
  const supplier = state.market.suppliers[0];
  state = applyMistCommand(state, {
    type: 'cost.expense.register',
    payload: { category: 'freight', vendor: supplier.name, ref: 'FW-ERR-1', date: '2026-10-15', currency: 'USD', amount: 500, scope: 'shipment', shipmentId: state.fulfillment.shipments[0].id, basis: 'volume' },
  } as MistCommand, ctx).state;
  const presented = vi.fn();
  act(() => root.render(<MistRoot><ToastProvider><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={false} run={run} onErrorPresented={presented} /></ToastProvider></MistRoot>));

  // 1) 作废失败显式渲染错误 Banner，不静默吞错
  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  let voidDlg = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  type(getByRole(voidDlg, 'textbox', { name: '作废原因' }), '录错');
  run.mockRejectedValueOnce(new Error('2026-10 已结账，不能作废该月费用'));
  await click(getByRole(voidDlg, 'button', { name: '作废此条' }));
  expect(getByRole(voidDlg, 'alert').textContent).toContain('2026-10 已结账，不能作废该月费用');
  expect(presented).toHaveBeenCalledWith('2026-10 已结账，不能作废该月费用');

  // 关闭再打开清空错误 Banner（脏草稿先触发未保存守卫）
  await click(getByRole(voidDlg, 'button', { name: '取消' }));
  const confirmVoidLeave = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click(getByRole(confirmVoidLeave, 'button', { name: '放弃更改离开' }));
  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  voidDlg = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  expect(queryByRole(voidDlg, 'alert')).toBeNull();
  await click(getByRole(voidDlg, 'button', { name: '取消' }));

  // 2) 转应付失败显式渲染错误 Banner，下次重试成功清空并关闭
  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  const payDlg = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  type(payDlg.querySelector('input[aria-label="付款到期日"]')!, '2026-11-15');
  run.mockRejectedValueOnce(new Error('该供应商的发票号 FW-ERR-1 已登记过'));
  await click(getByRole(payDlg, 'button', { name: '转应付' }));
  expect(getByRole(payDlg, 'alert').textContent).toContain('该供应商的发票号 FW-ERR-1 已登记过');
  expect(presented).toHaveBeenCalledWith('该供应商的发票号 FW-ERR-1 已登记过');

  // 下次操作成功清空错误并关闭弹窗
  run.mockResolvedValueOnce({ result: { id: 'ap-ok' } });
  await click(getByRole(payDlg, 'button', { name: '转应付' }));
  expect(queryByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' })).toBeNull();
});

it('W28: filters inactive and relation-held suppliers from payable conversion dropdown while keeping future-dated paused suppliers selectable', async () => {
  const baseSupplier = state.market.suppliers[0];
  state.market.suppliers = [
    { ...baseSupplier, id: 'sup-active', code: 'SUP-A', name: '正常货代', status: 'active' },
    { ...baseSupplier, id: 'sup-future-paused', code: 'SUP-FP', name: '下月暂停货代', status: 'paused', statusFrom: '2026-11-01' },
    { ...baseSupplier, id: 'sup-paused', code: 'SUP-P', name: '已生效暂停货代', status: 'paused', statusFrom: '2026-10-18' },
    { ...baseSupplier, id: 'sup-blocked', code: 'SUP-B', name: '停用货代', status: 'blocked', statusFrom: '2026-10-01' },
    { ...baseSupplier, id: 'sup-held', code: 'SUP-H', name: '冻结货代', status: 'active' },
  ];
  state.market.relations = [
    ...(state.market.relations || []),
    {
      id: 'rel-held-sup',
      name: '冻结货代',
      category: 'Supplier',
      customerId: '',
      supplierId: 'sup-held',
      country: 'CN',
      address: '',
      aliases: [],
      status: 'active',
      hold: { reason: '合规复查暂停往来', at: ctx.now, actor: '风控' },
      contacts: [],
      createdAt: ctx.now,
      updatedAt: ctx.now,
      note: '',
      fileIds: [],
    } as any,
  ];
  state = applyMistCommand(state, {
    type: 'cost.expense.register',
    payload: { category: 'freight', vendor: '冻结货代', ref: 'FW-HOLD-1', date: '2026-10-15', currency: 'USD', amount: 300, scope: 'shipment', shipmentId: state.fulfillment.shipments[0].id, basis: 'volume' },
  } as MistCommand, ctx).state;
  render();

  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  const payDlg = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  const select = getByRole(payDlg, 'combobox', { name: '收款供应商' }) as HTMLSelectElement;
  const optionValues = [...select.options].map(o => o.value).filter(Boolean);
  expect(optionValues).toEqual(['sup-active', 'sup-future-paused']);
  expect(select.value).toBe('');
});

it('W96: renders — for empty ok totals, rejects non-positive/non-finite expense amounts, disables cancel when busy, guards onDone after unmount, and enforces sync double-click locks', async () => {
  // 1) Empty ok set (remove FX rates) renders — instead of 0.00
  (state as any).fxPeriodRates = [];
  render();
  const revCard = [...host.querySelectorAll('.mist-stat')].find(n => n.textContent?.includes('收入 CNY'))!;
  expect(revCard.textContent).toContain('—');
  expect(revCard.textContent).not.toContain('0.00');
  const marginCard = [...host.querySelectorAll('.mist-stat')].find(n => n.textContent?.includes('实际毛利'))!;
  expect(marginCard.textContent).toContain('—');

  // Restore rates
  (state as any).fxPeriodRates = [{ id: 'fx', currency: 'USD', month: '2026-10', rate: '7.100000' }, { id: 'fx2', currency: 'EUR', month: '2026-10', rate: '7.800000' }];

  // 2) Client-side amount guard blocks 0, -5, NaN, Infinity
  render();
  await click(getByRole(host, 'button', { name: '登记费用' }));
  const dlg = getByRole(document.body, 'dialog', { name: '登记费用' });
  type(getByRole(dlg, 'combobox', { name: '出运' }), state.fulfillment.shipments[0].id);
  for (const bad of ['0', '0.00', '-5', 'NaN', 'Infinity', 'abc']) {
    type(getByRole(dlg, 'textbox', { name: '费用金额' }), bad);
    await click(getByRole(dlg, 'button', { name: '登记并分摊' }));
    expect(getByRole(dlg, 'alert').textContent).toMatch(/费用金额须大于 0|金额须为最多两位小数的非负数/);
    expect(run).not.toHaveBeenCalled();
  }
  for (const badFmt of ['1e3', '0.0001', '+100', '0x10']) {
    type(getByRole(dlg, 'textbox', { name: '费用金额' }), badFmt);
    await click(getByRole(dlg, 'button', { name: '登记并分摊' }));
    expect(getByRole(dlg, 'alert').textContent).toContain('金额须为最多两位小数的非负数');
    expect(run).not.toHaveBeenCalled();
  }

  // 3) Sync double-click lock on RegisterExpense.submit
  let resolveRun!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(resolve => { resolveRun = resolve; }));
  type(getByRole(dlg, 'textbox', { name: '费用金额' }), '100');
  const submitBtn = getByRole(dlg, 'button', { name: '登记并分摊' });
  await act(async () => { submitBtn.click(); submitBtn.click(); });
  expect(run).toHaveBeenCalledTimes(1);

  // 4) Unmount before resolve does not trigger toast/onDone error
  act(() => root.render(<div>已卸载</div>));
  await act(async () => { resolveRun({ result: { id: 'late-ok' } }); });

  // 5) Cancel button disabled while busy={true}
  root.unmount();
  root = createRoot(host);
  act(() => root.render(<MistRoot><ToastProvider><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={false} run={run} /></ToastProvider></MistRoot>));
  await click(getByRole(host, 'button', { name: '登记费用' }));
  act(() => root.render(<MistRoot><ToastProvider><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={true} run={run} /></ToastProvider></MistRoot>));
  const busyDlg = getByRole(document.body, 'dialog', { name: '登记费用' });
  expect((getByRole(busyDlg, 'button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true);
});

it('W96: guards doPayable and doVoid against synchronous double clicks and resets state on workspace switch', async () => {
  const { MistWorkspaceScope } = await import('../../runtime/workspace');
  const supplier = state.market.suppliers[0];
  state = applyMistCommand(state, {
    type: 'cost.expense.register',
    payload: { category: 'freight', vendor: supplier.name, ref: 'FW-LOCK-1', date: '2026-10-15', currency: 'USD', amount: 200, scope: 'shipment', shipmentId: state.fulfillment.shipments[0].id, basis: 'volume' },
  } as MistCommand, ctx).state;

  const makeWs = (id: string) => ({ workspace: { id } } as any);
  const paint = (wsId: string) => act(() => root.render(
    <MistRoot><ToastProvider><MistWorkspaceScope value={makeWs(wsId)}><OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={false} run={run} /></MistWorkspaceScope></ToastProvider></MistRoot>,
  ));

  let resolveVoid!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(resolve => { resolveVoid = resolve; }));
  paint('ws-1');
  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  const voidDlg = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  type(getByRole(voidDlg, 'textbox', { name: '作废原因' }), '重复');
  const voidBtn = getByRole(voidDlg, 'button', { name: '作废此条' });
  await act(async () => { voidBtn.click(); voidBtn.click(); });
  expect(run).toHaveBeenCalledTimes(1);

  // Switch workspace while void is in flight -> dialog closes and late resolve does not toast/throw
  paint('ws-2');
  expect(queryByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ })).toBeNull();
  await act(async () => { resolveVoid({ result: { id: 'voided' } }); });

  // Double-click lock on doPayable
  run.mockClear();
  let resolvePay!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(resolve => { resolvePay = resolve; }));
  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  const payDlg = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  type(payDlg.querySelector('input[aria-label="付款到期日"]')!, '2026-11-15');
  const payBtn = getByRole(payDlg, 'button', { name: '转应付' });
  await act(async () => { payBtn.click(); payBtn.click(); });
  expect(run).toHaveBeenCalledTimes(1);
  await act(async () => { resolvePay({ result: { id: 'ap-1' } }); });
});

it('W96: localizes OrderActualCostPanel labels and separators in en-US', async () => {
  const { setInterfaceLanguage, ensureEnglishCatalogue } = await import('../../../../../services/interfaceLanguage');
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    state = applyMistCommand(state, {
      type: 'cost.expense.register',
      payload: { category: 'freight', vendor: 'DHL', ref: 'FW-EN-1', date: '2026-10-15', currency: 'USD', amount: 300, scope: 'orders', orderIds: [state.orders[0].id, state.orders[1].id], basis: 'equal' },
    } as MistCommand, ctx).state;
    render();
    const expTable = getByRole(host, 'table', { name: /expense ledger/i });
    expect(expTable.textContent).toContain('; ');
    expect(expTable.textContent).not.toContain('；');
    expect(host.textContent).not.toContain('人民币 · ');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('W123 polish: keeps actual cost table, expense ledger, and drawer CostBlock track minimums non-overflowing with wide label/status columns', async () => {
  const parseMinTracks = (table: HTMLElement) => {
    const colsVar = table.style.getPropertyValue('--mist-cols');
    const tokens = colsVar.match(/minmax\([^)]+\)|[^\s]+/g) || [];
    const mins = tokens.map(tok => {
      const mm = tok.match(/^minmax\(\s*(\d+(?:\.\d+)?)px\s*,/);
      if (mm) return Number(mm[1]);
      const px = tok.match(/^(\d+(?:\.\d+)?)px$/);
      if (px) return Number(px[1]);
      return 96;
    });
    return { mins, sum: mins.reduce((a, b) => a + b, 0) + Math.max(0, mins.length - 1) * 14 + 36 };
  };
  state.orders = state.orders.filter(o => (o as any).governance?.contract?.kind !== 'internal');
  state = applyMistCommand(state, {
    type: 'cost.expense.register',
    payload: { category: 'bank', date: '2026-10-15', currency: 'USD', amount: 35, scope: 'shipment', shipmentId: state.fulfillment.shipments[0].id, basis: 'volume' },
  } as MistCommand, ctx).state;
  render();

  // 4-column StatGrid when no internal orders
  expect((host.querySelector('.mist-stats') as HTMLElement).style.getPropertyValue('--mist-stat-cols')).toBe('4');

  const actualTable = getByRole(host, 'table', { name: '订单实际核算' });
  const actualScroll = actualTable.closest('.mist-table-scroll') as HTMLElement;
  expect(Number.parseFloat(actualScroll.style.getPropertyValue('--mist-table-min'))).toBeLessThanOrEqual(940);
  const actualTracks = parseMinTracks(actualTable);
  expect(actualTracks.mins[7]).toBeGreaterThanOrEqual(150);
  expect(actualTracks.sum).toBeLessThanOrEqual(940);

  const expTable = getByRole(host, 'table', { name: '费用台账' });
  const expTracks = parseMinTracks(expTable);
  expect(expTracks.mins[1]).toBeGreaterThanOrEqual(100);
  expect(expTracks.mins[5]).toBeGreaterThanOrEqual(110);
  expect(expTracks.mins[6]).toBeGreaterThanOrEqual(80);
  expect(expTracks.sum).toBeLessThanOrEqual(900);

  const firstRow = getAllByRole(actualTable, 'row')[1];
  await click(firstRow);
  const detail = document.querySelector('[data-order-cost-detail]') as HTMLElement;
  const revTable = getByRole(detail, 'table', { name: '收入' });
  const revTracks = parseMinTracks(revTable);
  expect(revTracks.mins[0]).toBeGreaterThanOrEqual(220);
  expect(revTracks.sum).toBeLessThanOrEqual(524);
});

it('W145: captures opened expectedRevision for register/void/payable, keeps on failure, advances monotonically, honours consumedRevisionRef, and omits invalid revisions', async () => {
  state = applyMistCommand(state, {
    type: 'cost.expense.register',
    payload: { category: 'freight', vendor: state.market.suppliers[0].name, ref: 'FW-LOCK', date: '2026-10-15', currency: 'USD', amount: 120, scope: 'shipment', shipmentId: state.fulfillment.shipments[0].id, basis: 'volume' },
  } as MistCommand, ctx).state;
  const renderRev = (rev?: number) => act(() => root.render(
    <MistRoot><ToastProvider>
      <OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={false} run={run} workspaceRevision={rev} />
    </ToastProvider></MistRoot>,
  ));

  // 1) RegisterExpense: 0 boundary + background bump to 4 + failure retains 0 + monotonic advance from receipt.revision: 6
  renderRev(0);
  await click(getByRole(host, 'button', { name: '登记费用' }));
  const regDialog = getByRole(document.body, 'dialog', { name: '登记费用' });
  type(getByRole(regDialog, 'textbox', { name: '费用金额' }), '50');
  type(getByRole(regDialog, 'combobox', { name: '出运' }), state.fulfillment.shipments[0].id);
  renderRev(4);
  run.mockRejectedValueOnce(new Error('版本冲突'));
  await click(getByRole(regDialog, 'button', { name: '登记并分摊' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cost.expense.register' }), { expectedRevision: 0 });
  run.mockResolvedValueOnce({ revision: 6 });
  await click(getByRole(regDialog, 'button', { name: '登记并分摊' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cost.expense.register' }), { expectedRevision: 0 });

  // 2) Void dialog with regressed prop revision (2 < 6) sends monotonic expectedRevision: 6, missing receipt sets consumed=6
  renderRev(2);
  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  const voidDialog = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  type(getByRole(voidDialog, 'textbox', { name: '作废原因' }), '重复');
  run.mockResolvedValueOnce({});
  await click(getByRole(voidDialog, 'button', { name: '作废此条' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cost.expense.void' }), { expectedRevision: 6 });

  // 3) Payable dialog while prop stays 6 (consumed) omits expectedRevision (single-arg call)
  renderRev(6);
  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  let payDialog = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  type(payDialog.querySelector('input[aria-label="付款到期日"]')!, '2026-11-20');
  run.mockResolvedValueOnce({});
  await click(getByRole(payDialog, 'button', { name: '转应付' }));
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // 4) Strictly greater revision (7 > 6) clears consumedRevisionRef and sends expectedRevision: 7
  renderRev(7);
  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  payDialog = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  type(payDialog.querySelector('input[aria-label="付款到期日"]')!, '2026-11-20');
  run.mockResolvedValueOnce({ revision: 8 });
  await click(getByRole(payDialog, 'button', { name: '转应付' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cost.expense.payable' }), { expectedRevision: 7 });

  // 5) Invalid revision (-1) does NOT roll back ackRevisionRef (8)
  renderRev(-1);
  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  const voidDialog2 = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  type(getByRole(voidDialog2, 'textbox', { name: '作废原因' }), '异常版本不倒退');
  run.mockResolvedValueOnce({ revision: 9 });
  await click(getByRole(voidDialog2, 'button', { name: '作废此条' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cost.expense.void' }), { expectedRevision: 8 });

  // 6) Fresh mount with invalid revision (-1) omits expectedRevision (single-arg call)
  act(() => root.unmount());
  root = createRoot(host);
  renderRev(-1);
  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  const voidDialog3 = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  type(getByRole(voidDialog3, 'textbox', { name: '作废原因' }), '异常版本兼容');
  run.mockResolvedValueOnce({});
  await click(getByRole(voidDialog3, 'button', { name: '作废此条' }));
  expect(run.mock.calls.at(-1)).toHaveLength(1);
});

it('W147: guards RegisterExpense, voiding, and paying dialogs with useUnsavedGuard across cancel/Esc/scrim, revert-to-clean, failure restore, in-flight lock, success release, and scope switch', async () => {
  const { MistWorkspaceScope } = await import('../../runtime/workspace');
  const supplier = state.market.suppliers[0];
  state = applyMistCommand(state, {
    type: 'cost.expense.register',
    payload: { category: 'freight', vendor: supplier.name, ref: 'FW-GUARD', date: '2026-10-15', currency: 'USD', amount: 180, scope: 'shipment', shipmentId: state.fulfillment.shipments[0].id, basis: 'volume' },
  } as MistCommand, ctx).state;
  const pressEsc = async () => {
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
  };
  const clickTopScrim = async () => {
    const scrims = document.querySelectorAll('.mist-scrim');
    await click(scrims[scrims.length - 1]);
  };
  const paintWs = (wsId: string) => act(() => root.render(
    <MistRoot><ToastProvider>
      <MistWorkspaceScope value={{ workspace: { id: wsId, revision: 1 } } as any}>
        <OrderActualCostPanel state={state} asOf="2026-10-18" canWrite busy={false} run={run} />
      </MistWorkspaceScope>
    </ToastProvider></MistRoot>,
  ));

  paintWs('ws-guard-1');

  // --- 1) RegisterExpense ---
  await click(getByRole(host, 'button', { name: '登记费用' }));
  let regDlg = getByRole(document.body, 'dialog', { name: '登记费用' });
  // clean close
  await click(getByRole(regDlg, 'button', { name: '取消' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '登记费用' })).toBeNull();

  // dirty -> revert to clean closes immediately
  await click(getByRole(host, 'button', { name: '登记费用' }));
  regDlg = getByRole(document.body, 'dialog', { name: '登记费用' });
  type(getByRole(regDlg, 'textbox', { name: '费用金额' }), '120');
  type(getByRole(regDlg, 'textbox', { name: '费用金额' }), '');
  await click(getByRole(regDlg, 'button', { name: '取消' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '登记费用' })).toBeNull();

  // dirty cancel / Esc / scrim intercepted -> stay retains draft -> failure restores guard -> in-flight forbids close -> success releases
  await click(getByRole(host, 'button', { name: '登记费用' }));
  regDlg = getByRole(document.body, 'dialog', { name: '登记费用' });
  type(getByRole(regDlg, 'textbox', { name: '费用金额' }), '250');
  type(getByRole(regDlg, 'combobox', { name: '出运' }), state.fulfillment.shipments[0].id);
  await click(getByRole(regDlg, 'button', { name: '取消' }));
  await click(getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }));
  expect((getByRole(regDlg, 'textbox', { name: '费用金额' }) as HTMLInputElement).value).toBe('250');
  await pressEsc();
  await click(getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }));
  await clickTopScrim();
  await click(getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }));

  run.mockRejectedValueOnce(new Error('登记失败'));
  await click(getByRole(regDlg, 'button', { name: '登记并分摊' }));
  expect(getByRole(regDlg, 'alert').textContent).toContain('登记失败');
  // guard restored after failure
  await click(getByRole(regDlg, 'button', { name: '取消' }));
  await click(getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }));

  // in-flight blocks cancel / Esc / scrim
  let resolveReg!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(res => { resolveReg = res; }));
  await click(getByRole(regDlg, 'button', { name: '登记并分摊' }));
  await click(getByRole(regDlg, 'button', { name: '取消' }));
  await pressEsc();
  await clickTopScrim();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(getByRole(document.body, 'dialog', { name: '登记费用' })).toBeTruthy();
  await act(async () => { resolveReg({ revision: 2, result: { id: 'exp-ok' } }); });
  expect(queryByRole(document.body, 'dialog', { name: '登记费用' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // --- 2) voiding ---
  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  let voidDlg = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  // clean close
  await click(getByRole(voidDlg, 'button', { name: '取消' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  voidDlg = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  type(getByRole(voidDlg, 'textbox', { name: '作废原因' }), '重复登记');
  await pressEsc();
  await click(getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }));
  run.mockRejectedValueOnce(new Error('已结账'));
  await click(getByRole(voidDlg, 'button', { name: '作废此条' }));
  await clickTopScrim();
  await click(getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }));
  let resolveVoid!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(res => { resolveVoid = res; }));
  await click(getByRole(voidDlg, 'button', { name: '作废此条' }));
  await pressEsc();
  await clickTopScrim();
  expect(getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ })).toBeTruthy();
  await act(async () => { resolveVoid({ revision: 3, result: { id: 'void-ok' } }); });
  expect(queryByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // --- 3) paying ---
  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  let payDlg = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  // clean close
  await click(getByRole(payDlg, 'button', { name: '取消' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  payDlg = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  type(payDlg.querySelector('input[aria-label="付款到期日"]')!, '2026-12-01');
  await click(getByRole(payDlg, 'button', { name: '取消' }));
  await click(getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }));
  run.mockRejectedValueOnce(new Error('发票号重复'));
  await click(getByRole(payDlg, 'button', { name: '转应付' }));
  await click(getByRole(payDlg, 'button', { name: '取消' }));
  await click(getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }));

  // scope switch releases guard cleanly without leaving orphan confirm dialog
  paintWs('ws-guard-2');
  expect(queryByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // in-flight blocks close then success releases
  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  payDlg = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  type(payDlg.querySelector('input[aria-label="付款到期日"]')!, '2026-12-02');
  let resolvePay!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(res => { resolvePay = res; }));
  await click(getByRole(payDlg, 'button', { name: '转应付' }));
  await pressEsc();
  await clickTopScrim();
  expect(getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' })).toBeTruthy();
  await act(async () => { resolvePay({ revision: 4, result: { id: 'pay-ok' } }); });
  expect(queryByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
});

it('W147 N2: resets RegisterExpense picked/manual and voiding/paying fields back to clean on revert, and ignores double-click in-flight without mis-restoring guard', async () => {
  const supplier = state.market.suppliers[0];
  state = applyMistCommand(state, {
    type: 'cost.expense.register',
    payload: { category: 'freight', vendor: supplier.name, ref: 'FW-N2', date: '2026-10-15', currency: 'USD', amount: 180, scope: 'shipment', shipmentId: state.fulfillment.shipments[0].id, basis: 'volume' },
  } as MistCommand, ctx).state;
  const pressEsc = async () => {
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
  };
  render();

  // 1) RegisterExpense: picked check/uncheck reverts to clean (within orders scope)
  await click(getByRole(host, 'button', { name: '登记费用' }));
  let regDlg = getByRole(document.body, 'dialog', { name: '登记费用' });
  type(getByRole(regDlg, 'combobox', { name: '分摊范围' }), 'orders');
  const firstBox = getByRole(regDlg, 'group', { name: '选择订单' }).querySelector('input[type="checkbox"]')!;
  await click(firstBox);
  await click(firstBox);
  // Switch scope & basis back to initial shipment/volume -> clean
  type(getByRole(regDlg, 'combobox', { name: '分摊范围' }), 'shipment');
  await click(getByRole(regDlg, 'button', { name: '取消' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '登记费用' })).toBeNull();

  // 2) RegisterExpense: manual input fill then clear reverts to clean (keep basis=manual? switch back or check manual filter)
  await click(getByRole(host, 'button', { name: '登记费用' }));
  regDlg = getByRole(document.body, 'dialog', { name: '登记费用' });
  type(getByRole(regDlg, 'combobox', { name: '出运' }), state.fulfillment.shipments[0].id);
  type(getByRole(regDlg, 'combobox', { name: '分摊口径' }), 'manual');
  const manualInput = regDlg.querySelector('input[aria-label$="分摊金额"]') as HTMLInputElement;
  type(manualInput, '50');
  type(manualInput, '');
  type(getByRole(regDlg, 'combobox', { name: '分摊口径' }), 'volume');
  type(getByRole(regDlg, 'combobox', { name: '出运' }), '');
  await click(getByRole(regDlg, 'button', { name: '取消' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '登记费用' })).toBeNull();

  // 3) voiding: type then clear reverts to clean; double-click in-flight does not restore guard prematurely
  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  let voidDlg = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  type(getByRole(voidDlg, 'textbox', { name: '作废原因' }), '临时');
  type(getByRole(voidDlg, 'textbox', { name: '作废原因' }), '');
  await click(getByRole(voidDlg, 'button', { name: '取消' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  await click(getByRole(host, 'button', { name: '作废此条 FY-2026-0001' }));
  voidDlg = getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ });
  type(getByRole(voidDlg, 'textbox', { name: '作废原因' }), '双击锁');
  let resolveVoid!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(res => { resolveVoid = res; }));
  const voidBtn = getByRole(voidDlg, 'button', { name: '作废此条' });
  await act(async () => { voidBtn.click(); voidBtn.click(); });
  expect(run).toHaveBeenCalledTimes(1);
  await pressEsc();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(getByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ })).toBeTruthy();
  await act(async () => { resolveVoid({ revision: 2, result: { id: 'void-n2' } }); });
  expect(queryByRole(document.body, 'dialog', { name: /作废 FY-2026-0001/ })).toBeNull();

  // 4) paying: edit invoiceNo then revert back to original reverts to clean; double-click in-flight keeps guard released on success
  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  let payDlg = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  const invInput = getByRole(payDlg, 'textbox', { name: '发票号' }) as HTMLInputElement;
  const origInv = invInput.value;
  type(invInput, 'FW-CHANGED');
  type(invInput, origInv);
  await click(getByRole(payDlg, 'button', { name: '取消' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  await click(getByRole(host, 'button', { name: '转应付 FY-2026-0001' }));
  payDlg = getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' });
  type(payDlg.querySelector('input[aria-label="付款到期日"]')!, '2026-12-10');
  let resolvePay!: (v: unknown) => void;
  run.mockReset();
  run.mockImplementationOnce(() => new Promise(res => { resolvePay = res; }));
  const payBtn = getByRole(payDlg, 'button', { name: '转应付' });
  await act(async () => { payBtn.click(); payBtn.click(); });
  expect(run).toHaveBeenCalledTimes(1);
  await pressEsc();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(getByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' })).toBeTruthy();
  await act(async () => { resolvePay({ revision: 3, result: { id: 'pay-n2' } }); });
  expect(queryByRole(document.body, 'dialog', { name: '转应付 FY-2026-0001' })).toBeNull();
});

it('W177: marks internal supply markup hidden and avoids silent inflated margins when profitHidden is true', async () => {
  state.orders.push(
    {
      id: 'int-fab-src',
      code: 'SO-F-INT-1',
      customer: '成衣 / 接收人',
      currency: 'CNY',
      amount: 1000,
      governance: {
        status: 'approved',
        contract: { kind: 'internal', internalSupply: { group: 'garment', receiverId: 'u-recv' } },
      },
    } as any,
    {
      id: 'gar-recv',
      code: 'SO-G-RECV-1',
      customer: '客户乙',
      currency: 'CNY',
      amount: 5000,
      governance: { status: 'approved', contract: { kind: 'external' } },
    } as any,
  );
  state.internalFabricAllocations = [
    {
      id: 'alloc-1',
      orderId: 'gar-recv',
      lineId: 'gl-1',
      fabricOrderId: 'int-fab-src',
      fabricLineId: 'fl-1',
      metres: '50',
      status: 'active',
      revision: 1,
      updatedAt: ctx.now,
      updatedBy: 'u-1',
      updatedByName: '业务',
      history: [],
    },
  ] as any;
  state.fulfillment.purchases.push(
    {
      id: 'po-fab-src',
      code: 'PO-F-SRC',
      orderId: 'int-fab-src',
      supplier: '面料厂',
      state: 'approved',
      quantity: 50,
      price: 20,
      currency: 'CNY',
      kind: 'material',
      domain: 'fabric',
    } as any,
    {
      id: 'po-gar-cmt',
      code: 'PO-G-CMT',
      orderId: 'gar-recv',
      supplier: '成衣厂',
      state: 'approved',
      quantity: 100,
      price: 15,
      currency: 'CNY',
      kind: 'processing',
      domain: 'garment',
    } as any,
  );

  act(() => root.unmount());
  root = createRoot(host);
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <OrderActualCostPanel state={state} asOf="2026-10-18" canWrite={false} busy={false} run={run} profitHidden />
        </ToastProvider>
      </MistRoot>,
    ),
  );

  // Banner and summary StatCard must indicate markup is hidden rather than silently displaying inflated margin
  expect(host.querySelector('[data-internal-markup-hidden]')?.textContent).toContain('内部加成率：已隐藏');
  const marginStat = [...host.querySelectorAll('.mist-stat')].find(n => n.textContent?.includes('实际毛利'));
  expect(marginStat?.textContent).toContain('已隐藏');

  // Affected garment order row hides margin & rate in table and drawer
  const table = getByRole(host, 'table', { name: '订单实际核算' });
  const headers = [...table.querySelectorAll('[role="columnheader"]')].map(h => h.textContent);
  const garRow = [...table.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('SO-G-RECV-1'))!;
  const garCells = garRow.querySelectorAll('[role="cell"],[role="gridcell"]');
  expect(garCells[headers.findIndex(h => h?.includes('实际毛利'))]!.textContent).toBe('已隐藏');
  expect(garCells[headers.indexOf('毛利率')]!.textContent).toBe('已隐藏');

  await click(garRow);
  const garDetail = document.querySelector('[data-order-cost-detail="gar-recv"]') as HTMLElement;
  expect(garDetail.textContent).toContain('内部加成率');
  expect(garDetail.textContent).toContain('已隐藏');

  // Internal supply source order drawer shows 内部加成率: 已隐藏 instead of silently dropping internalSale
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  const fabRow = [...table.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('SO-F-INT-1'))!;
  await click(fabRow);
  const fabDetail = document.querySelector('[data-order-cost-detail="int-fab-src"]') as HTMLElement;
  expect(fabDetail.textContent).toContain('内部加成率');
  expect(fabDetail.textContent).toContain('已隐藏');

  // Authorized viewer (profitHidden=false) sees no hidden banner and sees numeric markup/margin
  act(() => root.unmount());
  root = createRoot(host);
  state.orders.find(o => o.id === 'int-fab-src')!.governance!.contract.internalSupply!.markupPercent = 10;
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <OrderActualCostPanel state={state} asOf="2026-10-18" canWrite={false} busy={false} run={run} profitHidden={false} />
        </ToastProvider>
      </MistRoot>,
    ),
  );
  expect(host.querySelector('[data-internal-markup-hidden]')).toBeNull();
  const authMarginStat = [...host.querySelectorAll('.mist-stat')].find(n => n.textContent?.includes('实际毛利'));
  expect(authMarginStat?.textContent).not.toContain('已隐藏');

  // Direct caller passing UNMASKED state (with markupPercent=10 & internalSale & mk: cost line) + profitHidden={true}
  // must STILL strip mk: rows and hide internalSale in drawer!
  const { financialMaterialCostBasis } = await import('../../../../../server/src/shared/mistInternalFabric');
  const unmaskedBasis = [
    ...financialMaterialCostBasis(state).filter(row => row.purchaseId !== 'po-fab-src'),
    { purchaseId: 'po-fab-src', weights: [{ orderId: 'gar-recv', weight: '1' }] },
  ];
  act(() => root.unmount());
  root = createRoot(host);
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <OrderActualCostPanel state={state} asOf="2026-10-18" canWrite={false} busy={false} run={run} profitHidden materialCostBasis={unmaskedBasis} />
        </ToastProvider>
      </MistRoot>,
    ),
  );
  const unmaskedTable = getByRole(host, 'table', { name: '订单实际核算' });
  const garRow2 = [...unmaskedTable.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('SO-G-RECV-1'))!;
  await click(garRow2);
  const garDetail2 = document.querySelector('[data-order-cost-detail="gar-recv"]') as HTMLElement;
  expect(garDetail2.textContent).not.toContain('面料组利润');
  expect(garDetail2.textContent).not.toContain('加成 10%');
  expect(garDetail2.textContent).toContain('内部加成率');
  expect(garDetail2.textContent).toContain('已隐藏');

  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  const fabRow2 = [...unmaskedTable.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('SO-F-INT-1'))!;
  await click(fabRow2);
  const fabDetail2 = document.querySelector('[data-order-cost-detail="int-fab-src"]') as HTMLElement;
  expect(fabDetail2.textContent).not.toContain('内部收入');
  expect(fabDetail2.textContent).not.toContain('内部利润');
  expect(fabDetail2.textContent).not.toContain('10%');
  expect(fabDetail2.textContent).toContain('内部加成率');
  expect(fabDetail2.textContent).toContain('已隐藏');
});

it('W181-B: masks purchaseCny, mixed-row purchase StatCard, internal cost with mk:, and CSV/XLSX exports when profitHidden while keeping authorized viewer intact', async () => {
  const ModuleWorkbench = await import('./ModuleWorkbench');
  const csvSpy = vi.spyOn(ModuleWorkbench, 'downloadModuleCsv').mockImplementation(() => {});
  const xlsxSpy = vi.spyOn(ModuleWorkbench, 'downloadModuleXlsx').mockImplementation(() => {});
  try {
    state = structuredClone(state);
    state.orders = [
      {
        id: 'ord-normal',
        code: 'SO-N-001',
        customer: '普通客户',
        currency: 'CNY',
        amount: 2000,
        state: '生产中',
        governance: { status: 'approved', contract: { kind: 'external' } },
      } as any,
      {
        id: 'int-fab-src',
        code: 'SO-F-INT-B',
        customer: '成衣组',
        currency: 'CNY',
        amount: 0,
        state: '备料',
        governance: {
          status: 'approved',
          contract: {
            kind: 'internal',
            internalSupply: { group: 'garment', receiverId: 'u-recv', markupPercent: 10 },
          },
        },
      } as any,
      {
        id: 'gar-recv',
        code: 'SO-G-RECV-B',
        customer: 'Acme',
        currency: 'CNY',
        amount: 5000,
        state: '生产中',
        governance: { status: 'approved', contract: { kind: 'external' } },
      } as any,
      {
        id: 'int-recv',
        code: 'SO-I-RECV-B',
        customer: '研发打样组',
        currency: 'CNY',
        amount: 0,
        state: '备料',
        governance: { status: 'approved', contract: { kind: 'internal' } },
      } as any,
    ];
    state.fulfillment.purchases = [
      {
        id: 'po-norm',
        code: 'PO-N-1',
        orderId: 'ord-normal',
        supplier: '常规厂',
        state: 'approved',
        quantity: 10,
        price: 50,
        currency: 'CNY',
        kind: 'finished',
        domain: 'garment',
      } as any,
      {
        id: 'po-fab-src',
        code: 'PO-F-SRC',
        orderId: 'int-fab-src',
        supplier: '面料厂',
        state: 'approved',
        quantity: 100,
        price: 20,
        currency: 'CNY',
        kind: 'material',
        domain: 'fabric',
      } as any,
      {
        id: 'po-gar-cmt',
        code: 'PO-G-CMT',
        orderId: 'gar-recv',
        supplier: '成衣厂',
        state: 'approved',
        quantity: 100,
        price: 15,
        currency: 'CNY',
        kind: 'processing',
        domain: 'garment',
      } as any,
    ];
    // 50% of po-fab-src (1000) goes to gar-recv (+100 markup => 2600 purchaseCny), 50% (1000) goes to int-recv (+100 markup => 1100 costCny)
    const unmaskedBasis = [
      { purchaseId: 'po-fab-src', weights: [{ orderId: 'gar-recv', weight: '1' }, { orderId: 'int-recv', weight: '1' }] },
    ];
    const renderView = (profitHidden: boolean) => act(() => root.render(
      <MistRoot><ToastProvider>
        <OrderActualCostPanel state={state} asOf="2026-10-18" canWrite={false} busy={false} run={run} profitHidden={profitHidden} materialCostBasis={unmaskedBasis} />
      </ToastProvider></MistRoot>,
    ));

    // 1) Unauthorized viewer (profitHidden=true) with unmasked state & mixed rows
    renderView(true);
    const purStat = [...host.querySelectorAll('.mist-stat')].find(n => n.textContent?.includes('采购成本'))!;
    expect(purStat.textContent).toContain('已隐藏');
    expect(purStat.textContent).not.toContain('3,100.00');
    expect(purStat.textContent).not.toContain('3,000.00');
    const intStat = [...host.querySelectorAll('.mist-stat')].find(n => n.textContent?.includes('内部订单成本'))!;
    expect(intStat.textContent).toContain('已隐藏');
    expect(intStat.textContent).not.toContain('1,100.00');
    expect(intStat.textContent).not.toContain('1,000.00');

    const table = getByRole(host, 'table', { name: '订单实际核算' });
    const headers = [...table.querySelectorAll('[role="columnheader"]')].map(h => h.textContent);
    const purIdx = headers.indexOf('采购 CNY');
    const marginIdx = headers.findIndex(h => h?.includes('实际毛利'));
    const rateIdx = headers.indexOf('毛利率');
    const normRow = [...table.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('SO-N-001'))!;
    const garRow = [...table.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('SO-G-RECV-B'))!;
    const intRecvRow = [...table.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('SO-I-RECV-B'))!;
    expect(normRow.querySelectorAll('[role="cell"],[role="gridcell"]')[purIdx]!.textContent).toBe('500.00');
    expect(garRow.querySelectorAll('[role="cell"],[role="gridcell"]')[purIdx]!.textContent).toBe('已隐藏');
    expect(garRow.querySelectorAll('[role="cell"],[role="gridcell"]')[marginIdx]!.textContent).toBe('已隐藏');
    expect(garRow.querySelectorAll('[role="cell"],[role="gridcell"]')[rateIdx]!.textContent).toBe('已隐藏');
    expect(intRecvRow.querySelectorAll('[role="cell"],[role="gridcell"]')[purIdx]!.textContent).toBe('已隐藏');
    expect(intRecvRow.querySelectorAll('[role="cell"],[role="gridcell"]')[marginIdx]!.textContent).toBe('已隐藏');

    // Internal consumer drawer hides 实际成本 and strips mk: lines
    await click(intRecvRow);
    const intDetail = document.querySelector('[data-order-cost-detail="int-recv"]') as HTMLElement;
    expect(intDetail.textContent).toContain('实际成本');
    expect(intDetail.textContent).toContain('已隐藏');
    expect(intDetail.textContent).not.toContain('1,100.00');
    expect(intDetail.textContent).not.toContain('面料组利润');
    expect(intDetail.textContent).not.toContain('加成 10%');

    // CSV & XLSX exports mask affected rows' purchaseCny & margins
    await click(getByRole(host, 'button', { name: '导出 CSV' }));
    await click(getByRole(host, 'button', { name: '导出 Excel' }));
    const csvRows = csvSpy.mock.calls[0][2] as unknown[][];
    const xlsxRows = xlsxSpy.mock.calls[0][1][0].rows as unknown[][];
    for (const exported of [csvRows, xlsxRows]) {
      const eNorm = exported.find(r => r[0] === 'SO-N-001')!;
      const eGar = exported.find(r => r[0] === 'SO-G-RECV-B')!;
      const eInt = exported.find(r => r[0] === 'SO-I-RECV-B')!;
      expect(eNorm[4]).toBe(500);
      expect(eGar[4]).toBe('已隐藏');
      expect(eGar[7]).toBe('已隐藏');
      expect(eGar[8]).toBe('已隐藏');
      expect(eGar[9]).toBe('已隐藏');
      expect(eInt[4]).toBe('已隐藏');
    }

    // 2) Authorized viewer (profitHidden=false) keeps full numbers everywhere
    csvSpy.mockClear();
    xlsxSpy.mockClear();
    renderView(false);
    const authPurStat = [...host.querySelectorAll('.mist-stat')].find(n => n.textContent?.includes('采购成本'))!;
    expect(authPurStat.textContent).toContain('3,100.00');
    const authIntStat = [...host.querySelectorAll('.mist-stat')].find(n => n.textContent?.includes('内部订单成本'))!;
    expect(authIntStat.textContent).toContain('1,100.00');
    const authTable = getByRole(host, 'table', { name: '订单实际核算' });
    const authGarRow = [...authTable.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('SO-G-RECV-B'))!;
    expect(authGarRow.querySelectorAll('[role="cell"],[role="gridcell"]')[purIdx]!.textContent).toBe('2,600.00');
    await click(getByRole(host, 'button', { name: '导出 CSV' }));
    const authCsvGar = (csvSpy.mock.calls[0][2] as unknown[][]).find(r => r[0] === 'SO-G-RECV-B')!;
    expect(authCsvGar[4]).toBe(2600);
  } finally {
    csvSpy.mockRestore();
    xlsxSpy.mockRestore();
  }
});

it('W181-B: preserves colliding business labels in en-US and separates local validation errors from raw server errors', async () => {
  const { setInterfaceLanguage, ensureEnglishCatalogue } = await import('../../../../../services/interfaceLanguage');
  try {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    state = structuredClone(state);
    state.market.suppliers = [
      { ...state.market.suppliers[0], id: 'sup-col', code: '确认关闭', name: '确认关闭', status: 'active' },
    ];
    state.fulfillment.shipments = [
      { ...state.fulfillment.shipments[0], id: 'ship-col', code: 'SHP-COL', customer: '确认关闭', state: 'departed', lines: [{ orderId: state.orders[0].id, lineId: state.orderLines[0]?.id || 'l1', quantity: 1 }] } as any,
    ];
    state.orders = [
      { ...state.orders[0], id: 'ord-col', code: 'SO-COL', customer: '确认关闭', currency: 'USD', governance: { status: 'approved', contract: { kind: 'external' } } } as any,
    ];
    state = applyMistCommand(state, {
      type: 'cost.expense.register',
      payload: { category: 'freight', vendor: '确认关闭', ref: 'FW-COL', date: '2026-10-15', currency: 'USD', amount: 120, scope: 'orders', orderIds: ['ord-col'], basis: 'equal' },
    } as MistCommand, ctx).state;
    render();

    // 1) Payable dialog: supplier select preserves colliding business label while placeholder translates; server error stays verbatim
    const payBtn = [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label')?.includes('FY-2026-0001') && /payable|AP|转应付/i.test(b.getAttribute('aria-label') || ''))!;
    await click(payBtn);
    const payDlg = getByRole(document.body, 'dialog', { name: /FY-2026-0001/i });
    const supSelect = payDlg.querySelector('select') as HTMLSelectElement;
    expect(supSelect.options[0].textContent).not.toBe('选择供应商');
    expect(supSelect.options[1].textContent).toBe('确认关闭 · 确认关闭');
    expect(supSelect.options[1].textContent).not.toContain('Confirm close');
    type(payDlg.querySelector('input[type="date"]')!, '2026-11-15');
    run.mockRejectedValueOnce(new Error('确认关闭'));
    const paySubmit = [...payDlg.querySelectorAll('button')].find(b => b.getAttribute('data-variant') === 'primary')!;
    await click(paySubmit);
    const payAlert = getByRole(payDlg, 'alert');
    expect(payAlert.textContent).toContain('Action could not be completed');
    expect(payAlert.textContent).toContain('确认关闭');
    expect(payAlert.textContent).not.toContain('Confirm close');
    await click([...payDlg.querySelectorAll('button')].find(b => b.getAttribute('data-variant') !== 'primary')!);
    const discardPayDlg = [...document.body.querySelectorAll('[role="dialog"]')].find(d => d !== payDlg)!;
    await click([...discardPayDlg.querySelectorAll('button')].find(b => b.getAttribute('data-variant') === 'danger' || /discard|leave/i.test(b.textContent || ''))!);

    // 2) Void dialog: server error stays verbatim under translated title
    const voidBtn = [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label')?.includes('FY-2026-0001') && /void|作废/i.test(b.getAttribute('aria-label') || ''))!;
    await click(voidBtn);
    const voidDlg = getByRole(document.body, 'dialog', { name: /FY-2026-0001/i });
    type(getByRole(voidDlg, 'textbox'), 'dup');
    run.mockRejectedValueOnce(new Error('确认关闭'));
    await click([...voidDlg.querySelectorAll('button')].find(b => b.getAttribute('data-variant') === 'danger')!);
    const voidAlert = getByRole(voidDlg, 'alert');
    expect(voidAlert.textContent).toContain('Action could not be completed');
    expect(voidAlert.textContent).toContain('确认关闭');
    expect(voidAlert.textContent).not.toContain('Confirm close');
    await click([...voidDlg.querySelectorAll('button')].find(b => b.getAttribute('data-variant') !== 'danger')!);
    const discardDlg = [...document.body.querySelectorAll('[role="dialog"]')].find(d => d !== voidDlg)!;
    await click([...discardDlg.querySelectorAll('button')].find(b => b.getAttribute('data-variant') === 'danger' || /discard|leave/i.test(b.textContent || ''))!);

    // 3) RegisterExpense dialog: shipment Select preserveLabel, order Checkbox verbatim, local validation translated, server error verbatim
    const regOpen = [...host.querySelectorAll('button')].find(b => b.getAttribute('data-variant') === 'primary')!;
    await click(regOpen);
    const regDlg = getByRole(document.body, 'dialog');
    const selects = [...regDlg.querySelectorAll('select')];
    const shipSelect = selects.at(-1)!;
    expect(shipSelect.options[0].textContent).not.toBe('请选择出运');
    expect(shipSelect.options[1].textContent).toBe('SHP-COL · 确认关闭');
    expect(shipSelect.options[1].textContent).not.toContain('Confirm close');
    type(shipSelect, 'ship-col');

    const amountInput = regDlg.querySelector('input[inputmode="decimal"]') as HTMLInputElement;
    type(amountInput, '0');
    const regSubmit = [...regDlg.querySelectorAll('button')].find(b => b.getAttribute('data-variant') === 'primary')!;
    await click(regSubmit);
    expect(getByRole(regDlg, 'alert').textContent).toContain('Expense amount must be greater than 0');

    type(amountInput, '10');
    run.mockRejectedValueOnce(new Error('确认关闭'));
    await click(regSubmit);
    const regAlert = getByRole(regDlg, 'alert');
    expect(regAlert.textContent).toContain('Action could not be completed');
    expect(regAlert.textContent).toContain('确认关闭');
    expect(regAlert.textContent).not.toContain('Confirm close');
    expect(regAlert.textContent).not.toContain('Expense amount must be greater than 0');

    // Switch scope to orders and verify Checkbox label preserves colliding customer name
    const scopeSelect = selects[2];
    type(scopeSelect, 'orders');
    const orderCheckbox = regDlg.querySelector('label.mist-check') as HTMLElement;
    expect(orderCheckbox.textContent).toBe('SO-COL · 确认关闭 · USD');
    expect(orderCheckbox.textContent).not.toContain('Confirm close');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});
