import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext } from './mistWorkspace';
import { MistCommandError } from './mistWorkspacePure';
import { applyFxRateCommand, FX_DEVIATION_THRESHOLD, fxPeriodRateFor, fxRateDeviations, fxRateFor, fxSettledAverage } from './mistFxRates';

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

  it('无外币余额的空月不造成后续月份期末调汇永久死锁；贷项抵扣按 monthEnd 截止不倒灌历史重估', async () => {
    const { fxRevaluationPreview } = await import('./mistFxRates');
    let n = 0;
    const ctx: MistContext = { id: () => `fx-gap-${++n}`, now: '2026-12-01T02:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
    let state = createMistState(ctx, 'empty');
    const run = (command: MistCommand) => { const out = applyMistCommand(state, command, ctx); state = out.state; return out.result; };
    state.bankAccounts = [{ id: 'ba-u', code: 'BA-1', name: 'USD', bankName: '中行', accountNo: '1', currency: 'USD', openingBalance: 0, openingDate: '2026-08-01' }];
    // 2026-09 有余额 100 USD 并结清于 2026-09-30 后清零 -> 2026-10 全月 0 外币余额 -> 2026-11 再次收款 200 USD
    run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-09-10', payer: 'A', amount: 100, currency: 'USD', ref: 'R1', accountId: 'ba-u' }] } });
    run({ type: 'fxrate.period.save', payload: { month: '2026-08', currency: 'USD', rate: '7.10', source: '8月末' } });
    run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.15', source: '9月末' } });
    run({ type: 'fxrate.reval.post', payload: { month: '2026-09', note: '9月调汇' } });
    // 10 月初把 9 月余额全部付清，使 10 月末外币余额与当月结汇均为 0
    state.receipts = []; // 清空未核销到账，确保 2026-10 没有任何外币头寸
    state.bankAccounts[0].openingBalance = 0;
    run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-11-10', payer: 'B', amount: 200, currency: 'USD', ref: 'R2', accountId: 'ba-u' }] } });
    run({ type: 'fxrate.period.save', payload: { month: '2026-10', currency: 'USD', rate: '7.18', source: '10月末' } });
    run({ type: 'fxrate.period.save', payload: { month: '2026-11', currency: 'USD', rate: '7.20', source: '11月末' } });
    // 2026-10 无外币业务无需调汇，2026-11 必须允许跳过空月直接登记，不得死锁
    const nov = fxRevaluationPreview(state, '2026-11', '2026-12-01');
    expect(nov.blockers).toEqual([]);
    run({ type: 'fxrate.reval.post', payload: { month: '2026-11', note: '跳过空月 2026-10 正常调汇' } });

    // 后续月份的贷项抵扣不倒灌历史月份（2026-10）的应收重估余额
    state.invoices.push({ id: 'inv-fx', code: 'CI-FX', orderId: 'o', order: 'SO', customer: 'C', due: '2026-11-30', issuedAt: '2026-10-10', amount: 500, open: 200, currency: 'USD', financeStatus: 'confirmed' });
    state.platform.creditApplications.push({ id: 'ca-1', creditId: 'cn-1', invoiceId: 'inv-fx', amount: 300, at: '2026-11-05T02:00:00Z', actor: '林舒' } as any);
    const oct = fxRevaluationPreview(state, '2026-10', '2026-12-01');
    expect(oct.lines.find(l => l.refId === 'inv-fx')?.amount).toBe(500);
  });

  it('期末调汇按 monthEnd 还原历史核销/冲回与工厂赔偿水单占用，并禁止作废已被未作废调汇引用的月末汇率', async () => {
    const { fxRevaluationPreview } = await import('./mistFxRates');
    let n = 0;
    const ctx: MistContext = { id: () => `fx-snap-${++n}`, now: '2026-11-05T02:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
    let state = createMistState(ctx, 'empty');
    const run = (command: MistCommand) => { const out = applyMistCommand(state, command, ctx); state = out.state; return out.result as { id: string }; };
    state.bankAccounts = [{ id: 'ba-u', code: 'BA-1', name: 'USD', bankName: '中行', accountNo: '1', currency: 'USD', openingBalance: 0, openingDate: '2026-08-01' }];
    state.invoices.push({
      id: 'inv-sep', code: 'CI-SEP', orderId: 'o1', order: 'SO-1', customer: 'Buyer',
      currency: 'USD', issuedAt: '2026-09-05', due: '2026-10-05', amount: 1000, open: 1000, financeStatus: 'confirmed',
    });
    // R-1：9 月收 600 USD，9 月已核销 400（10 月冲回），9 月末有效核销应仍为 400 -> 9 月末应收余 600，R-1 待核销余 200
    // R-2：9 月收 500 USD，10 月才核销 500 -> 9 月末 R-2 仍应为 500 待核销
    // R-3：9 月收 300 USD，9 月已作工厂赔偿占用 200（10 月未冲回）-> 9 月末待核销只剩 100
    state.receipts.push(
      { id: 'r1', code: 'BR-1', date: '2026-09-10', payer: 'Buyer', amount: 600, remaining: 600, currency: 'USD', ref: 'R1', state: 'unmatched', accountId: 'ba-u' },
      { id: 'r2', code: 'BR-2', date: '2026-09-15', payer: 'Buyer', amount: 500, remaining: 0, currency: 'USD', ref: 'R2', state: 'matched', accountId: 'ba-u' },
      { id: 'r3', code: 'BR-3', date: '2026-09-20', payer: 'Factory', amount: 300, remaining: 100, currency: 'USD', ref: 'R3', state: 'partial', accountId: 'ba-u' },
    );
    state.allocations = [
      { id: 'al-2', receiptId: 'r2', invoiceId: 'inv-sep', amount: 500, currency: 'USD', receiptAmount: 500, receiptCurrency: 'USD', createdAt: '2026-10-05T02:00:00Z' } as any,
    ];
    state.financeReversals = [
      {
        id: 'rev-1', kind: 'allocation', targetId: 'al-1', at: '2026-10-08T02:00:00Z', actor: '林舒', reason: '10月冲回9月核销',
        allocation: { id: 'al-1', receiptId: 'r1', invoiceId: 'inv-sep', amount: 400, currency: 'USD', receiptAmount: 400, receiptCurrency: 'USD', createdAt: '2026-09-12T02:00:00Z' },
      } as any,
    ];
    state.platform.claims.push({
      id: 'cl-fx', code: 'CL-FX', orderId: 'o1', customerId: 'c1', problem: '质量', state: 'Open', fileIds: [], createdAt: '2026-09-18T00:00:00Z',
      coordination: {
        recoveries: [{
          id: 'rec-fx', supplierId: 'sup-1', supplier: 'Factory', currency: 'USD', requested: 200, agreed: 200, method: 'payment', state: 'Settled',
          settlements: [{ id: 'set-fx', kind: 'receipt', receiptId: 'r3', amount: 200, date: '2026-09-22', at: '2026-09-22T02:00:00Z', actor: '林舒' }],
        }],
      },
    } as any);
    const augRate = run({ type: 'fxrate.period.save', payload: { month: '2026-08', currency: 'USD', rate: '7.10', source: '8月末' } }).id;
    const sepRate = run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.15', source: '9月末' } }).id;

    const sep = fxRevaluationPreview(state, '2026-09', '2026-11-05');
    expect(sep.lines.find(l => l.kind === 'receivable' && l.refId === 'inv-sep')?.amount).toBe(600);
    expect(sep.lines.find(l => l.kind === 'unapplied' && l.refId === 'r1')?.amount).toBe(-200);
    expect(sep.lines.find(l => l.kind === 'unapplied' && l.refId === 'r2')?.amount).toBe(-500);
    expect(sep.lines.find(l => l.kind === 'unapplied' && l.refId === 'r3')?.amount).toBe(-100);

    // 登记 9 月调汇后，引用到的 8 月（期初记账）与 9 月（期末重估）汇率均不得直接作废
    const revalId = run({ type: 'fxrate.reval.post', payload: { month: '2026-09', note: '9月调汇' } }).id;
    expect(() => run({ type: 'fxrate.period.void', payload: { id: sepRate, reason: '尝试作废已引用期末汇率' } })).toThrow(/已被期末调汇/);
    expect(() => run({ type: 'fxrate.period.void', payload: { id: augRate, reason: '尝试作废已引用期初汇率' } })).toThrow(/已被期末调汇/);
    // 先作废调汇后才允许作废汇率
    run({ type: 'fxrate.reval.void', payload: { id: revalId, reason: '重做调汇' } });
    run({ type: 'fxrate.period.void', payload: { id: sepRate, reason: '更正9月末汇率' } });
    expect(fxPeriodRateFor(state, 'USD', '2026-09')?.id).toBe(augRate);
  });

  it('期末调汇覆盖购汇（CNY→USD）与外币互换（USD→EUR）：已实现汇兑损益与会计凭证 6603.02 精确相等，零余额兑换币种同样校验期初记账汇率', async () => {
    const { fxCnyMinor, fxRevaluationPreview, readFxRevaluations } = await import('./mistFxRates');
    const { ACCOUNTS, monthlyVouchers } = await import('./mistVoucherExport');
    const fxNetCnyMinor = (rows: ReturnType<typeof monthlyVouchers>, filter?: (l: ReturnType<typeof monthlyVouchers>[number]) => boolean) =>
      rows
        .filter(l => l.account === ACCOUNTS.fx[0] && (!filter || filter(l)))
        .reduce((n, l) => n + Math.round((l.credit || 0) * 100) - Math.round((l.debit || 0) * 100), 0);

    // 1) 购汇（CNY → USD）：卖出 7200.05 CNY 购入 1000.01 USD，8 月末 USD=7.10，9 月末 USD=7.20
    //    入账价值 inBookCny = fxCnyMinor(100001, '7.10') = 710007，转出 outBookCny = 720005
    //    已实现 = 710007 - 720005 = -9998（-99.98）；未实现 = 720007 - 710007 = +10000（+100.00）
    //    CAS 19 守恒：合计 = +0.02 = 月末 1000.01 USD 折人民币 7200.07 - 实际支出 7200.05
    {
      let n = 0;
      const ctx: MistContext = { id: () => `buy-${++n}`, now: '2026-10-05T02:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
      let state = createMistState(ctx, 'empty');
      const run = (command: MistCommand) => { const out = applyMistCommand(state, command, ctx); state = out.state; return out.result as { id: string }; };
      const cnyId = run({ type: 'finance.account.save', payload: { name: '人民币户', bankName: '中行', accountNo: '622201', currency: 'CNY', openingDate: '2026-08-01', openingBalance: 10000 } }).id;
      const usdId = run({ type: 'finance.account.save', payload: { name: '美元户', bankName: '中行', accountNo: '622202', currency: 'USD', openingDate: '2026-08-01', openingBalance: 0 } }).id;
      run({ type: 'finance.fx.settle', payload: { date: '2026-09-12', fromAccountId: cnyId, toAccountId: usdId, amount: 7200.05, localAmount: 1000.01, ref: 'BUY-USD-1' } });
      run({ type: 'fxrate.period.save', payload: { month: '2026-08', currency: 'USD', rate: '7.10', source: '8月末' } });
      run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.20', source: '9月末' } });

      const preview = fxRevaluationPreview(state, '2026-09', '2026-10-05');
      expect(preview.blockers).toEqual([]);
      expect(preview.missing).toEqual([]);
      const settleLine = preview.lines.find(l => l.kind === 'settlement')!;
      expect(settleLine).toMatchObject({ currency: 'USD', amount: 1000.01, bookRate: '7.10', bookCny: 7200.05, closingCny: 7100.07, diff: -99.98 });
      expect(preview).toMatchObject({ realized: -99.98, unrealized: 100, total: 0.02 });
      expect(preview.currencies).toEqual([{ currency: 'USD', bookRate: '7.10', closingRate: '7.20', unrealized: 100, realized: -99.98, total: 0.02 }]);
      expect(Math.round(preview.total * 100)).toBe(fxCnyMinor(100001, '7.20') - 720005);

      run({ type: 'fxrate.reval.post', payload: { month: '2026-09', note: '购汇调汇' } });
      const reval = readFxRevaluations(state)[0]!;
      const vouchers = monthlyVouchers(state, '2026-09');
      const fxCode = state.fxRecords![0]!.code;
      expect(fxNetCnyMinor(vouchers, l => l.source === fxCode)).toBe(Math.round(reval.realized * 100));
      expect(fxNetCnyMinor(vouchers, l => l.source === reval.code)).toBe(Math.round(reval.unrealized * 100));
      expect(fxNetCnyMinor(vouchers)).toBe(Math.round(reval.total * 100));
    }

    // 2) 外币互换（USD → EUR）且 USD 月末零余额：
    //    期初 100.01 USD，9 月全部换成 90.01 EUR（月末 USD=0，EUR=90.01）
    //    8 月末 USD=7.10、EUR=7.80；9 月末仅登记 EUR=7.90（USD 月末零余额不要求 9 月末汇率，但必须校验 8 月末 USD 记账汇率！）
    {
      let n = 0;
      const ctx: MistContext = { id: () => `swap-${++n}`, now: '2026-10-05T02:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
      let state = createMistState(ctx, 'empty');
      const run = (command: MistCommand) => { const out = applyMistCommand(state, command, ctx); state = out.state; return out.result as { id: string }; };
      const usdId = run({ type: 'finance.account.save', payload: { name: '美元户', bankName: '中行', accountNo: '711101', currency: 'USD', openingDate: '2026-08-01', openingBalance: 100.01 } }).id;
      const eurId = run({ type: 'finance.account.save', payload: { name: '欧元户', bankName: '中行', accountNo: '711102', currency: 'EUR', openingDate: '2026-08-01', openingBalance: 0 } }).id;
      run({ type: 'finance.fx.settle', payload: { date: '2026-09-15', fromAccountId: usdId, toAccountId: eurId, amount: 100.01, localAmount: 90.01, ref: 'SWAP-USD-EUR' } });

      const eurAugRateId = run({ type: 'fxrate.period.save', payload: { month: '2026-08', currency: 'EUR', rate: '7.80', source: '8月末' } }).id;
      run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'EUR', rate: '7.90', source: '9月末' } });

      // USD 月末余额为 0，但当月发生了 USD→EUR 兑换，缺少 2026-08 USD 记账汇率必须被拦截
      const missingUsdBook = fxRevaluationPreview(state, '2026-09', '2026-10-05');
      expect(missingUsdBook.missing).toContain('2026-08 USD 月末汇率（本月记账汇率）');
      expect(missingUsdBook.lines.some(l => l.kind === 'settlement')).toBe(false);
      expect(() => run({ type: 'fxrate.reval.post', payload: { month: '2026-09' } })).toThrow('2026-08 USD 月末汇率');

      // 补齐 2026-08 USD 记账汇率（无需 2026-09 USD 月末汇率）
      const usdAugRateId = run({ type: 'fxrate.period.save', payload: { month: '2026-08', currency: 'USD', rate: '7.10', source: '8月末' } }).id;
      const preview = fxRevaluationPreview(state, '2026-09', '2026-10-05');
      expect(preview.blockers).toEqual([]);
      expect(preview.missing).toEqual([]);
      // outBookCny = fxCnyMinor(10001, '7.10') = 71007 (710.07)
      // inBookCny  = fxCnyMinor(9001, '7.80')  = 70208 (702.08)
      // realized   = 70208 - 71007 = -799 (-7.99)
      // unrealized = fxCnyMinor(9001, '7.90') - 70208 = 71108 - 70208 = +900 (+9.00)
      // CAS 19 守恒：total = +1.01 = 711.08 - 710.07
      expect(preview).toMatchObject({ realized: -7.99, unrealized: 9, total: 1.01 });
      expect(preview.lines.find(l => l.kind === 'settlement')).toMatchObject({
        currency: 'USD', amount: 100.01, bookCny: 710.07, closingCny: 702.08, diff: -7.99,
      });

      run({ type: 'fxrate.reval.post', payload: { month: '2026-09', note: '外币互换调汇' } });
      const reval = readFxRevaluations(state)[0]!;
      const vouchers = monthlyVouchers(state, '2026-09');
      const fxCode = state.fxRecords![0]!.code;
      expect(fxNetCnyMinor(vouchers, l => l.source === fxCode)).toBe(-799);
      expect(fxNetCnyMinor(vouchers, l => l.source === fxCode)).toBe(Math.round(reval.realized * 100));
      expect(fxNetCnyMinor(vouchers, l => l.source === reval.code)).toBe(Math.round(reval.unrealized * 100));
      expect(fxNetCnyMinor(vouchers)).toBe(Math.round(reval.total * 100));
      // 零余额参与兑换的 USD 与目标币种 EUR 的 8 月期初记账汇率均受未作废调汇保护
      expect(() => run({ type: 'fxrate.period.void', payload: { id: usdAugRateId, reason: '尝试作废' } })).toThrow(/已被期末调汇/);
      expect(() => run({ type: 'fxrate.period.void', payload: { id: eurAugRateId, reason: '尝试作废' } })).toThrow(/已被期末调汇/);
    }
  });

  it('P1-6: fxOrderActual 过滤零额/异币种结汇，使用 BigInt 精确折算并避免超收扭曲汇率；fxCnyMinor 校验汇率与安全整数边界', async () => {
    const { fxCnyMinor, fxOrderActual } = await import('./mistFxRates');
    const ctx: MistContext = { id: () => 'fx-p16', now: '2026-10-17T04:00:00Z', actorName: '测试财务', actorId: 'fin-test' };
    const state = createMistState(ctx, 'empty');
    state.orders.push({ id: 'o-p16', code: 'SO-P16', customer: 'Synthetic Buyer', currency: 'USD', amount: 1000 } as any);
    state.invoices.push({ id: 'i-p16', code: 'INV-P16', orderId: 'o-p16', order: 'SO-P16', customer: 'Synthetic Buyer', due: '2026-11-01', amount: 1200, open: 0, currency: 'USD', financeStatus: 'confirmed' } as any);
    state.receipts.push({ id: 'r-p16', code: 'BR-P16', date: '2026-10-05', payer: 'Synthetic Buyer', amount: 1200, remaining: 0, currency: 'USD', ref: 'TT-P16', state: 'matched' } as any);
    state.allocations = [{ id: 'a-p16', receiptId: 'r-p16', invoiceId: 'i-p16', amount: 1200, currency: 'USD', createdAt: '2026-10-05T00:00:00Z', actor: '测试财务' }];
    state.fxRecords = [
      // 异常零金额结汇与异币种结汇均不得造成除零或污染 USD 折算
      { id: 'fx-zero', code: 'FX-Z', kind: 'settlement', date: '2026-10-06', bankName: '', currency: 'USD', amount: 0, localCurrency: 'CNY', localAmount: 100, rate: '0', ref: '', note: '', receipts: [{ receiptId: 'r-p16', amount: 100 }] } as any,
      { id: 'fx-eur', code: 'FX-E', kind: 'settlement', date: '2026-10-06', bankName: '', currency: 'EUR', amount: 500, localCurrency: 'CNY', localAmount: 4000, rate: '8.000000', ref: '', note: '', receipts: [{ receiptId: 'r-p16', amount: 500 }] } as any,
      // 正常 USD 结汇 1200 @ 7.10（超收 200 USD），折算订单收入 1000 时 rate 必须保持 7.10 而非被拉高至 8.52
      { id: 'fx-ok', code: 'FX-OK', kind: 'settlement', date: '2026-10-07', bankName: '', currency: 'USD', amount: 1200, localCurrency: 'CNY', localAmount: 8520, rate: '7.100000', ref: '', note: '', receipts: [{ receiptId: 'r-p16', amount: 1200 }] } as any,
    ];
    const actual = fxOrderActual(state, { id: 'o-p16', currency: 'USD', amount: 1000 }, '2026-10', '2026-10-17')!;
    expect(Number.isFinite(actual.rate)).toBe(true);
    expect(actual).toMatchObject({
      rate: 7.1,
      settledRate: '7.1000',
      settledMinor: 100000,
      settledCnyMinor: 710000,
      cnyMinor: 710000,
      estimatedMinor: 0,
      estimated: false,
    });

    // BigInt 精确半进位验证：0.01 USD * 7.15 => 7 分（5.10 * 7.15 => 3647 分，非浮点 3646）
    const driftState = createMistState(ctx, 'empty');
    driftState.orders.push({ id: 'o-d', code: 'SO-D', customer: 'Synthetic Buyer', currency: 'USD', amount: 5.10 } as any);
    driftState.invoices.push({ id: 'i-d', code: 'INV-D', orderId: 'o-d', order: 'SO-D', customer: 'Synthetic Buyer', due: '2026-11-01', amount: 5.10, open: 0, currency: 'USD', financeStatus: 'confirmed' } as any);
    driftState.receipts.push({ id: 'r-d', code: 'BR-D', date: '2026-10-05', payer: 'Synthetic Buyer', amount: 5.10, remaining: 0, currency: 'USD', ref: 'TT-D', state: 'matched' } as any);
    driftState.allocations = [{ id: 'a-d', receiptId: 'r-d', invoiceId: 'i-d', amount: 5.10, currency: 'USD', createdAt: '2026-10-05T00:00:00Z', actor: '测试财务' }];
    driftState.fxPeriodRates = [{ id: 'p-d', code: 'FXM-D', month: '2026-10', currency: 'USD', rate: '7.15', source: '测试汇率', createdAt: ctx.now, actor: '测试财务' }];
    expect(fxOrderActual(driftState, { id: 'o-d', currency: 'USD', amount: 5.10 }, '2026-10', '2026-10-17')?.cnyMinor).toBe(3647);

    // fxCnyMinor 格式与安全整数边界校验
    expect(fxCnyMinor(-1, '0.000001')).toBe(0);
    expect(Object.is(fxCnyMinor(-1, '0.000001'), -0)).toBe(false);
    expect(() => fxCnyMinor(100, '')).toThrow(/汇率格式无效/);
    expect(() => fxCnyMinor(100, '-7.1')).toThrow(/汇率格式无效/);
    expect(() => fxCnyMinor(100, '7.1234567')).toThrow(/汇率格式无效/);
    expect(() => fxCnyMinor(100, '0.000000')).toThrow(/汇率必须大于零/);
    expect(() => fxCnyMinor(1.5, '7.1')).toThrow(/安全整数/);
    expect(() => fxCnyMinor(Number.MAX_SAFE_INTEGER, '2')).toThrow(/超出安全整数范围/);
  });

  it('W73-Fix-D: fxQuoteRateFor 拒绝非有限/非正汇率与非有限权重；FXM 编号年份取上海业务日；结汇统计使用 BigInt 精确分', async () => {
    const { fxQuoteRateFor, fxUnallocatedSettlements } = await import('./mistFxRates');
    // 1) 上海业务日跨年：UTC 2026-12-31T18:00:00Z = CST 2027-01-01T02:00:00+08:00
    let seq = 0;
    const nyCtx: MistContext = { id: () => `fx-ny-${++seq}`, now: '2026-12-31T18:00:00Z', actorName: '测试财务', actorId: 'fin-test' };
    let nyState = createMistState(nyCtx, 'empty');
    nyState = applyMistCommand(nyState, { type: 'fxrate.period.save', payload: { month: '2026-12', currency: 'USD', rate: '7.1234', source: '年末测试汇率' } }, nyCtx).state;
    expect(nyState.fxPeriodRates?.[0]?.code).toBe('FXM-2027-0001');

    // 2) fxQuoteRateFor 拒绝非有限 / 非正 fxRate 与非有限权重
    const mkQuoteState = (fxRate: string, lineAmountExact?: string) => {
      const s = createMistState(nyCtx, 'empty');
      s.market.quotations = [{ id: 'q-1', code: 'QT-1', currency: 'USD', fxRate, convertedOrderId: 'o-1' } as any];
      s.orderLines = lineAmountExact !== undefined
        ? [{ id: 'l-1', orderId: 'o-1', sourceQuotationId: 'q-1', qty: 10, price: 5, amountExact: lineAmountExact } as any]
        : [{ id: 'l-1', orderId: 'o-1', sourceQuotationId: 'q-1', qty: 10, price: 5 } as any];
      return s;
    };
    expect(fxQuoteRateFor(mkQuoteState('NaN'), 'o-1', 'USD')).toBeUndefined();
    expect(fxQuoteRateFor(mkQuoteState('0'), 'o-1', 'USD')).toBeUndefined();
    expect(fxQuoteRateFor(mkQuoteState('-7.1'), 'o-1', 'USD')).toBeUndefined();
    expect(fxQuoteRateFor(mkQuoteState('   '), 'o-1', 'USD')).toBeUndefined();
    expect(fxQuoteRateFor(mkQuoteState('Infinity'), 'o-1', 'USD')).toBeUndefined();
    expect(fxQuoteRateFor(mkQuoteState('7.15', 'NaN'), 'o-1', 'USD')).toBeUndefined();
    expect(fxQuoteRateFor(mkQuoteState('7.15', 'Infinity'), 'o-1', 'USD')).toBeUndefined();
    expect(fxQuoteRateFor(mkQuoteState('7.15'), 'o-1', 'USD')?.rate).toBe(7.15);

    // 3) 浮点敏感金额的结汇均价与未分配余额保持整数分精确
    const precision = createMistState(nyCtx, 'empty');
    precision.fxRecords = [
      { id: 'fx-p1', code: 'FX-P1', kind: 'settlement', date: '2026-12-10', bankName: '', currency: 'USD', amount: 19.99, localCurrency: 'CNY', localAmount: 142.33, rate: '7.1201', ref: '', note: '', receipts: [{ receiptId: 'r-1', amount: 0.1 }, { receiptId: 'r-2', amount: 0.2 }] },
    ] as any;
    expect(fxSettledAverage(precision, 'USD')).toMatchObject({ amount: 19.99, count: 1 });
    expect(fxUnallocatedSettlements(precision, '2026-12-31')).toEqual([{ currency: 'USD', count: 1, amount: 19.69 }]);
    precision.fxRecords.push({ id: 'fx-bad', code: 'FX-BAD', kind: 'settlement', date: '2026-12-11', bankName: '', currency: 'USD', amount: Number.NaN, localCurrency: 'CNY', localAmount: 100, rate: '7', ref: '', note: '' } as any);
    expect(() => fxSettledAverage(precision, 'USD')).toThrow();
  });

  it('W84-Fix-A: fxRateFor degrades dirty period rates (NaN, <=0, Infinity, empty) to undefined for actual and period bases', async () => {
    const { fxRateFor } = await import('./mistFxRates');
    const { orderActualCost } = await import('./mistOrderCost');
    const ctx: MistContext = { id: () => 'fx-w84', now: '2026-10-17T04:00:00Z', actorName: '测试财务', actorId: 'fin-test' };
    for (const badRate of ['NaN', '-1', '0', '-0', 'Infinity', '-Infinity', '', '   ', 'abc', '7.1234567']) {
      const state = createMistState(ctx, 'empty');
      state.orders.push({ id: 'o-dirty', code: 'SO-DIRTY', customer: 'Synthetic Buyer', currency: 'USD', amount: 100 } as any);
      state.fxPeriodRates = [{ id: 'p-bad', code: 'FXM-BAD', month: '2026-10', currency: 'USD', rate: badRate, source: '脏数据测试', createdAt: ctx.now, actor: '测试财务' }];
      if (badRate !== '7.1234567') {
        expect(fxRateFor(state, 'USD', 'period', { month: '2026-10', asOf: '2026-10-17' }), `period:${badRate}`).toBeUndefined();
        expect(fxRateFor(state, 'USD', 'actual', { month: '2026-10', asOf: '2026-10-17' }), `actual:${badRate}`).toBeUndefined();
      }
      for (const basis of ['period', 'actual'] as const) {
        if (basis === 'period' && badRate === '7.1234567') continue;
        const cost = orderActualCost(state, 'o-dirty', basis, '2026-10', '2026-10-17');
        expect(cost.status, `${basis}:${badRate}`).toBe('norate');
        expect(cost.missing, `${basis}:${badRate}`).toEqual(['USD']);
        expect(cost.revenueCny, `${basis}:${badRate}`).toBeNull();
      }
    }
  });

  it('applyFxRateCommand 直接入口拒绝 undefined/null/数组/字符串及非法 type/payload 且零状态变更', () => {
    const c: MistContext = { id: () => 'fx-guard', now: '2026-10-17T04:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
    const state = createMistState(c, 'empty');
    delete (state as any).fxPeriodRates;
    const before = structuredClone(state);
    const badInputs: unknown[] = [
      undefined,
      null,
      [],
      'bad',
      { type: 123, payload: {} },
      { type: 'fxrate.period.save', payload: undefined },
      { type: 'fxrate.period.save', payload: null },
      { type: 'fxrate.period.save', payload: [] },
      { type: 'fxrate.period.save', payload: 'bad' },
    ];
    for (const input of badInputs) {
      let caught: unknown;
      try {
        applyFxRateCommand(state, input as any, c);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(MistCommandError);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as MistCommandError).code).toBe('VALIDATION');
      expect((caught as MistCommandError).message).toBe('操作格式无效');
      expect(state).toEqual(before);
      expect('fxPeriodRates' in state).toBe(false);
    }
  });

  it('W158 P1-5/P2-7: requires trimmed actorId on applyFxRateCommand and validates YYYY-MM strictly in fxPrevMonth/fxRevaluationPreview', async () => {
    const { fxPrevMonth, fxRevaluationPreview } = await import('./mistFxRates');
    const c: MistContext = { id: () => 'fx-w158', now: '2026-10-17T04:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
    const state = createMistState(c, 'empty');
    for (const actorId of [undefined, '', '   ']) {
      expect(() => applyFxRateCommand(state, { type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.10', source: '中行' } }, { ...c, actorId })).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN', message: '需要真实账号' }),
      );
    }
    for (const badMonth of ['2026-13', '2026-00', 'bad', '']) {
      expect(() => fxPrevMonth(badMonth)).toThrow(expect.objectContaining({ code: 'VALIDATION', message: '月份格式无效，应为 YYYY-MM' }));
      expect(() => fxRevaluationPreview(state, badMonth, '2026-10-17')).toThrow(expect.objectContaining({ code: 'VALIDATION', message: '月份格式无效，应为 YYYY-MM' }));
    }
    const { mistFxRate } = await import('./mistWorkspacePure');
    expect(mistFxRate(1000, 7123.45)).toBe('7.123450');
    expect(() => mistFxRate(0, 100)).toThrow(expect.objectContaining({ code: 'VALIDATION', message: '原币金额须大于零' }));
    expect(() => mistFxRate(-10, 100)).toThrow(expect.objectContaining({ code: 'VALIDATION' }));
    expect(() => mistFxRate(1.005, 7)).toThrow(expect.objectContaining({ code: 'VALIDATION' }));

    // W158 red-team SHOULD_FIX: 无 issuedAt 且无来源 CI 的脏数据发票不纳入历史已结账月期末调汇
    state.fxPeriodRates = [
      { id: 'r-aug', code: 'FXM-AUG', month: '2026-08', currency: 'USD', rate: '7.00', source: '八月', createdAt: c.now, actor: '林舒' },
      { id: 'r-sep', code: 'FXM-SEP', month: '2026-09', currency: 'USD', rate: '7.10', source: '九月', createdAt: c.now, actor: '林舒' },
    ];
    state.invoices.push({
      id: 'inv-dateless', code: 'CI-DATELESS', orderId: 'o1', order: 'SO-1', customer: 'Cedar',
      due: '2026-10-30', amount: 1000, open: 1000, currency: 'USD', financeStatus: 'confirmed',
    });
    const reval = fxRevaluationPreview(state, '2026-09', '2026-10-17');
    expect(reval.lines.some(l => l.refId === 'inv-dateless')).toBe(false);
  });
});
