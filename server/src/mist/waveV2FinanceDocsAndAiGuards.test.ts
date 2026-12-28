import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext } from '../shared/mistWorkspace';
import { customerStatementContent } from '../shared/mistCustomerStatement';
import { monthlyVouchers } from '../shared/mistVoucherExport';
import { preparePurchaseDocumentSnapshot } from '../shared/mistPurchaseDocument';
import { agentCommandRisk } from '../shared/mistAgentProposals';
import { quotationCostFileIds } from './filePrivacy';
import { projectReviewTask } from './access';
import { hasAutomationTriggerPermission } from './agentAutomations';
import { platformTaskStream } from './platformTaskStream';
import type { TokenPayload } from '../auth/tokenHelpers';

function ctxOf(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `v2-${++seq}`,
    now: '2026-10-20T06:00:00Z',
    actorId: 'u-fin',
    actorName: '财务',
    can: () => true,
    members: [
      { id: 'u-fin', name: '财务', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-mgr', name: '主管', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      orderReviewerIds: { fabric: ['u-mgr'], garment: ['u-mgr'] },
    },
    ...overrides,
  };
}

describe('Wave V2 财务引擎、单据隐私、审批投影与 AI/自动化后端守卫', () => {
  it('V2-01 + V2-02 + V2-03: 预付退款冲回/移出负额付款守卫非负余额，结汇/冲回按截至日与逐日余额防回填负余额', () => {
    const state = createMistState(ctxOf(), 'empty');
    state.bankAccounts = [
      { id: 'acc-usd', code: 'USD-1', name: '美元户', bankName: 'BOC', accountNo: '8888', currency: 'USD', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务' },
      { id: 'acc-cny', code: 'CNY-1', name: '人民币户', bankName: 'BOC', accountNo: '9999', currency: 'CNY', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务' },
    ];
    // 4 月 5 日才到账 1000 USD；若回填 3 月 28 日结汇卖出 1000 USD，必须拦截（防 3 月末出现 -1000 USD 幽灵汇兑损益）
    state.receipts = [
      { id: 'rc-apr', code: 'RC-APR', date: '2026-04-05', payer: 'Buyer', amount: 1000, remaining: 1000, currency: 'USD', ref: 'TT-APR', accountId: 'acc-usd', state: 'pending' },
    ];
    expect(() => applyMistCommand(state, {
      type: 'finance.fx.settle',
      payload: { date: '2026-03-28', amount: 1000, localAmount: 7200, fromAccountId: 'acc-usd', toAccountId: 'acc-cny', ref: 'FX-BACKDATE' },
    } as any, ctxOf())).toThrow(/截至 2026-03-28 余额只有 0\.00/);

    // 合法按 4 月 6 日结汇后，再在 4 月 7 日支用 7200 CNY、4 月 10 日新收 7200 CNY；冲回 4 月 6 日结汇将在 4 月 7 日打负，必须拦截
    let s2 = applyMistCommand(state, {
      type: 'finance.fx.settle',
      payload: { date: '2026-04-06', amount: 1000, localAmount: 7200, fromAccountId: 'acc-usd', toAccountId: 'acc-cny', ref: 'FX-OK' },
    } as any, ctxOf()).state;
    const fxId = s2.fxRecords![0].id;
    s2.payments.push({ id: 'pay-cny', code: 'PAY-CNY', date: '2026-04-07', payee: 'Vendor', amount: 7200, currency: 'CNY', ref: 'P-1', accountId: 'acc-cny' });
    s2.receipts.push({ id: 'rc-cny', code: 'RC-CNY', date: '2026-04-10', payer: 'Local', amount: 7200, remaining: 7200, currency: 'CNY', ref: 'R-2', accountId: 'acc-cny', state: 'pending' });
    expect(() => applyMistCommand(s2, {
      type: 'finance.fx.reverse',
      payload: { id: fxId, reason: '测试冲回' },
    } as any, ctxOf())).toThrow(/2026-04-07.*-7200\.00/);

    // V2-01 + V2-02: 负额预付退款入账到 USD-1 并已被结汇卖出，移出该负额付款或冲回预付退款均须拦截
    const s3 = createMistState(ctxOf(), 'empty');
    s3.bankAccounts = [
      { id: 'acc-usd', code: 'USD-1', name: '美元户', bankName: 'BOC', accountNo: '8888', currency: 'USD', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务' },
      { id: 'acc-cny', code: 'CNY-1', name: '人民币户', bankName: 'BOC', accountNo: '9999', currency: 'CNY', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务' },
    ];
    s3.payments = [
      { id: 'pay-ref', code: 'PAY-REF', date: '2026-04-01', payee: '甲厂', amount: -500, currency: 'USD', ref: '退款', accountId: 'acc-usd' },
    ];
    s3.fxRecords = [
      { id: 'fx-1', code: 'FX-1', kind: 'settlement', date: '2026-04-02', bankName: 'BOC', currency: 'USD', localCurrency: 'CNY', amount: 500, localAmount: 3600, rate: '7.20', ref: 'FX-01', fromAccountId: 'acc-usd', toAccountId: 'acc-cny', createdAt: '2026-04-02T00:00:00Z', actor: '财务' } as any,
    ];
    s3.payables = {
      bills: [], payments: [], allocations: [], plans: [], requests: [], settlements: [], reversals: [], deductions: [],
      prepaymentMoves: [
        { id: 'pm-1', code: 'PM-1', kind: 'refund', purchaseId: 'po-1', purchaseCode: 'CG-1', supplierId: 'sup-1', supplier: '甲厂', currency: 'USD', amount: 500, date: '2026-04-01', reference: 'REF-1', paymentId: 'pay-ref', at: '2026-04-01T00:00:00Z', actor: '财务', actorId: 'u-fin' } as any,
      ],
    };
    expect(() => applyMistCommand(s3, {
      type: 'finance.account.assign',
      payload: { kind: 'payment', id: 'pay-ref', accountId: null, reason: '尝试解除' },
    } as any, ctxOf())).toThrow(/结汇卖出/);
    expect(() => applyMistCommand(s3, {
      type: 'payable.prepayment.reverse',
      payload: { id: 'pm-1', reason: '尝试冲回退款' },
    } as any, ctxOf())).toThrow(/结汇卖出/);
  });

  it('V2-04 + V2-05 + V2-06: 历史对账单还原退税/补偿占用，凭证导出对齐北京时间 mistInvoiceDate，销户账户拦截退税与补偿勾稽/冲回', () => {
    const state = createMistState(ctxOf(), 'empty');
    state.customers.push({ id: 'c-1', code: 'C1', name: 'Buyer Co', country: 'US', currency: 'USD', ownerId: 'u-1', owner: '业务' } as any);
    state.receipts.push({
      id: 'rc-1', code: 'RC-1', date: '2026-03-15', payer: 'Buyer Co', amount: 1000, remaining: 0, currency: 'CNY', ref: 'R-1', accountId: 'acc-closed', state: 'matched',
    });
    // 4 月 10 日该到账被全额勾稽到退税（导致 live remaining = 0）；查询 asOf = 2026-03-31 历史对账单时必须仍能还原出 1000 CNY 未核销预收
    state.exportRebate = {
      rates: [],
      claims: [{
        id: 'reb-1', code: 'REB-1', state: 'received', currency: 'CNY', amount: 1000, expected: 1000, declarationNo: 'DEC-1', exportDate: '2026-03-01', filedAt: '2026-03-10',
        receipts: [{ id: 'rr-1', receiptId: 'rc-1', receiptCode: 'RC-1', amount: 1000, date: '2026-04-10', at: '2026-04-10T02:00:00Z', actor: '财务' }],
      } as any],
    };
    const stmt = customerStatementContent(state, 'c-1', '2026-03-31');
    const cnySec = stmt.sections.find(s => s.currency === 'CNY');
    expect(cnySec?.unapplied.some(u => u.receiptId === 'rc-1' && u.amount === '1000.00')).toBe(true);

    // V2-05: 2026-03-31T18:00:00Z = 北京时间 2026-04-01，monthlyVouchers 必须归属 2026-04 且凭证日期为 2026-04-01
    state.invoices.push({
      id: 'inv-tz', code: 'CI-TZ', orderId: 'ord-1', order: 'SO-1', customerId: 'c-1', customer: 'Buyer Co',
      amount: 100, open: 100, currency: 'CNY', due: '2026-04-30', issuedAt: '2026-03-31T18:00:00Z',
    } as any);
    const marVouchers = monthlyVouchers(state, '2026-03');
    const aprVouchers = monthlyVouchers(state, '2026-04');
    expect(marVouchers.some(v => v.source === 'CI-TZ')).toBe(false);
    expect(aprVouchers.some(v => v.source === 'CI-TZ' && v.date === '2026-04-01')).toBe(true);

    // V2-06: 已销户银行账户拦截退税与工厂补偿的到账勾稽和冲回
    state.bankAccounts = [
      { id: 'acc-closed', code: 'CNY-OLD', name: '旧户', bankName: 'BOC', accountNo: '1111', currency: 'CNY', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务', closed: { date: '2026-04-15', at: '2026-04-15T00:00:00Z', actor: '财务', reason: '销户' } } as any,
    ];
    expect(() => applyMistCommand(state, {
      type: 'rebate.claim.reverseReceipt',
      payload: { id: 'reb-1', entryId: 'rr-1', reason: '测试冲回' },
    } as any, ctxOf())).toThrow(/已销户/);
    state.receipts.push({
      id: 'rc-2', code: 'RC-2', date: '2026-04-05', payer: 'Tax', amount: 500, remaining: 500, currency: 'CNY', ref: 'R-2', accountId: 'acc-closed', state: 'pending',
    });
    state.exportRebate.claims.push({
      id: 'reb-2', code: 'REB-2', state: 'approved', currency: 'CNY', amount: 500, exportDate: '2026-03-01', filedAt: '2026-03-10',
      approved: { date: '2026-03-20', amount: 500, ref: 'AP-1', reason: '', at: '2026-03-20T00:00:00Z', actor: '财务', actorId: 'u-fin' },
      receipts: [],
    } as any);
    expect(() => applyMistCommand(state, {
      type: 'rebate.claim.receive',
      payload: { id: 'reb-2', receiptId: 'rc-2', amount: 500 },
    } as any, ctxOf())).toThrow(/已销户/);
  });

  it('V2-07 + V2-08 + V2-09 + V2-10 + V2-12 + V2-13: PO PDF 强剥离内参、报价审批附件纳管、定价试算面料复核脱敏、supersede 不写墓碑、高风险升级与 new_receipt 双权对齐', () => {
    // V2-07: 即使采购员把定标说明与普通备注混在同段、或参标家数变化，PO PDF 仍须剥离内部定标比价说明
    let state = createMistState(ctxOf(), 'empty');
    state.settings.companyProfile = { legalName: '星河纺服' } as any;
    state.customers.push({ id: 'c1', code: 'C1', name: '客1', country: 'US', currency: 'USD', ownerId: 'u-fin', owner: '财务', status: 'active' } as any);
    state.files.push({ id: 'f-po', name: 'po.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k', createdAt: '2026-10-01T00:00:00Z' } as any);
    const created = applyMistCommand(state, {
      type: 'order.create',
      payload: { type: 'fabric', customerId: 'c1', season: 'SS26', currency: 'USD', due: '2026-12-01', ownerId: 'u-fin', lines: [{ name: '棉布', style: 'S1', qty: 100, unit: '米', price: 10 }] },
    } as any, ctxOf());
    state = created.state;
    const o1Id = String(created.result.orderId);
    const l1Id = state.orderLines.find(l => l.orderId === o1Id)!.id;
    state = applyMistCommand(state, {
      type: 'order.governance.saveDraft',
      payload: { orderId: o1Id, input: { kind: 'external', poNumber: 'PO-1', confirmationFileIds: ['f-po'], internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 0, preShipmentPercent: 0, paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: '上海' } },
    }, ctxOf()).state;
    state = applyMistCommand(state, { type: 'order.governance.submit', payload: { orderId: o1Id } }, ctxOf()).state;
    state = applyMistCommand(state, { type: 'order.governance.decide', payload: { id: o1Id, decision: 'approved', note: '批准' } }, ctxOf({ actorId: 'u-mgr', actorName: '主管' })).state;
    const snap = { orderId: o1Id, lineId: l1Id, supplierId: 'sup-1', supplier: '甲厂', description: '棉布', quantity: 100, unit: '米', price: 10, currency: 'CNY', due: '2026-11-01', terms: 'TT', destination: '主仓', kind: 'finished', note: '按确认样供货；询价 RFQ-99 定标（3 家报价）：乙厂更便宜但交期差\n\n包装防潮' } as any;
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'CG-1', domain: 'fabric', kind: 'finished', orderId: o1Id, lineId: l1Id, supplierId: 'sup-1', supplier: '甲厂',
      state: 'approved', decision: { decision: 'approved', at: '2026-10-01T00:00:00Z', actor: '主管' },
      revisionHistory: [{ revision: 1, snapshot: snap, decision: { decision: 'approved', at: '2026-10-01T00:00:00Z', actor: '主管' } }],
    } as any);
    (state as any).rfqs = [{ id: 'rfq-99', code: 'RFQ-99', orderId: o1Id, lineId: l1Id, quotes: [{ id: 'q1', declined: false }], award: { purchaseId: 'po-1', reason: '乙厂更便宜但交期差' } }];
    const docSnap = preparePurchaseDocumentSnapshot(state, { id: 'po-1' }, ctxOf());
    expect(docSnap.contract.note).not.toContain('乙厂更便宜');
    expect(docSnap.contract.note).not.toContain('家报价');
    expect(docSnap.contract.note).toContain('按确认样供货');
    expect(docSnap.contract.note).toContain('包装防潮');

    // V2-08: quotationCostFileIds 包含 approval.fileIds 和 approvalHistory[].fileIds（排除公开 q.fileIds）
    state.market.quotations.push({
      id: 'q-1', code: 'QT-1', customerId: 'c1', fileIds: ['f-pub'],
      costingSnapshots: [{ input: { fileIds: ['f-snap'] } }],
      approval: { id: 'ap-1', fileIds: ['f-pub', 'f-appr'] },
      approvalHistory: [{ id: 'ap-0', fileIds: ['f-hist'] }],
    } as any);
    const costFiles = quotationCostFileIds(state);
    expect(costFiles.has('f-snap')).toBe(true);
    expect(costFiles.has('f-appr')).toBe(true);
    expect(costFiles.has('f-hist')).toBe(true);
    expect(costFiles.has('f-pub')).toBe(false);

    // V2-09: 持有 quotations:approve + sensitive:profit 但无 sensitive:cost/pricing:admin 的审批人看不到定价试算里的保密克重/纱支阈值与净成本原文
    const reviewerNoFabricCost = {
      userId: 'u-rev', roles: ['sales_manager'], permissions: ['quotations:read', 'quotations:approve', 'sensitive:profit'],
      authorizationLoaded: true, departmentIds: [],
    } as unknown as TokenPayload;
    const rawReview: any = {
      id: 'ap-1', kind: 'quotation', entityId: 'q-1', title: 'QT-1 报价审批', status: 'pending',
      requesterId: 'u-sales', reviewerIds: ['u-rev'], requiredPermission: 'quotations:approve',
      details: [
        { label: '定价试算 · 第 1 行', value: '净成本 4.5000 USD/米；成本加成 20%；佣金 3%；建议单价 5.6000 USD/米；面料核价 FC-1；需人工复核：米克重 420 g/m 超过重克重最高配置档位（380 g/m）；依据：内部工费表 V2 含税42元' },
        { label: '需人工复核', value: '第 1 行 · FC-1：米克重 420 g/m 超过重克重最高配置档位（380 g/m）' },
      ],
    };
    const projected = projectReviewTask(state, rawReview, reviewerNoFabricCost);
    const trialRow = projected.details.find(d => d.label === '定价试算 · 第 1 行')!;
    expect(trialRow.value).not.toContain('380 g/m');
    expect(trialRow.value).not.toContain('4.5000');
    expect(trialRow.value).not.toContain('内部工费表 V2');
    expect(trialRow.value).toContain('净成本 已隐藏');
    expect(trialRow.value).toContain('建议单价 5.6000 USD/米');

    // V2-10: platformTaskStream.supersede 触发旧 worker abort('superseded') 且不发送 done 也不写墓碑
    const events: any[] = [];
    const reasons: string[] = [];
    const key = 'ws-v2:task-v2';
    const unsub = platformTaskStream.subscribe(key, ev => events.push(ev));
    const unabort = platformTaskStream.registerAbort(key, r => reasons.push(r));
    platformTaskStream.append(key, 'draft-1');
    expect(platformTaskStream.supersede(key)).toBe(1);
    expect(reasons).toEqual(['superseded']);
    expect(events.some(e => e.type === 'done')).toBe(false);
    // 仍可在同一 key 继续推流（未被墓碑封死）
    platformTaskStream.append(key, 'fresh-2');
    expect(events.some(e => e.type === 'delta' && e.chunk === 'fresh-2')).toBe(true);
    unabort();
    unsub();

    // V2-12: payable.bill.classify / rebate.rate.save / order.split / order.merge / seal.save 全部升格 high
    for (const cmd of ['payable.bill.classify', 'rebate.rate.save', 'order.split', 'order.merge', 'seal.save', 'seal.disable']) {
      expect(agentCommandRisk(cmd)).toBe('high');
    }

    // V2-13: new_receipt 自动规则要求同时具备 invoices:read 与 vouchers:read
    const onlyInvoices = { userId: 'u1', roles: [], permissions: ['invoices:read'], authorizationLoaded: true, departmentIds: [] } as unknown as TokenPayload;
    const onlyVouchers = { userId: 'u2', roles: [], permissions: ['vouchers:read'], authorizationLoaded: true, departmentIds: [] } as unknown as TokenPayload;
    const bothScopes = { userId: 'u3', roles: [], permissions: ['invoices:read', 'vouchers:read'], authorizationLoaded: true, departmentIds: [] } as unknown as TokenPayload;
    expect(hasAutomationTriggerPermission(onlyInvoices, 'new_receipt')).toBe(false);
    expect(hasAutomationTriggerPermission(onlyVouchers, 'new_receipt')).toBe(false);
    expect(hasAutomationTriggerPermission(bothScopes, 'new_receipt')).toBe(true);
  });
});
