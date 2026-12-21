// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { getAllByRole, getByRole, getByLabelText, getByText, queryByRole, queryAllByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { createMistState, applyMistCommand } from '../../../../server/src/shared/mistWorkspace';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import { PAYMENT_REQUEST_SCOPES, SETTLEMENT_SCOPES, payableSources } from '../../../../server/src/shared/mistPayables';
import { fabricStagedFixture } from '../../../../server/src/mist/__tests__/fabricStaged';
import { Nav } from '../nav';
const store = vi.hoisted(() => ({ value: null as any }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => store.value }));
vi.mock('../runtime/auth', () => { const useMistSession = () => ({ canAccessView: () => store.value?.canAccessSuppliers !== false, user:{id:store.value?.userId||'finance'}, hasPermission: (scope: string) => store.value?.canWrite !== false && (!store.value?.permissions || store.value.permissions.includes(scope)) }); return { useMistSession, useOptionalMistSession: useMistSession }; });
import { FinancePayables, apMoney, apUnitPrice, termsPrepayment } from './FinancePayables';
import { DeductionList, BillLinkDialog, PrepaymentMoveDialog } from './FinanceCloseout';
import { SettlementSubmitDialog, SettlementConfirmDialog } from './FinanceSettlements';
import { AdvanceRequestDialog, BackfillDialog, PayingAccountField, PlanLinkDialog } from './FinancePayments';
import { SupplierInvoiceTypeDialog } from './SupplierInvoiceTypeDialog';
import { signPads } from '../runtime/signTestUtils';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root, route: { view: string; id?: string; section?: string };
const go = vi.fn();
let day = platformBusinessDate(new Date());
function render() { act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() } as any}>{store.value.shellError&&store.value.error&&<div role="alert">{store.value.error}</div>}<FinancePayables /></Nav.Provider></ToastProvider></MistRoot>)); }
const click = async (name: string | RegExp, scope: HTMLElement = document.body) => { await act(async () => (getAllByRole(scope, 'button', { name })[0] as HTMLButtonElement).click()); };
function input(label: string, value: string) { const c = getByLabelText(document.body, label) as HTMLInputElement; act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(c, value); c.dispatchEvent(new Event('input', { bubbles: true })); }); }
function select(label: string, value: string) { const c = getByLabelText(document.body, label) as HTMLSelectElement; act(() => { c.value = value; c.dispatchEvent(new Event('change', { bubbles: true })); }); }
let po: any, ctx: any;
beforeEach(() => {
  const nowIso = new Date().toISOString();
  day = platformBusinessDate(new Date(nowIso));
  let serial = 0; const context = ctx = { id: () => `ui-${++serial}`, actorName: '财务', actorId: 'finance', now: nowIso, authority: { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['manager'], pay_gt5: ['manager'], pay_new_supplier: ['director'] } } };
  const state = createMistState(context, 'demo'); state.payables!.bills = []; /* 演示自带出口退税专票；本组从没有票据开始 */ po = state.fulfillment.purchases[0];
  store.value = { state, workspace: { id: 'space', supportsSignedSettlementAllowance: true }, loading: false, saving: false, pending: null, run: vi.fn(async (command: any) => { const r = applyMistCommand(store.value.state, command, context); store.value.state = r.state; render(); return { requestId: 'req', revision: 1, result: r.result }; }) };
  go.mockReset(); route = { view: 'payment-vouchers', section: 'payables' };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

function disputedSettlement(withFile = true) {
 const s = store.value.state, id = 'deduction-st';
 s.files.push({id:'allowance-file',name:'factory-allowance.txt',mimeType:'text/plain',size:4,storageKey:'unit/allowance',createdAt:ctx.now});
 s.fulfillment.receipts = [{id:'allowance-rc',purchaseId:po.id,quantity:2400,rejected:0,destination:'warehouse',location:'嘉兴仓',date:day,evidence:'准确收货',fileIds:[],actor:'仓库',createdAt:ctx.now}];po.received=2400;
 s.fulfillment.qcTasks.push({id:'allowance-qc',code:'QC-ALLOWANCE',kind:'production',domain:'fabric',source:{kind:'orderLine',orderId:po.orderId,lineId:po.lineId},state:'reported',reportIds:['qc-report'],dispositions:[{id:'allowance-decision',kind:'chargeback',reportId:'qc-report',status:'open',amount:500,purchaseId:po.id,fileIds:withFile?['allowance-file']:[],note:'供方书面折让'}]});
 s.payables.settlements=[{id,code:'ST-ALLOWANCE',purchaseId:po.id,purchaseCode:po.code,supplierId:po.supplierId,supplier:po.supplier,currency:po.currency,unit:po.unit,price:po.price,receiptIds:['allowance-rc'],quantity:2400,rejected:0,amount:111600,final:true,disputes:[{description:'供方书面质量折让',amount:500,qcDispositionId:'allowance-decision'}],note:'按实际收货结算',fileIds:[],state:'pending',submitterId:'sales',submittedBy:'业务员',submittedAt:ctx.now}];
 route={view:'payment-vouchers',section:'payables',id};render();return id;
}
function reviewNote(value:string) { const node=getByLabelText(document.body,'复核意见') as HTMLTextAreaElement;act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}));}); }
it('确认扣款须核金额、原件和新签字，开票默认使用扣后净额',async()=>{
 const id=disputedSettlement();await click('确认结算');let cd=dialog('确认结算');
 // B5：争议必须逐笔决定；未决定时不能确认。
 expect(cd.textContent).toContain('还有 1 笔争议未作决定');await click('确认结算',cd);expect(cd.textContent).toContain('未作决定');
 select('供方书面质量折让 决定','adopted');expect((getByLabelText(cd,'价款折让金额') as HTMLInputElement).value).toBe('500');
 input('价款折让金额','500.01');await click('确认结算',cd);expect(cd.textContent).toMatch(/扣款.*超过/);expect((getByLabelText(cd,'价款折让金额') as HTMLInputElement).value).toBe('500.01');
 input('价款折让金额','500');expect(cd.textContent).toContain('factory-allowance.txt');reviewNote('已核对供方书面折让500元，按扣后111100元结算');expect(cd.textContent).toContain('111,100.00 CNY');await click('确认结算',cd);expect(cd.textContent).toContain('请先手写签字');
 await signPads(cd);await click('确认结算',cd);expect(store.value.state.payables.settlements.find((x:any)=>x.id===id)).toMatchObject({state:'confirmed',amount:111600,confirmation:{deductionAmount:500,deductionFileIds:['allowance-file'],prepaymentApplied:0}});
 await click('按结算登记票据');cd=dialog('登记供应商票据');expect((getByLabelText(cd,po.code+' 本票金额') as HTMLInputElement).value).toBe('111100');
});
it('不采纳的争议须写理由，按全额确认时记录逐笔决定',async()=>{
 const id=disputedSettlement();await click('确认结算');const cd=dialog('确认结算');
 select('供方书面质量折让 决定','declined');await click('确认结算',cd);expect(cd.textContent).toContain('不采纳的争议须写明理由');
 input('供方书面质量折让 不采纳理由','供应商未书面同意，本次不扣');
 reviewNote('按实收全额确认');await signPads(cd);await click('确认结算',cd);
 const st=store.value.state.payables.settlements.find((x:any)=>x.id===id);
 expect(st).toMatchObject({state:'confirmed',confirmation:{disputeDecisions:[{decision:'declined',reason:'供应商未书面同意，本次不扣'}]}});
 expect(st.confirmation.deductionAmount).toBeUndefined();
 expect(host.textContent).toContain('不采纳');
});
it('扣款缺原件时保留财务输入并拒绝确认',async()=>{
 disputedSettlement(false);await click('确认结算');const cd=dialog('确认结算');input('价款折让金额','500');reviewNote('金额正确但还未取得书面原件');await click('确认结算',cd);expect(cd.textContent).toMatch(/扣款.*(原件|文件|依据)/);expect(store.value.state.payables.settlements[0].state).toBe('pending');expect((getByLabelText(cd,'价款折让金额') as HTMLInputElement).value).toBe('500');
});
it('服务未声明价款折让能力时不提交已填写的折让，不让旧服务忽略金额',async()=>{
 disputedSettlement();await click('确认结算');const cd=dialog('确认结算');input('价款折让金额','500');reviewNote('供方已同意价款折让');
 delete store.value.workspace.supportsSignedSettlementAllowance;render();expect((getByLabelText(cd,'价款折让金额') as HTMLInputElement).disabled).toBe(true);await click('确认结算',cd);
 expect(cd.textContent).toContain('请更新服务后再确认价款折让');expect(store.value.run).not.toHaveBeenCalled();expect(store.value.state.payables.settlements[0].state).toBe('pending');
 store.value.workspace.supportsSignedSettlementAllowance=true;render();expect((getByLabelText(cd,'价款折让金额') as HTMLInputElement).disabled).toBe(false);expect((getByLabelText(cd,'价款折让金额') as HTMLInputElement).value).toBe('500');
});

it('requires an explicit no-compensation basis before closing a disposal review',async()=>{
 store.value.workspace.financialDisposals=[{returnId:'ret',purchaseId:'p',purchaseCode:'PO-1',supplier:'供应商',quantity:2,unit:'米',currency:'CNY',referenceAmount:32,decision:'scrap',disposalEvidence:'实际报废',report:'QC-1',settlementConfirmed:true,noRecovery:{actor:'主管',evidence:'确认不追偿'}}];
 store.value.run=vi.fn(async()=>({result:{id:'r'}}));render();await click('核对');
 const dialog=getByRole(document.body,'dialog',{name:'核对退料财务处理'});expect(dialog.textContent).toContain('原采购成本和结算不变');
 expect((getByRole(dialog,'button',{name:'确认'}) as HTMLButtonElement).disabled).toBe(true);
 const area=getByLabelText(dialog,'核对依据') as HTMLTextAreaElement;act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(area,'核对处理依据');area.dispatchEvent(new Event('input',{bubbles:true}));});
 await click('确认',dialog);expect(store.value.run).toHaveBeenCalledWith({type:'payable.disposal.review',payload:{returnId:'ret',evidence:'核对处理依据'}});
});

it('shows a recovery decision and keeps review disabled until the source settlement is confirmed',async()=>{
 const recovery={id:'rec',actorId:'manager',actor:'主管',at:ctx.now,amount:25,currency:'CNY',reason:'向供应商追偿'};
 store.value.workspace.financialDisposals=[{returnId:'ret',purchaseId:'p',purchaseCode:'PO-1',supplier:'供应商',quantity:2,unit:'米',currency:'CNY',referenceAmount:32,decision:'recovery',disposalDecision:'scrap',decisionAmount:25,recovery,disposalEvidence:'实际报废',report:'QC-1',settlementConfirmed:false}];
 render();const table=getByRole(document.body,'table',{name:'退料财务核对'});
 expect(table.textContent).toContain('报废 2 米');expect(table.textContent).toContain('待结算确认');
 expect((getByRole(table,'button',{name:'核对'}) as HTMLButtonElement).disabled).toBe(true);
 store.value.workspace.financialDisposals[0].settlementConfirmed=true;store.value.run=vi.fn(async()=>({result:{id:'r'}}));render();
 await click('核对');const dialog=getByRole(document.body,'dialog',{name:'核对退料财务处理'});
 expect(dialog.textContent).toContain('追偿');expect(dialog.textContent).toContain('下一次结算列入争议');
});

it('opens the purchaser work item at its fixed contract without selecting receipts or final settlement on their behalf',async()=>{
  prepaidWithReceipt();store.value.userId='sales';store.value.permissions=[SETTLEMENT_SCOPES.submit];route.id=po.id;const before=structuredClone(store.value.state);render();
  const form=getByRole(document.body,'dialog',{name:'提交结算'}),contract=getByLabelText(form,'结算合同') as HTMLSelectElement;
  expect(contract.value).toBe(po.id);expect(contract.disabled).toBe(true);expect([...contract.options].every(o=>!o.value||o.value===po.id)).toBe(true);
  expect([...form.querySelectorAll('input[type="checkbox"]')].every(e=>!(e as HTMLInputElement).checked)).toBe(true);expect(store.value.state).toEqual(before);expect(store.value.run).not.toHaveBeenCalled();
  await click('取消',form);expect(go).toHaveBeenLastCalledWith('payment-vouchers',undefined,{section:'payables'});
});

it('does not open a settlement write form from a contract URL without submit permission',()=>{
  prepaidWithReceipt();store.value.permissions=[MIST_FINANCE_SCOPES.invoice];route.id=po.id;render();expect(queryByRole(document.body,'dialog',{name:'提交结算'})).toBeNull();expect(queryByRole(host,'button',{name:'提交结算'})).toBeNull();
});

it('keeps a supplier-direct receipt unavailable for settlement while the recipient still has uncounted goods',()=>{
  prepaidWithReceipt(); const receipt=store.value.state.fulfillment.receipts.find((row:any)=>row.id==='rcpt-2') || store.value.state.fulfillment.receipts.at(-1);
  receipt.destination='supplier'; receipt.materialDelivery={productionId:'target-production',orderId:'target-order',lineId:'target-line',supplierId:'factory',supplier:'Factory',receiverId:'receiver',receiver:'Receiver'};
  receipt.quantity=980;receipt.rejected=70;receipt.materialDelivery.sentQuantity='1000';receipt.materialDelivery.receivingChecks=[{id:'count-1',acceptedQuantity:'400',rejectedQuantity:'20',previousQuantity:'1000',previousRejected:'50',at:ctx.now,actorId:'receiver',actor:'Receiver',evidence:'First count'}];
  store.value.userId='sales';store.value.permissions=[SETTLEMENT_SCOPES.submit];route.id=po.id;render();
  const form=getByRole(document.body,'dialog',{name:'提交结算'});
  const row=form.querySelector(`[data-settle-receipt="${receipt.id}"]`)!;
  expect((getByRole(row as HTMLElement,'checkbox') as HTMLInputElement).disabled).toBe(true);
  expect(row.textContent).toContain('待接收人点收');
  expect(row.textContent).toContain('交付 1000');expect(row.textContent).toContain('已点收 400');expect(row.textContent).toContain('待点收 580');expect(row.textContent).not.toContain('实收 '+receipt.quantity);
  receipt.materialDelivery.receivingChecks.push({id:'count-2',acceptedQuantity:'580',rejectedQuantity:'0',previousQuantity:'980',previousRejected:'70',at:ctx.now,actorId:'receiver',actor:'Receiver',evidence:'Counted remaining'});render();const counted=getByRole(document.body,'dialog',{name:'提交结算'}).querySelector(`[data-settle-receipt="${receipt.id}"]`)!;expect((getByRole(counted as HTMLElement,'checkbox') as HTMLInputElement).disabled).toBe(false);expect(counted.textContent).toContain('实收 '+receipt.quantity);expect(counted.textContent).not.toContain('待接收人点收');
  expect(store.value.run).not.toHaveBeenCalled();
});

it('does not replace an unavailable work-item contract with another approved contract',()=>{
  prepaidWithReceipt();store.value.permissions=[SETTLEMENT_SCOPES.submit];store.value.state.fulfillment.purchases.find((p:any)=>p.id===po.id).state='cancelled';route.id=po.id;render();
  const form=getByRole(document.body,'dialog',{name:'提交结算'});expect(form.textContent).toContain('来源合同已不可用');expect((getByRole(form,'button',{name:'提交复核'}) as HTMLButtonElement).disabled).toBe(true);expect(store.value.run).not.toHaveBeenCalled();
});

it('opens a routed settlement after workspace facts load and after navigating from another payable tab',async()=>{
 const state=store.value.state;state.payables.settlements=[{id:'handoff-settlement',code:'ST-HANDOFF',purchaseId:po.id,purchaseCode:po.code,supplierId:po.supplierId,supplier:po.supplier,currency:po.currency,unit:po.unit,price:po.price,receiptIds:[],quantity:1,rejected:0,amount:po.price,final:false,disputes:[],note:'原结算依据',fileIds:[],state:'pending',submitterId:'business',submittedBy:'业务员',submittedAt:ctx.now}];route.id='handoff-settlement';store.value.state=null;render();store.value.state=state;render();expect(getByRole(host,'table',{name:'供应商结算'})).toBeTruthy();expect(host.querySelector('[data-settlement="handoff-settlement"]')).toBeTruthy();await click(/^应付票据 ·/);expect(getByRole(host,'table',{name:'应付票据'})).toBeTruthy();state.payables.settlements.push({...state.payables.settlements[0],id:'another-settlement',code:'ST-ANOTHER'});store.value.state={...state};route={...route,id:'another-settlement'};render();expect(getByRole(host,'table',{name:'供应商结算'})).toBeTruthy();expect(host.querySelector('[data-settlement="another-settlement"]')).toBeTruthy();
});

it('财务首屏「待登记票据」卡的深链直接打开待登记来源视图，之后手动切页签不被路由覆盖', async () => {
  route = { view: 'payment-vouchers', section: 'payables:sources' }; render();
  const table = getByRole(host, 'table', { name: '待登记来源合同' });
  expect(table.textContent).toContain(po.code);
  expect(table.textContent).toContain(payableSources(store.value.state).find(s => s.purchase.id === po.id)!.uninvoiced.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  await click(/^应付票据 ·/); expect(getByRole(host, 'table', { name: '应付票据' })).toBeTruthy();
  render(); expect(getByRole(host, 'table', { name: '应付票据' })).toBeTruthy();
  // 带对象 ID 的深链仍按对象定位，不被这条视图路由覆盖。
  reg('VAT-DEEPLINK', 100); route = { view: 'payment-vouchers', section: 'payables:sources', id: store.value.state.payables.bills[0].id }; render();
  expect(getByRole(host, 'table', { name: '应付票据' })).toBeTruthy();
  expect(host.querySelector(`[data-payable-bill="${store.value.state.payables.bills[0].id}"]`)).toBeTruthy();
});

it('从待登记来源登记供应商票据：形成应付，合同还没收到票的金额同步减少', async () => {
  render(); expect(host.textContent).toContain('暂无供应商票据');
  await click(/待登记来源/); const row = getByRole(host, 'table', { name: '待登记来源合同' });
  expect(row.textContent).toContain('111,600.00 CNY');
  await click('登记票据', row);
  const dialog = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  expect((getByLabelText(dialog, po.code + ' 本票金额') as HTMLInputElement).value).toBe('110670'); expect(dialog.textContent).toContain('已验收可开票 110,670.00 CNY'); expect((getByLabelText(dialog, '税额') as HTMLInputElement).value).toBe('12731.95');
  expect(dialog.querySelector('[data-bill-source]')?.classList.contains('mist-module-actions')).toBe(true);
  input(po.code + ' 本票金额', '33480'); input('供应商发票号', 'VAT-HS-01'); input('税额', '3851.68'); input('到期日', day);
  expect((getByLabelText(dialog, '到期日依据') as HTMLInputElement).value).toContain(po.terms);
  await click('登记应付', dialog);
  expect(store.value.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'payable.bill.register', payload: expect.objectContaining({ supplierId: po.supplierId, currency: 'CNY', amount: 33480, taxAmount: 3851.68, lines: [{ purchaseId: po.id, amount: 33480 }] }) }));
  expect(store.value.state.payables.bills[0]).toMatchObject({ invoiceNo: 'VAT-HS-01', amount: 33480 });
  expect(getByRole(host, 'table', { name: '供应商应付汇总' }).textContent).toContain('33,480.00 CNY');
  expect(go).toHaveBeenLastCalledWith('payment-vouchers', store.value.state.payables.bills[0].id, { section: 'payables' }, { keepScroll: true });
});

async function openRejectedBillEditor(){
  render();await click(/待登记来源/);await click('登记票据',getByRole(host,'table',{name:'待登记来源合同'}));
  input(po.code+' 本票金额','33480');input('供应商发票号','VAT-FAILED-01');input('税额','3851.68');input('到期日',day);
  return getByRole(document.body,'dialog',{name:'登记供应商票据'});
}
it.each([false,true])('preserves a bill editor across responsive detail changes from compact=%s',async initialCompact=>{
  let compact=initialCompact;const listeners=new Set<()=>void>();
  const media={get matches(){return compact;},addEventListener:(_type:string,listener:()=>void)=>listeners.add(listener),removeEventListener:(_type:string,listener:()=>void)=>listeners.delete(listener)};
  vi.stubGlobal('matchMedia',vi.fn((query:string)=>query==='(max-width: 1180px)'?media:{matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
  try{
    const id=disputedSettlement(),settlement=store.value.state.payables.settlements.find((row:any)=>row.id===id);
    settlement.state='confirmed';settlement.confirmation={actorId:'finance',actor:'财务',at:ctx.now,prepaymentApplied:0,suggestedPrepayment:0,adjustReason:'',note:'已确认'};store.value.state={...store.value.state};render();
    await click('按结算登记票据');const editor=getByRole(document.body,'dialog',{name:'登记供应商票据'});
    input('供应商发票号','VAT-RESPONSIVE-01');
    await act(async()=>{compact=!initialCompact;listeners.forEach(listener=>listener());});
    expect(queryAllByRole(document.body,'dialog')).toHaveLength(initialCompact?2:1);
    expect(editor.contains(document.activeElement)).toBe(true);
    expect((getByLabelText(editor,'供应商发票号') as HTMLInputElement).value).toBe('VAT-RESPONSIVE-01');
    await click('取消',editor);
    await click('放弃更改离开',getByRole(document.body,'dialog',{name:'离开此页面？'}));
    expect(queryByRole(document.body,'dialog',{name:'登记供应商票据'})).toBeNull();
    expect(queryAllByRole(document.body,'dialog')).toHaveLength(initialCompact?0:1);
    if(!initialCompact)expect(getByRole(document.body,'dialog',{name:'ST-ALLOWANCE'})).toBeTruthy();
    expect(store.value.run).not.toHaveBeenCalled();
  }finally{vi.unstubAllGlobals();}
});
it('keeps a confirmed supplier-bill failure in its dialog once without losing the entered amount',async()=>{
  const message='本票对应金额超过结算未开票金额';store.value.shellError=true;store.value.error='';
  store.value.dismissError=vi.fn((expected:string)=>{if(store.value.error===expected){store.value.error='';render();}});
  store.value.run=vi.fn(async()=>{store.value.error=message;render();throw new Error(message);});
  const editor=await openRejectedBillEditor();await click('登记应付',editor);
  expect(document.body.textContent!.split(message)).toHaveLength(2);expect(store.value.dismissError).toHaveBeenCalledWith(message);
  expect((getByLabelText(editor,po.code+' 本票金额') as HTMLInputElement).value).toBe('33480');
});
it('does not dismiss an uncertain supplier-bill command or hide its original recovery action',async()=>{
  store.value.dismissError=vi.fn();store.value.run=vi.fn(async(command:any)=>{
    store.value.pending={kind:'command',workspaceId:'space',requestId:'bill-uncertain',actorId:'finance',command};render();
    throw Object.assign(new Error('结果待核对'),{mistPendingCommand:{workspaceId:'space',requestId:'bill-uncertain',actorId:'finance'}});
  });
  const editor=await openRejectedBillEditor();await click('登记应付',editor);
  expect(store.value.dismissError).not.toHaveBeenCalled();expect(store.value.pending.requestId).toBe('bill-uncertain');
  expect(getByRole(editor,'button',{name:'核对原操作结果'})).toBeTruthy();
});
it.each(['route','unmount'])('does not consume a new error when an old bill fails after %s',async change=>{
  let reject!:(error:Error)=>void;store.value.dismissError=vi.fn();store.value.run=vi.fn(()=>new Promise((_yes,no)=>{reject=no;}));
  const editor=await openRejectedBillEditor();await click('登记应付',editor);
  if(change==='route'){route={...route,id:po.id};render();}else await act(async()=>root.render(<div>其它页面</div>));
  store.value.error='新页面失败';await act(async()=>reject(new Error('旧票据失败')));
  expect(store.value.dismissError).not.toHaveBeenCalled();expect(store.value.error).toBe('新页面失败');
});

it('有付款的票据不能作废，按钮写明原因；没有付款的作废要写原因', async () => {
  store.value.state = applyMistCommand(store.value.state, { type: 'payable.bill.register', payload: { supplierId: po.supplierId, invoiceNo: 'V-9', invoiceDate: day, currency: 'CNY', amount: 50, taxAmount: 0, lines: [{ purchaseId: po.id, amount: 50 }], due: day, dueBasis: '测试' } } as any, { id: () => 'b' + Math.random(), now: new Date().toISOString(), actorName: '财务' }).state;
  const bill = store.value.state.payables.bills[0]; route = { view: 'payment-vouchers', section: 'payables', id: bill.id }; render();
  await click('作废票据'); const dialog = getByRole(document.body, 'dialog', { name: '作废供应商票据' });
  expect((getByRole(dialog, 'button', { name: '确认作废' }) as HTMLButtonElement).disabled).toBe(true);
  act(() => { const t = getByLabelText(dialog, '作废原因') as HTMLTextAreaElement; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(t, '供应商开错金额'); t.dispatchEvent(new Event('input', { bubbles: true })); });
  await click('确认作废', dialog);
  expect(store.value.state.payables.bills[0]).toMatchObject({ state: 'void', voided: { reason: '供应商开错金额' } });
});

function text(label: string, value: string, scope: HTMLElement = document.body) { const t = getByLabelText(scope, label) as HTMLTextAreaElement; act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(t, value); t.dispatchEvent(new Event('input', { bubbles: true })); }); }
const reg = (no: string, amount: number) => { let n = 0; store.value.state = applyMistCommand(store.value.state, { type: 'payable.bill.register', payload: { supplierId: po.supplierId, invoiceNo: no, invoiceDate: day, currency: 'CNY', amount, taxAmount: 0, lines: [{ purchaseId: po.id, amount }], due: day, dueBasis: '测试' } } as any, { id: () => no + '-' + (++n), now: new Date().toISOString(), actorName: '财务' } as any).state; };
/** 主管在审批收件箱批准（服务端审批入口，界面外）。 */
const approve = (id: string) => { for (let level = 0; level < 3 && store.value.state.payables?.requests?.find((r: any) => r.id === id)?.state === 'pending'; level++) { const r: any = store.value.state.payables.requests.find((x: any) => x.id === id), signed = (r.approvals || []).map((a: any) => a.actorId), who = r.tier.levels.find((l: any) => !(r.approvals || []).some((a: any) => a.level === l.level)).reviewerIds.find((x: string) => !signed.includes(x)); store.value.state = applyMistCommand(store.value.state, { type: 'payable.request.decide', payload: { id, decision: 'approved', note: '核对后同意' } } as any, { id: () => 'decide-' + level + '-' + id, now: new Date().toISOString(), actorName: who === 'director' ? '总经理' : '主管', actorId: who, authority: { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['manager'], pay_gt5: ['manager'], pay_new_supplier: ['director'] } } } as any).state; } };
const dialog = (name: string) => getByRole(document.body, 'dialog', { name });

