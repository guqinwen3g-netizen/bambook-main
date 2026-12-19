import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { activeExpenses, orderActualCost, shipmentOrderBases } from './mistOrderCost';
import { countPackingPackages } from './mistPackingBreakdown';
import { draftCustomsDeclaration } from './mistCustomsDeclaration';
import { readSampleRequests, sampleRequestSent } from './mistSampleRequests';
import { readRfqs } from './mistSourcing';

function makeRunner(seed: 'demo' | 'empty', now = '2026-10-18T02:00:00Z', actorName = '业务-王', actorId = 'sales') {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w33-${++seq}`,
    now,
    actorName,
    actorId,
    members: [{ id: actorId, name: actorName, active: true, groups: ['fabric', 'garment'] }],
  } as unknown as MistContext;
  let state = createMistState(ctx, seed) as MistState & Record<string, any>;
  const run = (command: { type: string; payload: unknown }, override: Partial<MistContext> = {}) => {
    const res = applyMistCommand(state, command as unknown as MistCommand, { ...ctx, ...override });
    state = res.state as typeof state;
    return res.result as any;
  };
  return {
    ctx,
    run,
    get state() {
      return state;
    },
  };
}

describe('Wave 33 P1-1: 多生产分支合装运费分摊与 FY 费用单号最大序号', () => {
  it('同条目 N 个生产分支合装出运时精确匹配分支装箱，不重复累加体积/毛重，海空运费分摊与决算成本准确', () => {
    const f = makeRunner('empty', '2026-10-18T02:00:00Z', '财务李', 'fin');
    const s = f.state;
    s.fxPeriodRates = [{ id: 'fx-usd', currency: 'USD', month: '2026-10', rate: '7.000000' }];
    s.orders.push(
      { id: 'ord-multi', code: 'SO-MULTI', customerId: 'c1', customer: 'Nordic', type: 'garment', currency: 'USD', amount: 10000, qty: 300 } as any,
      { id: 'ord-single', code: 'SO-SINGLE', customerId: 'c1', customer: 'Nordic', type: 'garment', currency: 'USD', amount: 5000, qty: 100 } as any,
    );
    s.orderLines.push(
      { id: 'line-multi', orderId: 'ord-multi', name: '羊毛大衣', style: 'ST-M', qty: 300, unit: '件', price: 30 } as any,
      { id: 'line-single', orderId: 'ord-single', name: '羊毛西裤', style: 'ST-S', qty: 100, unit: '件', price: 50 } as any,
    );
    s.fulfillment.purchases.push(
      { id: 'po-m', code: 'PO-M', orderId: 'ord-multi', lineId: 'line-multi', kind: 'finished', state: 'approved', quantity: 300, price: 20, currency: 'CNY', supplier: '甲厂' } as any,
      { id: 'po-s', code: 'PO-S', orderId: 'ord-single', lineId: 'line-single', kind: 'finished', state: 'approved', quantity: 100, price: 20, currency: 'CNY', supplier: '乙厂' } as any,
    );
    // 同一条目 line-multi 拆成 3 个生产分支（prod-a / prod-b / prod-c），与 ord-single 拼箱出运
    s.fulfillment.shipments.push({
      id: 'sh-mix',
      code: 'SH-MIX',
      customerId: 'c1',
      customer: 'Nordic',
      domain: 'garment',
      state: 'ready',
      lines: [
        { orderId: 'ord-multi', lineId: 'line-multi', productionId: 'prod-a', quantity: 100 },
        { orderId: 'ord-multi', lineId: 'line-multi', productionId: 'prod-b', quantity: 100 },
        { orderId: 'ord-multi', lineId: 'line-multi', productionId: 'prod-c', quantity: 100 },
        { orderId: 'ord-single', lineId: 'line-single', productionId: 'prod-s', quantity: 100 },
      ],
    } as any);
    s.fulfillment.packing.push(
      { id: 'pk-a', shipmentId: 'sh-mix', lineId: 'line-multi', productionId: 'prod-a', carton: 'CTN01-05', quantity: 100, netWeight: 18, grossWeight: 20, volume: 1.5, note: '' },
      { id: 'pk-b', shipmentId: 'sh-mix', lineId: 'line-multi', productionId: 'prod-b', carton: 'CTN06-10', quantity: 100, netWeight: 27, grossWeight: 30, volume: 2.5, note: '' },
      { id: 'pk-c', shipmentId: 'sh-mix', lineId: 'line-multi', productionId: 'prod-c', carton: 'CTN11-15', quantity: 100, netWeight: 45, grossWeight: 50, volume: 2.0, note: '' },
      // 不在 shipment.lines 内的孤儿分支装箱，不能污染任一订单
      { id: 'pk-orphan', shipmentId: 'sh-mix', lineId: 'line-multi', productionId: 'prod-orphan', carton: 'CTN99', quantity: 10, netWeight: 9, grossWeight: 10, volume: 9.0, note: '' },
      { id: 'pk-s', shipmentId: 'sh-mix', lineId: 'line-single', productionId: 'prod-s', carton: 'CTN16-20', quantity: 100, netWeight: 90, grossWeight: 100, volume: 6.0, note: '' },
    );

    const bases = shipmentOrderBases(s, 'sh-mix').rows;
    const multi = bases.find(r => r.orderId === 'ord-multi')!;
    const single = bases.find(r => r.orderId === 'ord-single')!;
    // 真实合计：ord-multi volume = 1.5+2.5+2.0 = 6.0，grossWeight = 20+30+50 = 100（修复前会被放大 3 倍成 18.0 / 300）
    expect(multi).toMatchObject({ volume: 6, weight: 100, quantity: 300 });
    expect(single).toMatchObject({ volume: 6, weight: 100, quantity: 100 });

    // 按体积分摊海运费 USD 1,000：两边体积 6:6，应严格各摊 USD 500（而非 750 vs 250）
    const seaId = f.run({
      type: 'cost.expense.register',
      payload: { category: 'freight', vendor: '海运货代', date: '2026-10-15', currency: 'USD', amount: 1000, scope: 'shipment', shipmentId: 'sh-mix', basis: 'volume' },
    }).id;
    const sea = activeExpenses(f.state).find(e => e.id === seaId)!;
    expect(sea.shares).toEqual([
      { orderId: 'ord-multi', orderCode: 'SO-MULTI', basisValue: 6, amount: 500 },
      { orderId: 'ord-single', orderCode: 'SO-SINGLE', basisValue: 6, amount: 500 },
    ]);

    // 按毛重分摊空运费 CNY 2,000：两边毛重 100:100，应严格各摊 CNY 1,000
    const airId = f.run({
      type: 'cost.expense.register',
      payload: { category: 'freight', vendor: '空运货代', date: '2026-10-16', currency: 'CNY', amount: 2000, scope: 'shipment', shipmentId: 'sh-mix', basis: 'weight' },
    }).id;
    const air = activeExpenses(f.state).find(e => e.id === airId)!;
    expect(air.shares).toEqual([
      { orderId: 'ord-multi', orderCode: 'SO-MULTI', basisValue: 100, amount: 1000 },
      { orderId: 'ord-single', orderCode: 'SO-SINGLE', basisValue: 100, amount: 1000 },
    ]);

    // 订单决算实际成本同步准确：USD 500 × 7 + CNY 1000 = CNY 4500
    expect(orderActualCost(f.state, 'ord-multi', 'period', '2026-10', '2026-10-18').expenseCny).toBe(4500);
    expect(orderActualCost(f.state, 'ord-single', 'period', '2026-10', '2026-10-18').expenseCny).toBe(4500);
  });

  it('无 productionId 的历史装箱按 packing.id 去重，只计入一次且不丢失遗留装箱数据', () => {
    const f = makeRunner('empty', '2026-10-18T02:00:00Z', '财务李', 'fin');
    const s = f.state;
    s.orders.push({ id: 'o1', code: 'SO-1', customerId: 'c1', customer: 'C1', type: 'garment', currency: 'USD', amount: 1000, qty: 20 } as any);
    s.orderLines.push({ id: 'l1', orderId: 'o1', name: '衬衫', style: 'ST-1', qty: 20, unit: '件', price: 50 } as any);
    s.fulfillment.shipments.push({
      id: 'sh-legacy',
      code: 'SH-LEGACY',
      customerId: 'c1',
      customer: 'C1',
      domain: 'garment',
      state: 'ready',
      lines: [
        { orderId: 'o1', lineId: 'l1', productionId: 'p1', quantity: 10 },
        { orderId: 'o1', lineId: 'l1', productionId: 'p2', quantity: 10 },
      ],
    } as any);
    s.fulfillment.packing.push(
      { id: 'pk-legacy', shipmentId: 'sh-legacy', lineId: 'l1', carton: '1-5', quantity: 10, netWeight: 10, grossWeight: 12, volume: 0.8, note: '' },
      { id: 'pk-p2', shipmentId: 'sh-legacy', lineId: 'l1', productionId: 'p2', carton: '6-10', quantity: 10, netWeight: 15, grossWeight: 18, volume: 1.2, note: '' },
    );

    const row = shipmentOrderBases(s, 'sh-legacy').rows[0];
    expect(row).toMatchObject({ orderId: 'o1', volume: 2, weight: 30, quantity: 20 });

    // 同 lineId 无 productionId 的多行也按 packing.id 去重，且严格拒绝带明确 productionId 的孤儿分支装箱污染
    s.fulfillment.shipments[0].lines = [
      { orderId: 'o1', lineId: 'l1', quantity: 10 },
      { orderId: 'o1', lineId: 'l1', quantity: 10 },
    ];
    s.fulfillment.packing = [
      { id: 'pk-noprod-1', shipmentId: 'sh-legacy', lineId: 'l1', carton: '1-5', quantity: 20, netWeight: 20, grossWeight: 25, volume: 1.5, note: '' },
      { id: 'pk-orphan-under-noprod', shipmentId: 'sh-legacy', lineId: 'l1', productionId: 'prod-orphan', carton: '6-10', quantity: 10, netWeight: 10, grossWeight: 12, volume: 4.5, note: '' },
    ];
    expect(shipmentOrderBases(s, 'sh-legacy').rows[0]).toMatchObject({ volume: 1.5, weight: 25, quantity: 20 });
  });

  it('FY-YYYY-NNN 费用编号按当年最大序号 + 1 递增，杜绝历史跳号或作废后单号碰撞', () => {
    const f = makeRunner('empty', '2026-10-18T02:00:00Z', '财务李', 'fin');
    const s = f.state;
    s.orders.push({ id: 'o1', code: 'SO-1', customerId: 'c1', customer: 'C1', type: 'garment', currency: 'CNY', amount: 1000, qty: 10 } as any);
    // 已有跨年旧号、非数字尾缀、以及跳号（仅 0002、0005，且 0008 已作废）
    s.orderCosts = {
      expenses: [
        { id: 'e-prev-yr', code: 'FY-2025-0099', category: 'other', vendor: '', ref: '', date: '2025-12-01', currency: 'CNY', amount: 10, note: '', scope: 'orders', basis: 'equal', shares: [], createdAt: f.ctx.now, createdBy: '财务李', createdById: 'fin' },
        { id: 'e-custom', code: 'FY-2026-ADJ', category: 'other', vendor: '', ref: '', date: '2026-01-01', currency: 'CNY', amount: 10, note: '', scope: 'orders', basis: 'equal', shares: [], createdAt: f.ctx.now, createdBy: '财务李', createdById: 'fin' },
        { id: 'e-2', code: 'FY-2026-0002', category: 'other', vendor: '', ref: '', date: '2026-02-01', currency: 'CNY', amount: 10, note: '', scope: 'orders', basis: 'equal', shares: [], createdAt: f.ctx.now, createdBy: '财务李', createdById: 'fin' },
        { id: 'e-5', code: 'FY-2026-0005', category: 'other', vendor: '', ref: '', date: '2026-03-01', currency: 'CNY', amount: 10, note: '', scope: 'orders', basis: 'equal', shares: [], createdAt: f.ctx.now, createdBy: '财务李', createdById: 'fin' },
        { id: 'e-8', code: 'FY-2026-0008', category: 'other', vendor: '', ref: '', date: '2026-04-01', currency: 'CNY', amount: 10, note: '', scope: 'orders', basis: 'equal', shares: [], createdAt: f.ctx.now, createdBy: '财务李', createdById: 'fin', voided: { at: f.ctx.now, actor: '财务李', reason: '作废' } },
      ],
    };

    const id1 = f.run({
      type: 'cost.expense.register',
      payload: { category: 'bank', date: '2026-10-15', currency: 'CNY', amount: 50, scope: 'orders', orderIds: ['o1'], basis: 'equal' },
    }).id;
    expect(f.state.orderCosts.expenses.find((e: any) => e.id === id1).code).toBe('FY-2026-0009');

    // 另一年份独立从 0001 起编（2024 年尚无费用记录）
    const id2 = f.run({
      type: 'cost.expense.register',
      payload: { category: 'bank', date: '2024-12-31', currency: 'CNY', amount: 50, scope: 'orders', orderIds: ['o1'], basis: 'equal' },
    }).id;
    expect(f.state.orderCosts.expenses.find((e: any) => e.id === id2).code).toBe('FY-2024-0001');
  });
});

describe('Wave 33 P1-2: countPackingPackages 区间防误判、混装尾箱去重与超大跨度防 OOM', () => {
  it('绝不把 LOT1-2026、A1-1005 等批次/年份/层级单箱号误判为数千箱区间', () => {
    const singleCartons = [
      'LOT1-2026',
      'LOT01-2026',
      'A1-1005',
      'A01-1005',
      'A1-2026',
      'A1001-2026',
      'B1-2026',
      'C1-1005',
      'GAR1-2026',
      'GAR01-1005',
      'GAR1001-2026',
      'BATCH1-2026',
      'PO1-2026',
      'A1-005',
      'CTN1-05',
      '2026-10-18',
      'CTN10-05',
      'MOCK-ROLL-1',
    ];
    for (const carton of singleCartons) {
      expect(countPackingPackages([{ carton }]), carton).toBe(1);
    }
    // 同批次单箱号大小写混写重复录入去重为 1 箱
    expect(countPackingPackages([{ carton: 'LOT1-2026' }, { carton: 'lot1-2026' }])).toBe(1);
    expect(countPackingPackages([{ carton: 'LOT1-2026' }, { carton: 'A1-1005' }])).toBe(2);
    expect(countPackingPackages([{ carton: '' }, { carton: '   ' }])).toBe(0);
  });

  it('兼容全部合法箱号区间写法，并把混装尾箱与重叠区间规范化合并去重', () => {
    expect(countPackingPackages([{ carton: 'CTN01-10' }])).toBe(10);
    expect(countPackingPackages([{ carton: 'CTN01-25' }])).toBe(25);
    expect(countPackingPackages([{ carton: 'CTN01-100' }])).toBe(100);
    expect(countPackingPackages([{ carton: 'C1-10' }])).toBe(10);
    expect(countPackingPackages([{ carton: '1-10' }])).toBe(10);
    expect(countPackingPackages([{ carton: 'R01-R10' }])).toBe(10);
    expect(countPackingPackages([{ carton: 'A1-10' }])).toBe(10);
    expect(countPackingPackages([{ carton: 'D1-10' }, { carton: 'S1-10' }, { carton: 'T1-10' }])).toBe(30);
    expect(countPackingPackages([{ carton: 'A01-10' }])).toBe(10);
    expect(countPackingPackages([{ carton: 'A01-10' }, { carton: 'A11-20' }])).toBe(20);
    expect(countPackingPackages([{ carton: 'A01-100' }])).toBe(100);
    expect(countPackingPackages([{ carton: 'A0001-0050' }])).toBe(50);
    expect(countPackingPackages([{ carton: 'GAR01-10' }, { carton: 'GAR11-20' }])).toBe(20);
    expect(countPackingPackages([{ carton: 'GAR0001-0020' }])).toBe(20);
    expect(countPackingPackages([{ carton: 'A1~50' }])).toBe(50);
    expect(countPackingPackages([{ carton: 'LOT1–15' }])).toBe(15);
    expect(countPackingPackages([{ carton: 'LOT1-LOT10' }])).toBe(10);
    expect(countPackingPackages([{ carton: 'CTN0001-0010' }])).toBe(10);

    // 混装尾箱去重：CTN01-10 + CTN10 = 10（不再计为 11）
    expect(countPackingPackages([{ carton: 'CTN01-10' }, { carton: 'CTN10' }])).toBe(10);
    expect(countPackingPackages([{ carton: 'CTN01-10' }, { carton: 'ctn10' }, { carton: 'CTN001' }, { carton: 'CTN05' }])).toBe(10);
    expect(countPackingPackages([{ carton: 'CTN01-10' }, { carton: 'CTN08-15' }])).toBe(15);
    expect(countPackingPackages([{ carton: 'CTN01-10' }, { carton: 'CTN11-20' }])).toBe(20);
    expect(countPackingPackages([{ carton: 'R01-R10' }, { carton: 'R10' }])).toBe(10);
    expect(countPackingPackages([{ carton: '1-10' }, { carton: '05' }, { carton: '10' }])).toBe(10);
    expect(countPackingPackages([{ carton: 'CTN-01-10' }, { carton: 'CTN-10' }])).toBe(10);

    // 不同前缀不错误合并
    expect(countPackingPackages([{ carton: 'CTN1-10' }, { carton: '1-10' }])).toBe(20);
    expect(countPackingPackages([{ carton: 'LOT1-2026' }, { carton: 'LOT1' }])).toBe(2);
  });

  it('超过 5000 箱的合法大区间走区间合并零 OOM，近亿级极端异常跨度触发安全上限保护', () => {
    expect(countPackingPackages([{ carton: '1-10000' }, { carton: '5000-15000' }, { carton: '10000' }])).toBe(15000);
    expect(countPackingPackages([{ carton: 'CTN00001-CTN08000' }, { carton: 'CTN08000' }])).toBe(8000);
    expect(countPackingPackages([{ carton: '1-99999999' }])).toBe(1);
    expect(countPackingPackages([{ carton: '1-99999999' }, { carton: '1-10' }])).toBe(11);
    // 超出安全整数范围的长编号不因 Number 失真而错误合并
    expect(countPackingPackages([{ carton: '99999999999999999999999' }, { carton: '99999999999999999999998' }])).toBe(2);
  });

  it('报关单草稿总件数与装箱单口径一致：LOT1-2026 计 1 件，混装尾箱 CTN01-10 + CTN10 计 10 件', () => {
    const f = makeRunner('demo', '2026-10-18T02:00:00Z', '陈晓', 'demo-warehouse');
    const ship = f.state.fulfillment.shipments[0];
    const lineId = ship.lines[0].lineId;
    const prodId = ship.lines[0].productionId;

    f.state.fulfillment.packing = [
      { id: 'p-lot', shipmentId: ship.id, lineId, productionId: prodId, carton: 'LOT1-2026', quantity: 500, netWeight: 480, grossWeight: 540, volume: 5, note: '' },
    ];
    expect(draftCustomsDeclaration(f.state, ship).packages).toBe(1);

    f.state.fulfillment.packing = [
      { id: 'p-range', shipmentId: ship.id, lineId, productionId: prodId, carton: 'CTN01-10', quantity: 450, netWeight: 430, grossWeight: 480, volume: 4.5, note: '' },
      { id: 'p-tail', shipmentId: ship.id, lineId, productionId: prodId, carton: 'CTN10', quantity: 50, netWeight: 50, grossWeight: 60, volume: 0.5, note: '' },
    ];
    expect(draftCustomsDeclaration(f.state, ship).packages).toBe(10);
  });
});

describe('Wave 33 P1-3: 索样分批寄出整数刻度防开票死锁与停用/冻结/闭单门禁', () => {
  function sampleFixture() {
    const f = makeRunner('empty', '2026-11-04T02:00:00Z', '业务-王', 'sales');
    const s = f.state;
    s.customers.push(
      { id: 'c1', name: 'Nordic Wear AB', code: 'C1', country: 'SE', city: '', industry: '', owner: '业务-王', ownerId: 'sales', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' },
      { id: 'c-arch', name: 'Archived Co', code: 'C2', country: 'SE', city: '', industry: '', owner: '业务-王', ownerId: 'sales', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' },
      { id: 'c-hold', name: 'Held Co', code: 'C3', country: 'SE', city: '', industry: '', owner: '业务-王', ownerId: 'sales', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' },
    );
    s.market.relations.push(
      { id: 'rel-c1', kind: 'customer', customerId: 'c1', supplierId: '', name: 'Nordic Wear AB', status: 'active' } as any,
      { id: 'rel-arch', kind: 'customer', customerId: 'c-arch', supplierId: '', name: 'Archived Co', status: 'archived' } as any,
      { id: 'rel-hold', kind: 'customer', customerId: 'c-hold', supplierId: '', name: 'Held Co', status: 'active', hold: { reason: '逾期欠款', at: f.ctx.now, actor: '财务' } } as any,
    );
    s.orders.push(
      { id: 'ord-open', code: 'SO-OPEN', customerId: 'c1', customer: 'Nordic Wear AB', type: 'fabric', currency: 'USD', amount: 1000, governance: { status: 'approved', contract: { kind: 'external' }, rounds: [], effectiveVersion: 1 } } as any,
      { id: 'ord-cancel', code: 'SO-CANCEL', customerId: 'c1', customer: 'Nordic Wear AB', type: 'fabric', currency: 'USD', amount: 1000, governance: { status: 'cancelled', contract: { kind: 'external' }, rounds: [], effectiveVersion: 1 } } as any,
      { id: 'ord-void', code: 'SO-VOID', customerId: 'c1', customer: 'Nordic Wear AB', type: 'fabric', currency: 'USD', amount: 1000, governance: { status: 'void', contract: { kind: 'external' }, rounds: [], effectiveVersion: 0 } } as any,
      { id: 'ord-pending-cancel', code: 'SO-PC', customerId: 'c1', customer: 'Nordic Wear AB', type: 'fabric', currency: 'USD', amount: 1000, governance: { status: 'approved', contract: { kind: 'external' }, rounds: [], effectiveVersion: 1, cancellation: { id: 'c-1', status: 'pending', reason: '取消', requesterId: 'sales', requesterName: '业务-王', requestedAt: f.ctx.now, reviewerIds: ['mgr'] } } } as any,
    );
    s.files.push({ id: 'inv-file', name: 'sample-fee.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k', createdAt: f.ctx.now });
    const meterSampleId = f.run({
      type: 'fulfillment.samples.create',
      payload: { name: '羊绒双面呢', category: '面料', form: '米样', quantity: 5, unit: '米', location: 'A1', size: '', color: 'Navy', source: { kind: 'manual', description: '库存样' }, fileIds: [], note: '' },
    }).id;
    return {
      ctx: { ...f.ctx, can: (scope: string) => scope === 'products:write' || scope === 'sample:room:write' },
      run: (command: { type: string; payload: unknown }, override: Partial<MistContext> = {}) =>
        f.run(command, { can: (scope: string) => scope === 'products:write' || scope === 'sample:room:write', ...override }),
      meterSampleId,
      get state() {
        return f.state;
      },
    };
  }

  it('0.1 米 + 0.7 米分批寄出精准等于 0.8 米自动完结并成功开具样品费发票，0.1 + 0.6999 仍保持待寄出', () => {
    const f = sampleFixture();
    const id = f.run({
      type: 'sample.request.save',
      payload: { customerId: 'c1', description: '羊绒双面呢米样', quantity: 0.8, unit: '米', recipient: 'Anna', address: 'Stockholm', neededBy: '2026-11-10', feeAmount: 50, feeCurrency: 'USD' },
    }).id;

    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.meterSampleId, quantity: 0.1, complete: false } });
    let req = readSampleRequests(f.state).find(r => r.id === id)!;
    expect(sampleRequestSent(req)).toBe(0.1);
    expect(req.state).toBe('open');

    // 原实现 0.1 + 0.7 = 0.7999999999999999 < 0.8 会卡死在 open，导致开票 422
    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.meterSampleId, quantity: 0.7, complete: false } });
    req = readSampleRequests(f.state).find(r => r.id === id)!;
    expect(sampleRequestSent(req)).toBe(0.8);
    expect(req.state).toBe('sent');

    const { invoiceId } = f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-08', due: '2026-12-01', fileIds: ['inv-file'] } });
    expect(f.state.invoices.find((i: any) => i.id === invoiceId)).toMatchObject({ sampleRequestId: id, amount: 50, currency: 'USD', financeStatus: 'pending' });

    // 验证 0.1 + 0.6999 = 0.7999 < 0.8 不会误判完结，且 0.3333 + 0.3333 + 0.3334 = 1 精确完结
    const idShort = f.run({
      type: 'sample.request.save',
      payload: { customerId: 'c1', description: '差 0.0001 米测试', quantity: 0.8, unit: '米', recipient: 'Anna', address: 'Stockholm', neededBy: '2026-11-10' },
    }).id;
    f.run({ type: 'sample.request.fulfill', payload: { id: idShort, sampleId: f.meterSampleId, quantity: 0.1, complete: false } });
    f.run({ type: 'sample.request.fulfill', payload: { id: idShort, sampleId: f.meterSampleId, quantity: 0.6999, complete: false } });
    expect(readSampleRequests(f.state).find(r => r.id === idShort)!.state).toBe('open');
    expect(sampleRequestSent(readSampleRequests(f.state).find(r => r.id === idShort)!)).toBe(0.7999);

    const idThree = f.run({
      type: 'sample.request.save',
      payload: { customerId: 'c1', description: '三批合计 1 米', quantity: 1, unit: '米', recipient: 'Anna', address: 'Stockholm', neededBy: '2026-11-10' },
    }).id;
    f.run({ type: 'sample.request.fulfill', payload: { id: idThree, sampleId: f.meterSampleId, quantity: 0.3333, complete: false } });
    f.run({ type: 'sample.request.fulfill', payload: { id: idThree, sampleId: f.meterSampleId, quantity: 0.3333, complete: false } });
    expect(readSampleRequests(f.state).find(r => r.id === idThree)!.state).toBe('open');
    f.run({ type: 'sample.request.fulfill', payload: { id: idThree, sampleId: f.meterSampleId, quantity: 0.3334, complete: false } });
    const reqThree = readSampleRequests(f.state).find(r => r.id === idThree)!;
    expect(sampleRequestSent(reqThree)).toBe(1);
    expect(reqThree.state).toBe('sent');
  });

  it('新建与改绑客户/订单严格执行停用/冻结/闭单门禁，且不误拦未改客户/订单的备注编辑', () => {
    const f = sampleFixture();
    const base = { customerId: 'c1', description: '米样', quantity: 1, unit: '米', recipient: 'Anna', address: 'Stockholm', neededBy: '2026-11-10' };

    // 新建门禁
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, customerId: 'c-arch' } })).toThrow('客户已停用，不能新建索样申请');
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, customerId: 'c-hold' } })).toThrow(/往来已冻结.*逾期欠款/);
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, orderId: 'ord-cancel' } })).toThrow('已取消');
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, orderId: 'ord-void' } })).toThrow('已作废');
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, orderId: 'ord-pending-cancel' } })).toThrow('取消审批中');

    // 正常新建（绑定在手订单 ord-open）
    const id = f.run({ type: 'sample.request.save', payload: { ...base, orderId: 'ord-open' } }).id;

    // 编辑改绑到停用客户、冻结客户、关闭订单均须严格拦截且原子不改写状态
    const savedSnap = structuredClone(f.state);
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, id, customerId: 'c-arch', orderId: undefined } })).toThrow('客户已停用，不能关联索样申请');
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, id, customerId: 'c-hold', orderId: undefined } })).toThrow(/往来已冻结.*逾期欠款/);
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, id, orderId: 'ord-cancel' } })).toThrow('已取消');
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, id, orderId: 'ord-void' } })).toThrow('已作废');
    expect(() => f.run({ type: 'sample.request.save', payload: { ...base, id, orderId: 'ord-pending-cancel' } })).toThrow('取消审批中');
    expect(f.state).toEqual(savedSnap);

    // 原客户后续被停用+冻结、原订单后续被取消：只改备注/收件人/地址不改客户与订单，必须放行
    const relC1 = f.state.market.relations.find((r: any) => r.id === 'rel-c1')!;
    relC1.status = 'archived';
    relC1.hold = { reason: '事后冻结', at: f.ctx.now, actor: '财务' };
    f.state.orders.find((o: any) => o.id === 'ord-open')!.governance.status = 'cancelled';

    f.run({ type: 'sample.request.save', payload: { ...base, id, orderId: 'ord-open', note: '更新收件电话与备注', recipient: 'Anna B.' } });
    expect(readSampleRequests(f.state).find(r => r.id === id)).toMatchObject({ customerId: 'c1', orderId: 'ord-open', note: '更新收件电话与备注', recipient: 'Anna B.' });

    // 解绑已取消订单（客户未变、orderId 清空）同样放行
    f.run({ type: 'sample.request.save', payload: { ...base, id, orderId: '', note: '解绑已取消订单' } });
    const detached = readSampleRequests(f.state).find(r => r.id === id)!;
    expect(detached.orderId).toBeUndefined();
    expect(detached.note).toBe('解绑已取消订单');
  });
});

describe('Wave 33 P2-1: rfq.update 与 rfq.reopen 交期倒挂与已结案开发案拦截', () => {
  function rfqFixture() {
    const f = makeRunner('demo', '2026-10-18T02:00:00Z', '顾言', 'demo-sales');
    const sup = (name: string) => f.state.market.suppliers.find((s: any) => s.name === name)!.id;
    const baseInput = {
      orderId: 'SO-G-2026-018',
      lineId: 'SO-G-2026-018-line-0',
      kind: 'processing',
      description: '羊毛大衣加工',
      quantity: '1000',
      unit: '件',
      currency: 'CNY',
      due: '2026-11-20',
      destination: '嘉兴仓',
      deadline: '2026-10-25',
      supplierIds: [sup('江南成衣'), sup('远山服装')],
    };
    return {
      ctx: f.ctx,
      run: f.run,
      sup,
      baseInput,
      get state() {
        return f.state;
      },
    };
  }

  it('rfq.update 拦截 deadline > due 时间倒挂，且允许 deadline === due', () => {
    const f = rfqFixture();
    const { id } = f.run({ type: 'rfq.save', payload: { input: f.baseInput } });
    const before = structuredClone(f.state);

    // 截止日晚于原交期 / 提前交期早于截止日均拦截且原子不变更
    expect(() => f.run({ type: 'rfq.update', payload: { id, quantity: '1000', due: '2026-11-20', deadline: '2026-11-21', reason: '延长截止' } })).toThrow('报价截止日不能晚于需求交期');
    expect(() => f.run({ type: 'rfq.update', payload: { id, quantity: '1000', due: '2026-10-24', deadline: '2026-10-25', reason: '提前交期' } })).toThrow('报价截止日不能晚于需求交期');
    expect(f.state).toEqual(before);

    // deadline === due 合法边界放行
    f.run({ type: 'rfq.update', payload: { id, quantity: '1000', due: '2026-10-25', deadline: '2026-10-25', reason: '急单同日截止' } });
    expect(readRfqs(f.state).find(r => r.id === id)).toMatchObject({ due: '2026-10-25', deadline: '2026-10-25' });
  });

  it('rfq.reopen 校验 deadline <= due、支持按需传入新 due，并拦截已结案开发案重开', () => {
    const f = rfqFixture();
    const { id } = f.run({ type: 'rfq.save', payload: { input: f.baseInput } });
    f.run({ type: 'rfq.cancel', payload: { id, reason: '暂缓下单' } });
    const cancelledSnap = structuredClone(f.state);

    // 不传 due：新 deadline > 原 due (2026-11-20) -> 拦截且保持 cancelled
    expect(() => f.run({ type: 'rfq.reopen', payload: { id, reason: '重开', deadline: '2026-11-21' } })).toThrow('报价截止日不能晚于需求交期');
    // 传非法 due -> 格式校验拦截
    expect(() => f.run({ type: 'rfq.reopen', payload: { id, reason: '重开', deadline: '2026-10-28', due: '2026-02-31' } })).toThrow('需求交期格式无效');
    // 传新 due 但仍倒挂 -> 拦截
    expect(() => f.run({ type: 'rfq.reopen', payload: { id, reason: '重开', deadline: '2026-11-30', due: '2026-11-29' } })).toThrow('报价截止日不能晚于需求交期');
    expect(f.state).toEqual(cancelledSnap);

    // 按需传入新 due 且 deadline <= due -> 成功重开并更新 due 与 deadline
    f.run({ type: 'rfq.reopen', payload: { id, reason: '顺延交期重开', deadline: '2026-11-25', due: '2026-12-10' } });
    const reopened = readRfqs(f.state).find(r => r.id === id)!;
    expect(reopened).toMatchObject({ state: 'open', deadline: '2026-11-25', due: '2026-12-10' });
    expect(reopened.cancelled).toBeUndefined();
    expect(reopened.changes?.at(-1)?.note).toContain('2026-11-20 → 2026-12-10');

    // 开发案询价：开发案结案后禁止重开，未结案时可正常重开
    const dev = { id: 'dev-w33', code: 'DV-W33', name: '双面呢开发', values: { domain: 'fabric' }, closure: undefined as any };
    (f.state.devs as any[]).push(dev);
    const devRfqId = f.run({
      type: 'rfq.save',
      payload: {
        input: {
          devId: 'dev-w33',
          orderId: '',
          lineId: '',
          kind: 'material',
          materialKind: 'greige',
          description: '坯布打样询价',
          quantity: 50,
          unit: '米',
          currency: 'CNY',
          due: '2026-11-20',
          destination: '嘉兴',
          deadline: '2026-10-25',
          supplierIds: [f.sup('华盛毛纺'), f.sup('江南成衣')],
        },
      },
    }).id;
    f.run({ type: 'rfq.cancel', payload: { id: devRfqId, reason: '等待方案调整' } });

    // 开发案结案 -> 拦截重开且保持 cancelled
    const devRef = f.state.devs.find((d: any) => d.id === 'dev-w33')!;
    devRef.closure = { outcome: 'dropped', reason: '取消开发', at: f.ctx.now, actor: '顾言' };
    const closedSnap = structuredClone(f.state);
    expect(() => f.run({ type: 'rfq.reopen', payload: { id: devRfqId, reason: '误尝试重开', deadline: '2026-10-28' } })).toThrow('开发案已结案，不能再询价');
    expect(f.state).toEqual(closedSnap);

    // 若开发案未结案，允许重开（含传入空白 due 保持原交期）
    devRef.closure = undefined;
    f.run({ type: 'rfq.reopen', payload: { id: devRfqId, reason: '恢复开发询价', deadline: '2026-10-28', due: '   ' } });
    expect(readRfqs(f.state).find(r => r.id === devRfqId)).toMatchObject({ state: 'open', deadline: '2026-10-28', due: '2026-11-20' });

    // 开发案已被移除（不存在）-> 拦截重开
    f.run({ type: 'rfq.cancel', payload: { id: devRfqId, reason: '再次取消' } });
    f.state.devs = f.state.devs.filter((d: any) => d.id !== 'dev-w33');
    expect(() => f.run({ type: 'rfq.reopen', payload: { id: devRfqId, reason: '尝试重开孤儿开发询价', deadline: '2026-10-28' } })).toThrow('开发案不存在');

    // 关联订单已取消 -> 仍被 assertMistOrderOpen 拦截
    f.run({ type: 'rfq.cancel', payload: { id, reason: '订单将取消' } });
    f.state.orders.find((o: any) => o.id === 'SO-G-2026-018')!.governance = { status: 'cancelled', contract: { kind: 'external' }, rounds: [], effectiveVersion: 1 };
    expect(() => f.run({ type: 'rfq.reopen', payload: { id, reason: '尝试重开已取消订单询价', deadline: '2026-11-25', due: '2026-12-10' } })).toThrow('已取消');
  });
});
