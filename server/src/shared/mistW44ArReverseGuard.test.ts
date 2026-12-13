import { describe, expect, it } from 'vitest';
import {
  applyMistCommand,
  createMistState,
  MistCommandError,
  type MistCommand,
  type MistContext,
  type MistState,
} from './mistWorkspace';

function arSetup() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w44-ar-${++seq}`,
    now: '2026-12-13T04:00:00Z',
    actorName: '林舒',
    actorId: 'finance-1',
  };
  let state = createMistState(ctx, 'empty');
  state.customers = [{
    id: 'c1',
    name: 'Nordic Apparel',
    code: 'CUS-0001',
    country: 'UK',
    city: 'London',
    industry: '零售',
    owner: '顾言',
    grade: 'A',
    currency: 'USD',
    terms: 'T/T',
    incoterm: 'FOB',
    categories: '成衣',
    creditLimit: 100000,
    since: '2024-01-01',
  }];
  state.orders = [{
    id: 'o1',
    code: 'SO-W44-1',
    customerId: 'c1',
    customer: 'Nordic Apparel',
    currency: 'USD',
    amount: 1000,
    lines: 1,
    qty: 100,
    due: '2026-12-30',
    progress: 0,
    state: '履约中',
    tone: 'accent',
    owner: '顾言',
    img: 'coat',
    checklist: [],
    handoffAt: null,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    governance: { status: 'approved', contract: { paymentMethod: 'TT', depositPercent: 30 } },
  } as any];
  state.orderLines = [{
    id: 'l1',
    orderId: 'o1',
    name: '羊毛大衣',
    style: 'ST-1',
    img: 'coat',
    qty: 100,
    unit: '件',
    price: 10,
    made: 100,
    qc: 100,
  }];
  state.invoices = [{
    id: 'inv1',
    code: 'CI-W44-1',
    orderId: 'o1',
    order: 'SO-W44-1',
    customer: 'Nordic Apparel',
    due: '2026-12-30',
    amount: 1000,
    open: 1000,
    currency: 'USD',
    financeStatus: 'confirmed',
  }];
  state.receipts = [
    {
      id: 'r1',
      code: 'BR-W44-1',
      date: '2026-12-01',
      payer: 'Nordic Apparel',
      amount: 800,
      remaining: 800,
      currency: 'USD',
      ref: 'TT-W44-1',
      state: 'unmatched',
    },
    {
      id: 'r2',
      code: 'BR-W44-2',
      date: '2026-12-02',
      payer: 'Nordic Apparel',
      amount: 500,
      remaining: 500,
      currency: 'USD',
      ref: 'TT-W44-2',
      state: 'unmatched',
    },
  ];

  const run = (command: MistCommand) => {
    const out = applyMistCommand(state, command, ctx);
    state = out.state;
    return out.result as Record<string, any>;
  };

  return {
    get state(): MistState {
      return state;
    },
    ctx,
    run,
  };
}

function expectPreconditionError(fn: () => unknown, pattern: RegExp) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(MistCommandError);
  const err = caught as MistCommandError;
  expect(err.code).toBe('PRECONDITION');
  expect(err.message).toMatch(pattern);
  // 报错文案不得泄漏内部英文权限码或原始字段标识
  expect(err.message).not.toMatch(/finance\.[a-z_.]+|PRECONDITION|receiptId|invoiceId/);
}

describe('W44 Track 3: finance.allocation.reverse invariant guards', () => {
  it('blocks reversing an allocation with active bank charge on the same receipt without mutating state, and succeeds after reversing the bank charge', () => {
    const env = arSetup();

    env.run({
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', invoiceId: 'inv1', amount: 500 },
    });
    const allocId = env.state.allocations[0]!.id;

    const chargeRes = env.run({
      type: 'finance.receivable.bankCharge',
      payload: { invoiceId: 'inv1', receiptId: 'r1', amount: 35, reason: '中转行手续费' },
    });
    const chargeId = chargeRes.id as string;

    expect(env.state.invoices[0]!.open).toBe(465);
    expect(env.state.receipts[0]!.remaining).toBe(300);

    const beforeSnapshot = structuredClone(env.state);
    expectPreconditionError(
      () => applyMistCommand(env.state, {
        type: 'finance.allocation.reverse',
        payload: { allocationId: allocId, reason: '核销录入错误' },
      }, env.ctx),
      /BR-W44-1.*银行扣费/,
    );
    // 报错时绝不产生任何半途状态变更
    expect(env.state).toEqual(beforeSnapshot);

    // 先冲回银行扣费，再冲回核销成功
    env.run({
      type: 'finance.receivable.bankCharge.reverse',
      payload: { invoiceId: 'inv1', chargeId, reason: '配合核销冲回' },
    });
    expect(env.state.invoices[0]!.open).toBe(500);

    env.run({
      type: 'finance.allocation.reverse',
      payload: { allocationId: allocId, reason: '核销录入错误' },
    });
    expect(env.state.allocations).toHaveLength(0);
    expect(env.state.invoices[0]!.open).toBe(1000);
    expect(env.state.receipts[0]!.remaining).toBe(800);
    expect(env.state.financeReversals?.some(x => x.kind === 'allocation' && x.targetId === allocId)).toBe(true);
  });

  it('allows reversing one allocation when another active allocation from the same receipt remains on the invoice, then blocks the last one', () => {
    const env = arSetup();

    env.run({
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', invoiceId: 'inv1', amount: 300 },
    });
    env.run({
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', invoiceId: 'inv1', amount: 200 },
    });
    const [alloc1, alloc2] = env.state.allocations;

    const chargeRes = env.run({
      type: 'finance.receivable.bankCharge',
      payload: { invoiceId: 'inv1', receiptId: 'r1', amount: 25, reason: '电汇扣费' },
    });
    const chargeId = chargeRes.id as string;

    // 保留 alloc2 时允许冲回 alloc1
    env.run({
      type: 'finance.allocation.reverse',
      payload: { allocationId: alloc1!.id, reason: '拆分重录第一笔' },
    });
    expect(env.state.allocations.map(a => a.id)).toEqual([alloc2!.id]);
    expect(env.state.invoices[0]!.open).toBe(775);
    expect(env.state.receipts[0]!.remaining).toBe(600);

    // 尝试冲回该流水对本发票的最后一笔核销 alloc2 被拒
    const beforeSnapshot = structuredClone(env.state);
    expectPreconditionError(
      () => applyMistCommand(env.state, {
        type: 'finance.allocation.reverse',
        payload: { allocationId: alloc2!.id, reason: '试图冲回最后一笔' },
      }, env.ctx),
      /银行扣费/,
    );
    expect(env.state).toEqual(beforeSnapshot);

    // 冲回银行扣费后再冲回 alloc2 成功
    env.run({
      type: 'finance.receivable.bankCharge.reverse',
      payload: { invoiceId: 'inv1', chargeId, reason: '先冲回扣费' },
    });
    env.run({
      type: 'finance.allocation.reverse',
      payload: { allocationId: alloc2!.id, reason: '冲回第二笔' },
    });
    expect(env.state.allocations).toHaveLength(0);
    expect(env.state.invoices[0]!.open).toBe(1000);
    expect(env.state.receipts[0]!.remaining).toBe(800);
  });

  it('does not block reversing an allocation from a different receipt than the active bank charge', () => {
    const env = arSetup();

    env.run({
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', invoiceId: 'inv1', amount: 400 },
    });
    env.run({
      type: 'finance.reconcile',
      payload: { receiptId: 'r2', invoiceId: 'inv1', amount: 300 },
    });
    const allocR1 = env.state.allocations.find(a => a.receiptId === 'r1')!;
    const allocR2 = env.state.allocations.find(a => a.receiptId === 'r2')!;

    env.run({
      type: 'finance.receivable.bankCharge',
      payload: { invoiceId: 'inv1', receiptId: 'r1', amount: 20, reason: 'r1 中转行费用' },
    });

    // r2 未绑定银行扣费，允许直接冲回
    env.run({
      type: 'finance.allocation.reverse',
      payload: { allocationId: allocR2.id, reason: 'r2 核错发票' },
    });
    expect(env.state.allocations.map(a => a.id)).toEqual([allocR1.id]);
    expect(env.state.invoices[0]!.open).toBe(580);
    expect(env.state.receipts.find(r => r.id === 'r2')!.remaining).toBe(500);

    // r1 仍绑定银行扣费，冲回被拒
    expectPreconditionError(
      () => applyMistCommand(env.state, {
        type: 'finance.allocation.reverse',
        payload: { allocationId: allocR1.id, reason: '冲回 r1' },
      }, env.ctx),
      /BR-W44-1.*银行扣费/,
    );
  });

  it('blocks reversing the last positive same-currency allocation when an active correction writeoff exists, and succeeds after reversing the correction', () => {
    const env = arSetup();

    env.run({
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', invoiceId: 'inv1', amount: 400 },
    });
    env.run({
      type: 'finance.reconcile',
      payload: { receiptId: 'r2', invoiceId: 'inv1', amount: 300 },
    });
    const allocR1 = env.state.allocations.find(a => a.receiptId === 'r1')!;
    const allocR2 = env.state.allocations.find(a => a.receiptId === 'r2')!;

    const woRes = env.run({
      type: 'finance.receivable.writeoff',
      payload: { invoiceId: 'inv1', kind: 'correction', amount: 100, reason: '单价多开红冲更正' },
    });
    const writeoffId = woRes.id as string;
    expect(env.state.invoices[0]!.open).toBe(200);

    // 仍有另一笔同币种正向核销 allocR2，允许冲回 allocR1
    env.run({
      type: 'finance.allocation.reverse',
      payload: { allocationId: allocR1.id, reason: '调整 r1 分配' },
    });
    expect(env.state.allocations.map(a => a.id)).toEqual([allocR2.id]);
    expect(env.state.invoices[0]!.open).toBe(600);

    // 试图冲回最后一笔收款核销 allocR2 被拒，且状态完全不变
    const beforeSnapshot = structuredClone(env.state);
    expectPreconditionError(
      () => applyMistCommand(env.state, {
        type: 'finance.allocation.reverse',
        payload: { allocationId: allocR2.id, reason: '冲回最后一笔收款核销' },
      }, env.ctx),
      /红冲更正/,
    );
    expect(env.state).toEqual(beforeSnapshot);

    // 先冲回红冲更正，再冲回最后一笔收款核销成功
    env.run({
      type: 'finance.receivable.writeoff.reverse',
      payload: { invoiceId: 'inv1', writeoffId, reason: '先冲回红冲更正' },
    });
    expect(env.state.invoices[0]!.open).toBe(700);

    env.run({
      type: 'finance.allocation.reverse',
      payload: { allocationId: allocR2.id, reason: '冲回最后一笔收款核销' },
    });
    expect(env.state.allocations).toHaveLength(0);
    expect(env.state.invoices[0]!.open).toBe(1000);
    expect(env.state.receipts.find(r => r.id === 'r2')!.remaining).toBe(500);
  });

  it('does not block reversing allocation when only a difference writeoff exists, and enforces both guards when both bank charge and correction exist', () => {
    const env = arSetup();

    env.run({
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', invoiceId: 'inv1', amount: 500 },
    });
    const allocId = env.state.allocations[0]!.id;

    // 仅存在尾差核销时，不拦截冲回核销
    env.run({
      type: 'finance.receivable.writeoff',
      payload: { invoiceId: 'inv1', kind: 'difference', amount: 5, reason: '汇兑尾差' },
    });
    env.run({
      type: 'finance.allocation.reverse',
      payload: { allocationId: allocId, reason: '尾差不阻断核销冲回' },
    });
    expect(env.state.allocations).toHaveLength(0);
    expect(env.state.invoices[0]!.open).toBe(995);

    // 重新核销并同时挂银行扣费与红冲更正
    env.run({
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', invoiceId: 'inv1', amount: 500 },
    });
    const allocId2 = env.state.allocations[0]!.id;
    const chargeId = env.run({
      type: 'finance.receivable.bankCharge',
      payload: { invoiceId: 'inv1', receiptId: 'r1', amount: 20, reason: '银行扣费' },
    }).id as string;
    const correctionId = env.run({
      type: 'finance.receivable.writeoff',
      payload: { invoiceId: 'inv1', kind: 'correction', amount: 50, reason: '红冲更正' },
    }).id as string;

    // 同时存在时先被银行扣费拦截
    expectPreconditionError(
      () => applyMistCommand(env.state, {
        type: 'finance.allocation.reverse',
        payload: { allocationId: allocId2, reason: '双重拦截测试' },
      }, env.ctx),
      /银行扣费/,
    );

    // 仅冲回银行扣费后，仍被红冲更正拦截
    env.run({
      type: 'finance.receivable.bankCharge.reverse',
      payload: { invoiceId: 'inv1', chargeId, reason: '先冲回银行扣费' },
    });
    expectPreconditionError(
      () => applyMistCommand(env.state, {
        type: 'finance.allocation.reverse',
        payload: { allocationId: allocId2, reason: '双重拦截第二阶段' },
      }, env.ctx),
      /红冲更正/,
    );

    // 再冲回红冲更正后，核销冲回成功
    env.run({
      type: 'finance.receivable.writeoff.reverse',
      payload: { invoiceId: 'inv1', writeoffId: correctionId, reason: '再冲回红冲更正' },
    });
    env.run({
      type: 'finance.allocation.reverse',
      payload: { allocationId: allocId2, reason: '全部前置派生已冲回' },
    });
    expect(env.state.allocations).toHaveLength(0);
    expect(env.state.invoices[0]!.open).toBe(995);
    expect(env.state.receipts[0]!.remaining).toBe(800);
  });

  it('blocks reversing the last receipt allocation while an active bad debt has no collection record, and allows it once a collection record exists', () => {
    const env = arSetup();
    env.state.invoices[0]!.amount = 100;
    env.state.invoices[0]!.open = 100;
    env.run({ type: 'finance.reconcile', payload: { receiptId: 'r1', invoiceId: 'inv1', amount: 60 } });
    const allocId = env.state.allocations[0]!.id;
    const badDebtId = env.run({
      type: 'finance.receivable.writeoff',
      payload: { invoiceId: 'inv1', kind: 'badDebt', amount: 40, reason: '客户破产清算' },
    }).id as string;
    expect(env.state.invoices[0]!.open).toBe(0);

    const beforeSnapshot = structuredClone(env.state);
    expectPreconditionError(
      () => applyMistCommand(env.state, {
        type: 'finance.allocation.reverse',
        payload: { allocationId: allocId, reason: '核销录入错误' },
      }, env.ctx),
      /坏账.*催收记录/,
    );
    expect(env.state).toEqual(beforeSnapshot);

    // 有催收记录时坏账仍有依据，放行
    const withCollection = structuredClone(env.state) as MistState;
    (withCollection as any).crm = {
      ...((withCollection as any).crm || {}),
      followUps: [{
        id: 'fu1', customerId: 'c1', method: 'call', content: '电话催款', at: env.ctx.now, nextDate: '', nextTaskId: '',
        link: { kind: 'invoice', id: 'inv1' }, actor: '林舒', createdAt: env.ctx.now, collection: { level: 1 },
      }],
    };
    const out = applyMistCommand(withCollection, {
      type: 'finance.allocation.reverse',
      payload: { allocationId: allocId, reason: '核销录入错误' },
    }, env.ctx);
    expect(out.state.allocations).toHaveLength(0);
    expect(out.state.invoices[0]!.open).toBe(60);

    // 先冲回坏账后可冲回核销
    env.run({ type: 'finance.receivable.writeoff.reverse', payload: { invoiceId: 'inv1', writeoffId: badDebtId, reason: '坏账依据不足' } });
    env.run({ type: 'finance.allocation.reverse', payload: { allocationId: allocId, reason: '核销录入错误' } });
    expect(env.state.allocations).toHaveLength(0);
    expect(env.state.invoices[0]!.open).toBe(100);
  });
});
