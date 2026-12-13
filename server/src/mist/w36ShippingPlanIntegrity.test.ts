import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from '../shared/mistWorkspace';
import {
  createShippingPlanAvailabilityIndex,
  readShippingPlans,
  shippingPlanLineAvailableQty,
  shippingPlanLineStats,
  shippingPlanReadiness,
} from '../shared/mistShippingPlan';

function makeFixture() {
  let seq = 1;
  const ctx = (actorId = 'rep-1', actorName = '业务甲'): MistContext => ({
    id: () => `w36-id-${seq++}`,
    now: '2026-12-13T09:00:00Z',
    actorId,
    actorName,
    can: () => true,
    members: [
      { id: 'rep-1', name: '业务甲', active: true, groups: ['fabric', 'garment'] },
      { id: 'reviewer', name: '主管', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] },
    },
  });

  let state = createMistState(ctx(), 'empty');
  state.customers.push({
    id: 'c1',
    code: 'CUS-1',
    name: 'Perlis Brand',
    country: 'US',
    city: '',
    industry: '',
    ownerId: 'rep-1',
    owner: '业务甲',
    grade: '',
    currency: 'USD',
    terms: '',
    incoterm: '',
    categories: '',
    creditLimit: 0,
    since: '',
  });
  state.files.push({
    id: 'contract-file',
    name: 'contract.pdf',
    mimeType: 'application/pdf',
    size: 120,
    storageKey: 'k/contract',
    createdAt: '2026-12-01T00:00:00Z',
  });

  const run = (command: MistCommand, actorId = 'rep-1', actorName = '业务甲') => {
    const out = applyMistCommand(state, command, ctx(actorId, actorName));
    state = out.state;
    return out.result;
  };

  const createApprovedOrder = (opts: {
    poNumber: string;
    style: string;
    name: string;
    qty: number;
    unit?: string;
    mode?: 'sea' | 'air';
    overPercent?: number;
  }) => {
    const created = run({
      type: 'order.create',
      payload: {
        type: 'fabric',
        customerId: 'c1',
        season: 'SS27',
        currency: 'USD',
        due: '2027-02-01',
        ownerId: 'rep-1',
        lines: [
          {
            style: opts.style,
            name: opts.name,
            img: '',
            qty: opts.qty,
            unit: opts.unit || '米',
            price: 10,
          },
        ],
      },
    });
    const orderId = created.orderId!;
    run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId,
        input: {
          kind: 'external',
          poNumber: opts.poNumber,
          confirmationFileIds: ['contract-file'],
          internalPurpose: '',
          receiver: '',
          quantityBasis: 'total',
          quantityBasisNote: '按条目总量核验',
          paymentMethod: 'TT',
          depositPercent: 0,
          preShipmentPercent: 0,
          paymentNote: 'TT 30 天',
          incoterm: 'FOB',
          deliveryPlace: '上海',
          ...(opts.overPercent !== undefined ? { overPercent: opts.overPercent } : {}),
        },
      },
    });
    run({ type: 'order.governance.submit', payload: { orderId } });
    run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准主单' } }, 'reviewer', '主管');
    state.orders.find(o => o.id === orderId)!.handoffAt = '2026-12-02T00:00:00Z';
    run({
      type: 'fulfillment.shipments.sourceTerms',
      payload: {
        orderId,
        consignee: 'Perlis HQ',
        consigneePerShipment: true,
        partialAllowed: true,
        mode: opts.mode || 'air',
        confirmedAt: '2026-12-10',
        evidence: `合同 ${opts.poNumber}`,
      },
    });
    const lineId = state.orderLines.find(l => l.orderId === orderId)!.id;
    return { orderId, lineId };
  };

  const addBranch = (opts: {
    id: string;
    orderId: string;
    lineId: string;
    factory: string;
    qty: number;
    completed?: number;
    sourcePurchaseId?: string;
  }) => {
    const order = state.orders.find(o => o.id === opts.orderId)!;
    const line = state.orderLines.find(l => l.id === opts.lineId)!;
    state.productions.push({
      id: opts.id,
      code: `PR-${opts.id.toUpperCase()}`,
      orderId: opts.orderId,
      lineId: opts.lineId,
      ...(opts.sourcePurchaseId ? { sourcePurchaseId: opts.sourcePurchaseId } : {}),
      order: order.code,
      name: line.name,
      factory: opts.factory,
      qty: opts.qty,
      due: '2026-12-25',
      pct: opts.completed ? 100 : 40,
      img: '',
      col: opts.completed ? 'done' : 'make',
    });
    if (opts.completed && opts.completed > 0) {
      state.fulfillment.productionFacts.push({
        productionId: opts.id,
        sizes: [],
        revision: 1,
        completion: {
          id: `comp-${opts.id}`,
          quantity: opts.completed,
          sizeQuantities: [],
          date: '2026-12-10',
          at: '2026-12-10T10:00:00Z',
          actor: '跟单',
          evidence: '完工单',
          fileIds: [],
        },
      });
    }
  };

  const oA = createApprovedOrder({ poNumber: 'PO-A', style: 'FAB-A', name: '全棉斜纹', qty: 1000, mode: 'air', overPercent: 5 });
  const oB = createApprovedOrder({ poNumber: 'PO-B', style: 'FAB-B', name: '弹力府绸', qty: 800, mode: 'air' });
  const oC = createApprovedOrder({ poNumber: 'PO-C', style: 'FAB-C', name: '亚麻平纹', qty: 500, mode: 'air' });

  addBranch({ id: 'pa1', orderId: oA.orderId, lineId: oA.lineId, factory: '华泰染厂', qty: 600, completed: 600, sourcePurchaseId: 'po-pa1' });
  addBranch({ id: 'pa2', orderId: oA.orderId, lineId: oA.lineId, factory: '东华织厂', qty: 400, completed: 400, sourcePurchaseId: 'po-pa2' });
  addBranch({ id: 'pb1', orderId: oB.orderId, lineId: oB.lineId, factory: '宏远织造', qty: 800, sourcePurchaseId: 'po-pb1' });
  addBranch({ id: 'pc1', orderId: oC.orderId, lineId: oC.lineId, factory: '盛达染厂', qty: 500, completed: 500, sourcePurchaseId: 'po-pc1' });

  return {
    get state() { return state; },
    set state(next: MistState) { state = next; },
    run,
    createApprovedOrder,
    oA,
    oB,
    oC,
    addBranch,
  };
}

