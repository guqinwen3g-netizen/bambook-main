import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { MistCommandError } from './mistWorkspacePure';
import { applyExportRebateCommand, orderRebate, orderRebateBreakdown, orderRebateEffective, rebateFor, rebatePlan, rebateCandidateBills, rebateClaimTotals, rebateRateFor, rebateReceiptUsedMinor, readRebate, REBATE_TAX_BASE_COMMANDS, exportRebateExtraPermissions, splitByWeight } from './mistExportRebate';
import type { SupplierBill } from './mistPayables';

function setup() {
  let n = 0; const ctx: MistContext = { id: () => `rb-${++n}`, now: '2026-10-17T04:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
  let state = createMistState(ctx, 'demo');
  // 演示数据自带一张专票与退税率；本组用例从空白退税资料开始核对计算。
  state.exportRebate = { rates: [], claims: [] }; state.payables!.bills = [];
  const order = state.orders.find(o => o.code === 'SO-G-2026-017')!, line = state.orderLines.find(l => l.orderId === order.id)!;
  const customs = state.fulfillment.customs.find(c => state.fulfillment.shipments.find(s => s.id === c.shipmentId)?.state === 'departed')!;
  const po = { ...state.fulfillment.purchases[0], id: 'po-017', code: 'PC-017', orderId: order.id, lineId: line.id, kind: 'finished' as const, state: 'approved' as const, quantity: 500 };
  // 本组用例以 po-017 为该条目的唯一采购合同，避免与演示种子合同共享同一 lineId 触发多合同歧义阻断
  state.fulfillment.purchases = state.fulfillment.purchases.filter(p => p.lineId !== line.id);
  state.fulfillment.purchases.push(po);
  const bill = (id: string, invoiceNo: string, amount: number, taxAmount: number, extra: Partial<SupplierBill> = {}): SupplierBill => ({ invoiceType:'vat-special',id, code: 'AP-' + id, supplierId: po.supplierId, supplier: po.supplier, invoiceNo, invoiceDate: '2026-10-10', currency: 'CNY', amount, taxAmount, taxRate: '13%', lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: 'finished', amount }], terms: [], due: '2026-11-10', dueBasis: '月结', fileIds: ['vat-original'], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '林舒', ...extra });
  state.files.push({id:'vat-original',name:'supplier-invoice.pdf',mimeType:'application/pdf',size:10,storageKey:'test/vat-original',createdAt:ctx.now});
  state.payables!.bills.push(bill('b1', '0451001', 113000, 13000), bill('b2', '0451002', 56500, 6500), bill('b3', '0451003', 10000, 0), bill('b4', '0451004', 1130, 130, { currency: 'USD' }));
  state.receipts.push({ id: 'r-tax', code: 'BR-TAX-01', date: '2026-10-16', payer: '国家金库上海分库', amount: 19500, remaining: 19500, currency: 'CNY', ref: '出口退税', state: 'unmatched' });
  const run = (command: MistCommand, override?: Partial<MistContext>) => { const out = applyMistCommand(state, command, { ...ctx, ...override }); state = out.state; return out.result as { id: string }; };
  const approveCtx: Partial<MistContext> = { actorId: 'demo-tax-approver', actorName: '陈审核' };
  return { get state() { return state; }, run, approveCtx, customs, order };
}

