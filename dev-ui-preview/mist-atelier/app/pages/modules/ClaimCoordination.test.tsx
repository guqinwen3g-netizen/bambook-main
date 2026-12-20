// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { PlatformClaim } from '../../../../../server/src/shared/mistPlatform';
import { ClaimCoordinationPanel, claimDefaultSupplierId } from './ClaimCoordination';

const workspaceBridge = vi.hoisted(() => ({ current: undefined as any }));
vi.mock('../../runtime/workspace', () => ({ useOptionalMistWorkspace: () => workspaceBridge.current }));

let host: HTMLDivElement, root: Root | undefined, state: MistState;
beforeEach(() => { workspaceBridge.current = undefined; (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; let n = 0; const ctx: MistContext = { id: () => `cc-${++n}`, actorName: '演示', now: '2026-10-14T02:00:00.000Z' }; state = createMistState(ctx, 'demo'); });
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; host?.remove(); });
function claimFor(extra: Partial<PlatformClaim> = {}): PlatformClaim {
  const invoice = state.invoices[0];
  return { id: 'c1', code: 'CLM-1', orderId: invoice.orderId, invoiceId: invoice.id, problem: '色差', fileIds: [], state: 'Processing', createdAt: '2026-10-14', dispositions: [], ...extra };
}
async function mount(claim: PlatformClaim, can = { write: true, qc: false, finance: false, approve: false }, actorId = 'me') {
  const command = vi.fn(async () => ({})), openEditor = vi.fn();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<ClaimCoordinationPanel claim={claim} state={state} actorId={actorId} busy={false} can={can} command={command} openEditor={openEditor} />));
  return { command, openEditor };
}
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const supplier = () => state.market.suppliers[0];