it('票据付款：先申请并经主管批准，再按批准登记实付；分配错误可冲回后重新分配', async () => {
  reg('A-1', 300); reg('A-2', 200); render();
  const [a, b] = store.value.state.payables.bills;
  expect(queryAllByRole(host, 'button', { name: '登记供应商付款' })).toHaveLength(0);
  await click('申请票据付款');
  select('收款供应商', po.supplierId);
  expect(dialog('申请票据付款').querySelector('[data-pay-bill]')?.classList.contains('mist-module-actions')).toBe(true);
  input(a.code + ' 申请金额', '300'); input(b.code + ' 申请金额', '250');
  await click('提交审批', dialog('申请票据付款'));
  expect(store.value.run).not.toHaveBeenCalled(); expect(document.body.textContent).toContain('不能超过可申请金额');
  input(b.code + ' 申请金额', '100');
  await click('提交审批', dialog('申请票据付款'));
  expect(document.body.textContent).toContain('请填写付款依据'); expect(store.value.run).not.toHaveBeenCalled();
  text('付款依据', '两张票均已到期，按合同 30 天付款');
  await click('提交审批', dialog('申请票据付款'));
  const req = store.value.state.payables.requests[0];
  expect(req).toMatchObject({ state: 'pending', amount: 400, reviewerIds: ['manager', 'director'] });
  route = { view: 'payment-vouchers', section: 'payables', id: req.id }; render();
  expect(host.textContent).toContain('等待主管审批'); expect(queryAllByRole(host, 'button', { name: '登记实付' })).toHaveLength(0);
  approve(req.id); render();
  await click('登记实付');
  const pay = dialog('按已批准申请登记实付');
  expect((getByLabelText(pay, a.code + ' 分配金额') as HTMLInputElement).readOnly).toBe(true);
  input('银行流水号', 'BK-1');
  await click('登记实付', pay);
  expect(store.value.state.payables.requests[0].state).toBe('paid');
  expect(store.value.state.payables.allocations).toHaveLength(2);
  expect(store.value.state.payments.at(-1)).toMatchObject({ payee: po.supplier, amount: 400, ref: 'BK-1' });
  const payment = store.value.state.payables.payments[0];
  route = { view: 'payment-vouchers', section: 'payables', id: payment.id }; render();
  await click('冲回分配');
  expect((getByRole(dialog('冲回分配'), 'button', { name: '确认冲回' }) as HTMLButtonElement).disabled).toBe(true);
  text('冲回原因', 'A-1 金额分错', dialog('冲回分配')); await click('确认冲回', dialog('冲回分配'));
  expect(store.value.state.payables.reversals).toHaveLength(1);
  expect(host.textContent).toContain('付款待分配');
  await click('分配到应付'); input(b.code + ' 分配金额', '100'); await click('确认分配');
  expect(store.value.state.payables.allocations).toHaveLength(3);
});

it('预付款：财务按合同登记计划，申请经主管批准后实付，挂在合同上；登记错误可冲回，申请回到已批准待付', async () => {
  render();
  await click('登记付款计划');
  select('来源合同', po.id); input('计划金额', '33480'); select('付款触发条件', '合同签订后');
  expect((getByLabelText(document.body, '合同条款依据') as HTMLInputElement).value).toContain('合同付款条件');
  await click('登记计划', dialog('登记付款计划'));
  const plan = store.value.state.payables.plans[0];
  expect(plan).toMatchObject({ purchaseId: po.id, amount: 33480, trigger: '合同签订后' });
  expect(host.textContent).toContain(plan.code);expect(host.textContent).not.toContain('计划不是应付');
  await click('申请预付款');
  input('申请金额', '33480.01'); text('付款依据', '合同已于本周回签');
  await click('提交审批', dialog('申请预付款'));
  expect(document.body.textContent).toContain('超过该计划剩余可申请金额');
  input('申请金额', '33480'); await click('提交审批', dialog('申请预付款'));
  const req = store.value.state.payables.requests[0]; expect(req).toMatchObject({ purpose: 'prepayment', state: 'pending' });
  approve(req.id); route = { view: 'payment-vouchers', section: 'payables', id: req.id }; render();
  await click('登记实付'); expect(dialog('按已批准申请登记实付').textContent).toContain('不分配到票据');
  input('银行流水号', 'BK-PRE'); await click('登记实付', dialog('按已批准申请登记实付'));
  const payment = store.value.state.payables.payments[0];
  expect(payment).toMatchObject({ purpose: 'prepayment', purchaseId: po.id });
  route = { view: 'payment-vouchers', section: 'payables', id: payment.id }; render();
  expect(host.textContent).toContain('合同预付款'); expect(queryAllByRole(host, 'button', { name: '分配到应付' })).toHaveLength(0);
  await click('付款冲回'); text('冲回原因', '流水号录错', dialog('付款冲回')); await click('确认冲回', dialog('付款冲回'));
  expect(host.textContent).toContain('已冲回');
  expect(store.value.state.payables.requests[0].state).toBe('approved');
  expect(store.value.state.payments.at(-1).amount).toBe(-33480);
});

it('没有财务写权限：保留查看，隐藏登记和申请入口', async () => {
  store.value.canWrite = false; render();
  for (const name of ['登记供应商票据', '登记付款计划', '提交结算', '申请票据付款']) expect(queryByRole(host, 'button', { name })).toBeNull();
  await click(/待登记来源/); expect(getByRole(host, 'table', { name: '待登记来源合同' }).textContent).toContain(po.code);expect(queryByRole(host,'button',{name:'登记票据',exact:true})).toBeNull();
  expect(store.value.run).not.toHaveBeenCalled();
});

function approvedBillRequest() {
  reg('PERMISSION-VAT', 100); const bill = store.value.state.payables.bills[0];
  store.value.state = applyMistCommand(store.value.state, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po.supplierId, currency: 'CNY', lines: [{ billId: bill.id, amount: 100 }], reason: '到期' } } as any, { id: () => 'perm-req', now: new Date().toISOString(), actorName: '业务', actorId: 'sales', authority: { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['manager'], pay_gt5: ['manager'], pay_new_supplier: ['director'] } } } as any).state;
  approve('perm-req'); return { bill, request: store.value.state.payables.requests[0] };
}
it('只有付款登记权限、没有核销权时，隐藏票据复合付款入口', async () => {
  const { request } = approvedBillRequest();
  store.value.permissions = ['vouchers:write', 'invoices:read', 'vouchers:read'];
  route = { view: 'payment-vouchers', section: 'payables', id: request.id }; render();
  expect(queryByRole(host, 'button', { name: '登记实付' })).toBeNull();
  expect(store.value.run).not.toHaveBeenCalled();
});
it('打开登记实付后失去核销权限，不能提交附带分配的复合付款', async () => {
  const { request } = approvedBillRequest();
  route = { view: 'payment-vouchers', section: 'payables', id: request.id }; render();
  await click('登记实付'); input('银行流水号', 'STALE-SCOPE');
  store.value.permissions = ['vouchers:write']; render();
  await click('登记实付', dialog('按已批准申请登记实付'));
  expect(store.value.run).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('没有办理此项财务动作的权限');
});

const as = (actorId: string, actorName: string, command: any) => { let n = 0; const r = applyMistCommand(store.value.state, command, { id: () => `${actorId}-${command.type}-${++n}-${Math.random()}`, now: new Date().toISOString(), actorName, actorId, authority: { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['manager'], pay_gt5: ['manager'], pay_new_supplier: ['director'] } } } as any); store.value.state = r.state; return r.result; };

it('结算：业务员按收货提交，财务确认预付抵扣（与建议不同须写原因），再按结算登记票据，应付扣除预付', async () => {
  as('finance', '财务', { type: 'payable.plan.register', payload: { purchaseId: po.id, amount: 33480, trigger: '合同签订后 7 天内', basis: '合同第 5 条' } });
  const req = as('sales', '业务', { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId: store.value.state.payables.plans[0].id, amount: 33480, reason: '按合同申请预付' } });
  approve(String(req.id));
  as('finance', '财务', { type: 'payable.payment.register', payload: { requestId: req.id, date: day, amount: 33480, reference: 'BK-PP' } });
  store.value.state.fulfillment.receipts.push({ id: 'rcpt-ui', purchaseId: po.id, quantity: 1000, rejected: 50, destination: 'warehouse', location: '嘉兴仓', date: day, evidence: '收货单', fileIds: [], actor: '仓库', createdAt: new Date().toISOString() });
  render();
  // 已付预付后，未确认结算的合同不能直接登记票据。
  await click(/待登记来源/); await click('登记票据', getByRole(host, 'table', { name: '待登记来源合同' }));
  expect([...(getByLabelText(dialog('登记供应商票据'), po.code + ' 关联结算') as HTMLSelectElement).options].map(o => o.textContent)).toEqual(['请选择结算', '待关联结算']);
  await click('取消', dialog('登记供应商票据'));
  ctx.actorId = 'sales'; ctx.actorName = '业务';
  await click('提交结算'); const sd = dialog('提交结算');
  select('结算合同', po.id);
  const box = getByRole(sd, 'checkbox', { name: /嘉兴仓 · 实收 1000/ }) as HTMLInputElement;
  await act(async () => box.click());
  expect(sd.textContent).toContain('建议抵扣');expect(sd.textContent).toContain('13,950.00');
  await click('添加争议 / 扣款', sd); input('争议说明 1', '色差待确认扣款'); input('争议金额 1', '500');
  await click('提交复核', dialog('提交结算'));
  const st = store.value.state.payables.settlements[0];
  expect(st).toMatchObject({ state: 'pending', receiptIds: ['rcpt-ui'], submitterId: 'sales', disputes: [{ description: '色差待确认扣款', amount: 500 }] });
  ctx.actorId = 'finance'; ctx.actorName = '财务';
  route = { view: 'payment-vouchers', section: 'payables', id: st.id }; render();
  expect(host.textContent).toContain('等待财务复核');
  await click('确认结算'); const cd = dialog('确认结算');
  select('色差待确认扣款 决定', 'declined'); input('色差待确认扣款 不采纳理由', '色差在容差内，本次不扣');
  expect((getByLabelText(cd, '本次预付抵扣') as HTMLInputElement).value).toBe('13950');
  input('本次预付抵扣', '14000'); input('调整原因', '供应商同意首批多抵 50 元');
  await click('确认结算', dialog('确认结算'));
  expect(dialog('确认结算').textContent).toContain('请先手写签字');
  await signPads(dialog('确认结算')); await click('确认结算', dialog('确认结算'));
  expect(store.value.state.payables.settlements[0]).toMatchObject({ state: 'confirmed', confirmation: { suggestedPrepayment: 13950, prepaymentApplied: 14000, adjustReason: '供应商同意首批多抵 50 元' } });
  await click('按结算登记票据'); const bd = dialog('登记供应商票据');
  expect((getByLabelText(bd, po.code + ' 关联结算') as HTMLSelectElement).value).toBe(st.id);
  expect((getByLabelText(bd, po.code + ' 本票金额') as HTMLInputElement).value).toBe('46500');
  input('供应商发票号', 'VAT-ST-1'); input('税额', '0'); input('到期日', day);
  await click('登记应付', bd);
  const bill = store.value.state.payables.bills[0];
  expect(bill.lines[0]).toMatchObject({ purchaseId: po.id, amount: 46500, settlementId: st.id });
  route = { view: 'payment-vouchers', section: 'payables', id: bill.id }; render();
  expect(host.textContent).toContain('预付抵扣（来自结算）'); expect(host.textContent).toContain('14,000.00');
  expect(host.textContent).toContain('32,500.00');
  await click(/^供应商付款 · /);
  expect(getByRole(host, 'table', { name: '供应商付款' }).textContent).toContain('预付 · 部分已抵扣');
});

/** 已付预付的样例合同：33,480 预付，收货 1000 米（拒收 50）。 */
function prepaidWithReceipt() {
  as('finance', '财务', { type: 'payable.plan.register', payload: { purchaseId: po.id, amount: 33480, trigger: '合同签订后 7 天内', basis: '合同第 5 条' } });
  const req = as('sales', '业务', { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId: store.value.state.payables.plans[0].id, amount: 33480, reason: '按合同申请预付' } });
  approve(String(req.id));
  as('finance', '财务', { type: 'payable.payment.register', payload: { requestId: req.id, date: day, amount: 33480, reference: 'BK-PP' } });
  store.value.state.fulfillment.receipts.push({ id: 'rcpt-ui', purchaseId: po.id, quantity: 1000, rejected: 50, destination: 'warehouse', location: '嘉兴仓', date: day, evidence: '收货单', fileIds: [], actor: '仓库', createdAt: new Date().toISOString() });
}

it('结算选择能区分同日同地同数量的收货，并只提交选中的批次', async () => {
  const receipt = { purchaseId: po.id, quantity: 500, rejected: 0, destination: 'warehouse', location: '口岸仓', date: day, fileIds: [], actor: '仓库', createdAt: new Date().toISOString() };
  store.value.state.fulfillment.receipts.push({ ...receipt, id: 'white-batch', evidence: '本白 5 卷' }, { ...receipt, id: 'navy-batch', evidence: '藏蓝 5 卷' });
  store.value.userId = 'sales'; store.value.permissions = [SETTLEMENT_SCOPES.submit]; ctx.actorId = 'sales'; ctx.actorName = '业务'; route.id = po.id; render();
  const form = dialog('提交结算');
  const white = getByRole(form, 'checkbox', { name: /本白 5 卷/ }) as HTMLInputElement;
  const navy = getByRole(form, 'checkbox', { name: /藏蓝 5 卷/ }) as HTMLInputElement;
  await act(async () => navy.click());
  expect(white.checked).toBe(false); expect(navy.checked).toBe(true);
  await click('提交复核', form);
  expect(store.value.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'payable.settlement.submit', payload: expect.objectContaining({ purchaseId: po.id, receiptIds: ['navy-batch'] }) }));
});

it('发票先到：登记为待关联结算并暂挂，汇总单列；结算确认后在票据详情关联结算，才能申请付款', async () => {
  prepaidWithReceipt(); render();
  await click(/待登记来源/); await click('登记票据', getByRole(host, 'table', { name: '待登记来源合同' }));
  const bd = dialog('登记供应商票据');
  input(po.code + ' 本票金额', '46500'); select(po.code + ' 关联结算', '__held'); input('供应商发票号', 'VAT-EARLY'); input('到期日', day);
  await click('登记应付', bd);
  const bill = store.value.state.payables.bills[0];
  expect(bill.lines[0]).toMatchObject({ awaitingSettlement: true });
  expect(getByRole(host, 'table', { name: '供应商应付汇总' }).textContent).toContain('1 张待关联结算（46,500.00 CNY）');
  expect(host.textContent).toContain('结算确认后关联。');
  expect((getAllByRole(host, 'button', { name: '申请付款' })[0] as HTMLButtonElement).disabled).toBe(true);
  const st = as('sales', '业务', { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: ['rcpt-ui'] } });
  as('finance', '财务', { type: 'payable.settlement.confirm', payload: { id: st.id, prepaymentApplied: 13950 } });
  render();
  await click('关联结算'); const ld = dialog('关联结算');
  expect((getByLabelText(ld, po.code + ' 关联结算') as HTMLSelectElement).value).toBe(st.id);
  await click('确认关联', ld);
  expect(store.value.state.payables.bills[0].lines[0]).toMatchObject({ settlementId: st.id });
  expect(host.textContent).not.toContain('结算确认后关联。');
  expect(host.textContent).toContain('13,950.00');
  expect((getAllByRole(host, 'button', { name: '申请付款' })[0] as HTMLButtonElement).disabled).toBe(false);
});

function confirmedWithEarlyBill(part=1){
 prepaidWithReceipt();store.value.state.fulfillment.receipts.find((r:any)=>r.id==='rcpt-ui').quantity=po.quantity;
 const gross=Math.round(po.quantity*po.price*100)/100;
 const bill=as('finance','财务',{type:'payable.bill.register',payload:{supplierId:po.supplierId,invoiceType:'commercial',invoiceNo:'INV-0528',invoiceDate:day,currency:po.currency,amount:gross*part,taxAmount:0,taxRate:'',lines:[{purchaseId:po.id,amount:gross*part,awaitingSettlement:true}],due:day,dueBasis:'验收后支付',fileIds:[]}});
 const settlement=as('sales','业务',{type:'payable.settlement.submit',payload:{purchaseId:po.id,receiptIds:['rcpt-ui'],final:true}});
 as('finance','财务',{type:'payable.settlement.confirm',payload:{id:settlement.id,prepaymentApplied:33480}});route.id=String(settlement.id);return{bill,settlement,gross};
}
it('从结算直接关联已到票据，不引导重复登记或生成第二张票据',async()=>{
 const{bill,settlement}=confirmedWithEarlyBill();render();expect(queryByRole(document.body,'button',{name:'按结算登记票据'})).toBeNull();expect(host.textContent).toContain('待关联票据');expect(host.textContent).toContain('INV-0528');await click(/关联结算/);const form=dialog('关联结算');expect((getByLabelText(form,po.code+' 关联结算') as HTMLSelectElement).value).toBe(settlement.id);await click('确认关联',form);
 expect(store.value.state.payables.bills).toHaveLength(1);expect(store.value.state.payables.bills[0]).toMatchObject({id:bill.id,lines:[expect.objectContaining({settlementId:settlement.id})]});expect(store.value.run).toHaveBeenCalledWith(expect.objectContaining({type:'payable.bill.link',payload:{id:bill.id,links:[{purchaseId:po.id,settlementId:settlement.id}]}}));
});
it('已到部分票据时保留登记余票和关联已有票据两个入口',()=>{
 confirmedWithEarlyBill(.5);render();expect(queryByRole(document.body,'button',{name:'按结算登记票据'})).toBeTruthy();expect(queryByRole(document.body,'button',{name:/关联结算/})).toBeTruthy();expect(store.value.run).not.toHaveBeenCalled();
});
it('只读结算保留已到票据事实，不显示关联或登记动作',()=>{
 confirmedWithEarlyBill();store.value.permissions=['invoices:read','vouchers:read'];render();expect(host.textContent).toContain('待关联票据');expect(host.textContent).toContain('INV-0528');expect(queryByRole(document.body,'button',{name:/关联结算/})).toBeNull();expect(queryByRole(document.body,'button',{name:'按结算登记票据'})).toBeNull();expect(store.value.run).not.toHaveBeenCalled();
});
it('已作废票据不占用结算登记入口，也不作为待关联票据显示',()=>{
 const{bill}=confirmedWithEarlyBill();as('finance','财务',{type:'payable.bill.void',payload:{id:bill.id,reason:'重开票据'}});render();expect(queryByRole(document.body,'button',{name:'按结算登记票据'})).toBeTruthy();expect(host.textContent).not.toContain('待关联票据');expect(queryByRole(document.body,'button',{name:/关联结算/})).toBeNull();
});

it('索赔扣款：工厂同意从货款中扣的追偿在票据上登记扣款，扣满自动落实；可冲回', async () => {
  reg('V-CL', 5000);
  const bill = store.value.state.payables.bills[0];
  store.value.state.platform = { ...(store.value.state.platform || {}), claims: [{ id: 'claim-ui', code: 'CL-2026-0042', state: 'Open', coordination: { notices: [], verifications: [], recoveries: [{ id: 'rec-ui', supplierId: po.supplierId, supplierName: po.supplier, currency: 'CNY', requested: 800, basis: '色差', state: 'Agreed', agreed: 800, method: 'deduction', agreedNote: '邮件', createdAt: '', createdBy: '业务', createdById: 'sales', events: [] }] } }] } as any;
  route = { view: 'payment-vouchers', section: 'payables', id: bill.id }; render();
  await click('登记索赔扣款'); const dd = dialog('登记索赔扣款');
  expect((getByLabelText(dd, '扣款金额') as HTMLInputElement).value).toBe('800');
  input('扣款依据', 'DN-2026-01');
  await click('登记扣款', dd);
  const rec = store.value.state.platform.claims[0].coordination.recoveries[0];
  expect(rec).toMatchObject({ state: 'Settled', settled: 800 });
  expect(host.textContent).toContain('索赔扣款'); expect(host.textContent).toContain('4,200.00 CNY');
  await click('冲回扣款'); text('冲回原因', '扣款通知作废'); await click('确认冲回', dialog('冲回索赔扣款'));
  expect(store.value.state.platform.claims[0].coordination.recoveries[0].state).toBe('Agreed');
  expect(store.value.state.payables.deductions[0].reversed).toMatchObject({ reason: '扣款通知作废' });
});

it('短交最终结算后剩余预付：在结算详情登记退款，可冲回', async () => {
  prepaidWithReceipt();
  const st = as('sales', '业务', { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: ['rcpt-ui'], final: true } });
  as('finance', '财务', { type: 'payable.settlement.confirm', payload: { id: st.id, prepaymentApplied: 33480 } });
  // 结算 46,500 已抵扣全部预付；再造一笔小额最终结算场景：用新合同数据验证剩余
  route = { view: 'payment-vouchers', section: 'payables', id: st.id }; render();
  expect(host.textContent).toContain('合同预付去向');
  expect(queryAllByRole(host, 'button', { name: '登记退款' })).toHaveLength(0);
  as('finance', '财务', { type: 'payable.settlement.reverse', payload: { id: st.id, reason: '改为小额结算' } });
  store.value.state.fulfillment.receipts.push({ id: 'rcpt-small', purchaseId: po.id, quantity: 500, rejected: 0, destination: 'warehouse', location: '嘉兴仓', date: day, evidence: '收货单', fileIds: [], actor: '仓库', createdAt: new Date().toISOString() });
  const st2 = as('sales', '业务', { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: ['rcpt-small'], final: true } });
  as('finance', '财务', { type: 'payable.settlement.confirm', payload: { id: st2.id, prepaymentApplied: 23250 } });
  route = { view: 'payment-vouchers', section: 'payables', id: st2.id }; render();
  expect(host.textContent).toContain('最终结算后仍有剩余预付');
  await click('登记退款'); const rd = dialog('登记剩余预付退款');
  expect((getByLabelText(rd, '退款金额') as HTMLInputElement).value).toBe('10230');
  input('退款流水号', 'TT-BACK'); text('退款说明', '供应商退回短交预付', rd);
  await click('登记退款', rd);
  expect(store.value.state.payables.prepaymentMoves[0]).toMatchObject({ kind: 'refund', amount: 10230, reference: 'TT-BACK' });
  expect((getAllByRole(host, 'button', { name: '冲回结算' })[0] as HTMLButtonElement).disabled).toBe(true);
  await click('冲回', host.querySelector('[data-prepayment-move]') as HTMLElement); text('冲回原因', '流水录错'); await click('确认冲回', dialog('冲回剩余预付处理'));
  expect(store.value.state.payables.prepaymentMoves[0].reversed).toMatchObject({ reason: '流水录错' });
});

const actAs = (actorId: string, command: any) => { let n = 0; const r = applyMistCommand(store.value.state, command, { id: () => `${actorId}-${Date.now()}-${++n}`, now: new Date().toISOString(), actorName: actorId, actorId, authority: { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['manager'], pay_gt5: ['manager'], pay_new_supplier: ['director'] } } } as any); store.value.state = r.state; return r.result as any; };

