import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createMistState, type MistState } from '../shared/mistWorkspace';
import type { TokenPayload } from '../auth/service';
import { maskLabeledBankAccounts, projectReviewTask, projectState, redactClaimApprovalSnapshotJson } from './access';
import { agentGet } from './agentRead';
import { mistChangeKeys } from './changeKeys';
import { applyEmailCommand } from '../shared/mistEmail';
import { createHrService } from '../hr/hrService';
import { currentOrderMoqReasons } from '../orderChanges/quantityPlanMoqGate';
import { assertCurrentMoqApproval, hashMoqBasis } from '../moq/moqApprovalBasis';

const REPO_ROOT = resolve(__dirname, '../../..');
const readServerFile = (rel: string) => readFileSync(resolve(REPO_ROOT, 'server/src', rel), 'utf8');
let seqId = 0;
const createEmptyMistState = (): MistState =>
  createMistState({ actorId: 'u-1', actorName: 'Test User', now: '2027-01-02T00:00:00Z', id: () => `cw2-${++seqId}` }, 'empty');

function mkActor(permissions: string[], overrides: Partial<TokenPayload> & { actorKind?: 'agent' } = {}): TokenPayload {
  return {
    userId: 'u-1',
    username: 'u1',
    displayName: 'Test User',
    roles: ['staff'],
    permissions,
    companyId: '00000000-0000-0000-0000-000000000001',
    ...overrides,
  } as TokenPayload;
}

