import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from '../shared/mistWorkspace';
import { scopedTargetViolation, scopedVisibility, scopedWriteViolation, type MistDataScope } from '../shared/mistDataScopeCore';
import { applyEmailCommand } from '../shared/mistEmail';

const SCOPE_A: MistDataScope = { userIds: ['u-a'], teamIds: ['team-a'], companyId: 'co-ai2', role: 'member' };

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `ai2-${++seq}`,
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

function makeBaseState(): MistState {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.customers.push(
    { id: 'cust-a', name: 'North Buyer', code: 'CA', country: 'SE', city: 'Stockholm', industry: 'Apparel', owner: 'Alice', ownerId: 'u-a', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
    { id: 'cust-b', name: 'South Buyer', code: 'CB', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: 'Bob', ownerId: 'u-b', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
  );
  state.market.relations.push(
    { id: 'rel-cust-a', name: 'North Buyer', category: 'Customer', customerId: 'cust-a', supplierId: '', country: 'SE', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-cust-b', name: 'South Buyer', category: 'Customer', customerId: 'cust-b', supplierId: '', country: 'DE', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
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
  return state;
}

describe('Wave AI2 backend 0-DDL scope, write-escape, payables visibility, email CRM, fabric.answer & oracle guards', () => {
  it('AI2-01: blocks cross-team merged PO cancel/delete/amend.withdraw/saveBatch in scopedTargetViolation and scopedWriteViolation', () => {
    const state = makeBaseState();
    state.fulfillment.purchases.push(
      { id: 'po-a', code: 'PO-1-A', groupId: 'grp-cross', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'Twill A', quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 0, amendments: [{ id: 'amd-1', requesterId: 'u-a', status: 'pending' }] } as any,
      { id: 'po-b', code: 'PO-1-B', groupId: 'grp-cross', orderId: 'ord-b', lineId: 'line-b', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'Twill B', quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 0, amendments: [] } as any,
      { id: 'po-own', code: 'PO-OWN', groupId: 'grp-own', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'Own', quantity: 50, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'draft', received: 0, amendments: [] } as any,
    );

    expect(scopedTargetViolation(state, SCOPE_A, { type: 'payable.purchase.cancel', payload: { purchaseId: 'po-a', reason: 'x' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.delete', payload: { id: 'po-a' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.amend.withdraw', payload: { id: 'amd-1' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.saveBatch', payload: { items: [{ orderId: 'ord-a' }, { orderId: 'ord-b' }] } })).not.toBeNull();

    // Own-only PO group remains allowed.
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'payable.purchase.cancel', payload: { purchaseId: 'po-own', reason: 'x' } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.delete', payload: { id: 'po-own' } })).toBeNull();

    // Post-write defense-in-depth catches mutating po-a in a cross-team group.
    const mutated = structuredClone(state);
    mutated.fulfillment.purchases[0].state = 'cancelled';
    expect(scopedWriteViolation(state, mutated, SCOPE_A)).toEqual({ path: 'fulfillment.purchases', id: 'po-a' });
  });

  it('AI2-02: blocks finance.domesticInvoice.issue against cross-team consolidated domestic shipment in pre- and post-write checks', () => {
    const state = makeBaseState();
    state.fulfillment.shipments.push(
      { id: 'shp-cross', code: 'SHP-X', domain: 'fabric', tradeScope: 'domestic', state: 'departed', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 10 }, { orderId: 'ord-b', lineId: 'line-b', quantity: 10 }] } as any,
      { id: 'shp-own', code: 'SHP-A', domain: 'fabric', tradeScope: 'domestic', state: 'departed', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 10 }] } as any,
    );

    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.domesticInvoice.issue', payload: { orderId: 'ord-a', shipmentId: 'shp-cross' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.domesticInvoice.issue', payload: { orderId: 'ord-b', shipmentId: 'shp-own' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.domesticInvoice.issue', payload: { orderId: 'ord-a', shipmentId: 'shp-own' } })).toBeNull();

    // Post-write guard catches creating an invoice bound to cross-team domesticShipmentId.
    const after = structuredClone(state);
    after.invoices.push({ id: 'inv-dom', code: 'DOM-1', orderId: 'ord-a', domesticShipmentId: 'shp-cross', customer: 'North Buyer', amount: 1000, open: 1000, currency: 'CNY', state: '待收', due: '2026-12-01' } as any);
    expect(scopedWriteViolation(state, after, SCOPE_A)).toEqual({ path: 'invoices', id: 'inv-dom' });
  });

  it('AI2-03: blocks cost.expense.* against cross-team consolidated shipments and out-of-scope orders', () => {
    const state = makeBaseState();
    state.fulfillment.shipments.push(
      { id: 'shp-cross', code: 'SHP-X', domain: 'fabric', state: 'ready', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 10 }, { orderId: 'ord-b', lineId: 'line-b', quantity: 10 }] } as any,
      { id: 'shp-own', code: 'SHP-A', domain: 'fabric', state: 'ready', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 10 }] } as any,
    );
    (state as any).orderCosts = {
      expenses: [
        { id: 'exp-cross', code: 'EXP-X', scope: 'shipment', shipmentId: 'shp-cross', shares: [{ orderId: 'ord-a', orderCode: 'SO-A', amount: 500 }] },
        { id: 'exp-own', code: 'EXP-A', scope: 'shipment', shipmentId: 'shp-own', shares: [{ orderId: 'ord-a', orderCode: 'SO-A', amount: 500 }] },
      ],
    };

    expect(scopedTargetViolation(state, SCOPE_A, { type: 'cost.expense.register', payload: { scope: 'shipment', shipmentId: 'shp-cross', basis: 'manual', manual: [{ orderId: 'ord-a', amount: 500 }] } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'cost.expense.register', payload: { scope: 'orders', orderIds: ['ord-a', 'ord-b'], basis: 'equal' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'cost.expense.void', payload: { id: 'exp-cross', reason: 'probe' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'cost.expense.register', payload: { scope: 'shipment', shipmentId: 'shp-own', basis: 'manual', manual: [{ orderId: 'ord-a', amount: 500 }] } })).toBeNull();

    // Post-write guard catches newly created expense bound to cross-team shipment even if shares only list ord-a.
    const after = structuredClone(state);
    (after as any).orderCosts.expenses.push({ id: 'exp-new', code: 'EXP-N', scope: 'shipment', shipmentId: 'shp-cross', shares: [{ orderId: 'ord-a', orderCode: 'SO-A', amount: 300 }] });
    expect(scopedWriteViolation(state, after, SCOPE_A)).toEqual({ path: 'orderCosts.expenses', id: 'exp-new' });
  });

  it('AI2-04: email.followUp skips crm.followUps injection without relations:write or outside customer scope while still creating personal task', () => {
    const state = makeBaseState();
    state.email = {
      accounts: [{ id: 'acc-a', address: 'alice@sample.test', ownerId: 'u-a', kind: 'personal', connection: 'connected' }] as any,
      messages: [{ id: 'msg-1', accountId: 'acc-a', folder: 'inbox', subject: 'Follow up', from: { address: 'buyer@other.test', name: 'Buyer' }, to: [], at: '2026-10-15T07:00:00Z', links: [{ kind: 'customer', id: 'cust-b' }], followUpTaskIds: [], extracted: [], submissions: [], attachments: [] }] as any,
      drafts: [],
      templates: [],
      logs: [],
    } as any;

    // Without relations:write -> creates email follow-up task, does NOT inject into crm.followUps.
    const ctxNoRel = baseCtx({ can: (s: string) => s === 'emails:write' });
    applyEmailCommand(state, { type: 'email.followUp', payload: { id: 'msg-1', due: '2026-10-20', note: 'Reply' } }, ctxNoRel);
    expect(state.tasks.some(t => t.kind === 'email-follow-up')).toBe(true);
    expect(state.crm.followUps).toHaveLength(0);

    // Server-computed canRecordCustomerFollowUp=false (out-of-scope customer even with relations:write) -> also skips crm.followUps.
    const ctxOutScope = baseCtx({ can: () => true, canRecordCustomerFollowUp: false });
    applyEmailCommand(state, { type: 'email.followUp', payload: { id: 'msg-1', due: '2026-10-21', note: 'Reply 2' } }, ctxOutScope);
    expect(state.crm.followUps).toHaveLength(0);

    // Authorized customer + relations:write -> records crm.followUps.
    const ctxAllowed = baseCtx({ can: () => true, canRecordCustomerFollowUp: true });
    applyEmailCommand(state, { type: 'email.followUp', payload: { id: 'msg-1', due: '2026-10-22', note: 'Authorized' } }, ctxAllowed);
    expect(state.crm.followUps).toHaveLength(1);
    expect(state.crm.followUps[0].customerId).toBe('cust-b');
  });

  it('AI2-05: scopedVisibility includes expense-sourced payable bills and planId/bill-allocated backfill supplier payments', () => {
    const state = makeBaseState();
    state.fulfillment.purchases.push({ id: 'po-a', code: 'PO-A', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'Twill', quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 0 } as any);
    (state as any).orderCosts = {
      expenses: [
        { id: 'exp-a', code: 'EXP-A', scope: 'orders', shares: [{ orderId: 'ord-a', orderCode: 'SO-A', amount: 500 }] },
        { id: 'exp-b', code: 'EXP-B', scope: 'orders', shares: [{ orderId: 'ord-b', orderCode: 'SO-B', amount: 500 }] },
      ],
    };
    state.payables = {
      bills: [
        { id: 'bill-exp-a', code: 'AP-EA', expenseId: 'exp-a', lines: [], state: 'open' } as any,
        { id: 'bill-exp-b', code: 'AP-EB', expenseId: 'exp-b', lines: [], state: 'open' } as any,
        { id: 'bill-po-a', code: 'AP-PA', lines: [{ purchaseId: 'po-a', amount: 1000 }], state: 'open' } as any,
      ],
      plans: [{ id: 'plan-a', code: 'PL-A', purchaseId: 'po-a', stage: 'progress', state: 'active' } as any],
      settlements: [],
      requests: [],
      payments: [
        { id: 'sp-backfill-a', paymentId: 'pay-bf-a', planId: 'plan-a', backfill: true } as any,
        { id: 'sp-orphan', paymentId: 'pay-orphan', backfill: true } as any,
      ],
      allocations: [
        { id: 'alloc-bf-a', supplierPaymentId: 'sp-backfill-a', billId: 'bill-po-a', amount: 500 } as any,
      ],
      deductions: [],
      prepaymentMoves: [],
      reversals: [],
    };

    const vis = scopedVisibility(state, SCOPE_A, false);
    expect(vis.get('payables.bills')?.has('bill-exp-a')).toBe(true);
    expect(vis.get('payables.bills')?.has('bill-exp-b')).toBe(false);
    expect(vis.get('payables.payments')?.has('sp-backfill-a')).toBe(true);
    expect(vis.get('payments')?.has('pay-bf-a')).toBe(true);
    expect(vis.get('payables.allocations')?.has('alloc-bf-a')).toBe(true);
    expect(vis.get('payables.payments')?.has('sp-orphan')).toBe(false);
  });

  it('AI2-06: blocks all 5 remaining customs/document commands on cross-team consolidated shipments in scopedTargetViolation', () => {
    const state = makeBaseState();
    state.fulfillment.shipments.push({ id: 'shp-cross', code: 'SHP-X', domain: 'fabric', state: 'ready', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 10 }, { orderId: 'ord-b', lineId: 'line-b', quantity: 10 }] } as any);
    state.fulfillment.customs.push({ id: 'cus-x', code: 'CUS-X', shipmentId: 'shp-cross', status: 'draft' } as any);
    state.fulfillment.documents.push({ id: 'doc-x', number: 'BL-X', type: 'BL', shipmentId: 'shp-cross', status: 'draft' } as any);

    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.customs.items', payload: { id: 'cus-x' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.customs.item.adjust', payload: { id: 'cus-x', no: 1 } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.customs.reviewReplacement', payload: { id: 'cus-x', orderId: 'ord-a' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.documents.bl', payload: { id: 'doc-x' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.documents.archiveExternal', payload: { id: 'doc-x' } })).not.toBeNull();
  });

  it('AI2-07: blocks platform.risk.* targeting out-of-scope customer/relation/supplier/risk before domain oracle runs', () => {
    const state = makeBaseState();
    state.platform.risks.push(
      { id: 'risk-b', orderId: '', source: { kind: 'customer', id: 'cust-b', label: 'South Buyer' }, title: 'Credit Over', level: 'critical', state: 'Open' } as any,
      { id: 'risk-a', orderId: '', source: { kind: 'customer', id: 'cust-a', label: 'North Buyer' }, title: 'Own Risk', level: 'warning', state: 'Open' } as any,
    );

    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.risk.save', payload: { source: { kind: 'customer', id: 'cust-b' }, signalKey: 'credit-over:cust-b', level: 'info' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.risk.save', payload: { source: { kind: 'relation', id: 'rel-cust-b' }, level: 'info' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.risk.save', payload: { source: { kind: 'supplier', id: 'sup-1' }, level: 'info' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.risk.transition', payload: { id: 'risk-b', state: 'Acknowledged', resolution: '' } })).not.toBeNull();

    // Own customer & risk remain permitted.
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.risk.save', payload: { source: { kind: 'customer', id: 'cust-a' }, level: 'info' } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.risk.transition', payload: { id: 'risk-a', state: 'Acknowledged', resolution: '' } })).toBeNull();
    // platform.risk.decide keeps its reviewer assignment rules untouched.
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.risk.decide', payload: { id: 'risk-b', escalationId: 'esc-1', decision: 'approved', note: 'ok' } })).toBeNull();
  });

  it('AI2-08: fabric.answer enforces suppliers:read on empty candidates wipe, procurement price authority, and strict 3-letter currency', () => {
    const state = makeBaseState();
    state.fabrics.push({
      id: 'fab-1', code: 'SR-F-001', name: 'Wool', request: 'Need swatch', owner: 'Alice', ownerId: 'u-a', due: '2026-11-01',
      state: '寻样中', tone: 'warn', sub: '', answer: '', confirmed: false, fileIds: [],
      candidates: [{ id: 'cand-1', supplierId: 'sup-1', supplier: 'Mill Alpha', article: 'A1', price: '42.5', currency: 'CNY', moq: '300', leadDays: '15', note: '' }],
    } as any);

    // Without suppliers:read -> cannot pass candidates: [] to wipe existing candidates.
    expect(() => applyMistCommand(state, {
      type: 'fabric.answer',
      payload: { id: 'fab-1', answer: 'Updated', fileIds: [], candidates: [] },
    }, baseCtx({ can: (s: string) => s === 'products:write' }))).toThrow(/供应商查看权限/);

    // With products:write + suppliers:read (no procurement:write / reports:admin) -> cannot enter/modify/wipe priced candidates.
    expect(() => applyMistCommand(state, {
      type: 'fabric.answer',
      payload: { id: 'fab-1', answer: '', fileIds: [], candidates: [{ supplierId: 'sup-1', article: 'A2', price: '55', currency: 'CNY', moq: '', leadDays: '', note: '' }] },
    }, baseCtx({ can: (s: string) => s === 'products:write' || s === 'suppliers:read' }))).toThrow(/采购办理权限/);

    // Invalid currency code rejected.
    expect(() => applyMistCommand(state, {
      type: 'fabric.answer',
      payload: { id: 'fab-1', answer: '', fileIds: [], candidates: [{ supplierId: 'sup-1', article: 'A2', price: '55', currency: 'X1', moq: '', leadDays: '', note: '' }] },
    }, baseCtx({ can: () => true }))).toThrow(/币种/);

    // Full authority with valid 3-letter currency succeeds.
    const ok = applyMistCommand(state, {
      type: 'fabric.answer',
      payload: { id: 'fab-1', answer: 'Ready', fileIds: [], candidates: [{ supplierId: 'sup-1', article: 'A2', price: '55.25', currency: 'usd', moq: '200', leadDays: '10', note: '' }] },
    }, baseCtx({ can: () => true }));
    expect(ok.state.fabrics[0].candidates?.[0].currency).toBe('USD');
  });

  it('AI2-09 + AI2-10 + AI2-11: blocks out-of-scope receivable adjustments, payables, rebates, credits, pricing, BOM, and invoice drafts in scopedTargetViolation', () => {
    const state = makeBaseState();
    state.invoices.push(
      { id: 'inv-a', code: 'INV-A', orderId: 'ord-a', customer: 'North Buyer', amount: 1000, open: 1000, currency: 'USD', state: '待收', due: '2026-12-01' } as any,
      { id: 'inv-b', code: 'INV-B', orderId: 'ord-b', customer: 'South Buyer', amount: 1000, open: 1000, currency: 'USD', state: '待收', due: '2026-12-01' } as any,
    );
    state.receipts.push({ id: 'rec-shared', code: 'RC-1', amount: 1000, currency: 'USD', remaining: 0, date: '2026-10-10' } as any);
    state.allocations.push(
      { id: 'alloc-a', receiptId: 'rec-shared', invoiceId: 'inv-a', amount: 500, currency: 'USD' } as any,
      { id: 'alloc-b', receiptId: 'rec-shared', invoiceId: 'inv-b', amount: 500, currency: 'USD' } as any,
    );
    state.orderFunding = { assignments: [{ id: 'asg-shared', receiptId: 'rec-shared', orderId: 'ord-a', amount: 100, currency: 'USD', state: 'active' }] } as any;
    state.fulfillment.purchases.push(
      { id: 'po-a', code: 'PO-A', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'A', quantity: 10, unit: '米', price: 10, currency: 'CNY', due: '2026-11-10', state: 'approved', received: 0 } as any,
      { id: 'po-b', code: 'PO-B', orderId: 'ord-b', lineId: 'line-b', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'B', quantity: 10, unit: '米', price: 10, currency: 'CNY', due: '2026-11-10', state: 'approved', received: 0 } as any,
    );
    state.payables = {
      bills: [{ id: 'bill-mixed', code: 'AP-M', lines: [{ purchaseId: 'po-a', amount: 40 }, { purchaseId: 'po-b', amount: 60 }], state: 'open' } as any],
      plans: [], settlements: [], requests: [], payments: [], allocations: [], deductions: [], prepaymentMoves: [], reversals: [],
    };
    state.fulfillment.shipments.push({ id: 'shp-cross', code: 'SHP-X', domain: 'fabric', state: 'departed', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 5 }, { orderId: 'ord-b', lineId: 'line-b', quantity: 5 }] } as any);
    state.fulfillment.customs.push({ id: 'cus-x', code: 'CUS-X', shipmentId: 'shp-cross', status: 'cleared' } as any);
    state.market.quotations.push({ id: 'q-b', code: 'QT-B', customerId: 'cust-b', ownerId: 'u-b', status: 'Draft', lines: [] } as any);
    state.platform.credits.push({ id: 'cr-a', code: 'CN-A', customerId: 'cust-a', claimId: 'clm-a', currency: 'USD', amount: 100 } as any);
    state.platform.claims.push({ id: 'clm-a', code: 'CLM-A', orderId: 'ord-a', invoiceId: 'inv-a' } as any);
    state.platform.invoiceDrafts.push({ id: 'idraft-b', orderId: 'ord-b', amount: 500, due: '2026-12-01' } as any);
    state.platform.boms.push({ id: 'bom-b', orderId: 'ord-b' } as any);

    // AI2-09: receivable writeoff, allocation reverse on partial receipt, advance apply on partial receipt, opening void.
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.receivable.writeoff', payload: { invoiceId: 'inv-b', amount: 10 } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'opening.receivable.void', payload: { invoiceId: 'inv-b', reason: 'x' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.allocation.reverse', payload: { allocationId: 'alloc-a', reason: 'x' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.advance.apply', payload: { assignmentId: 'asg-shared' } })).not.toBeNull();

    // AI2-10: payables mixed bill / cross-team rebate claim.
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'payable.request.submit', payload: { purpose: 'bill', lines: [{ billId: 'bill-mixed', amount: 50 }] } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'payable.request.decide', payload: { id: 'req-any', decision: 'approved', note: 'ok' } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'rebate.claim.file', payload: { customsId: 'cus-x', billIds: [] } })).not.toBeNull();

    // AI2-11: credit apply to out-of-scope invoice, pricing/BOM/invoiceDraft on out-of-scope records.
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.credit.apply', payload: { creditId: 'cr-a', invoiceId: 'inv-b', amount: 50 } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.pricing.save', payload: { quotationId: 'q-b' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.bom.transition', payload: { id: 'bom-b', state: 'Confirmed' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.invoice.issue', payload: { id: 'idraft-b' } })).not.toBeNull();
    // Own-scope credit apply passes target gate.
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.credit.apply', payload: { creditId: 'cr-a', invoiceId: 'inv-a', amount: 50 } })).toBeNull();
  });
});