describe('出口退税', () => {
  it.each(['header','items'] as const)('低征收率专票的%s测算和申报不能超过对应进项税额',mode=>{
    const f=setup(),bill=f.state.payables!.bills[0],purchase=f.state.fulfillment.purchases.find(p=>p.id===bill.lines[0].purchaseId)!;
    bill.amount=10300;bill.taxAmount=300;bill.taxRate='3%';bill.lines[0].amount=10300;
    if(mode==='items')f.customs.items=[{no:1,hsCode:f.customs.hsCode,lineKeys:[purchase.lineId+':one']}] as any;else delete f.customs.items;
    f.run({type:'rebate.rate.save',payload:{hsCode:f.customs.hsCode,rate:'13',effectiveFrom:'2020-01-01',basis:'适用文库税率'}});
    const plan=rebatePlan(f.state,f.customs,'2026-10-13',[bill]);expect(plan.rebate).toBe(30000);expect(plan.bills[0]).toMatchObject({inputTaxCap:30000,taxLimited:true});
    const id=f.run({type:'rebate.claim.file',payload:{customsId:f.customs.id,billIds:[bill.id],filedAt:'2026-10-17',batchRef:'TAX-LOW-RATE',fileIds:['vat-original']}}).id;
    const claim=readRebate(f.state).claims.find(c=>c.id===id)!;expect(claim.expected).toBe(300);expect(claim.lines[0]).toMatchObject({inputTaxCap:300,taxLimited:true});
    expect(()=>f.run({type:'rebate.claim.approve',payload:{id,date:'2026-10-17',amount:1300,ref:'ADJ',reason:'超出本票进项税额'}},f.approveCtx)).toThrow(/不能超过/);
  });
  it.each(['header', 'items'] as const)('一票专票按 250 + 150 两批出运拆配多张报关单（%s）：合计逐分守恒、支持跨票扣减、撤回释放与超额拦截', mode => {
    const f = setup(), bill = f.state.payables!.bills[0], purchase = f.state.fulfillment.purchases.find(p => p.id === bill.lines[0].purchaseId)!;
    const shipment1 = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
    // 采购 400 件，专票价税合计 113,001.13 元（不含税 100,001.00 元，进项税 13,000.13 元，检验奇数分最大余数分配无 1 分误差）
    purchase.quantity = 400;
    shipment1.lines = [{ ...shipment1.lines[0], lineId: purchase.lineId, orderId: purchase.orderId, quantity: 250 }];
    bill.amount = 113001.13;
    bill.taxAmount = 13000.13;
    bill.lines[0].amount = 113001.13;

    const shipment2 = {
      ...shipment1,
      id: 'shp-batch-2',
      code: 'SHP-BATCH-2',
      state: 'departed' as const,
      departedAt: '2026-10-14T04:00:00Z',
      lines: [{ lineId: purchase.lineId, orderId: purchase.orderId, quantity: 150, factoryConfirmedAt: '2026-10-10' }],
    };
    const customs2 = {
      ...f.customs,
      id: 'cus-batch-2',
      code: 'DEC-BATCH-2',
      declarationNo: '2201202600000002',
      shipmentId: shipment2.id,
      status: 'cleared' as const,
      clearedAt: '2026-10-14',
    };
    f.state.fulfillment.shipments.push(shipment2);
    f.state.fulfillment.customs.push(customs2);

    if (mode === 'items') {
      f.customs.items = [{ no: 1, hsCode: f.customs.hsCode, lineKeys: [purchase.lineId + ':one'] }] as any;
      customs2.items = [{ no: 1, hsCode: f.customs.hsCode, lineKeys: [purchase.lineId + ':two'] }] as any;
    } else {
      delete f.customs.items;
      delete customs2.items;
    }

    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });

    // 第一批：250 / 400 = 62.5%
    const plan1 = rebatePlan(f.state, f.customs, '2026-10-13', [bill]);
    expect(plan1.blockers).toEqual([]);
    expect(plan1.bills[0]).toMatchObject({
      isSplit: true,
      allocatedQuantity: 250,
      totalQuantity: 400,
      billTotalTaxable: 10000100,
      alreadyClaimedTaxable: 0,
      remainingTaxable: 10000100,
    });
    expect(plan1.bills[0].splitRatio).toBeCloseTo(250 / 400, 6);

    const claim1Id = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: [bill.id], filedAt: '2026-10-16', batchRef: 'SPLIT-1', fileIds: ['vat-original'] } }).id;
    const claim1 = readRebate(f.state).claims.find(c => c.id === claim1Id)!;
    expect(claim1.billAllocations).toHaveLength(1);
    expect(claim1.billAllocations![0]).toMatchObject({ billId: bill.id, allocatedQuantity: 250, totalQuantity: 400 });

    // 第二批：同一张专票仍有余额，仍在候选列表，按 150 / 400 = 37.5% 拆配
    expect(rebateCandidateBills(f.state, customs2).some(b => b.id === bill.id)).toBe(true);
    const plan2 = rebatePlan(f.state, customs2, '2026-10-14', [bill]);
    expect(plan2.blockers).toEqual([]);
    expect(plan2.bills[0]).toMatchObject({
      isSplit: true,
      allocatedQuantity: 150,
      totalQuantity: 400,
      alreadyClaimedTaxable: plan1.bills[0].taxable,
      remainingTaxable: 10000100 - plan1.bills[0].taxable,
    });
    expect(plan2.bills[0].splitRatio).toBeCloseTo(150 / 400, 6);
    // 两批合计精确等于整票计税额与进项税上限，0 分误差
    expect(plan1.bills[0].taxable + plan2.bills[0].taxable).toBe(10000100);
    expect(plan1.bills[0].inputTaxCap + plan2.bills[0].inputTaxCap).toBe(1300013);

    const claim2Id = f.run({ type: 'rebate.claim.file', payload: { customsId: customs2.id, billIds: [bill.id], filedAt: '2026-10-16', batchRef: 'SPLIT-2', fileIds: ['vat-original'] } }).id;
    const claim2 = readRebate(f.state).claims.find(c => c.id === claim2Id)!;
    expect(Math.round((claim1.taxable + claim2.taxable) * 100)).toBe(10000100);
    expect(Math.round(((claim1.lines[0].inputTaxCap || 0) + (claim2.lines[0].inputTaxCap || 0)) * 100)).toBe(1300013);

    // 额度用尽后：第三张报关单不可再用该专票申报，明确拦阻提示
    const shipment3 = { ...shipment2, id: 'shp-batch-3', code: 'SHP-BATCH-3', lines: [{ lineId: purchase.lineId, orderId: purchase.orderId, quantity: 10, factoryConfirmedAt: '2026-10-10' }] };
    const customs3 = { ...customs2, id: 'cus-batch-3', code: 'DEC-BATCH-3', declarationNo: '2201202600000003', shipmentId: shipment3.id };
    f.state.fulfillment.shipments.push(shipment3);
    f.state.fulfillment.customs.push(customs3);
    expect(rebateCandidateBills(f.state, customs3).some(b => b.id === bill.id)).toBe(false);
    expect(rebatePlan(f.state, customs3, '2026-10-14', [bill]).blockers[0]).toContain('该专票退税额度已在其他申报单用尽');
    expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: customs3.id, billIds: [bill.id], filedAt: '2026-10-16', batchRef: 'SPLIT-OVER', fileIds: ['vat-original'] } })).toThrow(/该专票退税额度已在其他申报单用尽/);

    // 撤回第一批申报后，其占用的额度立即释放，可重新申报
    f.run({ type: 'rebate.claim.withdraw', payload: { id: claim1Id, reason: '核对重新申报' } });
    // 移除第三批测试出运，恢复 250 + 150 两批状态
    f.state.fulfillment.shipments.pop();
    f.state.fulfillment.customs.pop();
    expect(rebateCandidateBills(f.state, f.customs).some(b => b.id === bill.id)).toBe(true);
    const replan1 = rebatePlan(f.state, f.customs, '2026-10-13', [bill]);
    expect(replan1.blockers).toEqual([]);
    expect(replan1.bills[0].alreadyClaimedTaxable).toBe(plan2.bills[0].taxable);
    expect(replan1.bills[0].remainingTaxable).toBe(plan1.bills[0].taxable);
    const refiledId = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: [bill.id], filedAt: '2026-10-17', batchRef: 'SPLIT-1-REFILE', fileIds: ['vat-original'] } }).id;
    expect(readRebate(f.state).claims.find(c => c.id === refiledId)!.taxable).toBe(claim1.taxable);
  });

  it('三批 100+100+100 除不尽金额拆配：最大余数法确保三批计税额与进项税额合计严格等于整票（0 分误差）', () => {
    const f = setup(), bill = f.state.payables!.bills[0], purchase = f.state.fulfillment.purchases.find(p => p.id === bill.lines[0].purchaseId)!;
    const s1 = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
    purchase.quantity = 300;
    s1.lines = [{ ...s1.lines[0], lineId: purchase.lineId, orderId: purchase.orderId, quantity: 100 }];
    // 价税合计 113.00，计税 100.00（10000 分，除以 3 得 3334 + 3333 + 3333），税额 13.00（1300 分，除以 3 得 434 + 433 + 433）
    bill.amount = 113;
    bill.taxAmount = 13;
    bill.lines[0].amount = 113;
    delete f.customs.items;

    const s2 = { ...s1, id: 'shp-3-2', code: 'SHP-3-2', lines: [{ lineId: purchase.lineId, orderId: purchase.orderId, quantity: 100, factoryConfirmedAt: '2026-10-10' }] };
    const s3 = { ...s1, id: 'shp-3-3', code: 'SHP-3-3', lines: [{ lineId: purchase.lineId, orderId: purchase.orderId, quantity: 100, factoryConfirmedAt: '2026-10-10' }] };
    const c2 = { ...f.customs, id: 'cus-3-2', code: 'DEC-3-2', declarationNo: 'D-3-2', shipmentId: s2.id };
    const c3 = { ...f.customs, id: 'cus-3-3', code: 'DEC-3-3', declarationNo: 'D-3-3', shipmentId: s3.id };
    f.state.fulfillment.shipments.push(s2, s3);
    f.state.fulfillment.customs.push(c2, c3);
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });

    const id1 = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: [bill.id], filedAt: '2026-10-16', batchRef: 'B3-1' } }).id;
    const id2 = f.run({ type: 'rebate.claim.file', payload: { customsId: c2.id, billIds: [bill.id], filedAt: '2026-10-16', batchRef: 'B3-2' } }).id;
    const id3 = f.run({ type: 'rebate.claim.file', payload: { customsId: c3.id, billIds: [bill.id], filedAt: '2026-10-16', batchRef: 'B3-3' } }).id;
    const claims = [id1, id2, id3].map(id => readRebate(f.state).claims.find(c => c.id === id)!);
    expect(claims.map(c => Math.round(c.taxable * 100)).sort((a, b) => b - a)).toEqual([3334, 3333, 3333]);
    expect(claims.reduce((s, c) => s + Math.round(c.taxable * 100), 0)).toBe(10000);
    expect(claims.reduce((s, c) => s + Math.round((c.lines[0].inputTaxCap || 0) * 100), 0)).toBe(1300);
    // 每批申报严格按 min(round(本票计税额 × 退税率), 本票进项税上限) 计，合计不超过整票进项税额 1300 分
    expect(claims.map(c => Math.round(c.expected * 100))).toEqual([433, 433, 433]);
    expect(claims.reduce((s, c) => s + Math.round(c.expected * 100), 0)).toBeLessThanOrEqual(1300);
  });
  it('多商品项按各自进项税额封顶，未出口行与零退税率行不能抬高其他商品的可退额度',()=>{
    const f=setup(),bill=f.state.payables!.bills[0],purchase=f.state.fulfillment.purchases.find(p=>p.id===bill.lines[0].purchaseId)!;
    const other={...purchase,id:'other-purchase',lineId:'other-line',code:'PC-OTHER'};f.state.fulfillment.purchases.push(other);
    const shipment=f.state.fulfillment.shipments.find(s=>s.id===f.customs.shipmentId)!;
    shipment.lines.push({lineId:other.lineId,orderId:other.orderId,quantity:500,factoryConfirmedAt:'2026-10-10'});
    bill.amount=10300;bill.taxAmount=300;bill.taxRate='3%';bill.lines=[{...bill.lines[0],amount:5150},{purchaseId:other.id,purchaseCode:other.code,kind:'finished',amount:5150}];
    f.customs.items=[{no:1,hsCode:'620331',lineKeys:[purchase.lineId+':one']},{no:2,hsCode:'620432',lineKeys:[other.lineId+':two']}] as any;
    for(const[hsCode,rate]of[['620331','13'],['620432','0']])f.run({type:'rebate.rate.save',payload:{hsCode,rate,effectiveFrom:'2020-01-01',basis:'文库'}});
    let plan=rebatePlan(f.state,f.customs,'2026-10-13',[bill]);expect(plan.rebate).toBe(15000);expect(plan.bills[0].parts.map(p=>p.rebate)).toEqual([150,0]);
    f.customs.items.pop();plan=rebatePlan(f.state,f.customs,'2026-10-13',[bill]);expect(plan.rebate).toBe(15000);expect(plan.bills[0].inputTaxCap).toBe(15000);expect(plan.bills[0].excluded).toBe(500000);
  });
  it('同一商品项跨采购合同先合计再计算，分拆结果保留合法的一分退税',()=>{
    const f=setup(),bill=f.state.payables!.bills[0],purchase=f.state.fulfillment.purchases.find(p=>p.id===bill.lines[0].purchaseId)!;
    const purchases=[purchase,...[1,2].map(n=>({...purchase,id:'round-po-'+n,code:'PO-R-'+n}))];f.state.fulfillment.purchases.push(...purchases.slice(1));
    bill.amount=.09;bill.taxAmount=.01;bill.lines=purchases.map(p=>({purchaseId:p.id,purchaseCode:p.code,kind:'finished',amount:.03}));
    f.customs.items=[{no:1,hsCode:f.customs.hsCode,lineKeys:[purchase.lineId+':one']}] as any;f.run({type:'rebate.rate.save',payload:{hsCode:f.customs.hsCode,rate:'13',effectiveFrom:'2020-01-01',basis:'文库'}});
    const plan=rebatePlan(f.state,f.customs,'2026-10-13',[bill]);expect(plan.rebate).toBe(1);expect(plan.bills[0].parts.reduce((sum,part)=>sum+Math.round(part.rebate*100),0)).toBe(1);expect(plan.bills[0].inputTaxCap).toBe(1);
  });
  it('演示数据：已离港报关单有一张可配单的 13% 专票与退税率，预计应退 26,000 元', () => {
    const state = createMistState({ id: (() => { let n = 0; return () => `d-${++n}`; })(), now: '2026-10-17T04:00:00Z', actorName: '林舒' }, 'demo');
    const customs = state.fulfillment.customs.find(c => state.fulfillment.shipments.find(s => s.id === c.shipmentId)?.state === 'departed')!;
    const bills = rebateCandidateBills(state, customs);
    expect(bills.map(b => [b.amount, b.taxAmount])).toEqual([[226000, 26000]]);
    expect(rebateRateFor(state, customs.hsCode, '2026-10-13')?.rate).toBe('13');
  });
  it('退税权限：登记与申报用 tax:write（2026-11 改码），到账勾稽用核销权', () => {
    expect(mistCommandPermission({ type: 'rebate.rate.save', payload: { hsCode: '620331', rate: '13', effectiveFrom: '2020-03-20', basis: 'x' } })).toBe('tax:write');
    expect(mistCommandPermission({ type: 'rebate.claim.receive', payload: { id: 'x', receiptId: 'y', amount: 1 } })).toBe('invoices:reconcile');
  });

  it('退税率按出口日期取最新生效版本，编码最长前缀优先，作废版本不参与', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203', rate: '9', effectiveFrom: '2019-01-01', basis: '旧公告' } });
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '10', effectiveFrom: '2019-04-01', basis: '公告 A' } });
    const v13 = f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告 B' } }).id;
    expect(rebateRateFor(f.state, '6203.3100', '2020-03-19')?.rate).toBe('10');
    expect(rebateRateFor(f.state, '6203.3100', '2026-10-13')?.rate).toBe('13');
    expect(rebateRateFor(f.state, '6204.11', '2026-10-13')).toBeUndefined();
    expect(() => f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '重复' } })).toThrow('已有生效版本');
    expect(() => f.run({ type: 'rebate.rate.save', payload: { hsCode: '62AB', rate: '13', effectiveFrom: '2020-03-20', basis: 'x' } })).toThrow('HS 编码');
    expect(() => f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203', rate: '18', effectiveFrom: '2020-03-20', basis: 'x' } })).toThrow('0–17');
    f.run({ type: 'rebate.rate.void', payload: { id: v13, reason: '登错生效日' } });
    expect(rebateRateFor(f.state, '6203.3100', '2026-10-13')?.rate).toBe('10');
  });

  it('配单申报 → 核准调减 → 分次到账勾稽占用流水 → 冲回释放 → 少收写原因结清', () => {
    const f = setup();
    expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-01' } })).toThrow('请先登记退税率版本');
    const rate = f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '财政部 税务总局公告 2020 年第 15 号' } }).id;
    // 候选只含本票订单的人民币专票；零税额票据与外币票不在其中。
    expect(rebateCandidateBills(f.state, f.customs).map(b => b.id)).toEqual(['b1', 'b2']);
    expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b3'], filedAt: '2026-10-16', batchRef: 'SB-01' } })).toThrow('税额为零');
    expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b4'], filedAt: '2026-10-16', batchRef: 'SB-01' } })).toThrow('不是人民币');
    expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-18', batchRef: 'SB-01' } })).toThrow('未来');
    const id = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1', 'b2'], filedAt: '2026-10-16', batchRef: 'SB-01' } }).id;
    let claim = readRebate(f.state).claims.find(c => c.id === id)!;
    // 计税金额 100000 + 50000，× 13% = 19500
    expect([claim.taxable, claim.expected, claim.state]).toEqual([150000, 19500, 'filed']);
    expect(orderRebate(f.state, f.order.id)).toEqual({ expected: 19500, approved: 19500, received: 0 });
    expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-02' } })).toThrow('已在');
    expect(() => f.run({ type: 'rebate.rate.void', payload: { id: rate, reason: 'x' } })).toThrow('已按该版本申报');

    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 19000, ref: '核准通知 01' } }, f.approveCtx)).toThrow('差异原因');
    f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 19000, ref: '核准通知 01', reason: '一张发票部分品名不符，审核调减 500' } }, f.approveCtx);
    claim = readRebate(f.state).claims.find(c => c.id === id)!;
    expect([claim.state, rebateClaimTotals(claim).open]).toEqual(['approved', 19000]);

    expect(() => f.run({ type: 'rebate.claim.receive', payload: { id, receiptId: 'r-tax', amount: 19500 } })).toThrow('超过本申报待到账金额');
    const first = f.run({ type: 'rebate.claim.receive', payload: { id, receiptId: 'r-tax', amount: 10000 } }).id;
    expect(f.state.receipts.find(r => r.id === 'r-tax')!.remaining).toBe(9500);
    f.run({ type: 'rebate.claim.reverseReceipt', payload: { id, entryId: first, reason: '勾错流水' } });
    expect(f.state.receipts.find(r => r.id === 'r-tax')!.remaining).toBe(19500);
    expect(() => f.run({ type: 'rebate.claim.receive', payload: { id, receiptId: 'r-tax', amount: 18800, settle: true } })).toThrow('少收原因');
    f.run({ type: 'rebate.claim.receive', payload: { id, receiptId: 'r-tax', amount: 18800, settle: true, reason: '税务机关扣抵滞纳金 200' } });
    claim = readRebate(f.state).claims.find(c => c.id === id)!;
    expect([claim.state, rebateClaimTotals(claim).received, rebateClaimTotals(claim).open, rebateClaimTotals(claim).difference]).toEqual(['received', 18800, 0, -700]);
    expect(f.state.receipts.find(r => r.id === 'r-tax')!.remaining).toBe(700);
    expect(orderRebate(f.state, f.order.id)).toEqual({ expected: 19500, approved: 19000, received: 18800 });
    expect(() => f.run({ type: 'rebate.claim.withdraw', payload: { id, reason: 'x' } })).toThrow('先冲回到账');
  });

  it('到账合计达到核准额自动结清；撤回释放发票后可重新申报', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '620331', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
    const id = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b2'], filedAt: '2026-10-16', batchRef: 'SB-01' } }).id;
    f.run({ type: 'rebate.claim.receive', payload: { id, receiptId: 'r-tax', amount: 6500 } });
    expect(readRebate(f.state).claims[0].state).toBe('received');
    const entry = readRebate(f.state).claims[0].receipts[0].id;
    f.run({ type: 'rebate.claim.reverseReceipt', payload: { id, entryId: entry, reason: '银行退回' } });
    expect(readRebate(f.state).claims[0].state).toBe('filed');
    f.run({ type: 'rebate.claim.withdraw', payload: { id, reason: '漏配一张专票，撤回重报' } });
    expect(rebateCandidateBills(f.state, f.customs).map(b => b.id)).toEqual(['b1', 'b2']);
    const again = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1', 'b2'], filedAt: '2026-10-17', batchRef: 'SB-02' } }).id;
    expect(readRebate(f.state).claims.find(c => c.id === again)!.expected).toBe(19500);
  });

  it('未放行或未离港的报关单不能申报', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '620331', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
    const state = f.state as MistState; const customs = state.fulfillment.customs.find(c => c.id === f.customs.id)!;
    customs.status = 'submitted';
    expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB' } })).toThrow('尚未海关放行');
  });
  it('报关单已生成商品项：专票每行经采购 → 订单条目 → 商品项取各自 HS 的退税率逐项计算；不在商品项的行不计', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
    const state = f.state as MistState, customs = state.fulfillment.customs.find(c => c.id === f.customs.id)!;
    const line = state.orderLines.find(l => l.orderId === f.order.id)!;
    const other = state.orderLines.find(l => l.orderId !== f.order.id)!;
    const po2 = { ...state.fulfillment.purchases.find(p => p.id === 'po-017')!, id: 'po-lining', code: 'PC-LINING', lineId: line.id + '-x' };
    const po3 = { ...po2, id: 'po-other', code: 'PC-OTHER', lineId: other.id, orderId: other.orderId };
    state.fulfillment.purchases.push(po2, po3);
    const shipment = state.fulfillment.shipments.find(s => s.id === customs.shipmentId)!;
    shipment.lines.push({ lineId: po2.lineId, orderId: po2.orderId, quantity: 500, factoryConfirmedAt: '2026-10-10' });
    const item = (no: number, hsCode: string, key: string) => ({ no, classificationId: 'c' + no, lineKeys: [key], styles: [], hsCode, declaredName: 'x', elements: '', quantity: 1, unit: '件', legalQty: 1, legalUnit: '件', secondQty: null, secondUnit: '', unitPrice: 1, amount: 1, currency: 'USD', origin: 'CN', destination: 'US' });
    customs.items = [item(1, '6203.3100', `${line.id}:`), item(2, '6204.6200', `${line.id}-x:p1`)] as never;
    const bill = state.payables!.bills.find(b => b.id === 'b1')!;
    // 价税合计 113000（税 13000）：三行 56500 / 33900 / 22600 → 计税 50000 / 30000 / 20000
    bill.lines = [{ purchaseId: 'po-017', purchaseCode: 'PC-017', kind: 'finished', amount: 56500 }, { purchaseId: 'po-lining', purchaseCode: 'PC-LINING', kind: 'finished', amount: 33900 }, { purchaseId: 'po-other', purchaseCode: 'PC-OTHER', kind: 'finished', amount: 22600 }];
    const exportDate = '2026-10-13';
    let plan = rebatePlan(state, customs, exportDate, [bill]);
    expect(plan.mode).toBe('items');
    expect(plan.blockers[0]).toContain('商品项 2（HS 6204.6200）没有适用');
    expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-I' } })).toThrow('商品项 2');
    const r9 = f.run({ type: 'rebate.rate.save', payload: { hsCode: '6204.62', rate: '9', effectiveFrom: '2020-03-20', basis: '公告' } }).id;
    plan = rebatePlan(f.state, f.state.fulfillment.customs.find(c => c.id === customs.id)!, exportDate, [f.state.payables!.bills.find(b => b.id === 'b1')!]);
    expect(plan.blockers).toEqual([]);
    expect([plan.taxable, plan.rebate]).toEqual([8000000, 650000 + 270000]);
    expect(plan.bills[0].excluded).toBe(2000000);
    const id = f.run({ type: 'rebate.claim.file', payload: { customsId: customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-I' } }).id;
    const claim = readRebate(f.state).claims.find(c => c.id === id)!;
    expect(claim).toMatchObject({ byItems: true, rate: '9/13', taxable: 80000, expected: 9200, hsCode: '6203.3100、6204.6200' });
    expect(claim.lines[0].parts!.map(p => [p.itemNo, p.rate, p.taxable, p.rebate])).toEqual([[1, '13', 50000, 6500], [2, '9', 30000, 2700]]);
    expect(claim.lines[0].excluded).toBe(20000);
    expect(orderRebate(f.state, f.order.id).expected).toBe(9200);
    expect(orderRebate(f.state, other.orderId).expected).toBe(0);
    expect(() => f.run({ type: 'rebate.rate.void', payload: { id: r9, reason: 'x' } })).toThrow('已按该版本申报');
  });
});