describe('Wave CW2 Backend 0-DDL Hardening (CW2-01..CW2-10)', () => {
  it('CW2-01: projectState & agentRead redact non-internal orders, invoices, shipments, shippingPlans, packing & claims while preserving internal exemptions', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Aurora Apparel Corp', owner: 'sales', creditLimit: 0, contacts: [] } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Hangzhou Dye Mill', type: '面料厂', status: 'active', contacts: [] } as any];
    state.orders = [
      {
        id: 'o-ext',
        code: 'SO-EXT-1',
        customerId: 'c1',
        customer: 'Aurora Apparel Corp',
        ownerId: 'u-1',
        lines: 1,
        total: 1000,
        currency: 'USD',
        due: '2027-03-01',
        type: 'garment',
        handoffAt: null,
        governance: {
          status: 'approved',
          contract: {
            kind: 'external',
            poNumber: 'PO-Aurora Apparel Corp-01',
            paymentNote: 'Pay Hangzhou Dye Mill via SWIFT BKCHCNBJ999',
            deliveryPlace: 'Aurora Apparel Corp Hub',
            confirmationFileIds: [],
          },
          approvedSnapshot: {
            customerId: 'c1',
            customer: 'Aurora Apparel Corp',
            season: 'SS27 Aurora Apparel Corp',
            contract: { kind: 'external', poNumber: 'PO-Aurora Apparel Corp-01', paymentNote: 'Hangzhou Dye Mill', deliveryPlace: 'Aurora Apparel Corp Hub', receiver: 'Aurora Apparel Corp Buyer', confirmationFileIds: [] },
            lines: [{ id: 'l1', name: 'Aurora Apparel Corp Coat', style: 'ST-1', qty: 10, unit: '件', price: 100, note: 'Made by Hangzhou Dye Mill' }],
          },
          rounds: [{
            id: 'rd-1',
            note: 'Approved for Aurora Apparel Corp',
            reason: 'Revised for Hangzhou Dye Mill',
            snapshot: { customerId: 'c1', customer: 'Aurora Apparel Corp', season: 'SS27', contract: { kind: 'external', poNumber: 'PO-Aurora Apparel Corp-01', paymentNote: '', deliveryPlace: 'Hangzhou Dye Mill', confirmationFileIds: [] }, lines: [] },
          }],
          cancellation: { reason: 'Aurora Apparel Corp cancelled', note: 'Hangzhou Dye Mill notified' },
        },
        season: 'SS27 Aurora Apparel Corp',
        checklist: [{ label: 'Confirm with Aurora Apparel Corp', note: 'via Hangzhou Dye Mill', done: false }],
      } as any,
      {
        id: 'o-int',
        code: 'SO-INT-1',
        customerId: '',
        customer: '内部成衣部',
        ownerId: 'u-1',
        lines: 1,
        total: 0,
        currency: 'CNY',
        due: '2027-03-01',
        type: 'fabric',
        checklist: [],
        handoffAt: null,
        governance: { status: 'approved', contract: { kind: 'internal', internalPurpose: '内部供料', poNumber: '', paymentNote: '', deliveryPlace: '', confirmationFileIds: [] } },
      } as any,
    ];
    state.invoices = [{
      id: 'inv-1',
      code: 'INV-1',
      orderId: 'o-ext',
      customerId: 'c1',
      customer: 'Aurora Apparel Corp',
      currency: 'USD',
      amount: 1000,
      note: 'For Aurora Apparel Corp / Hangzhou Dye Mill SWIFT BKCHCNBJ999',
      externalRef: 'REF-Aurora Apparel Corp',
      voidReason: 'Voided for Aurora Apparel Corp',
      financeRejectReason: 'Missing Hangzhou Dye Mill stamp',
      domesticNote: 'Hangzhou Dye Mill invoice',
      dueConfirmation: { basis: 'Aurora Apparel Corp email', reason: 'Confirmed with Hangzhou Dye Mill' },
      bankCharges: [{ id: 'bc1', amount: 10, reason: 'Hangzhou Dye Mill fee', reversed: { reason: 'Refunded by Aurora Apparel Corp' } }],
      writeoffs: [{ id: 'wo1', amount: 5, reason: 'Aurora Apparel Corp allowance' }],
    } as any];
    state.fulfillment.shipments = [
      {
        id: 'sh-ext',
        code: 'SHP-1',
        customerId: 'c1',
        customer: 'Aurora Apparel Corp',
        consignee: 'Aurora Apparel Corp',
        portOfLoading: 'Hangzhou Dye Mill Dock',
        portOfDischarge: 'Aurora Apparel Corp Port',
        note: 'Ship to Aurora Apparel Corp',
        departureEvidence: 'Loaded at Hangzhou Dye Mill',
        delivered: { at: '2027-03-10', receiver: 'Aurora Apparel Corp Warehouse', evidence: 'Signed by Aurora Apparel Corp', fileIds: [], actor: 'ops' },
        transport: { forwarder: 'Hangzhou Dye Mill Logistics', forwarderRelationId: 'rel-s1', mainMark: 'Aurora Apparel Corp', sideMark: 'Hangzhou Dye Mill' },
        documentDispatches: [{ id: 'dd1', at: '2027-03-05', actor: 'ops', documentIds: [], recipient: 'Aurora Apparel Corp', evidence: 'Sent to Aurora Apparel Corp' }],
        lines: [{ orderId: 'o-ext', lineId: 'l1', quantity: 10 }],
        fileIds: [],
        state: 'departed',
      } as any,
      {
        id: 'sh-int',
        code: 'SHP-INT-1',
        customerId: '',
        customer: '内部成衣部',
        consignee: '内部成衣部',
        lines: [{ orderId: 'o-int', lineId: 'l-int', quantity: 5 }],
        fileIds: [],
        state: 'departed',
      } as any,
    ];
    state.fulfillment.shippingPlans = [{
      id: 'sp-1',
      code: 'SP-1',
      customerId: 'c1',
      customer: 'Aurora Apparel Corp',
      consignee: 'Aurora Apparel Corp',
      portOfDischarge: 'Hangzhou Dye Mill Warehouse',
      note: 'Aurora Apparel Corp urgent',
      lines: [],
    } as any];
    state.fulfillment.packing = [{
      id: 'pk-1',
      shipmentId: 'sh-ext',
      lineId: 'l1',
      carton: 'Aurora Apparel Corp CTN-1',
      fabricColor: 'Hangzhou Dye Mill Blue',
      note: 'SWIFT BKCHCNBJ999',
      quantity: 10,
      netWeight: 5,
      grossWeight: 6,
      volume: 0.1,
    } as any];

    const actor = mkActor(['orders:read', 'invoices:read', 'shipments:read']);
    const projected = projectState(state, actor, createEmptyMistState).state;

    const extOrd = projected.orders.find(o => o.id === 'o-ext')!;
    expect(extOrd.customer).toBe('已隐藏');
    expect(extOrd.customerId).toBe('');
    expect(JSON.stringify(extOrd.governance)).not.toContain('Aurora Apparel Corp');
    expect(JSON.stringify(extOrd.governance)).not.toContain('Hangzhou Dye Mill');
    expect(JSON.stringify(extOrd.governance)).not.toContain('BKCHCNBJ999');

    // Internal order & shipment exemption preserved
    expect(projected.orders.find(o => o.id === 'o-int')?.customer).toBe('内部成衣部');
    expect(projected.fulfillment.shipments.find(s => s.id === 'sh-int')?.customer).toBe('内部成衣部');

    const projInv = projected.invoices[0] as any;
    expect(projInv.customer).toBe('已隐藏');
    expect(projInv.note).not.toContain('Aurora Apparel Corp');
    expect(projInv.note).not.toContain('Hangzhou Dye Mill');
    expect(projInv.note).not.toContain('BKCHCNBJ999');
    expect(projInv.bankCharges[0].reason).not.toContain('Hangzhou Dye Mill');

    const projShip = projected.fulfillment.shipments.find(s => s.id === 'sh-ext')!;
    expect(projShip.customer).toBe('已隐藏');
    expect(projShip.consignee).toBe('已隐藏');
    expect(projShip.delivered?.receiver).toBe('已隐藏');
    expect(projShip.transport?.forwarder).toBe('已隐藏');
    expect(projShip.transport?.mainMark).not.toContain('Aurora Apparel Corp');
    expect(projShip.documentDispatches?.[0]?.recipient).toBe('已隐藏');

    expect(projected.fulfillment.shippingPlans[0].consignee).toBe('已隐藏');
    expect(projected.fulfillment.packing[0].note).not.toContain('BKCHCNBJ999');
    expect(projected.fulfillment.packing[0].carton).not.toContain('Aurora Apparel Corp');

    // Verify agentGet parity for packing
    const agentPacking = agentGet(state, actor, 'packing', 'pk-1');
    expect(agentPacking.data).toBeTruthy();
    expect(JSON.stringify(agentPacking.data)).not.toContain('Aurora Apparel Corp');
    expect(JSON.stringify(agentPacking.data)).not.toContain('Hangzhou Dye Mill');
    expect(JSON.stringify(agentPacking.data)).not.toContain('BKCHCNBJ999');
  });

  it('CW2-02: projectReviewTask unifies cross-permission customer/supplier/bank redaction across claim and stockCount reviews', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Aurora Apparel Corp', owner: 'sales', creditLimit: 0, contacts: [] } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Hangzhou Dye Mill', type: '面料厂', status: 'active', contacts: [] } as any];
    state.fulfillment.warehouses = [{ id: 'wh-1', name: 'Hangzhou Dye Mill Bonded', custodian: 'supplier', supplierId: 's1' } as any];
    (state.fulfillment as any).stockCounts = [{ id: 'sc-1', code: 'SC-1', warehouseId: 'wh-1', lines: [] }];

    const actor = mkActor(['aftersales:approve', 'inventory:approve']);
    const claimTask = projectReviewTask(state, {
      id: 'claim:disp-1',
      kind: 'claim',
      entityId: 'disp-1',
      title: '客诉审批 Aurora Apparel Corp / Hangzhou Dye Mill',
      status: 'pending',
      requester: 'ops',
      at: '2027-01-02T00:00:00Z',
      details: [
        { label: '客户', value: 'Aurora Apparel Corp' },
        { label: '供应商', value: 'Hangzhou Dye Mill' },
        { label: '说明', value: '退款账号 6222888877776666 SWIFT BKCHCNBJ999' },
      ],
      decision: { actor: 'mgr', at: '2027-01-02T01:00:00Z', decision: 'approved', note: 'Agree for Aurora Apparel Corp SWIFT BKCHCNBJ999' },
      target: { view: 'claims', id: 'cl-1' },
    } as any, actor);

    expect(claimTask.title).not.toContain('Aurora Apparel Corp');
    expect(claimTask.title).not.toContain('Hangzhou Dye Mill');
    expect(claimTask.details.find(d => d.label === '客户')?.value).toBe('已隐藏');
    expect(claimTask.details.find(d => d.label === '供应商')?.value).toBe('已隐藏');
    expect(claimTask.details.find(d => d.label === '说明')?.value).not.toContain('6222888877776666');
    expect(claimTask.details.find(d => d.label === '说明')?.value).not.toContain('BKCHCNBJ999');
    expect(claimTask.decision?.note).not.toContain('Aurora Apparel Corp');

    const scTask = projectReviewTask(state, {
      id: 'stockCount:sc-1',
      kind: 'stockCount',
      entityId: 'sc-1',
      title: '盘点审批 Hangzhou Dye Mill Bonded',
      status: 'pending',
      requester: 'ops',
      at: '2027-01-02T00:00:00Z',
      details: [{ label: '仓库', value: 'Hangzhou Dye Mill Bonded' }],
      target: { view: 'inventory', id: 'sc-1' },
    } as any, actor);
    expect(scTask.details.find(d => d.label === '仓库')?.value).toBe('已隐藏');
    expect(scTask.title).not.toContain('Hangzhou Dye Mill');
  });

  it('CW2-03: redactClaimApprovalSnapshotJson & projectState/agentRead redact frozen claim/credit JSON snapshots', () => {
    const rawSnap = JSON.stringify({
      customerId: 'c1',
      customerName: 'Aurora Apparel Corp',
      problem: 'Defects from Hangzhou Dye Mill',
      basis: 'Account 6222888877776666',
    });
    const cleaned = redactClaimApprovalSnapshotJson(rawSnap, s => s.replace(/Hangzhou Dye Mill/g, '已隐藏'), true);
    const parsed = JSON.parse(cleaned);
    expect(parsed.customerId).toBe('');
    expect(parsed.customerName).toBe('已隐藏');
    expect(parsed.problem).toBe('Defects from 已隐藏');

    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Aurora Apparel Corp', owner: 'sales', creditLimit: 0, contacts: [] } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Hangzhou Dye Mill', type: '面料厂', status: 'active', contacts: [] } as any];
    state.platform.claims = [{
      id: 'cl-1',
      code: 'CLM-1',
      orderId: 'o1',
      invoiceId: 'inv1',
      customerId: 'c1',
      customer: 'Aurora Apparel Corp',
      problem: 'Aurora Apparel Corp issue with Hangzhou Dye Mill',
      cancelReason: 'Cancelled by Aurora Apparel Corp',
      fileIds: [],
      state: 'Processing',
      createdAt: '2027-01-01T00:00:00Z',
      dispositions: [{
        id: 'd1',
        kind: 'Allowance',
        amount: 100,
        quantity: 0,
        unit: '',
        returnDisposition: '',
        basis: 'Agreed with Aurora Apparel Corp',
        decisionNote: 'Hangzhou Dye Mill fault',
        snapshot: rawSnap,
        fileIds: [],
        state: 'approved',
      }],
    } as any];
    state.platform.credits = [{
      id: 'cr-1',
      code: 'CN-1',
      claimId: 'cl-1',
      dispositionId: 'd1',
      customerId: 'c1',
      currency: 'USD',
      amount: 100,
      createdAt: '2027-01-01T00:00:00Z',
      sourceVersions: [{
        id: 'sv-1',
        version: 1,
        amount: 100,
        currency: 'USD',
        claimId: 'cl-1',
        claimCode: 'CLM-1',
        invoiceId: 'inv1',
        invoiceCode: 'INV-1',
        orderId: 'o1',
        orderCode: 'SO-1',
        customerId: 'c1',
        customerName: 'Aurora Apparel Corp',
        orderApprovedVersion: 1,
        reason: 'Correction for Aurora Apparel Corp',
        lines: [{ dispositionId: 'd1', kind: 'Allowance', amount: 100, currency: 'USD', basis: 'Hangzhou Dye Mill', decisionNote: 'Aurora Apparel Corp', approvalSnapshot: rawSnap, reviewFileIds: [] }],
      }],
      printVersions: [{
        id: 'pv-1',
        version: 1,
        fileId: 'f-cn',
        fileName: 'CN-1.pdf',
        snapshot: {
          customer: { name: 'Aurora Apparel Corp', city: 'Oslo', country: 'NO' },
          correction: { reason: 'Hangzhou Dye Mill adjustment' },
          sourceLines: [{ dispositionId: 'd1', basis: 'Aurora Apparel Corp', approvalSnapshot: rawSnap }],
        },
      }],
    } as any];

    const actor = mkActor(['aftersales:read']);
    const projected = projectState(state, actor, createEmptyMistState).state;
    const claimSnap = projected.platform.claims[0].dispositions[0].snapshot!;
    expect(claimSnap).not.toContain('Aurora Apparel Corp');
    expect(claimSnap).not.toContain('Hangzhou Dye Mill');
    expect(claimSnap).not.toContain('6222888877776666');

    const projCredit = projected.platform.credits[0] as any;
    expect(JSON.stringify(projCredit.sourceVersions)).not.toContain('Aurora Apparel Corp');
    expect(JSON.stringify(projCredit.sourceVersions)).not.toContain('Hangzhou Dye Mill');
    expect(JSON.stringify(projCredit.printVersions)).not.toContain('Hangzhou Dye Mill');

    const agentCredit = agentGet(state, actor, 'customer_credit', 'cr-1');
    expect(agentCredit.data).toBeTruthy();
    expect(JSON.stringify(agentCredit.data)).not.toContain('Aurora Apparel Corp');
    expect(JSON.stringify(agentCredit.data)).not.toContain('Hangzhou Dye Mill');
  });

  it('CW2-04 & CW2-06: receipts/partialReceipts/receipt_record & agentRead payable chain + receipt_allocation/finance_reversal apply unified counterparty & bank/SWIFT masking', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Aurora Apparel Corp', owner: 'sales', creditLimit: 0, contacts: [] } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Hangzhou Dye Mill', type: '面料厂', status: 'active', contacts: [] } as any];
    state.receipts = [{ id: 'rc-1', payer: 'Aurora Apparel Corp', ref: 'SWIFT BKCHCNBJ999 Hangzhou Dye Mill', amount: 500, currency: 'USD', date: '2027-01-01', accountId: 'ba-1' } as any];
    state.partialReceipts = [{ id: 'rc-2', payer: 'Aurora Apparel Corp', ref: '账号 6222888877776666', amount: 200, currency: 'USD', date: '2027-01-01' } as any];
    state.payables.payments = [{ id: 'sp-1', supplierId: 's1', supplier: 'Hangzhou Dye Mill', reference: 'SWIFT BKCHCNBJ999 Aurora Apparel Corp', ref: 'SWIFT BKCHCNBJ999 Aurora Apparel Corp', note: 'For Aurora Apparel Corp', planLinked: { note: 'Aurora Apparel Corp plan' }, amount: 300, currency: 'USD', date: '2027-01-01', fileIds: ['f-1'] } as any];
    state.payables.settlements = [{ id: 'ps-1', supplierId: 's1', supplier: 'Hangzhou Dye Mill', note: 'Aurora Apparel Corp SWIFT BKCHCNBJ999', disputes: [{ description: 'Aurora Apparel Corp defect' }], confirmation: { adjustReason: 'Hangzhou Dye Mill discount', disputeDecisions: [{ reason: 'Aurora Apparel Corp accepted' }] }, amount: 300, currency: 'USD' } as any];
    state.payables.plans = [{ id: 'pp-1', supplierId: 's1', supplier: 'Hangzhou Dye Mill', trigger: 'Aurora Apparel Corp PO', basis: '账号 6222888877776666', note: 'Aurora Apparel Corp 账号 6222888877776666', amount: 300, currency: 'USD' } as any];
    state.allocations = [{ id: 'al-1', receiptId: 'rc-1', invoiceId: 'inv-1', customerId: 'c1', customer: 'Aurora Apparel Corp', payerBasis: 'SWIFT BKCHCNBJ999', rateBasis: '账号 6222888877776666', amount: 100 } as any];
    state.financeReversals = [{ id: 'fr-1', kind: 'allocation', targetId: 'al-1', reason: 'SWIFT BKCHCNBJ999 账号 6222888877776666' } as any];

    // Part A A-H4: punctuation boundaries, non-greedy allowed company account & ISO date preservation
    expect(maskLabeledBankAccounts('（收款账号: 6222888877776666）')).toBe('（收款账号: ****6666）');
    expect(maskLabeledBankAccounts('退款账号：6222888877776666、开户行')).toBe('退款账号：****6666、开户行');
    expect(maskLabeledBankAccounts('(Account 6222888877776666) 2027-01-02')).toBe('(Account ****6666) 2027-01-02');
    expect(maskLabeledBankAccounts('Account 6222888877776666 2027-01-02')).toBe('Account ****6666 2027-01-02');
    expect(maskLabeledBankAccounts('(IBAN DE89370400440532013000)')).toBe('(IBAN ****3000)');
    expect(maskLabeledBankAccounts('公司账号 3100668890201175426 USD 500', ['3100668890201175426'])).toBe('公司账号 3100668890201175426 USD 500');

    const financeAgentActor = mkActor(['invoices:read', 'vouchers:read', 'payables:read'], { actorKind: 'agent' });
    const projected = projectState(state, financeAgentActor, createEmptyMistState).state;
    expect(projected.receipts[0].payer).toBe('已隐藏');
    expect(projected.receipts[0].ref).not.toContain('BKCHCNBJ999');
    expect(projected.receipts[0].ref).not.toContain('Hangzhou Dye Mill');
    expect((projected.partialReceipts as any)[0].payer).toBe('已隐藏');
    expect((projected.partialReceipts as any)[0].ref).not.toContain('6222888877776666');

    const agentRec = agentGet(state, financeAgentActor, 'receipt_record', 'rc-1').data as any;
    expect(agentRec.payer).toBe('已隐藏');
    expect(agentRec.ref).toBe('已隐藏');

    const agentSupPay = agentGet(state, financeAgentActor, 'supplier_payment', 'sp-1').data as any;
    expect(agentSupPay.supplier).toBe('已隐藏');
    expect(agentSupPay.reference).not.toContain('BKCHCNBJ999');
    expect(agentSupPay.reference).not.toContain('Aurora Apparel Corp');
    expect(agentSupPay.planLinked.note).not.toContain('Aurora Apparel Corp');
    expect(agentSupPay.ref).not.toContain('BKCHCNBJ999');
    expect(agentSupPay.note).not.toContain('Aurora Apparel Corp');
    expect(agentSupPay.fileIds).toEqual([]);

    const humanFinanceNoCounterparty = mkActor(['invoices:read', 'vouchers:read']);
    const humanSupPay = agentGet(state, humanFinanceNoCounterparty, 'supplier_payment', 'sp-1').data as any;
    expect(humanSupPay.supplier).toBe('已隐藏');
    expect(humanSupPay.reference).not.toContain('Aurora Apparel Corp');
    expect(humanSupPay.ref).not.toContain('Aurora Apparel Corp');
    expect(humanSupPay.note).not.toContain('Aurora Apparel Corp');

    const agentSettle = agentGet(state, financeAgentActor, 'payable_settlement', 'ps-1').data as any;
    expect(agentSettle.supplier).toBe('已隐藏');
    expect(agentSettle.note).not.toContain('Aurora Apparel Corp');
    expect(agentSettle.note).not.toContain('BKCHCNBJ999');
    expect(agentSettle.disputes[0].description).not.toContain('Aurora Apparel Corp');
    expect(agentSettle.confirmation.adjustReason).not.toContain('Hangzhou Dye Mill');
    expect(agentSettle.confirmation.disputeDecisions[0].reason).not.toContain('Aurora Apparel Corp');

    const agentPlan = agentGet(state, financeAgentActor, 'payment_plan', 'pp-1').data as any;
    expect(agentPlan.supplier).toBe('已隐藏');
    expect(agentPlan.trigger).not.toContain('Aurora Apparel Corp');
    expect(agentPlan.basis).not.toContain('6222888877776666');
    expect(agentPlan.note).not.toContain('Aurora Apparel Corp');
    expect(agentPlan.note).not.toContain('6222888877776666');

    const agentAlloc = agentGet(state, financeAgentActor, 'receipt_allocation', 'al-1').data as any;
    expect(agentAlloc.payerBasis).not.toContain('BKCHCNBJ999');
    expect(agentAlloc.rateBasis).not.toContain('6222888877776666');

    const agentRev = agentGet(state, financeAgentActor, 'finance_reversal', 'fr-1').data as any;
    expect(agentRev.reason).not.toContain('BKCHCNBJ999');
    expect(agentRev.reason).not.toContain('6222888877776666');
  });

  it('CW2-05: mistEmail email.link / email.bulk / email.submitExtraction pass linkVisibility to emailLinkTarget & access.ts redacts email events', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Aurora Apparel Corp', owner: 'sales', creditLimit: 0, contacts: [] } as any];
    state.email.accounts = [{ id: 'acc-1', kind: 'personal', address: 'u1@co.test', displayName: 'U1', ownerId: 'u-1', aliases: [], connection: 'connected', credentialSet: true, memberIds: ['u-1'] } as any];
    state.email.messages = [{
      id: 'm1', accountId: 'acc-1', folder: 'inbox', threadId: 'm1', from: { name: 'Ext', address: 'ext@test.com' }, to: [], cc: [],
      subject: 'Hello', body: 'Body', at: '2027-01-01T00:00:00Z', attachments: [], read: true, starred: false, important: false,
      category: { label: '', source: 'none', detail: '' }, extracted: [], links: [], followUpTaskIds: [], submissions: [], example: false,
    } as any];

    applyEmailCommand(
      state,
      { type: 'email.link', payload: { id: 'm1', link: { kind: 'customer', id: 'c1' } } },
      { id: () => `ev-${++seqId}`, now: '2027-01-02T00:00:00Z', actorId: 'u-1', actorName: 'U1', can: (scope: string) => scope !== 'relations:read' },
    );
    expect(state.events[0]?.text).not.toContain('Aurora Apparel Corp');
    expect(state.events[0]?.text).toContain('已隐藏');

    // Fallback access.ts projection redacts legacy email events & sourceEmailId business events
    state.events.unshift({ id: 'ev-legacy', entityType: 'email', entityId: 'm1', actor: 'U1', at: '2027-01-02T00:00:00Z', text: 'Legacy Aurora Apparel Corp SWIFT BKCHCNBJ999', fileIds: [] });
    state.events.unshift({ id: 'ev-extract', entityType: 'order', entityId: 'o1', actor: 'U1', at: '2027-01-02T00:00:00Z', text: 'Extracted Aurora Apparel Corp SWIFT BKCHCNBJ999', fileIds: [], sourceEmailId: 'm1' } as any);
    const projected = projectState(state, mkActor(['emails:read', 'orders:read']), createEmptyMistState).state;
    const legacy = projected.events.find(e => e.id === 'ev-legacy');
    expect(legacy?.text).not.toContain('Aurora Apparel Corp');
    expect(legacy?.text).not.toContain('BKCHCNBJ999');
    const extractedEv = projected.events.find(e => e.id === 'ev-extract');
    expect(extractedEv?.text).not.toContain('Aurora Apparel Corp');
    expect(extractedEv?.text).not.toContain('BKCHCNBJ999');
  });

  it('CW2-07: remaining 6 UserAccount/Role raw SQL locks are scoped to CompanyMember / companyId / platform_admin', () => {
    expect(readServerFile('hr/companyEmploymentService.ts')).toContain('AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) FOR NO KEY UPDATE');
    const adminRoute = readServerFile('admin/route.ts');
    expect(adminRoute).toContain('SELECT id FROM "Role" WHERE id = ${role.id} AND "companyId" = ${companyId}::uuid FOR UPDATE');
    expect(adminRoute).toContain('SELECT id FROM "Role" WHERE id = ${id} AND "companyId" = ${companyId}::uuid FOR NO KEY UPDATE');
    expect(adminRoute).toContain('AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE');
    expect(readServerFile('platform/route.ts')).toContain('SELECT "id" FROM "UserAccount" WHERE "id"=$1 AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId"=$2::uuid) FOR NO KEY UPDATE');
    expect(readServerFile('platform/settings.ts')).toContain('SELECT "id" FROM "UserAccount" WHERE "id" = ${req.params.id} AND "platformRole" = \'platform_admin\' FOR NO KEY UPDATE');
  });

  it('CW2-08: mistChangeKeys emits parent conflict keys for fulfillment, inventory, internal supply & aftersales sub-ledgers', () => {
    const before = {
      fulfillment: {
        purchases: [],
        packing: [],
        stockCounts: [],
      },
      internalFabricAllocations: [],
      internalDeliveries: [],
      platform: { credits: [], claimGoods: [] },
    };
    const after = {
      fulfillment: {
        purchases: [{ id: 'po-1', orderId: 'o1', lineId: 'l1', rfqId: 'rfq-1' }],
        packing: [{ id: 'pk-1', shipmentId: 'sh-1', lineId: 'l1', productionId: 'pr-1' }],
        stockCounts: [{ id: 'sc-1', warehouseId: 'wh-1', lines: [{ stockId: 'st-1' }] }],
      },
      internalFabricAllocations: [{ id: 'ifa-1', orderId: 'o-g', lineId: 'l-g', fabricOrderId: 'o-f', fabricLineId: 'l-f' }],
      internalDeliveries: [{ id: 'id-1', orderId: 'o-f', lineId: 'l-f', productionId: 'pr-f', source: { kind: 'receipt', id: 'rc-1' } }],
      platform: {
        credits: [{ id: 'cr-1', claimId: 'cl-1', sourceInvoiceId: 'inv-1', sourceVersions: [{ orderId: 'o1', invoiceId: 'inv-1', claimId: 'cl-1' }] }],
        claimGoods: [{ id: 'cg-1', claimId: 'cl-1', orderId: 'o1', returnReceiptId: 'rc-2', source: { lineId: 'l1', shipmentId: 'sh-1', productionId: 'pr-1' } }],
      },
    };
    const keys = (mistChangeKeys(before, after) || []).map(k => k.join('/'));
    expect(keys).toContain('k:orders/i:o1');
    expect(keys).toContain('k:orderLines/i:l1');
    expect(keys).toContain('k:rfqs/i:rfq-1');
    expect(keys).toContain('k:fulfillment/k:shipments/i:sh-1');
    expect(keys).toContain('k:productions/i:pr-1');
    expect(keys).toContain('k:fulfillment/k:warehouses/i:wh-1');
    expect(keys).toContain('k:fulfillment/k:stock/i:st-1');
    expect(keys).toContain('k:orders/i:o-g');
    expect(keys).toContain('k:orders/i:o-f');
    expect(keys).toContain('k:fulfillment/k:receipts/i:rc-1');
    expect(keys).toContain('k:platform/k:claims/i:cl-1');
    expect(keys).toContain('k:invoices/i:inv-1');
    expect(keys).toContain('k:fulfillment/k:returnReceipts/i:rc-2');
  });

  it('CW2-09: hrService listTrainingCourses uses groupBy instead of unbounded include & hr/route GET /teams/mine chunks by 200 with 2000 cap', async () => {
    const groupBy = vi.fn().mockResolvedValue([
      { courseId: 'c-1', status: 'Enrolled', _count: { _all: 3 } },
      { courseId: 'c-1', status: 'Completed', _count: { _all: 2 } },
    ]);
    const findMany = vi.fn().mockResolvedValue([{ id: 'c-1', title: 'Safety', status: 'Ongoing', deletedAt: null }]);
    const mockPrisma: any = {
      trainingCourse: { findMany },
      trainingEnrollment: { groupBy },
    };
    const svc = createHrService(mockPrisma);
    const rows = await svc.listTrainingCourses();
    expect(findMany).toHaveBeenCalledWith(expect.not.objectContaining({ include: expect.anything() }));
    expect(groupBy).toHaveBeenCalledTimes(1);
    expect(rows[0].enrolledCount).toBe(5);
    expect(rows[0].completedCount).toBe(2);

    const hrRoute = readServerFile('hr/route.ts');
    expect(hrRoute).toContain('HR_TEAM_MEMBER_CAP_EXCEEDED');
    expect(hrRoute).toContain('MINE_CHUNK_SIZE = 200');
    expect(hrRoute).toContain('MINE_TEAMS_CAP = 500');
    expect(readServerFile('admin/route.ts')).toContain('...(companyId ? { companyMembers: { some: { companyId } } } : {})');
  });

  it('CW2-10: bounded 2001 lines cap + 503 ORDER_LINES_CAP_EXCEEDED in order/MOQ services & deterministic { id } tie-breakers', async () => {
    const overflowLines = Array.from({ length: 2001 }, (_, i) => ({ id: `l-${i}`, lineNumber: i + 1 }));
    const mockTx: any = {
      order: { findUnique: vi.fn().mockResolvedValue({ id: 'o-big', deletedAt: null, lines: overflowLines }) },
    };
    const reasons = await currentOrderMoqReasons(mockTx, 'o-big');
    expect(reasons).toEqual(['订单条目数量超出单次 MOQ 核验安全上限（2000 条）']);

    const basis = { version: 1, lines: [] };
    const basisHash = hashMoqBasis(basis);
    await expect(assertCurrentMoqApproval(mockTx, {
      actionType: 'order:moq-exemption',
      targetType: 'Order',
      targetId: 'o-big',
      payload: { moqBasisVersion: 1, moqBasis: basis, contentFingerprint: basisHash, moqBasisHash: basisHash },
    })).rejects.toMatchObject({ code: 'ORDER_LINES_CAP_EXCEEDED', statusCode: 503 });

    expect(readServerFile('orders/orderLifecycleService.ts')).toContain("ORDER_LINES_CAP_EXCEEDED: 'ORDER_LINES_CAP_EXCEEDED'");
    expect(readServerFile('orders/orderMainApprovalService.ts')).toContain("ORDER_LINES_CAP_EXCEEDED");
    expect(readServerFile('orders/orderMainApprovalEvidence.ts')).toContain("ORDER_LINES_CAP_EXCEEDED");
    expect(readServerFile('relations/contactSync.ts')).toContain("orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]");
    expect(readServerFile('crm/crmService.ts')).toContain("orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }, { id: 'asc' }]");
    expect(readServerFile('hr/hrService.ts')).toContain("orderBy: [{ employeeNo: 'asc' }, { id: 'asc' }]");
  });
});
