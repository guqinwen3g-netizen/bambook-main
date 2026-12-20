import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { fulfillmentCommandPermission } from './mistFulfillment';
import { applyShippingPlanCommand, computeShipmentPlanConversion, releaseShippingPlansForShipment, shippingPlanLineAvailableQty, shippingPlanLineStats, shippingPlanReadiness } from './mistShippingPlan';
import { applyDataScope, scopedTargetViolation } from './mistDataScopeCore';
import { projectState } from '../mist/access';
import { MistRepository } from '../mist/repository';
import { MistPrivateFiles } from '../mist/files';
import { MemoryMistDatabase, testAuthority } from '../mist/__tests__/support';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import type { TokenPayload } from '../auth/service';

function makeFixture() {
  let seq = 1;
  const baseCtx = (actorId = 'rep-1', actorName = '业务甲'): MistContext => ({
    id: () => `id-${seq++}`,
    now: '2026-12-11T09:00:00Z',
    actorId,
    actorName,
    can: () => true,
    members: [
      { id: 'rep-1', name: '业务甲', active: true, groups: ['fabric', 'garment'] },
      { id: 'rep-2', name: '业务乙', active: true, groups: ['fabric', 'garment'] },
      { id: 'reviewer', name: '主管', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] },
    },
  });

  let state = createMistState(baseCtx(), 'empty');
  state.customers.push(
    { id: 'c1', code: 'CUS-1', name: 'Perlis Brand', country: 'US', city: '', industry: '', ownerId: 'rep-1', owner: '业务甲', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' },
    { id: 'c2', code: 'CUS-2', name: 'Nordic Wear', country: 'SE', city: '', industry: '', ownerId: 'rep-2', owner: '业务乙', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' },
  );
  state.files.push({
    id: 'contract-file',
    name: 'contract.pdf',
    mimeType: 'application/pdf',
    size: 100,
    storageKey: 'k/contract',
    createdAt: '2026-12-01T00:00:00Z',
  });

  const run = (command: MistCommand, actorId = 'rep-1', actorName = '业务甲') => {
    const out = applyMistCommand(state, command, baseCtx(actorId, actorName));
    state = out.state;
    return out.result;
  };

  const createApprovedOrder = (opts: {
    type: 'fabric' | 'garment';
    customerId: string;
    ownerId: string;
    ownerName: string;
    currency?: string;
    poNumber: string;
    tradeScope?: 'export' | 'domestic';
    overPercent?: number;
    handoff?: boolean;
    line: { style: string; name: string; qty: number; unit: string; price: number };
  }) => {
    const created = run(
      {
        type: 'order.create',
        payload: {
          type: opts.type,
          customerId: opts.customerId,
          season: 'SS27',
          currency: opts.currency || 'USD',
          due: '2027-02-01',
          ownerId: opts.ownerId,
          ...(opts.tradeScope ? { tradeScope: opts.tradeScope } : {}),
          lines: [
            {
              ...(opts.type === 'garment' ? { fulfillmentMode: 'trims_cmt' as const, cmtIncludedItems: [] } : {}),
              style: opts.line.style,
              name: opts.line.name,
              img: '',
              qty: opts.line.qty,
              unit: opts.line.unit,
              price: opts.line.price,
            },
          ],
        },
      },
      opts.ownerId,
      opts.ownerName,
    );
    const orderId = created.orderId!;
    run(
      {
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
            incoterm: opts.tradeScope === 'domestic' ? '' : 'FOB',
            deliveryPlace: '上海',
            ...(opts.tradeScope ? { tradeScope: opts.tradeScope } : {}),
            ...(opts.overPercent !== undefined ? { overPercent: opts.overPercent } : {}),
          },
        },
      },
      opts.ownerId,
      opts.ownerName,
    );
    run({ type: 'order.governance.submit', payload: { orderId } }, opts.ownerId, opts.ownerName);
    run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准主单' } }, 'reviewer', '主管');
    const order = state.orders.find(o => o.id === orderId)!;
    if (opts.handoff) order.handoffAt = '2026-12-02T00:00:00Z';
    const line = state.orderLines.find(l => l.orderId === orderId)!;
    return { orderId, lineId: line.id };
  };

  const o1 = createApprovedOrder({
    type: 'fabric',
    customerId: 'c1',
    ownerId: 'rep-1',
    ownerName: '业务甲',
    poNumber: 'PO-101',
    overPercent: 5,
    handoff: true,
    line: { style: 'FAB-A', name: '全棉斜纹', qty: 1000, unit: '米', price: 10 },
  });
  const o2 = createApprovedOrder({
    type: 'fabric',
    customerId: 'c1',
    ownerId: 'rep-1',
    ownerName: '业务甲',
    poNumber: 'PO-102',
    handoff: false, // 刻意未交接、未设 shippingTerms，验证生产中订单也可建出运计划
    line: { style: 'FAB-B', name: '弹力府绸', qty: 800, unit: '米', price: 10 },
  });
  const o3 = createApprovedOrder({
    type: 'garment',
    customerId: 'c1',
    ownerId: 'rep-1',
    ownerName: '业务甲',
    poNumber: 'PO-201',
    line: { style: 'COAT-1', name: '羊毛大衣', qty: 200, unit: '件', price: 25 },
  });
  const oOther = createApprovedOrder({
    type: 'fabric',
    customerId: 'c2',
    ownerId: 'rep-2',
    ownerName: '业务乙',
    poNumber: 'PO-999',
    line: { style: 'FAB-X', name: '北欧麻', qty: 300, unit: '米', price: 10 },
  });
  const oDom = createApprovedOrder({
    type: 'fabric',
    customerId: 'c1',
    ownerId: 'rep-1',
    ownerName: '业务甲',
    currency: 'CNY',
    poNumber: 'PO-DOM',
    tradeScope: 'domestic',
    line: { style: 'FAB-D', name: '内销棉', qty: 500, unit: '米', price: 10 },
  });
  const draftCreated = run({
    type: 'order.create',
    payload: {
      type: 'fabric',
      customerId: 'c1',
      season: 'SS27',
      currency: 'USD',
      due: '2027-02-01',
      ownerId: 'rep-1',
      lines: [{ style: 'FAB-DR', name: '未批准布', img: '', qty: 100, unit: '米', price: 10 }],
    },
  });
  const oDraft = { orderId: draftCreated.orderId!, lineId: state.orderLines.find(l => l.orderId === draftCreated.orderId!)!.id };

  // 建立两条生产分支（p1 已完工 1000 米，p2 生产中未完工）
  state.productions.push(
    { id: 'p1', code: 'PR-1', orderId: o1.orderId, lineId: o1.lineId, order: state.orders.find(o => o.id === o1.orderId)!.code, name: '全棉斜纹', factory: '华泰染厂', qty: 1000, due: '2026-12-20', pct: 100, img: '', col: 'done' },
    { id: 'p2', code: 'PR-2', orderId: o2.orderId, lineId: o2.lineId, order: state.orders.find(o => o.id === o2.orderId)!.code, name: '弹力府绸', factory: '宏远织造', qty: 800, due: '2026-12-25', pct: 40, img: '', col: 'make' },
  );
  state.fulfillment.productionFacts.push({
    productionId: 'p1',
    sizes: [],
    revision: 1,
    completion: {
      id: 'comp-1',
      quantity: 1000,
      sizeQuantities: [],
      date: '2026-12-10',
      at: '2026-12-10T10:00:00Z',
      actor: '跟单',
      evidence: '完工单',
      fileIds: [],
    },
  });

  return {
    get state() { return state; },
    set state(next: MistState) { state = next; },
    run,
    baseCtx,
    o1,
    o2,
    o3,
    oOther,
    oDom,
    oDraft,
  };
}

