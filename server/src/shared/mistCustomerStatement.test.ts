import { describe, expect, it } from 'vitest';
import { createMistState, type MistContext, type MistState } from './mistWorkspace';
import { MistCommandError } from './mistWorkspacePure';
import { applyCustomerStatementCommand, customerStatementContent, customerStatementBlocker, customerHasStatementItems } from './mistCustomerStatement';
import { mistPayerMatchesCustomer, mistPayerMatchesInvoice } from './mistOpeningBalance';

const asOf = '2026-10-20';
const now = `${asOf}T04:00:00.000Z`;

function makeState(): MistState {
  const ctx: MistContext = { id: () => 'soa-t', now, actorId: 'fin', actorName: '林舒' };
  const s = createMistState(ctx, 'empty');
  s.settings.companyProfile = { ...s.settings.companyProfile, legalName: '杭州竹语服饰有限公司' } as MistState['settings']['companyProfile'];
  s.customers = [
    { id: 'c-ns', code: 'C-NS', name: 'Northstar Apparel Co., Limited', currency: 'USD' },
    { id: 'c-zh', code: 'C-ZH', name: '星北贸易集团', currency: 'USD' },
    { id: 'c-other', code: 'C-OT', name: 'Other Buyer GmbH', currency: 'USD' },
  ] as MistState['customers'];
  s.market.relations = [
    { id: 'rel-zh', customerId: 'c-zh', name: 'Star North Trading', aliases: ['Northstar Apparel Co., Limited', 'STAR NORTH HOLDINGS CORP.'] } as any,
  ];
  return s;
}