describe('售后索赔协同面板', () => {
  it('新案件：显示五步进度，业务员可通知相关人员，提交记录通知命令（只记录工厂通知，不对外发送）', async () => {
    const { command, openEditor } = await mount(claimFor());
    expect(host.textContent).toContain('质检核实');
    expect(host.textContent).toContain('待通知');
    expect(host.textContent).not.toContain('公司自担');
    expect(button('向工厂追偿')).toBeDefined();
    expect(button('记录质检核实')).toBeUndefined();
    await act(async () => button('记录通知')!.click());
    const spec = openEditor.mock.calls[0][0];
    expect(spec.description).toBeUndefined();
    await spec.submit({ supplierId: supplier().id, factoryChannel: '微信群', note: '底线 3000' });
    expect(command).toHaveBeenCalledWith({ type: 'platform.claim.notify', payload: { id: 'c1', supplierId: supplier().id, factoryChannel: '微信群', note: '底线 3000' } });
  });
  it('质检核实前已有处置时提醒；安全隐患单独提示；质检可记录核实', async () => {
    const d = { id: 'd1', kind: 'Allowance' as const, amount: 10, quantity: 0, unit: '', returnDisposition: '' as const, basis: 'x', fileIds: [], state: 'Draft' as const };
    await mount(claimFor({ dispositions: [d] }), { write: false, qc: true, finance: false, approve: false });
    expect(host.textContent).toContain('质检尚未核实');
    expect(button('记录质检核实')).toBeTruthy(); expect(button('记录通知')).toBeUndefined();
    await act(async () => root!.unmount()); root = undefined; host.remove();
    await mount(claimFor({ coordination: { notices: [], recoveries: [], verifications: [{ id: 'v', at: '2026-10-14T03:00:00Z', by: '许言', byId: 'qc', result: 'confirmed', scope: 'A款', affectedQuantity: 5, unit: '件', goodsLocation: 'sold', mitigation: '', factoryResponse: '工厂承认', safety: true, fileIds: [] }] } }));
    expect(host.textContent).toContain('涉及安全隐患'); expect(host.textContent).toContain('已上架 / 已销售'); expect(host.textContent).toContain('工厂承认');
  });
  it('客户已处理、工厂未落实时提示等待；两笔账分开显示；放弃追偿不能由提出人自己批准', async () => {
    const cur = state.invoices[0].currency;
    const d = { id: 'd1', kind: 'Allowance' as const, amount: 100, quantity: 0, unit: '', returnDisposition: '' as const, basis: 'x', fileIds: [], state: 'Executed' as const };
    const recovery = { id: 'r1', supplierId: supplier().id, supplierName: supplier().name, currency: cur, requested: 100, basis: '工厂责任', state: 'Agreed' as const, agreed: 60, method: 'deduction' as const, agreedNote: '邮件确认', createdAt: '', createdBy: '顾言', createdById: 'me', events: [] };
    await mount(claimFor({ dispositions: [d], coordination: { notices: [], verifications: [], recoveries: [recovery] } }), { write: true, qc: false, finance: true, approve: true }, 'me');
    expect(host.textContent).toContain('客户这边已解决，但还在等工厂补偿');
    expect(host.textContent).toContain('已执行并结清');
    expect(host.textContent).toContain('40.00 ' + cur);
    expect(button('登记实际落实')).toBeUndefined(); expect(button('对应到账')).toBeUndefined(); expect(button('批准放弃')).toBeUndefined();
    expect(host.textContent).toContain('待财务扣款');
  });
  it('从货款扣的追偿可改为工厂付款：已扣保留，没有可扣票据时提示，提交改方式命令', async () => {
    const cur = state.invoices[0].currency;
    const recovery = { id: 'r1', supplierId: 'no-bill-supplier', supplierName: '无票工厂', currency: cur, requested: 100, basis: '工厂责任', state: 'Agreed' as const, agreed: 60, method: 'deduction' as const, agreedNote: '邮件确认', createdAt: '', createdBy: '顾言', createdById: 'me', events: [] };
    const { openEditor, command } = await mount(claimFor({ coordination: { notices: [], verifications: [], recoveries: [recovery] } }), { write: true, qc: false, finance: true, approve: false });
    expect(host.textContent).toContain('暂无可扣余额');
    await act(async () => button('改为工厂付款')!.click());
    const spec = (openEditor.mock.calls as any[])[0][0];
    expect(spec.title).toBe('改为工厂付款'); expect(spec.description).toContain('已扣 0.00 USD'); expect(spec.description).toContain('待收 60.00 USD');
    await spec.submit({ reason: '工厂邮件同意直接付款' });
    expect(command).toHaveBeenCalledWith({ type: 'platform.claim.recovery.method', payload: { id: 'r1', method: 'payment', reason: '工厂邮件同意直接付款' } });
  });
  it('默认工厂仅在生产分支工厂名与供应商档案唯一匹配时预选', () => {
    const claim = claimFor(); const rows = state.productions.filter(p => p.orderId === claim.orderId); expect(rows.length).toBeGreaterThan(0);
    rows.forEach(p => { p.factory = supplier().name; }); expect(claimDefaultSupplierId(state, claim)).toBe(supplier().id);
    rows[0].factory = '另一家没有档案的工厂'; if (rows.length > 1) expect(claimDefaultSupplierId(state, claim)).toBe(supplier().id);
    rows.forEach(p => { p.factory = '未登记工厂'; }); expect(claimDefaultSupplierId(state, claim)).toBe('');
  });
});

it('does not describe a rejected-only proposal as executed financial settlement',async()=>{
 await mount(claimFor({dispositions:[{id:'returned',kind:'Allowance',amount:10,quantity:0,unit:'',returnDisposition:'',basis:'方案未采用',fileIds:[],state:'rejected'}]}));
 expect(host.textContent).toContain('处置未采用');expect(host.textContent).not.toContain('已执行并结清');
});
it('keeps an executed repair pending until physical handback and omits unrelated financial amounts',async()=>{
 const claim=claimFor({dispositions:[{id:'repair',kind:'Repair',amount:0,quantity:1,unit:'件',returnDisposition:'Repair',basis:'Repair and return',fileIds:[],state:'Executed'}]});state.platform.claimGoods.push({id:'goods',claimId:claim.id,state:'Ready'} as any);await mount(claim);
 expect(host.textContent).toContain('货物待处理');expect(host.textContent).not.toContain('已执行并结清');expect(host.textContent).not.toContain('公司自担');expect(host.textContent).not.toContain('尚未向工厂提出');expect(button('向工厂追偿')).toBeDefined();
});

