import { describe, expect, it } from 'vitest';
import { createMistState, applyMistCommand, type MistContext } from '../shared/mistWorkspace';
import { receiptReversalBlocker } from '../shared/mistFulfillment';
import { monthlyVouchers, ACCOUNTS } from '../shared/mistVoucherExport';
import { agentGet } from './agentRead';
import { maskSensitiveCommandInput, projectReviewTask, projectState } from './access';
import {
  restrictedSensitiveFiles,
  restrictedUploadContent,
  sensitiveOriginalFileIds,
  type FilePrivacyContext,
} from './filePrivacy';
import type { TokenPayload } from '../auth/types';

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `wx2-${++seq}`,
    now: '2026-10-25T08:00:00Z',
    actorName: '测试员',
    actorId: 'u-1',
    authority: {
      orderReviewerIds: { garment: ['u-rev'], fabric: ['u-rev'] },
      inventoryReviewerIds: ['u-rev'],
      paymentTierReviewerIds: { pay_lt5: ['u-rev'], pay_gt5: ['u-rev'], pay_new_supplier: ['u-rev'] },
    } as any,
    ...overrides,
  };
}

function makeActor(overrides: Partial<TokenPayload> & { actorKind?: string } = {}): TokenPayload {
  return {
    userId: 'u-low',
    companyId: 'comp-1',
    email: 'low@example.test',
    displayName: 'Low Priv',
    roles: ['sales'],
    permissions: ['orders:read', 'invoices:read', 'aftersales:read', 'emails:read', 'procurement:read'],
    departmentIds: ['d-1'],
    ...overrides,
  } as TokenPayload;
}

