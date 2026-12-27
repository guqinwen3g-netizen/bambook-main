import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from './mistWorkspace';

function makeContext(now = '2026-04-15T04:00:00.000Z'): MistContext {
  let seq = 0;
  return {
    id: () => `wc3_${++seq}`,
    now,
    actorId: 'u_finance',
    actorName: '财务测试',
  };
}

describe('Wave C3 server financial & inventory invariant guards', () => {
  it('blocks finance.payment.save with a future business date so reverse cannot create cross-month phantom balances', () => {
    const ctx = makeContext('2026-04-15T04:00:00.000Z'); // Beijing 2026-04-15
    const state = createMistState(ctx, 'empty');

    expect(() =>
      applyMistCommand(state, {
        type: 'finance.payment.save',
        payload: {
          date: '2026-05-05',
          payee: '某面料厂',
          amount: 1000,
          currency: 'USD',
          ref: '未来付款测试',
        },
      }, ctx),
    ).toThrow(/未来/);

    // Same-day payment still succeeds cleanly
    const res = applyMistCommand(state, {
      type: 'finance.payment.save',
      payload: {
        date: '2026-04-15',
        payee: '某面料厂',
        amount: 1000,
        currency: 'USD',
        ref: '当日付款',
      },
    }, ctx);
    expect(res.result.id).toBeTruthy();
  });

  it('blocks payable.payment.reverse and payable.prepayment.reverse (refund) when the bound bank account is closed', () => {
    const ctx = makeContext('2026-04-15T04:00:00.000Z');
    const state: MistState = createMistState(ctx, 'empty');

    // Prepare a closed bank account and a linked supplier payment + prepayment refund move
    state.bankAccounts = [
      {
        id: 'acct_closed',
        code: 'BANK-CNY-01',
        name: '基本户',
        bankName: '测试银行',
        accountNo: '622200010002',
        currency: 'CNY',
        openingDate: '2026-01-01',
        openingBalance: 0,
        closed: { at: '2026-04-10T00:00:00.000Z', date: '2026-04-10', actor: '财务', reason: '已销户' },
      } as any,
    ];
    state.payments.push(
      { id: 'v_pay_1', code: 'PAY-01', date: '2026-04-05', payee: '甲工厂', amount: 500, currency: 'CNY', ref: '付货款', accountId: 'acct_closed' } as any,
      { id: 'v_ref_1', code: 'PAY-02', date: '2026-04-06', payee: '甲工厂', amount: -200, currency: 'CNY', ref: '预付退款', accountId: 'acct_closed' } as any,
    );
    state.payables!.payments.push({
      id: 'sp_1',
      code: 'SP-01',
      supplierId: 'sup_1',
      supplier: '甲工厂',
      purpose: 'bill',
      amount: 500,
      currency: 'CNY',
      date: '2026-04-05',
      reference: 'REF-1',
      paymentId: 'v_pay_1',
      at: '2026-04-05T00:00:00.000Z',
      actor: '财务',
    } as any);
    state.payables!.prepaymentMoves.push({
      id: 'pm_1',
      code: 'PM-01',
      purchaseId: 'po_1',
      purchaseCode: 'PO-01',
      supplierId: 'sup_1',
      supplier: '甲工厂',
      kind: 'refund',
      amount: 200,
      currency: 'CNY',
      date: '2026-04-06',
      reference: 'REF-2',
      paymentId: 'v_ref_1',
      at: '2026-04-06T00:00:00.000Z',
      actor: '财务',
    } as any);

    const beforePayments = state.payments.length;
    const beforeReversals = state.payables!.reversals.length;

    expect(() =>
      applyMistCommand(state, {
        type: 'payable.payment.reverse',
        payload: { supplierPaymentId: 'sp_1', reason: '冲回测试' },
      }, ctx),
    ).toThrow(/已销户/);
    // Must leave state completely unmutated on failure
    expect(state.payments.length).toBe(beforePayments);
    expect(state.payables!.reversals.length).toBe(beforeReversals);

    expect(() =>
      applyMistCommand(state, {
        type: 'payable.prepayment.reverse',
        payload: { id: 'pm_1', reason: '冲回退款测试' },
      }, ctx),
    ).toThrow(/已销户/);
    expect(state.payments.length).toBe(beforePayments);
    expect(state.payables!.prepaymentMoves[0].reversed).toBeUndefined();
  });

  it('rejects >4-decimal float-tolerance quantities like 1.0000000001 in stock operations and claim inventory', () => {
    const ctx = makeContext('2026-04-15T04:00:00.000Z');
    const state = createMistState(ctx, 'demo');
    const order = state.orders.find(o => o.state !== 'completed' && o.state !== 'cancelled' && state.orderLines.some(l => l.orderId === o.id))!;
    const line = state.orderLines.find(l => l.orderId === order.id)!;
    const stock = state.fulfillment.stock.find(s => s.sourceKind !== 'claimReturn' && s.available > 2);

    expect(() =>
      applyMistCommand(state, {
        type: 'fulfillment.stock.receiveOther',
        payload: {
          orderId: order.id,
          lineId: line.id,
          reason: 'customer',
          source: '工厂余料',
          name: '测试面料',
          unit: '米',
          quantity: 1.0000000001,
          location: 'A1',
          evidence: '入库单-01',
        },
      }, ctx),
    ).toThrow(/四位小数/);

    // Valid 4-decimal quantity still succeeds cleanly
    const okReceive = applyMistCommand(state, {
      type: 'fulfillment.stock.receiveOther',
      payload: {
        orderId: order.id,
        lineId: line.id,
        reason: 'customer',
        source: '工厂余料',
        name: '测试面料',
        unit: '米',
        quantity: 1.25,
        location: 'A1',
        evidence: '入库单-02',
      },
    }, ctx);
    expect(okReceive.result.id).toBeTruthy();

    if (stock) {
      expect(() =>
        applyMistCommand(state, {
          type: 'fulfillment.stock.reserve',
          payload: {
            stockId: stock.id,
            orderId: order.id,
            lineId: line.id,
            quantity: 1.0000000001,
            purpose: '测试预留',
          },
        }, ctx),
      ).toThrow(/四位小数/);
    }
  });
});