it('corresponds factory money to the selected existing bank receipt using the dedicated command',async()=>{
 const currency=state.invoices[0].currency;
 state.bankAccounts=[...(state.bankAccounts??[]),{id:'account',code:'BA-USD',name:'美元户',bankName:'Bank',accountNo:'0001',currency,openingDate:'2026-01-01',openingBalance:0}];
 state.receipts.push({id:'bank-proof',code:'BR-PROOF',date:'2026-01-01',payer:supplier().name,currency,amount:40,remaining:40,ref:'BANK-REF',state:'unmatched',accountId:'account'});
 const recovery={id:'r-cash',supplierId:supplier().id,supplierName:supplier().name,currency,requested:100,agreed:100,method:'payment' as const,state:'Agreed' as const,basis:'确认补偿',createdAt:'',createdBy:'业务',createdById:'business',events:[]};
 const {openEditor,command}=await mount(claimFor({coordination:{notices:[],verifications:[],recoveries:[recovery]}}),{write:false,qc:false,finance:true,approve:false});await act(async()=>button('对应到账')!.click());const spec=openEditor.mock.calls[0][0];expect(spec.fields.find((f:any)=>f.key==='receiptId').options).toEqual(expect.arrayContaining([expect.objectContaining({value:'bank-proof'})]));
 await spec.submit({receiptId:'bank-proof',amount:40,payerBasis:''});expect(command).toHaveBeenCalledWith({type:'platform.claim.recovery.receipt.allocate',payload:{id:'r-cash',receiptId:'bank-proof',amount:40}});
});

it('W81: passes the clicked recovery to onPayables, avoids undefined===undefined withdraw, and uses integer cents for switchToPayment', async () => {
  const cur = state.invoices[0].currency;
  const supA = state.market.suppliers[0], supB = state.market.suppliers[1] ?? { ...supA, id: 'sup-b', name: 'Factory B' };
  state.payables.bills.push(
    { id: 'bill-a', code: 'PB-A', supplierId: supA.id, supplier: supA.name, currency: cur, amount: 200, open: 200, paid: 0, state: 'open', due: '2026-12-01', lines: [], createdAt: '2026-10-01' } as any,
    { id: 'bill-b', code: 'PB-B', supplierId: supB.id, supplier: supB.name, currency: cur, amount: 300, open: 300, paid: 0, state: 'open', due: '2026-12-01', lines: [], createdAt: '2026-10-01' } as any,
  );
  const recA = { id: 'r-a', supplierId: supA.id, supplierName: supA.name, currency: cur, requested: 50, agreed: 50, method: 'deduction' as const, state: 'Agreed' as const, basis: 'A', createdAt: '', createdBy: 'u', createdById: 'u1', events: [] };
  const recB = { id: 'r-b', supplierId: supB.id, supplierName: supB.name, currency: cur, requested: 60, agreed: 60, method: 'deduction' as const, state: 'Agreed' as const, basis: 'B', createdAt: '', createdBy: 'u', createdById: 'u2', events: [] };
  const recUnknown = { id: 'r-u', supplierId: supA.id, supplierName: supA.name, currency: cur, requested: 10, state: 'Negotiating' as const, basis: 'U', createdAt: '', createdBy: 'u', events: [] };
  const recExact = { id: 'r-exact', supplierId: supA.id, supplierName: supA.name, currency: cur, requested: 0.3, agreed: 0.3, method: 'deduction' as const, state: 'Agreed' as const, basis: 'Exact', createdAt: '', createdBy: 'u', createdById: 'u1', events: [], settlements: [{ id: 's1', amount: 0.1, currency: cur, date: '2026-10-01', reference: 'ref1', by: 'f' }, { id: 's2', amount: 0.2, currency: cur, date: '2026-10-01', reference: 'ref2', by: 'f' }] };
  const onPayables = vi.fn();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<ClaimCoordinationPanel claim={claimFor({ coordination: { notices: [], verifications: [], recoveries: [recA, recB, recUnknown, recExact] } })} state={state} actorId={undefined} busy={false} can={{ write: true, qc: false, finance: true, approve: false }} command={vi.fn(async () => ({}))} openEditor={vi.fn()} onPayables={onPayables} />));
  const payButtons = [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === '去应付扣款') as HTMLButtonElement[];
  expect(payButtons.length).toBeGreaterThanOrEqual(2);
  await act(async () => payButtons[1].click());
  expect(onPayables).toHaveBeenCalledWith(expect.objectContaining({ id: 'r-b', supplierId: supB.id }));
  // undefined actorId must NOT match undefined createdById
  expect(button('撤回')).toBeUndefined();
  // 0.3 - 0.1 - 0.2 === 0 in integer cents => 2 switch buttons (recA, recB), NOT recExact
  const switchButtons = [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === '改为工厂付款');
  expect(switchButtons.length).toBe(2);
});