describe('出运计划（Shipping Plans）', () => {
  it('权限声明为业务员与后勤双边协同（orders:write 或 logistics:handle），且允许跨同客户多张生产中/未核对条款的订单建计划（FOB 目的港可留空）', () => {
    expect(
      fulfillmentCommandPermission({
        type: 'fulfillment.shippingPlans.save',
        payload: { targetDate: '2027-01-15', lines: [] },
      }),
    ).toEqual(['orders:write', 'logistics:handle']);
    expect(
      fulfillmentCommandPermission({
        type: 'fulfillment.shippingPlans.cancel',
        payload: { id: 'x' },
      }),
    ).toEqual(['orders:write', 'logistics:handle']);

    const f = makeFixture();
    const res = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-15',
        consignee: 'PT. DAESE',
        mode: 'sea',
        lines: [
          { orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 600 },
          { orderId: f.o2.orderId, lineId: f.o2.lineId, quantity: 400, note: '首批先行' },
        ],
        note: 'FOB 目的港待客确认',
      },
    });

    const plan = f.state.fulfillment.shippingPlans!.find(p => p.id === res.id)!;
    expect(plan).toBeTruthy();
    expect(plan.code).toBe('SPL-2612-001');
    expect(plan.customerId).toBe('c1');
    expect(plan.domain).toBe('fabric');
    expect(plan.portOfDischarge).toBeUndefined();
    expect(plan.consignee).toBe('PT. DAESE');
    expect(plan.state).toBe('planned');
    expect(plan.lines).toHaveLength(2);

    // 备货就绪度：p1 已完工 1000 >= 600，l2 未完工 -> 部分就绪
    expect(shippingPlanReadiness(f.state, plan)).toEqual({
      ready: false,
      readyLines: 1,
      totalLines: 2,
      label: '部分就绪',
    });

    // 剩余可排量（l1 含 5% 溢装上限 1050，已排 600 -> 剩余 450；l2 无溢装 800，已排 400 -> 剩余 400）
    expect(shippingPlanLineStats(f.state, f.o1.lineId)).toMatchObject({ ordered: 1000, limit: 1050, planned: 600, remaining: 450 });
    expect(shippingPlanLineStats(f.state, f.o2.lineId)).toMatchObject({ ordered: 800, limit: 800, planned: 400, remaining: 400 });

    // 修改既有计划不重复计算自身已占量（允许用到 1050 溢装上限）
    f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        id: plan.id,
        targetDate: '2027-01-20',
        consignee: 'SWISS GARMENTS',
        portOfDischarge: 'Jakarta',
        mode: 'sea',
        lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 1050 }],
      },
    });
    const updated = f.state.fulfillment.shippingPlans!.find(p => p.id === plan.id)!;
    expect(updated.targetDate).toBe('2027-01-20');
    expect(updated.consignee).toBe('SWISS GARMENTS');
    expect(updated.portOfDischarge).toBe('Jakarta');
    expect(shippingPlanReadiness(f.state, updated).ready).toBe(false);
  });

  it('校验拦截：未批准、跨客户、跨板块、内外销混装、超剩余可排量', () => {
    const f = makeFixture();
    expect(() =>
      f.run({
        type: 'fulfillment.shippingPlans.save',
        payload: { targetDate: '2027-01-15', lines: [{ orderId: f.oDraft.orderId, lineId: f.oDraft.lineId, quantity: 10 }] },
      }),
    ).toThrow(/审批|批准/);

    expect(() =>
      f.run({
        type: 'fulfillment.shippingPlans.save',
        payload: {
          targetDate: '2027-01-15',
          lines: [
            { orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 100 },
            { orderId: f.oOther.orderId, lineId: f.oOther.lineId, quantity: 100 },
          ],
        },
      }),
    ).toThrow(/不同客户|业务板块/);

    expect(() =>
      f.run({
        type: 'fulfillment.shippingPlans.save',
        payload: {
          targetDate: '2027-01-15',
          lines: [
            { orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 100 },
            { orderId: f.o3.orderId, lineId: f.o3.lineId, quantity: 10 },
          ],
        },
      }),
    ).toThrow(/不同客户|业务板块/);

    expect(() =>
      f.run({
        type: 'fulfillment.shippingPlans.save',
        payload: {
          targetDate: '2027-01-15',
          lines: [
            { orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 100 },
            { orderId: f.oDom.orderId, lineId: f.oDom.lineId, quantity: 100 },
          ],
        },
      }),
    ).toThrow(/内销|外贸/);

    // 先建计划占 600
    f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: '2027-01-15', lines: [{ orderId: f.o2.orderId, lineId: f.o2.lineId, quantity: 600 }] },
    });
    // 再建计划超剩余 200 -> 失败
    expect(() =>
      f.run({
        type: 'fulfillment.shippingPlans.save',
        payload: { targetDate: '2027-01-20', lines: [{ orderId: f.o2.orderId, lineId: f.o2.lineId, quantity: 201 }] },
      }),
    ).toThrow(/超过剩余可排量/);
  });

  it('与正式出运单 SHP-* 双向联动：转出运标记 converted，取消 SHP 自动释放回 planned', () => {
    const f = makeFixture();
    f.run({
      type: 'fulfillment.shipments.sourceTerms',
      payload: {
        orderId: f.o1.orderId,
        consignee: 'Perlis HQ',
        consigneePerShipment: true,
        partialAllowed: true,
        mode: 'sea',
        confirmedAt: '2026-12-10',
        evidence: '主合同',
      },
    });
    const planRes = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-15',
        consignee: 'PT. DAESE',
        mode: 'sea',
        lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 500 }],
      },
    });
    const planId = planRes.id!;

    const shpRes = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: planId,
        consignee: 'PT. DAESE',
        mode: 'sea',
        portOfLoading: '上海',
        portOfDischarge: 'Jakarta',
        incoterm: 'FOB',
        plannedDate: '2027-01-15',
        booking: '',
        lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 500, factoryConfirmedAt: '2026-12-10' }],
        note: '',
        fileIds: [],
      },
    });
    expect(f.state.fulfillment.shippingPlans!.find(p => p.id === planId)).toMatchObject({
      state: 'converted',
      shipmentId: shpRes.id,
    });

    // 已转出运的计划不允许直接取消
    expect(() => f.run({ type: 'fulfillment.shippingPlans.cancel', payload: { id: planId } })).toThrow(/先取消对应出运单/);

    // 取消 SHP-* 后自动释放回 planned
    f.run({ type: 'fulfillment.shipments.cancel', payload: { id: shpRes.id!, reason: '改船期重排' } });
    const released = f.state.fulfillment.shippingPlans!.find(p => p.id === planId)!;
    expect(released.state).toBe('planned');
    expect(released.shipmentId).toBeUndefined();

    // 此时可正常取消计划
    f.run({ type: 'fulfillment.shippingPlans.cancel', payload: { id: planId, reason: '客户取消该批计划' } });
    expect(f.state.fulfillment.shippingPlans!.find(p => p.id === planId)?.state).toBe('cancelled');
  });
});