it('不等票付款：已确认结算可写明未收票原因申请先付，经批准登记后显示已付未收票', async () => {
  const receipt = store.value.state.fulfillment.receipts.find((r: any) => r.purchaseId === po.id);
  const st = actAs('sales', { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: [receipt.id] } });
  actAs('finance', { type: 'payable.settlement.confirm', payload: { id: st.id, prepaymentApplied: 0 } });
  const amount = store.value.state.payables.settlements[0].amount;
  route = { view: 'payment-vouchers', section: 'payables', id: st.id }; render();
  expect(host.textContent).toContain('不等票可申请');
  await click('不等票申请付款');
  const d = dialog('不等票申请付款');
  expect((getByLabelText(d, '不等票申请金额') as HTMLInputElement).value).toBe(String(amount));
  await click('提交审批', d);
  expect(store.value.run).not.toHaveBeenCalled(); expect(d.textContent).toContain('未收票');
  input('不等票申请金额', '1000'); text('未收票原因', '工厂开票慢，货已验收', d);
  await click('提交审批', d);
  expect(store.value.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'payable.request.submit', payload: expect.objectContaining({ purpose: 'settlement', settlementId: st.id, amount: 1000 }) }));
  const req = store.value.state.payables.requests[0]; approve(req.id);
  route = { view: 'payment-vouchers', section: 'payables', id: req.id }; render();
  expect(host.textContent).toContain('按结算付款（发票未到）');
  await click('登记实付'); expect(dialog('按已批准申请登记实付').textContent).toContain('自动抵到票据'); input('银行流水号', 'BANK-ADV'); await click('登记实付', dialog('按已批准申请登记实付'));
  expect(store.value.state.payables.payments[0]).toMatchObject({ purpose: 'settlement', settlementId: st.id, amount: 1000 });
  expect(getByRole(host, 'table', { name: '供应商应付汇总' }).textContent).toContain('已付未收票');
  await click(/供应商付款 ·/);
  expect(getByRole(host, 'table', { name: '供应商付款' }).textContent).toContain('已付未收票');
  const cashBeforeBackfill=structuredClone(store.value.state.payments);
  const bill = actAs('finance', { type: 'payable.bill.register', payload: { supplierId: po.supplierId, invoiceNo: 'VAT-LATE', invoiceDate: '2026-10-15', currency: po.currency, amount, taxAmount: 0, lines: [{ purchaseId: po.id, amount, settlementId: st.id }], due: '2026-11-14', dueBasis: '月结' } });
  route = { view: 'payment-vouchers', section: 'payables', id: bill.id }; render();
  expect(host.textContent).toContain('先付抵扣（不等票付款）');const detail=host.querySelector('[data-payable-bill="'+bill.id+'"]') as HTMLElement;expect(getByText(detail,'已结清 / 未付')).toBeTruthy();expect(getByText(detail,'1,000.00 CNY / '+(amount-1000).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' CNY')).toBeTruthy();expect(detail.textContent).not.toContain('直接付款分配');expect(getByRole(host,'table',{name:'供应商应付汇总'}).textContent).toContain('已结清');expect(store.value.state.payments).toEqual(cashBeforeBackfill);
});

it('历史付款补登：计划详情按凭证补登，不走审批，记为历史补登', async () => {
  actAs('finance', { type: 'payable.plan.register', payload: { purchaseId: po.id, amount: 5000, trigger: '签约后', basis: '合同第 5 条' } });
  const plan = store.value.state.payables.plans[0];
  route = { view: 'payment-vouchers', section: 'payables', id: plan.id }; render();
  await click('历史付款补登'); const d = dialog('历史付款补登');
  await click('确认补登', d); expect(d.textContent).toContain('凭证号');
  input('实际付款日期', '2026-09-01'); input('付款凭证号', 'V-089'); input('补登金额', '3000');
  await click('确认补登', d);
  expect(store.value.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'payable.payment.backfill', payload: expect.objectContaining({ planId: plan.id, amount: 3000, reference: 'V-089', date: '2026-09-01' }) }));
  expect(store.value.state.payables.payments[0]).toMatchObject({ backfill: true, purpose: 'prepayment', planId: plan.id });
  expect(store.value.state.payables.requests).toHaveLength(0);
  expect(host.textContent).toContain('历史补登（系统上线前已付，未走申请）');
});

it('票据登记可上传发票附件，详情可下载', async () => {
  store.value.uploadFile = vi.fn(async (file: File) => { const f = { id: 'file-vat', name: file.name, mimeType: file.type, size: 1, storageKey: 'k', createdAt: ctx.now }; store.value.state.files.push(f); return f; });
  store.value.downloadFile = vi.fn();
  render(); await click(/待登记来源/); await click('登记票据', getByRole(host, 'table', { name: '待登记来源合同' }));
  const dialog = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  input(po.code + ' 本票金额', '33480'); input('供应商发票号', 'VAT-HS-02'); input('税额', '3851.68'); input('到期日', day);
  const file = dialog.querySelector('input[type="file"]') as HTMLInputElement; const pdf = new File(['x'], '增值税发票.pdf', { type: 'application/pdf' }); Object.defineProperty(file, 'files', { value: [pdf] });
  await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(dialog.textContent).toContain('增值税发票.pdf');
  await click('登记应付', dialog);
  expect(store.value.state.payables.bills[0].fileIds).toEqual(['file-vat']);
  expect(host.textContent).toContain('发票附件'); expect(host.textContent).toContain('增值税发票.pdf');
});

it('核对票种保留原金额与付款记录，失败后保留原件和核对依据以便重试',async()=>{
 store.value.state.files.push({id:'vat-proof',name:'原发票.pdf',mimeType:'application/pdf',size:10,storageKey:'test/vat-proof',createdAt:ctx.now});
 const added=applyMistCommand(store.value.state,{type:'payable.bill.register',payload:{supplierId:po.supplierId,invoiceNo:'CLASSIFY-01',invoiceDate:day,currency:'CNY',amount:1130,taxAmount:130,lines:[{purchaseId:po.id,amount:1130}],due:day,dueBasis:'按合同',fileIds:['vat-proof']}},ctx);
 store.value.state=added.state;route.id=added.result.id!;render();await click('核对票种');
 select('发票类型','vat-special');const note=getByRole(document.body,'textbox',{name:'核对依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(note,'票号、日期及金额与原件一致');note.dispatchEvent(new Event('input',{bubbles:true}));});
 store.value.run.mockRejectedValueOnce(new Error('连接中断'));await click('保存',getByRole(document.body,'dialog',{name:'核对票种'}));
 expect(getByRole(document.body,'dialog',{name:'核对票种'}).textContent).toContain('连接中断');expect(note.value).toBe('票号、日期及金额与原件一致');
 await click('保存',getByRole(document.body,'dialog',{name:'核对票种'}));
 expect(store.value.state.payables.bills[0]).toMatchObject({invoiceType:'vat-special',amount:1130,taxAmount:130,fileIds:['vat-proof']});expect(store.value.state.payables.allocations).toEqual([]);
 expect(host.textContent).toContain('增值税专用发票');expect(queryAllByRole(document.body,'dialog',{name:'核对票种'})).toHaveLength(0);
});

it('只读财务账号不能打开票种核对',()=>{
 const added=applyMistCommand(store.value.state,{type:'payable.bill.register',payload:{supplierId:po.supplierId,invoiceNo:'READ-ONLY',invoiceDate:day,currency:'CNY',amount:100,taxAmount:0,lines:[{purchaseId:po.id,amount:100}],due:day,dueBasis:'按合同'}},ctx);
 store.value.state=added.state;route.id=added.result.id!;store.value.canWrite=false;render();expect(queryByRole(host,'button',{name:'核对票种'})).toBeNull();expect(store.value.run).not.toHaveBeenCalled();
});

function planFixture(){
 const made=applyMistCommand(store.value.state,{type:'payable.plan.register',payload:{purchaseId:po.id,stage:'prepayment',amount:100,trigger:'合同确认后',basis:'合同约定预付',due:day}} as any,ctx);store.value.state=made.state;return made.result.id!;
}
function prepayRequestFixture(){
 const planId=planFixture(),made=applyMistCommand(store.value.state,{type:'payable.request.submit',payload:{purpose:'prepayment',planId,amount:100,reason:'合同已确认'}} as any,{...ctx,actorId:'sales',actorName:'业务员'});store.value.state=made.state;return store.value.state.payables.requests.find((r:any)=>r.id===made.result.id)!;
}
it('业务只有申请及采购经办权限时仍可申请预付，不能管理票据计划或登记实付',async()=>{
 const planId=planFixture();store.value.permissions=[PAYMENT_REQUEST_SCOPES.create,SETTLEMENT_SCOPES.submit,'invoices:read','vouchers:read'];store.value.userId='sales';ctx.actorId='sales';ctx.actorName='业务员';route.id=planId;render();
 expect(queryByRole(host,'button',{name:'登记供应商票据'})).toBeNull();expect(queryByRole(host,'button',{name:'登记付款计划'})).toBeNull();expect(queryByRole(host,'button',{name:'历史付款补登'})).toBeNull();expect(queryByRole(host,'button',{name:'取消计划'})).toBeNull();
 expect((getByRole(host,'button',{name:'提交结算'}) as HTMLButtonElement).disabled).toBe(false);
 await click('申请预付款');text('付款依据','按已确认合同预付');await click('提交审批',dialog('申请预付款'));
 expect(store.value.state.payables.requests[0]).toMatchObject({purpose:'prepayment',requesterId:'sales',state:'pending',amount:100});expect(queryByRole(host,'button',{name:'登记实付'})).toBeNull();
});
it('付款登记和核销权限独立：只有付款登记权仍可登记无票据分配的预付款',async()=>{
 const request=prepayRequestFixture();approve(request.id);store.value.permissions=[MIST_FINANCE_SCOPES.voucher,'invoices:read','vouchers:read'];route.id=request.id;render();
 expect((getByRole(host,'button',{name:'登记实付'}) as HTMLButtonElement).disabled).toBe(false);expect(queryByRole(host,'button',{name:'撤回申请'})).toBeNull();expect(store.value.run).not.toHaveBeenCalled();
});
it('只给申请人本人显示撤回，当前申请权限撤回后入口消失',()=>{
 const request=prepayRequestFixture();store.value.permissions=[PAYMENT_REQUEST_SCOPES.create,'invoices:read','vouchers:read'];store.value.userId='other-sales';route.id=request.id;render();
 expect(host.textContent).toContain(request.code);expect(queryByRole(host,'button',{name:'撤回申请'})).toBeNull();
 store.value.userId='sales';render();expect((getByRole(host,'button',{name:'撤回申请'}) as HTMLButtonElement).disabled).toBe(false);
 store.value.permissions=['invoices:read','vouchers:read'];render();expect(queryByRole(host,'button',{name:'撤回申请'})).toBeNull();expect(store.value.run).not.toHaveBeenCalled();
});
it('只读付款计划保留金额与合同事实，不显示写操作及权限教学',()=>{
 const planId=planFixture();store.value.permissions=['invoices:read','vouchers:read'];route.id=planId;render();
 expect(host.textContent).toContain('计划金额');expect(host.textContent).toContain(po.code);
 for(const name of ['申请预付款','历史付款补登','取消计划'])expect(queryByRole(host,'button',{name})).toBeNull();
 expect(host.textContent).not.toContain('需要票据登记权限');expect(host.textContent).not.toContain('计划不是应付');expect(store.value.run).not.toHaveBeenCalled();
});

it('shows full-quantity settlement as final before submission and presents the money as fields',async()=>{
 prepaidWithReceipt();store.value.state.fulfillment.receipts.find((r:any)=>r.id==='rcpt-ui').quantity=po.quantity;store.value.permissions=[SETTLEMENT_SCOPES.submit];store.value.userId='sales';route.id=po.id;render();
 const form=getByRole(document.body,'dialog',{name:'提交结算'}),receipt=form.querySelector('[data-settle-receipt="rcpt-ui"] input') as HTMLInputElement;
 await act(async()=>receipt.click());const final=getByLabelText(form,'最终结算') as HTMLInputElement;expect(final.checked).toBe(true);expect(final.disabled).toBe(true);expect(form.textContent).toContain('合同单价');expect(form.textContent).toContain('建议抵扣');expect(store.value.run).not.toHaveBeenCalled();
});
it('does not reopen a completed final settlement as a writable work item',()=>{
 prepaidWithReceipt();const settlement=as('sales','业务',{type:'payable.settlement.submit',payload:{purchaseId:po.id,receiptIds:['rcpt-ui'],final:true}});as('finance','财务',{type:'payable.settlement.confirm',payload:{id:settlement.id,prepaymentApplied:33480}});store.value.permissions=[SETTLEMENT_SCOPES.submit];route.id=po.id;render();
 const form=getByRole(document.body,'dialog',{name:'提交结算'});expect(form.textContent).toContain('合同已完成最终结算');expect((getByRole(form,'button',{name:'提交复核'}) as HTMLButtonElement).disabled).toBe(true);expect(store.value.run).not.toHaveBeenCalled();
});
it('explains a pending finance review instead of permitting duplicate settlement submission',()=>{
 prepaidWithReceipt();as('sales','业务',{type:'payable.settlement.submit',payload:{purchaseId:po.id,receiptIds:['rcpt-ui']}});store.value.permissions=[SETTLEMENT_SCOPES.submit];route.id=po.id;render();
 const form=getByRole(document.body,'dialog',{name:'提交结算'});expect(form.textContent).toContain('已有待财务复核结算');expect((getByRole(form,'button',{name:'提交复核'}) as HTMLButtonElement).disabled).toBe(true);expect(store.value.run).not.toHaveBeenCalled();
});

it.each(['success','failure'] as const)('does not apply a prior contract %s response to the next settlement editor',async outcome=>{
 prepaidWithReceipt();const state=store.value.state;state.fulfillment.purchases.push({...po,id:'next-contract',code:'PO-NEXT'});state.fulfillment.receipts.push({id:'next-receipt',purchaseId:'next-contract',quantity:1,rejected:0,date:day,location:'成品仓'});store.value.permissions=[SETTLEMENT_SCOPES.submit];store.value.userId='sales';route.id=po.id;
 let resolve!:(value:any)=>void,reject!:(error:Error)=>void;store.value.run.mockImplementationOnce(()=>new Promise((yes,no)=>{resolve=yes;reject=no;}));render();let form=getByRole(document.body,'dialog',{name:'提交结算'});await act(async()=>form.querySelector<HTMLInputElement>('[data-settle-receipt="rcpt-ui"] input')!.click());await click('提交复核',form);
 route={...route,id:'next-contract'};render();await act(async()=>outcome==='success'?resolve({requestId:'prior',revision:2,result:{id:'previous-settlement'}}):reject(new Error('上一合同的迟到失败')));
 form=getByRole(document.body,'dialog',{name:'提交结算'});expect((getByLabelText(form,'结算合同') as HTMLSelectElement).value).toBe('next-contract');expect(form.textContent).not.toContain('上一合同的迟到失败');expect(go).not.toHaveBeenCalledWith('payment-vouchers','previous-settlement',expect.anything(),expect.anything());
});
it('retains settlement receipt choices and notes during a same-contract refresh',async()=>{
 prepaidWithReceipt();store.value.permissions=[SETTLEMENT_SCOPES.submit];route.id=po.id;render();let form=getByRole(document.body,'dialog',{name:'提交结算'});await act(async()=>form.querySelector<HTMLInputElement>('[data-settle-receipt="rcpt-ui"] input')!.click());text('结算说明','明细已核对',form);store.value.state=structuredClone(store.value.state);render();form=getByRole(document.body,'dialog',{name:'提交结算'});expect((getByLabelText(form,'结算说明') as HTMLTextAreaElement).value).toBe('明细已核对');expect(form.querySelector<HTMLInputElement>('[data-settle-receipt="rcpt-ui"] input')!.checked).toBe(true);expect(store.value.run).not.toHaveBeenCalled();
});

it('shows transferred-in prepayment even when this contract has no direct prepayment',()=>{prepaidWithReceipt();store.value.state.payables.payments=[];store.value.state.payables.prepaymentMoves.push({id:'incoming',code:'PM-IN',kind:'transfer',purchaseId:'another',purchaseCode:'PO-FROM',targetPurchaseId:po.id,targetPurchaseCode:po.code,supplierId:po.supplierId,supplier:po.supplier,currency:po.currency,amount:1000,date:day,reference:'对账依据',reason:'同供应商转抵',at:ctx.now,actor:'财务'});store.value.permissions=[SETTLEMENT_SCOPES.submit];route.id=po.id;render();const form=getByRole(document.body,'dialog',{name:'提交结算'});expect(form.textContent).toContain('转入预付');expect(form.textContent).toContain('1,000.00');expect(store.value.run).not.toHaveBeenCalled();});

it('recovers a lost settlement response inside the locked dialog without submitting again',async()=>{
 prepaidWithReceipt();store.value.permissions=[SETTLEMENT_SCOPES.submit];route.id=po.id;
 store.value.run=vi.fn(async(command:any)=>{const result=applyMistCommand(store.value.state,command,ctx);store.value.state=result.state;store.value.pending={kind:'command',workspaceId:'space',requestId:'lost',actorId:'finance',command};render();throw Object.assign(new Error('网络连接中断'),{mistPendingCommand:{workspaceId:'space',requestId:'lost',actorId:'finance'}});});
 store.value.recover=vi.fn(async()=>{const id=store.value.state.payables.settlements[0].id;store.value.pending=null;render();return{requestId:'lost',revision:2,result:{id}};});render();
 let form=getByRole(document.body,'dialog',{name:'提交结算'});await act(async()=>form.querySelector<HTMLInputElement>('[data-settle-receipt="rcpt-ui"] input')!.click());await click('提交复核',form);
 form=getByRole(document.body,'dialog',{name:'提交结算'});expect(queryByRole(form,'button',{name:'提交复核'})).toBeNull();expect(getByLabelText(form,'结算说明').matches(':disabled')).toBe(true);
 await click('核对原操作结果',form);expect(store.value.recover).toHaveBeenCalledOnce();expect(store.value.run).toHaveBeenCalledOnce();expect(store.value.state.payables.settlements).toHaveLength(1);expect(queryByRole(document.body,'dialog',{name:'提交结算'})).toBeNull();expect(go).toHaveBeenLastCalledWith('payment-vouchers',store.value.state.payables.settlements[0].id,{section:'payables'},{keepScroll:true});
});

it('shows settlement actions only to the responsible purchaser or finance role',()=>{
 prepaidWithReceipt();const result=as('sales','业务',{type:'payable.settlement.submit',payload:{purchaseId:po.id,receiptIds:['rcpt-ui']}});route.id=result.id;
 store.value.userId='sales';store.value.permissions=[SETTLEMENT_SCOPES.submit];render();expect(queryByRole(document.body,'button',{name:'确认结算'})).toBeNull();expect(queryByRole(document.body,'button',{name:'退回结算'})).toBeNull();expect(queryByRole(document.body,'button',{name:'撤回结算'})).toBeTruthy();expect(document.body.textContent).not.toContain('需要核销权限');
 store.value.userId='another-sales';render();expect(queryByRole(document.body,'button',{name:'撤回结算'})).toBeNull();
 store.value.userId='finance';store.value.permissions=[SETTLEMENT_SCOPES.confirm];render();expect(queryByRole(document.body,'button',{name:'撤回结算'})).toBeNull();expect((getByRole(document.body,'button',{name:'确认结算'}) as HTMLButtonElement).disabled).toBe(false);
});

it('opens the exact recovered settlement after a reload without recreating or resubmitting the draft',async()=>{
 prepaidWithReceipt();store.value.permissions=[SETTLEMENT_SCOPES.submit];route.id=po.id;const command={type:'payable.settlement.submit',payload:{purchaseId:po.id,receiptIds:['rcpt-ui']}};
 const result=as('sales','业务',command);store.value.userId='sales';store.value.pending={kind:'command',workspaceId:'space',requestId:'restored',actorId:'sales',command};store.value.recover=vi.fn(async()=>{store.value.pending=null;render();return{requestId:'restored',revision:2,result};});render();
 const form=getByRole(document.body,'dialog',{name:'提交结算'});await click('核对原操作结果',form);expect(store.value.run).not.toHaveBeenCalled();expect(store.value.state.payables.settlements).toHaveLength(1);expect(queryByRole(document.body,'dialog',{name:'提交结算'})).toBeNull();expect(go).toHaveBeenLastCalledWith('payment-vouchers',result.id,{section:'payables'},{keepScroll:true});
});

it('retains the recovery action after another network failure and does not navigate a new contract to the old result',async()=>{
 prepaidWithReceipt();store.value.permissions=[SETTLEMENT_SCOPES.submit];route.id=po.id;
 store.value.run=vi.fn(async(command:any)=>{store.value.pending={kind:'command',workspaceId:'space',requestId:'lost',actorId:'finance',command};render();throw Object.assign(new Error('网络连接中断'),{mistPendingCommand:{workspaceId:'space',requestId:'lost',actorId:'finance'}});});
 let resolve!:Function;store.value.recover=vi.fn().mockRejectedValueOnce(new Error('仍未连接')).mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));render();
 let form=getByRole(document.body,'dialog',{name:'提交结算'});await act(async()=>form.querySelector<HTMLInputElement>('[data-settle-receipt="rcpt-ui"] input')!.click());await click('提交复核',form);await click('核对原操作结果',getByRole(document.body,'dialog',{name:'提交结算'}));
 form=getByRole(document.body,'dialog',{name:'提交结算'});expect(form.textContent).toContain('仍未连接');expect((getByRole(form,'button',{name:'核对原操作结果'}) as HTMLButtonElement).disabled).toBe(false);await click('核对原操作结果',form);
 store.value.state.fulfillment.purchases.push({...po,id:'next-contract',code:'PO-NEXT'});route={...route,id:'next-contract'};render();await act(async()=>{store.value.pending=null;resolve({requestId:'lost',revision:2,result:{id:'old-settlement'}});});expect(go).not.toHaveBeenCalledWith('payment-vouchers','old-settlement',expect.anything(),expect.anything());expect((getByLabelText(document.body,'结算合同') as HTMLSelectElement).value).toBe('next-contract');
});
it('locks the bill form while registration is in flight',async()=>{
  let finish!:()=>void;const original=store.value.run;store.value.run=vi.fn(()=>new Promise<any>(resolve=>{finish=()=>resolve(undefined);}));
  render();await click(/待登记来源/);await click('登记票据',getByRole(host,'table',{name:'待登记来源合同'}));
  const dialog=getByRole(document.body,'dialog',{name:'登记供应商票据'});
  input('供应商发票号','VAT-LOCK-01');input('税额','1');input('到期日',day);
  await click('登记应付',dialog);
  expect((getByLabelText(dialog,'供应商发票号') as HTMLInputElement).matches(':disabled')).toBe(true);
  await act(async()=>finish());store.value.run=original;
});

it('shows only scoped purchase lines for a partially visible supplier invoice',()=>{store.value.state.partialPayableBills=[{id:'part',code:'AP-PART',supplier:'供应商',currency:'USD',lines:[{purchaseId:'p',purchaseCode:'PO-OWN',kind:'finished',amount:40}],hiddenCount:1,voided:false}];render();const list=getByRole(host,'list',{name:'部分可见应付票据'});expect(list.textContent).toContain('AP-PART');expect(list.textContent).toContain('PO-OWN');expect(list.textContent).toContain('40.00');expect(list.textContent).toContain('另含其他范围业务');expect(list.textContent).not.toContain('100.00');});
it('prefills the prepayment plan from a stated percentage in the contract terms only',()=>{
 expect(termsPrepayment({quantity:2400,price:46.5,terms:'30% 预付，余款到货验收后 30 天'})).toBe('33480');
 expect(termsPrepayment({quantity:500,price:452,terms:'定金 20%，出运前付清'})).toBe('45200');
 expect(termsPrepayment({quantity:6600,price:0.08,terms:'月结 30 天'})).toBe('');
 expect(termsPrepayment({quantity:10,price:3,terms:'150% 预付'})).toBe('');
});

it('税基被掩码时票据详情的税额与税率都显示“已隐藏”，价税合计照常', () => {
 const added = applyMistCommand(store.value.state, { type: 'payable.bill.register', payload: { supplierId: po.supplierId, invoiceNo: 'MASK-01', invoiceDate: day, currency: 'CNY', amount: 1130, taxAmount: 130, taxRate: '13%', lines: [{ purchaseId: po.id, amount: 1130 }], due: day, dueBasis: '按合同' } } as any, ctx);
 store.value.state = { ...added.state, payables: { ...added.state.payables, bills: added.state.payables.bills.map((b: any) => ({ ...b, taxAmount: 0, taxRate: '', taxMasked: true })) } };
 route.id = added.result.id!; render();
 expect(host.textContent).toContain('已隐藏'); expect(host.textContent).not.toContain('13%'); expect(host.textContent).not.toContain('未填写');
});

it('两级付款申请完成一级审批后，付款申请页显示“待二级审批”与两级审批进度', () => {
  reg('VAT-DUAL', 60000);
  const bill = store.value.state.payables.bills[0];
  const reqRes = actAs('finance', { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po.supplierId, currency: 'CNY', lines: [{ billId: bill.id, amount: 60000 }], reason: '大额首笔付款', fileIds: [] } });
  const reqId = reqRes.id as string;
  const approved1 = applyMistCommand(store.value.state, { type: 'payable.request.decide', payload: { id: reqId, decision: 'approved', note: '一级通过' } }, { id: () => 'd1', now: new Date().toISOString(), actorName: '周明远', actorId: 'manager', authority: { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['manager'], pay_gt5: ['manager'], pay_new_supplier: ['director'] } } } as any);
  store.value.state = approved1.state;
  route = { view: 'payment-vouchers', section: 'payables', id: reqId }; render();
  expect(host.textContent).toContain('待二级审批');
  const tierEl = host.querySelector('[data-payment-tier]') as HTMLElement;
  expect(tierEl?.textContent).toContain('已批：5 万元以上档（周明远）');
  expect(tierEl?.textContent).toContain('还差：首笔付款加签（总经理级）');
});

