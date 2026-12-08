import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext } from './mistWorkspace';
import { FX_DEVIATION_THRESHOLD, fxPeriodRateFor, fxRateDeviations, fxRateFor, fxSettledAverage } from './mistFxRates';

function setup() {
  let n = 0; const ctx: MistContext = { id: () => `fx-${++n}`, now: '2026-10-17T04:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
  let state = createMistState(ctx, 'empty');
  const run = (command: MistCommand) => { const out = applyMistCommand(state, command, ctx); state = out.state; return out.result as { id: string }; };
  return { get state() { return state; }, set state(v) { state = v; }, run };
}

describe('月末汇率与报表折算口径', () => {
  it('月末汇率由财务凭证权限登记；每月每币种一条，作废后可重登，取不晚于所选月份的最新一期', () => {
    expect(mistCommandPermission({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.1', source: 'x' } })).toBe('vouchers:write');
    const f = setup();
    const aug = f.run({ type: 'fxrate.period.save', payload: { month: '2026-08', currency: 'USD', rate: '7.1500', source: '人民银行 8 月末中间价' } }).id;
    const sep = f.run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'usd', rate: '7.1180', source: '人民银行 9 月末中间价' } }).id;
    expect(() => f.run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.2', source: '重复' } })).toThrow('已登记月末汇率');
    expect(() => f.run({ type: 'fxrate.period.save', payload: { month: '2026-11', currency: 'USD', rate: '7.2', source: 'x' } })).toThrow('未来月份');
    expect(() => f.run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'CNY', rate: '1', source: 'x' } })).toThrow('人民币');
    expect(() => f.run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'EUR', rate: '-1', source: 'x' } })).toThrow('正数');
    expect(fxPeriodRateFor(f.state, 'USD', '2026-10')?.rate).toBe('7.1180');
    expect(fxPeriodRateFor(f.state, 'USD', '2026-08')?.id).toBe(aug);
    expect(fxPeriodRateFor(f.state, 'USD', '2026-07')).toBeUndefined();
    f.run({ type: 'fxrate.period.void', payload: { id: sep, reason: '取错日期' } });
    expect(fxPeriodRateFor(f.state, 'USD', '2026-10')?.id).toBe(aug);
    f.run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.1190', source: '更正' } });
    expect(fxPeriodRateFor(f.state, 'USD', '2026-10')?.rate).toBe('7.1190');
  });

  it('结汇加权均价只计未冲回结汇；实际口径的非订单收入外币按月末暂估；报价预计不取定价试算；人民币恒为 1；缺汇率不猜', () => {
    const f = setup(), s = f.state;
    s.fxRecords = [
      { id: 'a', code: 'FX-1', kind: 'settlement', date: '2026-10-01', bankName: '', currency: 'USD', amount: 10000, localCurrency: 'CNY', localAmount: 71000, rate: '7.1', ref: '', note: '' },
      { id: 'b', code: 'FX-2', kind: 'settlement', date: '2026-10-10', bankName: '', currency: 'USD', amount: 30000, localCurrency: 'CNY', localAmount: 214500, rate: '7.15', ref: '', note: '' },
      { id: 'c', code: 'FX-3', kind: 'settlement', date: '2026-10-11', bankName: '', currency: 'USD', amount: 5000, localCurrency: 'CNY', localAmount: 40000, rate: '8', ref: '', note: '', reversed: { at: 'x', actor: 'x', reason: '错' } } as any,
      { id: 'd', code: 'FX-4', kind: 'lock', date: '2026-10-11', bankName: '', currency: 'USD', amount: 5000, localCurrency: 'CNY', localAmount: 40000, rate: '8', ref: '', note: '' },
    ];
    s.platform.pricing = [{ id: 'p1', orderId: 'o1', exchangeRate: 7.0, createdAt: '2026-09-01T00:00:00Z' } as any, { id: 'p2', orderId: 'o1', exchangeRate: 7.2, createdAt: '2026-09-05T00:00:00Z' } as any];
    expect(fxSettledAverage(s, 'USD')).toMatchObject({ rate: 7.1375, count: 2, amount: 40000 });
    expect(fxSettledAverage(s, 'USD', '2026-10-05')?.rate).toBe(7.1);
    const opts = { month: '2026-10', asOf: '2026-10-17', orderId: 'o1' };
    expect(fxRateFor(s, 'USD', 'actual', opts)).toBeUndefined();
    expect(fxRateFor(s, 'USD', 'quote', opts)).toBeUndefined();
    expect(fxRateFor(s, 'EUR', 'quote', opts)).toBeUndefined();
    expect(fxRateFor(s, 'EUR', 'actual', opts)).toBeUndefined();
    expect(fxRateFor(s, 'USD', 'period', opts)).toBeUndefined();
    expect(fxRateFor(s, 'CNY', 'period', opts)).toMatchObject({ rate: 1 });
  });

  it('月末汇率与市场参考逐币种比对：偏离超过阈值才提示，只提示不改写登记值', () => {
    const f = setup();
    f.run({ type: 'fxrate.period.save', payload: { month: '2026-10', currency: 'USD', rate: '7.20', source: '中行2026年10月参考汇率' } });
    const market = [{ currency: 'USD', settlementBuy: 6.6594, centralReference: 6.7062, publishedAt: '2026-10-08T09:54:00+08:00' }];
    const [row] = fxRateDeviations(f.state, market);
    expect(row).toMatchObject({ currency: 'USD', month: '2026-10', registered: '7.20', registeredSource: '中行2026年10月参考汇率', reference: 6.6594, exceeded: true });
    expect(row.deviation).toBeCloseTo(0.0812, 4);
    expect(FX_DEVIATION_THRESHOLD).toBe(0.02);
    // 阈值内不提示；缺登记、缺市场参考、报价不在登记月份时不比对。
    expect(fxRateDeviations(f.state, [{ currency: 'USD', settlementBuy: 7.1, publishedAt: '2026-10-08T09:54:00+08:00' }])[0].exceeded).toBe(false);
    expect(fxRateDeviations(f.state, [{ currency: 'EUR', settlementBuy: 7.8, publishedAt: '2026-10-08T09:54:00+08:00' }])).toEqual([]);
    expect(fxRateDeviations(f.state, [{ currency: 'USD', settlementBuy: 6.6594, publishedAt: '2026-09-08T09:54:00+08:00' }])).toEqual([]);
    expect(fxRateDeviations(f.state, null)).toEqual([]);
    expect(fxRateDeviations(f.state, [{ currency: 'USD', settlementBuy: 0, publishedAt: '2026-10-08T09:54:00+08:00' }])).toEqual([]);
    // 登记值原样保留：市场参考不参与记账，也不改写财务登记的汇率。
    expect(fxPeriodRateFor(f.state, 'USD', '2026-10')?.rate).toBe('7.20');
  });
});
