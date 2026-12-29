import { describe, expect, it } from 'vitest';
import { createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyFulfillmentCommand } from '../shared/mistFulfillment';
import { applyExportRebateCommand } from '../shared/mistExportRebate';
import { maskCommandOutputResult, maskCommandOutputText, projectState } from './access';
import { erpReadKeys, inferReviewCommandType } from './repository';
import type { TokenPayload } from '../auth/tokenService';

const NOW = '2026-12-30T09:00:00.000Z';
const COMPANY_A = '99999999-9999-4999-8999-999999999995';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bj2-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
  return createMistState(ctx, 'demo');
}

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `ctx-${++seq}`,
    actorId: 'u-1',
    actorName: '测试员',
    now: NOW,
    can: () => true,
    members: [{ id: 'u-1', name: '测试员', active: true, groups: ['garment', 'fabric'] } as any],
    ...overrides,
  };
}

function makeActor(id: string, permissions: string[], overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    companyId: COMPANY_A,
    roles: ['member'],
    departmentIds: [],
    permissions: permissions as any,
    ...overrides,
  } as TokenPayload;
}

describe('Wave BJ2: snapshot bank redaction, depth>8 fail-closed, review replay command types, transport guards, rebase keys & terminal caps', () => {
  it('BJ2-01: projectState redacts plaintext supplier accountNo & SWIFT in payables.requests[].snapshot even without bank keywords', () => {
    const state = makeState();
    const sup = state.market.suppliers[0];
    const secretAcct = '6222021001888777666';
    const secretSwift = 'BOFAUS3NXXX';
    sup.bankAccounts = [{ id: 'ba-bj2', currency: 'USD', bankName: '示例行', accountName: sup.name, accountNo: secretAcct, swift: secretSwift, verifiedAt: NOW, verifiedBy: '财务' } as any];
    state.payables.requests.push({
      id: 'req-bj2-1',
      code: 'PR-BJ2-001',
      purpose: 'bill',
      supplierId: sup.id,
      supplier: sup.name,
      currency: 'USD',
      amount: 5000,
      lines: [],
      reason: `请打款至 ${secretAcct} (${secretSwift})`,
      fileIds: [],
      requesterId: 'u-1',
      requester: '测试员',
      submittedAt: NOW,
      reviewerIds: [],
      snapshot: [
        { label: '申请说明', value: `请打款至 ${secretAcct}，代码 ${secretSwift}` },
        { label: 'PB-01 · 发票 202612308888', value: `票额 5,000.00 USD · 发票 202612308888 · 参考 ${secretAcct}` },
      ],
      state: 'pending',
      paymentHistory: [],
      payee: { accountId: 'ba-bj2', currency: 'USD', bankName: '示例行', accountName: sup.name, accountNo: secretAcct, swift: secretSwift },
    } as any);

    // AI Agent holding invoices:read + vouchers:read sees payables.requests, yet supplierBankVisible is false for agents
    const agentActor = makeActor('u-agent-bank', ['invoices:read', 'vouchers:read', 'suppliers:read'], { actorKind: 'agent' as any });
    const { state: projected } = projectState(state, agentActor, () => makeState());
    const req = projected.payables.requests.find(r => r.id === 'req-bj2-1')!;
    expect(req.reason).not.toContain(secretAcct);
    expect(req.reason).not.toContain(secretSwift);
    expect(req.snapshot[0].value).not.toContain(secretAcct);
    expect(req.snapshot[0].value).not.toContain(secretSwift);
    // BJ-B2: structured invoice snapshot preserves legitimate 12-digit invoice number while still masking known supplier accountNo
    expect(req.snapshot[1].value).toContain('202612308888');
    expect(req.snapshot[1].value).not.toContain(secretAcct);
  });

  it('BJ2-02: maskCommandOutputResult fails closed when object nesting depth > 8', () => {
    const actor = makeActor('u-basic', ['orders:read']);
    // Build depth 10 nested payload with sensitive fields & text
    let deepObj: any = {
      secretBank: '银行账号 6222021001999888777',
      unitCost: 42.5,
      deepChild: { cost: 99, text: '单价 55 CNY' },
    };
    for (let i = 0; i < 9; i++) {
      deepObj = { layer: i, next: deepObj };
    }
    const masked = maskCommandOutputResult(actor, undefined, deepObj) as any;
    let cur = masked;
    for (let i = 0; i < 8; i++) cur = cur.next;
    // At depth 9 (depth > 8), nested object must be fail-closed '[RedactedObject]'
    expect(cur.next).toBe('[RedactedObject]');

    // Also verify string directly at depth 9 is masked rather than returned raw
    let deepStr: any = '银行账号 6222021001999888777';
    for (let i = 0; i < 9; i++) deepStr = { next: deepStr };
    const maskedStr = maskCommandOutputResult(actor, undefined, deepStr) as any;
    let curS = maskedStr;
    for (let i = 0; i < 9; i++) curS = curS.next;
    expect(curS).not.toContain('6222021001999888777');
  });

  it('BJ2-03: inferReviewCommandType covers all 10 review prefixes and unknown commandType fails closed in maskCommandOutputResult/Text', () => {
    expect(inferReviewCommandType('order:o-1')).toBe('order.governance.decide');
    expect(inferReviewCommandType('order-close:o-1')).toBe('order.governance.decide');
    expect(inferReviewCommandType('order-overship:o-1')).toBe('order.governance.decide');
    expect(inferReviewCommandType('order-cancel:o-1')).toBe('order.governance.decide');
    expect(inferReviewCommandType('procurement-amendment:a-1')).toBe('fulfillment.procurement.amend.decide');
    expect(inferReviewCommandType('procurement-amend:a-1')).toBe('fulfillment.procurement.amend.decide');
    expect(inferReviewCommandType('amend:a-1')).toBe('fulfillment.procurement.amend.decide');
    expect(inferReviewCommandType('procurement:p-1')).toBe('fulfillment.procurement.decide');
    expect(inferReviewCommandType('payment:pay-1')).toBe('payable.request.decide');
    expect(inferReviewCommandType('risk:r-1')).toBe('platform.risk.decide');
    expect(inferReviewCommandType('quotation:q-1')).toBe('market.quotation.decide');
    expect(inferReviewCommandType('claim:c-1')).toBe('platform.claim.decide');
    expect(inferReviewCommandType('production-intake:pi-1')).toBe('fulfillment.production.intake.decide');
    expect(inferReviewCommandType('qc-concession:qc-1')).toBe('fulfillment.qc.concession.decide');
    expect(inferReviewCommandType('stock-count:sc-1')).toBe('fulfillment.stock.count.decide');
    expect(inferReviewCommandType('550e8400-e29b-41d4-a716-446655440000')).toBeUndefined();

    // Unknown commandType (e.g. bare UUID quotation review or receipt lookup) strips sensitive costing/profit keys without dropping generic fileIds/reason or customer sale amounts (BJ-B1)
    const restricted = makeActor('u-low', ['orders:read']);
    const out = maskCommandOutputResult(restricted, undefined, {
      id: 'q-1',
      fileIds: ['f-keep-1'],
      reason: '正常回执原因',
      supplierPrice: 45,
      approvalCost: 40,
      marginPercent: 18,
      purchaseCostCny: 90,
      summary: '采购单价 45.50 CNY；已收客户款 USD 5000',
    }) as Record<string, unknown>;
    expect(out.id).toBe('q-1');
    expect(out.fileIds).toEqual(['f-keep-1']);
    expect(out.reason).toBe('正常回执原因');
    expect(out).not.toHaveProperty('supplierPrice');
    expect(out).not.toHaveProperty('approvalCost');
    expect(out).not.toHaveProperty('marginPercent');
    expect(out).not.toHaveProperty('purchaseCostCny');
    expect(String(out.summary)).not.toContain('45.50');
    expect(String(out.summary)).toContain('USD 5000');
    expect(maskCommandOutputText(restricted, undefined, '采购单价 12800 CNY')).not.toContain('12800');
    expect(maskCommandOutputText(restricted, 'agent.proposal.create', '批准单价 45.50 CNY')).not.toContain('45.50');
  });

  it('BJ2-04: fulfillment.shipments.updateTransport rejects transport:null with 400 and never mutates shipment before changeFee/cap checks', () => {
    const state = makeState();
    const s = state.fulfillment.shipments[0];
    s.state = 'preparing';
    s.booking = 'BK-OLD';
    s.transport = { vessel: 'OLD-VESSEL', voyage: 'V1', containers: [] };
    const ctx = makeCtx();

    // transport: null -> 400 VALIDATION (not unhandled TypeError)
    let errNull: any;
    try {
      applyFulfillmentCommand(state, {
        type: 'fulfillment.shipments.updateTransport',
        payload: { id: s.id, booking: 'BK-OLD', plannedDate: '2026-12-31', note: 'x', transport: null as any },
      }, ctx);
    } catch (e) { errNull = e; }
    expect(errNull?.code).toBe('VALIDATION');

    // Invalid changeFee must NOT mutate shipment.transport
    let errFee: any;
    try {
      applyFulfillmentCommand(state, {
        type: 'fulfillment.shipments.updateTransport',
        payload: {
          id: s.id,
          booking: 'BK-NEW',
          plannedDate: '2026-12-31',
          note: '改船',
          transport: { vessel: 'NEW-VESSEL', voyage: 'V2', containers: [] },
          changeFee: { amount: -100, currency: 'USD' },
        },
      }, ctx);
    } catch (e) { errFee = e; }
    expect(errFee).toBeTruthy();
    expect(s.transport?.vessel).toBe('OLD-VESSEL');
    expect(s.booking).toBe('BK-OLD');

    // bookingChanges cap (500) -> LIMIT_EXCEEDED without mutating shipment.transport
    s.bookingChanges = Array.from({ length: 500 }, (_, i) => ({
      from: `B-${i}`, to: `B-${i + 1}`, reason: '改船', at: NOW, actor: '后勤',
    }));
    let errCap: any;
    try {
      applyFulfillmentCommand(state, {
        type: 'fulfillment.shipments.updateTransport',
        payload: {
          id: s.id,
          booking: 'BK-OVER',
          plannedDate: '2026-12-31',
          note: '超限改船',
          transport: { vessel: 'CAP-VESSEL', voyage: 'V3', containers: [] },
        },
      }, ctx);
    } catch (e) { errCap = e; }
    expect(errCap?.code).toBe('LIMIT_EXCEEDED');
    expect(s.transport?.vessel).toBe('OLD-VESSEL');
    expect(s.bookingChanges).toHaveLength(500);
  });

  it('BJ2-05: erpReadKeys for order.governance.saveDraft reads confirmationFileIds & confirmationEmailIds from payload.input', () => {
    const state = makeState();
    const order = state.orders[0];
    const keys = erpReadKeys(state, {
      type: 'order.governance.saveDraft',
      payload: {
        orderId: order.id,
        input: {
          confirmationFileIds: ['file-confirm-1'],
          confirmationEmailIds: ['mail-confirm-1'],
        },
      },
    } as any);
    const flat = keys.map(k => k.join('/'));
    expect(flat).toContain('k:files/i:file-confirm-1');
    expect(flat).toContain('k:email/k:accounts');
    expect(flat).toContain('k:email/k:messages/i:mail-confirm-1');
  });

  it('BJ2-06: erpReadKeys for platform.claim.recovery.receipt.allocate & settle include deductions, periodCloses, and bankAccountLedgerReadKeys', () => {
    const state = makeState();
    const acc = { id: 'acc-bj2-1', code: 'ACC-BJ2', name: '美元户', bankName: '中行', accountNo: '11112222', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 } as any;
    state.bankAccounts = [acc];
    const receipt = { id: 'rcpt-bj2', code: 'RC-BJ2', accountId: acc.id, currency: acc.currency, amount: 1000, remaining: 1000, date: '2026-12-20' } as any;
    state.receipts.push(receipt);
    for (const type of ['platform.claim.recovery.receipt.allocate', 'platform.claim.recovery.settle'] as const) {
      const keys = erpReadKeys(state, { type, payload: { id: 'rec-1', receiptId: receipt.id } } as any);
      const flat = keys.map(k => k.join('/'));
      expect(flat).toContain('k:payables/k:deductions');
      expect(flat).toContain('k:periodCloses');
      expect(flat).toContain(`k:bankAccounts/i:${acc.id}`);
    }
  });

  it('BJ2-07: erpReadKeys for payable.payment.allocate locks payment planId, purchaseId, settlementId, requestId and request lines billIds', () => {
    const state = makeState();
    state.payables.requests.push({
      id: 'req-alloc-1',
      purchaseId: 'po-alloc-1',
      settlementId: 'st-alloc-1',
      planId: 'plan-alloc-1',
      lines: [{ billId: 'bill-req-line-1', amount: 500 }],
    } as any);
    state.payables.payments.push({
      id: 'spay-alloc-1',
      purchaseId: 'po-alloc-2',
      settlementId: 'st-alloc-2',
      planId: 'plan-alloc-2',
      requestId: 'req-alloc-1',
    } as any);
    const keys = erpReadKeys(state, {
      type: 'payable.payment.allocate',
      payload: { supplierPaymentId: 'spay-alloc-1', allocations: [{ billId: 'bill-direct-1', amount: 100 }] },
    } as any);
    const flat = keys.map(k => k.join('/'));
    expect(flat).toContain('k:payables/k:payments/i:spay-alloc-1');
    expect(flat).toContain('k:payables/k:requests/i:req-alloc-1');
    expect(flat).toContain('k:payables/k:plans/i:plan-alloc-1');
    expect(flat).toContain('k:payables/k:plans/i:plan-alloc-2');
    expect(flat).toContain('k:fulfillment/k:purchases/i:po-alloc-1');
    expect(flat).toContain('k:fulfillment/k:purchases/i:po-alloc-2');
    expect(flat).toContain('k:payables/k:settlements/i:st-alloc-1');
    expect(flat).toContain('k:payables/k:settlements/i:st-alloc-2');
    expect(flat).toContain('k:payables/k:bills/i:bill-req-line-1');
    expect(flat).toContain('k:payables/k:bills/i:bill-direct-1');
  });

  it('BJ2-08: warehouseTransfers cap (500), customs amendments cap (200 exempting withdraw), and rebate receipt cap (200 exempting full-clearing / settle)', () => {
    const state = makeState();
    const ctx = makeCtx();

    // 1) warehouseTransfers cap (500)
    const wh = { id: 'wh-bj2-1', name: '中心仓', active: true, address: '示例路1号' } as any;
    state.fulfillment.warehouses = [wh];
    const po = state.fulfillment.purchases.find(p => p.state === 'approved') || state.fulfillment.purchases[0];
    po.state = 'approved';
    po.kind = 'finished';
    po.domain = 'fabric';
    po.quantity = 10000;
    po.offlineSend = { at: NOW, actor: '采购', channel: 'email', note: '已发' } as any;
    po.supplierConfirmation = { at: NOW, actor: '采购', note: '已确认', fileIds: [] } as any;
    po.warehouseTransfers = Array.from({ length: 500 }, (_, i) => ({
      id: `wt-${i}`, warehouseId: wh.id, quantity: 1, evidence: '发仓', at: NOW, actor: '采购',
    }));
    const order = state.orders.find(o => o.id === po.orderId)!;
    order.type = 'fabric';
    order.governance = { ...(order.governance || {}), status: 'approved' } as any;
    state.productions = state.productions.filter(j => j.sourcePurchaseId !== po.id);
    state.payables.settlements = [];
    let errWt: any;
    try {
      applyFulfillmentCommand(state, {
        type: 'fulfillment.procurement.sendWarehouse',
        payload: { id: po.id, warehouseId: wh.id, quantity: 1, evidence: '超限发仓' },
      }, ctx);
    } catch (e) { errWt = e; }
    expect(errWt?.code).toBe('LIMIT_EXCEEDED');

    // 2) customs.amend: amend/attach blocked at 200, withdraw EXEMPT at 200
    const shipment = state.fulfillment.shipments[0];
    shipment.state = 'ready';
    const customs = {
      id: 'cus-bj2-1',
      code: 'CUS-BJ2-1',
      shipmentId: shipment.id,
      status: 'cleared',
      declaredAt: '2026-12-20',
      clearedAt: '2026-12-21',
      fileIds: [],
      amendments: Array.from({ length: 200 }, (_, i) => ({ kind: 'amend', reason: `改单${i}`, fileIds: [], at: NOW, actor: '单证' })),
    } as any;
    state.fulfillment.customs = [customs];
    state.exportRebate = { claims: [] } as any;
    let errAmend: any;
    try {
      applyFulfillmentCommand(state, {
        type: 'fulfillment.customs.amend',
        payload: { id: customs.id, kind: 'amend', reason: '第201次改单', fileIds: [] },
      }, ctx);
    } catch (e) { errAmend = e; }
    expect(errAmend?.code).toBe('LIMIT_EXCEEDED');

    // Withdraw MUST succeed even at 200 amendments
    const withdrawn = applyFulfillmentCommand(state, {
      type: 'fulfillment.customs.amend',
      payload: { id: customs.id, kind: 'withdraw', reason: '退关放行', fileIds: [] },
    }, ctx);
    expect(withdrawn.id).toBe(customs.id);
    expect(customs.status).toBe('draft');

    // 3) rebate.claim.receive: partial receipt blocked at 200, full-clearing receipt EXEMPT at 200
    const cnyAcc = { id: 'acc-cny-bj2', code: 'ACC-CNY', name: '人民币户', bankName: '中行', accountNo: '99998888', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0, closed: false } as any;
    state.bankAccounts = [cnyAcc];
    const rcpt = { id: 'rcpt-reb-1', code: 'RC-REB-1', accountId: cnyAcc.id, currency: 'CNY', amount: 5000, remaining: 5000, date: '2026-12-25', state: 'open' } as any;
    state.receipts.push(rcpt);
    const claim = {
      id: 'reb-bj2-1',
      code: 'REB-BJ2-1',
      customsId: 'cus-other',
      shipmentId: shipment.id,
      state: 'approved',
      exportDate: '2026-12-01',
      filedAt: '2026-12-10',
      expected: 1000,
      approved: { amount: 1000, date: '2026-12-12', at: NOW, actor: '财务', note: '核准' },
      receipts: Array.from({ length: 200 }, (_, i) => ({
        id: `rr-${i}`, receiptId: 'rcpt-old', receiptCode: 'RC-OLD', amount: 10, date: '2026-12-15', at: NOW, actor: '财务', reversed: { at: NOW, actor: '财务', reason: '冲回' },
      })),
    } as any;
    state.exportRebate = { claims: [claim] } as any;

    let errPartial: any;
    try {
      applyExportRebateCommand(state, {
        type: 'rebate.claim.receive',
        payload: { id: claim.id, receiptId: rcpt.id, amount: 400 },
      }, ctx);
    } catch (e) { errPartial = e; }
    expect(errPartial?.code).toBe('LIMIT_EXCEEDED');

    // Full-clearing amount === open (1000) MUST succeed at 200 receipts
    const cleared = applyExportRebateCommand(state, {
      type: 'rebate.claim.receive',
      payload: { id: claim.id, receiptId: rcpt.id, amount: 1000 },
    }, ctx);
    expect(cleared.id).toBeTruthy();
    expect(claim.state).toBe('received');

    // Short-receive settle: true MUST also succeed at 200 receipts
    const claimSettle = {
      ...claim,
      id: 'reb-bj2-2',
      code: 'REB-BJ2-2',
      state: 'approved',
      settled: undefined,
      receipts: Array.from({ length: 200 }, (_, i) => ({
        id: `rr2-${i}`, receiptId: 'rcpt-old', receiptCode: 'RC-OLD', amount: 10, date: '2026-12-15', at: NOW, actor: '财务', reversed: { at: NOW, actor: '财务', reason: '冲回' },
      })),
    } as any;
    state.exportRebate.claims.push(claimSettle);
    const settled = applyExportRebateCommand(state, {
      type: 'rebate.claim.receive',
      payload: { id: claimSettle.id, receiptId: rcpt.id, amount: 900, settle: true, reason: '汇兑尾差结清' },
    }, ctx);
    expect(settled.id).toBeTruthy();
    expect(claimSettle.state).toBe('received');
  });
});