it('W92 S2 & S5: filters ineligible receipts (LC-linked, mismatched account currency, customer-reserved) and falls back empty notice.note to internalNote', async () => {
  const cur = state.invoices[0].currency;
  const otherCur = cur === 'USD' ? 'EUR' : 'USD';
  state.bankAccounts = [
    ...(state.bankAccounts ?? []),
    { id: 'ba-ok', code: 'BA-OK', name: 'OK户', bankName: 'Bank', accountNo: '1', currency: cur, openingDate: '2026-01-01', openingBalance: 0 },
    { id: 'ba-wrong', code: 'BA-WR', name: '错币户', bankName: 'Bank', accountNo: '2', currency: otherCur, openingDate: '2026-01-01', openingBalance: 0 },
  ];
  const order = state.orders.find(o => o.currency === cur && state.customers.some(c => c.id === o.customerId)) ?? (() => {
    const o = state.orders.find(x => x.currency === cur)!;
    state.customers.push({ ...state.customers[0], id: o.customerId, name: o.customer });
    return o;
  })();
  state.receipts.push(
    { id: 'r-ok', code: 'BR-OK', date: '2026-01-01', payer: supplier().name, currency: cur, amount: 50, remaining: 50, ref: 'OK', state: 'unmatched', accountId: 'ba-ok' },
    { id: 'r-lc', code: 'BR-LC', date: '2026-01-01', payer: supplier().name, currency: cur, amount: 50, remaining: 50, ref: 'LC', state: 'unmatched', accountId: 'ba-ok' },
    { id: 'r-bad-acct', code: 'BR-BA', date: '2026-01-01', payer: supplier().name, currency: cur, amount: 50, remaining: 50, ref: 'BA', state: 'unmatched', accountId: 'ba-wrong' },
    { id: 'r-reserved', code: 'BR-RES', date: '2026-01-01', payer: order.customer, currency: cur, amount: 50, remaining: 50, ref: 'RES', state: 'unmatched', accountId: 'ba-ok' },
  );
  state.letterOfCredits = [{ id: 'lc1', lcNo: 'LC-001', customerId: order.customerId, orderIds: [], currency: cur, amount: 50, cancelled: false, presentations: [{ id: 'p1', no: 1, result: 'honoured', receiptIds: ['r-lc'] }] } as any];
  state.orderFunding = { assignments: [{ id: 'oa1', orderId: order.id, customerId: order.customerId, receiptId: 'r-reserved', currency: cur, amount: 50, state: 'active', note: '预占', updatedAt: '2026-10-01', actor: '财务', history: [] }] };
  const recovery = { id: 'r-cash', supplierId: supplier().id, supplierName: supplier().name, currency: cur, requested: 100, agreed: 100, method: 'payment' as const, state: 'Agreed' as const, basis: '确认补偿', createdAt: '', createdBy: '业务', createdById: 'business', events: [] };
  const notice = { id: 'n1', at: '2026-10-14T02:00:00Z', by: '业务', byId: 'u1', supplierId: supplier().id, supplierName: supplier().name, factoryChannel: '微信', note: '', internalNote: '旧内部备注' };
  const { openEditor } = await mount(claimFor({ coordination: { notices: [notice], verifications: [], recoveries: [recovery] } }), { write: false, qc: false, finance: true, approve: false });
  // S5: empty note falls back to internalNote
  expect(host.textContent).toContain('旧内部备注');
  await act(async () => button('对应到账')!.click());
  const spec = openEditor.mock.calls[0][0];
  const values = spec.fields.find((f: any) => f.key === 'receiptId').options.map((o: any) => o.value);
  expect(values).toContain('r-ok');
  expect(values).not.toContain('r-lc');
  expect(values).not.toContain('r-bad-acct');
  expect(values).not.toContain('r-reserved');
});