it('W6: embeds source contract summary and fabric processing loss verification in SettlementDetail and SettlementConfirmDialog', async () => {
  const f = fabricStagedFixture({ greigeQty: 1000, lossPercent: 5 });
  const deliveryId = f.deliver(1000);
  f.run({ type: 'fulfillment.materials.confirm', payload: { kind: 'direct', id: deliveryId, acceptedQuantity: 1000, rejectedQuantity: 0, expectedReceivingRevision: 0, evidence: '染厂点收' } });
  f.release();
  f.run({ type: 'fulfillment.procurement.receive', payload: { id: f.dyeing, quantity: 900, rejected: 0, destination: 'supplier', location: '上海仓', date: '2026-10-13', evidence: '出缸回交', fileIds: [] } });
  const dye = f.state.fulfillment.purchases.find(p => p.id === f.dyeing)!;
  const rc = f.state.fulfillment.receipts.find(r => r.purchaseId === f.dyeing)!;
  f.state.payables!.settlements = [{ id: 'st-dye', code: 'ST-DYE-01', purchaseId: dye.id, purchaseCode: dye.code, supplierId: dye.supplierId, supplier: dye.supplier, currency: dye.currency, unit: dye.unit, price: dye.price, receiptIds: [rc.id], quantity: 900, rejected: 0, amount: 3780, final: false, disputes: [], note: '', fileIds: [], state: 'pending', submitterId: 'sales', submittedBy: '业务员', submittedAt: '2026-10-13T12:00:00Z' }];
  store.value.state = f.state;
  route = { view: 'payment-vouchers', section: 'payables', id: 'st-dye' }; render();
  const detailCtx = host.querySelector(`[data-settlement-contract-context="${dye.id}"]`)!;
  expect(detailCtx).toBeTruthy();
  expect(detailCtx.textContent).toContain(dye.code);
  expect(detailCtx.textContent).toContain('3600 米');
  expect(detailCtx.textContent).toContain('月结30天');
  expect(detailCtx.textContent).toContain('1000 米');
  expect(detailCtx.textContent).toContain('900 米');
  expect(detailCtx.textContent).toContain('10% / 5%');
  expect(detailCtx.textContent).toContain('50 米');
  expect(detailCtx.textContent).toContain('430.00 CNY');
  await click('确认结算');
  const cd = getByRole(document.body, 'dialog', { name: '确认结算' });
  const dlgCtx = cd.querySelector(`[data-settlement-contract-context="${dye.id}"]`)!;
  expect(dlgCtx).toBeTruthy();
  expect(dlgCtx.textContent).toContain('月结30天');
  expect(dlgCtx.textContent).toContain('10% / 5%');
  expect(dlgCtx.textContent).toContain('430.00 CNY');
});

it('W6: adds source contract full-detail jump on payment request and shows qty x price and received on bill source checkboxes', async () => {
  const s = store.value.state;
  po.quantity = 200; po.price = 45; po.received = 120; po.unit = '米';
  s.payables.bills = [{ id: 'bill-w6', code: 'AP-W6', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: 'INV-W6', invoiceDate: day, currency: po.currency, amount: 5400, taxAmount: 621.24, taxRate: '13%', lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 5400 }], due: day, dueBasis: '验收后付', state: 'open', registeredAt: ctx.now, registeredBy: '财务', fileIds: [], note: '' }];
  s.payables.requests = [{ id: 'req-w6', code: 'PR-W6', purpose: 'bill', supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, amount: 5400, lines: [{ billId: 'bill-w6', billCode: 'AP-W6', invoiceNo: 'INV-W6', amount: 5400 }], reason: '到期付款', fileIds: [], requesterId: 'buyer', requester: '经办人', submittedAt: ctx.now, reviewerIds: ['manager'], snapshot: [{ label: '金额', value: '5,400.00 CNY' }], state: 'pending', paymentHistory: [] }];
  route = { view: 'payment-vouchers', section: 'payables', id: 'req-w6' }; render();
  await click('查看来源合同');
  expect(go).toHaveBeenCalledWith('procurement', po.id, { detail: 'full' });
  await click('登记供应商票据');
  const dlg = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  select('供应商', po.supplierId);
  const row = dlg.querySelector(`[data-bill-source="${po.id}"]`)!;
  expect(row.textContent).toContain('200 米 × 45.00 CNY');
  expect(row.textContent).toContain('已收货 120 米');
});

it('W13: filters all 6 payable sub-views with SearchField, syncs USD currency & full-amount buttons, clears bill links on supplier switch, and supports settlement shortcuts', async () => {
  const s = store.value.state;
  const usdPo = { ...po, id: 'po-usd', code: 'PO-USD-1', supplierId: 'sup-usd', supplier: 'Nordic Mills', currency: 'USD', quantity: 100, price: 10, received: 100, terms: '月结30天' };
  s.fulfillment.purchases.push(usdPo);
  s.market.suppliers.push({ id: 'sup-usd', name: 'Nordic Mills', country: 'Sweden', defaultCurrency: 'USD', status: 'active' } as any);
  s.payables.bills = [
    { id: 'bill-cny', code: 'AP-CNY-1', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: 'INV-CNY-88', invoiceDate: day, currency: 'CNY', amount: 1000, taxAmount: 115.04, taxRate: '13%', lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 1000 }], due: day, dueBasis: '月结', state: 'open', registeredAt: ctx.now, registeredBy: '财务', fileIds: [], note: '' },
    { id: 'bill-usd-1', code: 'AP-USD-1', supplierId: 'sup-usd', supplier: 'Nordic Mills', invoiceNo: 'INV-NORD-01', invoiceDate: day, currency: 'USD', amount: 600, taxAmount: 0, taxRate: '免税', lines: [{ purchaseId: 'po-usd', purchaseCode: 'PO-USD-1', kind: po.kind, amount: 600 }], due: day, dueBasis: '月结', state: 'open', registeredAt: ctx.now, registeredBy: '财务', fileIds: [], note: '' },
    { id: 'bill-usd-2', code: 'AP-USD-2', supplierId: 'sup-usd', supplier: 'Nordic Mills', invoiceNo: 'INV-NORD-02', invoiceDate: day, currency: 'USD', amount: 400, taxAmount: 0, taxRate: '免税', lines: [{ purchaseId: 'po-usd', purchaseCode: 'PO-USD-1', kind: po.kind, amount: 400 }], due: day, dueBasis: '月结', state: 'open', registeredAt: ctx.now, registeredBy: '财务', fileIds: [], note: '' },
  ];
  // 已有 200 USD 待审申请占用 bill-usd-1，故 bill-usd-1 可申额度为 400 USD
  s.payables.requests = [
    { id: 'req-usd-1', code: 'PR-USD-1', purpose: 'bill', supplierId: 'sup-usd', supplier: 'Nordic Mills', currency: 'USD', amount: 200, lines: [{ billId: 'bill-usd-1', billCode: 'AP-USD-1', invoiceNo: 'INV-NORD-01', amount: 200 }], reason: '先付部分', fileIds: [], requesterId: 'buyer', requester: '经办人', submittedAt: ctx.now, reviewerIds: ['manager'], snapshot: [], state: 'pending', paymentHistory: [] },
  ];
  // 有一笔 500 USD 未分配付款用于测试分配「全额」= min(open, 剩余未分配)
  s.payables.payments = [
    { id: 'sp-usd-1', code: 'SP-USD-1', purpose: 'bill', supplierId: 'sup-usd', supplier: 'Nordic Mills', currency: 'USD', amount: 500, date: day, reference: 'TT-NORD-500', actor: '财务', createdAt: ctx.now, fileIds: [], note: '' },
  ];
  s.payables.plans = [
    { id: 'pl-usd-1', code: 'PP-USD-1', stage: 'prepayment', purchaseId: 'po-usd', purchaseCode: 'PO-USD-1', supplierId: 'sup-usd', supplier: 'Nordic Mills', currency: 'USD', amount: 300, trigger: '签约付', basis: '合同', state: 'active', registeredAt: ctx.now, registeredBy: '财务', note: '' },
  ];
  s.payables.settlements = [
    { id: 'st-usd-1', code: 'ST-USD-1', purchaseId: 'po-usd', purchaseCode: 'PO-USD-1', supplierId: 'sup-usd', supplier: 'Nordic Mills', currency: 'USD', price: 10, unit: '米', quantity: 50, rejected: 0, amount: 500, receiptIds: [], disputes: [], final: false, state: 'pending', submittedAt: ctx.now, submittedBy: '经办人', submitterId: 'buyer', note: '' },
  ];
  render();

  // 1. 统一 SearchField 跨 6 个子视图过滤与空态
  const search = host.querySelector('input[placeholder*="搜索编号"]') as HTMLInputElement;
  expect(search).toBeTruthy();
  const typeSearch = (v: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, v);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  typeSearch('INV-NORD-01');
  expect(host.textContent).toContain('AP-USD-1');
  expect(host.textContent).not.toContain('AP-CNY-1');

  // 切到付款申请子视图，搜索无匹配时展示清空搜索空态，搜 Nordic 时展示 PR-USD-1
  await click(/^付款申请 ·/);
  expect(host.textContent).toContain('没有符合筛选的付款申请');
  await click('清空搜索');
  expect(host.textContent).toContain('PR-USD-1');

  await click(/^结算 ·/);
  typeSearch('ST-USD-1');
  expect(host.textContent).toContain('ST-USD-1');
  typeSearch('NOT-FOUND');
  expect(host.textContent).toContain('没有符合筛选的结算');

  await click(/^付款计划 ·/);
  expect(host.textContent).toContain('没有符合筛选的付款计划');
  typeSearch('PP-USD-1');
  expect(host.textContent).toContain('PP-USD-1');

  await click(/^待登记来源 ·/);
  typeSearch(po.code);
  expect(host.textContent).toContain(po.code);

  await click(/^供应商付款 ·/);
  typeSearch('TT-NORD-500');
  expect(host.textContent).toContain('SP-USD-1');
  typeSearch('');

  // 2. 申请票据付款：切到 USD 供应商自动同步 currency=USD；行级「全额」填 availableMinor/100 (=400)
  await click('申请票据付款');
  const reqDlg = getByRole(document.body, 'dialog', { name: '申请票据付款' });
  select('收款供应商', 'sup-usd', reqDlg);
  expect((getByLabelText(reqDlg, '币种') as HTMLSelectElement).value).toBe('USD');
  expect(reqDlg.textContent).toContain('AP-USD-1');
  await click('AP-USD-1 全额', reqDlg);
  expect((getByLabelText(reqDlg, 'AP-USD-1 申请金额') as HTMLInputElement).value).toBe('400');
  await click('取消', reqDlg);
  await click('放弃更改离开', getByRole(document.body, 'dialog', { name: '离开此页面？' }));

  // 3. 分配付款：500 USD 未分配，给 400 USD 的 AP-USD-2 点「全额」填 400，再给 600 USD 的 AP-USD-1 点「全额」只填剩余 100；
  // 即使在另一行异常输入负数，也绝不反推拉高本行「全额」上限超过 payable(500)
  await click(/供应商付款/);
  const payTable = getByRole(host, 'table', { name: '供应商付款' });
  await act(async () => [...payTable.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(r => r.textContent?.includes('SP-USD-1'))!.click());
  await click('分配到应付');
  const allocDlg = getByRole(document.body, 'dialog', { name: '分配付款到应付' });
  const allocBill2 = getByLabelText(allocDlg, 'AP-USD-2 分配金额') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(allocBill2, '-100');
    allocBill2.dispatchEvent(new Event('input', { bubbles: true }));
    allocBill2.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('AP-USD-1 全额', allocDlg);
  expect((getByLabelText(allocDlg, 'AP-USD-1 分配金额') as HTMLInputElement).value).toBe('500');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(getByLabelText(allocDlg, 'AP-USD-1 分配金额') as HTMLInputElement, '');
    (getByLabelText(allocDlg, 'AP-USD-1 分配金额') as HTMLInputElement).dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('AP-USD-2 全额', allocDlg);
  expect(allocBill2.value).toBe('400');
  await click('AP-USD-1 全额', allocDlg);
  expect((getByLabelText(allocDlg, 'AP-USD-1 分配金额') as HTMLInputElement).value).toBe('100');
  await click('取消', allocDlg);
  await click('放弃更改离开', getByRole(document.body, 'dialog', { name: '离开此页面？' }));

  // 4. 登记供应商票据：选供应商后勾选合同（产生 links），切换供应商时 lines 与 links 一并清空
  s.payables.settlements.push({ id: 'st-cny-conf', code: 'ST-CNY-1', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, price: po.price, unit: po.unit, quantity: 10, rejected: 0, amount: 1000, receiptIds: [], disputes: [], final: false, state: 'confirmed', submittedAt: ctx.now, submittedBy: '经办人', submitterId: 'buyer', note: '', confirmation: { actor: '财务', at: ctx.now, prepaymentApplied: 0, suggestedPrepayment: 0, note: '确认' } });
  await click('登记供应商票据');
  const billDlg = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  select('供应商', po.supplierId, billDlg);
  await act(async () => billDlg.querySelector<HTMLInputElement>(`[data-bill-source="${po.id}"] input[type="checkbox"]`)!.click());
  expect((getByLabelText(billDlg, `${po.code} 关联结算`) as HTMLSelectElement).value).toBe('st-cny-conf');
  select('供应商', 'sup-usd', billDlg);
  select('供应商', po.supplierId, billDlg);
  expect(billDlg.querySelector<HTMLInputElement>(`[data-bill-source="${po.id}"] input[type="checkbox"]`)!.checked).toBe(false);
  await click('取消', billDlg);
  await click('放弃更改离开', getByRole(document.body, 'dialog', { name: '离开此页面？' }));

  // 5. 提交结算：多条可结算实收支持「全选可结算」/「取消全选」，争议行支持行末「删除」
  const poMulti = { ...po, id: 'po-multi', code: 'PO-MULTI', supplierId: po.supplierId, supplier: po.supplier, quantity: 200, price: 10, received: 120 };
  s.fulfillment.purchases.push(poMulti);
  s.fulfillment.receipts.push(
    { id: 'rc-m1', purchaseId: 'po-multi', quantity: 50, rejected: 0, destination: 'warehouse', location: '嘉兴仓', date: day, evidence: '批次1', fileIds: [], actor: '仓库', createdAt: ctx.now },
    { id: 'rc-m2', purchaseId: 'po-multi', quantity: 70, rejected: 0, destination: 'warehouse', location: '嘉兴仓', date: day, evidence: '批次2', fileIds: [], actor: '仓库', createdAt: ctx.now },
  );
  await click('提交结算');
  const settleDlg = getByRole(document.body, 'dialog', { name: '提交结算' });
  select('结算合同', 'po-multi', settleDlg);
  expect(settleDlg.querySelector<HTMLInputElement>('[data-settle-receipt="rc-m1"] input')!.checked).toBe(false);
  await click('全选可结算', settleDlg);
  expect(settleDlg.querySelector<HTMLInputElement>('[data-settle-receipt="rc-m1"] input')!.checked).toBe(true);
  expect(settleDlg.querySelector<HTMLInputElement>('[data-settle-receipt="rc-m2"] input')!.checked).toBe(true);
  await click('取消全选', settleDlg);
  expect(settleDlg.querySelector<HTMLInputElement>('[data-settle-receipt="rc-m1"] input')!.checked).toBe(false);

  await click('添加争议 / 扣款', settleDlg);
  await click('添加争议 / 扣款', settleDlg);
  const setInputVal = (label: string, val: string) => act(() => {
    const el = getByLabelText(settleDlg, label) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  setInputVal('争议说明 1', '误加行');
  setInputVal('争议说明 2', '保留行');
  await click('删除争议 1', settleDlg);
  expect((getByLabelText(settleDlg, '争议说明 1') as HTMLInputElement).value).toBe('保留行');
  expect(settleDlg.querySelector('[aria-label="争议说明 2"]')).toBeNull();
});

it('W18: billDraft guards dirty edits across cancel, scrim, Esc, in-app nav and beforeunload; allows clean/reverted close; restores on fail and releases on submit', async () => {
  let navAttempt: ((fn: () => void) => void) | undefined;
  function GuardedPayables() {
    const nav = usePageNavigationController();
    navAttempt = nav.attempt;
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() } as any}>
              <FinancePayables />
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  const renderGuarded = () => act(() => root.render(<GuardedPayables />));
  let nextError: string | null = null;
  store.value.run = vi.fn(async (command: any) => {
    if (nextError) {
      const msg = nextError;
      nextError = null;
      throw new Error(msg);
    }
    const r = applyMistCommand(store.value.state, command, ctx);
    store.value.state = r.state;
    renderGuarded();
    return { requestId: 'req', revision: 1, result: r.result };
  });
  renderGuarded();

  // Open from source contract with prefilled supplier, contract line, tax rate, due date & basis -> clean state exits immediately
  await click(/待登记来源/);
  await click('登记票据', getByRole(host, 'table', { name: '待登记来源合同' }));
  let billDlg = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  const cleanUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(cleanUnload);
  expect(cleanUnload.defaultPrevented).toBe(false);
  await click('取消', billDlg);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '登记供应商票据' })).toBeNull();

  // Reopen, edit invoiceNo and revert -> clean again
  await click('登记票据', getByRole(host, 'table', { name: '待登记来源合同' }));
  billDlg = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  input('供应商发票号', 'INV-GUARD-01');
  const dirtyUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(dirtyUnload);
  expect(dirtyUnload.defaultPrevented).toBe(true);
  input('供应商发票号', '');
  const revertedUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(revertedUnload);
  expect(revertedUnload.defaultPrevented).toBe(false);

  // Dirty again -> intercept scrim, Esc, in-app nav, and cancel
  input('供应商发票号', 'INV-GUARD-02');
  const scrim = document.body.querySelector('.mist-scrim') as HTMLElement;
  await act(async () => scrim.click());
  let guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('继续编辑', guardDlg);
  expect((getByLabelText(billDlg, '供应商发票号') as HTMLInputElement).value).toBe('INV-GUARD-02');

  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('继续编辑', guardDlg);

  const blockedNav = vi.fn();
  await act(async () => navAttempt!(blockedNav));
  expect(blockedNav).not.toHaveBeenCalled();
  guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('继续编辑', guardDlg);

  // Submit fails -> restore() keeps guard active
  nextError = '发票号重复，登记失败';
  await click('登记应付', billDlg);
  expect(billDlg.textContent).toContain('发票号重复，登记失败');
  const failUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(failUnload);
  expect(failUnload.defaultPrevented).toBe(true);
  await click('取消', billDlg);
  guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('继续编辑', guardDlg);

  // Submit succeeds -> release() closes dialog and navigates without prompting
  await click('登记应付', billDlg);
  expect(queryByRole(document.body, 'dialog', { name: '登记供应商票据' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  const okUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(okUnload);
  expect(okUnload.defaultPrevented).toBe(false);
});

it('W37: filters payables by supplier context from payables:supplier:<id>, preserves it on row click, and restores all suppliers on one-click clear', async () => {
  const s = store.value.state;
  const supA = s.market.suppliers[0];
  const supB = s.market.suppliers.find((x: any) => x.id !== supA.id)!;
  expect(supA && supB).toBeTruthy();
  const poB = { ...po, id: 'po-w37-b', code: 'PO-W37-B', supplierId: supB.id, supplier: supB.name, state: 'approved' };
  s.fulfillment.purchases.push(poB);
  s.payables.bills = [
    {
      id: 'bill-w37-a', code: 'AP-W37-A', supplierId: supA.id, supplier: supA.name,
      invoiceNo: 'INV-A', invoiceDate: day, currency: 'CNY', amount: 1000, taxAmount: 0, taxRate: '',
      lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 1000 }],
      terms: [], due: day, dueBasis: '合同条款', fileIds: [], note: '', state: 'open',
      registeredAt: ctx.now, registeredBy: '财务',
    },
    {
      id: 'bill-w37-b', code: 'AP-W37-B', supplierId: supB.id, supplier: supB.name,
      invoiceNo: 'INV-B', invoiceDate: day, currency: 'CNY', amount: 2500, taxAmount: 0, taxRate: '',
      lines: [{ purchaseId: poB.id, purchaseCode: poB.code, kind: poB.kind, amount: 2500 }],
      terms: [], due: day, dueBasis: '合同条款', fileIds: [], note: '', state: 'open',
      registeredAt: ctx.now, registeredBy: '财务',
    },
  ];
  s.payables.payments = [
    { id: 'sp-w37-a', paymentId: 'pay-a', code: 'SP-A', supplierId: supA.id, supplier: supA.name, date: day, amount: 300, currency: 'CNY', reference: 'REF-A', fileIds: [], note: '', createdAt: ctx.now, actor: '财务' },
    { id: 'sp-w37-b', paymentId: 'pay-b', code: 'SP-B', supplierId: supB.id, supplier: supB.name, date: day, amount: 600, currency: 'CNY', reference: 'REF-B', fileIds: [], note: '', createdAt: ctx.now, actor: '财务' },
  ];

  route = { view: 'payment-vouchers', section: `payables:supplier:${supA.id}` };
  render();

  const filterBar = host.querySelector(`[data-supplier-filter="${supA.id}"]`) as HTMLElement;
  expect(filterBar).toBeTruthy();
  expect(filterBar.textContent).toContain(supA.name);

  const summaryTable = getByRole(host, 'table', { name: '供应商应付汇总' });
  expect(summaryTable.textContent).toContain(supA.name);
  expect(summaryTable.textContent).not.toContain(supB.name);

  const billsTable = getByRole(host, 'table', { name: '应付票据' });
  expect(billsTable.textContent).toContain('AP-W37-A');
  expect(billsTable.textContent).not.toContain('AP-W37-B');
  expect(host.textContent).toContain('应付票据 · 1');
  expect(host.textContent).toContain('供应商付款 · 1');

  // 点击单据行保持供应商筛选上下文
  const rowA = [...billsTable.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('AP-W37-A')) as HTMLElement;
  await act(async () => rowA.click());
  expect(go).toHaveBeenLastCalledWith('payment-vouchers', 'bill-w37-a', { section: `payables:supplier:${supA.id}` }, { keepScroll: true });

  // 切到供应商付款页签仍只看该供应商
  await click(/^供应商付款 · 1/);
  const payTable = getByRole(host, 'table', { name: '供应商付款' });
  expect(payTable.textContent).toContain('SP-A');
  expect(payTable.textContent).not.toContain('SP-B');

  // 切回票据并点登记供应商票据自动预选当前供应商
  await click(/^应付票据 · 1/);
  await click('登记供应商票据');
  const billDlg = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  expect((getByLabelText(billDlg, '供应商') as HTMLSelectElement).value).toBe(supA.id);
  await click('取消', billDlg);

  // 一键清空恢复查看全部供应商
  await click('查看全部供应商');
  expect(go).toHaveBeenLastCalledWith('payment-vouchers', undefined, { section: 'payables' }, { keepScroll: true });
  expect(host.querySelector('[data-supplier-filter]')).toBeNull();
  expect(getByRole(host, 'table', { name: '供应商应付汇总' }).textContent).toContain(supB.name);
  expect(getByRole(host, 'table', { name: '应付票据' }).textContent).toContain('AP-W37-B');
  expect(host.textContent).toContain('应付票据 · 2');
  expect(host.textContent).toContain('供应商付款 · 2');
});