describe('Wave X2 backend guards (10 0-DDL fixes)', () => {
  it('X2-1 [P0]: blocks stock.count / decide on pendingBranchQc, locked, pending IQC, and reversed-receipt lots; receiptReversalBlocker blocks pending stockCounts', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.orders.push({ id: 'ord-1', code: 'SO-1', type: 'garment', customerId: 'c-1', customer: 'Buyer', season: 'AW27', lines: 1, qty: 100, amount: 1000, currency: 'CNY', due: '2026-11-30', progress: 0, state: '已批准', tone: 'ok', owner: '业务', ownerId: 'u-1', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now } as any);
    state.fulfillment.warehouses.push({ id: 'wh-1', code: 'WH-1', name: '东仓', address: '东区', active: true });
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-1', orderId: 'ord-1', lineId: 'ln-1', domain: 'garment', kind: 'material',
      supplierId: 'sup-1', supplier: '厂A', description: '面布', quantity: 100, received: 100, unit: '米',
      price: 10, currency: 'CNY', due: '2026-11-01', terms: '月结', destination: '东仓', state: 'approved',
      createdAt: ctx.now, actor: '采购',
    } as any);
    state.fulfillment.receipts.push(
      { id: 'rc-iqc', purchaseId: 'po-1', date: '2026-10-10', quantity: 100, rejected: 0, location: 'A-1', destination: 'warehouse', warehouseId: 'wh-1', evidence: '送货单', at: ctx.now, actor: '仓管' } as any,
      { id: 'rc-rev', purchaseId: 'po-1', date: '2026-10-10', quantity: 50, rejected: 0, location: 'A-2', destination: 'warehouse', warehouseId: 'wh-1', evidence: '送货单', at: ctx.now, actor: '仓管', reversed: { at: ctx.now, actor: '仓管', reason: '误登' } } as any,
      { id: 'rc-ok', purchaseId: 'po-1', date: '2026-10-10', quantity: 40, rejected: 0, location: 'A-3', destination: 'warehouse', warehouseId: 'wh-1', evidence: '送货单', at: ctx.now, actor: '仓管' } as any,
    );
    state.fulfillment.stock.push(
      { id: 'st-iqc', code: 'LOT-IQC', name: '待检面布', unit: '米', quantity: 100, available: 0, locked: 100, location: 'A-1', positions: [{ location: 'A-1', available: 0 }], warehouseId: 'wh-1', purchaseId: 'po-1', receiptId: 'rc-iqc' } as any,
      { id: 'st-branch', code: 'LOT-BR', name: '待终检成品', unit: '件', quantity: 50, available: 0, locked: 50, pendingBranchQc: true, location: 'A-1', positions: [{ location: 'A-1', available: 0 }], warehouseId: 'wh-1', purchaseId: 'po-1' } as any,
      { id: 'st-rev', code: 'LOT-REV', name: '已冲回批次', unit: '米', quantity: 50, available: 0, locked: 0, location: 'A-2', positions: [], warehouseId: 'wh-1', purchaseId: 'po-1', receiptId: 'rc-rev' } as any,
      { id: 'st-ok', code: 'LOT-OK', name: '正常批次', unit: '米', quantity: 40, available: 40, locked: 0, location: 'A-3', positions: [{ location: 'A-3', available: 40 }], warehouseId: 'wh-1', orderId: 'ord-1', purchaseId: 'po-1', receiptId: 'rc-ok' } as any,
    );
    state.fulfillment.qcTasks.push({
      id: 'qc-inc-1', code: 'QC-INC-1', kind: 'incoming', domain: 'garment', source: { kind: 'purchase', purchaseId: 'po-1' },
      state: 'open', reportIds: [], incoming: { receiptId: 'rc-iqc', stockId: 'st-iqc' },
    } as any);

    expect(() => applyMistCommand(state, { type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 'st-iqc', location: 'A-1', counted: 100 }], note: '盘点' } } as any, ctx)).toThrow(/待检或锁定|来料检验/);
    expect(() => applyMistCommand(state, { type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 'st-branch', location: 'A-1', counted: 50 }], note: '盘点' } } as any, ctx)).toThrow(/终期 QC/);
    expect(() => applyMistCommand(state, { type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 'st-rev', location: 'A-2', counted: 50 }], note: '盘点' } } as any, ctx)).toThrow(/已冲回/);

    // Pending stock count on st-ok blocks reversing rc-ok
    const counted = applyMistCommand(state, { type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 'st-ok', location: 'A-3', counted: 45 }], note: '盘盈5' } } as any, ctx);
    const rcOk = counted.state.fulfillment.receipts.find(r => r.id === 'rc-ok')!;
    expect(receiptReversalBlocker(counted.state, rcOk)).toContain('盘点调整');

    // Even if rc-ok were reversed externally, approving the pending count is also blocked
    rcOk.reversed = { at: ctx.now, actor: '仓管', reason: '强行标记' };
    expect(() => applyMistCommand(counted.state, {
      type: 'fulfillment.stock.count.decide',
      payload: { id: String(counted.result.id), decision: 'approved', note: '同意' },
    } as any, makeCtx({ actorId: 'u-rev', actorName: '审批人' }))).toThrow(/已冲回/);
  });

  it('X2-2 [P1]: agentRead strips embedded snapshot from customer_statement and customer_credit', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    (state as any).customerStatements = [{
      id: 'cs-1',
      statementNo: 'STMT-001',
      customerId: 'c-1',
      asOf: '2026-10-20',
      fileId: 'f-1',
      fileName: 'stmt.pdf',
      snapshot: {
        sections: [{
          currency: 'USD',
          remit: [{ accountNo: '6222021001123456789', swift: 'BKCHCNBJ300', bankName: 'BOC' }],
        }],
      },
    }];
    state.platform.credits.push({
      id: 'cn-1',
      code: 'CN-001',
      claimId: 'cl-1',
      orderId: 'ord-1',
      customerId: 'c-1',
      currency: 'USD',
      amount: 100,
      createdAt: ctx.now,
      printVersions: [{
        id: 'pv-1',
        version: 1,
        sourceVersionId: 'sv-1',
        fileId: 'f-2',
        snapshot: {
          issuer: { legalName: 'Test Co', bankAccount: '622202999988887777', swift: 'ICBKCNBJ', taxId: '91320000123456789X', customsCode: '3201960001' },
        },
      }],
    } as any);

    const lowActor = makeActor({ permissions: ['invoices:read', 'aftersales:read'], actorKind: 'agent' });
    const stmtRes = agentGet(state, lowActor, 'customer_statement', 'cs-1') as any;
    expect(stmtRes.data.statementNo).toBe('STMT-001');
    expect(stmtRes.data.snapshot).toBeUndefined();
    expect(JSON.stringify(stmtRes)).not.toContain('6222021001123456789');
    expect(JSON.stringify(stmtRes)).not.toContain('BKCHCNBJ300');

    const cnRes = agentGet(state, lowActor, 'customer_credit', 'cn-1') as any;
    expect(cnRes.data.code).toBe('CN-001');
    expect(cnRes.data.printVersions[0].snapshot).toBeUndefined();
    expect(JSON.stringify(cnRes)).not.toContain('622202999988887777');
    expect(JSON.stringify(cnRes)).not.toContain('91320000123456789X');
  });

  it('X2-3, X2-4 & X2-5 [P1]: masks profit+cost simultaneously, pricingParams/pricing/bom inputs & proposals, shared-mail bank/profit/tax summaries, and procurement review bare unit prices', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.email = {
      accounts: [{ id: 'acc-shared', kind: 'shared', address: 'sales@demo.test', displayName: 'Shared' } as any],
      messages: [],
      drafts: [],
      sends: [],
      templates: [],
      extractions: [],
    } as any;
    state.agentProposals = [
      {
        id: 'prop-quote',
        state: 'pending',
        createdAt: ctx.now,
        ownerId: 'u-1',
        owner: '小竹',
        summary: ['成本 88.50 CNY，目标毛利率 28.5%'],
        command: {
          type: 'platform.pricing.save',
          payload: {
            purchaseCostCny: 88.5,
            netUsdCost: 12.1,
            profitMargin: 28.5,
            deviationReason: '低于标准 15%',
            profitAmount: 3.5,
            basis: '成本 88.50',
          },
        },
      } as any,
      {
        id: 'prop-params',
        state: 'pending',
        createdAt: ctx.now,
        ownerId: 'u-1',
        owner: '小竹',
        summary: ['成衣标准加成率调整为 32%'],
        command: {
          type: 'platform.pricingParams.set',
          payload: { family: 'garment', profitMargin: 32, reason: '管理层目标毛利率 32%' },
        },
      } as any,
      {
        id: 'prop-bom',
        state: 'pending',
        createdAt: ctx.now,
        ownerId: 'u-1',
        owner: '小竹',
        summary: ['BOM 单位成本 45.00 CNY'],
        command: {
          type: 'platform.bom.save',
          payload: { lines: [{ name: '主料', unitCost: 45 }], labor: 12, overhead: 8, total: 65 },
        },
      } as any,
      {
        id: 'prop-mail',
        state: 'pending',
        createdAt: ctx.now,
        ownerId: 'u-1',
        owner: '小竹',
        summary: ['请汇款至银行账号 6222021001999888777 SWIFT BKCHCNBJ300，毛利率 26%，专票税额 1200 CNY'],
        command: {
          type: 'email.draft.save',
          payload: { accountId: 'acc-shared', subject: '回款', body: '账号 6222021001999888777' },
        },
      } as any,
    ];

    const lowActor = makeActor({ userId: 'u-1', permissions: ['orders:read', 'quotations:read', 'emails:read', 'bom:read', 'ai:chat'] });
    const projected = projectState(state, lowActor, () => createMistState(ctx, 'empty')).state;
    const pQuote = projected.agentProposals!.find(p => p.id === 'prop-quote')!;
    expect((pQuote.command as any).payload.profitMargin).toBeUndefined();
    expect((pQuote.command as any).payload.purchaseCostCny).toBeUndefined();
    expect((pQuote.command as any).payload.netUsdCost).toBeUndefined();
    expect((pQuote.command as any).payload.deviationReason).toBeUndefined();
    expect(JSON.stringify(pQuote.summary)).not.toContain('28.5%');
    expect(JSON.stringify(pQuote.summary)).not.toContain('88.50');

    const pParams = projected.agentProposals!.find(p => p.id === 'prop-params')!;
    expect((pParams.command as any).payload.profitMargin).toBeUndefined();
    expect((pParams.command as any).payload.reason).toBeUndefined();

    const pBom = projected.agentProposals!.find(p => p.id === 'prop-bom')!;
    expect((pBom.command as any).payload.labor).toBeUndefined();
    expect((pBom.command as any).payload.overhead).toBeUndefined();
    expect((pBom.command as any).payload.total).toBeUndefined();
    expect((pBom.command as any).payload.lines[0].unitCost).toBeUndefined();

    const pMail = projected.agentProposals!.find(p => p.id === 'prop-mail')!;
    const mailSummary = JSON.stringify(pMail.summary);
    expect(mailSummary).not.toContain('6222021001999888777');
    expect(mailSummary).not.toContain('BKCHCNBJ300');
    expect(mailSummary).not.toContain('26%');
    expect(mailSummary).not.toContain('1200');

    // Audit command input masking for BOM & pricingParams
    const bomMasked = maskSensitiveCommandInput(lowActor, 'platform.bom.save', { lines: [{ unitCost: 33 }], labor: 10, overhead: 5, total: 48 });
    expect((bomMasked as any).labor).toBeUndefined();
    expect((bomMasked as any).lines[0].unitCost).toBeUndefined();

    // Procurement review task masking hides bare unit price and original contract total
    const procReview = projectReviewTask(state, {
      id: 'proc:po-1',
      kind: 'procurement',
      entityId: 'po-1',
      title: 'PO-1',
      status: 'pending',
      requesterId: 'u-other',
      reviewerIds: ['u-low'],
      details: [
        { label: '金额', value: '100 × 25.5 = 2,550.00 CNY' },
        { label: '明细 1', value: 'SO-1 · 100 米 × 25.5 = 2,550.00 CNY' },
      ],
    } as any, lowActor);
    expect(procReview.details[0].value).toBe('已隐藏');
    expect(procReview.details[1].value).not.toContain('25.5');
    expect(procReview.details[1].value).not.toContain('2,550.00');

    const amendReview = projectReviewTask(state, {
      id: 'procAmend:a-1',
      kind: 'procurementAmendment',
      entityId: 'po-1',
      title: 'PO-1 变更',
      status: 'pending',
      requesterId: 'u-other',
      reviewerIds: ['u-low'],
      details: [{ label: '合同金额', value: '2,550.00 → 3,000.00 CNY' }],
    } as any, lowActor);
    expect(amendReview.details[0].value).toBe('已隐藏');
  });

  it('X2-6 [P1]: sensitiveOriginalFileIds includes personal-mailbox sensitive attachments and blocks agent/non-signer re-upload of decisionSignatures', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.files.push(
      { id: 'f-pers', name: '成本核价.pdf', mimeType: 'application/pdf', size: 1200, sha256: 'a'.repeat(64) } as any,
      { id: 'f-sig', name: 'sig.svg', mimeType: 'image/svg+xml', size: 420, sha256: 'b'.repeat(64) } as any,
    );
    state.email = {
      accounts: [{ id: 'acc-pers', kind: 'personal', ownerId: 'u-colleague', address: 'a@demo.test', displayName: 'A' } as any],
      messages: [{ id: 'm-1', accountId: 'acc-pers', subject: '报价成本', body: '', attachments: [{ name: '成本核价.pdf', fileId: 'f-pers' }] } as any],
      drafts: [],
      sends: [],
      templates: [],
      extractions: [],
    } as any;
    (state as any).decisionSignatures = [{ id: 'sig-1', fileId: 'f-sig', actorId: 'u-boss', actor: 'Boss', at: ctx.now, commandType: 'order.governance.decide', entityId: 'ord-1', requestId: 'r-1', decision: 'approved' }];

    const origins = sensitiveOriginalFileIds(state);
    expect(origins.has('f-pers')).toBe(true);
    expect(origins.has('f-sig')).toBe(true);

    const privacy: FilePrivacyContext = { digests: new Map([['f-pers', 'a'.repeat(64)], ['f-sig', 'b'.repeat(64)]]), unavailable: new Set() };
    const agentActor = makeActor({ userId: 'u-boss', actorKind: 'agent' });
    const otherHuman = makeActor({ userId: 'u-other' });
    const signerHuman = makeActor({ userId: 'u-boss' });

    expect(restrictedSensitiveFiles(state, agentActor, 'u-owner', privacy).has('f-sig')).toBe(true);
    expect(restrictedUploadContent(state, otherHuman, 'u-owner', privacy, 'b'.repeat(64), 420)).toBe(true);
    expect(restrictedUploadContent(state, signerHuman, 'u-owner', privacy, 'b'.repeat(64), 420)).toBe(false);
    // Human order viewer still allowed to read legitimate signature via restrictedSensitiveFiles (not blocked globally)
    expect(restrictedSensitiveFiles(state, otherHuman, 'u-owner', privacy).has('f-sig')).toBe(false);
  });

  it('X2-7 [P1]: chronological FX sold-account guard blocks backdated payment or removing early receipt that makes settlement day negative', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.bankAccounts = [
      { id: 'ba-usd', code: 'BA-USD', name: 'USD Account', bankName: 'BOC', accountNo: '1001', currency: 'USD', openingDate: '2026-10-01', openingBalance: 0, createdAt: ctx.now, actor: '财务' },
      { id: 'ba-cny', code: 'BA-CNY', name: 'CNY Account', bankName: 'BOC', accountNo: '1002', currency: 'CNY', openingDate: '2026-10-01', openingBalance: 0, createdAt: ctx.now, actor: '财务' },
    ];
    state.receipts.push(
      { id: 'rc-1', code: 'BR-1', date: '2026-10-01', payer: 'Buyer', amount: 10000, remaining: 10000, currency: 'USD', ref: 'R1', state: 'unmatched', accountId: 'ba-usd' },
      { id: 'rc-2', code: 'BR-2', date: '2026-10-20', payer: 'Buyer', amount: 10000, remaining: 10000, currency: 'USD', ref: 'R2', state: 'unmatched', accountId: 'ba-usd' },
    );
    state.fxRecords = [{
      id: 'fx-1', code: 'FX-001', kind: 'settlement', date: '2026-10-05', bankName: 'BOC',
      currency: 'USD', amount: 10000, localCurrency: 'CNY', localAmount: 71000, rate: '7.100000',
      ref: 'FXREF-1', note: '', fromAccountId: 'ba-usd', toAccountId: 'ba-cny', createdAt: ctx.now, actor: '财务',
    }];

    // Backdated payment on 2026-10-03 leaves ending balance $0, but makes 2026-10-05 settlement day -$10,000 -> MUST REJECT!
    expect(() => applyMistCommand(state, {
      type: 'finance.payment.save',
      payload: { date: '2026-10-03', payee: 'Vendor', amount: 10000, currency: 'USD', ref: 'PAY-BACK', accountId: 'ba-usd' },
    } as any, ctx)).toThrow(/2026-10-05.*余额将为负数/);

    // Removing 2026-10-01 receipt from ba-usd also makes 2026-10-05 -$10,000 -> MUST REJECT!
    expect(() => applyMistCommand(state, {
      type: 'finance.account.assign',
      payload: { kind: 'receipt', id: 'rc-1', accountId: null, reason: '误归属' },
    } as any, ctx)).toThrow(/2026-10-05.*余额将为负数/);

    // Payment on 2026-10-21 (after rc-2 arrived) is completely valid!
    const ok = applyMistCommand(state, {
      type: 'finance.payment.save',
      payload: { date: '2026-10-21', payee: 'Vendor', amount: 10000, currency: 'USD', ref: 'PAY-OK', accountId: 'ba-usd' },
    } as any, ctx);
    expect(ok.state.payments.some(p => p.ref === 'PAY-OK')).toBe(true);
  });

  it('X2-8 [P1]: blocks non-CNY taxAmount > 0 in cost.expense.payable, marks 0-tax bills invoiceType=other, and never debits China input VAT for legacy USD bills', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.fxPeriodRates = [{ id: 'fxr-1', month: '2026-10', currency: 'USD', rate: '7.10', updatedAt: ctx.now, updatedBy: '财务' } as any];
    state.orders.push({ id: 'ord-1', code: 'SO-1', type: 'garment', customerId: 'c-1', customer: 'Buyer', season: 'AW27', lines: 1, qty: 10, amount: 1000, currency: 'USD', due: '2026-12-01', progress: 0, state: '已批准', tone: 'ok', owner: '业务', ownerId: 'u-1', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now } as any);
    state.market.suppliers.push({ id: 'sup-1', code: 'S-1', name: '货代A', type: '服务商', status: 'active', contacts: [], bankAccounts: [] } as any);

    const reg = applyMistCommand(state, {
      type: 'cost.expense.register',
      payload: { category: 'freight', vendor: '货代A', ref: 'USD-FRT-1', date: '2026-10-10', currency: 'USD', amount: 500, scope: 'orders', orderIds: ['ord-1'], basis: 'equal' },
    } as any, ctx);
    expect(() => applyMistCommand(reg.state, {
      type: 'cost.expense.payable',
      payload: { id: reg.result.id, supplierId: 'sup-1', due: '2026-11-10', taxAmount: 30 },
    } as any, ctx)).toThrow(/仅人民币费用票据可登记中国增值税进项税额/);

    const ok = applyMistCommand(reg.state, {
      type: 'cost.expense.payable',
      payload: { id: reg.result.id, supplierId: 'sup-1', due: '2026-11-10', taxAmount: 0 },
    } as any, ctx);
    const createdBill = ok.state.payables!.bills.find(b => b.id === ok.result.id)!;
    expect(createdBill.invoiceType).toBe('other');

    // Legacy USD bill without invoiceType and taxAmount > 0 must NOT post to 2221.01.01
    ok.state.payables!.bills.push({
      id: 'bill-usd-legacy', code: 'AP-USD-OLD', supplierId: 'sup-1', supplier: '货代A',
      invoiceNo: 'OLD-USD-1', invoiceDate: '2026-10-12', currency: 'USD', amount: 100, taxAmount: 10, taxRate: '',
      lines: [], terms: [], due: '2026-11-12', dueBasis: '历史', fileIds: [], note: '', state: 'open',
      registeredAt: ctx.now, registeredBy: '财务', expenseId: String(reg.result.id),
    });
    const vouchers = monthlyVouchers(ok.state, '2026-10');
    expect(vouchers.filter(v => v.source === 'AP-USD-OLD' && v.account === ACCOUNTS.inputVat[0])).toHaveLength(0);
  });

  it('X2-9 [P1]: fulfillment.inventory.move blocks cross-warehouse teleportation and retired warehouses for move and return', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.fulfillment.warehouses.push(
      { id: 'wh-east', code: 'WH-E', name: '东仓', address: '东', active: true },
      { id: 'wh-west', code: 'WH-W', name: '西仓', address: '西', active: true },
      { id: 'wh-old', code: 'WH-O', name: '旧仓', address: '旧', active: false },
    );
    state.fulfillment.stock.push({
      id: 'st-1', code: 'LOT-1', name: '棉布', unit: '米', quantity: 100, available: 100, locked: 0,
      warehouseId: 'wh-east', location: 'A-01', positions: [{ location: 'A-01', available: 70 }, { location: '西仓 · B-01', available: 30 }],
    } as any);

    // Move from East warehouse A-01 to West warehouse prefix -> BLOCKED
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.inventory.move',
      payload: { id: 'st-1', kind: 'move', sourceLocation: 'A-01', location: '西仓 · B-02', quantity: 20, person: '仓管', note: '跨仓' },
    } as any, ctx)).toThrow(/跨仓请使用库存调拨单/);

    // Move from West split position back to bare East bin -> BLOCKED
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.inventory.move',
      payload: { id: 'st-1', kind: 'move', sourceLocation: '西仓 · B-01', location: 'A-02', quantity: 10, person: '仓管', note: '回主仓' },
    } as any, ctx)).toThrow(/跨仓请使用库存调拨单/);

    // Move into retired warehouse prefix -> BLOCKED
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.inventory.move',
      payload: { id: 'st-1', kind: 'move', sourceLocation: 'A-01', location: '旧仓 · X-01', quantity: 10, person: '仓管', note: '移旧仓' },
    } as any, ctx)).toThrow(/跨仓请使用库存调拨单|已停用/);

    // Same-warehouse move inside East warehouse -> ALLOWED
    const okMove = applyMistCommand(state, {
      type: 'fulfillment.inventory.move',
      payload: { id: 'st-1', kind: 'move', sourceLocation: 'A-01', location: 'A-02', quantity: 20, person: '仓管', note: '库内整理' },
    } as any, ctx);
    expect(okMove.state.fulfillment.stock[0].positions).toEqual(expect.arrayContaining([
      { location: 'A-01', available: 50 },
      { location: 'A-02', available: 20 },
    ]));

    // Issue from A-01, then return into West warehouse prefix -> BLOCKED
    const issued = applyMistCommand(okMove.state, {
      type: 'fulfillment.inventory.move',
      payload: { id: 'st-1', kind: 'issue', sourceLocation: 'A-01', location: '车间', quantity: 10, person: '厂长', note: '领料' },
    } as any, ctx);
    expect(() => applyMistCommand(issued.state, {
      type: 'fulfillment.inventory.move',
      payload: { id: 'st-1', kind: 'return', issueId: issued.result.id, location: '西仓 · B-09', quantity: 5, person: '厂长', note: '退料' },
    } as any, ctx)).toThrow(/原出库仓库/);
  });

  it('X2-10 [P2]: blocks prepayment submit/register/backfill after final settlement and terminates reversed prepayment request on final-settled contract', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.market.suppliers.push({
      id: 'sup-1', code: 'S-1', name: '厂A', type: '工厂', status: 'active', contacts: [],
      bankAccounts: [{ id: 'sb-1', state: 'active', currency: 'CNY', accountName: '厂A', bankName: '工行', accountNo: '62220001', addedAt: '2026-01-01T00:00:00Z' }],
    } as any);
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-1', orderId: 'ord-1', lineId: 'ln-1', domain: 'garment', kind: 'finished',
      supplierId: 'sup-1', supplier: '厂A', description: '大衣', quantity: 100, received: 100, unit: '件',
      price: 100, currency: 'CNY', due: '2026-11-01', terms: '30% 预付', destination: '东仓', state: 'approved',
      createdAt: ctx.now, actor: '采购',
    } as any);
    state.payables = {
      bills: [],
      payments: [{
        id: 'sp-1', paymentId: 'pay-1', code: 'PAY-1', supplierId: 'sup-1', supplier: '厂A',
        date: '2026-10-05', amount: 3000, currency: 'CNY', reference: 'REF-PRE-1', fileIds: [], note: '',
        createdAt: ctx.now, actor: '财务', requestId: 'pr-1', purpose: 'prepayment', purchaseId: 'po-1', planId: 'ppl-1',
      }],
      allocations: [],
      reversals: [],
      plans: [{
        id: 'ppl-1', code: 'PPL-1', stage: 'prepayment', purchaseId: 'po-1', purchaseCode: 'PO-1',
        supplierId: 'sup-1', supplier: '厂A', currency: 'CNY', amount: 3000, trigger: '签约', basis: '30%预付',
        due: '2026-10-05', note: '', state: 'active', registeredAt: ctx.now, registeredBy: '财务',
      }],
      requests: [{
        id: 'pr-1', code: 'PR-1', purpose: 'prepayment', supplierId: 'sup-1', supplier: '厂A', currency: 'CNY',
        amount: 3000, planId: 'ppl-1', purchaseId: 'po-1', purchaseCode: 'PO-1', lines: [], reason: '预付',
        fileIds: [], requesterId: 'u-1', requester: '业务', submittedAt: ctx.now, reviewerIds: ['u-rev'],
        snapshot: [], state: 'paid', supplierPaymentId: 'sp-1', paymentHistory: ['sp-1'],
        tier: { levels: [{ level: 'pay_lt5', reviewerIds: ['u-rev'] }] },
        payee: { accountId: 'sb-1', accountName: '厂A', bankName: '工行', accountNo: '62220001', addedAt: '2026-01-01T00:00:00Z' },
        decision: { decision: 'approved', actorId: 'u-rev', actor: '主管', at: '2026-10-04T00:00:00Z', note: '同意' },
      } as any],
      settlements: [{
        id: 'st-1', code: 'ST-1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', supplier: '厂A',
        currency: 'CNY', unit: '件', price: 100, receiptIds: [], quantity: 0, rejected: 0, amount: 0, final: true,
        disputes: [], note: '不再交货结案', fileIds: [], state: 'confirmed', submitterId: 'u-1', submittedBy: '业务',
        submittedAt: ctx.now, confirmation: { prepaymentApplied: 0, at: ctx.now, actor: '财务', note: '确认' },
      } as any],
      deductions: [],
      prepaymentMoves: [],
      disposalReviews: [],
    } as any;
    state.payments.push({ id: 'pay-1', code: 'PAY-1', date: '2026-10-05', payee: '厂A', amount: 3000, currency: 'CNY', ref: 'REF-PRE-1' });

    // Reversing prepayment on a final-settled contract MUST cancel PR-1 instead of reviving it as approved
    const rev = applyMistCommand(state, {
      type: 'payable.payment.reverse',
      payload: { supplierPaymentId: 'sp-1', reason: '误登记' },
    } as any, ctx);
    const pr1 = rev.state.payables!.requests.find(r => r.id === 'pr-1')!;
    expect(pr1.state).toBe('cancelled');
    expect(pr1.cancelled?.reason).toContain('已完成最终结算');

    // Submitting a new prepayment request or backfilling prepayment on the final-settled contract MUST be blocked
    expect(() => applyMistCommand(rev.state, {
      type: 'payable.request.submit',
      payload: { purpose: 'prepayment', planId: 'ppl-1', amount: 1000, reason: '再次申请' },
    } as any, ctx)).toThrow(/已完成最终结算/);

    expect(() => applyMistCommand(rev.state, {
      type: 'payable.payment.backfill',
      payload: { planId: 'ppl-1', date: '2026-10-02', amount: 1000, reference: 'BF-1' },
    } as any, ctx)).toThrow(/已完成最终结算/);
  });
});