describe('每票独立收货方（consigneePerShipment）与 CI 外部参考号（externalRef）', () => {
  it('启用 consigneePerShipment 后允许每票指定不同收货方及跨订单合票，未启用时保持强校验', () => {
    const f = makeFixture();
    f.state.fulfillment.productionFacts.push({
      productionId: 'p2',
      sizes: [],
      revision: 1,
      completion: {
        id: 'comp-2',
        quantity: 800,
        sizeQuantities: [],
        date: '2026-12-10',
        at: '2026-12-10T10:00:00Z',
        actor: '跟单',
        evidence: '完工单',
        fileIds: [],
      },
    });
    f.state.orders.find(o => o.id === f.o2.orderId)!.handoffAt = '2026-12-01T00:00:00Z';

    // o1 不启用 consigneePerShipment，强校验拦截不同收货方
    f.run({
      type: 'fulfillment.shipments.sourceTerms',
      payload: {
        orderId: f.o1.orderId,
        consignee: 'Perlis HQ',
        partialAllowed: true,
        mode: 'sea',
        confirmedAt: '2026-12-10',
        evidence: '合同 1',
      },
    });
    expect(() =>
      f.run({
        type: 'fulfillment.shipments.save',
        payload: {
          consignee: 'PT. DAESE',
          mode: 'sea',
          portOfLoading: '上海',
          portOfDischarge: 'Jakarta',
          incoterm: 'FOB',
          plannedDate: '2027-01-15',
          booking: '',
          lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 200, factoryConfirmedAt: '2026-12-10' }],
          note: '',
          fileIds: [],
        },
      }),
    ).toThrow(/收货方或运输方式与来源合同不符/);

    // 启用 o1 与 o2 的 consigneePerShipment 后可按票指定不同收货方并跨订单合票
    f.run({
      type: 'fulfillment.shipments.sourceTerms',
      payload: {
        orderId: f.o1.orderId,
        consignee: 'Perlis HQ',
        consigneePerShipment: true,
        partialAllowed: true,
        mode: 'sea',
        confirmedAt: '2026-12-10',
        evidence: '合同 1（每票指定成衣厂）',
      },
    });
    f.run({
      type: 'fulfillment.shipments.sourceTerms',
      payload: {
        orderId: f.o2.orderId,
        consignee: 'Perlis HQ',
        consigneePerShipment: true,
        partialAllowed: true,
        mode: 'sea',
        confirmedAt: '2026-12-10',
        evidence: '合同 2（每票指定成衣厂）',
      },
    });

    const shp1 = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: 'PT. DAESE',
        mode: 'sea',
        portOfLoading: '上海',
        portOfDischarge: 'Jakarta',
        incoterm: 'FOB',
        plannedDate: '2027-01-15',
        booking: '',
        lines: [
          { orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 200, factoryConfirmedAt: '2026-12-10' },
          { orderId: f.o2.orderId, lineId: f.o2.lineId, productionId: 'p2', quantity: 300, factoryConfirmedAt: '2026-12-10' },
        ],
        note: '',
        fileIds: [],
      },
    });
    const shp2 = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: 'SWISS GARMENTS',
        mode: 'sea',
        portOfLoading: '上海',
        portOfDischarge: 'Alexandria',
        incoterm: 'FOB',
        plannedDate: '2027-01-25',
        booking: '',
        lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 300, factoryConfirmedAt: '2026-12-10' }],
        note: '',
        fileIds: [],
      },
    });
    expect(f.state.fulfillment.shipments.find(s => s.id === shp1.id)?.consignee).toBe('PT. DAESE');
    expect(f.state.fulfillment.shipments.find(s => s.id === shp2.id)?.consignee).toBe('SWISS GARMENTS');

    // CI 外部参考号保存并随签发同步到 MistInvoice
    f.state.files.push({
      id: 'f-ci',
      name: 'CI.pdf',
      mimeType: 'application/pdf',
      size: 100,
      storageKey: 'k/ci',
      createdAt: '2026-12-11T09:00:00Z',
    });
    const docRes = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: shp1.id!,
        orderId: f.o1.orderId,
        type: 'CI',
        number: 'CI-2612-001',
        externalRef: 'PRLS2612005',
        title: '商业发票',
        dueDate: '2027-02-15',
        content: 'Commercial Invoice',
        fileIds: ['f-ci'],
      },
    });
    const doc = f.state.fulfillment.documents.find(d => d.id === docRes.id)!;
    expect(doc.externalRef).toBe('PRLS2612005');

    // 超过 80 字拒绝
    expect(() =>
      f.run({
        type: 'fulfillment.documents.save',
        payload: {
          id: doc.id,
          shipmentId: shp1.id!,
          orderId: f.o1.orderId,
          type: 'CI',
          number: 'CI-2612-001',
          externalRef: 'A'.repeat(81),
          title: '商业发票',
          dueDate: '2027-02-15',
          content: 'Commercial Invoice',
          fileIds: ['f-ci'],
        },
      }),
    ).toThrow(/80/);

    // 签发 CI 时 externalRef 同步写入 MistInvoice
    const issueRes = f.run({ type: 'fulfillment.documents.issue', payload: { id: doc.id } });
    const inv = f.state.invoices.find(i => i.id === issueRes.invoiceId) as MistState['invoices'][number] & { externalRef?: string };
    expect(inv).toBeTruthy();
    expect(inv.externalRef).toBe('PRLS2612005');
  });
});