it('W18: payDraft guards dirty edits across cancel, scrim, Esc, in-app nav and beforeunload; allows clean/reverted close; restores on fail and releases on submit', async () => {
  // Prepare a registered payable bill and supplier bank account for payment request
  const s = store.value.state;
  const sup = s.market.suppliers.find((x: any) => x.id === po.supplierId)!;
  sup.bankAccounts = [{ id: 'ba-1', state: 'active', currency: po.currency, accountName: sup.name, bankName: '测试银行', accountNo: '62220001', addedAt: '2026-01-01T00:00:00Z' }];
  const reg = applyMistCommand(s, {
    type: 'payable.bill.register',
    payload: {
      supplierId: po.supplierId,
      invoiceNo: 'INV-PAY-1',
      invoiceDate: day,
      currency: po.currency,
      amount: 1000,
      taxAmount: 115.04,
      taxRate: '13%',
      lines: [{ purchaseId: po.id, amount: 1000 }],
      due: day,
      dueBasis: '测试条款',
      note: '',
      fileIds: [],
    },
  }, ctx);
  store.value.state = reg.state;

  let navAttempt: ((fn: () => void) => void) | undefined;
  function GuardedPayables() {
    const nav = usePageNavigationController();
    navAttempt = nav.attempt;
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() } as any}>
              <FinancePayables />
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  const renderGuarded = () => act(() => root.render(<GuardedPayables />));
  let nextError: string | null = null;
  store.value.run = vi.fn(async (command: any) => {
    if (nextError) {
      const msg = nextError;
      nextError = null;
      throw new Error(msg);
    }
    const r = applyMistCommand(store.value.state, command, ctx);
    store.value.state = r.state;
    renderGuarded();
    return { requestId: 'req', revision: 1, result: r.result };
  });
  route = { view: 'payment-vouchers', section: 'payables', id: String(reg.result.id) };
  renderGuarded();

  // Open payment request from bill detail with prefilled supplier, currency & available amount -> clean exit without prompt
  await click('申请付款');
  let payDlg = getByRole(document.body, 'dialog', { name: '申请票据付款' });
  const cleanUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(cleanUnload);
  expect(cleanUnload.defaultPrevented).toBe(false);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '申请票据付款' })).toBeNull();

  // Reopen, fill payment basis -> dirty -> revert -> clean again
  await click('申请付款');
  payDlg = getByRole(document.body, 'dialog', { name: '申请票据付款' });
  const setNote = (val: string) => act(() => {
    const area = getByLabelText(payDlg, '付款依据') as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, val);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  setNote('按到期日申请货款');
  const dirtyUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(dirtyUnload);
  expect(dirtyUnload.defaultPrevented).toBe(true);
  setNote('');
  const revertedUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(revertedUnload);
  expect(revertedUnload.defaultPrevented).toBe(false);

  // Dirty again -> intercept scrim, Esc, in-app nav, cancel
  setNote('核对发票后申请付款');
  await act(async () => (document.body.querySelector('.mist-scrim') as HTMLElement).click());
  let guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('继续编辑', guardDlg);

  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('继续编辑', guardDlg);

  const blockedNav = vi.fn();
  await act(async () => navAttempt!(blockedNav));
  expect(blockedNav).not.toHaveBeenCalled();
  guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('继续编辑', guardDlg);

  // Submit fails -> restore() keeps guard active
  nextError = '付款申请提交失败';
  await click('提交审批', payDlg);
  expect(payDlg.textContent).toContain('付款申请提交失败');
  const failUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(failUnload);
  expect(failUnload.defaultPrevented).toBe(true);
  await click('取消', payDlg);
  guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('继续编辑', guardDlg);

  // Submit succeeds -> release() closes dialog without prompting
  await click('提交审批', payDlg);
  expect(queryByRole(document.body, 'dialog', { name: '申请票据付款' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  const okUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(okUnload);
  expect(okUnload.defaultPrevented).toBe(false);
});

it('W37: filters payables by supplier context from payables:supplier:<id>, preserves it on row click, and restores all suppliers on one-click clear', async () => {
  const s = store.value.state;
  const supA = s.market.suppliers[0];
  const supB = s.market.suppliers.find((x: any) => x.id !== supA.id)!;
  expect(supA && supB).toBeTruthy();
  const poB = { ...po, id: 'po-w37-b', code: 'PO-W37-B', supplierId: supB.id, supplier: supB.name, state: 'approved' };
  s.fulfillment.purchases.push(poB);
  s.payables.bills = [
    {
      id: 'bill-w37-a', code: 'AP-W37-A', supplierId: supA.id, supplier: supA.name,
      invoiceNo: 'INV-A', invoiceDate: day, currency: 'CNY', amount: 1000, taxAmount: 0, taxRate: '',
      lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 1000 }],
      terms: [], due: day, dueBasis: '合同条款', fileIds: [], note: '', state: 'open',
      registeredAt: ctx.now, registeredBy: '财务',
    },
    {
      id: 'bill-w37-b', code: 'AP-W37-B', supplierId: supB.id, supplier: supB.name,
      invoiceNo: 'INV-B', invoiceDate: day, currency: 'CNY', amount: 2500, taxAmount: 0, taxRate: '',
      lines: [{ purchaseId: poB.id, purchaseCode: poB.code, kind: poB.kind, amount: 2500 }],
      terms: [], due: day, dueBasis: '合同条款', fileIds: [], note: '', state: 'open',
      registeredAt: ctx.now, registeredBy: '财务',
    },
  ];
  s.payables.payments = [
    { id: 'sp-w37-a', paymentId: 'pay-a', code: 'SP-A', supplierId: supA.id, supplier: supA.name, date: day, amount: 300, currency: 'CNY', reference: 'REF-A', fileIds: [], note: '', createdAt: ctx.now, actor: '财务' },
    { id: 'sp-w37-b', paymentId: 'pay-b', code: 'SP-B', supplierId: supB.id, supplier: supB.name, date: day, amount: 600, currency: 'CNY', reference: 'REF-B', fileIds: [], note: '', createdAt: ctx.now, actor: '财务' },
  ];

  route = { view: 'payment-vouchers', section: `payables:supplier:${supA.id}` };
  render();

  const filterBar = host.querySelector(`[data-supplier-filter="${supA.id}"]`) as HTMLElement;
  expect(filterBar).toBeTruthy();
  expect(filterBar.textContent).toContain(supA.name);

  const summaryTable = getByRole(host, 'table', { name: '供应商应付汇总' });
  expect(summaryTable.textContent).toContain(supA.name);
  expect(summaryTable.textContent).not.toContain(supB.name);

  const billsTable = getByRole(host, 'table', { name: '应付票据' });
  expect(billsTable.textContent).toContain('AP-W37-A');
  expect(billsTable.textContent).not.toContain('AP-W37-B');
  expect(host.textContent).toContain('应付票据 · 1');
  expect(host.textContent).toContain('供应商付款 · 1');

  // 点击单据行保持供应商筛选上下文
  const rowA = [...billsTable.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('AP-W37-A')) as HTMLElement;
  await act(async () => rowA.click());
  expect(go).toHaveBeenLastCalledWith('payment-vouchers', 'bill-w37-a', { section: `payables:supplier:${supA.id}` }, { keepScroll: true });

  // 切到供应商付款页签仍只看该供应商
  await click(/^供应商付款 · 1/);
  const payTable = getByRole(host, 'table', { name: '供应商付款' });
  expect(payTable.textContent).toContain('SP-A');
  expect(payTable.textContent).not.toContain('SP-B');

  // 切回票据并点登记供应商票据自动预选当前供应商
  await click(/^应付票据 · 1/);
  await click('登记供应商票据');
  const billDlg = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  expect((getByLabelText(billDlg, '供应商') as HTMLSelectElement).value).toBe(supA.id);
  await click('取消', billDlg);

  // 一键清空恢复查看全部供应商
  await click('查看全部供应商');
  expect(go).toHaveBeenLastCalledWith('payment-vouchers', undefined, { section: 'payables' }, { keepScroll: true });
  expect(host.querySelector('[data-supplier-filter]')).toBeNull();
  expect(getByRole(host, 'table', { name: '供应商应付汇总' }).textContent).toContain(supB.name);
  expect(getByRole(host, 'table', { name: '应付票据' }).textContent).toContain('AP-W37-B');
  expect(host.textContent).toContain('应付票据 · 2');
  expect(host.textContent).toContain('供应商付款 · 2');
});

it('W46: recalculates or clears derived amount/basis/due when switching purchaseId in payment plan dialog and supplier in bill dialog', async () => {
  const s = store.value.state;
  const po1 = s.fulfillment.purchases[0];
  po1.state = 'approved';
  po1.quantity = 100;
  po1.price = 100; // 10,000
  po1.terms = '30%预付，30天结清';
  const po2 = {
    ...structuredClone(po1),
    id: 'po-w46-2',
    code: 'PO-W46-2',
    supplierId: 'sup-w46-2',
    supplier: '二号染整厂',
    quantity: 200,
    price: 50, // 10,000
    terms: '月结60天',
    received: 200,
  };
  s.fulfillment.purchases.push(po2);
  s.fulfillment.receipts.push({
    id: 'rcpt-w46-2',
    purchaseId: po2.id,
    quantity: 200,
    rejected: 0,
    destination: 'warehouse',
    location: '嘉兴仓',
    date: day,
    evidence: '已验收',
    fileIds: [],
    actor: '仓库',
    createdAt: ctx.now,
  });
  render();

  // 1. 登记付款计划：切来源合同刷新 basis/amount/due
  await click('登记付款计划');
  const planDlg = getByRole(document.body, 'dialog', { name: '登记付款计划' });
  select('来源合同', po1.id);
  expect((getByLabelText(planDlg, '计划金额') as HTMLInputElement).value).toBe('3000');
  expect((getByLabelText(planDlg, '合同条款依据') as HTMLInputElement).value).toBe('合同付款条件：30%预付，30天结清');
  input('计划付款日', day);

  // 切换到无预付比例条款的 po2，旧的 3000 / 30%预付条款 / 计划付款日均不得残留
  select('来源合同', po2.id);
  expect((getByLabelText(planDlg, '计划金额') as HTMLInputElement).value).toBe('');
  expect((getByLabelText(planDlg, '合同条款依据') as HTMLInputElement).value).toBe('合同付款条件：月结60天');
  expect((getByLabelText(planDlg, '计划付款日') as HTMLInputElement).value).toBe('');

  // 切回 po1 后再把计划类型从预付款切到进度款，自动清空预付款默认金额
  select('来源合同', po1.id);
  expect((getByLabelText(planDlg, '计划金额') as HTMLInputElement).value).toBe('3000');
  select('计划类型', 'progress');
  expect((getByLabelText(planDlg, '计划金额') as HTMLInputElement).value).toBe('');
  await click('取消', planDlg);

  // 2. 登记供应商票据：切换供应商清空旧合同预填的 due 与 dueBasis，勾选新供应商合同时按新条款重算
  await click('登记供应商票据');
  const billDlg = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  select('供应商', po1.supplierId);
  const src1Check = billDlg.querySelector(`[data-bill-source="${po1.id}"] input[type="checkbox"]`) as HTMLInputElement;
  await act(async () => src1Check.click());
  const due1 = (getByLabelText(billDlg, '到期日') as HTMLInputElement).value;
  expect(due1).not.toBe('');
  expect((getByLabelText(billDlg, '到期日依据') as HTMLInputElement).value).toBe('合同付款条件：30%预付，30天结清');

  // 切换到供应商 2，due 与 dueBasis 立即清空
  select('供应商', po2.supplierId);
  expect((getByLabelText(billDlg, '到期日') as HTMLInputElement).value).toBe('');
  expect((getByLabelText(billDlg, '到期日依据') as HTMLInputElement).value).toBe('');

  // 勾选供应商 2 的合同，带出新合同条款对应的 due 与 dueBasis
  const src2Check = billDlg.querySelector(`[data-bill-source="${po2.id}"] input[type="checkbox"]`) as HTMLInputElement;
  await act(async () => src2Check.click());
  expect((getByLabelText(billDlg, '到期日') as HTMLInputElement).value).not.toBe(due1);
  expect((getByLabelText(billDlg, '到期日依据') as HTMLInputElement).value).toBe('合同付款条件：月结60天');
});

it('W67-Fix-C: guards apMoney/apUnitPrice non-finite values, surfaces workspace error + refresh, and resets PrepaymentMoveDialog on purchaseId change', async () => {
  expect(apMoney(NaN, 'USD')).toBe('— USD');
  expect(apUnitPrice(Infinity, 'CNY')).toBe('— CNY');

  const refresh = vi.fn();
  store.value.error = '应付拉取失败';
  store.value.refresh = refresh;
  render();
  expect(host.textContent).toContain('应付拉取失败');
  await act(async () => getByRole(host, 'button', { name: '重试' }).click());
  expect(refresh).toHaveBeenCalledTimes(1);
  store.value.error = '';

  const s = store.value.state;
  const p1 = { ...po, id: 'po-mv-1', code: 'PO-MV-1', currency: 'CNY' };
  const p2 = { ...po, id: 'po-mv-2', code: 'PO-MV-2', currency: 'CNY' };
  s.fulfillment.purchases = [p1, p2];
  s.payables.payments = [
    { id: 'sp-mv-1', code: 'SP-1', supplierId: p1.supplierId, supplier: p1.supplier, purpose: 'prepayment', purchaseId: p1.id, currency: 'CNY', amount: 100, date: day, reference: 'R1', actor: '财务', createdAt: ctx.now, fileIds: [] },
    { id: 'sp-mv-2', code: 'SP-2', supplierId: p2.supplierId, supplier: p2.supplier, purpose: 'prepayment', purchaseId: p2.id, currency: 'CNY', amount: 250, date: day, reference: 'R2', actor: '财务', createdAt: ctx.now, fileIds: [] },
  ];
  const mountMove = (pid: string) => act(() => root.render(
    <MistRoot><ToastProvider>
      <PrepaymentMoveDialog kind="refund" purchaseId={pid} state={s} busy={false} allowed failure="" onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} />
    </ToastProvider></MistRoot>,
  ));
  mountMove(p1.id);
  expect((getByLabelText(document.body, '退款金额') as HTMLInputElement).value).toBe('100');
  const reasonNode = getByLabelText(document.body, '退款说明') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reasonNode, '旧合同说明');
    reasonNode.dispatchEvent(new Event('input', { bubbles: true }));
  });
  mountMove(p2.id);
  expect((getByLabelText(document.body, '退款金额') as HTMLInputElement).value).toBe('250');
  expect((getByLabelText(document.body, '退款说明') as HTMLTextAreaElement).value).toBe('');
});

it('W81-Fix-B: shows returned settlement count/filter, safely prefills resubmit draft, and exposes settlement guide selectors', async () => {
  const s = store.value.state;
  const r1 = { id: 'rc-ret-1', purchaseId: po.id, date: day, location: '主仓', evidence: 'DN-1', quantity: 100, rejected: 0, actor: '仓库', at: ctx.now };
  const r2 = { id: 'rc-ret-2', purchaseId: po.id, date: day, location: '主仓', evidence: 'DN-2', quantity: 50, rejected: 0, actor: '仓库', at: ctx.now, reversed: { at: ctx.now, actor: '仓库', reason: '冲回' } };
  s.fulfillment.receipts = [r1, r2];
  s.payables.settlements = [
    {
      id: 'st-ret-1', code: 'ST-RET-1', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier,
      currency: po.currency, price: po.price, unit: po.unit, quantity: 100, rejected: 0, amount: 100 * po.price,
      receiptIds: ['rc-ret-1', 'rc-ret-2', 'rc-deleted'],
      disputes: [
        { id: 'd-manual', description: '运费争议', amount: 20 },
        { id: 'd-auto-qc', description: 'QC 扣款：瑕疵', amount: 50, qcDispositionId: 'qc-1' },
      ],
      final: false, state: 'returned', submittedAt: ctx.now, submittedBy: '经办人', submitterId: 'buyer', note: '原说明内容',
      returned: { at: ctx.now, actor: '财务', reason: '请核对运费' },
    },
    {
      id: 'st-pend-1', code: 'ST-PEND-1', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier,
      currency: po.currency, price: po.price, unit: po.unit, quantity: 10, rejected: 0, amount: 10 * po.price,
      receiptIds: [], disputes: [], final: false, state: 'pending', submittedAt: ctx.now, submittedBy: '经办人', submitterId: 'buyer', note: '',
    },
  ];
  route = { view: 'payment-vouchers', section: 'payables', id: 'st-ret-1' };
  render();

  // Tab shows pending + returned count
  expect(host.textContent).toContain('结算 · 1 / 退回 1');
  // Returned banner & resubmit guide selectors
  expect(host.querySelector('[data-ai-guide="settlement.returned-banner"]')).not.toBeNull();
  const resubmitBtn = host.querySelector<HTMLButtonElement>('[data-ai-guide="settlement.resubmit"]')!;
  expect(resubmitBtn).not.toBeNull();

  // Filter by 已退回 shows only ST-RET-1
  await click(/已退回 · 1/);
  expect(host.textContent).toContain('ST-RET-1');
  expect(host.textContent).not.toContain('ST-PEND-1');

  // Resubmit opens dialog prefilled safely (only valid released receipt + manual dispute + original note)
  await act(async () => resubmitBtn.click());
  const dlg = getByRole(document.body, 'dialog', { name: '提交结算' });
  expect(dlg.querySelector('[data-ai-guide="settlement.submit-dialog.receipts"]')).not.toBeNull();
  expect(dlg.querySelector('[data-ai-guide="settlement.submit-dialog.submit"]')).not.toBeNull();
  const rc1Check = dlg.querySelector('[data-settle-receipt="rc-ret-1"] input[type="checkbox"]') as HTMLInputElement;
  expect(rc1Check.checked).toBe(true);
  expect(dlg.querySelector('[data-settle-receipt="rc-ret-2"]')).toBeNull();
  expect(dlg.querySelector('[data-settle-receipt="rc-deleted"]')).toBeNull();
  expect((getByLabelText(dlg, '结算说明') as HTMLTextAreaElement).value).toBe('原说明内容');
  expect((getByLabelText(dlg, '争议说明 1') as HTMLInputElement).value).toBe('运费争议');
  expect((getByLabelText(dlg, '争议金额 1') as HTMLInputElement).value).toBe('20');
  expect(dlg.querySelector('input[aria-label="争议说明 2"]')).toBeNull();
});

it('W88-Fix-B: handles dataError/dataErrorCount in summary, bills, payments, settlements, and tightens plan dropdown to every', async () => {
  const s = store.value.state;
  const poB = { ...po, id: 'po-w88-ui-b', code: 'PO-W88-UI-B', quantity: 100, price: 100, received: 100 };
  s.fulfillment.purchases.push(poB);
  s.fulfillment.receipts.push({ id: 'rc-w88-ui', purchaseId: po.id, quantity: 10, rejected: 0, destination: 'warehouse', location: '主仓', date: day, evidence: '收货', fileIds: [], actor: '仓库', createdAt: ctx.now });
  // 构造一条损坏的已确认结算（deductionAmount: NaN）
  s.payables.settlements = [{
    id: 'st-w88-err', code: 'ST-W88-ERR', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier,
    currency: 'CNY', price: 100, unit: '米', quantity: 10, rejected: 0, amount: 1000, receiptIds: ['rc-w88-ui'], disputes: [], final: false,
    state: 'confirmed', submittedAt: ctx.now, submittedBy: '经办人', submitterId: 'buyer', note: '',
    confirmation: { actorId: 'fin', actor: '财务', at: ctx.now, prepaymentApplied: 0, suggestedPrepayment: 0, deductionAmount: Number.NaN as any, adjustReason: '', note: '' },
  }];
  // 一条关联损坏结算的票据（应触发 dataError，留在默认“未付清”视图且不误标待关联结算）
  // 一条跨合同合并票据 + 一条单合同票据（用于测试付款计划下拉收紧为 every）
  s.payables.bills = [
    { id: 'b-w88-err', code: 'AP-W88-ERR', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: 'INV-ERR', invoiceDate: day, currency: 'CNY', amount: 500, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 500, settlementId: 'st-w88-err' }], terms: [], due: day, dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '财务' },
    { id: 'b-w88-merge', code: 'AP-W88-M', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: 'INV-M', invoiceDate: day, currency: 'CNY', amount: 600, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 300 }, { purchaseId: poB.id, purchaseCode: poB.code, kind: poB.kind, amount: 300 }], terms: [], due: day, dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '财务' },
    { id: 'b-w88-only1', code: 'AP-W88-1', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: 'INV-1', invoiceDate: day, currency: 'CNY', amount: 400, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 400 }], terms: [], due: day, dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '财务' },
  ];
  // 一条按结算先付且关联损坏结算的付款（禁止误显示绿灯“已随票抵扣”或“已分完”）
  s.payables.payments = [
    { id: 'p-w88-err', paymentId: 'vp-w88-err', code: 'PAY-W88-ERR', purpose: 'settlement', settlementId: 'st-w88-err', purchaseId: po.id, supplierId: po.supplierId, supplier: po.supplier, currency: 'CNY', amount: 200, date: day, reference: 'REF-ERR', fileIds: [], note: '', createdAt: ctx.now, actor: '财务' },
  ];
  // 一条缺币种（UNKNOWN）转入预付记录
  s.payables.prepaymentMoves = [
    { id: 'pm-w88-unk', code: 'PM-UNK', kind: 'transfer', purchaseId: 'po-gone', purchaseCode: 'PO-GONE', targetPurchaseId: 'po-dst-gone', targetPurchaseCode: 'PO-DST', supplierId: 'sup-unk', supplier: '待核对测试厂', currency: '' as any, amount: 88, date: day, reference: '', reason: '缺币种', at: ctx.now, actor: '财务' },
  ];
  s.payables.plans = [
    { id: 'pl-w88-po1', code: 'PP-PO1', stage: 'progress', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier, currency: 'CNY', amount: 500, trigger: '验收', basis: '合同', state: 'active', registeredAt: ctx.now, registeredBy: '财务', note: '' },
  ];

  // 1) 票据列表默认“未付清”保留 b-w88-err；汇总表显示异常警示且 UNKNOWN 显示“待核对”
  route = { view: 'payment-vouchers', section: 'payables', id: 'b-w88-err' };
  render();
  const summaryTable = getByRole(host, 'table', { name: '供应商应付汇总' });
  expect(summaryTable.textContent).toContain('项数据待核对');
  expect(summaryTable.textContent).not.toContain('无未付票据');
  expect(summaryTable.textContent).toContain('88.00 待核对');
  expect(summaryTable.textContent).not.toContain('UNKNOWN');

  const billDetail = host.querySelector('[data-payable-bill="b-w88-err"]')!;
  expect(billDetail.textContent).toContain('数据待核对');
  expect(billDetail.textContent).toContain('— / —');
  expect(billDetail.textContent).not.toContain('待关联结算');
  expect(queryByRole(billDetail as HTMLElement, 'button', { name: '关联结算' })).toBeNull();

  // 2) 付款列表与详情遇到 dataError 不显示“已分完”或“已随票抵扣”
  route = { view: 'payment-vouchers', section: 'payables', id: 'p-w88-err' };
  render();
  await click(/供应商付款/);
  const payTable = getByRole(host, 'table', { name: '供应商付款' });
  expect(payTable.textContent).toContain('数据待核对');
  expect(payTable.textContent).not.toContain('已随票抵扣');
  expect(payTable.textContent).not.toContain('已分完');
  await act(async () => [...payTable.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(r => r.textContent?.includes('PAY-W88-ERR'))!.click());
  const payDetail = host.querySelector('[data-supplier-payment="p-w88-err"]')!;
  expect(payDetail.textContent).toContain('数据待核对');
  expect(payDetail.textContent).not.toContain('已随票抵扣');

  // 3) 结算详情遇到 dataError 展示 Banner 与 '—'、无 NaN、禁用“冲回结算”
  route = { view: 'payment-vouchers', section: 'payables', id: 'st-w88-err' };
  render();
  const stDetail = host.querySelector('[data-settlement="st-w88-err"]')!;
  expect(stDetail.textContent).toContain('数据待核对');
  expect(stDetail.textContent).not.toContain('NaN');
  expect((getByRole(stDetail as HTMLElement, 'button', { name: '冲回结算' }) as HTMLButtonElement).disabled).toBe(true);

  // 3b) 待登记来源合同遇到损坏结算显示“数据待核对”而非“已收齐”
  await click(/待登记来源/);
  const srcTable = getByRole(host, 'table', { name: '待登记来源合同' });
  expect(srcTable.textContent).toContain('数据待核对');
  expect(srcTable.textContent).not.toContain('已收齐');

  // 4) 付款计划下拉口径：选单合同票据可见 PP-PO1；选跨合同合并票据则不可见
  await click('申请票据付款');
  const reqDlg = getByRole(document.body, 'dialog', { name: '申请票据付款' });
  select('收款供应商', po.supplierId, reqDlg);
  await click('AP-W88-1 全额', reqDlg);
  expect(reqDlg.textContent).toContain('对应付款计划');
  expect(reqDlg.textContent).toContain('PP-PO1');
  await click('AP-W88-M 全额', reqDlg);
  expect(reqDlg.textContent).not.toContain('对应付款计划');
});

it('W90-Fix-Polish: disables confirm for pending dataError settlement without NaN and blanks dataError bill columns in CSV', async () => {
  const s = store.value.state;
  s.fulfillment.receipts.push({ id: 'rc-w90-err', purchaseId: po.id, quantity: 10, rejected: 0, destination: 'warehouse', location: '主仓', date: day, evidence: '收货', fileIds: [], actor: '仓库', createdAt: ctx.now });
  // pending 且 amount: NaN -> dataError，不得渲染 NaN，且「确认结算」禁用
  // confirmed 且 deductionAmount: NaN -> 关联票据 AP-W90-ERR 触发 dataError
  s.payables.settlements = [
    {
      id: 'st-w90-pending-err', code: 'ST-W90-ERR', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier,
      currency: 'CNY', price: Number.NaN as any, unit: '米', quantity: 10, rejected: 0, amount: Number.NaN as any, receiptIds: ['rc-w90-err'], disputes: [], final: false,
      state: 'pending', submittedAt: ctx.now, submittedBy: '经办人', submitterId: 'buyer', note: '',
    },
    {
      id: 'st-w90-confirmed-err', code: 'ST-W90-CERR', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier,
      currency: 'CNY', price: 100, unit: '米', quantity: 10, rejected: 0, amount: 1000, receiptIds: ['rc-w90-err'], disputes: [], final: false,
      state: 'confirmed', submittedAt: ctx.now, submittedBy: '经办人', submitterId: 'buyer', note: '',
      confirmation: { actorId: 'fin', actor: '财务', at: ctx.now, prepaymentApplied: 0, suggestedPrepayment: 0, deductionAmount: Number.NaN as any, adjustReason: '', note: '' },
    },
  ];
  // 一条关联损坏已确认结算的票据，导出 CSV 时已结清/未付/状态应输出 '' / '' / '数据待核对'
  s.payables.bills = [
    { id: 'b-w90-err', code: 'AP-W90-ERR', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: 'INV-W90', invoiceDate: day, currency: 'CNY', amount: 500, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 500, settlementId: 'st-w90-confirmed-err' }], terms: [], due: day, dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '财务' },
  ];
  route = { view: 'payment-vouchers', section: 'payables', id: 'st-w90-pending-err' };
  render();
  const stDetail = host.querySelector('[data-settlement="st-w90-pending-err"]')!;
  expect(stDetail.textContent).toContain('数据待核对');
  expect(stDetail.textContent).not.toContain('NaN');
  expect((getByRole(stDetail as HTMLElement, 'button', { name: '确认结算' }) as HTMLButtonElement).disabled).toBe(true);

  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  let capturedBlob: Blob | undefined;
  URL.createObjectURL = vi.fn((b: Blob) => { capturedBlob = b; return 'blob:w90-csv'; }) as any;
  URL.revokeObjectURL = vi.fn();
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  const captureListener = (event: Event) => {
    event.preventDefault();
    const detail = (event as CustomEvent<{ run: () => void | Promise<void> }>).detail;
    void detail?.run?.();
  };
  document.addEventListener('bambook:confirm-generated-export', captureListener);
  try {
    route = { view: 'payment-vouchers', section: 'payables', id: 'b-w90-err' };
    render();
    await click(/应付票据/);
    await click('导出当前票据');
    expect(capturedBlob).toBeTruthy();
    const csv = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(capturedBlob!, 'utf-8');
    });
    const row = csv.split(/\r?\n/).find(line => line.includes('AP-W90-ERR'))!;
    expect(row).toBeDefined();
    // 列顺序: 应付号,供应商,发票号,发票日期,币种,价税合计,税额,已结清,未付,到期日,状态,来源合同
    expect(row).toContain(`"500","0","","","${day}","数据待核对"`);
    expect(row).not.toContain('待关联结算');
  } finally {
    document.removeEventListener('bambook:confirm-generated-export', captureListener);
    clickSpy.mockRestore();
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
});

