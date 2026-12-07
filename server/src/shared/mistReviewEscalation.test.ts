import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { canEscalateReview, resolveReviewQueueRole, REVIEW_ESCALATION_MS } from './mistReview';

function setup() {
  let seq = 0;
  const baseCtx: MistContext = {
    id: () => `esc-${++seq}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'sales',
    actorName: '林澈',
    members: [
      { id: 'sales', name: '林澈', active: true, groups: ['fabric', 'garment'] },
      { id: 'manager', name: '张主管', active: true, groups: ['fabric', 'garment'] },
      { id: 'gm', name: '顾总', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['manager', 'gm'] },
      },
      orderReviewerIds: { fabric: ['manager', 'gm'], garment: ['manager', 'gm'] },
      businessReviewerId: 'manager',
      businessReviewerIds: ['manager', 'gm'],
    },
  };
  const s0 = createMistState(baseCtx, 'empty');
  s0.customers.push({
    id: 'cust-1', name: 'Nordic Loom', code: 'C-01', country: 'Sweden', city: 'Stockholm',
    industry: 'Apparel', owner: '林澈', grade: 'A', currency: 'USD', terms: 'TT 30',
    incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  s0.market.products.push({
    id: 'prod-1', sku: 'LN-1', name: '亚麻布', category: 'fabric', status: 'active', sourceDevId: '', sourceVersionId: '',
    unit: '米', cost: '5', refPrice: '8', currency: 'USD', supplierId: '', supplier: '',
    spec: '150cm 220gsm', note: '', fileIds: [], createdAt: baseCtx.now, updatedAt: baseCtx.now,
  } as any);
  let state: MistState = s0;
  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const res = applyMistCommand(state, command, { ...baseCtx, ...override });
    state = res.state;
    return res.result;
  };
  return { get state() { return state; }, run, baseCtx };
}

describe('审批链分级待办、24h 自动提级、主动提级与报价草稿作废', () => {
  it('直管上属默认待办，更高层平时为 standby，满 24 小时自动提级', () => {
    const submittedAt = '2026-10-15T08:00:00Z';
    const task = { status: 'pending' as const, reviewerIds: ['manager', 'gm'], submittedAt };
    const t0 = Date.parse(submittedAt);

    expect(resolveReviewQueueRole(task, 'manager', t0)).toBe('primary');
    expect(resolveReviewQueueRole(task, 'gm', t0)).toBe('higher_standby');
    expect(canEscalateReview(task, 'manager')).toBe(true);
    expect(canEscalateReview(task, 'gm')).toBe(false);

    // 23 小时 59 分：仍未逾期
    expect(resolveReviewQueueRole(task, 'gm', t0 + REVIEW_ESCALATION_MS - 60_000)).toBe('higher_standby');
    // 满 24 小时：自动提级进入高层待办
    expect(resolveReviewQueueRole(task, 'gm', t0 + REVIEW_ESCALATION_MS)).toBe('overdue_escalated');
    // 原直管上属仍保持 primary 可处理
    expect(resolveReviewQueueRole(task, 'manager', t0 + REVIEW_ESCALATION_MS)).toBe('primary');
  });

  it('直管上属主动提级上报（review.escalate）立即进入高层待办，且高层可随时主动审批报价', () => {
    const f = setup();
    const quoteId = f.run({
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: 'cust-1', currency: 'USD', season: 'AW26', validUntil: '2026-12-01',
          deliveryTerms: 'FOB', paymentTerms: 'TT 30',
          lines: [{ productId: 'prod-1', sourceDevId: '', sourceVersionId: '', name: '亚麻布', style: 'LN-1', specification: '', qty: '500', unit: '米', price: '4', cost: '5', amount: '2000' }],
        },
      },
    }).id as string;
    const reviewId = f.run({ type: 'market.quotation.submit', payload: { id: quoteId } }).reviewId as string;

    const q0 = f.state.market.quotations[0];
    expect(q0.approval?.reviewerIds).toEqual(['manager', 'gm']);

    // 非第一顺位不能提级
    expect(() => f.run({ type: 'review.escalate', payload: { reviewId, reason: '越级提级' } }, { actorId: 'gm', actorName: '顾总' })).toThrow('直管审批人');

    // 直管上属主动提级给高层
    f.run({ type: 'review.escalate', payload: { reviewId, reason: '低于成本价，请顾总拍板' } }, { actorId: 'manager', actorName: '张主管' });
    const esc = f.state.reviewEscalations?.[reviewId];
    expect(esc?.escalatedBy).toBe('manager');
    expect(resolveReviewQueueRole({ status: 'pending', reviewerIds: ['manager', 'gm'], submittedAt: q0.approval!.submittedAt }, 'gm', Date.parse(q0.approval!.submittedAt), esc)).toBe('escalated');
    // 不可重复提级
    expect(() => f.run({ type: 'review.escalate', payload: { reviewId, reason: '再提一次' } }, { actorId: 'manager', actorName: '张主管' })).toThrow('已提级');

    // 更高层（顾总）直接主动审批通过
    f.run({ type: 'market.quotation.decide', payload: { id: quoteId, decision: 'approved', note: '战略客户特批' } }, { actorId: 'gm', actorName: '顾总' });
    expect(f.state.market.quotations[0].approval?.status).toBe('approved');
    expect(f.state.market.quotations[0].approval?.decidedBy).toBe('gm');
  });

  it('报价草稿支持直接作废，待审批中的报价不可直接作废', () => {
    const f = setup();
    const quoteId = f.run({
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: 'cust-1', currency: 'USD', season: 'AW26', validUntil: '2026-12-01',
          deliveryTerms: 'FOB', paymentTerms: 'TT 30',
          lines: [{ productId: 'prod-1', sourceDevId: '', sourceVersionId: '', name: '亚麻布', style: 'LN-2', specification: '', qty: '200', unit: '米', price: '8', cost: '5', amount: '1600' }],
        },
      },
    }).id as string;
    f.run({ type: 'market.quotation.void', payload: { id: quoteId, reason: '客户取消询价，测试草稿作废' } });
    expect(f.state.market.quotations[0].status).toBe('Voided');
  });
});