it('W92 R2: skips dirty receipt throwing in orderFundingNonCustomerReceiptLimit and renders gracefully on dirty agreed / 5-decimal replacement quantity', async () => {
  const cur = state.invoices[0].currency;
  state.bankAccounts = [
    ...(state.bankAccounts ?? []),
    { id: 'ba-ok', code: 'BA-OK', name: 'OK户', bankName: 'Bank', accountNo: '1', currency: cur, openingDate: '2026-01-01', openingBalance: 0 },
  ];
  state.receipts.push(
    { id: 'r-good', code: 'BR-GOOD', date: '2026-01-01', payer: supplier().name, currency: cur, amount: 50, remaining: 50, ref: 'OK', state: 'unmatched', accountId: 'ba-ok' },
    { id: 'r-dirty', code: 'BR-DIRTY', date: '2026-01-01', payer: supplier().name, currency: cur, amount: 50, remaining: 50, ref: 'BAD', state: 'unmatched', accountId: 'ba-ok' },
  );
  // Dirty assignment referencing missing customer causes orderFundingNonCustomerReceiptLimit to throw for r-dirty only
  state.orderFunding = { assignments: [{ id: 'oa-bad', orderId: state.orders[0].id, customerId: 'missing-customer', receiptId: 'r-dirty', currency: cur, amount: 10, state: 'active', note: '脏归属', updatedAt: '2026-10-01', actor: '财务', history: [] }] };
  const recValid = { id: 'r-ok', supplierId: supplier().id, supplierName: supplier().name, currency: cur, requested: 100, agreed: 100, method: 'payment' as const, state: 'Agreed' as const, basis: '正常', createdAt: '', createdBy: '业务', createdById: 'business', events: [] };
  const recDirty = { id: 'r-dirty-amt', supplierId: supplier().id, supplierName: supplier().name, currency: cur, requested: 50, agreed: 12.345, method: 'payment' as const, state: 'Agreed' as const, basis: '历史脏金额', createdAt: '', createdBy: '业务', createdById: 'business', events: [] };
  const repDirty = { id: 'd-rep-noise', kind: 'Replace' as const, amount: 0, quantity: 1, unit: '件', returnDisposition: 'Scrap' as const, basis: '补发', fileIds: [], state: 'Executed' as const, replacementShipments: [{ shipmentId: 's1', code: 'S1', quantity: 0.30001, departedAt: '2026-10-14T02:00:00Z' }] };
  const { openEditor } = await mount(claimFor({ dispositions: [repDirty], coordination: { notices: [], verifications: [], recoveries: [recValid, recDirty] } }), { write: false, qc: false, finance: true, approve: false });
  // Panel did not crash and displayed the controlled error banner
  expect(host.textContent).toContain('金额须为最多两位小数的非负数');
  expect(host.textContent).toContain('历史脏金额');
  const settleBtns = [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === '对应到账') as HTMLButtonElement[];
  expect(settleBtns).toHaveLength(2);
  expect(settleBtns[0].disabled).toBe(false);
  expect(settleBtns[1].disabled).toBe(true);
  await act(async () => settleBtns[0].click());
  const values = openEditor.mock.calls[0][0].fields.find((f: any) => f.key === 'receiptId').options.map((o: any) => o.value);
  expect(values).toContain('r-good');
  expect(values).not.toContain('r-dirty');
  // Separately verify 5-decimal replacementShipments quantity also degrades gracefully without crashing
  await act(async () => root!.unmount()); root = undefined; host.remove();
  await mount(claimFor({ dispositions: [repDirty], coordination: { notices: [], verifications: [], recoveries: [recValid] } }), { write: false, qc: false, finance: true, approve: false });
  expect(host.textContent).toContain('补发出运数量缺失或无效');
});