it('W103: paginates payable bills at 20 rows per page, keeps page when opening detail, and resets on filter change', async () => {
  const s = store.value.state;
  s.payables.bills = Array.from({ length: 24 }, (_, i) => ({
    id: `b-pg-${i + 1}`,
    code: `AP-PG-${String(i + 1).padStart(3, '0')}`,
    supplierId: po.supplierId,
    supplier: po.supplier,
    invoiceNo: i === 23 ? 'INV-PG-SPECIAL' : `INV-PG-${String(i + 1).padStart(3, '0')}`,
    invoiceDate: day,
    currency: 'CNY',
    amount: 100,
    taxAmount: 0,
    taxRate: '0%',
    lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 100 }],
    terms: [],
    due: day,
    dueBasis: '月结',
    fileIds: [],
    note: '',
    state: 'open',
    registeredAt: ctx.now,
    registeredBy: '财务',
  }));
  render();

  const table = () => getByRole(host, 'table', { name: '应付票据' });
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
  expect(table().textContent).not.toContain('AP-PG-024');

  // 翻到第 2 页显示余下 4 条
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(4);
  expect(table().textContent).toContain('AP-PG-024');
  expect(table().textContent).toContain('2 / 2');

  // 点击第 2 页行打开详情（route.id 变化）不应跳回第 1 页
  await act(async () => getAllByRole(table(), 'row')[4].click());
  route = { view: 'payment-vouchers', section: 'payables', id: 'b-pg-24' };
  render();
  expect(table().textContent).toContain('2 / 2');
  expect(host.querySelector('[data-payable-bill="b-pg-24"]')).toBeTruthy();

  // 搜索筛选重置回第 1 页并隐藏分页器；清空搜索恢复 >20 条后页码必须仍是 1 / 2
  const search = host.querySelector<HTMLInputElement>('input[placeholder*="发票号"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'INV-PG-SPECIAL');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(1);
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W104: resets page 3 -> 1/2 instead of clamp-overriding to 2/2 when filtering 42->22, and clamps 22->20->21 to 1/2 without filter change', async () => {
  const s = store.value.state;
  const makeBill = (i: number, prefix: string) => ({
    id: `b-fx-${prefix}-${i + 1}`,
    code: `AP-${prefix}-${String(i + 1).padStart(3, '0')}`,
    supplierId: po.supplierId,
    supplier: po.supplier,
    invoiceNo: `${prefix}-${String(i + 1).padStart(3, '0')}`,
    invoiceDate: day,
    currency: 'CNY',
    amount: 100,
    taxAmount: 0,
    taxRate: '0%',
    lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: 100 }],
    terms: [],
    due: day,
    dueBasis: '月结',
    fileIds: [],
    note: '',
    state: 'open' as const,
    registeredAt: ctx.now,
    registeredBy: '财务',
  });
  const grpBills = Array.from({ length: 22 }, (_, i) => makeBill(i, 'GRP'));
  const othBills = Array.from({ length: 20 }, (_, i) => makeBill(i, 'OTH'));
  s.payables.bills = [...grpBills, ...othBills];
  render();

  const table = () => getByRole(host, 'table', { name: '应付票据' });
  expect(table().textContent).toContain('1 / 3');
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(2);
  expect(table().textContent).toContain('3 / 3');

  const search = host.querySelector<HTMLInputElement>('input[placeholder*="发票号"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'GRP-');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');

  // 不改筛选：翻到 2 / 2 后数据从 22 缩至 20（clamp 到 1），再涨回 21 仍留 1 / 2
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(table().textContent).toContain('2 / 2');
  store.value.state = { ...s, payables: { ...s.payables, bills: [...grpBills.slice(0, 20), ...othBills] } };
  render();
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  store.value.state = { ...s, payables: { ...s.payables, bills: [...grpBills.slice(0, 21), ...othBills] } };
  render();
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W104: keeps bill export button nowrap in .mist-toolbar-right, separates confirm dialog summary header, marks confirmed register-bill primary, and sets bottom safe padding CSS', async () => {
  const s = store.value.state;
  const rc = { id: 'rc-w104', purchaseId: po.id, quantity: 100, rejected: 20, destination: 'warehouse', location: '上海仓', date: day, evidence: '到货签收', fileIds: [], actor: '仓管', createdAt: ctx.now };
  s.fulfillment.receipts.push(rc);
  po.terms = '30% 预付，余款到货验收后 30 天';
  s.payables.settlements = [
    { id: 'st-w104-pending', code: 'ST-W104-P', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, unit: po.unit, price: po.price, receiptIds: [rc.id], quantity: 100, rejected: 20, amount: 1000, final: false, disputes: [], note: '', fileIds: [], state: 'pending', submitterId: 'buyer', submittedBy: '业务员', submittedAt: ctx.now },
    { id: 'st-w104-done', code: 'ST-W104-C', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, unit: po.unit, price: po.price, receiptIds: [rc.id], quantity: 100, rejected: 20, amount: 1000, final: false, disputes: [], note: '', fileIds: [], state: 'confirmed', submitterId: 'buyer', submittedBy: '业务员', submittedAt: ctx.now, confirmation: { actor: '财务', at: ctx.now, suggestedPrepayment: 0, prepaymentApplied: 0, note: '' } },
  ];

  // 1) Bills tab: export button sits in .mist-toolbar-right with .mist-payables-export class
  route = { view: 'payment-vouchers', section: 'payables' };
  render();
  const exportBtn = getByRole(host, 'button', { name: '导出当前票据' });
  expect(exportBtn.classList.contains('mist-payables-export')).toBe(true);
  expect(exportBtn.closest('.mist-toolbar-right')).toBeTruthy();

  // 2) Pending settlement confirm dialog: 2-col contract facts (terms 5th item) & fixed summary separated from scroll area containing SignaturePad
  route = { view: 'payment-vouchers', section: 'payables', id: 'st-w104-pending' };
  render();
  await click('确认结算');
  const cd = getByRole(document.body, 'dialog', { name: '确认结算' });
  const summary = cd.querySelector('[data-settlement-confirm-summary]')!;
  const scrollArea = cd.querySelector('[data-settlement-confirm-scroll]')!;
  expect(summary).toBeTruthy();
  expect(scrollArea).toBeTruthy();
  expect(summary.contains(scrollArea)).toBe(false);
  expect(scrollArea.contains(summary)).toBe(false);
  expect(summary.textContent).toContain('结算金额');
  expect(summary.textContent).toContain('1,000.00 CNY');
  expect(scrollArea.querySelector('[data-ai-guide="settlement.confirm-dialog.signature"]')).toBeTruthy();
  const contractFacts = scrollArea.querySelector(`[data-settlement-contract-facts] .mist-facts`)!;
  expect(contractFacts.getAttribute('data-cols')).toBeNull();
  const factItems = Array.from(contractFacts.children);
  expect(factItems[4]?.textContent).toContain('付款条款');
  expect(factItems[4]?.textContent).toContain('30% 预付，余款到货验收后 30 天');

  // Submitting without signature sets validation message and scrolls the form region back to top
  const scrollToSpy = vi.fn();
  (scrollArea as HTMLElement).scrollTo = scrollToSpy;
  await click('确认结算', cd);
  expect(scrollArea.textContent).toContain('请先手写签字。');
  expect(scrollToSpy).toHaveBeenCalledWith({ top: 0 });
  await click('取消', cd);

  // 3) Confirmed settlement detail: non-compact contract facts keeps cols=2 with terms as 5th item; 「按结算登记票据」 is primary
  route = { view: 'payment-vouchers', section: 'payables', id: 'st-w104-done' };
  render();
  const detailFacts = host.querySelector(`[data-settlement-contract-facts] .mist-facts`)!;
  expect(detailFacts.getAttribute('data-cols')).toBeNull();
  expect(Array.from(detailFacts.children)[4]?.textContent).toContain('付款条款');
  const billBtn = getByRole(host, 'button', { name: '按结算登记票据' });
  expect(billBtn.getAttribute('data-variant')).toBe('primary');

  // 3b) When a pending settlement advance request exists, register-bill drops primary to avoid dual-primary with InlineReviewBar
  store.value.state = { ...s, payables: { ...s.payables, requests: [...s.payables.requests, { id: 'req-adv-w104', code: 'PR-ADV-1', purpose: 'settlement', settlementId: 'st-w104-done', settlementCode: 'ST-W104-C', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, amount: 200, lines: [], reason: '先付部分', fileIds: [], requesterId: 'buyer', requester: '经办人', submittedAt: ctx.now, reviewerIds: ['manager'], snapshot: [], state: 'pending', paymentHistory: [] }] } };
  render();
  expect(getByRole(host, 'button', { name: '按结算登记票据' }).getAttribute('data-variant')).toBeNull();
  store.value.state = { ...s, payables: { ...s.payables, requests: s.payables.requests.filter((r: any) => r.id !== 'req-adv-w104') } };

  // 3c) Without invoices:write permission, register-bill is hidden
  store.value.permissions = [SETTLEMENT_SCOPES.confirm];
  render();
  expect(queryByRole(host, 'button', { name: '按结算登记票据' })).toBeNull();
  store.value.permissions = undefined;

  // 3d) Confirmed settlement with dataError hides register-bill (never primary)
  const badSt = { ...s.payables.settlements[1], id: 'st-w104-err', code: 'ST-W104-ERR', quantity: NaN, amount: NaN };
  store.value.state = { ...s, payables: { ...s.payables, settlements: [...s.payables.settlements, badSt] } };
  route = { view: 'payment-vouchers', section: 'payables', id: 'st-w104-err' };
  render();
  expect(host.querySelector('[data-settlement="st-w104-err"]')?.textContent).toContain('数据待核对');
  expect(queryByRole(host, 'button', { name: '按结算登记票据' })).toBeNull();

  // 3e) recovery.pending state renders the recovery Banner cleanly alongside locked summary header
  route = { view: 'payment-vouchers', section: 'payables', id: 'st-w104-pending' };
  render();
  await click('确认结算');
  store.value.pending = { kind: 'command', workspaceId: 'space', requestId: 'st-confirm-uncertain', actorId: 'finance', command: { type: 'payable.settlement.confirm', payload: { id: 'st-w104-pending', prepaymentApplied: 0, note: '' } } };
  render();
  const recDialog = getByRole(document.body, 'dialog', { name: '确认结算' });
  const recBanner = recDialog.querySelector('.mist-dialog-body > .mist-banner');
  expect(recBanner?.textContent).toContain('操作结果待核对');
  expect(recDialog.querySelector('.mist-dialog-body > .mist-form-lock [data-settlement-confirm-summary]')).toBeTruthy();
  expect(getByRole(recDialog, 'button', { name: '核对原操作结果' })).toBeTruthy();
  store.value.pending = null;
  await click('关闭', recDialog);

  // 4) CSS contracts for bottom safe zone, export nowrap + narrow wrap, empty preview media guard, opaque fixed summary with top/bottom borders, and 780px/640px fallback
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const patternsCss = readFileSync(resolve(process.cwd(), 'styles/mist/patterns.css'), 'utf8');
  expect(patternsCss).toMatch(/\.mist-scroll\s*\{[^}]*padding:\s*8px 32px 88px;/);
  expect(patternsCss).not.toMatch(/\.mist-page:has\(\[data-finance-payables\],\s*\[data-settlement\]\)\s*\{\s*padding-bottom:/);
  expect(patternsCss).toContain('[data-finance-payables] :is([data-payable-bill], [data-supplier-payment], [data-payment-request], [data-prepayment-plan]) [data-detail-block] { scroll-margin-bottom: 112px; }');
  expect(patternsCss).toContain('[data-finance-payables] .mist-payables-export { white-space: nowrap; flex-shrink: 0; max-width: 100%; }');
  expect(patternsCss).toContain('@media (max-width: 420px)');
  expect(patternsCss).toContain('[data-finance-payables] .mist-payables-export { white-space: normal; }');
  expect(patternsCss).toContain('.mist-dialog:has(.mist-settlement-confirm-dialog) .mist-dialog-h { padding-bottom: 12px; }');
  expect(patternsCss).toContain('.mist-dialog:has(.mist-settlement-confirm-dialog) .mist-dialog-body > .mist-banner { flex: none; margin: 12px 22px; }');
  expect(patternsCss).toContain('.mist-settlement-confirm-summary { flex: none; padding: 12px 22px 14px; background: var(--mist-card); border-top: 1px solid var(--mist-line); border-bottom: 1px solid var(--mist-line); }');
  expect(patternsCss).toContain('@media (max-height: 780px), (max-width: 640px)');
  expect(patternsCss).toContain('[data-settlement-contract-facts] .mist-facts > div:nth-child(5) { grid-column: 1 / -1; }');
  expect(patternsCss).toContain('@media (min-width: 1181px) {\n  [data-finance-payables] .mist-split:has(> .mist-preview > .mist-empty) > .mist-preview');
});

it('W116: preDraft onOpenSupplier triggers preUnsaved guard, preserves draft on cancel, and clears + navigates on confirm', async () => {
  const s = store.value.state;
  s.market.suppliers = s.market.suppliers.map((sup: any) => sup.id === po.supplierId ? { ...sup, bankAccounts: [] } : sup);
  s.payables!.plans = [{
    id: 'plan-w116',
    code: 'PL-W116',
    purchaseId: po.id,
    purchaseCode: po.code,
    supplierId: po.supplierId,
    supplier: po.supplier,
    currency: po.currency,
    stage: 'prepayment',
    amount: 5000,
    trigger: '签约后预付',
    basis: '合同条款',
    note: '',
    state: 'active',
    registeredBy: '财务',
    registeredAt: ctx.now,
  }];
  route = { view: 'payment-vouchers', section: 'payables', id: 'plan-w116' };
  render();

  await click('申请预付款');
  let preDlg = getByRole(document.body, 'dialog', { name: '申请预付款' });
  const reasonArea = getByLabelText(preDlg, '付款依据') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reasonArea, '待保存预付依据');
    reasonArea.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // First click on 打开供应商档案 opens unsaved guard; cancelling keeps draft intact
  await click('打开供应商档案', preDlg);
  let guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('继续编辑', guardDlg);
  expect(go).not.toHaveBeenCalled();
  preDlg = getByRole(document.body, 'dialog', { name: '申请预付款' });
  expect((getByLabelText(preDlg, '付款依据') as HTMLTextAreaElement).value).toBe('待保存预付依据');

  // Second click and confirm discards draft and navigates to supplier profile
  await click('打开供应商档案', preDlg);
  guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click('放弃更改离开', guardDlg);
  expect(queryByRole(document.body, 'dialog', { name: '申请预付款' })).toBeNull();
  expect(go).toHaveBeenCalledWith('suppliers', po.supplierId);

  // Clean draft (preDirty === false) navigates directly without opening guard
  go.mockReset();
  render();
  await click('申请预付款');
  preDlg = getByRole(document.body, 'dialog', { name: '申请预付款' });
  await click('打开供应商档案', preDlg);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '申请预付款' })).toBeNull();
  expect(go).toHaveBeenCalledWith('suppliers', po.supplierId);

  // Without AppView.Suppliers permission, button is hidden
  store.value.canAccessSuppliers = false;
  render();
  await click('申请预付款');
  preDlg = getByRole(document.body, 'dialog', { name: '申请预付款' });
  expect(queryByRole(preDlg, 'button', { name: '打开供应商档案' })).toBeNull();
  store.value.canAccessSuppliers = undefined;
});

it('W116: summary table paginates at 20 rows, clamps/resets on supplier filter change, and enforces exact minWidth with all conditional columns', async () => {
  const s = store.value.state;
  const basePurchase = structuredClone(po);
  s.market.suppliers = [];
  s.fulfillment.purchases = [];
  s.payables!.bills = [];
  s.payables!.payments = [];
  s.payables!.settlements = [];
  s.payables!.plans = [];
  s.payables!.requests = [];
  s.payables!.allocations = [];
  s.payables!.prepaymentMoves = [];
  s.payables!.reversals = [];
  for (let i = 1; i <= 22; i++) {
    const sid = `sup-w116-${String(i).padStart(2, '0')}`;
    const pid = `po-w116-${String(i).padStart(2, '0')}`;
    const bid = `ap-w116-${String(i).padStart(2, '0')}`;
    s.market.suppliers.push({ id: sid, name: `Supplier ${String(i).padStart(2, '0')}`, kind: 'factory', contact: '', bankAccounts: [] });
    s.fulfillment.purchases.push({ ...basePurchase, id: pid, code: `PO-W116-${String(i).padStart(2, '0')}`, supplierId: sid, supplier: `Supplier ${String(i).padStart(2, '0')}`, currency: 'CNY', quantity: 100, price: 10, state: 'approved' });
    s.payables!.bills.push({ id: bid, code: `AP-W116-${String(i).padStart(2, '0')}`, supplierId: sid, supplier: `Supplier ${String(i).padStart(2, '0')}`, invoiceNo: `INV-${i}`, invoiceDate: day, currency: 'CNY', amount: 1000, taxAmount: 130, taxRate: '13%', lines: [{ purchaseId: pid, purchaseCode: `PO-W116-${String(i).padStart(2, '0')}`, kind: 'material', amount: 1000 }], due: day, dueBasis: 'terms', note: '', fileIds: [], state: 'open', registeredBy: '财务', registeredAt: ctx.now });
  }
  // Trigger both conditional columns: ahead > 0 and refundDue > 0 on supplier 01
  s.payables!.settlements.push({ id: 'st-w116-ahead', code: 'ST-W116-A', purchaseId: 'po-w116-01', purchaseCode: 'PO-W116-01', supplierId: 'sup-w116-01', supplier: 'Supplier 01', currency: 'CNY', unit: '米', price: 10, receiptIds: [], quantity: 50, rejected: 0, amount: 500, final: true, disputes: [], note: '', fileIds: [], state: 'confirmed', submitterId: 'sales', submittedBy: '业务员', submittedAt: ctx.now, confirmation: { actorId: 'finance', actor: '财务', at: ctx.now, prepaymentApplied: 0, suggestedPrepayment: 0, note: '' } });
  s.payables!.payments.push({ id: 'sp-w116-ahead', code: 'SP-W116-A', paymentId: 'pm-w116-ahead', supplierId: 'sup-w116-01', supplier: 'Supplier 01', currency: 'CNY', amount: 300, date: day, reference: 'REF-W116-A', purpose: 'settlement', settlementId: 'st-w116-ahead', settlementCode: 'ST-W116-A', purchaseId: 'po-w116-01', note: '', fileIds: [], actor: '财务', createdAt: ctx.now });
  s.fulfillment.purchases[0].state = 'cancelled';
  s.fulfillment.purchases[0].cancellation = { actorId: 'sales', actor: '业务员', at: ctx.now, reason: 'Cancel', prepayment: 'refund' };
  s.payables!.payments.push({ id: 'sp-w116-pre', code: 'SP-W116-P', paymentId: 'pm-w116-pre', supplierId: 'sup-w116-01', supplier: 'Supplier 01', currency: 'CNY', amount: 200, date: day, reference: 'REF-W116-P', purpose: 'prepayment', purchaseId: 'po-w116-01', note: '', fileIds: [], actor: '财务', createdAt: ctx.now });
  render();

  const table = getByRole(host, 'table', { name: '供应商应付汇总' });
  expect(table.querySelectorAll('[role="row"]').length).toBe(21); // 1 header + 20 data rows
  const scrollWrap = table.closest('.mist-table-scroll') as HTMLElement;
  expect(scrollWrap).toBeTruthy();
  expect(scrollWrap.style.getPropertyValue('--mist-table-min')).toBe('960px');

  // Navigate to page 2 -> 2 remaining rows, still keeping 7 columns and 960px minWidth
  const summaryCard = table.closest('.mist-card') as HTMLElement;
  const nextBtn = getByRole(summaryCard, 'button', { name: /下一页|Next/ });
  await act(async () => nextBtn.click());
  const page2Table = getByRole(host, 'table', { name: '供应商应付汇总' });
  expect(page2Table.querySelectorAll('[role="row"]').length).toBe(3);
  expect(page2Table.querySelectorAll('[role="columnheader"]').length).toBe(7);
  expect((page2Table.closest('.mist-table-scroll') as HTMLElement).style.getPropertyValue('--mist-table-min')).toBe('960px');

  // Applying supplierFilter resets pagination to page 1 (supplier 01 keeps 7 cols / 960px)
  route = { view: 'payment-vouchers', section: 'payables:supplier:sup-w116-01' };
  render();
  const filtered01 = getByRole(host, 'table', { name: '供应商应付汇总' });
  expect(filtered01.querySelectorAll('[role="row"]').length).toBe(2);
  expect(filtered01.querySelectorAll('[role="columnheader"]').length).toBe(7);
  expect((filtered01.closest('.mist-table-scroll') as HTMLElement).style.getPropertyValue('--mist-table-min')).toBe('960px');

  // Switching to a supplier without conditional columns drops back to 5 cols / 708px
  route = { view: 'payment-vouchers', section: 'payables:supplier:sup-w116-02' };
  render();
  const filtered02 = getByRole(host, 'table', { name: '供应商应付汇总' });
  expect(filtered02.querySelectorAll('[role="row"]').length).toBe(2);
  expect(filtered02.querySelectorAll('[role="columnheader"]').length).toBe(5);
  expect((filtered02.closest('.mist-table-scroll') as HTMLElement).style.getPropertyValue('--mist-table-min')).toBe('708px');
});