it('does not treat a taxed ordinary invoice or an unclassified bill as a VAT special invoice',()=>{
 const f=setup();
 f.run({type:'rebate.rate.save',payload:{hsCode:'6203.31',rate:'13',effectiveFrom:'2020-03-20',basis:'文库'}});
 const bill=f.state.payables!.bills.find(b=>b.id==='b1')!;
 const file=()=>f.run({type:'rebate.claim.file',payload:{customsId:f.customs.id,billIds:[bill.id],filedAt:'2026-10-16',batchRef:'NEGATIVE'}});
 bill.invoiceType='vat-general';expect(rebateCandidateBills(f.state,f.customs).some(b=>b.id===bill.id)).toBe(false);expect(file).toThrow('未核对为增值税专用发票');
 delete bill.invoiceType;expect(rebateCandidateBills(f.state,f.customs).some(b=>b.id===bill.id)).toBe(false);expect(file).toThrow('未核对为增值税专用发票');
 bill.invoiceType='vat-special';bill.fileIds=[];expect(file).toThrow('缺少专票原件');
});

it('freezes the source invoice category and cancellation after filing until the declaration is withdrawn',()=>{
 const f=setup();f.run({type:'rebate.rate.save',payload:{hsCode:'6203.31',rate:'13',effectiveFrom:'2020-03-20',basis:'核对文库'}});
 const claim=f.run({type:'rebate.claim.file',payload:{customsId:f.customs.id,billIds:['b1'],filedAt:'2026-10-16',batchRef:'REFUND-1'}}).id;
 const classify={type:'payable.bill.classify' as const,payload:{id:'b1',invoiceType:'vat-general' as const,reason:'更正票种',fileIds:['vat-original']}};
 expect(()=>f.run(classify)).toThrow('退税申报');expect(()=>f.run({type:'payable.bill.void',payload:{id:'b1',reason:'更正'}})).toThrow('退税申报');
 f.run({type:'rebate.claim.withdraw',payload:{id:claim,reason:'更正进货凭证'}});f.run(classify);
 expect(f.state.payables!.bills.find(b=>b.id==='b1')!.invoiceType).toBe('vat-general');expect(rebateCandidateBills(f.state,f.customs).some(b=>b.id==='b1')).toBe(false);
});

it('resolves item-level rebate rates even when no VAT special invoice is registered yet (SHP-2026-00002 regression)', () => {
  const f = setup();
  const customs = {
    ...f.customs,
    id: 'cus-live-p1',
    declarationNo: '220120270001999002',
    hsCode: '6203310000',
    items: [{ no: 1, hsCode: '6203310000', lineKeys: [f.state.orderLines[0].id + ':one'] }],
  } as any;
  f.state.fulfillment.customs.push(customs);
  f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203310000', rate: '13', effectiveFrom: '2026-12-01', basis: '财政部公告' } });
  const plan = rebatePlan(f.state, customs, '2026-12-02', []);
  expect(plan.mode).toBe('items');
  expect(plan.blockers).toEqual([]);
  expect(plan.rates).toHaveLength(1);
  expect(plan.rates[0]).toMatchObject({ hsCode: '6203310000', rate: '13' });
});

it('rejects rebate receipt dates earlier than exportDate and uses received amount in orderRebateEffective once settled short', () => {
  const f = setup();
  f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
  const claimId = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-DT' } }).id;
  f.run({ type: 'rebate.claim.approve', payload: { id: claimId, date: '2026-10-16', amount: 13000, ref: '批复', reason: '' } }, f.approveCtx);
  f.state.receipts.push({ id: 'r-early', code: 'BR-EARLY', date: '2026-10-10', payer: '国家金库', amount: 13000, remaining: 13000, currency: 'CNY', ref: '早于出口日', state: 'unmatched' });
  expect(() => f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-early', amount: 10000 } })).toThrow(/早于出口日期/);

  f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-tax', amount: 10000, settle: true, reason: '少退 3000 结清' } });
  expect(orderRebate(f.state, f.order.id)).toEqual({ expected: 13000, approved: 13000, received: 10000 });
  expect(orderRebateEffective(f.state, f.order.id)).toBe(10000);
});

it.each(['header', 'items'] as const)('首批部分出运 625/1000 在第二批未建单前保留 375 额度防超报（%s），最终短交结算实收=出运量时视为整票', mode => {
  const f = setup(), bill = f.state.payables!.bills[0], purchase = f.state.fulfillment.purchases.find(p => p.id === bill.lines[0].purchaseId)!;
  const shipment1 = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
  purchase.quantity = 1000;
  shipment1.lines = [{ ...shipment1.lines[0], lineId: purchase.lineId, orderId: purchase.orderId, quantity: 625 }];
  bill.amount = 113000;
  bill.taxAmount = 13000;
  bill.lines[0].amount = 113000;
  if (mode === 'items') f.customs.items = [{ no: 1, hsCode: f.customs.hsCode, lineKeys: [purchase.lineId + ':one'] }] as any;
  else delete f.customs.items;
  f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });

  // 第二批尚未建单：首批 625 / 1000 = 62.5%，保留 375 / 1000 = 37.5% 给后续批次
  const plan1 = rebatePlan(f.state, f.customs, '2026-10-13', [bill]);
  expect(plan1.blockers).toEqual([]);
  expect(plan1.bills[0]).toMatchObject({
    isSplit: true,
    allocatedQuantity: 625,
    totalQuantity: 1000,
    taxable: 6250000,
    inputTaxCap: 812500,
    rebate: 812500,
  });
  expect(plan1.bills[0].splitRatio).toBeCloseTo(0.625, 6);

  const claim1Id = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: [bill.id], filedAt: '2026-10-16', batchRef: 'PARTIAL-1', fileIds: ['vat-original'] } }).id;
  expect(readRebate(f.state).claims.find(c => c.id === claim1Id)!).toMatchObject({ taxable: 62500, expected: 8125 });

  // 随后第二批 375 件建单出运：正好拿走剩余的 37,500 计税额与 4,875 退税额
  const shipment2 = {
    ...shipment1,
    id: 'shp-partial-2',
    code: 'SHP-PARTIAL-2',
    departedAt: '2026-10-14T04:00:00Z',
    lines: [{ lineId: purchase.lineId, orderId: purchase.orderId, quantity: 375, factoryConfirmedAt: '2026-10-10' }],
  };
  const customs2 = {
    ...f.customs,
    id: 'cus-partial-2',
    code: 'DEC-PARTIAL-2',
    declarationNo: '2201202600000625',
    shipmentId: shipment2.id,
    ...(mode === 'items' ? { items: [{ no: 1, hsCode: f.customs.hsCode, lineKeys: [purchase.lineId + ':two'] }] as any } : {}),
  };
  f.state.fulfillment.shipments.push(shipment2);
  f.state.fulfillment.customs.push(customs2);
  const plan2 = rebatePlan(f.state, customs2, '2026-10-14', [bill]);
  expect(plan2.bills[0]).toMatchObject({ taxable: 3750000, inputTaxCap: 487500, rebate: 487500 });

  // 最终短交结算确认实收 625 件（且无第二批出运）：视为整票 100% 申报
  const fShort = setup(), billShort = fShort.state.payables!.bills[0], poShort = fShort.state.fulfillment.purchases.find(p => p.id === billShort.lines[0].purchaseId)!;
  const shpShort = fShort.state.fulfillment.shipments.find(s => s.id === fShort.customs.shipmentId)!;
  poShort.quantity = 1000;
  shpShort.lines = [{ ...shpShort.lines[0], lineId: poShort.lineId, orderId: poShort.orderId, quantity: 625 }];
  if (mode === 'items') fShort.customs.items = [{ no: 1, hsCode: fShort.customs.hsCode, lineKeys: [poShort.lineId + ':one'] }] as any;
  else delete fShort.customs.items;
  fShort.state.payables!.settlements = [{
    id: 'st-final-short', code: 'ST-SHORT', purchaseId: poShort.id, purchaseCode: poShort.code,
    supplierId: poShort.supplierId, supplier: poShort.supplier, currency: 'CNY', unit: '件', price: 100,
    receiptIds: ['rc-1'], quantity: 625, rejected: 0, amount: 62500, final: true, disputes: [], note: '短交结案', fileIds: [],
    state: 'confirmed', submitterId: 'buyer', submittedBy: '采购', submittedAt: '2026-10-12T00:00:00Z',
  }];
  fShort.run({ type: 'rebate.rate.save', payload: { hsCode: fShort.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });
  const planShort = rebatePlan(fShort.state, fShort.customs, '2026-10-13', [billShort]);
  expect(planShort.bills[0]).toMatchObject({ isSplit: false, splitRatio: 1, taxable: 10000000, rebate: 1300000 });
});

