import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { MIST_DEMO_ACCOUNTS } from './mistAccounts';
import { customerStatementContent } from './mistCustomerStatement';
import { teamRow } from './mistTeam';
import { applyOpeningCommand, mistInvoiceCustomerId, mistInvoiceCustomerName, mistPayerMatchesCustomer, mistPayerMatchesInvoice } from './mistOpeningBalance';
import { monthlyVouchers } from './mistVoucherExport';
import { billOpenMinor } from './mistPayables';

function fixture() {
  let i = 0; const ctx = { id: () => `ob-${++i}`, now: '2026-10-18T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext;
  let state = createMistState(ctx, 'empty');
  const run = (command: { type: string; payload: unknown }) => { const r = applyMistCommand(state, command as MistCommand, ctx); state = r.state; return r.result as any; };
  run({ type: 'market.import', payload: { kind: 'customer', rows: [{ code: 'C-NW', name: 'Nordic Wear AB', currency: 'USD', owner: '顾言' }, { code: 'C-BY', name: '博远纺织', currency: 'CNY' }] } });
  return { run, get state() { return state as MistState; } };
}
const row = (over: Record<string, string> = {}) => ({ customer: 'C-NW', reference: 'CI-2026-0815', issuedAt: '2026-08-15', due: '2026-09-14', currency: 'usd', originalAmount: '48,000', amount: '33600', note: '定金已收', ...over });

describe('期初未结应收', () => {
  it('客户改名后票据保留开票名，台账显示新名，付款方按新旧名都视为同名', () => {
    const f = fixture();
    f.run({ type: 'opening.receivable.import', payload: { rows: [row()] } });
    const customer = f.state.customers.find(c => c.code === 'C-NW')!;
    f.run({ type: 'market.customer.update', payload: { id: customer.id, patch: { name: 'Nordic Wear Group AB' } } });
    const invoice = f.state.invoices[0];
    expect(invoice.customer).toBe('Nordic Wear AB');
    expect(mistInvoiceCustomerName(f.state, invoice)).toBe('Nordic Wear Group AB');
    expect(mistPayerMatchesInvoice(f.state, invoice, ' nordic wear group ab ')).toBe(true);
    expect(mistPayerMatchesInvoice(f.state, invoice, 'Nordic Wear AB')).toBe(true);
    expect(mistPayerMatchesInvoice(f.state, invoice, '其他公司')).toBe(false);
  });
  it('付款方按关系智库别名（英文名）及忽略大小写、标点的写法视为同名', () => {
    const f = fixture();
    f.run({ type: 'opening.receivable.import', payload: { rows: [row()] } });
    const invoice = f.state.invoices[0], customerId = f.state.customers.find(c => c.code === 'C-NW')!.id;
    expect(mistPayerMatchesInvoice(f.state, invoice, 'NORDIC WEAR AB.')).toBe(true);
    expect(mistPayerMatchesInvoice(f.state, invoice, 'NORDIC KLADER AKTIEBOLAG')).toBe(false);
    const relations = ((f.state as unknown as { market: { relations: Array<{ customerId?: string; name: string; aliases: string[] }> } }).market.relations ||= []);
    const relation = relations.find(r => r.customerId === customerId);
    if (relation) relation.aliases = [...(relation.aliases || []), 'Nordic Kläder Aktiebolag']; else relations.push({ customerId, name: 'Nordic Wear AB', aliases: ['Nordic Kläder Aktiebolag'] });
    expect(mistPayerMatchesInvoice(f.state, invoice, 'NORDIC KLÄDER AKTIEBOLAG')).toBe(true);
    expect(mistPayerMatchesInvoice(f.state, invoice, 'Other Trading Ltd')).toBe(false);
    expect(mistPayerMatchesCustomer(f.state, customerId, 'NORDIC KLÄDER AKTIEBOLAG')).toBe(true);
    expect(mistPayerMatchesCustomer(f.state, customerId, 'Nordic Wear AB')).toBe(true);
    expect(mistPayerMatchesCustomer(f.state, '', 'Nordic Wear AB')).toBe(false);
    expect(mistPayerMatchesCustomer(f.state, customerId, '   ')).toBe(false);
  });
  it('期初应收作废仅被有效贷项抵扣拦截，已冲回失效的贷项记录不阻断作废', () => {
    const f = fixture();
    const { ids: [invoiceId] } = f.run({ type: 'opening.receivable.import', payload: { rows: [row({ originalAmount: '500', amount: '500' })] } });
    f.state.payments.push(
      { id: 'pay-ob-1', code: 'PV-OB-1', date: '2026-10-16', payee: 'Nordic Wear AB', amount: 100, currency: 'USD', ref: 'CN退款' },
      { id: 'pay-ob-rev', code: 'PAY-OB-REV', date: '2026-10-17', payee: 'Nordic Wear AB', amount: -100, currency: 'USD', ref: '冲回 PV-OB-1 · 退票', reversalOf: 'pay-ob-1' },
    );
    f.state.platform.creditApplications.push(
      { id: 'ca-ob-rev', creditId: 'cn-ob', invoiceId, paymentId: 'pay-ob-1', amount: 100, at: '2026-10-16T02:00:00Z', actor: '周敏' } as any,
    );
    // 已冲回退款的失效记录不阻断作废
    f.run({ type: 'opening.receivable.void', payload: { invoiceId, reason: '仅有已冲回贷项记录，允许作废' } });
    expect(f.state.invoices[0]).toMatchObject({ voidReason: '仅有已冲回贷项记录，允许作废', open: 0 });
    // 有效贷项抵扣仍严格阻断作废
    const { ids: [invoiceId2] } = f.run({ type: 'opening.receivable.import', payload: { rows: [row({ reference: 'CI-2026-0815-V2', originalAmount: '500', amount: '500' })] } });
    f.state.platform.creditApplications.push(
      { id: 'ca-ob-live', creditId: 'cn-ob', invoiceId: invoiceId2, amount: 100, at: '2026-10-17T02:00:00Z', actor: '周敏' } as any,
    );
    expect(() => f.run({ type: 'opening.receivable.void', payload: { invoiceId: invoiceId2, reason: '尝试作废已抵扣期初应收' } })).toThrow('已有贷项抵扣');
  });
  it('权限为开票权；市场导入不接受期初类型', () => {
    expect(mistCommandPermission({ type: 'opening.receivable.import', payload: { rows: [] } } as unknown as MistCommand)).toBe('invoices:write');
    expect(mistCommandPermission({ type: 'opening.receivable.void', payload: { invoiceId: 'x', reason: 'y' } } as unknown as MistCommand)).toBe('invoices:write');
    expect(() => mistCommandPermission({ type: 'market.import', payload: { kind: 'openingReceivable', rows: [] } } as unknown as MistCommand)).toThrow('导入类型无效');
  });
  it('按客户编码登记未收余额，归属客户、已确认，进入对账单、团队逾期与核销', () => {
    const f = fixture();
    expect(f.run({ type: 'opening.receivable.import', payload: { rows: [row(), row({ customer: '博远纺织', reference: 'FP-0001', currency: 'CNY', originalAmount: '', amount: '12000.50', due: '2026-11-30' })] } }).imported).toBe(2);
    const [usd, cny] = f.state.invoices;
    const customer = f.state.customers.find(c => c.code === 'C-NW')!;
    expect(usd).toMatchObject({ code: 'CI-2026-0815', orderId: '', customer: 'Nordic Wear AB', customerId: customer.id, amount: 33600, open: 33600, currency: 'USD', issuedAt: '2026-08-15', financeStatus: 'confirmed', opening: { originalAmount: 48000, note: '定金已收' } });
    expect(cny).toMatchObject({ amount: 12000.5, opening: { originalAmount: 12000.5 } });
    expect(mistInvoiceCustomerId(f.state, usd)).toBe(customer.id);
    const statement = customerStatementContent(f.state, customer.id, '2026-10-18');
    expect(statement.sections[0].lines[0]).toMatchObject({ code: 'CI-2026-0815', reference: '期初', open: '33600.00' });
    expect(teamRow(f.state, { id: 'demo-sales', name: '顾言' }, '2026-10-18').receivables.map(r => r.code)).toEqual(['CI-2026-0815']);
    // 到账核销
    f.state.receipts.push({ id: 'r1', code: 'RCV-1', date: '2026-10-17', payer: 'Nordic Wear AB', amount: 10000, remaining: 10000, currency: 'USD', ref: '', state: 'unmatched' } as any);
    f.run({ type: 'finance.reconcile', payload: { receiptId: 'r1', invoiceId: usd.id, amount: 10000 } });
    expect(f.state.invoices[0].open).toBe(23600);
    expect(() => f.run({ type: 'opening.receivable.void', payload: { invoiceId: usd.id, reason: '录错' } })).toThrow('须先冲回核销');
  });
  it('逐行校验：客户、重复发票号、日期、金额；整批不导入', () => {
    const f = fixture();
    let message = '';
    try { f.run({ type: 'opening.receivable.import', payload: { rows: [
      row(), row(),
      row({ reference: 'A2', customer: '不存在' }),
      row({ reference: 'A3', issuedAt: '2026-10-19' }),
      row({ reference: 'A4', due: '2026-08-01' }),
      row({ reference: 'A5', amount: '50000' }),
      row({ reference: 'A6', amount: '0' }),
      row({ reference: 'A7', amount: '1.234' }),
    ] } }); } catch (e) { message = (e as Error).message; }
    expect(message).toContain('共 7 行不通过');
    expect(message).toContain('第 3 行：发票号 CI-2026-0815 已存在');
    expect(message).toContain('第 4 行：客户“不存在”未建档');
    expect(message).toContain('第 5 行：开票日期不能晚于今天');
    expect(message).toContain('第 6 行：到期日不能早于开票日期');
    expect(message).toContain('第 7 行：未收余额不能大于票面金额');
    expect(message).toContain('第 8 行：未收余额须大于 0');
    expect(message).toContain('第 9 行：未收余额须为最多两位小数');
    expect(f.state.invoices).toHaveLength(0);
  });
  it('作废：须填原因，只限期初登记，作废后不计余额，不可重复', () => {
    const f = fixture();
    f.run({ type: 'opening.receivable.import', payload: { rows: [row()] } });
    const id = f.state.invoices[0].id;
    expect(() => f.run({ type: 'opening.receivable.void', payload: { invoiceId: id, reason: ' ' } })).toThrow('请填写作废原因');
    f.run({ type: 'opening.receivable.void', payload: { invoiceId: id, reason: '金额录错，重登' } });
    expect(f.state.invoices[0]).toMatchObject({ voidReason: '金额录错，重登', voidedBy: '周敏', open: 0 });
    expect(() => f.run({ type: 'opening.receivable.void', payload: { invoiceId: id, reason: 'x' } })).toThrow('已作废');
    // 作废的登记保留原号留痕，重登须换号
    expect(() => f.run({ type: 'opening.receivable.import', payload: { rows: [row()] } })).toThrow('重登请加后缀');
    expect(f.run({ type: 'opening.receivable.import', payload: { rows: [row({ reference: 'CI-2026-0815-R' })] } }).imported).toBe(1);
  });
  it.each(['核销调整', '银行扣费'])('期初票须先冲回有效%s，凭证与作废状态一致', kind => {
    const f = fixture();
    const { ids: [invoiceId] } = f.run({ type: 'opening.receivable.import', payload: { rows: [row({ originalAmount: '12', amount: '12' })] } });
    let reverse: any;
    let allocationId: string | undefined;
    if (kind === '银行扣费') {
      f.run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-18', payer: 'Nordic Wear AB', amount: 5, currency: 'USD', ref: 'BANK-1' }] } });
      const receiptId = f.state.receipts[0].id;
      f.run({ type: 'finance.reconcile', payload: { receiptId, lines: [{ invoiceId, amount: 5 }] } });
      const { id: chargeId } = f.run({ type: 'finance.receivable.bankCharge', payload: { invoiceId, receiptId, amount: 1, reason: '银行费用' } });
      allocationId = f.state.allocations[0].id;
      // Wave 44 Track 3: 存在关联该笔到账的未冲回银行扣费时，直接冲回核销须被 PRECONDITION 拦截
      let reverseErr: any;
      try {
        f.run({ type: 'finance.allocation.reverse', payload: { allocationId, reason: '更正原分配' } });
      } catch (e) {
        reverseErr = e;
      }
      expect(reverseErr).toBeTruthy();
      expect(reverseErr.code).toBe('PRECONDITION');
      expect(reverseErr.message).toContain('未冲回银行扣费');
      reverse = { type: 'finance.receivable.bankCharge.reverse', payload: { invoiceId, chargeId, reason: '冲回原扣费' } };
    } else {
      const { id: writeoffId } = f.run({ type: 'finance.receivable.writeoff', payload: { invoiceId, kind: 'difference', amount: 1, reason: '尾差' } });
      reverse = { type: 'finance.receivable.writeoff.reverse', payload: { invoiceId, writeoffId, reason: '冲回原尾差' } };
    }
    const voidCommand = { type: 'opening.receivable.void', payload: { invoiceId, reason: '移除重复期初登记' } };
    f.run({ type: 'fxrate.period.save', payload: { month: '2026-10', currency: 'USD', rate: '7.10', source: '月末牌价' } });
    const voucherLines = () => monthlyVouchers(f.state, '2026-10').filter(v => v.source === 'CI-2026-0815');
    expect(voucherLines()).toHaveLength(2);
    expect(() => f.run(voidCommand)).toThrow(kind === '银行扣费' ? '须先冲回核销' : '须先冲回' + kind);
    expect(f.state.invoices[0].open).toBe(kind === '银行扣费' ? 6 : 11);
    f.run(reverse);
    if (allocationId) {
      f.run({ type: 'finance.allocation.reverse', payload: { allocationId, reason: '更正原分配' } });
    }
    // P1-1 不可变账实：原分录保留，同时生成对称「冲回」反向分录，各科目借贷净额严格归零
    const afterReverse = voucherLines();
    expect(afterReverse).toHaveLength(4);
    expect(afterReverse.filter(v => v.summary.startsWith('冲回'))).toHaveLength(2);
    for (const account of new Set(afterReverse.map(v => v.account))) {
      const netMinor = afterReverse.filter(v => v.account === account).reduce((sum, v) => sum + Math.round((v.debit || 0) * 100) - Math.round((v.credit || 0) * 100), 0);
      expect(netMinor).toBe(0);
    }
    expect(f.state.invoices[0].open).toBe(12);
    f.run(voidCommand);
    expect(f.state.invoices[0]).toMatchObject({ voidReason: '移除重复期初登记', open: 0 });
  });

  it('期初应付：按供应商编码登记未付余额，可按票据付款与作废', () => {
    const f = fixture();
    f.run({ type: 'market.import', payload: { kind: 'supplier', rows: [{ code: 'SUP-001', name: '江南成衣厂', type: '成衣', capabilities: '外套', capacity: '1000', capacityUnit: '件/月', leadDays: '30' }] } });
    const ap = (over: Record<string, string> = {}) => ({ supplier: 'sup-001', invoiceNo: '3301-881', invoiceDate: '2026-09-05', due: '2026-10-05', currency: 'cny', originalAmount: '113,000', taxAmount: '13000', amount: '60000', note: '已付 53000', ...over });
    expect(f.run({ type: 'opening.payable.import', payload: { rows: [ap(), ap({ supplier: '江南成衣厂', invoiceNo: '3301-882', originalAmount: '', taxAmount: '', amount: '500' })] } }).imported).toBe(2);
    const [bill, small] = (f.state as any).payables.bills;
    expect(bill).toMatchObject({ code: 'AP-2610-001', supplier: '江南成衣厂', invoiceNo: '3301-881', currency: 'CNY', amount: 60000, taxAmount: 13000, lines: [], state: 'open', opening: { originalAmount: 113000 } });
    expect(small).toMatchObject({ code: 'AP-2610-002', amount: 500, taxAmount: 0, opening: { originalAmount: 500 } });
    expect(billOpenMinor(f.state as any, bill)).toBe(6000000);
    let message = '';
    try { f.run({ type: 'opening.payable.import', payload: { rows: [ap(), ap({ invoiceNo: 'X1', supplier: '无此厂' }), ap({ invoiceNo: 'X2', taxAmount: '200000' }), ap({ invoiceNo: 'X3', invoiceDate: '2026-12-01', due: '2026-12-31' })] } }); } catch (e) { message = (e as Error).message; }
    expect(message).toContain('第 2 行：该供应商的发票号 3301-881 已登记过');
    expect(message).toContain('第 3 行：供应商“无此厂”未建档');
    expect(message).toContain('第 4 行：税额不能大于价税合计');
    expect(message).toContain('第 5 行：发票日期不能晚于今天');
    f.run({ type: 'payable.bill.void', payload: { id: small.id, reason: '录错' } });
    expect((f.state as any).payables.bills[1].state).toBe('void');
  });

  it('Wave 29 Track 2 (P1-2): 严格校验公历日期，8 处统一拒绝 2026-02-31 / 2026-09-31 / 2026-99-99 / 2026-10-00 且放行闰日 2024-02-29', async () => {
    const { mistImportDate } = await import('./mistImport');
    const { statementAge } = await import('./mistCustomerStatement');
    const { normalizeFabricCostStandardInput } = await import('./mistFabricCosting');
    const { applyQcDispositionCommand } = await import('./mistQcDisposition');
    const { applyEmailCommand } = await import('./mistEmail');

    const invalidDays = ['2026-02-31', '2026-09-31', '2026-99-99', '2026-10-00'];

    // 1) mistImportDate
    for (const bad of invalidDays) {
      expect(() => mistImportDate(bad, '合作起始日')).toThrow('YYYY-MM-DD');
    }
    expect(mistImportDate('2024-02-29', '合作起始日')).toBe('2024-02-29');
    expect(mistImportDate('2024/2/29', '合作起始日')).toBe('2024-02-29');

    // 2) mistOpeningBalance（期初应收 + 期初应付）
    const f = fixture();
    f.run({ type: 'market.import', payload: { kind: 'supplier', rows: [{ code: 'SUP-CAL', name: '公历测试厂', type: '成衣', capabilities: '外套', capacity: '1000', capacityUnit: '件/月', leadDays: '30' }] } });
    for (const bad of invalidDays) {
      expect(() => f.run({
        type: 'opening.receivable.import',
        payload: { rows: [{ customer: 'C-NW', reference: `AR-${bad}`, issuedAt: bad, due: '2026-10-10', currency: 'USD', amount: '100' }] },
      })).toThrow(/开票日期/);
      expect(() => f.run({
        type: 'opening.receivable.import',
        payload: { rows: [{ customer: 'C-NW', reference: `AR-D-${bad}`, issuedAt: '2026-09-01', due: bad, currency: 'USD', amount: '100' }] },
      })).toThrow(/到期日/);
      expect(() => f.run({
        type: 'opening.payable.import',
        payload: { rows: [{ supplier: 'SUP-CAL', invoiceNo: `AP-${bad}`, invoiceDate: bad, due: '2026-10-10', currency: 'CNY', amount: '100' }] },
      })).toThrow(/发票日期/);
      expect(() => f.run({
        type: 'opening.payable.import',
        payload: { rows: [{ supplier: 'SUP-CAL', invoiceNo: `AP-D-${bad}`, invoiceDate: '2026-09-01', due: bad, currency: 'CNY', amount: '100' }] },
      })).toThrow(/到期日/);
    }
    // 闰日 2024-02-29 合法放行
    expect(f.run({
      type: 'opening.receivable.import',
      payload: { rows: [{ customer: 'C-NW', reference: 'AR-LEAP', issuedAt: '2024-02-29', due: '2024-03-31', currency: 'USD', amount: '100' }] },
    }).imported).toBe(1);
    expect(f.run({
      type: 'opening.payable.import',
      payload: { rows: [{ supplier: 'SUP-CAL', invoiceNo: 'AP-LEAP', invoiceDate: '2024-02-29', due: '2024-03-31', currency: 'CNY', amount: '100' }] },
    }).imported).toBe(1);

    // 3) mistCustomerStatement statementAge
    for (const bad of invalidDays) {
      expect(statementAge(bad, '2026-10-15')).toEqual({ days: null, bucket: 'unknown' });
      expect(statementAge('2026-09-01', bad)).toEqual({ days: null, bucket: 'unknown' });
    }
    expect(statementAge('2024-02-29', '2024-03-10')).toEqual({ days: 10, bucket: '1-30' });

    // 4) mistFabricCosting normalizeFabricCostStandardInput
    const baseStandard = {
      supplierName: '公历核价标准',
      effectiveFrom: '2024-02-29',
      active: true,
      orderTiers: [
        {
          id: 'tier-1',
          label: '标准单（≥100米）',
          colorCondition: { maxColors: 2 },
          minMeters: 100,
          processingAdjustment: 0,
          normalYieldFactor: 1.15,
          specialDefaultYieldFactor: 1.2,
          specialFiberYieldFactors: {},
        },
      ],
      baseFeeMatrix: {
        primaryFiberThreshold: 60,
        primaryFiberKeys: ['wool'],
        yarnCountTiers: [{ yarnCount: 40, highTierFee: 30, blendTierFee: 25 }],
      },
      weightRules: {
        baseMinGsm: 400,
        baseMaxGsm: 500,
        lightWeightStep: { stepGsm: 50, deltaPerStep: -2, maxDiscount: 6 },
        heavyTiers: [],
      },
      selvedgeTextFee: 2,
      seriesAddons: [],
      specialBlendAddons: [],
      finishAddons: [],
    };
    for (const bad of invalidDays) {
      expect(() => normalizeFabricCostStandardInput({ ...baseStandard, effectiveFrom: bad })).toThrow(/日历日期|有效日期/);
    }
    expect(normalizeFabricCostStandardInput(baseStandard).effectiveFrom).toBe('2024-02-29');

    // 5) mistQcDisposition rework due
    const qcState = structuredClone(f.state);
    qcState.orders.push({ id: 'o-qc', code: 'SO-QC', type: 'garment', customerId: qcState.customers[0].id } as any);
    qcState.fulfillment.qcTasks.push({
      id: 'qt-cal',
      code: 'QC-CAL',
      kind: 'production',
      stage: 'final',
      source: { kind: 'orderLine', orderId: 'o-qc', lineId: 'l-qc' },
      state: 'blocked',
      reportIds: ['qr-cal'],
    } as any);
    qcState.fulfillment.qcReports.push({ id: 'qr-cal', taskId: 'qt-cal', result: 'reject' } as any);
    const qcCtx = { id: () => `qc-${Math.random()}`, now: '2024-02-20T02:00:00Z', actorName: '业务', actorId: 'sales', can: () => true } as any;
    for (const bad of invalidDays) {
      expect(() => applyQcDispositionCommand(qcState, {
        type: 'fulfillment.qc.dispose',
        payload: { id: 'qt-cal', kind: 'rework', note: '返工', factory: '江南厂', due: bad },
      }, qcCtx)).toThrow(/格式无效/);
    }
    expect(applyQcDispositionCommand(qcState, {
      type: 'fulfillment.qc.dispose',
      payload: { id: 'qt-cal', kind: 'rework', note: '闰日返工', factory: '江南厂', due: '2024-02-29' },
    }, qcCtx).id).toBeTruthy();

    // 6) mistEmail followUp due
    const mailState = structuredClone(f.state);
    mailState.email.accounts = [{ id: 'acc-cal', address: 'sales@example.com', displayName: '销售', kind: 'personal', ownerId: 'sales', ownerName: '业务', memberNames: [], aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false }];
    mailState.email.messages = [{ id: 'msg-cal', accountId: 'acc-cal', folder: 'inbox', from: { name: 'Buyer', address: 'b@example.com' }, to: [], cc: [], subject: 'Test', snippet: '', body: '', at: '2026-10-13T01:00:00Z', unread: false, starred: false, links: [], followUpTaskIds: [], extracted: [], submissions: [], attachmentFileIds: [], example: false } as any];
    for (const bad of invalidDays) {
      expect(() => applyEmailCommand(mailState, {
        type: 'email.followUp',
        payload: { id: 'msg-cal', due: bad, note: '跟进' },
      }, qcCtx)).toThrow(/截止日格式无效/);
    }
    expect(applyEmailCommand(mailState, {
      type: 'email.followUp',
      payload: { id: 'msg-cal', due: '2024-02-29', note: '闰日跟进' },
    }, qcCtx).id).toBeTruthy();
  });

  it('W73-Fix-E: 严格校验千分位逗号位置，拒绝 1,2,3 等畸形金额并保留 48,000 / 1,234,567.89', () => {
    const f = fixture();
    for (const bad of ['1,2,3', '12,34', ',100', '100,', '1,,000', '0,100']) {
      expect(() => f.run({
        type: 'opening.receivable.import',
        payload: { rows: [row({ reference: `BAD-${bad}`, amount: bad, originalAmount: '' })] },
      })).toThrow('最多两位小数的金额');
    }
    expect(f.run({
      type: 'opening.receivable.import',
      payload: { rows: [row({ reference: 'OK-COMMA', amount: '1,234,567.89', originalAmount: '2,000,000' })] },
    }).imported).toBe(1);
    expect(f.state.invoices[0].amount).toBe(1234567.89);
  });

  it('W158 P1-5: rejects missing or whitespace actorId and persists trimmed actorId on applyOpeningCommand', () => {
    const f = fixture();
    for (const actorId of [undefined, '', '   ']) {
      expect(() => applyOpeningCommand(f.state, { type: 'opening.receivable.void', payload: { invoiceId: 'missing', reason: 'x' } }, { id: () => 'x', now: '2026-10-18T02:00:00Z', actorName: '周敏', actorId })).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN', message: '需要真实账号' }),
      );
    }
    const imp = applyOpeningCommand(
      f.state,
      { type: 'opening.receivable.import', payload: { rows: [row({ reference: 'OB-TRIM-1' })] } },
      { id: () => 'ob-trim-1', now: '2026-10-18T02:00:00Z', actorName: '周敏', actorId: '  fin-trim  ' },
    ) as { ids: string[] };
    const inv = f.state.invoices.find(i => i.id === imp.ids[0])!;
    expect(inv.financeConfirmedById).toBe('fin-trim');
    expect((inv as any).opening.registeredById).toBe('fin-trim');
    applyOpeningCommand(
      f.state,
      { type: 'opening.receivable.void', payload: { invoiceId: inv.id, reason: '测试作废' } },
      { id: () => 'ob-trim-2', now: '2026-10-18T02:00:00Z', actorName: '周敏', actorId: '  fin-void  ' },
    );
    expect((inv as any).voidedById).toBe('fin-void');
  });
});
