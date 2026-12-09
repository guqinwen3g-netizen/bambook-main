import { describe, expect, it } from 'vitest';
import { applyDataScope } from './mistDataScope';
import { projectState } from '../mist/access';
import { createMistState } from './mistWorkspace';

const ctx = { id: () => 'test-id', now: '2026-12-09T00:00:00Z', actorName: '测试' };

describe('A1 team contact privacy, A3 digest convergence, and H2 server purchase price mask', () => {
  it('A1 keeps company customer directory for anti-collision but strips contacts for out-of-scope customers', () => {
    const state = createMistState(ctx, 'empty');
    state.customers = [
      { id: 'c-mine', name: 'Alder & Loom', ownerId: 'u-garment' } as any,
      { id: 'c-other', name: 'Nordic Wool', ownerId: 'u-fabric' } as any,
    ];
    state.contacts = [
      { id: 'ct-mine', customerId: 'c-mine', name: 'Alice', email: 'alice@alder.test', phone: '111' } as any,
      { id: 'ct-other', customerId: 'c-other', name: 'Erik', email: 'erik@nordic.test', phone: '999' } as any,
    ];
    state.market.relations = [
      { id: 'rel-other', category: 'Customer', customerId: 'c-other', name: 'Nordic Wool', contacts: [{ name: 'Erik', email: 'erik@nordic.test' }] } as any,
    ];
    const scoped = applyDataScope(state, { userIds: ['u-garment'], teamIds: [] });
    // Customer names stay visible for anti-collision
    expect(scoped.customers.map(c => c.id)).toEqual(['c-mine', 'c-other']);
    // Out-of-scope customer contacts are stripped server-side
    expect(scoped.contacts.map(c => c.id)).toEqual(['ct-mine']);
    expect(scoped.market.relations[0].contacts).toEqual([]);
  });

  it('A3 strips public rebate rate registrations and supplier handler events from scoped sales events', () => {
    const state = createMistState(ctx, 'empty');
    state.exportRebate = { rates: [{ id: 'rate-1', hsCode: '5112190000', rate: '0.13' }], claims: [] } as any;
    state.events = [
      { id: 'e-rate', entityType: 'rebate', entityId: 'rate-1', actor: '财务', at: ctx.now, text: '登记退税率 HS 5112190000', fileIds: [] },
      { id: 'e-sup', entityType: 'supplier', entityId: 'sup-1', actor: '总经理', at: ctx.now, text: '面料经手人：未指定→沈清澜', fileIds: [] },
      { id: 'e-rel', entityType: 'relation', entityId: 'rel-1', actor: '总经理', at: ctx.now, text: '保存联系人 陈丽华', fileIds: [] },
    ];
    const scoped = applyDataScope(state, { userIds: ['u-garment'], teamIds: [] });
    expect(scoped.events).toEqual([]);
  });

  it('H2 masks purchase prices server-side in projectState for read-only QC without reports:admin', () => {
    const state = createMistState(ctx, 'empty');
    state.fulfillment.purchases = [
      {
        id: 'po-1', code: 'CG-F-2612-001', supplier: '华盛毛纺', price: 85.5, currency: 'CNY', quantity: 1000, unit: '米', state: 'approved',
        revisionHistory: [{ revision: 1, submittedAt: ctx.now, snapshot: { supplier: '华盛毛纺', description: '羊毛', quantity: 1000, unit: '米', price: 85.5, currency: 'CNY', terms: '', destination: '', due: '', fileIds: [] } }],
        amendments: [{ id: 'am-1', state: 'approved', from: { quantity: 1000, price: 85.5, due: '2026-12-20' }, to: { quantity: 1000, price: 88, due: '2026-12-30' } }],
      } as any,
    ];
    const qcView = projectState(state, { userId: 'u-qc', roles: ['qc'], permissions: ['procurement:read', 'qc:read'], authorizationLoaded: true, departmentIds: ['d-qc'] } as any, () => createMistState(ctx, 'empty'), 'u-boss');
    const qcPo: any = qcView.state.fulfillment.purchases[0];
    expect(qcPo.price).toBe(0);
    expect(qcPo.priceMasked).toBe(true);
    expect(qcPo.revisionHistory[0].snapshot.price).toBe(0);
    expect(qcPo.amendments[0].from.price).toBe(0);
    expect(qcPo.amendments[0].to.price).toBe(0);

    const salesView = projectState(state, { userId: 'u-sales', roles: ['sales'], permissions: ['procurement:read', 'procurement:write'], authorizationLoaded: true, departmentIds: ['d-sales'] } as any, () => createMistState(ctx, 'empty'), 'u-boss');
    expect(salesView.state.fulfillment.purchases[0].price).toBe(85.5);
  });
});