it('表头 HS 模式下跨订单专票 orderRebateBreakdown 不串账到未参与本报关单的订单且不被其稀释', () => {
  const f = setup();
  const orderA = f.order;
  const orderB = f.state.orders.find(o => o.id !== orderA.id)!;
  const lineB = f.state.orderLines.find(l => l.orderId === orderB.id)!;
  const poA = f.state.fulfillment.purchases.find(p => p.id === 'po-017')!;
  const poB = { ...poA, id: 'po-order-b', code: 'PC-ORDER-B', orderId: orderB.id, lineId: lineB.id, quantity: 500 };
  f.state.fulfillment.purchases.push(poB);

  const bill = f.state.payables!.bills.find(b => b.id === 'b1')!;
  // 同一张专票含订单 A（56,500）和订单 B（56,500），但本报关单仅出口订单 A
  bill.amount = 113000;
  bill.taxAmount = 13000;
  bill.lines = [
    { purchaseId: poA.id, purchaseCode: poA.code, kind: 'finished', amount: 56500 },
    { purchaseId: poB.id, purchaseCode: poB.code, kind: 'finished', amount: 56500 },
  ];
  delete f.customs.items;
  f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });
  const claimId = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: [bill.id], filedAt: '2026-10-16', batchRef: 'HEADER-CROSS' } }).id;
  const claim = readRebate(f.state).claims.find(c => c.id === claimId)!;
  expect(claim.orderIds).toEqual([orderA.id]);
  expect(claim.lines[0].parts).toBeUndefined();

  // 订单 A 完整归集本票全部退税，订单 B 严格为 0（不串账、不稀释）
  expect(orderRebate(f.state, orderA.id)).toEqual({ expected: claim.expected, approved: claim.expected, received: 0 });
  expect(orderRebate(f.state, orderB.id)).toEqual({ expected: 0, approved: 0, received: 0 });
});

it('拒绝使用已关联信用证承付的银行流水勾稽出口退税到账', () => {
  const f = setup();
  f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
  const claimId = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b2'], filedAt: '2026-10-16', batchRef: 'SB-LC-BLOCK' } }).id;
  (f.state as MistState & { letterOfCredits?: unknown[] }).letterOfCredits = [{
    id: 'lc-cny-1', code: 'LC-2026-0099', lcNo: 'LCCNY001', customerId: f.order.customerId, customer: f.order.customer,
    orderIds: [f.order.id], issuingBank: '中国银行', advisingBank: '', confirmed: false, availableBy: 'sight', usanceDays: 0,
    currency: 'CNY', amount: 50000, tolerancePct: 0, issueDate: '2026-09-20', latestShipmentDate: '2026-10-25', expiryDate: '2026-11-15',
    expiryPlace: '中国', presentationDays: 21, partialShipment: true, transhipment: false, documentsRequired: '', note: '', fileIds: [],
    amendments: [], createdAt: '2026-09-20T00:00:00Z', actor: '单证',
    presentations: [{
      id: 'p-cny-1', no: 1, shipmentId: f.customs.shipmentId, shipmentCode: 'SHP-1', shipmentDate: '2026-10-13',
      presentedAt: '2026-10-14', deadline: '2026-11-03', amount: 19500, documents: '发票', autoDiscrepancies: [], discrepancies: '',
      result: 'honoured', honouredAmount: 19500, receiptIds: ['r-tax'], history: [], createdAt: '2026-10-14T00:00:00Z', actor: '单证',
    }],
  }];
  const before = structuredClone(f.state);
  expect(() => f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-tax', amount: 6500 } })).toThrow(/已关联信用证交单/);
  expect(() => f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-tax', amount: 6500 } })).not.toThrow(/LCCNY001|第 1 次交单/);
  expect(f.state).toEqual(before);
});

it('暂挂未入账专票（billHeld）被退税候选排除，强行申报抛 PRECONDITION，关联已确认结算入账后恢复可报', () => {
  const f = setup();
  f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
  const heldBill = f.state.payables!.bills.find(b => b.id === 'b1')!;
  heldBill.lines[0].awaitingSettlement = true;
  delete heldBill.lines[0].settlementId;

  // 1) 候选专票列表必须排除暂挂票 b1，只保留已入账专票 b2
  expect(rebateCandidateBills(f.state, f.customs).map(b => b.id)).toEqual(['b2']);

  // 2) 强行使用暂挂专票申报退税：抛出 PRECONDITION 且文案精准提示关联入账前不能申报，状态无污染
  const before = structuredClone(f.state);
  let thrown: unknown;
  try {
    f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-HELD-BLOCK' } });
  } catch (e) {
    thrown = e;
  }
  expect(thrown).toMatchObject({
    code: 'PRECONDITION',
    message: expect.stringContaining('还在等待关联已确认结算，关联入账前不能申报出口退税'),
  });
  expect(f.state).toEqual(before);

  // 3) 完成结算关联解除暂挂后，b1 回归候选并可正常申报出口退税
  heldBill.lines[0].settlementId = 'st-confirmed-1';
  heldBill.lines[0].settlementCode = 'ST-2610-001';
  heldBill.lines[0].linkedAt = '2026-10-15T02:00:00Z';
  expect(rebateCandidateBills(f.state, f.customs).map(b => b.id)).toEqual(['b1', 'b2']);
  const claimId = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-HELD-OK' } }).id;
  expect(readRebate(f.state).claims.find(c => c.id === claimId)).toMatchObject({ taxable: 100000, expected: 13000 });
});

it('Wave 29 Track 2 (P1-2): 退税率生效日与退税申报/核准日严格拒绝不存在的公历日期，放行闰日 2024-02-29', () => {
  const f = setup();
  const invalidDays = ['2026-02-31', '2026-09-31', '2026-99-99', '2026-10-00'];
  for (const bad of invalidDays) {
    expect(() => f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: bad, basis: '公告' } })).toThrow('生效日格式无效');
  }
  f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2024-02-29', basis: '闰日公告' } });
  for (const bad of invalidDays) {
    expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: bad, batchRef: 'SB-BAD' } })).toThrow('申报日格式无效');
  }
  const claimId = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-OK' } }).id;
  for (const bad of invalidDays) {
    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id: claimId, date: bad, amount: 13000, ref: '批复' } }, f.approveCtx)).toThrow('核准日格式无效');
  }
});

describe('Wave 61-Fix-A: 退税防未出口行整票退税、异常退货数量阻断与多合同分支拆配', () => {
  it('P0-2: 表头模式合并专票含未出口/内销行时强制拆配并排除该行计税额与进项税', () => {
    const f = setup();
    const orderA = f.order;
    const orderB = f.state.orders.find(o => o.id !== orderA.id)!;
    const lineB = f.state.orderLines.find(l => l.orderId === orderB.id)!;
    const poA = f.state.fulfillment.purchases.find(p => p.id === 'po-017')!;
    const poB = { ...poA, id: 'po-dom-b', code: 'PC-DOM-B', orderId: orderB.id, lineId: lineB.id, quantity: 500 };
    f.state.fulfillment.purchases.push(poB);
    const bill = f.state.payables!.bills.find(b => b.id === 'b1')!;
    bill.amount = 113000;
    bill.taxAmount = 13000;
    bill.lines = [
      { purchaseId: poA.id, purchaseCode: poA.code, kind: 'finished', amount: 56500 },
      { purchaseId: poB.id, purchaseCode: poB.code, kind: 'finished', amount: 56500 },
    ];
    delete f.customs.items;
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });
    const plan = rebatePlan(f.state, f.customs, '2026-10-13', [bill]);
    expect(plan.bills[0].isSplit).toBe(true);
    expect(plan.taxable).toBe(5000000);
    expect(plan.rebate).toBe(650000);
    expect(plan.bills[0].excluded).toBe(5000000);
  });

  it('P0 Fail-Open: 售后实物退货数量缺失/非有限/非正时标 unattributed 阻断申报，NaN 出运数量抛 DATA_INVALID', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });
    const shipment = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
    const lineId = shipment.lines[0].lineId;
    f.state.platform.claims.push({ id: 'cl-ret-bad', code: 'CLM-RET', orderId: f.order.id, invoiceId: '', state: 'Open', dispositions: [{ id: 'd-ret', kind: 'ReturnRefund', state: 'Executed', amount: 100 }], fileIds: [], createdAt: '2026-10-14T00:00:00Z' } as any);
    (f.state.platform as any).claimGoods = [{ id: 'cg-bad', claimId: 'cl-ret-bad', dispositionId: 'd-ret', destination: 'Return', source: { shipmentId: shipment.id, lineId }, quantity: 0, receivedQuantity: Number.NaN }];
    const blockedPlan = rebatePlan(f.state, f.customs, '2026-10-13', [f.state.payables!.bills[0]]);
    expect(blockedPlan.blockers.some(b => b.includes('数量缺失/无效'))).toBe(true);
    (f.state.platform as any).claimGoods = [];
    shipment.lines[0].quantity = Number.NaN;
    expect(() => rebatePlan(f.state, f.customs, '2026-10-13', [f.state.payables!.bills[0]])).toThrow('数量缺失或无效');
  });

  it('P1-1: 同条目多张有效采购合同拆批时，无分支关联阻断比例拆配，有分支关联按各自分支出运量归集', () => {
    const f = setup();
    const po1 = f.state.fulfillment.purchases.find(p => p.id === 'po-017')!;
    po1.quantity = 200;
    const po2 = { ...po1, id: 'po-017-b', code: 'PC-017-B', quantity: 300 };
    f.state.fulfillment.purchases.push(po2);
    const s1 = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
    // 移除演示种子里同条目的其他未关联分支出运单，仅保留本用例的两批分运
    f.state.fulfillment.shipments = [s1];
    s1.lines = [{ ...s1.lines[0], lineId: po1.lineId, orderId: po1.orderId, quantity: 200 }];
    const s2 = { ...s1, id: 'shp-p1-2', code: 'SHP-P1-2', lines: [{ ...s1.lines[0], lineId: po1.lineId, orderId: po1.orderId, quantity: 300 }] };
    f.state.fulfillment.shipments.push(s2);
    delete f.customs.items;
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });
    // 无分支关联时必须阻断
    const ambig = rebatePlan(f.state, f.customs, '2026-10-13', [f.state.payables!.bills[0]]);
    expect(ambig.blockers.some(b => b.includes('缺少出运分支关联'))).toBe(true);
    // 补齐 sourcePurchaseId 与 shipment.productionId 后按分支精准归集：s1 仅对应 po1(200/200=100%)
    const curS1 = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
    const curS2 = f.state.fulfillment.shipments.find(s => s.id === 'shp-p1-2')!;
    f.state.productions.push(
      { id: 'br-po1', sourcePurchaseId: po1.id, code: 'BR-1', orderId: po1.orderId, lineId: po1.lineId, order: f.order.code, name: 'x', factory: 'F', qty: 200, due: '2026-10-10', pct: 100, img: '', col: 'done' },
      { id: 'br-po2', sourcePurchaseId: po2.id, code: 'BR-2', orderId: po2.orderId, lineId: po2.lineId, order: f.order.code, name: 'x', factory: 'F', qty: 300, due: '2026-10-10', pct: 100, img: '', col: 'done' },
    );
    curS1.lines[0].productionId = 'br-po1';
    curS2.lines[0].productionId = 'br-po2';
    const okPlan = rebatePlan(f.state, f.customs, '2026-10-13', [f.state.payables!.bills[0]]);
    expect(okPlan.blockers).toEqual([]);
    expect(okPlan.rebate).toBe(1300000);
  });

  it('Wave 64-Fix-C: 未最终结算采购缺少 quantity 时抛 DATA_INVALID 而非静默按 0 计', () => {
    const f = setup();
    const po = f.state.fulfillment.purchases.find(p => p.id === 'po-017')!;
    delete (po as any).quantity;
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });
    expect(() => rebatePlan(f.state, f.customs, '2026-10-13', [f.state.payables!.bills[0]])).toThrow('采购数量缺失或无效');
  });
});

