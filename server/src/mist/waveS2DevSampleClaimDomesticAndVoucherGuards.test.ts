import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext } from '../shared/mistWorkspace';
import { orderActualCost } from '../shared/mistOrderCost';
import { financialClaimCostBasis } from '../shared/mistClaimCost';
import { monthlyVouchers } from '../shared/mistVoucherExport';
import { applyReportScheduleCommand } from '../shared/mistReportSchedules';
import { sampleDeleteBlocker, applyFulfillmentCommand } from '../shared/mistFulfillment';
import { minorVersionBlocker } from '../shared/mistDevelopmentRounds';
import { trimTaskReadKeys } from '../shared/mistGarmentTrimTasks';
import { makingFeeBlocker } from '../shared/mistDevelopmentBilling';
import { applyDevelopmentIncomingCommand } from '../shared/mistDevelopmentIncoming';

function ctxOf(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 1;
  return {
    actorId: 'u-ops',
    actorName: '测试员',
    now: '2026-10-15T08:00:00Z',
    id: () => `ws2-${seq++}`,
    can: () => true,
    members: [
      { id: 'u-ops', name: '测试员', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-qc', name: '质检员', active: true, groups: ['fabric', 'garment'] },
    ],
    ...overrides,
  };
}

describe('Wave S2 开发/样品/索赔/内销累计轧差/凭证与报表深层不变量守卫', () => {
  it('S2-01 & S2-04: 成衣开发返样件数上限 100，禁止重复覆盖 returnedAt，且 sampleDeleteBlocker 拦截制作费/开票锁/留档/确认引用', () => {
    const state = createMistState(ctxOf(), 'demo');
    const dev = state.devs.find(d => (d.values.domain ?? 'garment') === 'garment') || state.devs[0];
    const ver = state.versions.find(v => v.devId === dev.id && !v.minor)!;
    ver.returnedAt = null;
    ver.qc = null;
    ver.archivedAt = null;
    ver.confirmations = [];
    delete (ver as any).taskEnd;
    delete dev.closure;
    delete dev.billing;
    state.fulfillment.samples = state.fulfillment.samples.filter(s => !(s.source.kind === 'version' && s.source.versionId === ver.id));

    expect(() => applyMistCommand(state, {
      type: 'development.recordSample',
      payload: { devId: dev.id, versionId: ver.id, sample: 'SMP-HUGE', quantity: 500, returnedAt: '2026-10-15T07:00:00Z' },
    }, ctxOf())).toThrow(/1–100/);

    ver.returnedAt = '2026-10-15T07:00:00Z';
    expect(() => applyMistCommand(state, {
      type: 'development.recordSample',
      payload: { devId: dev.id, versionId: ver.id, sample: 'SMP-OVERWRITE', quantity: 1, returnedAt: '2026-10-15T07:30:00Z' },
    }, ctxOf())).toThrow(/不能覆盖/);

    const sample: any = { id: 'smp-s2-1', source: { kind: 'version', devId: dev.id, versionId: ver.id } };
    dev.billing = { makingFees: [{ id: 'mf-1', sampleId: 'smp-s2-1', amount: 100, currency: 'CNY', at: '2026-10-15T07:00:00Z', actor: '测试员' }] as any };
    expect(sampleDeleteBlocker(state, sample)).toContain('制作费');

    dev.billing = { makingFees: [], request: { state: 'pending' } as any };
    expect(sampleDeleteBlocker(state, sample)).toBeTruthy();

    delete dev.billing;
    ver.archivedAt = '2026-10-15T07:00:00Z';
    expect(sampleDeleteBlocker(state, sample)).toContain('留档');
  });

  it('S2-05 & S2-12: 国内增值税发票分次红冲+售后贷项联合累计轧差归零，0% 税率正税额确认应收报 DATA_INVALID', () => {
    const state = createMistState(ctxOf(), 'demo');
    const order = state.orders[0];
    order.tradeScope = 'domestic';
    order.currency = 'CNY';
    order.amount = 200;
    state.fulfillment.purchases = [];
    state.fulfillment.materialDeliveries = [];
    state.fulfillment.productions = [];
    state.invoices = [{
      id: 'inv-dom-200',
      code: 'INV-DOM-200',
      orderId: order.id,
      order: order.code,
      customerId: order.customerId,
      customer: order.customer,
      amount: 200,
      open: 0,
      currency: 'CNY',
      invoiceKind: 'domestic_vat',
      vatRate: 13,
      taxAmount: 23.01, // net = 176.99
      issuedAt: '2026-10-05',
      due: '2026-10-30',
      financeStatus: 'confirmed',
      writeoffs: [{
        id: 'wo-1', kind: 'correction', amount: 100, currency: 'CNY', reason: '单价更正',
        date: '2026-10-10', at: '2026-10-10T08:00:00Z', actor: '财务',
      }],
    } as any];
    state.platform.claims = [{
      id: 'clm-dom-1', code: 'CLM-DOM-1', orderId: order.id, invoiceId: 'inv-dom-200',
      customerId: order.customerId, customer: order.customer, problem: '色差折让', state: 'Processing', fileIds: [], dispositions: [],
    } as any];
    state.platform.credits = [{
      id: 'cn-dom-1', code: 'CN-DOM-1', claimId: 'clm-dom-1', sourceInvoiceId: 'inv-dom-200',
      customerId: order.customerId, customer: order.customer, currency: 'CNY', amount: 100, remaining: 100,
      issuedAt: '2026-10-12', at: '2026-10-12T08:00:00Z',
    } as any];

    const full = orderActualCost(state, order.id);
    expect(full.revenueCny).toBe(0);
    const basis = financialClaimCostBasis(state, new Set([order.id]));
    const projected = orderActualCost(state, order.id, 'actual', undefined, undefined, basis);
    expect(projected.revenueCny).toBe(0);

    // S2-12: 0% 税率却带正税额在确认应收月度凭证即报 DATA_INVALID
    state.invoices.push({
      id: 'inv-dom-bad0', code: 'INV-DOM-BAD0', orderId: order.id, order: order.code,
      customerId: order.customerId, customer: order.customer, amount: 100, open: 100, currency: 'CNY',
      invoiceKind: 'domestic_vat', vatRate: 0, taxAmount: 10, issuedAt: '2026-10-08', due: '2026-10-30', financeStatus: 'confirmed',
    } as any);
    expect(() => monthlyVouchers(state, '2026-10')).toThrow(/0% 税率发票/);
  });

  it('S2-06, S2-07, S2-09, S2-11, S2-13: 索样极小值/空串库位、小版本与制作费开票锁、trimTask 读集、未认领样品编辑态与报表布尔 day 校验', () => {
    const state = createMistState(ctxOf(), 'demo');
    const customer = state.customers[0];

    // S2-06: 1e-11 极小正数不得创建不可履约死锁索样单
    expect(() => applyMistCommand(state, {
      type: 'sample.request.save',
      payload: { customerId: customer.id, description: '极小样', quantity: 1e-11, unit: '米', recipient: '张三', address: '上海', neededBy: '2026-10-20' },
    }, ctxOf())).toThrow(/大于零/);

    // S2-07 & S2-09: 开票锁阻断小版本与制作费
    const dev = state.devs[0];
    const ver = state.versions.find(v => v.devId === dev.id && !v.minor)!;
    dev.values.domain = 'garment';
    ver.returnedAt = '2026-10-10T08:00:00Z';
    ver.qc = { result: 'pass', reviewer: '质检', reviewedAt: '2026-10-11T08:00:00Z', report: 'QC-1', opinion: '通过', measurements: [] };
    ver.archivedAt = null;
    delete dev.closure;
    dev.billing = { makingFees: [], request: { state: 'pending' } as any };
    expect(minorVersionBlocker(state, dev, ver)).toBeTruthy();
    expect(makingFeeBlocker(state, dev, 'any-sample')).toBeTruthy();

    // S2-07: trimTaskReadKeys 覆盖 catalog 商品目录与 fileIds
    const catalogKeys = trimTaskReadKeys(state, { type: 'development.trimTask.catalog', payload: { devId: dev.id, taskId: 't1', sku: 'TR-1' } });
    expect(catalogKeys.some(k => k.join('/') === 'k:market/k:products')).toBe(true);
    const saveKeys = trimTaskReadKeys(state, { type: 'development.trimTask.save', payload: { devId: dev.id, fileIds: ['f-trim-1'] } });
    expect(saveKeys.some(k => k.join('/') === 'k:files/i:f-trim-1')).toBe(true);

    // S2-11: 未认领 pending 样品 QC 任务在修改样品物理属性后仍维持 pending（不变成无认领人 working）
    const sample = state.fulfillment.samples[0];
    sample.sizeQuantities = undefined;
    const pendingTaskId = 'qc-s2-pending';
    state.fulfillment.qcTasks.push({
      id: pendingTaskId, code: 'QC-S2-P', source: sample.source, sampleId: sample.id, domain: 'garment', kind: 'sample',
      factory: 'F1', location: '样品间', contact: '', due: '2026-10-20', requestedBy: '测试员', requesterId: 'u-ops',
      assignee: '', state: 'pending', reportIds: [], createdAt: '2026-10-15T08:00:00Z',
    });
    applyFulfillmentCommand(state, {
      type: 'fulfillment.samples.edit',
      payload: { id: sample.id, name: sample.name, form: sample.form, size: sample.size, color: `${sample.color}-改色`, location: sample.location, note: '', fileIds: sample.fileIds },
    }, ctxOf());
    expect(state.fulfillment.qcTasks.find(t => t.id === pendingTaskId)?.state).toBe('pending');

    // S2-13: report.schedule.save 拒绝布尔 day: true
    expect(() => applyReportScheduleCommand(state, {
      type: 'report.schedule.save',
      payload: { kind: 'orders', every: 'week', day: true as any, to: 'test@example.com' },
    }, ctxOf())).toThrow(/星期/);
  });

  it('S2-10: development.incoming.receive 多件中途异常时完整回滚 state.fulfillment 与 events', () => {
    const state = createMistState(ctxOf(), 'demo');
    const dev = state.devs[0];
    delete dev.closure;
    dev.values.domain = 'garment';
    dev.customer = '测试客户';
    const beforeSamples = state.fulfillment.samples.length;
    const beforeEvents = state.events.length;
    expect(() => applyDevelopmentIncomingCommand(state, {
      type: 'development.incoming.receive',
      payload: {
        devId: dev.id, name: '来样衣', form: '原样', unit: '件', quantity: 2,
        receivedAt: '2026-10-15', fileIds: ['nonexistent-file-id'],
      },
    }, ctxOf())).toThrow();
    expect(state.fulfillment.samples.length).toBe(beforeSamples);
    expect(state.events.length).toBe(beforeEvents);
  });
});