describe('客户对账单（SOA）付款方英文别名与贷项真源统一', () => {
  it('识别 SWIFT 英文大写/无标点/缩写付款方与关系智库别名，准确扣减 SOA 净欠款且与 mistPayerMatchesInvoice 同源', () => {
    const s = makeState();
    const invNs = { id: 'inv-ns', code: 'CI-NS-1', orderId: '', customerId: 'c-ns', customer: 'Northstar Apparel Co., Limited', currency: 'USD', amount: 10000, open: 10000, issuedAt: '2026-10-05', due: '2026-11-05', financeStatus: 'confirmed' as const };
    const invZh = { id: 'inv-zh', code: 'CI-ZH-1', orderId: '', customerId: 'c-zh', customer: '星北贸易集团', currency: 'USD', amount: 8000, open: 8000, issuedAt: '2026-10-06', due: '2026-11-06', financeStatus: 'confirmed' as const };
    s.invoices.push(invNs as any, invZh as any);
    s.receipts.push(
      { id: 'r-swift-abbr', code: 'BR-SW-1', date: '2026-10-12', payer: 'NORTHSTAR APPAREL CO LTD', amount: 2500, remaining: 2500, currency: 'USD', ref: 'SWIFT-01', state: 'unmatched' },
      { id: 'r-alias-corp', code: 'BR-AL-1', date: '2026-10-14', payer: 'Star North Holdings Corporation', amount: 1500, remaining: 1500, currency: 'USD', ref: 'SWIFT-02', state: 'unmatched' },
      // 明确归属给 c-other 的资金绝不被同名/别名回退误纳入 c-ns
      { id: 'r-assigned-other', code: 'BR-OT-1', date: '2026-10-15', payer: 'NORTHSTAR APPAREL CO LTD', amount: 900, remaining: 900, currency: 'USD', ref: 'SWIFT-03', state: 'unmatched' },
    );
    s.orderFunding!.assignments.push({
      id: 'fa-other', receiptId: 'r-assigned-other', customerId: 'c-other', orderId: null, amount: 900, currency: 'USD',
      note: '指定归属他客', state: 'active', createdAt: now, updatedAt: now, actor: '林舒', history: [],
    });

    // 与 mistPayerMatchesInvoice 完全同源
    for (const payer of ['NORTHSTAR APPAREL CO LTD', 'Northstar Apparel Company, Ltd.', 'Other Buyer GmbH', '']) {
      expect(mistPayerMatchesCustomer(s, 'c-ns', payer)).toBe(mistPayerMatchesInvoice(s, invNs, payer));
    }
    expect(mistPayerMatchesCustomer(s, 'c-zh', 'Star North Holdings Corporation')).toBe(true);
    expect(mistPayerMatchesCustomer(s, 'c-zh', 'STAR NORTH TRADING')).toBe(true);
    expect(mistPayerMatchesCustomer(s, 'c-other', 'NORTHSTAR APPAREL CO LTD')).toBe(false);

    // 1) c-ns：SWIFT 缩写水单 BR-SW-1 (2500) 正确列入 unapplied，BR-OT-1 已归属 c-other 被排除
    const nsSec = customerStatementContent(s, 'c-ns', asOf).sections[0];
    expect(nsSec.unapplied.map(u => [u.code, u.amount])).toEqual([['BR-SW-1', '2500.00']]);
    expect(nsSec).toMatchObject({ totalOpen: '10000.00', totalUnapplied: '2500.00', net: '7500.00' });

    // 2) c-zh：关系智库英文别名（含 Corporation -> Corp 归一）水单 BR-AL-1 与 BR-SW-1（别名命中且未归属）均被识别，不虚高净欠款
    const zhSec = customerStatementContent(s, 'c-zh', asOf).sections[0];
    expect(zhSec.unapplied.map(u => [u.code, u.amount])).toEqual([['BR-SW-1', '2500.00'], ['BR-AL-1', '1500.00']]);
    expect(zhSec).toMatchObject({ totalOpen: '8000.00', totalUnapplied: '4000.00', net: '4000.00' });
    expect(customerStatementBlocker(s, 'c-ns', asOf)).toBeNull();
  });

  it('贷项抵扣使用 platformCreditAppliedMinor 真源：排除已冲回退款与晚于对账日的抵扣', () => {
    const s = makeState();
    s.invoices.push({
      id: 'inv-cr', code: 'CI-CR-1', orderId: '', customerId: 'c-ns', customer: 'Northstar Apparel Co., Limited',
      currency: 'USD', amount: 5000, open: 4400, issuedAt: '2026-10-05', due: '2026-11-05', financeStatus: 'confirmed',
    } as any);
    s.payments.push(
      { id: 'pay-ref-1', code: 'PV-REF-1', date: '2026-10-10', payee: 'Northstar Apparel Co., Limited', amount: 300, currency: 'USD', ref: 'CN退款' },
      { id: 'pay-ref-rev', code: 'PAY-REV-1', date: '2026-10-11', payee: 'Northstar Apparel Co., Limited', amount: -300, currency: 'USD', ref: '冲回 PV-REF-1 · 退票', reversalOf: 'pay-ref-1' },
      { id: 'pay-ref-legacy', code: 'PV-REF-2', date: '2026-10-12', payee: 'Northstar Apparel Co., Limited', amount: 200, currency: 'USD', ref: '旧CN退款' },
      { id: 'pay-ref-legacy-rev', code: 'PAY-REV-2', date: '2026-10-13', payee: 'Northstar Apparel Co., Limited', amount: -200, currency: 'USD', ref: '冲回 PV-REF-2 · 旧版冲回' },
    );
    s.platform.creditApplications.push(
      // 有效抵扣（asOf 当天及之前）
      { id: 'ca-ok', creditId: 'cn-1', invoiceId: 'inv-cr', amount: 600, at: '2026-10-15T04:00:00.000Z', actor: '林舒' } as any,
      // 晚于 asOf 的抵扣，不应倒灌入 2026-10-20 对账单
      { id: 'ca-future', creditId: 'cn-1', invoiceId: 'inv-cr', amount: 400, at: '2026-10-25T04:00:00.000Z', actor: '林舒' } as any,
      // 关联已冲回退款（reversalOf / legacy ref）的非活跃记录，必须排除
      { id: 'ca-rev-1', creditId: 'cn-1', invoiceId: 'inv-cr', paymentId: 'pay-ref-1', amount: 300, at: '2026-10-10T04:00:00.000Z', actor: '林舒' } as any,
      { id: 'ca-rev-2', creditId: 'cn-1', invoiceId: 'inv-cr', paymentId: 'pay-ref-legacy', amount: 200, at: '2026-10-12T04:00:00.000Z', actor: '林舒' } as any,
    );

    const lineOct20 = customerStatementContent(s, 'c-ns', '2026-10-20').sections[0].lines[0];
    expect(lineOct20.credited).toBe('600.00');

    const lineOct30 = customerStatementContent(s, 'c-ns', '2026-10-30').sections[0].lines[0];
    expect(lineOct30.credited).toBe('1000.00');
  });

  it('无同币种 bankAccounts 台账账户时按币种安全回退 companyProfile 银行字段，并严防跨币种/多币种未确认/已销户误用', () => {
    const s = makeState();
    s.settings.companyProfile = {
      ...s.settings.companyProfile,
      legalName: '杭州竹语服饰有限公司',
      englishName: 'Hangzhou Bamboo Apparel Co., Ltd.',
      bankName: 'Bank of China Hangzhou',
      bankAccount: '3753 5832 0011',
      swift: 'BKCHCNBJ910',
      defaultCurrency: 'USD',
    } as MistState['settings']['companyProfile'];
    s.invoices.push(
      { id: 'inv-usd', code: 'CI-USD-1', orderId: '', customerId: 'c-ns', customer: 'Northstar Apparel Co., Limited', currency: 'USD', amount: 1000, open: 1000, issuedAt: '2026-10-05', due: '2026-11-05', financeStatus: 'confirmed' } as any,
      { id: 'inv-eur', code: 'CI-EUR-1', orderId: '', customerId: 'c-ns', customer: 'Northstar Apparel Co., Limited', currency: 'EUR', amount: 800, open: 800, issuedAt: '2026-10-05', due: '2026-11-05', financeStatus: 'confirmed' } as any,
    );

    // 1) companyProfile.defaultCurrency === 'USD'：USD 段回退命中，EUR 段严禁跨币种复用 USD 账号
    const multi = customerStatementContent(s, 'c-ns', asOf);
    expect(multi.sections.find(sec => sec.currency === 'USD')!.remit).toEqual([{
      bankName: 'Bank of China Hangzhou',
      accountName: 'Hangzhou Bamboo Apparel Co., Ltd.',
      accountNo: '3753 5832 0011',
      swift: 'BKCHCNBJ910',
    }]);
    expect(multi.sections.find(sec => sec.currency === 'EUR')!.remit).toEqual([]);

    // 2) 未填 defaultCurrency 且多币种对账单：绝不将未确认币种的抬头账号当作多币种账户
    s.settings.companyProfile!.defaultCurrency = '';
    const unconfirmedMulti = customerStatementContent(s, 'c-ns', asOf);
    expect(unconfirmedMulti.sections.find(sec => sec.currency === 'USD')!.remit).toEqual([]);
    expect(unconfirmedMulti.sections.find(sec => sec.currency === 'EUR')!.remit).toEqual([]);

    // 3) 未填 defaultCurrency 但仅单币种且未建 bankAccounts 台账：允许回退
    s.invoices = s.invoices.filter(inv => inv.currency === 'USD');
    const singleCurrency = customerStatementContent(s, 'c-ns', asOf);
    expect(singleCurrency.sections[0].remit).toEqual([{
      bankName: 'Bank of China Hangzhou',
      accountName: 'Hangzhou Bamboo Apparel Co., Ltd.',
      accountNo: '3753 5832 0011',
      swift: 'BKCHCNBJ910',
    }]);

    // 4) 若台账已将同账号 USD 户销户，即使 defaultCurrency === 'USD' 也绝不复活已销户账号
    s.settings.companyProfile!.defaultCurrency = 'USD';
    s.bankAccounts = [{
      id: 'ba-closed-usd',
      code: 'BA-USD-1',
      name: 'Old USD',
      bankName: 'Bank of China Hangzhou',
      accountNo: '375358320011',
      currency: 'USD',
      openingDate: '2026-01-01',
      openingBalance: 0,
      createdAt: now,
      actor: '林舒',
      closed: { date: '2026-10-01', at: now, actor: '林舒', reason: '已销户' },
    }];
    expect(customerStatementContent(s, 'c-ns', asOf).sections[0].remit).toEqual([]);
  });

  it('W73-Fix-D: 不吞没非投影 MistCommandError，customerStatementBlocker 严格校验资金一致性，且 received/bankCharges/writtenOff 严格按 asOf 截止', () => {
    const s = makeState();
    // 1) 非投影 MistCommandError（如无效金额）绝不被 customerHasStatementItems 吞没
    s.invoices.push({
      id: 'inv-bad-amt', code: 'CI-BAD', orderId: '', customerId: 'c-ns', customer: 'Northstar Apparel Co., Limited',
      currency: 'USD', amount: 100, open: 100.005, issuedAt: '2026-10-05', due: '2026-11-05', financeStatus: 'confirmed',
    } as any);
    expect(() => customerHasStatementItems(s, 'c-ns', asOf)).toThrow(/两位小数/);

    // 2) 资金归属超出到账金额时，customerStatementBlocker 绝不吞没错误而误报无需对账单
    const s2 = makeState();
    s2.receipts.push({ id: 'r-over', code: 'BR-OV', date: '2026-10-10', payer: 'Northstar Apparel Co., Limited', amount: 50, remaining: 50, currency: 'USD', ref: 'OV', state: 'unmatched' });
    s2.orderFunding!.assignments.push({
      id: 'fa-over', receiptId: 'r-over', customerId: 'c-ns', orderId: null, amount: 80, currency: 'USD',
      note: '异常超额归属', state: 'active', createdAt: now, updatedAt: now, actor: '林舒', history: [],
    });
    expect(() => customerStatementBlocker(s2, 'c-ns', asOf)).toThrow('到账资金归属与核销不一致');

    // 3) 晚于 asOf 的核销/扣费/尾差不倒灌历史对账单，晚于 asOf 的冲回不抹除历史事实
    const s3 = makeState();
    s3.invoices.push({
      id: 'inv-asof', code: 'CI-ASOF', orderId: '', customerId: 'c-ns', customer: 'Northstar Apparel Co., Limited',
      currency: 'USD', amount: 1000, open: 600, issuedAt: '2026-10-01', due: '2026-11-01', financeStatus: 'confirmed',
      bankCharges: [
        { id: 'bc-pre', amount: 15, currency: 'USD', at: '2026-10-10T02:00:00Z', actor: '林舒', reversed: { at: '2026-10-25T02:00:00Z', actor: '林舒', reason: '次日后冲回' } },
        { id: 'bc-post', amount: 20, currency: 'USD', at: '2026-10-25T02:00:00Z', actor: '林舒' },
      ],
      writeoffs: [
        { id: 'wo-post', kind: 'difference', amount: 5, currency: 'USD', reason: '尾差', at: '2026-10-26T02:00:00Z', actor: '林舒' },
      ],
    } as any);
    s3.receipts.push(
      { id: 'r-pre', code: 'BR-PRE', date: '2026-10-10', payer: 'Northstar Apparel Co., Limited', amount: 100, remaining: 0, currency: 'USD', ref: 'PRE', state: 'matched' },
      { id: 'r-post', code: 'BR-POST', date: '2026-10-25', payer: 'Northstar Apparel Co., Limited', amount: 300, remaining: 0, currency: 'USD', ref: 'POST', state: 'matched' },
    );
    s3.allocations.push(
      { id: 'a-post', receiptId: 'r-post', invoiceId: 'inv-asof', amount: 300, currency: 'USD', createdAt: '2026-10-25T02:00:00Z', actor: '林舒' } as any,
    );
    s3.financeReversals = [{
      id: 'rev-pre', kind: 'allocation', targetId: 'a-pre', at: '2026-10-25T02:00:00Z', actor: '林舒', reason: '晚于 asOf 冲回',
      allocation: { id: 'a-pre', receiptId: 'r-pre', invoiceId: 'inv-asof', amount: 100, currency: 'USD', createdAt: '2026-10-10T02:00:00Z', actor: '林舒' },
    } as any];
    const line20 = customerStatementContent(s3, 'c-ns', '2026-10-20').sections[0].lines[0];
    expect(line20).toMatchObject({ received: '100.00', bankCharges: '15.00', writtenOff: '0.00' });
    const line30 = customerStatementContent(s3, 'c-ns', '2026-10-30').sections[0].lines[0];
    expect(line30).toMatchObject({ received: '300.00', bankCharges: '20.00', writtenOff: '5.00' });
  });

  it('applyCustomerStatementCommand 直接入口拒绝 undefined/null/数组/字符串及非法 type/payload 且零状态变更', () => {
    const c: MistContext = { id: () => 'soa-guard', now, actorId: 'fin', actorName: '林舒' };
    const state = makeState();
    delete (state as any).customerStatements;
    const before = structuredClone(state);
    const badInputs: unknown[] = [
      undefined,
      null,
      [],
      'bad',
      { type: 123, payload: {} },
      { type: 'finance.statement.generate', payload: undefined },
      { type: 'finance.statement.generate', payload: null },
      { type: 'finance.statement.generate', payload: [] },
      { type: 'finance.statement.generate', payload: 'bad' },
    ];
    for (const input of badInputs) {
      let caught: unknown;
      try {
        applyCustomerStatementCommand(state, input as any, c);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(MistCommandError);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as MistCommandError).code).toBe('VALIDATION');
      expect((caught as MistCommandError).message).toBe('操作格式无效');
      expect(state).toEqual(before);
      expect('customerStatements' in state).toBe(false);
    }
  });
});