describe('Wave 69-Fix-C (P1-7): 退税核准 SoD、到账早于申报日拦截、冲回权限与行金额校验', () => {
  it('记录申报人 actorId，禁止本人或缺少身份核准，允许异人核准', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
    const id = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-SOD' } }).id;
    expect(readRebate(f.state).claims.find(c => c.id === id)!.actorId).toBe('demo-finance');
    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 13000, ref: 'SELF' } })).toThrow(/不能核准本人/);
    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 13000, ref: 'NOID' } }, { actorId: undefined })).toThrow(/不能核准本人/);
    f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 13000, ref: 'OK' } }, f.approveCtx);
    expect(readRebate(f.state).claims.find(c => c.id === id)!.state).toBe('approved');
  });

  it('拒绝早于申报日（即使不早于出口日）的退税到账流水', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
    const id = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-DATE' } }).id;
    f.state.receipts.push({ id: 'r-between', code: 'BR-MID', date: '2026-10-14', payer: '国家金库', amount: 13000, remaining: 13000, currency: 'CNY', ref: '早于申报日', state: 'unmatched' });
    expect(() => f.run({ type: 'rebate.claim.receive', payload: { id, receiptId: 'r-between', amount: 13000 } })).toThrow(/不能早于申报日期/);
  });

  it('rebate.claim.reverseReceipt 保留脱敏契约，不重复纳入 REBATE_TAX_BASE_COMMANDS', () => {
    expect(REBATE_TAX_BASE_COMMANDS).not.toContain('rebate.claim.reverseReceipt');
    expect(exportRebateExtraPermissions({ type: 'rebate.claim.reverseReceipt' })).toEqual([]);
  });

  it('专票行金额非有限或负值时抛 DATA_INVALID 而非回退权重 1', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '文库' } });
    const bill = f.state.payables!.bills[0];
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -100, undefined as unknown as number]) {
      bill.lines[0].amount = bad;
      expect(() => rebatePlan(f.state, f.customs, '2026-10-13', [bill])).toThrowError(expect.objectContaining({ code: 'DATA_INVALID' }));
    }
  });

  it('rebateFor 使用 BigInt half-up 定点运算，避免浮点半值与大金额精度漂移', () => {
    // 50 分 * 1% = 0.5 分 -> half-up = 1 分
    expect(rebateFor(50, '1')).toBe(1);
    // 1005 分 * 10% = 100.5 分 -> half-up = 101 分
    expect(rebateFor(1005, '10')).toBe(101);
    // 10004 分 * 13% = 1300.52 分 -> 1301 分
    expect(rebateFor(10004, '13')).toBe(1301);
    // 接近安全整数的大额计税基数（9e13 分）× 13% 不丢失低位精度
    expect(rebateFor(90_000_000_000_001, '13')).toBe(11_700_000_000_000);
    // 超出安全整数范围抛 DATA_INVALID
    expect(() => rebateFor(Number.MAX_SAFE_INTEGER, '200')).toThrowError(expect.objectContaining({ code: 'DATA_INVALID' }));
  });

  it('splitByWeight 正确处理小数权重、零权重、极大权重、总和守恒与负 total 防护', () => {
    const frac = splitByWeight(100, [0.1, 0.2, 0.3]);
    expect(frac.reduce((a, b) => a + b, 0)).toBe(100);
    expect(splitByWeight(100, [0, 0, 0])).toEqual([0, 0, 0]);
    expect(splitByWeight(100, [1, 0, 1])).toEqual([50, 0, 50]);
    expect(() => splitByWeight(-10, [1, 1])).toThrowError(expect.objectContaining({ code: 'DATA_INVALID' }));
    expect(() => splitByWeight(100, [1e300, 0.5])).toThrowError(expect.objectContaining({ code: 'DATA_INVALID' }));
    expect(() => splitByWeight(100, [Number.MAX_VALUE, 1])).toThrowError(expect.objectContaining({ code: 'DATA_INVALID' }));
  });

  it('orderRebateBreakdown 多单精确分数累加 half-up 且对负值/零分母安全跳过不崩页', () => {
    const f = setup();
    // 构造负 expected 与负 bill.amount 的异常数据，确认不抛错直接返回 0
    f.state.exportRebate!.claims.push({
      id: 'bad-neg',
      code: 'RB-BAD',
      customsId: f.customs.id,
      orderIds: [f.order.id],
      lines: [{ billId: 'b1', hsCode: f.customs.hsCode, taxable: 100, rebate: 10, rate: '10', inputTaxCap: 13 }],
      expected: -10,
      filedAt: '2026-10-16',
      batchRef: 'NEG',
      fileIds: [],
      receipts: [],
      state: 'filed',
    } as any);
    expect(orderRebateBreakdown(f.state, f.order.id)).toEqual({ expected: 0, approved: 0, received: 0, effective: 0 });
    f.state.exportRebate!.claims = [
      {
        id: 'bad-bill-neg',
        code: 'RB-BAD-BILL',
        customsId: f.customs.id,
        orderIds: [f.order.id],
        lines: [{ billId: 'b1', hsCode: f.customs.hsCode, taxable: 100, rebate: 10, rate: '10', inputTaxCap: 13 }],
        expected: 10,
        filedAt: '2026-10-16',
        batchRef: 'NEG-BILL',
        fileIds: [],
        receipts: [],
        state: 'filed',
      } as any,
    ];
    f.state.payables!.bills[0].amount = -50;
    expect(orderRebateBreakdown(f.state, f.order.id)).toEqual({ expected: 0, approved: 0, received: 0, effective: 0 });
    f.state.payables!.bills[0].amount = 113000;
    f.state.exportRebate!.claims = [];

    // 两张申报各贡献 0.005 元（0.5 分），精确分数相加 = 1 分（0.01 元）
    const p1 = { ...f.state.fulfillment.purchases[0], id: 'p-frac-1', orderId: f.order.id };
    const p2 = { ...f.state.fulfillment.purchases[0], id: 'p-frac-2', orderId: 'other-order' };
    f.state.fulfillment.purchases.push(p1, p2);
    f.state.payables!.bills.push({
      ...f.state.payables!.bills[0],
      id: 'bill-frac',
      amount: 2,
      lines: [
        { purchaseId: p1.id, purchaseCode: p1.code, kind: 'finished', amount: 1 },
        { purchaseId: p2.id, purchaseCode: p2.code, kind: 'finished', amount: 1 },
      ],
    });
    for (const id of ['cl-frac-1', 'cl-frac-2']) {
      f.state.exportRebate!.claims.push({
        id,
        code: id,
        customsId: f.customs.id,
        orderIds: [f.order.id, 'other-order'],
        lines: [{ billId: 'bill-frac', hsCode: f.customs.hsCode, taxable: 0.08, rebate: 0.01, rate: '13', inputTaxCap: 0.01 }],
        expected: 0.01,
        filedAt: '2026-10-16',
        batchRef: id,
        fileIds: [],
        receipts: [],
        state: 'filed',
      } as any);
    }
    expect(orderRebateBreakdown(f.state, f.order.id).expected).toBe(0.01);
  });
});