it('W144: locks expectedRevision across ClaimCoordination actions, preserves on failure retry, handles 0, advances monotonically and drops stale A→B→A receipts', async () => {
  const cur = state.invoices[0].currency;
  const sup = supplier();
  const recoveryNeg = { id: 'r-neg', supplierId: sup.id, supplierName: sup.name, currency: cur, requested: 80, basis: '工厂责任', state: 'Negotiating' as const, createdAt: '', createdBy: '顾言', createdById: 'me', events: [] };
  const recoveryAgreed = {
    id: 'r-ag', supplierId: sup.id, supplierName: sup.name, currency: cur, requested: 100, agreed: 100, method: 'deduction' as const, state: 'Agreed' as const, basis: '确认', createdAt: '', createdBy: '顾言', createdById: 'other', events: [],
    settlements: [{ id: 's-1', amount: 20, currency: cur, date: '2026-10-14', reference: 'REF-1', by: 'f' }],
  };
  const recoveryManual = { id: 'r-man', supplierId: sup.id, supplierName: sup.name, currency: cur, requested: 50, agreed: 50, method: 'other' as any, state: 'Agreed' as const, basis: '其他', createdAt: '', createdBy: '顾言', createdById: 'other', events: [] };
  const claim = claimFor({ coordination: { notices: [], verifications: [], recoveries: [recoveryNeg, recoveryAgreed, recoveryManual] } });
  workspaceBridge.current = { workspace: { id: 'ws-cc', revision: 0 } };
  const command = vi.fn(async () => ({ revision: 1 }));
  const openEditor = vi.fn();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  const renderPanel = (target = claim) => act(async () => root!.render(<ClaimCoordinationPanel claim={target} state={state} actorId="me" busy={false} can={{ write: true, qc: true, finance: true, approve: true }} command={command} openEditor={openEditor} />));

  await renderPanel();
  // Capture 0 on notify, advance workspace to 5 before submit, verify still sends 0 and retries with 0
  command.mockRejectedValueOnce(new Error('409'));
  await act(async () => button('记录通知')!.click());
  const notifySpec = openEditor.mock.calls[0][0];
  workspaceBridge.current = { workspace: { id: 'ws-cc', revision: 5 } };
  await renderPanel();
  await expect(notifySpec.submit({ supplierId: sup.id, factoryChannel: '微信', note: 'n' })).rejects.toThrow('409');
  expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'platform.claim.notify' }), { expectedRevision: 0 });
  command.mockResolvedValueOnce({ revision: 3 });
  await notifySpec.submit({ supplierId: sup.id, factoryChannel: '微信', note: 'n' });
  expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'platform.claim.notify' }), { expectedRevision: 0 });

  // Stale workspace revision 1 must not regress receipt revision 3 across all remaining action buttons
  workspaceBridge.current = { workspace: { id: 'ws-cc', revision: 1 } };
  await renderPanel();
  const cases: Array<[string, Record<string, any>, string]> = [
    ['记录质检核实', { result: 'confirmed', scope: 's', affectedQuantity: 1, unit: '件', goodsLocation: 'sold', mitigation: '', factoryResponse: '', safety: false }, 'platform.claim.verify'],
    ['向工厂追偿', { supplierId: sup.id, currency: cur, requested: 10, basis: 'b' }, 'platform.claim.recovery.open'],
    ['记录工厂同意', { agreed: 80, method: 'payment', note: 'n' }, 'platform.claim.recovery.agree'],
    ['改为工厂付款', { reason: 'r' }, 'platform.claim.recovery.method'],
    ['登记实际落实', { amount: 10, date: '2026-10-14', reference: 'REF-2' }, 'platform.claim.recovery.settle'],
    ['撤回', { reason: 'w' }, 'platform.claim.recovery.withdraw'],
    ['批准放弃', { reason: 'waive' }, 'platform.claim.recovery.waive'],
  ];
  let expectedRev = 3;
  for (const [label, values, cmdType] of cases) {
    command.mockResolvedValueOnce({ revision: expectedRev + 1 });
    await act(async () => button(label)!.click());
    const spec = openEditor.mock.calls.at(-1)![0];
    await spec.submit(values);
    expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ type: cmdType }), { expectedRevision: expectedRev });
    expectedRev += 1;
  }

  // Expand settlement disclosure and test reverse + missing receipt revision consumption
  await act(async () => button('落实记录')!.click());
  command.mockResolvedValueOnce({});
  await act(async () => button('冲回对应')!.click());
  await openEditor.mock.calls.at(-1)![0].submit({ reason: 'rev' });
  expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'platform.claim.recovery.settlement.reverse' }), { expectedRevision: expectedRev });

  // Stale workspace revision <= consumed expectedRev must omit expectedRevision
  workspaceBridge.current = { workspace: { id: 'ws-cc', revision: expectedRev } };
  await renderPanel();
  command.mockResolvedValueOnce({ revision: expectedRev + 2 });
  await act(async () => button('记录通知')!.click());
  await openEditor.mock.calls.at(-1)![0].submit({ supplierId: sup.id, factoryChannel: '邮件', note: '' });
  expect(command.mock.calls.at(-1)).toHaveLength(1);

  // A → B → A in-flight race: late receipt from first A must not contaminate new A
  let resolveLateA!: (v: unknown) => void;
  command.mockImplementationOnce(() => new Promise(resolve => { resolveLateA = resolve; }));
  workspaceBridge.current = { workspace: { id: 'ws-cc', revision: expectedRev + 5 } };
  await renderPanel(claim);
  await act(async () => button('记录通知')!.click());
  const lateSubmit = openEditor.mock.calls.at(-1)![0].submit({ supplierId: sup.id, factoryChannel: '电话', note: '' });
  await renderPanel(claimFor({ id: 'c-other' }));
  await renderPanel(claim);
  await act(async () => { resolveLateA({ revision: 999 }); await lateSubmit; });
  await act(async () => button('记录通知')!.click());
  command.mockResolvedValueOnce({ revision: expectedRev + 6 });
  await openEditor.mock.calls.at(-1)![0].submit({ supplierId: sup.id, factoryChannel: '电话', note: '' });
  expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'platform.claim.notify' }), { expectedRevision: expectedRev + 5 });
});