describe('出运计划行级数据范围与模块读投影', () => {
  it('按组员/主管/无 shipments:read 权限严格过滤 shippingPlans 与事件', () => {
    const f = makeFixture();
    const p1 = f.run(
      {
        type: 'fulfillment.shippingPlans.save',
        payload: { targetDate: '2027-01-15', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 200 }] },
      },
      'rep-1',
      '业务甲',
    );
    const p2 = f.run(
      {
        type: 'fulfillment.shippingPlans.save',
        payload: { targetDate: '2027-01-16', lines: [{ orderId: f.oOther.orderId, lineId: f.oOther.lineId, quantity: 100 }] },
      },
      'rep-2',
      '业务乙',
    );

    // rep-1 仅见自己订单的计划，且直接修改 rep-2 计划会被 scopedTargetViolation 拦截
    const rep1View = applyDataScope(f.state, { userIds: ['rep-1'], teamIds: [] }, 'rep-1');
    expect(rep1View.fulfillment.shippingPlans?.map(p => p.id)).toEqual([p1.id]);
    expect(rep1View.events.some(e => e.entityId === p2.id)).toBe(false);
    expect(
      scopedTargetViolation(f.state, { userIds: ['rep-1'], teamIds: [] }, {
        type: 'fulfillment.shippingPlans.cancel',
        payload: { id: p2.id },
      }),
    ).toEqual({ path: 'fulfillment.shippingPlans', id: p2.id });

    // 主管（包含 rep-1 和 rep-2）可见两者
    const mgrView = applyDataScope(f.state, { userIds: ['mgr', 'rep-1', 'rep-2'], teamIds: [] }, 'mgr');
    expect(mgrView.fulfillment.shippingPlans?.map(p => p.id)).toEqual([p1.id, p2.id]);

    // 缺少 shipments:read 权限时，shippingPlans 与其事件被隐藏
    const noShipActor = { userId: 'rep-1', roles: [], permissions: ['orders:read'], authorizationLoaded: true, departmentIds: [] } as TokenPayload;
    const projected = projectState(f.state, noShipActor, () => createMistState(f.baseCtx(), 'empty')).state;
    expect(projected.fulfillment.shippingPlans).toEqual([]);
    expect(projected.events.some(e => e.entityType === 'shippingPlan')).toBe(false);
  });

  it('取消已关联出运单时若剩余可排量已被新计划占用，原计划不再超额复活为 planned', () => {
    const f = makeFixture();
    f.run({
      type: 'fulfillment.shipments.sourceTerms',
      payload: {
        orderId: f.o1.orderId,
        consignee: 'Perlis HQ',
        consigneePerShipment: true,
        partialAllowed: true,
        mode: 'sea',
        confirmedAt: '2026-12-10',
        evidence: '主合同',
      },
    });
    // o1 上限 1050（含 5% 溢装）；先建计划 P1（700）并全量转为正式出运单 S1（700，P1 -> converted）
    const p1 = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: '2027-01-15', consignee: 'PT. DAESE', mode: 'sea', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 700 }] },
    });
    const s1 = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: p1.id,
        consignee: 'PT. DAESE',
        mode: 'sea',
        portOfLoading: '上海',
        portOfDischarge: 'Jakarta',
        incoterm: 'FOB',
        plannedDate: '2027-01-15',
        booking: '',
        lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 700, factoryConfirmedAt: '2026-12-10' }],
        note: '',
        fileIds: [],
      },
    });
    // 修改 S1 将本票数量下调至 300（不拆余量计划），释放出 750 剩余可排量
    f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        id: s1.id,
        shippingPlanId: p1.id,
        consignee: 'PT. DAESE',
        mode: 'sea',
        portOfLoading: '上海',
        portOfDischarge: 'Jakarta',
        incoterm: 'FOB',
        plannedDate: '2027-01-15',
        booking: '',
        lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 300, factoryConfirmedAt: '2026-12-10' }],
        note: '',
        fileIds: [],
      },
    });
    // 剩余可排量 750，新建计划 P2（700）
    f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: '2027-01-20', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 700 }] },
    });
    // S1 已同步将 P1 数量重算下调为 300；取消 S1 后，P1(300) + P2(700) = 1000 <= 1050，P1 安全恢复为 planned(300) 不超排
    f.run({ type: 'fulfillment.shipments.cancel', payload: { id: s1.id, reason: '客户改期' } });
    const p1After = f.state.fulfillment.shippingPlans!.find(p => p.id === p1.id)!;
    expect(p1After.state).toBe('planned');
    expect(p1After.lines[0].quantity).toBe(300);
    expect(p1After.shipmentId).toBeUndefined();
    expect(shippingPlanLineStats(f.state, f.o1.lineId).planned).toBe(1000);

    // 若订单溢装上限收紧导致 P1(300) + P2(700) = 1000 > 新上限 900，再次转出运并取消时应置 cancelled 而非超额复活
    const s2 = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        shippingPlanId: p1.id,
        consignee: 'PT. DAESE',
        mode: 'sea',
        portOfLoading: '上海',
        portOfDischarge: 'Jakarta',
        incoterm: 'FOB',
        plannedDate: '2027-01-15',
        booking: '',
        lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 300, factoryConfirmedAt: '2026-12-10' }],
        note: '',
        fileIds: [],
      },
    });
    f.state.orderLines.find(l => l.id === f.o1.lineId)!.qty = 800;
    f.run({ type: 'fulfillment.shipments.cancel', payload: { id: s2.id, reason: '收紧后取消' } });
    expect(f.state.fulfillment.shippingPlans!.find(p => p.id === p1.id)!.state).toBe('cancelled');
    expect(shippingPlanLineStats(f.state, f.o1.lineId).planned).toBe(700);
  });

  it('Wave 29 Track 2 (P1-4): 出运计划可用量排除客诉退货、质检冻结、借样与他单锁定，并精准匹配 productionId', () => {
    const f = makeFixture();
    // o2 生产分支 p2 未完工，且挂一条采购合同 po-p2；另设同条目第二生产分支 p2b（po-p2b）
    const p2 = f.state.productions.find(p => p.id === 'p2')!;
    p2.sourcePurchaseId = 'po-p2';
    f.state.productions.push({
      id: 'p2b',
      code: 'PR-2B',
      orderId: f.o2.orderId,
      lineId: f.o2.lineId,
      sourcePurchaseId: 'po-p2b',
      order: p2.order,
      name: p2.name,
      factory: '第二厂',
      qty: 400,
      due: '2026-12-28',
      pct: 50,
      img: '',
      col: 'make',
    });

    const planRes = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-20',
        lines: [{ orderId: f.o2.orderId, lineId: f.o2.lineId, productionId: 'p2', quantity: 300 }],
      },
    });
    const plan = f.state.fulfillment.shippingPlans!.find(p => p.id === planRes.id)!;

    // 1) 仅有客诉退货隔离库存（claimReturn）时，不得计入可用现货
    f.state.fulfillment.stock.push({
      id: 'st-claim',
      sourceKind: 'claimReturn',
      orderId: f.o2.orderId,
      lineId: f.o2.lineId,
      name: '弹力府绸',
      unit: '米',
      quantity: 500,
      available: 500,
      location: 'Q-01',
      owner: '我方货权',
      createdAt: '2026-12-10T00:00:00Z',
    });
    expect(shippingPlanLineAvailableQty(f.state, f.o2.lineId, 'p2')).toBe(0);
    expect(shippingPlanReadiness(f.state, plan)).toMatchObject({ ready: false, readyLines: 0 });

    // 2) 另一生产分支 p2b 的现货（500 米）不得把指定 p2 的计划误判就绪
    f.state.fulfillment.stock.push({
      id: 'st-p2b',
      purchaseId: 'po-p2b',
      orderId: f.o2.orderId,
      lineId: f.o2.lineId,
      name: '弹力府绸',
      unit: '米',
      quantity: 500,
      available: 500,
      location: 'A-02',
      owner: '公司',
      createdAt: '2026-12-10T00:00:00Z',
    });
    expect(shippingPlanLineAvailableQty(f.state, f.o2.lineId, 'p2')).toBe(0);
    expect(shippingPlanLineAvailableQty(f.state, f.o2.lineId, 'p2b')).toBe(500);

    // 3) p2 批次现货 400 米，扣除他单/出运锁定 200 米、借样占用 80 米、质检冻结 50 米 -> 仅剩 70 米，仍不足 300
    f.state.fulfillment.stock.push({
      id: 'st-p2',
      purchaseId: 'po-p2',
      orderId: f.o2.orderId,
      lineId: f.o2.lineId,
      name: '弹力府绸',
      unit: '米',
      quantity: 400,
      available: 270, // 400 - 80(商业借样已扣) - 50(质检冻结已扣)
      locked: 50,
      location: 'A-01',
      owner: '公司',
      createdAt: '2026-12-10T00:00:00Z',
      reservations: [
        { id: 'res-shp', shipmentId: 'shp-other', orderId: f.o2.orderId, lineId: f.o2.lineId, purpose: '他票出运锁定', quantity: 200, at: '2026-12-10T00:00:00Z', actor: '后勤' },
        { id: 'res-loan', orderId: f.o2.orderId, lineId: f.o2.lineId, purpose: '商业内样借出', quantity: 80, at: '2026-12-10T00:00:00Z', actor: '业务', sampleLoan: { sampleId: 'sp1', loanId: 'ln1', unit: '米', sourceLocation: 'A-01', returned: 0, owned: true } },
      ],
    });
    expect(shippingPlanLineAvailableQty(f.state, f.o2.lineId, 'p2')).toBe(70);
    expect(shippingPlanReadiness(f.state, plan).ready).toBe(false);

    // 4) 叠加无批次通用同款现货 250 米 -> p2 可用量 = 70 + 250 = 320 >= 300 -> 就绪
    f.state.fulfillment.stock.push({
      id: 'st-generic',
      sourceKind: 'other',
      orderId: f.o2.orderId,
      lineId: f.o2.lineId,
      name: '弹力府绸',
      unit: '米',
      quantity: 250,
      available: 250,
      location: 'B-01',
      owner: '公司',
      createdAt: '2026-12-10T00:00:00Z',
    });
    expect(shippingPlanLineAvailableQty(f.state, f.o2.lineId, 'p2')).toBe(320);
    expect(shippingPlanReadiness(f.state, plan)).toEqual({ ready: true, readyLines: 1, totalLines: 1, label: '已完工就绪' });

    // 5) 合成数据中 locked 未同步扣减 available 时（quantity=100, available=100, locked=60）也按真实未冻结量 40 计
    f.state.fulfillment.stock = [
      {
        id: 'st-locked-synth',
        purchaseId: 'po-p2',
        orderId: f.o2.orderId,
        lineId: f.o2.lineId,
        name: '弹力府绸',
        unit: '米',
        quantity: 100,
        available: 100,
        locked: 60,
        location: 'A-01',
        owner: '公司',
        createdAt: '2026-12-10T00:00:00Z',
      },
    ];
    expect(shippingPlanLineAvailableQty(f.state, f.o2.lineId, 'p2')).toBe(40);
  });

  it('W59A S2/S3/S5: 服务端 RBAC 强制隔离后勤出运执行、双边出运计划协同、仅业务转正式出运及 QC 禁改尺码/完工', async () => {
    // 1. 命令权限声明精确核对
    for (const logisticsCmd of [
      'fulfillment.shipments.accept',
      'fulfillment.shipments.return',
      'fulfillment.shipments.pack',
      'fulfillment.shipments.updateTransport',
      'fulfillment.shipments.factoryHandover',
      'fulfillment.shipments.factoryHandover.reverse',
      'fulfillment.shipments.ready',
      'fulfillment.shipments.depart',
      'fulfillment.shipments.arrive',
      'fulfillment.shipments.arrive.reverse',
      'fulfillment.shipments.deliver',
      'fulfillment.shipments.deliver.reverse',
    ] as const) {
      expect(fulfillmentCommandPermission({ type: logisticsCmd, payload: {} } as any), logisticsCmd).toBe('logistics:handle');
    }
    for (const salesCmd of [
      'fulfillment.shipments.sourceTerms',
      'fulfillment.shipments.save',
      'fulfillment.shipments.sent',
      'fulfillment.shipments.cancel',
      'fulfillment.production.plan',
      'fulfillment.production.complete',
      'fulfillment.production.complete.reverse',
    ] as const) {
      expect(fulfillmentCommandPermission({ type: salesCmd, payload: {} } as any), salesCmd).toBe('orders:write');
    }

    // 2. 真实 MistRepository 鉴权链路验证（标准 SALES_BASE / LOGISTICS_BASE / QC_BASE / 只读）
    const rootDir = await mkdtemp(path.join(tmpdir(), 'mist-w59a-rbac-'));
    try {
      const f = makeFixture();
      const companyId = '22222222-2222-4222-8222-222222222222';
      const workspaceId = randomUUID();
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      const roleIdsByUser = new Map<string, string[]>();
      const registerUser = (id: string, name: string, permissions: string[], roleIds: string[] = []) => {
        auth.users.set(id, { active: true, permissions });
        roleIdsByUser.set(id, roleIds);
        db.companyMembers.push({ companyId, userId: id, status: 'active' });
        f.state.memberIds = [...new Set([...(f.state.memberIds || []), id])];
        if (!f.state.members?.some(m => m.userId === id)) {
          f.state.members = [...(f.state.members || []), { userId: id, name }];
        }
      };
      registerUser('rep-1', '标准业务员', getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES), [`${SYSTEM_ROLE_IDS.SALES}@${companyId}`]);
      registerUser('logistics-user', '标准后勤', getDefaultScopeListForRole(SYSTEM_ROLE_IDS.LOGISTICS), [`${SYSTEM_ROLE_IDS.LOGISTICS}@${companyId}`]);
      registerUser('qc-user', '标准QC', getDefaultScopeListForRole(SYSTEM_ROLE_IDS.QC), [`${SYSTEM_ROLE_IDS.QC}@${companyId}`]);
      registerUser('viewer-user', '只读人员', ['orders:read', 'shipments:read', 'production:read'], []);
      registerUser('logistics-no-write', '无写权后勤', ['orders:read', 'shipments:read', 'logistics:handle'], [`${SYSTEM_ROLE_IDS.LOGISTICS}@${companyId}`]);

      // 预置一票由业务员提交的按票交接出运单
      f.state.fulfillment.shipments.push({
        id: 'shp-handoff-1',
        code: 'SHP-2612-001',
        customerId: 'c1',
        customer: 'Perlis Brand',
        domain: 'fabric',
        consignee: 'Test Consignee',
        incoterm: 'FOB',
        mode: 'sea',
        portOfLoading: '上海',
        portOfDischarge: '鹿特丹',
        booking: '',
        plannedDate: '2027-01-20',
        state: 'preparing',
        lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 100 }],
        note: '',
        requesterId: 'rep-1',
        requestedBy: '标准业务员',
        fileIds: [],
        handoff: { at: '2026-12-11T09:00:00Z', actor: '标准业务员', scope: true, terms: true, payment: true },
        createdAt: '2026-12-11T09:00:00Z',
        updatedAt: '2026-12-11T09:00:00Z',
      } as any);

      db.workspaces.set(workspaceId, {
        id: workspaceId,
        ownerId: 'rep-1',
        companyId,
        slug: `company@${companyId}`,
        name: '测试公司',
        revision: 0,
        state: f.state,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const repo = new MistRepository(
        db,
        { createMistState, applyMistCommand, mistCommandPermission },
        new MistPrivateFiles(rootDir),
        auth.authorize,
        () => new Date('2026-12-11T09:00:00Z'),
      );
      const actor = (userId: string, displayName: string): TokenPayload => ({
        userId,
        displayName,
        roles: [],
        roleIds: roleIdsByUser.get(userId) ?? [],
        permissions: auth.users.get(userId)!.permissions,
        authorizationLoaded: true,
        departmentIds: [],
        companyId,
      } as unknown as TokenPayload);
      const exec = (userId: string, name: string, command: MistCommand) =>
        repo.execute(actor(userId, name), workspaceId, {
          requestId: randomUUID(),
          expectedRevision: db.workspaces.get(workspaceId)!.revision,
          command,
        } as any);

      // S2: 标准业务员（持 orders:write + shipments:write 但无 logistics:handle）尝试后勤出运操作全部 403
      const salesForbiddenLogisticsCommands: MistCommand[] = [
        { type: 'fulfillment.shipments.accept', payload: { id: 'shp-handoff-1' } },
        { type: 'fulfillment.shipments.return', payload: { id: 'shp-handoff-1', reason: '越权退回' } },
        { type: 'fulfillment.shipments.pack', payload: { id: 'shp-handoff-1', lines: [{ lineId: f.o1.lineId, productionId: 'p1', carton: 'R1', quantity: 100, netWeight: 10, grossWeight: 11, volume: 0.1, note: '' }] } },
        { type: 'fulfillment.shipments.updateTransport', payload: { id: 'shp-handoff-1', booking: 'BK-1', plannedDate: '2027-01-20', note: '' } },
        { type: 'fulfillment.shipments.factoryHandover', payload: { id: 'shp-handoff-1', at: '2026-12-11T08:00:00Z', evidence: '越权交运' } },
        { type: 'fulfillment.shipments.ready', payload: { id: 'shp-handoff-1' } },
        { type: 'fulfillment.shipments.depart', payload: { id: 'shp-handoff-1', at: '2026-12-11T08:30:00Z', evidence: '越权离港', fileIds: [] } },
        { type: 'fulfillment.shipments.arrive', payload: { id: 'shp-handoff-1', at: '2026-12-11T08:30:00Z', evidence: '越权到港' } },
        { type: 'fulfillment.shipments.deliver', payload: { id: 'shp-handoff-1', at: '2026-12-11T08:30:00Z', receiver: '客户', evidence: 'POD', fileIds: [] } },
      ];
      for (const cmd of salesForbiddenLogisticsCommands) {
        await expect(exec('rep-1', '标准业务员', cmd), cmd.type).rejects.toMatchObject({ status: 403 });
      }
      // 缺 shipments:write 的后勤（仅有 logistics:handle）执行后勤出运操作亦被 403 拦截
      await expect(exec('logistics-no-write', '无写权后勤', { type: 'fulfillment.shipments.accept', payload: { id: 'shp-handoff-1' } }))
        .rejects.toMatchObject({ status: 403 });
      // 标准后勤（同时持有 logistics:handle + shipments:write）可正常接手本票
      await expect(exec('logistics-user', '标准后勤', { type: 'fulfillment.shipments.accept', payload: { id: 'shp-handoff-1' } }))
        .resolves.toMatchObject({ receipt: { result: { id: 'shp-handoff-1' } } });

      // S3: 后勤可新建、编辑、取消出运计划，但不能转正式出运（fulfillment.shipments.save -> 403）
      const logisticsPlan = await exec('logistics-user', '标准后勤', {
        type: 'fulfillment.shippingPlans.save',
        payload: {
          targetDate: '2027-01-25',
          consignee: 'Test Consignee',
          mode: 'sea',
          lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 200 }],
        },
      });
      const logPlanId = String((logisticsPlan.receipt as any).result.id);
      await expect(exec('logistics-user', '标准后勤', {
        type: 'fulfillment.shippingPlans.save',
        payload: {
          id: logPlanId,
          targetDate: '2027-01-28',
          consignee: 'Test Consignee',
          mode: 'sea',
          lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 250 }],
        },
      })).resolves.toMatchObject({ receipt: { result: { id: logPlanId } } });
      await expect(exec('logistics-user', '标准后勤', {
        type: 'fulfillment.shipments.save',
        payload: {
          shippingPlanId: logPlanId,
          domain: 'fabric',
          consignee: 'Test Consignee',
          incoterm: 'FOB',
          mode: 'sea',
          portOfLoading: '上海',
          portOfDischarge: '鹿特丹',
          plannedDate: '2027-01-28',
          lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 250 }],
          note: '',
        },
      } as any)).rejects.toMatchObject({ status: 403 });
      await expect(exec('logistics-user', '标准后勤', {
        type: 'fulfillment.shippingPlans.cancel',
        payload: { id: logPlanId, reason: '后勤调整船期取消' },
      })).resolves.toMatchObject({ receipt: { result: { id: logPlanId } } });

      // S3: 业务员同样可新建/取消出运计划，只读角色无权操作出运计划
      const salesPlan = await exec('rep-1', '标准业务员', {
        type: 'fulfillment.shippingPlans.save',
        payload: {
          targetDate: '2027-02-01',
          lines: [{ orderId: f.o2.orderId, lineId: f.o2.lineId, quantity: 200 }],
        },
      });
      expect((salesPlan.receipt as any).result.id).toBeTruthy();
      await expect(exec('viewer-user', '只读人员', {
        type: 'fulfillment.shippingPlans.save',
        payload: {
          targetDate: '2027-02-05',
          lines: [{ orderId: f.o2.orderId, lineId: f.o2.lineId, quantity: 100 }],
        },
      })).rejects.toMatchObject({ status: 403 });

      // S5: 标准 QC（持 production:write 但无 orders:write）尝试登记尺码、最终完工与撤回完工全部 403
      for (const qcForbiddenCmd of [
        { type: 'fulfillment.production.plan', payload: { productionId: 'p1', sizes: [{ size: 'M', quantity: 100 }] } },
        { type: 'fulfillment.production.complete', payload: { productionId: 'p1', quantity: 100, sizeQuantities: [], date: '2026-12-10', evidence: '越权完工', fileIds: [] } },
        { type: 'fulfillment.production.complete.reverse', payload: { productionId: 'p1', reason: '越权撤回' } },
      ] as MistCommand[]) {
        await expect(exec('qc-user', '标准QC', qcForbiddenCmd), qcForbiddenCmd.type).rejects.toMatchObject({ status: 403 });
      }
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});