describe('Wave 97 Track D: rebate.claim.receive 防泄露客户归属总额 & rebate.claim.approve 缺 actorId fail-closed', () => {
  it('rebate.claim.receive 使用非客户可用上限前置拦截，不穿透泄露客户归属总额 reserved', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
    const id = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-NONCUST' } }).id;
    f.state.receipts.push({ id: 'r-mixed', code: 'BR-MIX', date: '2026-10-16', payer: '混合到账方', amount: 15000, remaining: 15000, currency: 'CNY', ref: 'MIX', state: 'unmatched' });
    f.state.orderFunding = {
      assignments: [{
        id: 'af-cust',
        receiptId: 'r-mixed',
        customerId: f.state.customers[0].id,
        orderId: null,
        amount: 8765.43,
        currency: 'CNY',
        note: '客户预收',
        state: 'active',
        createdAt: '2026-10-16T01:00:00Z',
        updatedAt: '2026-10-16T01:00:00Z',
        actor: '财务',
        history: [],
      }],
    };
    let message = '';
    try {
      f.run({ type: 'rebate.claim.receive', payload: { id, receiptId: 'r-mixed', amount: 7000 } });
    } catch (err: any) {
      message = String(err.message);
    }
    expect(message).toContain('可用余额不足，或已归属客户款项');
    expect(message).not.toContain('8,765.43');
    expect(message).not.toContain('8765.43');
    expect(message).not.toContain('15,765.43');
    expect(message).not.toContain('15765.43');
    // 在非客户可用上限内（15000 - 8765.43 = 6234.57）允许勾稽
    f.run({ type: 'rebate.claim.receive', payload: { id, receiptId: 'r-mixed', amount: 6234.57 } });
    expect(readRebate(f.state).claims.find(c => c.id === id)!.receipts).toHaveLength(1);
  });

  it('rebate.claim.approve 在申报缺少 actorId 时 fail-closed 拒绝核准', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
    const id = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-NOACTOR' } }).id;
    const claim = f.state.exportRebate!.claims.find(c => c.id === id)!;
    delete claim.actorId;
    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 13000, ref: 'CHK-1' } }, f.approveCtx)).toThrow(/缺少经办人记录/);
    claim.actorId = '';
    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 13000, ref: 'CHK-2' } }, f.approveCtx)).toThrow(/缺少经办人记录/);
    claim.actorId = '   ';
    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 13000, ref: 'CHK-3' } }, f.approveCtx)).toThrow(/缺少经办人记录/);
    claim.actorId = 'fin1';
    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 13000, ref: 'CHK-4' } }, { actorId: '   ' })).toThrow(/缺少核准人身份记录/);
    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 13000, ref: 'CHK-5' } }, { actorId: ' fin1 ' })).toThrow(/不能核准本人/);
  });

  it('rebate.claim.file 写入时规范化去除 actorId 首尾空白，纯空白不落盘', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
    const idTrim = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-TRIM' } }, { actorId: ' fin-trim ' }).id;
    expect(readRebate(f.state).claims.find(c => c.id === idTrim)!.actorId).toBe('fin-trim');
    expect(() => f.run({ type: 'rebate.claim.approve', payload: { id: idTrim, date: '2026-10-16', amount: 13000, ref: 'CHK-TRIM' } }, { actorId: 'fin-trim' })).toThrow(/不能核准本人/);
  });

  it('applyExportRebateCommand 直接入口拒绝 undefined/null/数组/字符串及非法 type/payload 且零状态变更', () => {
    const c: MistContext = { id: () => 'rb-guard', now: '2026-10-17T04:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
    const state = createMistState(c, 'empty');
    delete (state as any).exportRebate;
    const before = structuredClone(state);
    const badInputs: unknown[] = [
      undefined,
      null,
      [],
      'bad',
      { type: 123, payload: {} },
      { type: 'rebate.rate.save', payload: undefined },
      { type: 'rebate.rate.save', payload: null },
      { type: 'rebate.rate.save', payload: [] },
      { type: 'rebate.rate.save', payload: 'bad' },
    ];
    for (const input of badInputs) {
      let caught: unknown;
      try {
        applyExportRebateCommand(state, input as any, c);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(MistCommandError);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as MistCommandError).code).toBe('VALIDATION');
      expect((caught as MistCommandError).message).toBe('操作格式无效');
      expect(state).toEqual(before);
      expect('exportRebate' in state).toBe(false);
    }
  });

  it('rebate.claim.reverseReceipt 直调按剩余占用重算流水 remaining 与 state（无 partial 枚举）', () => {
    const c: MistContext = { id: (() => { let n = 0; return () => `rb-rev-${++n}`; })(), now: '2026-10-17T04:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
    const mkBase = (receiptAmount: number, suggest?: string) => {
      const f = setup();
      const receipt = f.state.receipts.find(r => r.id === 'r-tax')!;
      receipt.amount = receiptAmount;
      receipt.remaining = 0;
      receipt.state = 'matched';
      if (suggest) receipt.suggest = suggest;
      f.state.exportRebate = {
        rates: [],
        claims: [
          {
            id: 'cl-rev-1', code: 'RB-1', customsId: 'c1', customsCode: 'CU-1', declarationNo: 'D1', shipmentId: 's1', shipmentCode: 'SH-1',
            orderIds: [], hsCode: '620331', exportDate: '2026-10-10', rateId: 'rt-1', rate: '13',
            lines: [], taxable: 10000, expected: 1300, filedAt: '2026-10-12', batchRef: 'B1', fileIds: [], note: '', state: 'received',
            receipts: [{ id: 'ent-1', receiptId: 'r-tax', receiptCode: receipt.code, amount: 500, date: '2026-10-15', at: c.now, actor: c.actorName }],
            createdAt: c.now, actor: c.actorName,
          },
        ],
      };
      return f;
    };

    // 1) 无任何其他占用 -> remaining 恢复全额，state 落为 unmatched
    const free = mkBase(500);
    applyExportRebateCommand(free.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '冲回测试' } }, c);
    expect(free.state.receipts.find(r => r.id === 'r-tax')).toMatchObject({ remaining: 500, state: 'unmatched' });

    // 2) 流水仍被另一笔退税/客户核销/追偿完全占满 -> remaining=0，state 保持 matched（绝不盲设 unmatched）
    const full = mkBase(1500);
    full.state.allocations.push({ id: 'al-1', receiptId: 'r-tax', invoiceId: 'inv-1', amount: 400, currency: 'CNY', createdAt: c.now, actor: c.actorName });
    full.state.exportRebate!.claims.push({
      ...full.state.exportRebate!.claims[0],
      id: 'cl-rev-2', code: 'RB-2',
      receipts: [{ id: 'ent-2', receiptId: 'r-tax', receiptCode: 'R-TAX', amount: 300, date: '2026-10-15', at: c.now, actor: c.actorName }],
    });
    (full.state as any).platform = {
      claims: [{
        id: 'pc-1', code: 'CLM-1', state: 'Open',
        coordination: {
          recoveries: [{
            id: 'rec-1', supplierId: 'sup-1', supplierName: '工厂', currency: 'CNY', state: 'Agreed', events: [],
            settlements: [{ id: 'rs-1', kind: 'receipt', receiptId: 'r-tax', receiptCode: 'R-TAX', amount: 300, currency: 'CNY', date: '2026-10-15', reference: 'TAX', at: c.now, by: '财务', byId: 'fin' }],
          }],
        },
      }],
    };
    applyExportRebateCommand(full.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '部分冲回' } }, c);
    // 冲回 500 后仍占用 400(核销)+300(另一退税)+300(追偿)=1000，剩余 500 -> remaining=500，state=unmatched
    expect(full.state.receipts.find(r => r.id === 'r-tax')).toMatchObject({ remaining: 500, state: 'unmatched' });

    // 若总额恰好为 1000（其他三项占用合计 1000，或冲回后仍满额）则保持 matched
    const fullTight = mkBase(1000);
    fullTight.state.allocations.push({ id: 'al-2', receiptId: 'r-tax', invoiceId: 'inv-1', amount: 400, currency: 'CNY', createdAt: c.now, actor: c.actorName });
    fullTight.state.exportRebate!.claims.push({
      ...fullTight.state.exportRebate!.claims[0],
      id: 'cl-rev-3', code: 'RB-3',
      receipts: [{ id: 'ent-3', receiptId: 'r-tax', receiptCode: 'R-TAX', amount: 300, date: '2026-10-15', at: c.now, actor: c.actorName }],
    });
    (fullTight.state as any).platform = {
      claims: [{
        id: 'pc-2', code: 'CLM-2', state: 'Open',
        coordination: {
          recoveries: [{
            id: 'rec-2', supplierId: 'sup-1', supplierName: '工厂', currency: 'CNY', state: 'Agreed', events: [],
            settlements: [{ id: 'rs-2', kind: 'receipt', receiptId: 'r-tax', receiptCode: 'R-TAX', amount: 300, currency: 'CNY', date: '2026-10-15', reference: 'TAX', at: c.now, by: '财务', byId: 'fin' }],
          }],
        },
      }],
    };
    applyExportRebateCommand(fullTight.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '仍有满额其他占用' } }, c);
    expect(fullTight.state.receipts.find(r => r.id === 'r-tax')).toMatchObject({ remaining: 0, state: 'matched' });

    // 3) 存在 suggest 且 remaining > 0 -> 恢复为 suggested
    const suggested = mkBase(800, 'inv-suggest');
    applyExportRebateCommand(suggested.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '恢复推荐' } }, c);
    expect(suggested.state.receipts.find(r => r.id === 'r-tax')).toMatchObject({ remaining: 800, state: 'suggested' });

    // 4) 同流水已 reversed 的 sibling 不重复计入
    const withRevSibling = mkBase(500);
    withRevSibling.state.exportRebate!.claims[0].receipts.push({
      id: 'ent-rev-sib', receiptId: 'r-tax', receiptCode: 'R-TAX', amount: 400, date: '2026-10-15', at: c.now, actor: c.actorName,
      reversed: { at: c.now, actor: c.actorName, reason: '早先已冲回' },
    });
    applyExportRebateCommand(withRevSibling.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '排除已冲回兄弟项' } }, c);
    expect(withRevSibling.state.receipts.find(r => r.id === 'r-tax')).toMatchObject({ remaining: 500, state: 'unmatched' });

    // 5) 脏数据 remainingMinor < 0（其他占用总额超过流水金额）钳位到 0 / matched
    const overUsed = mkBase(500);
    overUsed.state.allocations.push({ id: 'al-over', receiptId: 'r-tax', invoiceId: 'inv-1', amount: 700, currency: 'CNY', createdAt: c.now, actor: c.actorName });
    applyExportRebateCommand(overUsed.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '超额占用钳位' } }, c);
    expect(overUsed.state.receipts.find(r => r.id === 'r-tax')).toMatchObject({ remaining: 0, state: 'matched' });

    // 6) receipt.amount 非法时直调 applyExportRebateCommand 抛错且不污染 entry.reversed / claim.settled / claim.state
    const badReceipt = mkBase(500);
    badReceipt.state.exportRebate!.claims[0].settled = { at: c.now, actor: c.actorName, reason: '结清标记' };
    badReceipt.state.receipts.find(r => r.id === 'r-tax')!.amount = Number.NaN;
    const beforeBad = structuredClone(badReceipt.state);
    expect(() => applyExportRebateCommand(badReceipt.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '异常金额拦截' } }, c)).toThrow(MistCommandError);
    expect(badReceipt.state.exportRebate!.claims[0].receipts[0].reversed).toBeUndefined();
    expect(badReceipt.state.exportRebate!.claims[0].settled).toEqual(beforeBad.exportRebate!.claims[0].settled);
    expect(badReceipt.state.exportRebate!.claims[0].state).toBe('received');

    // 7) safeSumMinor 汇总超过 MAX_SAFE_INTEGER 抛 DATA_INVALID 且不污染 entry.reversed
    const overflow = mkBase(500);
    overflow.state.allocations = Array.from({ length: 91 }, (_, i) => ({
      id: `al-ov-${i}`, receiptId: 'r-tax', invoiceId: 'inv-1', amount: 999999999999, currency: 'CNY', createdAt: c.now, actor: c.actorName,
    }));
    let overflowErr: unknown;
    try {
      applyExportRebateCommand(overflow.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '安全整数溢出' } }, c);
    } catch (err) {
      overflowErr = err;
    }
    expect(overflowErr).toBeInstanceOf(MistCommandError);
    expect((overflowErr as MistCommandError).code).toBe('DATA_INVALID');
    expect(overflow.state.exportRebate!.claims[0].receipts[0].reversed).toBeUndefined();
    expect(overflow.state.exportRebate!.claims[0].state).toBe('received');

    // 8) 即使无关联流水，剩余有效 receipts 或 basis 含脏数据时也必须在改写 entry.reversed / claim.settled 前拦截
    const badSibling = mkBase(500);
    badSibling.state.receipts = [];
    badSibling.state.exportRebate!.claims[0].settled = { at: c.now, actor: c.actorName, reason: '结清标记' };
    badSibling.state.exportRebate!.claims[0].receipts.push({
      id: 'ent-bad', receiptId: 'r-missing', receiptCode: 'BR-BAD', amount: Number.NaN, date: '2026-10-16', at: c.now, actor: c.actorName,
    });
    const beforeSibling = structuredClone(badSibling.state.exportRebate!.claims[0]);
    expect(() => applyExportRebateCommand(badSibling.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '脏兄弟拦截' } }, c)).toThrow(MistCommandError);
    expect(badSibling.state.exportRebate!.claims[0].receipts[0].reversed).toBeUndefined();
    expect(badSibling.state.exportRebate!.claims[0].settled).toEqual(beforeSibling.settled);
    expect(badSibling.state.exportRebate!.claims[0].state).toBe('received');

    const badBasis = mkBase(500);
    badBasis.state.receipts = [];
    badBasis.state.exportRebate!.claims[0].settled = { at: c.now, actor: c.actorName, reason: '结清标记' };
    badBasis.state.exportRebate!.claims[0].expected = Number.NaN;
    expect(() => applyExportRebateCommand(badBasis.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '脏基准拦截' } }, c)).toThrow(MistCommandError);
    expect(badBasis.state.exportRebate!.claims[0].receipts[0].reversed).toBeUndefined();
    expect(badBasis.state.exportRebate!.claims[0].settled).toBeDefined();
    expect(badBasis.state.exportRebate!.claims[0].state).toBe('received');

    // 9) [W125 SHOULD_FIX-2] 脏 withdrawn 申报冲回到账时保持 withdrawn 终态，绝不静默复活
    const withdrawnDirty = mkBase(500);
    withdrawnDirty.state.receipts = [];
    withdrawnDirty.state.exportRebate!.claims[0].state = 'withdrawn';
    applyExportRebateCommand(withdrawnDirty.state, { type: 'rebate.claim.reverseReceipt', payload: { id: 'cl-rev-1', entryId: 'ent-1', reason: '终态保持' } }, c);
    expect(withdrawnDirty.state.exportRebate!.claims[0].receipts[0].reversed).toBeDefined();
    expect(withdrawnDirty.state.exportRebate!.claims[0].state).toBe('withdrawn');
  });

  it('uses BigInt safe summation in rebateClaimTotals and rebateReceiptUsedMinor', () => {
    const hugeReceipts = Array.from({ length: 91 }, (_, i) => ({
      id: `re-${i}`,
      receiptId: 'r-tax',
      receiptCode: 'R-TAX',
      amount: 999999999999,
      date: '2026-10-15',
      at: '2026-10-15T00:00:00.000Z',
      actor: '财务',
    }));

    const normalClaim = {
      id: 'cl-ok', code: 'RB-1', customsId: 'cu-1', customsCode: 'CU-1', declarationNo: 'D1',
      shipmentId: 'sh-1', shipmentCode: 'SH-1', orderIds: ['o-1'], hsCode: '6109', exportDate: '2026-10-01',
      rateId: 'rt-1', rate: '13', lines: [], taxable: 1000, expected: 130,
      filedAt: '2026-10-02', batchRef: 'B1', fileIds: [], note: '', state: 'approved' as const,
      approved: { date: '2026-10-05', amount: 120, ref: 'R1', reason: '调减', at: '2026-10-05T00:00:00.000Z', actor: '财务' },
      receipts: [
        { ...hugeReceipts[0], amount: 50.25 },
        { ...hugeReceipts[1], amount: 30.75 },
        { ...hugeReceipts[2], amount: 99, reversed: { at: '2026-10-16T00:00:00.000Z', actor: '财务', reason: '冲回' } },
      ],
      createdAt: '2026-10-02T00:00:00.000Z', actor: '财务',
    };
    expect(rebateClaimTotals(normalClaim)).toEqual({ basis: 120, received: 81, open: 39, difference: -49 });
    expect(rebateReceiptUsedMinor({ exportRebate: { rates: [], claims: [normalClaim] } }, 'r-tax')).toBe(8100);

    const overflowClaim = { ...normalClaim, receipts: hugeReceipts };
    let totalsErr: unknown;
    try { rebateClaimTotals(overflowClaim); } catch (err) { totalsErr = err; }
    expect(totalsErr).toBeInstanceOf(MistCommandError);
    expect((totalsErr as MistCommandError).code).toBe('DATA_INVALID');

    let usedErr: unknown;
    try { rebateReceiptUsedMinor({ exportRebate: { rates: [], claims: [overflowClaim] } }, 'r-tax'); } catch (err) { usedErr = err; }
    expect(usedErr).toBeInstanceOf(MistCommandError);
    expect((usedErr as MistCommandError).code).toBe('DATA_INVALID');
  });
});