it('W166: allows decimal affectedQuantity (step 0.0001), shows — when recovery deduction fails, caps settle amount at remaining, and wraps actions column', async () => {
  const sup = supplier();
  const claim = claimFor({
    coordination: {
      notices: [],
      verifications: [],
      recoveries: [{
        id: 'rec-w166',
        supplierId: sup.id,
        supplierName: sup.name,
        currency: 'USD',
        requested: 100,
        agreed: 80,
        method: 'mixed',
        basis: '色差追偿',
        state: 'Agreed',
        createdAt: '2026-10-14T00:00:00Z',
        createdBy: '业务员',
        createdById: 'me',
        events: [],
      }],
    },
  });
  // Corrupt a deduction entry linked to this recovery so recoveryDeductedMinor throws
  (state as any).payables = {
    ...(state as any).payables,
    deductions: [{
      id: 'ded-bad',
      code: 'DED-BAD',
      recoveryId: 'rec-w166',
      billId: 'b-1',
      billCode: 'BILL-1',
      amount: Number.NaN,
      currency: 'USD',
      at: '2026-10-14T00:00:00Z',
      actor: '财务',
    }],
  };
  const { openEditor } = await mount(claim, { write: true, qc: true, finance: true, approve: true }, 'other');
  expect(host.textContent).toContain('已从货款扣 —');
  expect(host.textContent).not.toContain('已从货款扣 0.00');
  const actionsWrap = button('对应到账')!.closest('.mist-row') as HTMLElement | null;
  expect(actionsWrap?.style.flexWrap).toBe('wrap');

  await act(async () => button('记录质检核实')!.click());
  const verifySpec = openEditor.mock.calls.at(-1)![0];
  const qtyField = verifySpec.fields.find((item: any) => item.key === 'affectedQuantity');
  expect(qtyField.min).toBe(0);
  expect(qtyField.step).toBe('0.0001');
  expect(button('对应到账')?.disabled).toBe(true);
  expect(button('改为工厂付款')).toBeUndefined();

  // Healthy deduction data: settle dialog enforces max = remaining
  (state as any).payables = { ...(state as any).payables, deductions: [] };
  const healthy = await mount(claim, { write: true, qc: true, finance: true, approve: true }, 'other');
  await act(async () => button('对应到账')!.click());
  const settleSpec = healthy.openEditor.mock.calls.at(-1)![0];
  const amountField = settleSpec.fields.find((item: any) => item.key === 'amount');
  expect(amountField.max).toBe(80);
});

it('W166 SHOULD_FIX #3: renders whole-sentence pending disposition summary without mis-translating 另有 as Others in en-US', async () => {
  const { setInterfaceLanguage, ensureEnglishCatalogue } = await import('../../../../../services/interfaceLanguage');
  const pendingClaim = claimFor({
    dispositions: [{
      id: 'd-pend',
      kind: 'Allowance',
      amount: 50,
      quantity: 0,
      unit: '',
      basis: '待批折让',
      fileIds: [],
      state: 'pending',
    }] as any,
  });
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    await mount(pendingClaim, { write: true, qc: false, finance: false, approve: false }, 'me');
    expect(host.textContent).toContain('50.00 USD more pending');
    expect(host.textContent).not.toContain('Others');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});