it('W116: FinancePayables, FinanceCloseout, and FinanceSettlements render en-US with zero Chinese remnants, proper uiUnit, and no dangling spaces/double periods', async () => {
  const { setInterfaceLanguage, ensureEnglishCatalogue } = await import('../../../../services/interfaceLanguage');
  const { DeductionDialog, PrepaymentResidual } = await import('./FinanceCloseout');
  const { SettlementDetail, SettlementSubmitDialog, settlementColumns } = await import('./FinanceSettlements');
  const { DataTable } = await import('../../../../components/mist');
  const CJK = /[\u4e00-\u9fff]/;

  let subHost: HTMLElement | null = null, subRoot: Root | null = null;
  let dedHost: HTMLElement | null = null, dedRoot: Root | null = null;
  let colHost: HTMLElement | null = null, colRoot: Root | null = null;
  let submitHost: HTMLElement | null = null, submitRoot: Root | null = null;
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();

    const s = store.value.state;
    po.terms = '30% deposit, balance Net 30';
    // 1. Disposal review row + summary meta + short EN headers + segmented tabs in en-US
    store.value.workspace.financialDisposals = [
      { returnId: 'ret-1', purchaseId: po.id, purchaseCode: 'PO-EN-1', supplier: 'Supplier EN', quantity: 3, unit: '个', currency: 'CNY', referenceAmount: 90, decision: 'recovery', disposalDecision: 'return', decisionAmount: 45, recovery: { id: 'rec-1', actorId: 'mgr', actor: 'Manager A', at: ctx.now, amount: 45, currency: 'CNY', reason: 'Damage' }, disposalEvidence: 'Photos', report: 'QC-EN-1', settlementConfirmed: false },
    ];
    s.payables!.bills = [
      { id: 'ap-en-1', code: 'AP-EN-1', supplierId: po.supplierId, supplier: 'Supplier EN', invoiceNo: 'INV-EN-1', invoiceDate: '2026-01-01', currency: 'CNY', amount: 1000, taxAmount: 130, taxRate: '13%', lines: [{ purchaseId: po.id, purchaseCode: 'PO-EN-1', kind: 'material', amount: 1000 }], due: '2026-01-10', dueBasis: 'Net 10', note: '', fileIds: [], state: 'open', registeredBy: 'Finance A', registeredAt: ctx.now },
    ];
    render();
    const disposalTable = getByRole(host, 'table', { name: 'Return finance review' });
    expect(disposalTable.textContent).toContain('Return to supplier 3 pcs');
    expect(disposalTable.textContent).toContain('Pending settlement confirmation');
    expect(CJK.test(disposalTable.textContent || ''), `CJK in disposal table: ${disposalTable.textContent}`).toBe(false);

    const summaryTable = getByRole(host, 'table', { name: 'Supplier payables summary' });
    expect(summaryTable.textContent).toContain('1 unpaid · 1 overdue');
    expect(summaryTable.textContent).toContain('Unallocated');
    expect(summaryTable.textContent).toContain('Prepaid');
    expect(CJK.test(summaryTable.textContent || ''), `CJK in summary table: ${summaryTable.textContent}`).toBe(false);

    const payablesBar = host.querySelector('.mist-payables-bar') as HTMLElement;
    expect(CJK.test(payablesBar.textContent || ''), `CJK in segmented bar: ${payablesBar.textContent}`).toBe(false);
    expect(payablesBar.textContent).toContain('Payable invoice · 1');
    const billsTable = getByRole(host, 'table', { name: 'Payable invoice' });
    expect(billsTable.textContent).toContain('Supplier EN · Invoice INV-EN-1');
    expect(CJK.test(billsTable.textContent || ''), `CJK in bills table: ${billsTable.textContent}`).toBe(false);

    // 2. settlementColumns (final: true) renders Final settlement without CJK
    const stView: any = {
      id: 'st-en-1', code: 'ST-EN-1', purchaseId: po.id, purchaseCode: 'PO-EN-1', supplierId: po.supplierId, supplier: 'Supplier EN',
      currency: 'CNY', unit: '个', price: 10, receiptIds: [], quantity: 10, rejected: 2, amount: 100, final: true, disputes: [], note: 'Batch note',
      fileIds: [], state: 'confirmed', submitterId: 'buyer', submittedBy: 'Buyer A', submittedAt: ctx.now,
      suggested: 0, available: 0, net: 100, invoiced: 0, uninvoiced: 100,
      confirmation: { actorId: 'fin', actor: 'Finance A', at: ctx.now, prepaymentApplied: 10, suggestedPrepayment: 20, adjustReason: 'Partial release.', note: 'Checked' },
    };
    colHost = document.createElement('div');
    document.body.append(colHost);
    colRoot = createRoot(colHost);
    act(() => colRoot!.render(<MistRoot><DataTable ariaLabel="Settlement list" rows={[stView]} rowKey={r => r.id} columns={settlementColumns()} /></MistRoot>));
    expect(colHost.textContent).toContain('PO-EN-1 · Supplier EN · Final settlement');
    expect(colHost.textContent).toContain('10 pcs');
    expect(CJK.test(colHost.textContent || ''), `CJK in settlementColumns: ${colHost.textContent}`).toBe(false);

    // 3. SettlementDetail (with trailing period in adjustReason -> no '..') + PrepaymentResidual (cancelled + moves)
    po.state = 'cancelled';
    po.cancellation = { actorId: 'sales', actor: 'Sales A', at: ctx.now, reason: 'Order cancelled。', prepayment: 'refund' };
    s.payables!.payments.push({ id: 'sp-en-pre', code: 'SP-EN-P', paymentId: 'pm-en-pre', supplierId: po.supplierId, supplier: 'Supplier EN', currency: 'CNY', amount: 300, date: day, reference: 'REF-EN-P', purpose: 'prepayment', purchaseId: po.id, note: '', fileIds: [], actor: 'Finance A', createdAt: ctx.now });
    s.payables!.prepaymentMoves.push({ id: 'pmv-en-1', code: 'PMV-EN-1', kind: 'refund', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: 'Supplier EN', currency: 'CNY', amount: 100, date: day, reference: 'REF-R-1', reason: 'Partial refund', actorId: 'fin', actor: 'Finance A', at: ctx.now });

    subHost = document.createElement('div');
    document.body.append(subHost);
    subRoot = createRoot(subHost);
    act(() => subRoot!.render(
      <MistRoot><ToastProvider>
        <SettlementDetail settlement={stView} state={s} me="fin" busy={false} canSettle={false} canConfirm={false} canBill={false} onConfirm={vi.fn()} onReason={vi.fn()} onBill={vi.fn()} onLinkBill={vi.fn()} onPurchase={vi.fn()} />
        <PrepaymentResidual state={s} purchaseId={po.id} busy={false} canRefund={false} canMove={false} onRefund={vi.fn()} onTransfer={vi.fn()} onReverse={vi.fn()} />
      </ToastProvider></MistRoot>
    ));
    expect(subHost.textContent).toContain('2 pcs');
    expect(subHost.textContent).toContain(' (suggested 20.00 CNY)');
    expect(subHost.textContent).toContain('Deduction adjustment reason: Partial release. Checked');
    expect(subHost.textContent).toContain('Order cancelled. Salesperson chose a factory refund: 200.00 CNY pending return');
    expect(subHost.textContent).toContain('Refund · ');
    expect(subHost.textContent).not.toContain('..');
    expect(subHost.textContent).not.toContain('。。');
    expect(CJK.test(subHost.textContent || ''), `CJK in SettlementDetail/PrepaymentResidual: ${subHost.textContent}`).toBe(false);

    // 4. SettlementSubmitDialog with empty unit and receipt states (zh-CN and en-US)
    const emptyUnitPo = { ...po, id: 'po-empty-unit', code: 'PO-EMPTY-U', supplier: 'Supplier EN', state: 'approved', unit: '', quantity: 10, price: 10, cancellation: undefined };
    s.fulfillment.purchases.push(emptyUnitPo);
    s.fulfillment.receipts.push(
      { id: 'rc-u-1', purchaseId: emptyUnitPo.id, quantity: 5, rejected: 2, destination: 'warehouse', location: 'LocA', date: day, evidence: 'E1', fileIds: [], actor: 'WH', createdAt: ctx.now },
      { id: 'rc-u-2', purchaseId: emptyUnitPo.id, quantity: 0, rejected: 0, destination: 'warehouse', location: 'LocB', date: day, evidence: 'E2', fileIds: [], actor: 'WH', createdAt: ctx.now },
      { id: 'rc-u-3', purchaseId: emptyUnitPo.id, quantity: 3, rejected: 0, destination: 'warehouse', location: 'LocC', date: day, evidence: 'E3', fileIds: [], actor: 'WH', createdAt: ctx.now },
    );
    s.payables!.settlements.push({ id: 'st-u-settled', code: 'ST-U-1', purchaseId: emptyUnitPo.id, purchaseCode: emptyUnitPo.code, supplierId: emptyUnitPo.supplierId, supplier: emptyUnitPo.supplier, currency: 'CNY', unit: '', price: 10, receiptIds: ['rc-u-3'], quantity: 3, rejected: 0, amount: 30, final: false, disputes: [], note: '', fileIds: [], state: 'confirmed', submitterId: 'sales', submittedBy: 'Sales A', submittedAt: ctx.now, confirmation: { actorId: 'fin', actor: 'Finance A', at: ctx.now, prepaymentApplied: 0, suggestedPrepayment: 0, note: '' } });
    submitHost = document.createElement('div');
    document.body.append(submitHost);
    submitRoot = createRoot(submitHost);
    act(() => submitRoot!.render(
      <MistRoot><ToastProvider>
        <SettlementSubmitDialog open state={s} initialPurchaseId={emptyUnitPo.id} busy={false} canSettle failure="" onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} />
      </ToastProvider></MistRoot>
    ));
    const submitDlgEn = getByRole(document.body, 'dialog', { name: 'Submit settlement' });
    expect(submitDlgEn.textContent).toContain('· Actual received 5 · Rejected 2');
    expect(submitDlgEn.textContent).toContain('· No accepted qty');
    expect(submitDlgEn.textContent).toContain('· In settlement');
    expect(submitDlgEn.textContent).not.toContain(' ;');
    expect(submitDlgEn.textContent).not.toContain(' .');
    expect(submitDlgEn.textContent).not.toContain('  ');
    expect(CJK.test(submitDlgEn.textContent || ''), `CJK in SettlementSubmitDialog en-US: ${submitDlgEn.textContent}`).toBe(false);

    // Check empty unit zh-CN has no dangling space before 。 / ；
    setInterfaceLanguage('zh-CN');
    act(() => submitRoot!.render(
      <MistRoot><ToastProvider>
        <SettlementSubmitDialog open state={s} initialPurchaseId={emptyUnitPo.id} busy={false} canSettle failure="" onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} />
      </ToastProvider></MistRoot>
    ));
    const submitDlgZh = getByRole(document.body, 'dialog', { name: '提交结算' });
    expect(submitDlgZh.textContent).toContain('拒收未登记退换');
    expect(submitDlgZh.textContent).not.toContain(' ；');
    expect(submitDlgZh.textContent).not.toContain(' 。');

    // 5. DeductionDialog option label in en-US with mixed method
    setInterfaceLanguage('en-US');
    s.platform = { ...(s.platform || {}), claims: [{ id: 'clm-en-1', code: 'CLM-EN-1', state: 'Open', coordination: { notices: [], verifications: [], recoveries: [{ id: 'rec-en-1', supplierId: po.supplierId, supplierName: 'Supplier EN', currency: 'CNY', requested: 500, agreed: 500, method: 'mixed', state: 'Agreed', basis: 'email', createdAt: ctx.now, createdBy: 'Sales A', createdById: 'sales', events: [] }] } }] };
    const dedBill: any = { id: 'ap-en-1', code: 'AP-EN-1', supplierId: po.supplierId, supplier: 'Supplier EN', invoiceNo: 'INV-EN-1', currency: 'CNY', open: 1000, lines: [] };
    dedHost = document.createElement('div');
    document.body.append(dedHost);
    dedRoot = createRoot(dedHost);
    act(() => dedRoot!.render(
      <MistRoot><ToastProvider>
        <DeductionDialog bill={dedBill} state={s} busy={false} allowed failure="" onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} />
      </ToastProvider></MistRoot>
    ));
    const dedDlg = getByRole(document.body, 'dialog', { name: 'Register claim deductions' });
    expect(dedDlg.textContent).toContain('CLM-EN-1 · Agreed 500.00 CNY · Remaining deductible 500.00 CNY · Mixed method');
    expect(CJK.test(dedDlg.textContent || ''), `CJK in DeductionDialog: ${dedDlg.textContent}`).toBe(false);
  } finally {
    if (dedRoot) act(() => dedRoot!.unmount());
    dedHost?.remove();
    if (submitRoot) act(() => submitRoot!.unmount());
    submitHost?.remove();
    if (subRoot) act(() => subRoot!.unmount());
    subHost?.remove();
    if (colRoot) act(() => colRoot!.unmount());
    colHost?.remove();
    setInterfaceLanguage('zh-CN');
  }
});

it('W119: keeps DeductionList action buttons grouped with amount so 查看案件 does not orphan onto a second line', () => {
  const onReverse = vi.fn();
  const onClaim = vi.fn();
  const dedHost = document.createElement('div');
  document.body.append(dedHost);
  const dedRoot = createRoot(dedHost);
  try {
    act(() => dedRoot.render(
      <MistRoot><ToastProvider>
        <DeductionList
          rows={[{
            id: 'ded-1',
            code: 'DD-26-001',
            billId: 'ap-1',
            claimId: 'clm-1',
            claimCode: 'CLM-26-001',
            recoveryId: 'rec-1',
            reference: '质量索赔扣款参考号非常长用于测试flex分组布局',
            amount: 500,
            currency: 'USD',
            actor: '林财务',
            at: '2026-10-14T03:00:00Z',
          } as any, {
            id: 'ded-2',
            code: 'DD-26-002',
            billId: 'ap-1',
            claimId: 'clm-2',
            claimCode: 'CLM-26-002',
            recoveryId: 'rec-2',
            reference: '已冲回索赔扣款行',
            amount: 200,
            currency: 'USD',
            actor: '林财务',
            at: '2026-10-15T03:00:00Z',
            reversed: { at: '2026-10-16T03:00:00Z', actor: '周主管', reason: '重复登记' },
          } as any]}
          busy={false}
          canReverse
          onReverse={onReverse}
          onClaim={onClaim}
        />
      </ToastProvider></MistRoot>
    ));
    const row = dedHost.querySelector('[data-deduction="ded-1"]') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.style.alignItems).toBe('center');
    const [leftGroup, rightGroup] = Array.from(row.children) as HTMLElement[];
    expect(leftGroup.style.minWidth).toBe('0px');
    expect(leftGroup.style.flex).toBe('1 1 240px');
    expect(rightGroup.style.flex).toBe('0 0 auto');
    expect(rightGroup.style.marginLeft).toBe('auto');
    expect(rightGroup.style.flexWrap).toBe('nowrap');
    expect(rightGroup.textContent).toContain('500.00 USD');
    expect(rightGroup.textContent).toContain('冲回扣款');
    expect(rightGroup.textContent).toContain('查看案件');
    act(() => (getByRole(rightGroup, 'button', { name: '查看案件' }) as HTMLButtonElement).click());
    expect(onClaim).toHaveBeenCalledWith('clm-1');

    const revRow = dedHost.querySelector('[data-deduction="ded-2"]') as HTMLElement;
    expect(revRow).not.toBeNull();
    const [, revRight] = Array.from(revRow.children) as HTMLElement[];
    expect(revRight.style.flexWrap).toBe('nowrap');
    expect(revRight.textContent).toContain('200.00 USD');
    expect(revRight.textContent).toContain('已冲回');
    expect(revRight.textContent).toContain('查看案件');
    expect(revRight.textContent).not.toContain('冲回扣款');
  } finally {
    act(() => dedRoot.unmount());
    dedHost.remove();
  }
});

it('W123 SHOULD_FIX #7: FinanceSettlements 与 FinancePayables 严格使用 parseMoneyMinor 拒绝 1.005 与 1e2', async () => {
  const s = store.value.state;
  po.quantity = 100; po.price = 10; po.received = 100; po.unit = '米';
  s.payables.bills = [];
  s.payables.settlements = [{
    id: 'st-w123-money', code: 'ST-W123', purchaseId: po.id, purchaseCode: po.code,
    supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, unit: po.unit, price: po.price,
    receiptIds: [], quantity: 100, rejected: 0, amount: 1000, final: false,
    disputes: [{ id: 'd-1', description: '色差折让', amount: 100 }],
    note: '', fileIds: [], state: 'pending', submitterId: 'sales', submittedBy: '业务员', submittedAt: ctx.now,
  }];
  store.value.workspace = { ...store.value.workspace, supportsSignedSettlementAllowance: true };
  route = { view: 'payment-vouchers', section: 'payables', id: 'st-w123-money' };
  render();
  await click('确认结算');
  const cd = getByRole(document.body, 'dialog', { name: '确认结算' });
  const decisionSelect = getByRole(cd, 'combobox', { name: '色差折让 决定' }) as HTMLSelectElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(decisionSelect, 'adopted');
    decisionSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const setInput = (label: string, val: string) => {
    const el = getByLabelText(cd, label) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  for (const bad of ['1.005', '1e2']) {
    setInput('价款折让金额', bad);
    await act(async () => (getByRole(cd, 'button', { name: '确认结算' }) as HTMLButtonElement).click());
    expect(cd.textContent).toContain('确认扣款须为非负金额，最多两位小数。');
  }
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(decisionSelect, 'declined');
    decisionSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  setInput('色差折让 不采纳理由', '已协商下批处理');
  setInput('价款折让金额', '0');
  for (const bad of ['1.005', '1e2']) {
    setInput('本次预付抵扣', bad);
    await act(async () => (getByRole(cd, 'button', { name: '确认结算' }) as HTMLButtonElement).click());
    expect(cd.textContent).toContain('预付抵扣格式无效。');
  }
  await click('取消', cd);

  // 直接覆盖 FinancePayables.tsx 自身 cents() 路径（登记付款计划与申请预付款）
  await click('登记付款计划');
  const planDlg = dialog('登记付款计划');
  select('来源合同', po.id);
  select('付款触发条件', '合同签订后');
  for (const bad of ['1.005', '1e2']) {
    input('计划金额', bad);
    await click('登记计划', planDlg);
    expect(planDlg.textContent).toContain('填写大于零的计划金额');
  }
  expect(store.value.state.payables.plans).toHaveLength(0);
  input('计划金额', '1000');
  await click('登记计划', planDlg);
  expect(store.value.state.payables.plans).toHaveLength(1);
  await click('申请预付款');
  const preDlg = dialog('申请预付款');
  text('付款依据', '合同回签');
  for (const bad of ['1.005', '1e2']) {
    input('申请金额', bad);
    await click('提交审批', preDlg);
    expect(preDlg.textContent).toContain('申请金额必须大于零。');
  }
  expect(store.value.state.payables.requests).toHaveLength(0);
});

it('W139 Pack E: locks open-time expectedRevision (including 0) in FinancePayables, retains it on failure, advances to receipt.revision on success, and clears on cancel/scope change', async () => {
  // 1) revision === 0 boundary + background advance + failure keeps open-time revision
  store.value.workspace = { id: 'space-rev', revision: 0, supportsSignedSettlementAllowance: true };
  store.value.run.mockRejectedValueOnce(new Error('应付版本冲突'));
  render();
  await click('登记付款计划');
  const planDlg = dialog('登记付款计划');
  select('来源合同', po.id);
  select('付款触发条件', '合同签订后');
  input('计划金额', '1000');
  // Background sync advances revision from 0 -> 5 while dialog is open
  store.value.workspace = { ...store.value.workspace, revision: 5 };
  render();
  await click('登记计划', planDlg);
  expect(store.value.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'payable.plan.register' }),
    { expectedRevision: 0 },
  );
  expect(planDlg.textContent).toContain('应付版本冲突');
  // Retry still sends open-time revision 0 and succeeds returning revision 12
  store.value.run.mockImplementationOnce(async (command: any) => {
    const r = applyMistCommand(store.value.state, command, ctx);
    store.value.state = r.state;
    // Deliberately DO NOT bump store.value.workspace.revision yet to verify receipt.revision advance!
    return { requestId: 'req-2', revision: 12, result: r.result };
  });
  await click('登记计划', planDlg);
  expect(store.value.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'payable.plan.register' }),
    { expectedRevision: 0 },
  );

  // 2) Sequential operation immediately after success uses receipt.revision (12), NOT stale 5
  store.value.workspace = {
    id: 'space-rev',
    revision: 20,
    supportsSignedSettlementAllowance: true,
    financialDisposals: [
      { returnId: 'ret-1', purchaseId: po.id, purchaseCode: po.code, supplier: po.supplier, quantity: 1, unit: '米', currency: 'CNY', referenceAmount: 10, decision: 'scrap', disposalEvidence: '报废1', report: 'QC-1', settlementConfirmed: true, noRecovery: { actor: '主管', evidence: '不追偿' } },
      { returnId: 'ret-2', purchaseId: po.id, purchaseCode: po.code, supplier: po.supplier, quantity: 2, unit: '米', currency: 'CNY', referenceAmount: 20, decision: 'scrap', disposalEvidence: '报废2', report: 'QC-2', settlementConfirmed: true, noRecovery: { actor: '主管', evidence: '不追偿' } },
    ],
  };
  route = { view: 'payment-vouchers', section: 'payables' };
  render();
  const reviewBtns = getAllByRole(host, 'button', { name: '核对' });
  await act(async () => reviewBtns[0].click());
  const d1 = dialog('核对退料财务处理');
  text('核对依据', '依据一');
  store.value.run.mockResolvedValueOnce({ requestId: 'd1', revision: 25, result: { id: 'rv-1' } });
  await click('确认', d1);
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.disposal.review', payload: { returnId: 'ret-1', evidence: '依据一' } },
    { expectedRevision: 20 },
  );
  // Immediately open second disposal review while workspace prop is still 20 -> must pick up receipt.revision 25
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[1].click());
  const d2 = dialog('核对退料财务处理');
  text('核对依据', '依据二');
  store.value.run.mockResolvedValueOnce({ requestId: 'd2', revision: 26, result: { id: 'rv-2' } });
  await click('确认', d2);
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.disposal.review', payload: { returnId: 'ret-2', evidence: '依据二' } },
    { expectedRevision: 25 },
  );
});