describe('Wave 154 Backend Pack B: P0/P1/P2 退税精度、退货分摊与权限收口', () => {
  it('P0-4: 跳过无退税率行不虚占 inputTaxCap；超剩额时 taxable 与 inputTaxShare 按同一比例同步收敛', () => {
    const f = setup();
    const orderA = f.order;
    const orderB = f.state.orders.find(o => o.id !== orderA.id)!;
    const lineA = f.state.orderLines.find(l => l.orderId === orderA.id)!;
    const lineB = f.state.orderLines.find(l => l.orderId === orderB.id)!;
    const poA = f.state.fulfillment.purchases.find(p => p.id === 'po-017')!;
    const poB = { ...poA, id: 'po-b-norate', code: 'PC-B', orderId: orderB.id, lineId: lineB.id, quantity: 500 };
    f.state.fulfillment.purchases.push(poB);
    const shp = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
    shp.lines.push({ lineId: lineB.id, orderId: orderB.id, quantity: 500, factoryConfirmedAt: '2026-10-10' });
    f.customs.items = [
      { no: 1, hsCode: '6203.3100', lineKeys: [`${lineA.id}:a`] },
      { no: 2, hsCode: '9999.9900', lineKeys: [`${lineB.id}:b`] },
    ] as any;
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });
    const bill = f.state.payables!.bills.find(b => b.id === 'b1')!;
    bill.amount = 113000;
    bill.taxAmount = 13000;
    bill.lines = [
      { purchaseId: poA.id, purchaseCode: poA.code, kind: 'finished', amount: 56500 },
      { purchaseId: poB.id, purchaseCode: poB.code, kind: 'finished', amount: 56500 },
    ];
    // 1) 无退税率的商品项 2 被跳过时，inputTaxCap 只能计入已入列商品项 1（6500 元 = 650000 分），绝不虚占 1300000 分
    const noRatePlan = rebatePlan(f.state, f.customs, '2026-10-13', [bill]);
    expect(noRatePlan.blockers.some(b => b.includes('9999.9900'))).toBe(true);
    expect(noRatePlan.bills[0].parts).toHaveLength(1);
    expect(noRatePlan.bills[0].inputTaxCap).toBe(650000);
    expect(noRatePlan.bills[0].taxable).toBe(5000000);

    // 2) 当其他有效申报已占用部分 taxable（仅剩 30000 元）但 remainingInputTax 仍高于 rawPartsInputTax 时，
    //    taxable 与 inputTaxShare/inputTaxCap 按同一比例 (30000/50000 = 60%) 同步收敛
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '9999.99', rate: '9', effectiveFrom: '2020-01-01', basis: '补充' } });
    f.state.exportRebate!.claims.push({
      id: 'cl-other', code: 'RB-OTHER', customsId: 'cus-other', customsCode: 'DEC-O', declarationNo: 'D-O',
      shipmentId: 'shp-other', shipmentCode: 'SHP-O', orderIds: [], hsCode: '6203.31', exportDate: '2026-10-12',
      rateId: 'rt-o', rate: '13', lines: [], billAllocations: [{ billId: bill.id, billCode: bill.code, invoiceNo: bill.invoiceNo, taxable: 70000, inputTaxCap: 1000, rebate: 1000 }],
      taxable: 70000, expected: 1000, filedAt: '2026-10-12', batchRef: 'O', fileIds: [], note: '', state: 'filed', receipts: [], createdAt: '2026-10-12T00:00:00Z', actor: '财务', actorId: 'fin-o',
    });
    // 剩余 taxable = 30000，剩余 inputTax = 12000，本票 rawPartsTaxable = 100000，rawPartsInputTax = 13000
    // 更紧的比例是 30000/100000 = 0.3 -> inputTaxCap 应同比例收敛为 13000 * 0.3 = 3900 元（390000 分）
    const cappedTaxPlan = rebatePlan(f.state, f.customs, '2026-10-13', [bill]);
    expect(cappedTaxPlan.bills[0].taxable).toBe(3000000);
    expect(cappedTaxPlan.bills[0].inputTaxCap).toBe(390000);
    expect(cappedTaxPlan.bills[0].parts.map(p => p.inputTaxShare)).toEqual([195000 / 100, 195000 / 100]);

    // 3) 反向：remainingInputTax 更紧（仅剩 2600 元，20%）而 remainingTaxable 仍宽裕（80000 元）
    f.state.exportRebate!.claims[0].billAllocations = [{ billId: bill.id, billCode: bill.code, invoiceNo: bill.invoiceNo, taxable: 20000, inputTaxCap: 10400, rebate: 2600 }];
    const cappedInpPlan = rebatePlan(f.state, f.customs, '2026-10-13', [bill]);
    expect(cappedInpPlan.bills[0].inputTaxCap).toBe(260000);
    expect(cappedInpPlan.bills[0].taxable).toBe(2000000);
    expect(cappedInpPlan.bills[0].parts.map(p => p.taxable)).toEqual([10000, 10000]);
  });

  it('P0-5: 多工厂同票合批出运发生售后实物退货时按分支数量权重分摊，不双重扣减；缺 lineId 退货不重复计入各行', async () => {
    const { netShipmentLineQty, shipmentPhysicalReturnQty } = await import('./mistExportRebate');
    const f = setup();
    const po1 = f.state.fulfillment.purchases.find(p => p.id === 'po-017')!;
    po1.quantity = 200;
    const po2 = { ...po1, id: 'po-017-b', code: 'PC-017-B', quantity: 300 };
    f.state.fulfillment.purchases.push(po2);
    f.state.productions.push(
      { id: 'br-a', sourcePurchaseId: po1.id, code: 'BR-A', orderId: po1.orderId, lineId: po1.lineId, order: f.order.code, name: 'x', factory: 'F1', qty: 200, due: '2026-10-10', pct: 100, img: '', col: 'done' },
      { id: 'br-b', sourcePurchaseId: po2.id, code: 'BR-B', orderId: po2.orderId, lineId: po2.lineId, order: f.order.code, name: 'x', factory: 'F2', qty: 300, due: '2026-10-10', pct: 100, img: '', col: 'done' },
    );
    const shp = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
    f.state.fulfillment.shipments = [shp];
    shp.lines = [
      { lineId: po1.lineId, orderId: po1.orderId, productionId: 'br-a', quantity: 200, factoryConfirmedAt: '2026-10-10' },
      { lineId: po2.lineId, orderId: po2.orderId, productionId: 'br-b', quantity: 300, factoryConfirmedAt: '2026-10-10' },
    ];
    f.state.platform.claims.push({
      id: 'cl-mf', code: 'CLM-MF', orderId: f.order.id, invoiceId: 'i1', problem: '退货', fileIds: [], state: 'Processing', createdAt: '2026-10-15T00:00:00Z',
      dispositions: [{ id: 'd-mf', kind: 'ReturnRefund', amount: 1000, quantity: 100, unit: '件', returnDisposition: 'Scrap', basis: '退货', fileIds: [], state: 'Executed', goodsId: 'g-mf' }],
    } as any);
    f.state.platform.claimGoods.push({
      id: 'g-mf', claimId: 'cl-mf', dispositionId: 'd-mf', orderId: f.order.id, quantity: 100, unit: '件', destination: 'Scrap', state: 'Received', receivedQuantity: 100, events: [],
      source: { shipmentId: shp.id, lineId: po1.lineId, quantity: 100 },
    } as any);
    // 按 200:300 权重分摊 100 件退货 -> A 扣 40 得 160，B 扣 60 得 240，合计 400（而非双重扣减成 300）
    expect(netShipmentLineQty(f.state, shp, po1.lineId, new Set(['br-a']))).toBe(160);
    expect(netShipmentLineQty(f.state, shp, po1.lineId, new Set(['br-b']))).toBe(240);
    expect(netShipmentLineQty(f.state, shp, po1.lineId)).toBe(400);

    // 缺失 lineId 的退货记录：整票查询仍标记 unattributed 并计入数量以阻断申报，但按 lineId 查询不重复计入各 lineId
    f.state.platform.claimGoods.push({
      id: 'g-noline', claimId: 'cl-mf', dispositionId: 'd-mf', orderId: f.order.id, quantity: 25, unit: '件', destination: 'Scrap', state: 'Received', receivedQuantity: 25, events: [],
      source: { shipmentId: shp.id, lineId: '', quantity: 25 },
    } as any);
    expect(shipmentPhysicalReturnQty(f.state, shp.id)).toEqual({ returned: 125, unattributed: true });
    expect(shipmentPhysicalReturnQty(f.state, shp.id, po1.lineId)).toEqual({ returned: 100, unattributed: true });
  });

  it('P1-11: approved 申报撤回要求 tax:approve；approve 落盘 actorId；rate.save/rate.void/reverseReceipt 拒绝缺 actorId', () => {
    const f = setup();
    expect(() => f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } }, { actorId: undefined })).toThrow(/需要真实账号/);
    const rateId = f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } }).id;
    expect(() => f.run({ type: 'rebate.rate.void', payload: { id: rateId, reason: '测试' } }, { actorId: '   ' })).toThrow(/需要真实账号/);

    const claimId = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b2'], filedAt: '2026-10-16', batchRef: 'SB-P1-11' } }).id;
    f.run({ type: 'rebate.claim.approve', payload: { id: claimId, date: '2026-10-16', amount: 6500, ref: 'AP-1' } }, f.approveCtx);
    expect(readRebate(f.state).claims.find(c => c.id === claimId)!.approved?.actorId).toBe('demo-tax-approver');

    // 无 tax:approve 不得撤回已核准申报（fail-closed）
    expect(() => f.run({ type: 'rebate.claim.withdraw', payload: { id: claimId, reason: '尝试越权撤回' } }, { can: scope => scope === 'tax:write' })).toThrow(/tax:approve/);
    expect(() => f.run({ type: 'rebate.claim.withdraw', payload: { id: claimId, reason: '缺回调也阻断' } }, { can: undefined })).toThrow(/tax:approve/);

    const entryId = f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-tax', amount: 6500 } }).id;
    expect(() => f.run({ type: 'rebate.claim.reverseReceipt', payload: { id: claimId, entryId, reason: '冲回' } }, { actorId: '' })).toThrow(/需要真实账号/);
    f.run({ type: 'rebate.claim.reverseReceipt', payload: { id: claimId, entryId, reason: '冲回' } });

    // 持 tax:approve 允许撤回已核准且未到账的申报
    f.run({ type: 'rebate.claim.withdraw', payload: { id: claimId, reason: '主管撤回' } }, { can: scope => scope === 'tax:approve' });
    expect(readRebate(f.state).claims.find(c => c.id === claimId)!.state).toBe('withdrawn');
  });

  it('P1-12 & P2-15: filed 禁止 settle:true 手工结清；receipt.date 按上海业务日解析且禁未来日；直调 receive 同步更新流水余额与状态', () => {
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });
    const claimId = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b2'], filedAt: '2026-10-16', batchRef: 'SB-P1-12' } }).id;

    // filed 禁止 settle: true
    expect(() => f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-tax', amount: 6000, settle: true, reason: '未核准先少收结清' } })).toThrow(/尚未核准/);

    // 未来日 / 非法日期拒绝
    f.state.receipts.push({ id: 'r-future', code: 'BR-FUT', date: '2026-10-18', payer: '国家金库', amount: 6500, remaining: 6500, currency: 'CNY', ref: '未来', state: 'unmatched' });
    f.state.receipts.push({ id: 'r-bad', code: 'BR-BAD', date: '2026-02-31', payer: '国家金库', amount: 6500, remaining: 6500, currency: 'CNY', ref: '非法', state: 'unmatched' });
    // UTC 2026-10-15T20:00:00Z = 上海 2026-10-16 04:00（合法，不得误切 UTC 10-15 报早于申报日！）
    f.state.receipts.push({ id: 'r-utc-edge', code: 'BR-UTC', date: '2026-10-15T20:00:00Z', payer: '国家金库', amount: 6500, remaining: 6500, currency: 'CNY', ref: '跨日边界', state: 'unmatched' });
    expect(() => f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-future', amount: 6500 } })).toThrow(/不能在未来/);
    expect(() => f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-bad', amount: 6500 } })).toThrow(/日期格式无效/);

    // 直接调用 applyExportRebateCommand 时也必须同步更新 receipt.remaining 与 receipt.state
    const directCtx: MistContext = { id: () => 'direct-recv-1', now: '2026-10-17T04:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
    applyExportRebateCommand(f.state, { type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-utc-edge', amount: 6500 } }, directCtx);
    expect(f.state.receipts.find(r => r.id === 'r-utc-edge')).toMatchObject({ remaining: 0, state: 'matched' });
    expect(readRebate(f.state).claims.find(c => c.id === claimId)!.receipts[0].date).toBe('2026-10-16');
  });

  it('P1-13: 非本票出运的 billId 错误消息泛化，不回显他单 invoiceNo 或状态明细', () => {
    const f = setup();
    const otherOrder = f.state.orders.find(o => o.id !== f.order.id)!;
    const otherLine = f.state.orderLines.find(l => l.orderId === otherOrder.id)!;
    const poOther = { ...f.state.fulfillment.purchases[0], id: 'po-secret', code: 'PC-SEC', orderId: otherOrder.id, lineId: otherLine.id, quantity: 100 };
    f.state.fulfillment.purchases.push(poOther);
    f.state.payables!.bills.push({
      invoiceType: 'vat-general', id: 'b-foreign', code: 'AP-FOR', supplierId: poOther.supplierId, supplier: poOther.supplier,
      invoiceNo: 'SECRET-INV-8899', invoiceDate: '2026-10-10', currency: 'USD', amount: 1000, taxAmount: 0, taxRate: '0%',
      lines: [{ purchaseId: poOther.id, purchaseCode: poOther.code, kind: 'finished', amount: 1000 }],
      terms: [], due: '2026-11-10', dueBasis: '月结', fileIds: [], note: '', state: 'voided', registeredAt: '2026-10-17T04:00:00Z', registeredBy: '财务',
    } as any);
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });
    let errMsg = '';
    try {
      f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b-foreign'], filedAt: '2026-10-16', batchRef: 'PROBE' } });
    } catch (e: any) {
      errMsg = String(e.message);
    }
    expect(errMsg).toContain('不属于本票出运的订单采购');
    expect(errMsg).not.toContain('SECRET-INV-8899');
    expect(errMsg).not.toContain('已作废');
    expect(errMsg).not.toContain('不是人民币');
    expect(errMsg).not.toContain('税额为零');
    // 消除存在性 Oracle：不存在的 billId 与他单存在的 billId 报错完全一致
    let missingMsg = '';
    try {
      f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b-nonexistent'], filedAt: '2026-10-16', batchRef: 'PROBE-MISS' } });
    } catch (e: any) {
      missingMsg = String(e.message);
    }
    expect(missingMsg).toBe(errMsg);
  });

  it('P2-14: rebateRateBasisPoints 零浮点漂移；splitByWeight 大权重缩放不溢出；rebateRateFor 校验非法日期', async () => {
    const { rebateRateBasisPoints } = await import('./mistExportRebate');
    expect(rebateRateBasisPoints('1.15')).toBe(115);
    expect(rebateRateBasisPoints('13.14')).toBe(1314);
    expect(rebateRateBasisPoints('10.5')).toBe(1050);
    expect(() => rebateRateBasisPoints('-1')).toThrowError(expect.objectContaining({ code: 'DATA_INVALID' }));
    // 大权重带小数：1e12 + 0.5 乘 1e6 会超过 Number.MAX_SAFE_INTEGER，但 BigInt 缩放精确分摊不溢出
    expect(splitByWeight(100, [1e12 + 0.5, 1e12 + 0.5])).toEqual([50, 50]);
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });
    expect(rebateRateFor(f.state, '6203.3100', '2026-02-31')).toBeUndefined();
    expect(rebateRateFor(f.state, '6203.3100', '2026-10-13 garbage')).toBeUndefined();
    expect(rebateRateFor(f.state, '6203.3100', '2026-10-13')?.rate).toBe('13');
  });

  it('红队回归: 极小正数权重舍入为 0 不误抛；claim.file/receive/withdraw 强校验 actorId；无时区裸时间戳显式拒绝；items 极小 inputTax 归零阻断；规范化排序', () => {
    // 1) SHOULD_FIX-1: 合法极小正数权重（0 < v < 1e-46）不误抛 DATA_INVALID
    expect(splitByWeight(100, [1e-50, 100])).toEqual([0, 100]);
    expect(splitByWeight(100, [1e-100, 1e-200])).toEqual([0, 0]);
    expect(splitByWeight(100, [Number.MIN_VALUE, 1])).toEqual([0, 100]);
    expect(() => splitByWeight(100, [1e300, 1])).toThrowError(expect.objectContaining({ code: 'DATA_INVALID' }));

    // 2) SHOULD_FIX-3: claim.file / claim.receive / claim.withdraw 缺 actorId 或纯空白均抛 FORBIDDEN
    const f = setup();
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });
    for (const badId of [undefined, '', '   ']) {
      expect(() => f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b2'], filedAt: '2026-10-16', batchRef: 'NO-ACTOR' } }, { actorId: badId })).toThrow(/需要真实账号/);
    }
    const claimId = f.run({ type: 'rebate.claim.file', payload: { customsId: f.customs.id, billIds: ['b2'], filedAt: '2026-10-16', batchRef: 'OK-ACTOR' } }).id;
    for (const badId of [undefined, '', '   ']) {
      expect(() => f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-tax', amount: 6500 } }, { actorId: badId })).toThrow(/需要真实账号/);
      expect(() => f.run({ type: 'rebate.claim.withdraw', payload: { id: claimId, reason: '无身份撤回' } }, { actorId: badId })).toThrow(/需要真实账号/);
    }

    // 3) SHOULD_FIX-4: 无时区裸时间戳显式拒绝，带 Z 的 UTC 时间戳跨 TZ 恒定解析为上海业务日
    f.state.receipts.push({ id: 'r-naive-space', code: 'BR-NS', date: '2026-10-16 18:00:00', payer: '国家金库', amount: 6500, remaining: 6500, currency: 'CNY', ref: '裸时间', state: 'unmatched' });
    f.state.receipts.push({ id: 'r-naive-t', code: 'BR-NT', date: '2026-10-16T18:00:00', payer: '国家金库', amount: 6500, remaining: 6500, currency: 'CNY', ref: '裸时间T', state: 'unmatched' });
    expect(() => f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-naive-space', amount: 6500 } })).toThrow(/日期格式无效/);
    expect(() => f.run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: 'r-naive-t', amount: 6500 } })).toThrow(/日期格式无效/);
    expect(rebateRateFor(f.state, '6203.3100', '2026-12-20 18:00:00')).toBeUndefined();
    expect(rebateRateFor(f.state, '6203.3100', '2026-12-20T18:00:00')).toBeUndefined();
    // 2026-12-20T23:00:00Z = 上海 2026-12-21 07:00，匹配 effectiveFrom = 2026-12-21 的新版本（不匹配仅按 UTC 切日的结果）
    f.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '9', effectiveFrom: '2026-12-21', basis: '新公告' } });
    expect(rebateRateFor(f.state, '6203.3100', '2026-12-20T23:00:00Z')?.rate).toBe('9');
    expect(rebateRateFor(f.state, '6203.3100', '2026-12-20T15:59:59Z')?.rate).toBe('13');

    // 4) NIT-1: items 模式下 capPairByRemaining 将极小 inputTax 舍入为 0 而 taxable > 0 时，与 header 一致阻断
    const fTiny = setup();
    const bill = fTiny.state.payables!.bills.find(b => b.id === 'b1')!;
    const po = fTiny.state.fulfillment.purchases.find(p => p.id === bill.lines[0].purchaseId)!;
    fTiny.customs.items = [{ no: 1, hsCode: '6203.3100', lineKeys: [`${po.lineId}:one`] }] as any;
    bill.amount = 100001;
    bill.taxAmount = 1; // 100000 taxable / 1 inputTax
    bill.lines[0].amount = 100001;
    fTiny.run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });
    // 其他申报占用 99999 taxable，仅剩 1 taxable / 1 inputTax；交叉比较 taxable 更紧，1/100000 * 100 -> 0 分 inputTax！
    fTiny.state.exportRebate!.claims.push({
      id: 'cl-tiny-other', code: 'RB-TINY', customsId: 'cus-tiny', customsCode: 'DEC-T', declarationNo: 'D-T',
      shipmentId: 'shp-t', shipmentCode: 'SHP-T', orderIds: [], hsCode: '6203.31', exportDate: '2026-10-12',
      rateId: 'rt-t', rate: '13', lines: [], billAllocations: [{ billId: bill.id, billCode: bill.code, invoiceNo: bill.invoiceNo, taxable: 99999, inputTaxCap: 0, rebate: 0 }],
      taxable: 99999, expected: 0, filedAt: '2026-10-12', batchRef: 'T', fileIds: [], note: '', state: 'filed', receipts: [], createdAt: '2026-10-12T00:00:00Z', actor: '财务', actorId: 'fin-t',
    });
    const tinyPlan = rebatePlan(fTiny.state, fTiny.customs, '2026-10-13', [bill]);
    expect(tinyPlan.bills[0].taxable).toBe(100);
    expect(tinyPlan.bills[0].inputTaxCap).toBe(0);
    expect(tinyPlan.blockers.some(b => b.includes('无可拆配数量'))).toBe(true);
  });
});

