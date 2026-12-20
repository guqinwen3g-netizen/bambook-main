import { describe, expect, it } from 'vitest';
import { applyOrderSplitCommand } from './mistOrderSplit';
import { applyMistCommand, createMistState, mistCommandPermission, orderDownstreamFacts, type MistCommand, type MistContext, type MistState } from './mistWorkspace';

function fixture() {
  let n = 0; const ctx = (actorId = 'sales'): MistContext => ({ id: () => `os-${++n}`, now: '2026-11-04T02:00:00Z', actorName: actorId === 'reviewer' ? '主管' : '业务', actorId, members: [{ id: 'sales', name: '业务', active: true, groups: ['garment', 'fabric'] }], authority: { supplier: {}, orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] } } } as MistContext);
  let state: MistState = createMistState(ctx(), 'empty');
  state.customers.push({ id: 'c1', name: '客户甲', code: 'C1', country: '', city: '', industry: '', owner: '业务', ownerId: 'sales', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
  state.files.push({ id: 'po', name: 'po.pdf', mimeType: 'application/pdf', size: 1, storageKey: 'x', createdAt: '2026-11-04T00:00:00Z' });
  const run = (command: { type: string; payload: unknown }, actor = 'sales') => { const r = applyMistCommand(state, command as MistCommand, ctx(actor)); state = r.state; return r.result as any; };
  const order = (lines: Array<{ style: string; qty: number }>, currency = 'USD') => run({ type: 'order.create', payload: { type: 'garment', customerId: 'c1', season: 'AW26', currency, due: '2026-12-01', ownerId: 'sales', governance: { kind: 'external', poNumber: 'PO-1', confirmationFileIds: ['po'], internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 0, preShipmentPercent: 0, paymentNote: '30 天', incoterm: 'FOB', deliveryPlace: '上海' }, lines: lines.map(l => ({ fulfillmentMode: 'cmt', cmtIncludedItems: [], name: l.style, style: l.style, qty: l.qty, unit: '件', price: 10, img: 'clay' })) } }).id as string;
  const approve = (id: string) => { run({ type: 'order.governance.submit', payload: { orderId: id } }); run({ type: 'order.governance.decide', payload: { id, decision: 'approved', note: '同意' } }, 'reviewer'); };
  return { run, order, approve, get state() { return state; } };
}

describe('ord30 订单拆分与合并', () => {
  it('archives trusted bidirectional line movements without accepting client references or rewriting old events',()=>{
    const f=fixture(),source=f.order([{style:'A',qty:10},{style:'B',qty:20}]);
    const a=f.state.orderLines.find(l=>l.orderId===source&&l.style==='A')!,b=f.state.orderLines.find(l=>l.orderId===source&&l.style==='B')!;
    const legacy={id:'legacy',entityType:'order',entityId:source,actor:'原业务员',at:'2026-11-03T00:00:00Z',text:'旧拆分说明 SO-FAKE',fileIds:[]};f.state.events.push(legacy);
    const target=f.run({type:'order.split',payload:{orderId:source,lines:[{lineId:a.id,qty:4},{lineId:b.id}],reason:'按批次交付',orderFlow:{sourceOrderId:'forged',targetOrderId:'forged'}}}).id;
    const copied=f.state.orderLines.find(l=>l.orderId===target&&l.style==='A')!,moved=f.state.orderLines.find(l=>l.orderId===target&&l.style==='B')!;
    const expected={action:'split',sourceOrderId:source,targetOrderId:target,lines:[{sourceLineId:a.id,targetLineId:copied.id,quantity:4,unit:'件'},{sourceLineId:b.id,targetLineId:b.id,quantity:20,unit:'件'}]};
    expect(copied.id).not.toBe(a.id);expect(moved.id).toBe(b.id);
    const splitEvents=f.state.events.filter(e=>(e as any).orderFlow?.action==='split');expect(splitEvents).toHaveLength(2);for(const e of splitEvents){expect((e as any).orderFlow).toEqual(expected);expect(e.text).toContain('按批次交付');expect(e.text).not.toContain(f.state.orders.find(o=>o.id===source)!.code);expect(e.text).not.toContain(f.state.orders.find(o=>o.id===target)!.code);}
    expect(f.state.events.find(e=>e.id==='legacy')).toEqual(legacy);
    const targetOwner=f.state.orders.find(o=>o.id===target)!.ownerId;f.run({type:'order.merge',payload:{orderId:source,sourceOrderId:target,reason:'恢复统一交付'}});
    const mergeEvents=f.state.events.filter(e=>(e as any).orderFlow?.action==='merge');expect(mergeEvents).toHaveLength(2);for(const e of mergeEvents){const flow=(e as any).orderFlow;expect(flow).toMatchObject({action:'merge',sourceOrderId:target,targetOrderId:source});expect(flow.lines).toHaveLength(2);expect(flow.lines).toEqual(expect.arrayContaining([{sourceLineId:copied.id,targetLineId:copied.id,quantity:4,unit:'件'},{sourceLineId:moved.id,targetLineId:moved.id,quantity:20,unit:'件'}]));}
    const retired=f.state.orders.find(o=>o.id===target)!;expect(retired.governance!.status).toBe('void');expect(retired.governance!.termination!.reason).not.toContain(f.state.orders.find(o=>o.id===source)!.code);expect(retired.ownerId).toBe(targetOwner);expect(f.state.orders.find(o=>o.id===source)!.ownerId).toBe('sales');
  });
  it('按条目和数量拆出新草稿订单，可另定交期；已批准订单回到草稿重新审批', () => {
    const f = fixture(), id = f.order([{ style: 'A', qty: 100 }, { style: 'B', qty: 50 }]);
    expect(mistCommandPermission({ type: 'order.split', payload: {} } as any)).toBe('orders:write');
    f.approve(id);
    const a = f.state.orderLines.find(l => l.orderId === id && l.style === 'A')!, b = f.state.orderLines.find(l => l.orderId === id && l.style === 'B')!;
    expect(() => f.run({ type: 'order.split', payload: { orderId: id, lines: [{ lineId: a.id }, { lineId: b.id }], reason: '分批' } })).toThrow('至少保留');
    expect(() => f.run({ type: 'order.split', payload: { orderId: id, lines: [{ lineId: a.id, qty: 120 }], reason: '分批' } })).toThrow('超过');
    expect(() => f.run({ type: 'order.split', payload: { orderId: id, lines: [{ lineId: a.id, qty: 0.5 }], reason: '分批' } })).toThrow('整数');
    const nid = f.run({ type: 'order.split', payload: { orderId: id, lines: [{ lineId: a.id, qty: 40 }, { lineId: b.id }], due: '2027-01-15', reason: '第二批交期' } }).id;
    const o1 = f.state.orders.find(o => o.id === id)!, o2 = f.state.orders.find(o => o.id === nid)!;
    expect(f.state.orderLines.filter(l => l.orderId === id).map(l => [l.style, l.qty])).toEqual([['A', 60]]);
    expect(f.state.orderLines.filter(l => l.orderId === nid).map(l => [l.style, l.qty]).sort()).toEqual([['A', 40], ['B', 50]]);
    expect(o1.amount).toBe(600); expect(o2.amount).toBe(900); expect(o2.due).toBe('2027-01-15');
    expect((o1 as any).governance.status).toBe('draft'); expect((o2 as any).governance).toMatchObject({ status: 'draft', rounds: [] });
    expect((o2 as any).governance.contract.poNumber).toBe('PO-1');
  });
  it('同客户同类型同币种可合并，来源订单作废并注明去向；有后续业务时不能拆分或合并', () => {
    const f = fixture(), x = f.order([{ style: 'A', qty: 10 }]), y = f.order([{ style: 'C', qty: 20 }]), z = f.order([{ style: 'D', qty: 5 }], 'EUR');
    expect(() => f.run({ type: 'order.merge', payload: { orderId: x, sourceOrderId: z, reason: '合并' } })).toThrow('币种');
    f.run({ type: 'order.merge', payload: { orderId: x, sourceOrderId: y, reason: '同一工厂一起下' } });
    expect(f.state.orderLines.filter(l => l.orderId === x).map(l => l.style).sort()).toEqual(['A', 'C']);
    expect((f.state.orders.find(o => o.id === y) as any).governance).toMatchObject({ status: 'void', termination: { kind: 'void' } });
    expect(f.state.orders.find(o => o.id === x)!.qty).toBe(30);
    f.state.invoices.push({ id: 'i1', code: 'CI-1', orderId: x, order: '', customer: '', due: '2026-12-01', amount: 1, open: 1, currency: 'USD' } as any);
    const line = f.state.orderLines.find(l => l.orderId === x)!;
    expect(() => f.run({ type: 'order.split', payload: { orderId: x, lines: [{ lineId: line.id }], reason: '拆' } })).toThrow('发票');
  });

  it('Wave 28: 活跃/已转出运计划与关联未取消索样申请均拦截订单拆分与合并，取消后放行', () => {
    const f = fixture();
    const x = f.order([{ style: 'A', qty: 10 }, { style: 'B', qty: 20 }]);
    const y = f.order([{ style: 'C', qty: 15 }]);
    const lineA = f.state.orderLines.find(l => l.orderId === x && l.style === 'A')!;
    const lineC = f.state.orderLines.find(l => l.orderId === y && l.style === 'C')!;

    // 1) planned 出运计划（仅通过 orderId 或 lineId 关联）拦截 split 与 merge（目标/来源两侧）
    f.state.fulfillment.shippingPlans = [{
      id: 'spl-1', code: 'SPL-202611-001', customerId: 'c1', customer: '客户甲', domain: 'garment',
      targetDate: '2026-12-01', lines: [{ orderId: x, lineId: lineA.id, quantity: 5 }],
      state: 'planned', ownerId: 'sales', ownerName: '业务', createdAt: '2026-11-04T02:00:00Z', updatedAt: '2026-11-04T02:00:00Z',
    }];
    expect(orderDownstreamFacts(f.state as any, x)).toContain('出运计划');
    expect(() => f.run({ type: 'order.split', payload: { orderId: x, lines: [{ lineId: lineA.id }], reason: '拆批' } })).toThrow(/出运计划/);
    expect(() => f.run({ type: 'order.merge', payload: { orderId: y, sourceOrderId: x, reason: '并入 y' } })).toThrow(/来源订单已有出运计划/);
    expect(() => f.run({ type: 'order.merge', payload: { orderId: x, sourceOrderId: y, reason: '并入 x' } })).toThrow(/目标订单已有出运计划/);

    // converted（未取消）同样拦截
    f.state.fulfillment.shippingPlans[0].state = 'converted';
    expect(orderDownstreamFacts(f.state as any, x)).toContain('出运计划');
    expect(() => f.run({ type: 'order.split', payload: { orderId: x, lines: [{ lineId: lineA.id }], reason: '拆批' } })).toThrow(/出运计划/);

    // 已取消的出运计划不拦截
    f.state.fulfillment.shippingPlans[0].state = 'cancelled';
    expect(orderDownstreamFacts(f.state as any, x)).not.toContain('出运计划');

    // 2) 未取消且关联该订单的索样申请（open / sent）拦截 split 与 merge
    f.state.sampleRequests = [
      { id: 'sr-unrelated', code: 'SR-26-001', customerId: 'c1', customer: '客户甲', description: '无订单索样', quantity: 1, unit: '件', recipient: '甲', address: '上海', neededBy: '2026-11-10', note: '', state: 'open', requesterId: 'sales', requester: '业务', createdAt: '2026-11-04T02:00:00Z', shipments: [] },
      { id: 'sr-order', code: 'SR-26-002', customerId: 'c1', customer: '客户甲', orderId: y, description: '产前样', quantity: 2, unit: '件', recipient: '甲', address: '上海', neededBy: '2026-11-12', note: '', state: 'open', requesterId: 'sales', requester: '业务', createdAt: '2026-11-04T02:00:00Z', shipments: [] },
    ];
    expect(orderDownstreamFacts(f.state as any, x)).not.toContain('索样申请');
    expect(orderDownstreamFacts(f.state as any, y)).toContain('索样申请');
    expect(() => f.run({ type: 'order.merge', payload: { orderId: x, sourceOrderId: y, reason: '合并' } })).toThrow(/来源订单已有索样申请/);
    expect(() => f.run({ type: 'order.split', payload: { orderId: y, lines: [{ lineId: lineC.id, qty: 5 }], reason: '拆分' } })).toThrow(/索样申请/);

    // sent（已寄出但未取消）仍作为已发生的订单下游记录拦截
    f.state.sampleRequests[1].state = 'sent';
    expect(orderDownstreamFacts(f.state as any, y)).toContain('索样申请');
    expect(() => f.run({ type: 'order.merge', payload: { orderId: x, sourceOrderId: y, reason: '合并' } })).toThrow(/索样申请/);

    // 索样申请取消后放行合并
    f.state.sampleRequests[1].state = 'cancelled';
    expect(orderDownstreamFacts(f.state as any, y)).not.toContain('索样申请');
    f.run({ type: 'order.merge', payload: { orderId: x, sourceOrderId: y, reason: '前置清理后合并' } });
    expect(f.state.orderLines.filter(l => l.orderId === x).map(l => l.style).sort()).toEqual(['A', 'B', 'C']);
  });

  it('W73-Fix-E: 库存归属或跨单预留拦截拆分与合并；超四位小数遗留条目禁止部分拆出静默归零', () => {
    const f = fixture();
    const x = f.order([{ style: 'A', qty: 10 }, { style: 'B', qty: 20 }]);
    const y = f.order([{ style: 'C', qty: 15 }]);
    const lineA = f.state.orderLines.find(l => l.orderId === x && l.style === 'A')!;
    const lineC = f.state.orderLines.find(l => l.orderId === y && l.style === 'C')!;

    // 1) 直接归属本单的库存批次拦截 split 与 merge
    f.state.fulfillment.stock = [{
      id: 'stk-x', orderId: x, lineId: lineA.id, name: '成衣', unit: '件',
      quantity: 5, available: 5, location: 'A-1', owner: '仓库', createdAt: '2026-11-04T02:00:00Z',
    }];
    expect(orderDownstreamFacts(f.state as any, x)).toContain('库存');
    expect(() => f.run({ type: 'order.split', payload: { orderId: x, lines: [{ lineId: lineA.id }], reason: '拆分' } })).toThrow(/库存/);
    expect(() => f.run({ type: 'order.merge', payload: { orderId: y, sourceOrderId: x, reason: '合并' } })).toThrow(/来源订单已有库存/);

    // 2) 他单库存上的预留指向本单/条目同样拦截
    f.state.fulfillment.stock = [{
      id: 'stk-other', orderId: 'unrelated-order', lineId: 'unrelated-line', name: '面料', unit: '米',
      quantity: 10, available: 10, location: 'B-1', owner: '仓库', createdAt: '2026-11-04T02:00:00Z',
      reservations: [{ id: 'res-1', orderId: y, lineId: lineC.id, purpose: '备料', quantity: 2, at: '2026-11-04T02:00:00Z', actor: '业务' }],
    }];
    expect(orderDownstreamFacts(f.state as any, y)).toContain('库存');
    expect(() => f.run({ type: 'order.split', payload: { orderId: y, lines: [{ lineId: lineC.id, qty: 5 }], reason: '拆分' } })).toThrow(/库存/);
    expect(() => f.run({ type: 'order.merge', payload: { orderId: x, sourceOrderId: y, reason: '合并' } })).toThrow(/来源订单已有库存/);

    // 3) 清理库存后，超四位小数遗留条目部分拆分须被 applyOrderSplitCommand 拦截，而非静默把剩余数量舍入为 0
    f.state.fulfillment.stock = [];
    lineA.qty = 10.00004;
    const beforeOrders = f.state.orders.length;
    const directCtx: MistContext = { id: () => 'direct-1', now: '2026-11-04T02:00:00Z', actorName: '业务', actorId: 'sales' };
    expect(() => applyOrderSplitCommand(f.state as any, { type: 'order.split', payload: { orderId: x, lines: [{ lineId: lineA.id, qty: 10 }], reason: '部分拆出' } }, directCtx)).toThrow(/超过四位小数/);
    expect(f.state.orders.length).toBe(beforeOrders);
    expect(f.state.orderLines.find(l => l.id === lineA.id)!.qty).toBe(10.00004);
  });

  it('W167: order.documents (已生成 PI/SC) 拦截拆分与合并，且新拆出订单绝不克隆原单 documents 字段', () => {
    const f = fixture();
    const x = f.order([{ style: 'A', qty: 10 }, { style: 'B', qty: 20 }]);
    const y = f.order([{ style: 'C', qty: 15 }]);
    const ox = f.state.orders.find(o => o.id === x)! as any;
    const lineA = f.state.orderLines.find(l => l.orderId === x && l.style === 'A')!;

    // 1) 非空 order.documents（已生成 PI/SC）须出现在 orderDownstreamFacts 并拦截 split 与 merge
    ox.documents = [{ id: 'doc-pi-1', orderKind: 'PI', version: 1, number: 'PI-2026-001' }];
    expect(orderDownstreamFacts(f.state as any, x)).toContain('单证');
    expect(() => f.run({ type: 'order.split', payload: { orderId: x, lines: [{ lineId: lineA.id }], reason: '分批' } })).toThrow(/单证/);
    expect(() => f.run({ type: 'order.merge', payload: { orderId: y, sourceOrderId: x, reason: '合并' } })).toThrow(/来源订单已有单证/);
    expect(() => f.run({ type: 'order.merge', payload: { orderId: x, sourceOrderId: y, reason: '合并' } })).toThrow(/目标订单已有单证/);

    // 2) 防御性：即便原单存在空 documents 数组，新拆出订单也不得克隆该属性
    ox.documents = [];
    const nid = f.run({ type: 'order.split', payload: { orderId: x, lines: [{ lineId: lineA.id }], reason: '分批' } }).id;
    const splitOrder = f.state.orders.find(o => o.id === nid)!;
    expect('documents' in splitOrder).toBe(false);
  });
});
