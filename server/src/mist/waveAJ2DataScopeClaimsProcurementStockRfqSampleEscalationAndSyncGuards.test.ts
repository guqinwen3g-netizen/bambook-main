import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyDataScope, scopedTargetViolation, scopedVisibility, scopedWriteViolation, type MistDataScope } from '../shared/mistDataScopeCore';
import { resolveTeamScope } from '../shared/mistTeamScope';
import { applyQcDispositionCommand } from '../shared/mistQcDisposition';
import { maskCommandOutputText, projectReviewEscalation, projectState } from './access';
import type { TokenPayload } from '../auth/service';

const SCOPE_A: MistDataScope = { userIds: ['u-a'], teamIds: ['team-a'], companyId: 'co-aj2', role: 'member' };

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `aj2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'u-a',
    actorName: 'Alice',
    members: [
      { id: 'u-a', name: 'Alice', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-b', name: 'Bob', active: true, groups: ['fabric', 'garment'] },
    ],
    ...overrides,
  };
}

function makeActor(permissions: string[], extra?: Record<string, unknown>): TokenPayload {
  return {
    userId: 'u-a',
    username: 'alice',
    displayName: 'Alice',
    roleIds: ['role-1'],
    permissions: permissions as any,
    isAdmin: false,
    companyId: 'co-aj2',
    ...extra,
  } as unknown as TokenPayload;
}

function makeBaseState(): MistState {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.customers.push(
    { id: 'cust-a', name: 'North Buyer', code: 'CA', country: 'SE', city: 'Stockholm', industry: 'Apparel', owner: 'Alice', ownerId: 'u-a', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
    { id: 'cust-b', name: 'South Buyer', code: 'CB', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: 'Bob', ownerId: 'u-b', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
  );
  state.market.suppliers.push(
    { id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A', capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 20, status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.orders.push(
    { id: 'ord-a', code: 'SO-A', customerId: 'cust-a', customer: 'North Buyer', type: 'fabric', season: 'AW26', currency: 'USD', amount: 10000, due: '2026-12-01', owner: 'Alice', ownerId: 'u-a', state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now, governance: { status: 'approved', contract: { kind: 'external' } } } as any,
    { id: 'ord-b', code: 'SO-B', customerId: 'cust-b', customer: 'South Buyer', type: 'fabric', season: 'AW26', currency: 'USD', amount: 10000, due: '2026-12-01', owner: 'Bob', ownerId: 'u-b', state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now, governance: { status: 'approved', contract: { kind: 'external' } } } as any,
  );
  state.orderLines.push(
    { id: 'line-a', orderId: 'ord-a', name: 'Wool Twill', style: 'WT-A', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
    { id: 'line-b', orderId: 'ord-b', name: 'Wool Twill', style: 'WT-B', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
  );
  state.invoices.push(
    { id: 'inv-a', code: 'INV-A', orderId: 'ord-a', customerId: 'cust-a', customer: 'North Buyer', amount: 10000, open: 10000, currency: 'USD', state: '待收', due: '2026-12-15', issuedAt: '2026-10-01' } as any,
    { id: 'inv-b', code: 'INV-B', orderId: 'ord-b', customerId: 'cust-b', customer: 'South Buyer', amount: 10000, open: 10000, currency: 'USD', state: '待收', due: '2026-12-15', issuedAt: '2026-10-01' } as any,
  );
  return state;
}

describe('Wave AJ2 backend 0-DDL scope, claims, merged PO, stock reservations, RFQ, sample, QC chargeback & escalation guards', () => {
  it('AJ2-01: payable.deduction.register checks claim.coordination.recoveries so own recovery passes and cross-team recovery fails', () => {
    const state = makeBaseState();
    state.fulfillment.purchases.push(
      { id: 'po-a', code: 'PO-A', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'A', quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 0 } as any,
    );
    state.payables!.bills.push(
      { id: 'bill-a', code: 'AP-A', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', amount: 5000, state: 'open', lines: [{ id: 'bl-1', purchaseId: 'po-a', amount: 5000 }] } as any,
    );
    state.platform!.claims.push(
      { id: 'clm-a', code: 'CLM-A', orderId: 'ord-a', invoiceId: 'inv-a', state: 'Processing', dispositions: [], coordination: { notices: [], verifications: [], recoveries: [{ id: 'rec-a', supplierId: 'sup-1', method: 'deduction', state: 'Agreed', agreed: 500, currency: 'CNY', events: [] }] } } as any,
      { id: 'clm-b', code: 'CLM-B', orderId: 'ord-b', invoiceId: 'inv-b', state: 'Processing', dispositions: [], coordination: { notices: [], verifications: [], recoveries: [{ id: 'rec-b', supplierId: 'sup-1', method: 'deduction', state: 'Agreed', agreed: 500, currency: 'CNY', events: [] }] } } as any,
    );

    expect(scopedTargetViolation(state, SCOPE_A, { type: 'payable.deduction.register', payload: { billId: 'bill-a', recoveryId: 'rec-a', amount: 100, reference: 'DN-1' } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'payable.deduction.register', payload: { billId: 'bill-a', recoveryId: 'rec-b', amount: 100, reference: 'DN-2' } })).toEqual({ path: 'platform.claims', id: 'clm-b' });
  });

  it('AJ2-02: blocks platform.claim.recovery.receipt.allocate / settlement.reverse on shared receipts and adds scopedTargetViolation for platform.claim.* & fulfillment.claimInventory.*', () => {
    const state = makeBaseState();
    state.receipts.push(
      { id: 'rcpt-shared', code: 'RC-S', payer: 'North Buyer', amount: 1000, remaining: 800, currency: 'USD', date: '2026-10-10' } as any,
      { id: 'rcpt-own', code: 'RC-O', payer: 'North Buyer', amount: 200, remaining: 0, currency: 'USD', date: '2026-10-10' } as any,
    );
    state.allocations.push(
      { id: 'al-s', receiptId: 'rcpt-shared', invoiceId: 'inv-a', amount: 200, currency: 'USD', at: '2026-10-10T00:00:00Z' } as any,
      { id: 'al-o', receiptId: 'rcpt-own', invoiceId: 'inv-a', amount: 200, currency: 'USD', at: '2026-10-10T00:00:00Z' } as any,
    );
    state.platform!.claims.push(
      {
        id: 'clm-a', code: 'CLM-A', orderId: 'ord-a', invoiceId: 'inv-a', state: 'Processing',
        dispositions: [{ id: 'disp-a', kind: 'Allowance', state: 'Draft' }],
        coordination: {
          notices: [], verifications: [],
          recoveries: [{
            id: 'rec-a', supplierId: 'sup-1', method: 'payment', state: 'Agreed', agreed: 500, currency: 'USD', events: [],
            settlements: [{ id: 'stl-shared', kind: 'receipt', receiptId: 'rcpt-shared', amount: 100, currency: 'USD', date: '2026-10-12' }],
          }],
        },
      } as any,
      {
        id: 'clm-b', code: 'CLM-B', orderId: 'ord-b', invoiceId: 'inv-b', state: 'Processing',
        dispositions: [{ id: 'disp-b', kind: 'Allowance', state: 'Draft' }],
        coordination: { notices: [], verifications: [], recoveries: [{ id: 'rec-b', supplierId: 'sup-1', method: 'payment', state: 'Agreed', agreed: 500, currency: 'USD', events: [] }] },
      } as any,
    );
    state.platform!.claimGoods.push(
      { id: 'cg-b', claimId: 'clm-b', dispositionId: 'disp-b', orderId: 'ord-b', state: 'AwaitingReturn' } as any,
    );

    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.claim.recovery.receipt.allocate', payload: { id: 'rec-a', receiptId: 'rcpt-shared', amount: 300 } })).toEqual({ path: 'receipts', id: 'rcpt-shared' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.claim.recovery.settlement.reverse', payload: { id: 'rec-a', settlementId: 'stl-shared', reason: 'r' } })).toEqual({ path: 'receipts', id: 'rcpt-shared' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.claim.updateDraft', payload: { id: 'disp-b' } })).toEqual({ path: 'platform.claims', id: 'clm-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.claim.recovery.agree', payload: { id: 'rec-b', agreed: 100, method: 'payment', note: 'n' } })).toEqual({ path: 'platform.claims', id: 'clm-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.claimInventory.receive', payload: { goodsId: 'cg-b' } })).toEqual({ path: 'platform.claimGoods', id: 'cg-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.claim.updateDraft', payload: { id: 'disp-a' } })).toBeNull();

    // Post-write backstop rejects appending a shared receipt settlement into own claimA.
    const after = structuredClone(state);
    after.platform!.claims[0].coordination!.recoveries[0].settlements!.push({ id: 'stl-new', kind: 'receipt', receiptId: 'rcpt-shared', amount: 200, currency: 'USD', date: '2026-10-14', reference: 'RC-S', at: '2026-10-15T00:00:00Z', by: 'Alice', byId: 'u-a' } as any);
    expect(scopedWriteViolation(state, after, SCOPE_A)).toEqual({ path: 'platform.claims', id: 'clm-a' });
  });

  it('AJ2-03: blocks cross-team merged purchase group escapes across return, zero-accepted receive, materials.deliver, transfer & qc.dispose chargeback', () => {
    const state = makeBaseState();
    state.fulfillment.purchases.push(
      { id: 'po-a', code: 'PO-1-A', groupId: 'grp-x', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'A', quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 10 } as any,
      { id: 'po-b', code: 'PO-1-B', groupId: 'grp-x', orderId: 'ord-b', lineId: 'line-b', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'B', quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 0 } as any,
    );
    state.fulfillment.receipts.push(
      { id: 'rec-po-a', purchaseId: 'po-a', quantity: 10, rejected: 5, date: '2026-10-12', destination: 'warehouse', location: 'A1', returns: [] } as any,
    );
    state.productions.push(
      { id: 'prod-a', code: 'PR-A', orderId: 'ord-a', lineId: 'line-a', sourcePurchaseId: 'po-a', factory: 'Mill Alpha', name: 'Wool Twill', qty: 100, pct: 50, col: 'sew', due: '2026-11-20' } as any,
    );
    state.fulfillment.qcTasks.push(
      { id: 'qc-a', code: 'QC-A', kind: 'production', domain: 'fabric', state: 'blocked', source: { kind: 'orderLine', orderId: 'ord-a', lineId: 'line-a', productionId: 'prod-a' }, reportIds: ['rep-1'], dispositions: [] } as any,
    );

    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.sendWarehouse', payload: { id: 'po-a' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.receive', payload: { id: 'po-a', quantity: 0, rejected: 2 } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.materials.deliver', payload: { id: 'po-a', quantity: 0, rejected: 2 } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.return', payload: { receiptId: 'rec-po-a', quantity: 5 } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.return.reverse', payload: { receiptId: 'rec-po-a', returnId: 'ret-1' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.receive.reverse', payload: { receiptId: 'rec-po-a' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.rejectReceived', payload: { receiptId: 'rec-po-a' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'sourcing.purchase.transfer', payload: { purchaseId: 'po-a' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.qc.dispose', payload: { id: 'qc-a', kind: 'chargeback', purchaseId: 'po-a', amount: 200, note: 'deduct' } })).not.toBeNull();

    // Post-write backstops for receipt returns, zero-accepted new receipt, and QC chargeback.
    const afterReturn = structuredClone(state);
    afterReturn.fulfillment.receipts[0].returns = [{ id: 'ret-1', quantity: 5, disposition: 'noReplace', date: '2026-10-14', evidence: 'e', deduction: 200, actor: 'Alice', at: '2026-10-14T00:00:00Z' } as any];
    expect(scopedWriteViolation(state, afterReturn, SCOPE_A)).toEqual({ path: 'fulfillment.receipts', id: 'rec-po-a' });

    const afterZeroReceipt = structuredClone(state);
    afterZeroReceipt.fulfillment.receipts.push({ id: 'rec-zero', purchaseId: 'po-a', quantity: 0, rejected: 2, date: '2026-10-14', destination: 'warehouse', location: 'A1' } as any);
    expect(scopedWriteViolation(state, afterZeroReceipt, SCOPE_A)).toEqual({ path: 'fulfillment.receipts', id: 'rec-zero' });

    const afterChargeback = structuredClone(state);
    afterChargeback.fulfillment.qcTasks[0].dispositions = [{ id: 'cb-1', kind: 'chargeback', purchaseId: 'po-a', amount: 200, currency: 'CNY', status: 'open', reportId: 'rep-1', note: 'n', fileIds: [], requesterId: 'u-a', requester: 'Alice', at: '2026-10-14T00:00:00Z' } as any];
    expect(scopedWriteViolation(state, afterChargeback, SCOPE_A)).toEqual({ path: 'fulfillment.qcTasks', id: 'qc-a' });
  });

  it('AJ2-04: blocks cross-team stock reservation release/injection in pre- and post-write checks and masks cross-team reservations in applyDataScope', () => {
    const state = makeBaseState();
    state.fulfillment.stock.push({
      id: 'stk-a', orderId: 'ord-a', lineId: 'line-a', name: 'Wool Twill', unit: '米', quantity: 100, available: 100, location: 'A1',
      reservations: [
        { id: 'res-b', orderId: 'ord-b', lineId: 'line-b', purpose: 'Team B confidential order', quantity: 40, at: '2026-10-12T00:00:00Z', actor: 'Warehouse Admin' },
        { id: 'res-a', orderId: 'ord-a', lineId: 'line-a', purpose: 'Team A own reserve', quantity: 10, at: '2026-10-12T00:00:00Z', actor: 'Alice' },
      ],
    } as any);

    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.stock.release', payload: { stockId: 'stk-a', reservationId: 'res-b', reason: 'take back' } })).toEqual({ path: 'orders', id: 'ord-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.stock.reserve', payload: { stockId: 'stk-a', orderId: 'ord-b', lineId: 'line-b', quantity: 10, purpose: 'inject' } })).toEqual({ path: 'orders', id: 'ord-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.stock.release', payload: { stockId: 'stk-a', reservationId: 'res-a', reason: 'ok' } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.stock.reserve', payload: { stockId: 'stk-a', orderId: 'ord-a', lineId: 'line-a', quantity: 10, purpose: 'ok' } })).toBeNull();

    // Post-write backstop rejects modifying res-b.
    const afterRelease = structuredClone(state);
    afterRelease.fulfillment.stock[0].reservations![0].releasedAt = '2026-10-15T08:00:00Z';
    expect(scopedWriteViolation(state, afterRelease, SCOPE_A)).toEqual({ path: 'fulfillment.stock', id: 'stk-a' });

    // Read-side applyDataScope masks res-b details while preserving quantity.
    const projected = applyDataScope(state, SCOPE_A, 'u-a');
    const projResB = projected.fulfillment.stock[0].reservations!.find(r => r.id === 'res-b') as any;
    const projResA = projected.fulfillment.stock[0].reservations!.find(r => r.id === 'res-a') as any;
    expect(projResB.quantity).toBe(40);
    expect(projResB.orderId).toBe('');
    expect(projResB.purpose).toBe('其他团队预留');
    expect(projResB.scopeMasked).toBe(true);
    expect(JSON.stringify(projResB)).not.toContain('ord-b');
    expect(JSON.stringify(projResB)).not.toContain('Team B confidential');
    expect(projResA.orderId).toBe('ord-a');
    expect(projResA.purpose).toBe('Team A own reserve');
  });

  it('AJ2-05: sample.request.save blocks creating or rebinding sample requests onto another team customer', () => {
    const state = makeBaseState();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'sample.request.save', payload: { customerId: 'cust-b', description: 'paid swatch' } })).toEqual({ path: 'customers', id: 'cust-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'sample.request.save', payload: { customerId: 'cust-a', description: 'own swatch' } })).toBeNull();
  });

  it('AJ2-06: dev RFQs are visible/writable to their dev owner without leaking across supplier-scoped teams', () => {
    const state = makeBaseState();
    state.devs.push(
      { id: 'dev-a', code: 'DEV-A', name: 'Own Dev', customerId: 'cust-a', ownerId: 'u-a', owner: 'Alice', values: { domain: 'fabric', season: 'AW26' } } as any,
      { id: 'dev-b', code: 'DEV-B', name: 'Other Dev', customerId: 'cust-b', ownerId: 'u-b', owner: 'Bob', values: { domain: 'fabric', season: 'AW26' } } as any,
    );
    state.rfqs = [
      { id: 'rfq-dev-a', code: 'RFQ-1', devId: 'dev-a', orderId: '', lineId: '', supplierIds: ['sup-1'], state: 'open' } as any,
      { id: 'rfq-dev-b', code: 'RFQ-2', devId: 'dev-b', orderId: '', lineId: '', supplierIds: ['sup-1'], state: 'open' } as any,
    ];

    // Dev owner A sees and can write rfq-dev-a (no 404 deadlock!).
    const visA = scopedVisibility(state, SCOPE_A, false);
    expect(visA.get('rfqs')!.has('rfq-dev-a')).toBe(true);
    expect(visA.get('rfqs')!.has('rfq-dev-b')).toBe(false);
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'rfq.save', payload: { input: { devId: 'dev-a' } } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'rfq.save', payload: { input: { devId: 'dev-b' } } })).toEqual({ path: 'devs', id: 'dev-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'rfq.cancel', payload: { id: 'rfq-dev-b', reason: 'x' } })).toEqual({ path: 'rfqs', id: 'rfq-dev-b' });

    // Team with supplierId + customerId='cust-a' MUST NOT see cust-b's dev RFQ!
    const teamRes = resolveTeamScope(state, {
      conditions: [{ supplierId: 'sup-1', customerId: 'cust-a' }],
      picks: [],
      exclusions: [],
    });
    expect(teamRes.records['rfqs']?.has('rfq-dev-a')).toBe(true);
    expect(teamRes.records['rfqs']?.has('rfq-dev-b') ?? false).toBe(false);
  });

  it('AJ2-07: blocks QC chargeback without procurement price scope, masks contract amount error text, and masks read-side dispositions/events', () => {
    const state = makeBaseState();
    state.fulfillment.purchases.push(
      { id: 'po-a', code: 'PC-001', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'A', quantity: 1000, unit: '米', price: 88.5, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 1000 } as any,
    );
    state.fulfillment.qcReports.push({ id: 'rep-1', taskId: 'qc-a', result: 'reject' } as any);
    state.fulfillment.qcTasks.push({
      id: 'qc-a', code: 'QC-A', kind: 'production', domain: 'fabric', state: 'blocked', factory: 'Mill Alpha',
      source: { kind: 'orderLine', orderId: 'ord-a', lineId: 'line-a' },
      reportIds: ['rep-1'],
      dispositions: [
        { id: 'disp-cb', kind: 'chargeback', reportId: 'rep-1', purchaseId: 'po-a', purchaseCode: 'PC-001', amount: 5000, currency: 'CNY', status: 'open', note: '按单价 88.50 CNY 扣款', fileIds: [], requesterId: 'u-a', requester: 'Alice', at: '2026-10-14T00:00:00Z' },
      ],
    } as any);
    state.events.unshift({ id: 'ev-qc-cb', entityType: 'qc', entityId: 'qc-a', actor: 'Alice', at: '2026-10-14T00:00:00Z', text: '不合格处置：工厂扣款（PC-001 5000 CNY） · 质量扣款', fileIds: [] });

    // Order-only actor without procurement:write / reports:admin cannot submit chargeback (eliminates binary-search oracle).
    expect(() =>
      applyQcDispositionCommand(
        structuredClone(state),
        { type: 'fulfillment.qc.dispose', payload: { id: 'qc-a', kind: 'chargeback', purchaseId: 'po-a', amount: 999999, note: 'probe' } },
        baseCtx({ can: scope => scope === 'orders:write' }),
      ),
    ).toThrow(/采购编辑或报表管理权限/);

    // Error text masker redacts contract amount phrasing even if passed directly.
    const noPriceActor = makeActor(['orders:read', 'orders:write', 'qc:read', 'qc:fabric_chain:read', 'procurement:read']);
    const maskedErr = maskCommandOutputText(noPriceActor, 'fulfillment.qc.dispose', '扣款金额不能超过采购合同 PC-001 金额（88500.00 CNY）');
    expect(maskedErr).not.toContain('88500');

    // Read projection masks chargeback disposition amount/note and QC chargeback event text.
    const projected = projectState(state, noPriceActor, () => createMistState(baseCtx(), 'empty')).state;
    const cbDisp = projected.fulfillment.qcTasks[0].dispositions![0] as any;
    expect(cbDisp.amount).toBe(0);
    expect(cbDisp.amountMasked).toBe(true);
    expect(cbDisp.note).not.toContain('88.50');
    const qcEvent = projected.events.find(e => e.id === 'ev-qc-cb')!;
    expect(qcEvent.text).not.toContain('5000');
  });

  it('AJ2-08: masks review escalation reason in projectReviewEscalation and approvals notifications for restricted users and agents', () => {
    const state = makeBaseState();
    state.payables!.requests.push({
      id: 'req-1', code: 'PR-1', supplierId: 'sup-1', supplier: 'Mill Alpha', amount: 5000, currency: 'CNY', state: 'pending',
      payee: { accountName: 'Mill Alpha', bankName: 'ICBC', accountNo: '6222021234567890123', swift: 'ICBKCNBJ' },
      lines: [],
    } as any);
    const sensitiveReason = '收款账号 6222021234567890123 SWIFT ICBKCNBJ，报价毛利率 18.5%，采购单价 45 CNY/米，请终批';
    state.notifications.push({
      id: 'noti-esc',
      title: `审批提级上报：付款申请 PR-1（${sensitiveReason}）`,
      detail: 'Supervisor',
      at: '2026-10-15T08:00:00Z',
      target: { view: 'approvals', id: 'payment:req-1' },
      recipientIds: ['u-a'],
      category: 'general',
    } as any);

    const agentActor = makeActor(['vouchers:read', 'invoices:write', 'procurement:read', 'quotations:read'], { actorKind: 'agent' });
    const projectedEsc = projectReviewEscalation(
      state,
      { id: 'payment:req-1', kind: 'payment', entityId: 'req-1', title: '付款申请 PR-1', requesterId: 'u-b', reviewerIds: ['u-a'], status: 'pending', submittedAt: '2026-10-15T00:00:00Z', requiredPermission: 'vouchers:write', fileIds: [], target: { view: 'payment-vouchers', id: 'req-1' } } as any,
      { reviewId: 'payment:req-1', escalatedBy: 'u-b', escalatedByName: 'Bob', escalatedAt: '2026-10-15T08:00:00Z', reason: sensitiveReason },
      agentActor,
    );
    expect(projectedEsc.reason).not.toContain('6222021234567890123');
    expect(projectedEsc.reason).not.toContain('ICBKCNBJ');
    expect(projectedEsc.reason).not.toContain('18.5%');
    expect(projectedEsc.reason).not.toContain('45 CNY/米');

    const projectedNoti = projectState(state, agentActor, () => createMistState(baseCtx(), 'empty')).state.notifications.find(n => n.id === 'noti-esc')!;
    expect(projectedNoti.title).not.toContain('6222021234567890123');
    expect(projectedNoti.title).not.toContain('ICBKCNBJ');
    expect(projectedNoti.title).not.toContain('18.5%');
    expect(projectedNoti.title).not.toContain('45 CNY/米');
  });

  it('AJ2-09: fulfillment.samples.sync respects ctx.allowedSyncDevIds so cross-team unsynced versions never deadlock scoped users', () => {
    const state = makeBaseState();
    state.devs.push(
      { id: 'dev-a', code: 'D-A', name: 'Own Garment', customerId: 'cust-a', ownerId: 'u-a', owner: 'Alice', versionIds: ['ver-a'], values: { domain: 'garment', color: 'Navy' } } as any,
      { id: 'dev-b', code: 'D-B', name: 'Other Garment', customerId: 'cust-b', ownerId: 'u-b', owner: 'Bob', versionIds: ['ver-b'], values: { domain: 'garment', color: 'Black' } } as any,
    );
    state.versions.push(
      { id: 'ver-a', devId: 'dev-a', label: 'V1', sample: 'SMP-A', sampleQuantity: 1, size: 'M', returnedAt: '2026-10-14T00:00:00Z', fileIds: [] } as any,
      { id: 'ver-b', devId: 'dev-b', label: 'V1', sample: 'SMP-B', sampleQuantity: 1, size: 'L', returnedAt: '2026-10-14T00:00:00Z', fileIds: [] } as any,
    );

    const allowedSyncDevIds = scopedVisibility(state, SCOPE_A, false).get('devs')!;
    // Normalize derived order state first so only samples.sync mutations are diffed.
    const normalized = applyMistCommand(structuredClone(state), { type: 'fulfillment.samples.sync', payload: {} }, baseCtx({ allowedSyncDevIds: new Set() })).state;
    const applied = applyMistCommand(structuredClone(normalized), { type: 'fulfillment.samples.sync', payload: {} }, baseCtx({ allowedSyncDevIds }));
    expect(applied.result).toEqual({ applied: 1 });
    expect(applied.state.fulfillment.samples.map(s => (s.source as any).devId)).toEqual(['dev-a']);
    expect(scopedWriteViolation(normalized, applied.state, SCOPE_A)).toBeNull();
  });

  it('AJ2-10, AJ2-11, AJ2-12: scopedTargetViolation blocks upstream/cross-team CRM, internal fabric, shippingPlans lines, production, QC, samples & inventory commands', () => {
    const state = makeBaseState();
    state.crm!.opportunities.push({ id: 'opp-b', customerId: 'cust-b', ownerId: 'u-b', stage: 'quoting' } as any);
    state.crm!.followUps.push({ id: 'fu-b', customerId: 'cust-b', actorId: 'u-b', content: 'x' } as any);
    state.internalFabricAllocations = [{ id: 'alloc-b', orderId: 'ord-b', lineId: 'line-b', fabricOrderId: 'ord-a', fabricLineId: 'line-a', status: 'active' } as any];
    state.productions.push({ id: 'prod-b', code: 'PR-B', orderId: 'ord-b', lineId: 'line-b', factory: 'Mill Alpha', name: 'B', qty: 100, pct: 0, col: 'cut', due: '2026-11-20' } as any);
    state.fulfillment.qcTasks.push({ id: 'qc-b', code: 'QC-B', kind: 'production', domain: 'fabric', state: 'pending', source: { kind: 'orderLine', orderId: 'ord-b', lineId: 'line-b', productionId: 'prod-b' }, reportIds: [] } as any);
    state.fulfillment.samples.push({ id: 'smp-b', code: 'SP-B', source: { kind: 'orderLine', orderId: 'ord-b', lineId: 'line-b' } } as any);
    state.fulfillment.stock.push({ id: 'stk-b', orderId: 'ord-b', lineId: 'line-b', name: 'B', unit: '米', quantity: 50, available: 50, location: 'B1' } as any);

    // AJ2-10
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'crm.opportunity.stage', payload: { id: 'opp-b', stage: 'quoting' } })).toEqual({ path: 'crm.opportunities', id: 'opp-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'crm.opportunity.reopen', payload: { id: 'opp-b', reason: 'r' } })).toEqual({ path: 'crm.opportunities', id: 'opp-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'crm.followUp.void', payload: { id: 'fu-b', reason: 'r' } })).toEqual({ path: 'crm.followUps', id: 'fu-b' });

    // AJ2-11
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'order.fabric.allocate', payload: { orderId: 'ord-b', lineId: 'line-b' } })).toEqual({ path: 'orders', id: 'ord-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'order.fabric.cancel', payload: { id: 'alloc-b' } })).toEqual({ path: 'internalFabricAllocations', id: 'alloc-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'order.fabric.shortClose', payload: { id: 'alloc-b', reason: 'r' } })).toEqual({ path: 'internalFabricAllocations', id: 'alloc-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.shippingPlans.save', payload: { lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 10 }, { orderId: 'ord-b', lineId: 'line-b', quantity: 10 }] } })).toEqual({ path: 'orders', id: 'ord-b' });

    // AJ2-12
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.production.complete', payload: { productionId: 'prod-b' } })).toEqual({ path: 'productions', id: 'prod-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.qc.patrol', payload: { productionId: 'prod-b' } })).toEqual({ path: 'productions', id: 'prod-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.qc.cancel', payload: { id: 'qc-b' } })).toEqual({ path: 'fulfillment.qcTasks', id: 'qc-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.qc.request', payload: { source: { kind: 'orderLine', orderId: 'ord-b', lineId: 'line-b', productionId: 'prod-b' } } })).toEqual({ path: 'orders', id: 'ord-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.samples.move', payload: { id: 'smp-b' } })).toEqual({ path: 'fulfillment.samples', id: 'smp-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.materials.issue', payload: { id: 'stk-b' } })).toEqual({ path: 'fulfillment.stock', id: 'stk-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.inventory.move', payload: { id: 'stk-b' } })).toEqual({ path: 'fulfillment.stock', id: 'stk-b' });

    // Exemptions remain intact: fulfillment.materials.confirm and fulfillment.qc.concession.decide.
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.materials.confirm', payload: { id: 'any-delivery' } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.qc.concession.decide', payload: { id: 'any-disp', decision: 'approved', note: 'ok' } })).toBeNull();
  });
});