describe('Wave 6 P0-3: 同订单条目多采购合同 200% 重复申报阻断与跨专票采购量聚合校验', () => {
  it('同订单条目存在 2 份采购合同各 100 且仅单一出运 100（无 productionId）时无条件阻断，不再因 needsSplitRatio=false 漏网', () => {
    const f = setup();
    const po1 = f.state.fulfillment.purchases.find(p => p.id === 'po-017')!;
    po1.quantity = 100;
    const po2 = { ...po1, id: 'po-w6-dup', code: 'PC-W6-DUP', quantity: 100 };
    f.state.fulfillment.purchases.push(po2);

    const shp = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
    f.state.fulfillment.shipments = [shp];
    shp.lines = [{ ...shp.lines[0], lineId: po1.lineId, orderId: po1.orderId, quantity: 100 }];
    delete (shp.lines[0] as any).productionId;

    const bill1 = f.state.payables!.bills.find(b => b.id === 'b1')!;
    const bill2 = {
      ...bill1,
      id: 'b-w6-dup',
      code: 'AP-W6-DUP',
      invoiceNo: 'VAT-W6-DUP',
      lines: [{ purchaseId: po2.id, purchaseCode: po2.code, kind: 'finished' as const, amount: bill1.amount }],
    };
    f.state.payables!.bills.push(bill2);

    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });
    delete f.customs.items;

    const plan = rebatePlan(f.state, f.customs, '2026-10-13', [bill1, bill2]);
    expect(plan.blockers.some(b => b.includes('productionId'))).toBe(true);
    expect(() => f.run({
      type: 'rebate.claim.file',
      payload: { customsId: f.customs.id, billIds: [bill1.id, bill2.id], filedAt: '2026-10-16', batchRef: 'RB-W6-DUP' },
    })).toThrow(/productionId|分支关联/);
  });

  it('单次 rebate.claim.file 勾选两张不同采购合同专票，即使关联分支但对应采购数量合计超净出口量仍被按 lineId 聚合阻断', () => {
    const f = setup();
    const po1 = f.state.fulfillment.purchases.find(p => p.id === 'po-017')!;
    po1.quantity = 100;
    const po2 = { ...po1, id: 'po-w6-overlap', code: 'PC-W6-OVL', quantity: 100 };
    f.state.fulfillment.purchases.push(po2);

    // 构造两份采购合同各自绑定同一分支名义或总采购量 200 而本报关单仅净出口 100 的场景
    f.state.productions.push(
      { id: 'br-w6-1', sourcePurchaseId: po1.id, code: 'BR-W6-1', orderId: po1.orderId, lineId: po1.lineId, order: f.order.code, name: 'x', factory: 'F1', qty: 100, due: '2026-10-10', pct: 100, img: '', col: 'done' },
      { id: 'br-w6-2', sourcePurchaseId: po2.id, code: 'BR-W6-2', orderId: po2.orderId, lineId: po2.lineId, order: f.order.code, name: 'x', factory: 'F2', qty: 100, due: '2026-10-10', pct: 100, img: '', col: 'done' },
    );
    const shp = f.state.fulfillment.shipments.find(s => s.id === f.customs.shipmentId)!;
    f.state.fulfillment.shipments = [shp];
    // 出运仅发了 br-w6-1(60) + br-w6-2(40) = 100，但两张采购合同都是 100，而其中若未进入 isSplit 或存在重叠申报量超净出口量，先验证合法 60+40=100 放行，再验证超量阻断
    shp.lines = [
      { ...shp.lines[0], lineId: po1.lineId, orderId: po1.orderId, productionId: 'br-w6-1', quantity: 60 },
      { ...shp.lines[0], lineId: po2.lineId, orderId: po2.orderId, productionId: 'br-w6-2', quantity: 40 },
    ];
    const bill1 = f.state.payables!.bills.find(b => b.id === 'b1')!;
    const bill2 = {
      ...bill1,
      id: 'b-w6-ovl',
      code: 'AP-W6-OVL',
      invoiceNo: 'VAT-W6-OVL',
      lines: [{ purchaseId: po2.id, purchaseCode: po2.code, kind: 'finished' as const, amount: bill1.amount }],
    };
    f.state.payables!.bills.push(bill2);
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });

    // 合法拆分：br-w6-1 拆 60/100 + br-w6-2 拆 40/100 = 100 <= 净出口 100，允许申报
    const okPlan = rebatePlan(f.state, f.customs, '2026-10-13', [bill1, bill2]);
    expect(okPlan.blockers).toEqual([]);

    // 异常/超额：两份采购均指向同一出运 100 且两票合计采购数量 200 > 净出口 100（items 模式同样拦截）
    f.state.productions = [
      { id: 'br-w6-1', sourcePurchaseId: po1.id, code: 'BR-W6-1', orderId: po1.orderId, lineId: po1.lineId, order: f.order.code, name: 'x', factory: 'F1', qty: 100, due: '2026-10-10', pct: 100, img: '', col: 'done' },
    ];
    shp.lines = [{ ...shp.lines[0], lineId: po1.lineId, orderId: po1.orderId, productionId: 'br-w6-1', quantity: 100 }];
    const blockedItemsPlan = rebatePlan(f.state, f.customs, '2026-10-13', [bill1, bill2]);
    expect(blockedItemsPlan.blockers.some(b => b.includes('超过本报关单净出口数量') || b.includes('productionId'))).toBe(true);
    expect(() => f.run({
      type: 'rebate.claim.file',
      payload: { customsId: f.customs.id, billIds: [bill1.id, bill2.id], filedAt: '2026-10-16', batchRef: 'RB-W6-OVL' },
    })).toThrow(/超过本报关单净出口数量|productionId/);
  });
});