describe('Wave 36 Track 2：出运计划防错绑、部分转单余量守恒与前后端就绪度同源', () => {
  it('防错绑：拒绝 0 条明细重合的无关出运单、拒绝跨生产分支错绑、拒绝超计划数量转出，且原计划保持 planned 不被误销', () => {
    const f = makeFixture();
    const planRes = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-15',
        consignee: 'PT. DAESE',
        portOfDischarge: 'Jakarta',
        mode: 'air',
        lines: [
          { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 500 },
          { orderId: f.oB.orderId, lineId: f.oB.lineId, productionId: 'pb1', quantity: 400 },
        ],
        note: '首批空运计划',
      },
    });
    const planId = planRes.id!;

    // 1) 同客户同板块但 0 重合（PO-C）试图借用 shippingPlanId -> 严拒
    expect(() =>
      f.run({
        type: 'fulfillment.shipments.save',
        payload: {
          shippingPlanId: planId,
          consignee: 'PT. DAESE',
          mode: 'air',
          portOfLoading: '上海',
          portOfDischarge: 'Jakarta',
          incoterm: 'FOB',
          plannedDate: '2027-01-15',
          booking: '',
          lines: [{ orderId: f.oC.orderId, lineId: f.oC.lineId, productionId: 'pc1', quantity: 200, factoryConfirmedAt: '2026-12-10' }],
          note: '',
          fileIds: [],
        },
      }),
    ).toThrow(/没有重合条目/);
    const planAfterBad1 = readShippingPlans(f.state).find(p => p.id === planId)!;
    expect(planAfterBad1.state).toBe('planned');
    expect(planAfterBad1.shipmentId).toBeUndefined();

    // 2) 同订单条目但不同生产分支（计划定 pa1，出运发 pa2）-> 严拒
    expect(() =>
      f.run({
        type: 'fulfillment.shipments.save',
        payload: {
          shippingPlanId: planId,
          consignee: 'PT. DAESE',
          mode: 'air',
          portOfLoading: '上海',
          portOfDischarge: 'Jakarta',
          incoterm: 'FOB',
          plannedDate: '2027-01-15',
          booking: '',
          lines: [{ orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa2', quantity: 200, factoryConfirmedAt: '2026-12-10' }],
          note: '',
          fileIds: [],
        },
      }),
    ).toThrow(/没有重合条目/);
    expect(readShippingPlans(f.state).find(p => p.id === planId)?.state).toBe('planned');

    // 3) 同一计划明细转出数量超过计划原定数量（550 > 500）-> 严拒
    expect(() =>
      f.run({
        type: 'fulfillment.shipments.save',
        payload: {
          shippingPlanId: planId,
          consignee: 'PT. DAESE',
          mode: 'air',
          portOfLoading: '上海',
          portOfDischarge: 'Jakarta',
          incoterm: 'FOB',
          plannedDate: '2027-01-15',
          booking: '',
          lines: [{ orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 550, factoryConfirmedAt: '2026-12-10' }],
          note: '',
          fileIds: [],
        },
      }),
    ).toThrow(/超过出运计划对应条目的计划数量/);
    expect(readShippingPlans(f.state).find(p => p.id === planId)?.state).toBe('planned');
    expect(readShippingPlans(f.state)).toHaveLength(1);
  });

  it('部分条目转单余量守恒：PO-A 600 先发、未完工 PO-B 400 自动生成保留全部船期/收货方/目的港/运输方式/备注的 planned 余量计划', () => {
    const f = makeFixture();
    const planRes = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-18',
        consignee: 'PT. DAESE',
        portOfDischarge: 'Jakarta',
        mode: 'air',
        lines: [
          { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 600, note: 'PO-A 已齐' },
          { orderId: f.oB.orderId, lineId: f.oB.lineId, productionId: 'pb1', quantity: 400, note: 'PO-B 在产' },
        ],
        note: '客户指定雅加达空运',
      },
    });
    const origId = planRes.id!;

    // 仅将已完工的 PO-A 600 转为正式出运单
    const shpRes = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: origId,
        consignee: 'PT. DAESE',
        mode: 'air',
        portOfLoading: '上海浦东',
        portOfDischarge: 'Jakarta',
        incoterm: 'FOB',
        plannedDate: '2027-01-18',
        booking: '',
        lines: [{ orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 600, factoryConfirmedAt: '2026-12-10' }],
        note: '客户指定雅加达空运',
        fileIds: [],
      },
    });

    const plans = readShippingPlans(f.state);
    expect(plans).toHaveLength(2);

    const converted = plans.find(p => p.id === origId)!;
    expect(converted.state).toBe('converted');
    expect(converted.shipmentId).toBe(shpRes.id);
    expect(converted.lines).toEqual([
      { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 600, note: 'PO-A 已齐' },
    ]);

    const remainder = plans.find(p => p.id !== origId)!;
    expect(remainder.state).toBe('planned');
    expect(remainder.code).toMatch(/^SPL-\d{4}-\d{3}$/);
    expect(remainder.code).not.toBe(converted.code);
    expect(remainder.customerId).toBe(converted.customerId);
    expect(remainder.customer).toBe(converted.customer);
    expect(remainder.domain).toBe(converted.domain);
    expect(remainder.targetDate).toBe('2027-01-18');
    expect(remainder.consignee).toBe('PT. DAESE');
    expect(remainder.portOfDischarge).toBe('Jakarta');
    expect(remainder.mode).toBe('air');
    expect(remainder.note).toBe('客户指定雅加达空运');
    expect(remainder.ownerId).toBe('rep-1');
    expect(remainder.ownerName).toBe('业务甲');
    expect(remainder.sourcePlanId).toBe(converted.id);
    expect(remainder.sourcePlanCode).toBe(converted.code);
    expect(remainder.lines).toEqual([
      { orderId: f.oB.orderId, lineId: f.oB.lineId, productionId: 'pb1', quantity: 400, note: 'PO-B 在产' },
    ]);

    // 守恒核验：PO-A 已发 600 / 计划 0；PO-B 已发 0 / 计划 400（绝不蒸发）
    expect(shippingPlanLineStats(f.state, f.oA.lineId)).toMatchObject({ shipped: 600, planned: 0 });
    expect(shippingPlanLineStats(f.state, f.oB.lineId)).toMatchObject({ shipped: 0, planned: 400, remaining: 400 });

    // 修改既有已关联出运单若替换成 0 重合明细（即使省略 shippingPlanId）同样拒绝
    expect(() =>
      f.run({
        type: 'fulfillment.shipments.save',
        payload: {
          id: shpRes.id,
          consignee: 'PT. DAESE',
          mode: 'air',
          portOfLoading: '上海浦东',
          portOfDischarge: 'Jakarta',
          incoterm: 'FOB',
          plannedDate: '2027-01-18',
          booking: '',
          lines: [{ orderId: f.oC.orderId, lineId: f.oC.lineId, productionId: 'pc1', quantity: 100, factoryConfirmedAt: '2026-12-10' }],
          note: '',
          fileIds: [],
        },
      }),
    ).toThrow(/没有重合条目/);
  });

  it('部分数量转单精确余量守恒（含 4 位小数防浮点漂移）、取消首票不双倍膨胀、全量转出余量计划不生空计划', () => {
    const f = makeFixture();
    // 故意使用二进制浮点易漂移小数：100.3 - 33.1 = 67.2（IEEE754 直接减得 67.19999999999999）
    const planRes = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-20',
        consignee: 'SWISS GARMENTS',
        portOfDischarge: 'Alexandria',
        mode: 'air',
        lines: [{ orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 100.3 }],
      },
    });
    const origId = planRes.id!;

    const shp1 = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: origId,
        consignee: 'SWISS GARMENTS',
        mode: 'air',
        portOfLoading: '上海',
        portOfDischarge: 'Alexandria',
        incoterm: 'FOB',
        plannedDate: '2027-01-20',
        booking: '',
        lines: [{ orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 33.1, factoryConfirmedAt: '2026-12-10' }],
        note: '',
        fileIds: [],
      },
    });

    const converted = readShippingPlans(f.state).find(p => p.id === origId)!;
    const remainder = readShippingPlans(f.state).find(p => p.id !== origId)!;
    expect(converted.lines[0].quantity).toBe(33.1);
    expect(remainder.lines[0].quantity).toBe(67.2);
    expect(shippingPlanLineStats(f.state, f.oA.lineId)).toMatchObject({ shipped: 33.1, planned: 67.2 });

    // 取消首票出运单：原计划按已转 33.1 恢复为 planned，与余量计划 67.2 严格守恒合计 100.3（不膨胀成 167.5）
    f.run({ type: 'fulfillment.shipments.cancel', payload: { id: shp1.id!, reason: '改航班' } });
    const restoredOrig = readShippingPlans(f.state).find(p => p.id === origId)!;
    expect(restoredOrig.state).toBe('planned');
    expect(restoredOrig.shipmentId).toBeUndefined();
    expect(shippingPlanLineStats(f.state, f.oA.lineId)).toMatchObject({ shipped: 0, planned: 100.3 });

    // 将余量计划全量转出（67.2）-> 不再生成新的空余量计划
    const countBeforeFull = readShippingPlans(f.state).length;
    f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: remainder.id,
        consignee: 'SWISS GARMENTS',
        mode: 'air',
        portOfLoading: '上海',
        portOfDischarge: 'Alexandria',
        incoterm: 'FOB',
        plannedDate: '2027-01-20',
        booking: '',
        lines: [{ orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 67.2, factoryConfirmedAt: '2026-12-10' }],
        note: '',
        fileIds: [],
      },
    });
    expect(readShippingPlans(f.state)).toHaveLength(countBeforeFull);
    expect(readShippingPlans(f.state).find(p => p.id === remainder.id)?.state).toBe('converted');
    expect(shippingPlanLineStats(f.state, f.oA.lineId)).toMatchObject({ shipped: 67.2, planned: 33.1 });
  });

  it('未指定生产分支的计划行支持由同条目多分支承接并守恒余量，且超额合并转出仍被拦截', () => {
    const f = makeFixture();
    // 计划未指定 productionId，计划 oA 共 500 米
    const planRes = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-22',
        mode: 'air',
        lines: [{ orderId: f.oA.orderId, lineId: f.oA.lineId, quantity: 500 }],
      },
    });
    const planId = planRes.id!;

    // pa1(300) + pa2(250) = 550 > 500 -> 超计划数量被拒
    expect(() =>
      f.run({
        type: 'fulfillment.shipments.save',
        payload: {
          shippingPlanId: planId,
          consignee: 'Perlis HQ',
          mode: 'air',
          portOfLoading: '上海',
          portOfDischarge: 'NYC',
          incoterm: 'FOB',
          plannedDate: '2027-01-22',
          booking: '',
          lines: [
            { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 300, factoryConfirmedAt: '2026-12-10' },
            { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa2', quantity: 250, factoryConfirmedAt: '2026-12-10' },
          ],
          note: '',
          fileIds: [],
        },
      }),
    ).toThrow(/超过出运计划对应条目的计划数量/);

    // pa1(200) + pa2(150) = 350 <= 500 -> 放行，生成 150 余量计划
    f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: planId,
        consignee: 'Perlis HQ',
        mode: 'air',
        portOfLoading: '上海',
        portOfDischarge: 'NYC',
        incoterm: 'FOB',
        plannedDate: '2027-01-22',
        booking: '',
        lines: [
          { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 200, factoryConfirmedAt: '2026-12-10' },
          { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa2', quantity: 150, factoryConfirmedAt: '2026-12-10' },
        ],
        note: '',
        fileIds: [],
      },
    });
    const plans = readShippingPlans(f.state);
    expect(plans).toHaveLength(2);
    expect(plans.find(p => p.id === planId)?.lines).toEqual([{ orderId: f.oA.orderId, lineId: f.oA.lineId, quantity: 350 }]);
    expect(plans.find(p => p.id !== planId)?.lines).toEqual([{ orderId: f.oA.orderId, lineId: f.oA.lineId, quantity: 150 }]);
  });

  it('条目与数量同时部分转单并夹带急单 PO-C：原计划按实际转出收敛，余量计划完整保留剩余数量与未转条目', () => {
    const f = makeFixture();
    const planRes = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-24',
        consignee: 'PT. DAESE',
        portOfDischarge: 'Jakarta',
        mode: 'air',
        lines: [
          { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 600 },
          { orderId: f.oB.orderId, lineId: f.oB.lineId, productionId: 'pb1', quantity: 400 },
        ],
        note: '合票排期',
      },
    });
    const origId = planRes.id!;

    // 本票仅转出 PO-A 250，并顺带拼发急单 PO-C 100
    f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: origId,
        consignee: 'PT. DAESE',
        mode: 'air',
        portOfLoading: '上海',
        portOfDischarge: 'Jakarta',
        incoterm: 'FOB',
        plannedDate: '2027-01-24',
        booking: '',
        lines: [
          { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 250, factoryConfirmedAt: '2026-12-10' },
          { orderId: f.oC.orderId, lineId: f.oC.lineId, productionId: 'pc1', quantity: 100, factoryConfirmedAt: '2026-12-10' },
        ],
        note: '',
        fileIds: [],
      },
    });

    const plans = readShippingPlans(f.state);
    expect(plans).toHaveLength(2);
    const converted = plans.find(p => p.id === origId)!;
    const remainder = plans.find(p => p.id !== origId)!;
    expect(converted.state).toBe('converted');
    expect(converted.lines).toEqual([
      { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 250 },
    ]);
    expect(remainder.state).toBe('planned');
    expect(remainder.mode).toBe('air');
    expect(remainder.lines).toEqual([
      { orderId: f.oA.orderId, lineId: f.oA.lineId, productionId: 'pa1', quantity: 350 },
      { orderId: f.oB.orderId, lineId: f.oB.lineId, productionId: 'pb1', quantity: 400 },
    ]);
    expect(shippingPlanLineStats(f.state, f.oA.lineId)).toMatchObject({ shipped: 250, planned: 350 });
    expect(shippingPlanLineStats(f.state, f.oB.lineId)).toMatchObject({ shipped: 0, planned: 400 });
    expect(shippingPlanLineStats(f.state, f.oC.lineId)).toMatchObject({ shipped: 100, planned: 0 });
  });

  it('红队回归：余量计划按条目真实剩余可排量封顶，防止急单已占满或同票拼发同条目另一分支时生成僵尸/超限余量计划', () => {
    // 场景 (a)：订单行 limit=1000（无溢装），计划 P1 排 pz1:1000；急单 S0 先无计划发走 400；随后 P1 转正式出运 S1 发完剩余 600
    // 累计已发 1000 = limit，剩余可排量为 0 -> 不得生成 400 僵尸余量计划，且取消 S1 时 P1 按已转 600 合法恢复
    const fA = makeFixture();
    const oZ = fA.createApprovedOrder({ poNumber: 'PO-Z1', style: 'FAB-Z1', name: '零溢装布', qty: 1000, mode: 'air', overPercent: 0 });
    fA.addBranch({ id: 'pz1', orderId: oZ.orderId, lineId: oZ.lineId, factory: '一厂', qty: 1000, completed: 1000, sourcePurchaseId: 'po-pz1' });
    fA.addBranch({ id: 'pz2', orderId: oZ.orderId, lineId: oZ.lineId, factory: '二厂', qty: 400, completed: 400, sourcePurchaseId: 'po-pz2' });

    const p1 = fA.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-25',
        mode: 'air',
        lines: [{ orderId: oZ.orderId, lineId: oZ.lineId, productionId: 'pz1', quantity: 1000 }],
      },
    });
    // 急单 S0 未绑计划先发走 pz2:400
    fA.run({
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: 'Perlis HQ',
        mode: 'air',
        portOfLoading: '上海',
        portOfDischarge: 'NYC',
        incoterm: 'FOB',
        plannedDate: '2027-01-20',
        booking: '',
        lines: [{ orderId: oZ.orderId, lineId: oZ.lineId, productionId: 'pz2', quantity: 400, factoryConfirmedAt: '2026-12-10' }],
        note: '',
        fileIds: [],
      },
    });
    // P1 转 S1 发完剩余 600（合计已发 1000 === limit）
    const s1 = fA.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: p1.id,
        consignee: 'Perlis HQ',
        mode: 'air',
        portOfLoading: '上海',
        portOfDischarge: 'NYC',
        incoterm: 'FOB',
        plannedDate: '2027-01-25',
        booking: '',
        lines: [{ orderId: oZ.orderId, lineId: oZ.lineId, productionId: 'pz1', quantity: 600, factoryConfirmedAt: '2026-12-10' }],
        note: '',
        fileIds: [],
      },
    });
    expect(readShippingPlans(fA.state)).toHaveLength(1);
    expect(readShippingPlans(fA.state)[0]).toMatchObject({ id: p1.id, state: 'converted', shipmentId: s1.id });
    expect(readShippingPlans(fA.state)[0].lines).toEqual([{ orderId: oZ.orderId, lineId: oZ.lineId, productionId: 'pz1', quantity: 600 }]);
    expect(shippingPlanLineStats(fA.state, oZ.lineId)).toMatchObject({ limit: 1000, shipped: 1000, planned: 0, remaining: 0 });

    // 取消 S1 后，P1 按实际已转 600 合法恢复为 planned（400 + 600 = 1000 <= limit），不会因历史 1000 超限被误取消
    fA.run({ type: 'fulfillment.shipments.cancel', payload: { id: s1.id!, reason: '改期' } });
    const p1Restored = readShippingPlans(fA.state).find(p => p.id === p1.id)!;
    expect(p1Restored.state).toBe('planned');
    expect(p1Restored.shipmentId).toBeUndefined();
    expect(shippingPlanLineStats(fA.state, oZ.lineId)).toMatchObject({ shipped: 400, planned: 600, remaining: 0 });

    // 场景 (b)：订单行 limit=1000（无溢装），计划 P1 排 pz1:800；转单 S1 同票发 pz1:500 + 同行另一分支 pz2:400（已发 900，条目仅剩 100）
    // 余量计划必须封顶在 100（而非 300），严守 shipped(900) + planned(100) = 1000 <= limit，且新余量计划可正常编辑保存
    const fB = makeFixture();
    const oZ2 = fB.createApprovedOrder({ poNumber: 'PO-Z2', style: 'FAB-Z2', name: '零溢装布二', qty: 1000, mode: 'air', overPercent: 0 });
    fB.addBranch({ id: 'pz1', orderId: oZ2.orderId, lineId: oZ2.lineId, factory: '一厂', qty: 800, completed: 800, sourcePurchaseId: 'po-pz1' });
    fB.addBranch({ id: 'pz2', orderId: oZ2.orderId, lineId: oZ2.lineId, factory: '二厂', qty: 400, completed: 400, sourcePurchaseId: 'po-pz2' });

    const pB = fB.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-26',
        mode: 'air',
        lines: [{ orderId: oZ2.orderId, lineId: oZ2.lineId, productionId: 'pz1', quantity: 800 }],
      },
    });
    fB.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: pB.id,
        consignee: 'Perlis HQ',
        mode: 'air',
        portOfLoading: '上海',
        portOfDischarge: 'NYC',
        incoterm: 'FOB',
        plannedDate: '2027-01-26',
        booking: '',
        lines: [
          { orderId: oZ2.orderId, lineId: oZ2.lineId, productionId: 'pz1', quantity: 500, factoryConfirmedAt: '2026-12-10' },
          { orderId: oZ2.orderId, lineId: oZ2.lineId, productionId: 'pz2', quantity: 400, factoryConfirmedAt: '2026-12-10' },
        ],
        note: '',
        fileIds: [],
      },
    });
    const plansB = readShippingPlans(fB.state);
    expect(plansB).toHaveLength(2);
    const remB = plansB.find(p => p.id !== pB.id)!;
    expect(remB.state).toBe('planned');
    expect(remB.lines).toEqual([{ orderId: oZ2.orderId, lineId: oZ2.lineId, productionId: 'pz1', quantity: 100 }]);
    expect(shippingPlanLineStats(fB.state, oZ2.lineId)).toMatchObject({ limit: 1000, shipped: 900, planned: 100, remaining: 0 });

    // 余量计划绝非锁死僵尸，用户可正常修改备注并保存
    expect(() =>
      fB.run({
        type: 'fulfillment.shippingPlans.save',
        payload: {
          id: remB.id,
          targetDate: '2027-01-30',
          mode: 'air',
          lines: remB.lines,
          note: '确认尾数 100 米发运',
        },
      }),
    ).not.toThrow();
  });

  it('前后端就绪度 100% 同源：claimReturn/质检锁/他票预留/商业借样/跨厂分支/直采收货去重下，索引与直接真源完全一致且绝不虚报绿灯', () => {
    const f = makeFixture();
    // 给 oB 增加第二工厂分支 pb2（挂 po-pb2）
    f.addBranch({ id: 'pb2', orderId: f.oB.orderId, lineId: f.oB.lineId, factory: '顺达织造', qty: 400, sourcePurchaseId: 'po-pb2' });
    // 再建一张无生产分支的直采成品订单 oD
    const createdD = f.run({
      type: 'order.create',
      payload: {
        type: 'fabric',
        customerId: 'c1',
        season: 'SS27',
        currency: 'USD',
        due: '2027-02-01',
        ownerId: 'rep-1',
        lines: [{ style: 'FAB-D', name: '直采成品布', img: '', qty: 500, unit: '米', price: 10 }],
      },
    });
    const oDOrderId = createdD.orderId!;
    f.run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId: oDOrderId,
        input: {
          kind: 'external',
          poNumber: 'PO-D',
          confirmationFileIds: ['contract-file'],
          internalPurpose: '',
          receiver: '',
          quantityBasis: 'total',
          quantityBasisNote: '按条目总量核验',
          paymentMethod: 'TT',
          depositPercent: 0,
          preShipmentPercent: 0,
          paymentNote: 'TT',
          incoterm: 'FOB',
          deliveryPlace: '上海',
        },
      },
    });
    f.run({ type: 'order.governance.submit', payload: { orderId: oDOrderId } });
    f.run({ type: 'order.governance.decide', payload: { id: oDOrderId, decision: 'approved', note: 'ok' } }, 'reviewer', '主管');
    const oDLineId = f.state.orderLines.find(l => l.orderId === oDOrderId)!.id;

    // 1) 客诉退货残次品 claimReturn（600 米）
    f.state.fulfillment.stock.push({
      id: 'st-claim-b',
      sourceKind: 'claimReturn',
      orderId: f.oB.orderId,
      lineId: f.oB.lineId,
      name: '弹力府绸',
      unit: '米',
      quantity: 600,
      available: 600,
      location: 'Q-01',
      owner: '我方货权',
      createdAt: '2026-12-10T00:00:00Z',
    });
    // 2) 另一分支 pb2 现货 500 米（不能算入 pb1）
    f.state.fulfillment.stock.push({
      id: 'st-pb2',
      purchaseId: 'po-pb2',
      orderId: f.oB.orderId,
      lineId: f.oB.lineId,
      name: '弹力府绸',
      unit: '米',
      quantity: 500,
      available: 500,
      location: 'A-02',
      owner: '公司',
      createdAt: '2026-12-10T00:00:00Z',
    });
    // 3) pb1 现货 400 米：质检冻结 60 + 他票出运预留 180 + 商业借样 90 -> 真实可用仅 70 米
    f.state.fulfillment.stock.push({
      id: 'st-pb1',
      purchaseId: 'po-pb1',
      orderId: f.oB.orderId,
      lineId: f.oB.lineId,
      name: '弹力府绸',
      unit: '米',
      quantity: 400,
      available: 250, // 400 - 60(locked) - 90(sampleLoan)
      locked: 60,
      location: 'A-01',
      owner: '公司',
      createdAt: '2026-12-10T00:00:00Z',
      reservations: [
        { id: 'res-1', shipmentId: 'shp-other', orderId: f.oB.orderId, lineId: f.oB.lineId, purpose: '他票锁定', quantity: 180, at: '2026-12-10T00:00:00Z', actor: '后勤' },
        { id: 'res-2', orderId: f.oB.orderId, lineId: f.oB.lineId, purpose: '商业借样', quantity: 90, at: '2026-12-10T00:00:00Z', actor: '业务', sampleLoan: { sampleId: 'sp1', loanId: 'ln1', unit: '米', sourceLocation: 'A-01', returned: 0, owned: true } },
      ],
    });
    // 4) pb1 已被冲回的入库单对应的残留批次（应判为 0）
    f.state.fulfillment.receipts.push({
      id: 'rcpt-rev',
      code: 'RCV-REV',
      purchaseId: 'po-pb1',
      orderId: f.oB.orderId,
      lineId: f.oB.lineId,
      destination: 'warehouse',
      quantity: 300,
      rejected: 0,
      date: '2026-12-10',
      at: '2026-12-10T00:00:00Z',
      actor: '仓库',
      reversed: { at: '2026-12-11T00:00:00Z', actor: '仓库', reason: '误入库冲回' },
    } as any);
    f.state.fulfillment.stock.push({
      id: 'st-rev',
      purchaseId: 'po-pb1',
      receiptId: 'rcpt-rev',
      orderId: f.oB.orderId,
      lineId: f.oB.lineId,
      name: '弹力府绸',
      unit: '米',
      quantity: 300,
      available: 300,
      location: 'A-03',
      owner: '公司',
      createdAt: '2026-12-10T00:00:00Z',
    });
    // 5) 直采成品订单 oD：两笔仓库收货（r1=200 已入库且有 150 冻结，r2=120 尚未建库存批次）-> stockedReceiptIds 去重后 stock=50, directFinished=120 -> max=120（绝不是 200+120=320！）
    f.state.fulfillment.purchases.push({
      id: 'po-direct-d',
      code: 'PO-FIN-D',
      orderId: oDOrderId,
      lineId: oDLineId,
      kind: 'finished',
      state: 'approved',
      supplier: '直采厂',
      name: '直采成品布',
      unit: '米',
      quantity: 500,
      received: 320,
      price: 5,
      currency: 'USD',
      due: '2026-12-20',
      createdAt: '2026-12-01T00:00:00Z',
    } as any);
    f.state.fulfillment.receipts.push(
      { id: 'rcpt-d1', code: 'RCV-D1', purchaseId: 'po-direct-d', orderId: oDOrderId, lineId: oDLineId, destination: 'warehouse', quantity: 200, rejected: 0, date: '2026-12-10', at: '2026-12-10T00:00:00Z', actor: '仓库' } as any,
      { id: 'rcpt-d2', code: 'RCV-D2', purchaseId: 'po-direct-d', orderId: oDOrderId, lineId: oDLineId, destination: 'warehouse', quantity: 120, rejected: 0, date: '2026-12-10', at: '2026-12-10T00:00:00Z', actor: '仓库' } as any,
    );
    f.state.fulfillment.stock.push({
      id: 'st-d1',
      purchaseId: 'po-direct-d',
      receiptId: 'rcpt-d1',
      orderId: oDOrderId,
      lineId: oDLineId,
      name: '直采成品布',
      unit: '米',
      quantity: 200,
      available: 200,
      locked: 150,
      location: 'W-01',
      owner: '公司',
      createdAt: '2026-12-10T00:00:00Z',
    });

    const planPb1 = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-25',
        lines: [{ orderId: f.oB.orderId, lineId: f.oB.lineId, productionId: 'pb1', quantity: 100 }],
      },
    });
    const planPb2 = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-25',
        lines: [{ orderId: f.oB.orderId, lineId: f.oB.lineId, productionId: 'pb2', quantity: 300 }],
      },
    });
    const planDirect = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-25',
        lines: [{ orderId: oDOrderId, lineId: oDLineId, quantity: 150 }],
      },
    });

    const index = createShippingPlanAvailabilityIndex(f.state);

    // 逐项核对：直接调用与前端批量索引调用 100% 完全相等
    expect(shippingPlanLineAvailableQty(f.state, f.oB.lineId, 'pb1')).toBe(70);
    expect(shippingPlanLineAvailableQty(f.state, f.oB.lineId, 'pb1', index)).toBe(70);

    expect(shippingPlanLineAvailableQty(f.state, f.oB.lineId, 'pb2')).toBe(500);
    expect(shippingPlanLineAvailableQty(f.state, f.oB.lineId, 'pb2', index)).toBe(500);

    // 不指定 productionId 时的条目汇总：pb1(70) + pb2(500) = 570（不含 claimReturn 600 与 reversed 300）
    expect(shippingPlanLineAvailableQty(f.state, f.oB.lineId)).toBe(570);
    expect(shippingPlanLineAvailableQty(f.state, f.oB.lineId, undefined, index)).toBe(570);

    // 直采成品去重：max(stock=50, unstockedDirectFinished=120) = 120（绝不重复加 rcpt-d1 的 200）
    expect(shippingPlanLineAvailableQty(f.state, oDLineId)).toBe(120);
    expect(shippingPlanLineAvailableQty(f.state, oDLineId, undefined, index)).toBe(120);

    // 就绪度：planPb1 需 100 而 pb1 仅 70 -> 生产中（绝不虚报绿灯！）
    const p1 = readShippingPlans(f.state).find(p => p.id === planPb1.id)!;
    const p2 = readShippingPlans(f.state).find(p => p.id === planPb2.id)!;
    const pD = readShippingPlans(f.state).find(p => p.id === planDirect.id)!;

    expect(shippingPlanReadiness(f.state, p1)).toEqual({ ready: false, readyLines: 0, totalLines: 1, label: '生产中' });
    expect(shippingPlanReadiness(f.state, p1, index)).toEqual(shippingPlanReadiness(f.state, p1));

    expect(shippingPlanReadiness(f.state, p2)).toEqual({ ready: true, readyLines: 1, totalLines: 1, label: '已完工就绪' });
    expect(shippingPlanReadiness(f.state, p2, index)).toEqual(shippingPlanReadiness(f.state, p2));

    expect(shippingPlanReadiness(f.state, pD)).toEqual({ ready: false, readyLines: 0, totalLines: 1, label: '生产中' });
    expect(shippingPlanReadiness(f.state, pD, index)).toEqual(shippingPlanReadiness(f.state, pD));
  });
});