describe('Wave 61-Fix-A (P1-7): 退回修改出运单与余量计划联动及分支严格匹配', () => {
  it('阻止超出原计划+余量计划上限，联动重算/取消余量计划，且拒绝额外不匹配生产分支', () => {
    const f = makeFixture();
    f.run({ type: 'fulfillment.shipments.sourceTerms', payload: { orderId: f.o1.orderId, consignee: 'Perlis HQ', consigneePerShipment: true, partialAllowed: true, mode: 'sea', confirmedAt: '2026-12-10', evidence: '主合同' } });
    const plan = f.run({ type: 'fulfillment.shippingPlans.save', payload: { targetDate: '2027-01-15', consignee: 'PT. DAESE', mode: 'sea', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 700 }] } });
    // 转出 500 -> 自动生成余量计划 200
    const shp = f.run({ type: 'fulfillment.shipments.save', payload: { shippingPlanId: plan.id, consignee: 'PT. DAESE', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Jakarta', incoterm: 'FOB', plannedDate: '2027-01-15', booking: '', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 500, factoryConfirmedAt: '2026-12-10' }], note: '', fileIds: [] } });
    const rem = f.state.fulfillment.shippingPlans!.find(p => p.sourcePlanId === plan.id)!;
    expect(rem.lines[0].quantity).toBe(200);
    // 超出原计划 500 + 余量 200 = 700 阻断
    expect(() => f.run({ type: 'fulfillment.shipments.save', payload: { id: shp.id, shippingPlanId: plan.id, consignee: 'PT. DAESE', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Jakarta', incoterm: 'FOB', plannedDate: '2027-01-15', booking: '', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 701, factoryConfirmedAt: '2026-12-10' }], note: '', fileIds: [] } })).toThrow(/超过出运计划/);
    // 额外不匹配生产分支 p-other 必须显式阻断，不再静默 continue
    f.state.productions.push({ id: 'p-other', code: 'PR-OTHER', orderId: f.o1.orderId, lineId: f.o1.lineId, order: f.state.orders.find(o => o.id === f.o1.orderId)!.code, name: 'x', factory: 'F2', qty: 200, due: '2026-12-20', pct: 100, img: '', col: 'done' });
    f.state.fulfillment.productionFacts.push({ productionId: 'p-other', sizes: [], revision: 1, completion: { id: 'comp-other', quantity: 200, sizeQuantities: [], date: '2026-12-10', at: '2026-12-10T10:00:00Z', actor: '跟单', evidence: '完工单', fileIds: [] } });
    expect(() => f.run({ type: 'fulfillment.shipments.save', payload: { id: shp.id, shippingPlanId: plan.id, consignee: 'PT. DAESE', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Jakarta', incoterm: 'FOB', plannedDate: '2027-01-15', booking: '', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 400, factoryConfirmedAt: '2026-12-10' }, { orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p-other', quantity: 50, factoryConfirmedAt: '2026-12-10' }], note: '', fileIds: [] } })).toThrow(/不匹配的生产分支/);
    // 上调到 650 -> 余量计划联动缩减为 50
    f.run({ type: 'fulfillment.shipments.save', payload: { id: shp.id, shippingPlanId: plan.id, consignee: 'PT. DAESE', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Jakarta', incoterm: 'FOB', plannedDate: '2027-01-15', booking: '', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 650, factoryConfirmedAt: '2026-12-10' }], note: '', fileIds: [] } });
    expect(f.state.fulfillment.shippingPlans!.find(p => p.id === rem.id)!.lines[0].quantity).toBe(50);
    // 上调到 700 -> 余量计划自动取消
    f.run({ type: 'fulfillment.shipments.save', payload: { id: shp.id, shippingPlanId: plan.id, consignee: 'PT. DAESE', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Jakarta', incoterm: 'FOB', plannedDate: '2027-01-15', booking: '', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 700, factoryConfirmedAt: '2026-12-10' }], note: '', fileIds: [] } });
    expect(f.state.fulfillment.shippingPlans!.find(p => p.id === rem.id)!.state).toBe('cancelled');
  });

  it('Wave 80 Red Team SF5: rejects any non-empty mode (including sea and air) on domestic shipping plans', () => {
    const f = makeFixture();
    const order = f.state.orders.find(o => o.id === f.o1.orderId)!;
    (order as any).tradeScope = 'domestic';
    order.currency = 'CNY';
    if (order.governance?.approvedSnapshot) order.governance.approvedSnapshot.currency = 'CNY';
    for (const mode of ['sea', 'air', 'land', 'domestic']) {
      expect(() => f.run({
        type: 'fulfillment.shippingPlans.save',
        payload: { targetDate: '2027-01-15', mode: mode as any, lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 100 }] },
      })).toThrow('国内发运计划无需指定海运或空运');
    }
    const ok = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: '2027-01-15', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 100 }] },
    });
    expect(f.state.fulfillment.shippingPlans!.find(p => p.id === ok.id)?.mode).toBeUndefined();
  });

  it('W85-Fix-B: rejects missing production branch under rejectUnmatchedBranch, guards undefined lineId, malformed lines and invalid qty', () => {
    const f = makeFixture();
    const plan = f.run({ type: 'fulfillment.shippingPlans.save', payload: { targetDate: '2027-01-15', consignee: 'PT. DAESE', mode: 'sea', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 300 }] } });
    const planObj = f.state.fulfillment.shippingPlans!.find(p => p.id === plan.id)!;

    // 当计划存在指定分支行而 sl.productionId 缺失时，在 rejectUnmatchedBranch: true 下报错（不绕过）
    expect(() =>
      computeShipmentPlanConversion(
        planObj,
        [
          { orderId: f.o1.orderId, lineId: f.o1.lineId, productionId: 'p1', quantity: 100 },
          { orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 50 },
        ],
        { rejectUnmatchedBranch: true },
      ),
    ).toThrow(/不匹配的生产分支/);
    expect(() =>
      computeShipmentPlanConversion(
        planObj,
        [{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 100 }],
        { rejectUnmatchedBranch: true },
      ),
    ).toThrow(/不匹配的生产分支/);
    // 若计划本身是未指定分支（wildcard），缺 productionId 仍可精确命中
    expect(
      computeShipmentPlanConversion(
        { lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 300 }] },
        [{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 100 }],
        { rejectUnmatchedBranch: true },
      ).convertedLines,
    ).toEqual([{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 100 }]);

    // undefined / '' lineId 不会命中无绑定的自由库存或采购单
    (f.state.fulfillment as any).stock = [{ id: 'st-free', quantity: 500, reserved: 0, available: 500, sourceKind: 'manual' }];
    (f.state.fulfillment as any).purchases = [{ id: 'pu-free', kind: 'finished', state: 'approved' }];
    (f.state.fulfillment as any).receipts = [{ id: 'rc-free', purchaseId: 'pu-free', quantity: 300, destination: 'warehouse', reversed: false }];
    (f.state.productions as any).push({ id: 'p-free', code: 'PF', orderId: f.o1.orderId, qty: 100, closed: false });
    expect(shippingPlanLineAvailableQty(f.state, undefined as unknown as string)).toBe(0);
    expect(shippingPlanLineAvailableQty(f.state, '')).toBe(0);
    expect(shippingPlanLineStats(f.state, undefined as unknown as string)).toEqual({ ordered: 0, limit: 0, shipped: 0, departed: 0, planned: 0, remaining: 0, remainingOrdered: 0 });
    expect(shippingPlanLineStats(f.state, '')).toEqual({ ordered: 0, limit: 0, shipped: 0, departed: 0, planned: 0, remaining: 0, remainingOrdered: 0 });

    // 畸形 lines 与非法 qty
    for (const badLine of [null, undefined, [], 'bad']) {
      expect(() => f.run({
        type: 'fulfillment.shippingPlans.save',
        payload: { targetDate: '2027-01-15', lines: [badLine as any] },
      })).toThrow('出运计划明细格式无效');
    }
    for (const badQty of [true, false, '', '  ', 'abc', [], {}, 1e9 + 1]) {
      expect(() => f.run({
        type: 'fulfillment.shippingPlans.save',
        payload: { targetDate: '2027-01-15', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: badQty as any }] },
      })).toThrow(/计划数量/);
    }
  });

  it('Wave 167: rethrows non-MistCommandError in releaseShippingPlansForShipment and uses exact 4-decimal integer comparison', () => {
    const f = makeFixture();
    const planId = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: {
        targetDate: '2027-01-20',
        lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 100 }],
      },
    }).id!;
    const plan = f.state.fulfillment.shippingPlans!.find(p => p.id === planId)!;
    plan.state = 'converted';
    plan.shipmentId = 'shp-w167';
    const testCtx: MistContext = { id: () => 'w167-id', now: '2026-12-20T00:00:00Z', actorId: 'rep-1', actorName: '业务甲' };
    // Force exact remaining boundary: 0.0001 overshoot must NOT be restored
    const exactRemaining = shippingPlanLineStats(f.state, f.o1.lineId, planId).remaining;
    plan.lines[0].quantity = Number((exactRemaining + 0.0001).toFixed(4));
    const released = releaseShippingPlansForShipment(f.state, 'shp-w167', testCtx);
    expect(released).toHaveLength(0);
    expect(plan.state).toBe('cancelled');

    // Non-MistCommandError thrown during order open check must propagate instead of being swallowed
    plan.state = 'converted';
    plan.shipmentId = 'shp-w167-err';
    const order = f.state.orders.find(o => o.id === f.o1.orderId)!;
    const origGov = order.governance;
    Object.defineProperty(order, 'governance', {
      configurable: true,
      get() { throw new TypeError('unexpected boom'); },
    });
    try {
      expect(() => releaseShippingPlansForShipment(f.state, 'shp-w167-err', testCtx)).toThrow(TypeError);
    } finally {
      Object.defineProperty(order, 'governance', { configurable: true, writable: true, value: origGov });
    }
  });

  it('Wave 167 Red Team: fails closed when remaining quantity is NaN for both save and release', () => {
    const f = makeFixture();
    const planId = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: '2027-01-20', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 50 }] },
    }).id!;
    const poisonId = f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: '2027-01-22', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 10 }] },
    }).id!;
    // Poison another active plan line so shippingPlanLineStats().remaining evaluates to NaN directly
    f.state.fulfillment.shippingPlans!.find(p => p.id === poisonId)!.lines[0].quantity = Number.NaN;
    expect(Number.isNaN(shippingPlanLineStats(f.state, f.o1.lineId, planId).remaining)).toBe(true);
    // Save must reject instead of failing open on NaN remaining (call directly so JSON clone in applyMistCommand doesn't erase NaN -> null)
    const testCtx: MistContext = { id: () => 'w167-nan', now: '2026-12-20T00:00:00Z', actorId: 'rep-1', actorName: '业务甲' };
    expect(() => applyShippingPlanCommand(f.state, {
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: '2027-01-25', lines: [{ orderId: f.o1.orderId, lineId: f.o1.lineId, quantity: 10 }] },
    }, testCtx)).toThrow(/超过剩余可排量/);
    // Release must NOT restore plan to planned when remaining is NaN
    const plan = f.state.fulfillment.shippingPlans!.find(p => p.id === planId)!;
    plan.state = 'converted';
    plan.shipmentId = 'shp-nan';
    const released = releaseShippingPlansForShipment(f.state, 'shp-nan', testCtx);
    expect(released).toHaveLength(0);
    expect(plan.state).toBe('cancelled');
  });
});