it('W139 Pack E: guards unsaved edits in SettlementSubmitDialog, SettlementConfirmDialog, AdvanceRequestDialog, BackfillDialog, PlanLinkDialog, and SupplierInvoiceTypeDialog', async () => {
  const s = store.value.state;
  const stRes = applyMistCommand(s, { type: 'payable.plan.register', payload: { purchaseId: po.id, stage: 'prepayment', amount: 1000, trigger: '签订', basis: '条款' } }, ctx);
  store.value.state = stRes.state;
  const plan = { ...store.value.state.payables.plans[0], paid: 0, requested: 0, available: 1000, purchaseCode: po.code, supplier: po.supplier, currency: po.currency, state: 'active' as const };
  const fakeSettlement = {
    id: 'st-guard', code: 'ST-GUARD', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier,
    currency: po.currency, unit: po.unit, price: po.price, receiptIds: [], quantity: 10, rejected: 0, amount: 500, net: 500, suggested: 0, available: 0,
    invoiced: 0, uninvoiced: 500, final: false, disputes: [], note: '', fileIds: [], state: 'pending' as const, submitterId: 'other', submittedBy: '业务员', submittedAt: ctx.now,
  };
  const fakePayment = {
    id: 'pm-guard', code: 'PM-GUARD', supplierId: po.supplierId, supplier: po.supplier, currency: po.currency,
    date: day, amount: 500, allocated: 0, unallocated: 500, aheadOpen: 0, reference: 'REF-1', actor: '财务', createdAt: ctx.now, fileIds: [],
  };
  const fakeBill = {
    id: 'bl-guard', code: 'BL-GUARD', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: 'INV-1', invoiceDate: day,
    currency: po.currency, amount: 500, taxAmount: 0, taxRate: '13%', due: day, dueBasis: '合同', note: '', lines: [], fileIds: [], state: 'open' as const,
    registeredAt: ctx.now, registeredBy: '财务', registeredById: 'finance',
  };

  const verifyGuard = async (node: React.ReactElement, dialogTitle: string, mutate: (dlg: HTMLElement) => void) => {
    await act(async () => root.render(<MistRoot><ToastProvider>{node}</ToastProvider></MistRoot>));
    const dlg = dialog(dialogTitle);
    mutate(dlg);
    await click('取消', dlg);
    const guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await click('继续编辑', guardDlg);
    expect(queryByRole(document.body, 'dialog', { name: dialogTitle })).not.toBeNull();
    await click('取消', dlg);
    await click('放弃更改离开', getByRole(document.body, 'dialog', { name: '离开此页面？' }));
  };

  const onClose = vi.fn();
  const exec = vi.fn();

  // 1) SettlementSubmitDialog
  onClose.mockClear();
  await verifyGuard(
    <SettlementSubmitDialog open state={store.value.state} busy={false} canSettle failure="" onClose={onClose} execute={exec} onDone={vi.fn()} />,
    '提交结算',
    dlg => { const el = getByLabelText(dlg, '结算说明') as HTMLTextAreaElement; act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '未保存说明'); el.dispatchEvent(new Event('input', { bubbles: true })); }); },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // 2) SettlementConfirmDialog
  onClose.mockClear();
  await verifyGuard(
    <SettlementConfirmDialog settlement={fakeSettlement as any} busy={false} canConfirm failure="" onClose={onClose} execute={exec} onDone={vi.fn()} />,
    '确认结算',
    dlg => { const el = getByLabelText(dlg, '复核意见') as HTMLTextAreaElement; act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '未保存复核意见'); el.dispatchEvent(new Event('input', { bubbles: true })); }); },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // 3) AdvanceRequestDialog
  onClose.mockClear();
  await verifyGuard(
    <AdvanceRequestDialog state={store.value.state} settlement={{ ...fakeSettlement, state: 'confirmed' } as any} busy={false} allowed failure="" onClose={onClose} execute={exec} onDone={vi.fn()} />,
    '不等票申请付款',
    dlg => { const el = getByLabelText(dlg, '未收票原因') as HTMLTextAreaElement; act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '工厂排期开票'); el.dispatchEvent(new Event('input', { bubbles: true })); }); },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // 4) BackfillDialog
  onClose.mockClear();
  await verifyGuard(
    <BackfillDialog state={store.value.state} plan={plan as any} busy={false} allowed failure="" onClose={onClose} execute={exec} onDone={vi.fn()} />,
    '历史付款补登',
    dlg => { const el = getByLabelText(dlg, '付款凭证号') as HTMLInputElement; act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, 'V-999'); el.dispatchEvent(new Event('input', { bubbles: true })); }); },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // 5) PlanLinkDialog
  onClose.mockClear();
  await verifyGuard(
    <PlanLinkDialog state={store.value.state} payment={fakePayment as any} busy={false} allowed failure="" onClose={onClose} execute={exec} onDone={vi.fn()} />,
    '旧付款对应付款计划',
    dlg => { const el = getByLabelText(dlg, '对应说明') as HTMLTextAreaElement; act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '历史转账说明'); el.dispatchEvent(new Event('input', { bubbles: true })); }); },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // 6) SupplierInvoiceTypeDialog: unsaved guard + open-time expectedRevision lock
  onClose.mockClear();
  store.value.workspace = { id: 'space-type', revision: 4 };
  await verifyGuard(
    <SupplierInvoiceTypeDialog bill={fakeBill as any} onClose={onClose} />,
    '核对票种',
    dlg => { const el = getByLabelText(dlg, '核对依据') as HTMLTextAreaElement; act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '纸质专票核对'); el.dispatchEvent(new Event('input', { bubbles: true })); }); },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // SupplierInvoiceTypeDialog sends open-time expectedRevision even after background bump
  onClose.mockClear();
  store.value.run.mockClear();
  store.value.run.mockResolvedValueOnce({ revision: 9, result: {} });
  store.value.workspace = { id: 'space-type-2', revision: 0 };
  await act(async () => root.render(<MistRoot><ToastProvider><SupplierInvoiceTypeDialog bill={fakeBill as any} onClose={onClose} /></ToastProvider></MistRoot>));
  const typeDlg = dialog('核对票种');
  act(() => {
    const sel = getByLabelText(typeDlg, '发票类型') as HTMLSelectElement;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, 'vat-general');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const area = getByLabelText(typeDlg, '核对依据') as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '普票原件核对');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  store.value.workspace = { id: 'space-type-2', revision: 8 };
  await act(async () => root.render(<MistRoot><ToastProvider><SupplierInvoiceTypeDialog bill={fakeBill as any} onClose={onClose} /></ToastProvider></MistRoot>));
  await click('保存', typeDlg);
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.bill.classify', payload: { id: 'bl-guard', invoiceType: 'vat-general', reason: '普票原件核对', fileIds: [] } },
    { expectedRevision: 0 },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // SupplierInvoiceTypeDialog failure retains dialog & old expectedRevision, sync lock blocks double-submit and close while in-flight
  onClose.mockClear();
  store.value.run.mockClear();
  let rejectInflight!: (err: Error) => void;
  store.value.run.mockImplementationOnce(() => new Promise((_res, rej) => { rejectInflight = rej; }));
  store.value.workspace = { id: 'space-type-3', revision: 3 };
  await act(async () => root.render(<MistRoot><ToastProvider><SupplierInvoiceTypeDialog bill={fakeBill as any} onClose={onClose} /></ToastProvider></MistRoot>));
  const typeDlg3 = dialog('核对票种');
  act(() => {
    const sel = getByLabelText(typeDlg3, '发票类型') as HTMLSelectElement;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, 'vat-general');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const area = getByLabelText(typeDlg3, '核对依据') as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '冲突测试');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  store.value.workspace = { id: 'space-type-3', revision: 7 };
  await act(async () => root.render(<MistRoot><ToastProvider><SupplierInvoiceTypeDialog bill={fakeBill as any} onClose={onClose} /></ToastProvider></MistRoot>));
  const saveBtn3 = getByRole(typeDlg3, 'button', { name: '保存' }) as HTMLButtonElement;
  await act(async () => { saveBtn3.click(); saveBtn3.click(); });
  expect(store.value.run).toHaveBeenCalledTimes(1);
  // Closing while in-flight must be blocked
  await act(async () => (getByRole(typeDlg3, 'button', { name: '取消' }) as HTMLButtonElement).click());
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => rejectInflight(new Error('票种版本冲突')));
  expect(typeDlg3.textContent).toContain('票种版本冲突');
  // Retry still sends original open-time revision 3
  store.value.run.mockResolvedValueOnce({ revision: 10, result: {} });
  await click('保存', typeDlg3);
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.bill.classify', payload: { id: 'bl-guard', invoiceType: 'vat-general', reason: '冲突测试', fileIds: [] } },
    { expectedRevision: 3 },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // SupplierInvoiceTypeDialog legacy mock without revision calls run with 1 argument
  onClose.mockClear();
  store.value.run.mockClear();
  store.value.run.mockResolvedValueOnce({ result: {} });
  store.value.workspace = { id: 'space-type-legacy' };
  await act(async () => root.render(<MistRoot><ToastProvider><SupplierInvoiceTypeDialog bill={fakeBill as any} onClose={onClose} /></ToastProvider></MistRoot>));
  const typeDlgLegacy = dialog('核对票种');
  act(() => {
    const sel = getByLabelText(typeDlgLegacy, '发票类型') as HTMLSelectElement;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, 'vat-general');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const area = getByLabelText(typeDlgLegacy, '核对依据') as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '旧mock');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('保存', typeDlgLegacy);
  expect(store.value.run).toHaveBeenCalledTimes(1);
  expect(store.value.run.mock.calls[0]).toHaveLength(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('W139 Pack E R2: monotonic revision guard, cancel/scope reset (A->B->A), legacy 1-arg run, and SettlementConfirmDialog signature/decision dirty toggle', async () => {
  const disposals = [
    { returnId: 'ret-m1', purchaseId: po.id, purchaseCode: po.code, supplier: po.supplier, quantity: 1, unit: '米', currency: 'CNY', referenceAmount: 10, decision: 'scrap', disposalEvidence: 'e1', report: 'Q1', settlementConfirmed: true, noRecovery: { actor: '主管', evidence: '不追偿' } },
    { returnId: 'ret-m2', purchaseId: po.id, purchaseCode: po.code, supplier: po.supplier, quantity: 2, unit: '米', currency: 'CNY', referenceAmount: 20, decision: 'scrap', disposalEvidence: 'e2', report: 'Q2', settlementConfirmed: true, noRecovery: { actor: '主管', evidence: '不追偿' } },
  ];
  // 1) Cancel clears old captured revision; next open reads fresh revision
  store.value.workspace = { id: 'space-mono', revision: 10, supportsSignedSettlementAllowance: true, financialDisposals: disposals };
  route = { view: 'payment-vouchers', section: 'payables' };
  render();
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[0].click());
  await click('取消', dialog('核对退料财务处理'));
  store.value.workspace = { ...store.value.workspace, revision: 15 };
  render();
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[0].click());
  text('核对依据', '新版依据');
  store.value.run.mockResolvedValueOnce({ requestId: 'm1', revision: 16, result: { id: 'rv-m1' } });
  await click('确认', dialog('核对退料财务处理'));
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.disposal.review', payload: { returnId: 'ret-m1', evidence: '新版依据' } },
    { expectedRevision: 15 },
  );

  // 2) Lagging propRevision (15 -> 10 while liveRevision is already 16) must NOT regress liveRevisionRef
  store.value.workspace = { ...store.value.workspace, revision: 10 };
  render();
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[0].click());
  text('核对依据', '推进至20');
  store.value.run.mockResolvedValueOnce({ requestId: 'm2', revision: 20, result: { id: 'rv-m2' } });
  await click('确认', dialog('核对退料财务处理'));
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.disposal.review', payload: { returnId: 'ret-m1', evidence: '推进至20' } },
    { expectedRevision: 16 },
  );
  // Prop ticks belatedly from 10 -> 11 (still behind liveRevision 20)
  store.value.workspace = { ...store.value.workspace, revision: 11 };
  render();
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[1].click());
  text('核对依据', '不能倒退到11');
  // Also return a stale receipt revision 18 (< 20) to verify receipt monotonicity
  store.value.run.mockResolvedValueOnce({ requestId: 'm3', revision: 18, result: { id: 'rv-m3' } });
  await click('确认', dialog('核对退料财务处理'));
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.disposal.review', payload: { returnId: 'ret-m2', evidence: '不能倒退到11' } },
    { expectedRevision: 20 },
  );
  // Next open still uses 20 (NOT regressed to 18 or 11)
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[1].click());
  text('核对依据', '确认仍为20');
  store.value.run.mockResolvedValueOnce({ requestId: 'm4', revision: 21, result: { id: 'rv-m4' } });
  await click('确认', dialog('核对退料财务处理'));
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.disposal.review', payload: { returnId: 'ret-m2', evidence: '确认仍为20' } },
    { expectedRevision: 20 },
  );

  // 3) Stale recoverPayable receipt (11 < live 25) must NOT regress liveRevisionRef
  store.value.run.mockClear();
  store.value.workspace = { ...store.value.workspace, revision: 25 };
  store.value.pending = null;
  render();
  const pendingIntent = { requestId: 'rec-stale', workspaceId: 'space-mono', actorId: 'finance' };
  store.value.run.mockRejectedValueOnce(Object.assign(new Error('network lost'), { mistPendingCommand: pendingIntent }));
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[0].click());
  text('核对依据', '待恢复');
  await click('确认', dialog('核对退料财务处理'));
  store.value.pending = { ...pendingIntent, expectedRevision: 25, kind: 'command', command: { type: 'payable.disposal.review', payload: { returnId: 'ret-m1', evidence: '待恢复' } } };
  store.value.recover = vi.fn().mockResolvedValueOnce({ requestId: 'rec-stale', revision: 11, result: { id: 'rv-rec' } });
  render();
  await click('核对原操作结果', dialog('核对退料财务处理'));
  store.value.pending = null;
  render();
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[1].click());
  text('核对依据', '恢复后不倒退');
  store.value.run.mockResolvedValueOnce({ requestId: 'post-rec', revision: 26, result: { id: 'rv-post-rec' } });
  await click('确认', dialog('核对退料财务处理'));
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.disposal.review', payload: { returnId: 'ret-m2', evidence: '恢复后不倒退' } },
    { expectedRevision: 25 },
  );

  // 4) A -> B -> A race: late promise from first A must NOT overwrite revision in second A
  let resolveOldA!: (val: any) => void;
  store.value.workspace = { id: 'space-A', revision: 30, supportsSignedSettlementAllowance: true, financialDisposals: disposals };
  render();
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[0].click());
  text('核对依据', 'old-A');
  store.value.run.mockImplementationOnce(() => new Promise(res => { resolveOldA = res; }));
  await click('确认', dialog('核对退料财务处理'));
  // Switch A -> B -> A
  store.value.workspace = { id: 'space-B', revision: 1, supportsSignedSettlementAllowance: true, financialDisposals: disposals };
  render();
  store.value.workspace = { id: 'space-A', revision: 40, supportsSignedSettlementAllowance: true, financialDisposals: disposals };
  render();
  // Resolve stale first-A promise with bogus revision 99
  await act(async () => resolveOldA({ requestId: 'old-a', revision: 99, result: { id: 'rv-old-a' } }));
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[0].click());
  text('核对依据', 'new-A');
  store.value.run.mockResolvedValueOnce({ requestId: 'new-a', revision: 41, result: { id: 'rv-new-a' } });
  await click('确认', dialog('核对退料财务处理'));
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'payable.disposal.review', payload: { returnId: 'ret-m1', evidence: 'new-A' } },
    { expectedRevision: 40 },
  );

  // 5) Legacy mock without revision sends 1 arg
  store.value.run.mockClear();
  store.value.workspace = { id: 'space-legacy-2', supportsSignedSettlementAllowance: true, financialDisposals: disposals };
  render();
  await act(async () => getAllByRole(host, 'button', { name: '核对' })[0].click());
  text('核对依据', '无版本mock');
  store.value.run.mockResolvedValueOnce({ requestId: 'leg', result: { id: 'rv-leg' } });
  await click('确认', dialog('核对退料财务处理'));
  expect(store.value.run).toHaveBeenCalledTimes(1);
  expect(store.value.run.mock.calls[0]).toHaveLength(1);

  // 6) SettlementConfirmDialog: signature draw/clear dirty toggle, decision reset to '' deletes key, fail keeps guard, success releases guard
  const stWithDispute = {
    id: 'st-sig', code: 'ST-SIG', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier,
    currency: po.currency, unit: po.unit, price: po.price, receiptIds: [], quantity: 10, rejected: 0, amount: 500, net: 500, suggested: 0, available: 0,
    invoiced: 0, uninvoiced: 500, final: false, disputes: [{ id: 'disp-1', description: '色差争议', amount: 50 }], note: '', fileIds: [],
    state: 'pending' as const, submitterId: 'other', submittedBy: '业务员', submittedAt: ctx.now,
  };
  const onClose = vi.fn();
  const onDone = vi.fn();
  const exec = vi.fn();
  await act(async () => root.render(<MistRoot><ToastProvider><SettlementConfirmDialog settlement={stWithDispute as any} busy={false} canConfirm failure="" onClose={onClose} execute={exec} onDone={onDone} /></ToastProvider></MistRoot>));
  const cd = dialog('确认结算');
  // Toggle decision to 'declined' (dirty) then back to '' (clean -> closes immediately without prompt!)
  select('色差争议 决定', 'declined');
  select('色差争议 决定', '');
  await click('取消', cd);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(1);

  // Draw signature -> dirty -> cancel prompts -> clear signature -> clean -> cancel skips prompt
  onClose.mockClear();
  await signPads(cd);
  await click('取消', cd);
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('继续编辑', getByRole(document.body, 'dialog', { name: '离开此页面？' }));
  const origMatchMedia = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation(q => ({ matches: q.includes('reduced-motion'), media: q, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() }));
  try {
    await click('重签', cd);
  } finally {
    window.matchMedia = origMatchMedia;
  }
  await click('取消', cd);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(1);

  // Submit failure keeps guard dirty; submit success releases guard cleanly
  onClose.mockClear();
  select('色差争议 决定', 'declined');
  input('色差争议 不采纳理由', '核对无误');
  await signPads(cd);
  await click('确认结算', cd);
  expect(exec).toHaveBeenCalledTimes(1);
  // Simulate failure (done callback NOT called) -> guard stays active
  await click('取消', cd);
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('继续编辑', getByRole(document.body, 'dialog', { name: '离开此页面？' }));
  // Invoke done callback (simulate success) -> unsaved.release() + onDone()
  const doneCb = exec.mock.calls[0][1];
  await act(async () => doneCb({}));
  expect(onDone).toHaveBeenCalledTimes(1);
  // Guard must be released after success
  await click('取消', cd);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('W145-C: same-frame double click on execute lock does not prematurely invoke onError/restore before first request settles', async () => {
  const s = store.value.state;
  s.fulfillment.receipts.push({
    id: 'r-dbl-1',
    purchaseId: po.id,
    quantity: po.quantity,
    rejected: 0,
    date: day,
    destination: 'warehouse',
    location: '主仓',
    evidence: '收货单',
    fileIds: [],
  } as any);
  let rejectRun!: (err: Error) => void;
  store.value.run = vi.fn(() => new Promise((_, reject) => { rejectRun = reject; }));
  render();
  await click(/待登记来源/);
  await click('登记票据', getByRole(host, 'table', { name: '待登记来源合同' }));
  const billDlg = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
  input('供应商发票号', 'INV-DBL-01');
  const submitBtn = getAllByRole(billDlg, 'button', { name: '登记应付' })[0] as HTMLButtonElement;
  await act(async () => {
    submitBtn.click();
    submitBtn.click();
  });
  expect(store.value.run).toHaveBeenCalledTimes(1);
  // While the first request is still pending, the second click must NOT have restored the unsaved guard.
  const pendingUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(pendingUnload);
  expect(pendingUnload.defaultPrevented).toBe(false);
  // Once the first request actually rejects, restore() reactivates the guard.
  await act(async () => { rejectRun(new Error('登记失败')); });
  const failedUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(failedUnload);
  expect(failedUnload.defaultPrevented).toBe(true);
});

it('W166: surfaces failure inside unlinkPlanId dialog and sets major-unit max on SettlementConfirmDialog prepayment input', async () => {
  const s = store.value.state;
  s.payables!.payments = [{
    id: 'sp-unlink-1',
    code: 'SP-UNLINK-1',
    supplierId: po.supplierId,
    supplier: po.supplier,
    currency: po.currency,
    amount: 100,
    date: day,
    reference: 'REF-U1',
    allocations: [],
    paymentId: 'pay-u1',
    planId: 'plan-u1',
    planLinked: true,
    fileIds: [],
    recordedBy: '财务',
    recordedAt: ctx.now,
  } as any];
  store.value.run = vi.fn()
    .mockRejectedValueOnce(new Error('冲回旧错'))
    .mockRejectedValueOnce(new Error('取消对应失败'));
  route = { view: 'payment-vouchers', section: 'payables', id: 'sp-unlink-1' };
  render();
  // Leave a stale failure from reasonDraft closing without clearing failure.
  await click('付款冲回');
  const reverseDlg = getByRole(document.body, 'dialog', { name: '付款冲回' });
  const reasonEl = getByLabelText(reverseDlg, '冲回原因') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reasonEl, '测试原因');
    reasonEl.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => getByRole(reverseDlg, 'button', { name: '确认冲回' }).click());
  expect(reverseDlg.textContent).toContain('冲回旧错');
  await act(async () => getByRole(reverseDlg, 'button', { name: '取消' }).click());
  await act(async () => getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '放弃更改离开' }).click());

  await click('取消计划对应');
  const unlinkDlg = getByRole(document.body, 'dialog', { name: '取消计划对应' });
  expect(unlinkDlg.textContent).not.toContain('冲回旧错');
  await act(async () => getByRole(unlinkDlg, 'button', { name: '确认取消' }).click());
  expect(unlinkDlg.textContent).toContain('取消对应失败');
  await act(async () => getByRole(unlinkDlg, 'button', { name: '取消' }).click());

  // SettlementConfirmDialog: st.available is major units (500), net is minor units (30000 cents = 300)
  const st = {
    id: 'st-max', code: 'ST-MAX', purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier,
    currency: po.currency, unit: po.unit, price: po.price, receiptIds: [], quantity: 10, rejected: 0, amount: 300, net: 300, suggested: 200, available: 500,
    invoiced: 0, uninvoiced: 300, final: false, disputes: [], note: '', fileIds: [],
    state: 'pending' as const, submitterId: 'other', submittedBy: '业务员', submittedAt: ctx.now,
  };
  await act(async () => root.render(<MistRoot><ToastProvider><SettlementConfirmDialog settlement={st as any} busy={false} canConfirm failure="" onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} /></ToastProvider></MistRoot>));
  const inputEl = getByLabelText(getByRole(document.body, 'dialog', { name: '确认结算' }), '本次预付抵扣') as HTMLInputElement;
  expect(inputEl.getAttribute('max')).toBe('300');

  // When st.available (120) < net (300), max must be 120 (NOT 1.2!)
  const st2 = { ...st, id: 'st-max-2', available: 120, suggested: 100 };
  await act(async () => root.render(<MistRoot><ToastProvider><SettlementConfirmDialog settlement={st2 as any} busy={false} canConfirm failure="" onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} /></ToastProvider></MistRoot>));
  const inputEl2 = getByLabelText(getByRole(document.body, 'dialog', { name: '确认结算' }), '本次预付抵扣') as HTMLInputElement;
  expect(inputEl2.getAttribute('max')).toBe('120');
});

it('W178: preserves dynamic Select labels, keeps raw Banner failures verbatim, and translates static local validation in en-US', async () => {
  const { setInterfaceLanguage, ensureEnglishCatalogue } = await import('../../../../services/interfaceLanguage');
  try {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    const s = store.value.state;
    const collidingSupplier = '确认关闭';
    po.supplier = collidingSupplier;
    po.state = 'approved';
    s.bankAccounts = [{
      id: 'ba-w178',
      code: 'BA-178',
      name: '保存',
      bankName: '状态',
      accountNo: '1111222233334444',
      currency: po.currency,
      openingDate: '2026-01-01',
      openingBalance: 1000,
    }] as any;

    // 1. FinancePayables supplier Select preserves colliding supplier name & bill failure Banner keeps raw error verbatim
    store.value.run = vi.fn().mockRejectedValue(new Error('保存'));
    render();
    await click('Register supplier invoice');
    const billDlg = getByRole(document.body, 'dialog', { name: 'Register supplier invoice' });
    const supplierSel = billDlg.querySelector('select') as HTMLSelectElement;
    const supplierOpts = [...supplierSel.options].map(o => o.textContent || '');
    expect(supplierOpts.some(t => t === 'Please select supplier')).toBe(true);
    expect(supplierOpts).toContain('确认关闭');
    expect(supplierOpts).not.toContain('Confirm close');

    // Fill minimal valid bill to trigger submit failure with colliding error text '保存'
    act(() => {
      supplierSel.value = po.supplierId;
      supplierSel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const invInput = getByLabelText(billDlg, 'Vendor Invoice Number') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(invInput, 'INV-W178');
      invInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const poCheckbox = billDlg.querySelector(`[data-bill-source="${po.id}"] input[type="checkbox"]`) as HTMLInputElement | null;
    expect(poCheckbox).toBeTruthy();
    await act(async () => poCheckbox!.click());
    const dueInput = getByLabelText(billDlg, 'Due date') as HTMLInputElement;
    if (!dueInput.value) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dueInput, day);
        dueInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    // 1a. Local static validation message translates in en-US
    const taxInput = billDlg.querySelector('input[type="number"][min="0"][step="0.01"]') as HTMLInputElement;
    expect(taxInput).toBeTruthy();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(taxInput, '1.234');
      taxInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => getByRole(billDlg, 'button', { name: 'Register payable' }).click());
    expect(billDlg.querySelector('.mist-banner p')?.textContent).toBe('Invalid tax amount format.');

    // 1b. Dynamic server error colliding with dict ('保存') stays verbatim in en-US
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(taxInput, '0');
      taxInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => getByRole(billDlg, 'button', { name: 'Register payable' }).click());
    const bannerP = billDlg.querySelector('.mist-banner p');
    expect(bannerP?.textContent).toBe('保存');

    // 2. PayingAccountField preserves account name/bankName while translating tail suffix
    act(() => root.render(<MistRoot><ToastProvider><PayingAccountField state={s} currency={po.currency} date={day} value="" onChange={vi.fn()} /></ToastProvider></MistRoot>));
    const payAcctSel = host.querySelector('select') as HTMLSelectElement;
    const payAcctOpts = [...payAcctSel.options].map(o => o.textContent || '');
    expect(payAcctOpts.some(t => t.includes('保存') && t.includes('状态') && t.includes('ending 4444'))).toBe(true);
    expect(payAcctOpts.some(t => t.includes('Save') || t.includes('Status'))).toBe(false);

    // 3. SettlementSubmitDialog preserves colliding supplier name in purchase Select
    act(() => root.render(<MistRoot><ToastProvider><SettlementSubmitDialog open state={s} busy={false} canSettle failure="" onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} /></ToastProvider></MistRoot>));
    const settleDlg = getByRole(document.body, 'dialog', { name: 'Submit settlement' });
    const settleOpts = [...(settleDlg.querySelector('select') as HTMLSelectElement).options].map(o => o.textContent || '');
    expect(settleOpts.some(t => t.includes(po.code) && t.includes('确认关闭'))).toBe(true);
    expect(settleOpts.some(t => t.includes('Confirm close'))).toBe(false);

    // 4. BillLinkDialog translates failureIsServer=false local/permission error & keeps dynamic failure '保存' verbatim
    const bill = {
      id: 'b-link-178', code: 'AP-178', invoiceNo: 'INV-178', supplierId: po.supplierId, supplier: collidingSupplier, currency: po.currency,
      lines: [{ purchaseId: po.id, purchaseCode: po.code, amount: 100, awaitingSettlement: true }],
    } as any;
    act(() => root.render(<MistRoot><ToastProvider><BillLinkDialog bill={bill} state={s} busy={false} allowed failure="保存" failureIsServer onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} /></ToastProvider></MistRoot>));
    const linkDlg = getByRole(document.body, 'dialog', { name: 'Related settlement' });
    expect(linkDlg.querySelector('.mist-banner p')?.textContent).toBe('保存');

    act(() => root.render(<MistRoot><ToastProvider><BillLinkDialog bill={bill} state={s} busy={false} allowed failure="没有办理此项财务动作的权限。" failureIsServer={false} onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} /></ToastProvider></MistRoot>));
    const linkDlgPerm = getByRole(document.body, 'dialog', { name: 'Related settlement' });
    expect(linkDlgPerm.querySelector('.mist-banner p')?.textContent).toBe('No permission for this finance action.');

    // Clear server failure and trigger static local validation
    act(() => root.render(<MistRoot><ToastProvider><BillLinkDialog bill={bill} state={s} busy={false} allowed failure="" onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()} /></ToastProvider></MistRoot>));
    const linkDlg2 = getByRole(document.body, 'dialog', { name: 'Related settlement' });
    await act(async () => getByRole(linkDlg2, 'button', { name: 'Confirm link' }).click());
    // Static validation string is routed through uiText(local) and translated cleanly in en-US.
    expect(linkDlg2.querySelector('.mist-banner p')?.textContent).toBe('Select a confirmed settlement for at least one contract line.');
    expect(linkDlg2.querySelector('.mist-banner p > span')).toBeTruthy();
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('W5-C: provides empty-state guidance across payables views and surfaces 前往退税申报 on CNY VAT special bill linked to cleared export customs', async () => {
  const s = store.value.state;
  s.fulfillment.purchases = [];
  s.payables.bills = [];
  s.payables.requests = [];
  s.payables.settlements = [];
  s.payables.plans = [];
  s.payables.payments = [];
  route = { view: 'payment-vouchers', section: 'payables' };
  render();

  // Bills empty -> jump to 待登记来源
  const billsTable = getByRole(host, 'table', { name: '应付票据' });
  expect(billsTable.textContent).toContain('收到供应商发票后按来源合同登记');
  await click('查看待登记来源', billsTable);
  const srcTable = getByRole(host, 'table', { name: '待登记来源合同' });
  expect(srcTable.textContent).toContain('合同批准后可在此登记供应商票据');
  go.mockClear();
  await click('前往采购管理', srcTable);
  expect(go).toHaveBeenCalledWith('procurement');

  // CNY vat-special bill linked to cleared export customs -> 前往退税申报
  const order = s.orders[0];
  order.tradeScope = 'export';
  const line = s.orderLines[0];
  s.fulfillment.purchases = [{ ...po, id: 'po-reb', code: 'PO-REB', orderId: order.id, lineId: line.id, currency: 'CNY', state: 'approved' }];
  s.fulfillment.shipments = [{ id: 'shp-reb', code: 'SHP-REB', tradeScope: 'export', state: 'departed', lines: [{ orderId: order.id, lineId: line.id, quantity: 10 }] } as any];
  s.fulfillment.customs = [{ id: 'cus-reb', code: 'CUS-REB', shipmentId: 'shp-reb', status: 'cleared', declarationNo: 'DEC-REB' } as any];
  s.payables.bills = [{
    id: 'bill-reb', code: 'AP-REB', supplierId: po.supplierId, supplier: po.supplier,
    invoiceNo: 'FP-REB-1', invoiceDate: day, invoiceType: 'vat-special', currency: 'CNY',
    amount: 1130, taxAmount: 130, taxRate: '13%',
    lines: [{ purchaseId: 'po-reb', purchaseCode: 'PO-REB', kind: po.kind, amount: 1130 }],
    terms: [], due: day, dueBasis: '月结', fileIds: [], note: '', state: 'open',
    registeredAt: ctx.now, registeredBy: '财务',
  }];
  route = { view: 'payment-vouchers', section: 'payables', id: 'bill-reb' };
  act(() => root.unmount());
  root = createRoot(host);
  render();
  const detail = host.querySelector('[data-payable-bill="bill-reb"]') as HTMLElement;
  go.mockClear();
  await click('前往退税申报', detail);
  expect(go).toHaveBeenCalledWith('customs', 'cus-reb', { section: 'rebate' });
});
