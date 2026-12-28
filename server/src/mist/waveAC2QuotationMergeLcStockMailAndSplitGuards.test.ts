import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { scopedTargetViolation } from '../shared/mistDataScopeCore';
import { lcPresentationSourceProblem } from '../shared/mistLetterOfCredit';
import { productionSampleRequirements } from '../shared/mistProductionSamples';
import { documentGenerationBlocker } from '../shared/mistDocumentGeneration';
import { applyInternalDeliveryCommand, internalDeliveryRevision } from '../shared/mistInternalDelivery';
import { applyShippingPlanCommand } from '../shared/mistShippingPlan';
import { applyOrderSplitCommand } from '../shared/mistOrderSplit';
import { applyCrmCommand } from '../shared/mistCrm';
import { applyMarketCommand } from '../shared/mistMarket';
import { relationBusiness } from '../shared/mistRelationBusiness';
import { confirmShippingSampleBasis, shippingSampleSourceSnapshot } from '../shared/mistShipmentSampleCustody';
import { renderCreditNoteHtml } from '../templates/creditNote';

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    now: '2026-12-28T04:00:00.000Z',
    actorId: 'u-sales-1',
    actorName: '周宁',
    id: () => `ac2-${++seq}`,
    can: () => true,
    members: [
      { id: 'u-boss', name: '老板', active: true, owner: true, groups: ['garment', 'fabric'], roles: ['role-super-admin'] },
      { id: 'u-sales-1', name: '周宁', active: true, owner: false, groups: ['garment'], roles: ['role-sales'] },
      { id: 'u-sales-2', name: '陈明', active: true, owner: false, groups: ['garment'], roles: ['role-sales'] },
    ],
    authority: {
      orderReviewerIds: { garment: ['u-boss'], fabric: ['u-boss'] },
      businessReviewerIds: ['u-boss'],
    } as any,
    ...overrides,
  };
}

function emptyState(): MistState {
  return createMistState(makeCtx(), 'empty');
}

describe('Wave AC2 Backend Quotation/Merge Scope, L/C, Stock, Samples, BL, Delivery, Split, Archive & DoS Guards', () => {
  it('AC2-02 P1: scopedTargetViolation blocks order.merge when sourceOrderId is outside actor scope (closes existence oracle)', () => {
    const s = emptyState();
    s.customers.push(
      { id: 'c-1', code: 'C1', name: 'Mine', ownerId: 'u-sales-1', owner: '周宁' } as any,
      { id: 'c-2', code: 'C2', name: 'Other', ownerId: 'u-sales-2', owner: '陈明' } as any,
    );
    s.orders.push(
      { id: 'o-mine', code: 'SO-1', customerId: 'c-1', ownerId: 'u-sales-1', owner: '周宁', type: 'garment' } as any,
      { id: 'o-secret', code: 'SO-2', customerId: 'c-2', ownerId: 'u-sales-2', owner: '陈明', type: 'garment' } as any,
    );
    const scope: any = { userIds: ['u-sales-1'], restricted: true, rules: [], picks: [], exclusions: [] };
    const violation = scopedTargetViolation(s, scope, {
      type: 'order.merge',
      payload: { orderId: 'o-mine', sourceOrderId: 'o-secret', reason: 'probe' },
    } as any);
    expect(violation).toEqual({ path: 'orders', id: 'o-secret' });
  });

  it('AC2-03 P1: lcPresentationSourceProblem blocks re-presenting a shipment already honoured under a cancelled L/C', () => {
    const lc1: any = {
      id: 'lc-1', lcNo: 'LC-001', orderIds: ['o-1'], cancelled: true,
      presentations: [{ id: 'p-1', shipmentId: 'sh-1', result: 'honoured' }],
    };
    const lc2: any = { id: 'lc-2', lcNo: 'LC-002', orderIds: ['o-1'], cancelled: false, presentations: [] };
    const shipment: any = { id: 'sh-1', state: 'departed', lines: [{ orderId: 'o-1', lineId: 'l-1', quantity: 10 }] };
    const problem = lcPresentationSourceProblem(lc2, shipment, [lc1, lc2]);
    expect(problem?.code).toBe('CONFLICT');
    expect(problem?.message).toMatch(/已在其他信用证下交单/);
  });

  it('AC2-04 P1: fulfillment.stock.release releases only open warehouse balance (preserving sample loan custody & never releasing hold directly)', () => {
    const s = emptyState();
    s.fulfillment.stock.push({
      id: 'st-1', name: 'Coat', unit: '件', quantity: 10, available: 6, location: 'A1',
      reservations: [
        {
          id: 'res-1', orderId: 'o-1', lineId: 'l-1', purpose: '留货', quantity: 10, at: '2026-12-01T00:00:00Z', actor: '周宁',
          sampleLoanAllocations: [{ loanId: 'loan-1', quantity: 4, returned: 0 }],
        },
        {
          id: 'res-hold', orderId: 'o-1', lineId: 'l-1', purpose: '商业内样借出', quantity: 4, at: '2026-12-01T00:00:00Z', actor: '周宁',
          sampleLoan: { sampleId: 'smp-1', loanId: 'loan-1', unit: '件', sourceLocation: 'A1', returned: 0, owned: true },
        },
      ],
    } as any);
    expect(() => applyMistCommand(s, {
      type: 'fulfillment.stock.release',
      payload: { stockId: 'st-1', reservationId: 'res-hold', reason: '越权直接释放' },
    }, makeCtx())).toThrow(/商业借样占用只能按原借出归还释放/);
    const { state: next } = applyMistCommand(s, {
      type: 'fulfillment.stock.release',
      payload: { stockId: 'st-1', reservationId: 'res-1', reason: '只释放仓内余额' },
    }, makeCtx());
    const move = next.fulfillment.stockMovements.find(m => m.stockId === 'st-1' && m.kind === 'release');
    expect(move?.quantity).toBe(6);
  });

  it('AC2-05 P1: productionSampleRequirements keeps failing Red shipping sample set when Blue set passes', () => {
    const s = emptyState();
    s.orders.push({ id: 'o-1', code: 'SO-1', type: 'garment', governance: { status: 'approved', contract: { kind: 'external' } } } as any);
    s.orderLines.push({ id: 'l-1', orderId: 'o-1', name: 'Coat', style: 'S1', qty: 10, unit: '件' } as any);
    s.productions.push({ id: 'pr-1', orderId: 'o-1', lineId: 'l-1', code: 'PR-1' } as any);
    s.fulfillment.samples.push(
      { id: 'smp-red', code: 'SMP-R', role: 'shipping', shipmentId: 'sh-1', color: 'Red', form: '船样', size: 'S/M', quantity: 2, unit: '件', sizeQuantities: [{ size: 'S', quantity: 1 }], source: { kind: 'orderLine', orderId: 'o-1', lineId: 'l-1', productionId: 'pr-1' } } as any,
      { id: 'smp-blue', code: 'SMP-B', role: 'shipping', shipmentId: 'sh-1', color: 'Blue', form: '船样', size: 'S/M', quantity: 2, unit: '件', sizeQuantities: [{ size: 'S', quantity: 1 }], source: { kind: 'orderLine', orderId: 'o-1', lineId: 'l-1', productionId: 'pr-1' } } as any,
    );
    s.fulfillment.qcTasks.push(
      { id: 'qt-r', sampleId: 'smp-red', kind: 'sample', state: 'reported', reportIds: ['qr-r'], source: { kind: 'orderLine', productionId: 'pr-1' } } as any,
      { id: 'qt-b', sampleId: 'smp-blue', kind: 'sample', state: 'reported', reportIds: ['qr-b'], businessConfirmation: { result: 'approved' }, businessContinued: { reportId: 'qr-b' }, source: { kind: 'orderLine', productionId: 'pr-1' } } as any,
    );
    s.fulfillment.qcReports.push(
      { id: 'qr-r', taskId: 'qt-r', result: 'reject', scopeRevision: 1, report: 'R-BAD', opinion: '色差' } as any,
      { id: 'qr-b', taskId: 'qt-b', result: 'pass', scopeRevision: 1, report: 'R-OK', opinion: '合格' } as any,
    );
    const reqs = productionSampleRequirements(s, s.productions[0], 'shipping', 'sh-1');
    expect(reqs).toHaveLength(2);
    expect(reqs.some(r => r.sampleId === 'smp-red' && !r.ok && r.reason === 'QC未通过')).toBe(true);
    expect(reqs.some(r => r.sampleId === 'smp-blue' && r.ok)).toBe(true);
  });

  it('AC2-06 & AC2-07 P1: locks blNo/kind on released draft BL and rejects multi-L/C ambiguity on BC/SI/SA', () => {
    const s = emptyState();
    s.settings.companyProfile = { legalName: 'Test Co', englishName: 'Test Co Ltd', address: 'Shanghai' } as any;
    s.orders.push(
      { id: 'o-1', code: 'SO-1', type: 'garment', governance: { status: 'approved', contract: { kind: 'external', paymentMethod: 'LC' } } } as any,
      { id: 'o-2', code: 'SO-2', type: 'garment', governance: { status: 'approved', contract: { kind: 'external', paymentMethod: 'LC' } } } as any,
    );
    s.fulfillment.shipments.push({
      id: 'sh-1', code: 'SHP-1', state: 'preparing', mode: 'sea', customer: 'Nordic', consignee: 'Nordic',
      portOfLoading: 'Shanghai', portOfDischarge: 'Hamburg', incoterm: 'FOB',
      lines: [{ orderId: 'o-1', lineId: 'l-1', quantity: 5 }, { orderId: 'o-2', lineId: 'l-2', quantity: 5 }],
    } as any);
    (s as any).letterOfCredits = [
      { id: 'lc-1', lcNo: 'LC-1', orderIds: ['o-1'], cancelled: false, presentations: [] },
      { id: 'lc-2', lcNo: 'LC-2', orderIds: ['o-2'], cancelled: false, presentations: [] },
    ];
    expect(documentGenerationBlocker(s, s.fulfillment.shipments[0], 'BC')).toMatch(/多张有效信用证/);
    expect(documentGenerationBlocker(s, s.fulfillment.shipments[0], 'SI')).toMatch(/多张有效信用证/);

    // Released draft BL must reject tampering blNo or kind (telex -> seaway)
    s.fulfillment.documents.push({
      id: 'doc-bl', shipmentId: 'sh-1', orderId: '', type: 'BL', number: 'COSU777', version: 1, status: 'draft',
      bl: { blNo: 'COSU777', kind: 'telex', originals: 0, draftConfirmed: { at: '2026-12-27T00:00:00Z', actor: '后勤', evidence: 'ok' }, released: { at: '2026-12-27T01:00:00Z', actor: '后勤', evidence: 'telex' } },
    } as any);
    expect(() => applyMistCommand(s, {
      type: 'fulfillment.documents.bl',
      payload: { id: 'doc-bl', blNo: 'TAMPERED-999', kind: 'seaway', originals: 0 },
    }, makeCtx())).toThrow(/已放货提单不能修改/);
  });

  it('AC2-09, AC2-10, AC2-11, AC2-12 & AC2-13: internal delivery reject cancel guard, garment integer plan, split/merge handoff reset & invoiceDrafts, archived reopen & relationBusiness, JSONB caps & Credit Note words bound', () => {
    const contract: any = { kind: 'external', paymentMethod: 'TT', terms: 'T/T', incoterm: 'FOB', deliveryPlace: 'Shanghai', poNumber: 'PO-1', paymentNote: 'TT', depositPercent: 30, preShipmentPercent: 70, confirmationFileIds: [], confirmationEmailIds: [] };

    // AC2-09: internal delivery cannot cancel once receiver logged rejected > 0
    const sDel = emptyState();
    const intContract: any = { ...contract, kind: 'internal', receiverId: 'u-sales-2', receiver: '陈明' };
    const intLine: any = { id: 'l-int', orderId: 'o-int', name: 'Coat', style: 'S1', img: 'coat', qty: 10, unit: '件', price: 0, amount: 0, fulfillmentMode: 'full_package', cmtIncludedItems: [] };
    sDel.orders.push({
      id: 'o-int', code: 'SO-INT', customerId: '', customer: '', type: 'garment', season: 'AW26', currency: 'CNY', due: '2026-12-31', qty: 10, amount: 0, lines: 1, ownerId: 'u-sales-1', owner: '周宁',
      governance: { status: 'approved', effectiveVersion: 1, contract: intContract, rounds: [], approvedSnapshot: { orderId: 'o-int', code: 'SO-INT', type: 'garment', customerId: '', customer: '', season: 'AW26', currency: 'CNY', due: '2026-12-31', contract: intContract, lines: [{ id: 'l-int', name: 'Coat', style: 'S1', img: 'coat', qty: 10, unit: '件', price: 0, fulfillmentMode: 'full_package', cmtIncludedItems: [] }] } },
    } as any);
    sDel.orderLines.push(intLine);
    const delRow: any = {
      id: 'id-1', orderId: 'o-int', lineId: 'l-int', productionId: 'pr-1', quantity: 10, unit: '件', date: '2026-12-20',
      receiverId: 'u-sales-2', receiver: '陈明',
      checks: [{ id: 'chk-1', accepted: 0, rejected: 4, at: '2026-12-21T00:00:00Z', byId: 'u-sales-2', byName: '陈明', note: '次品' }],
      returns: [],
    };
    (sDel as any).internalDeliveries = [delRow];
    expect(() => applyInternalDeliveryCommand(sDel, {
      type: 'order.internal.cancel',
      payload: { id: 'id-1', expectedRevision: internalDeliveryRevision(delRow), reason: '想撤回' },
    }, makeCtx({ actorId: 'u-sales-1', actorName: '周宁' }))).toThrow(/拒收点收记录/);

    // AC2-10: shipping plan rejects fractional garment quantity
    const sPlan = emptyState();
    const line1: any = { id: 'l-1', orderId: 'o-g', name: 'Coat', style: 'S1', img: 'coat', qty: 100, unit: '件', price: 50, amount: 5000, fulfillmentMode: 'full_package', cmtIncludedItems: [] };
    const orderG: any = {
      id: 'o-g', code: 'SO-G-1', customerId: 'c-1', customer: 'Nordic', type: 'garment', season: 'AW26', currency: 'USD', due: '2026-12-31', qty: 100, amount: 5000, lines: 1,
      governance: { status: 'approved', effectiveVersion: 1, contract, rounds: [], approvedSnapshot: { orderId: 'o-g', code: 'SO-G-1', type: 'garment', customerId: 'c-1', customer: 'Nordic', season: 'AW26', currency: 'USD', due: '2026-12-31', contract, lines: [{ id: 'l-1', name: 'Coat', style: 'S1', img: 'coat', qty: 100, unit: '件', price: 50, fulfillmentMode: 'full_package', cmtIncludedItems: [] }] } },
    };
    sPlan.customers.push({ id: 'c-1', code: 'C1', name: 'Nordic' } as any);
    sPlan.orders.push(orderG);
    sPlan.orderLines.push(line1);
    expect(() => applyShippingPlanCommand(sPlan, {
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: '2026-12-30', lines: [{ orderId: 'o-g', lineId: 'l-1', quantity: 10.5 }] },
    }, makeCtx())).toThrow(/须为整数/);

    // AC2-11: split/merge blocks active invoiceDrafts and resets handoffAt + checklist on backToDraft
    const sSplit = emptyState();
    sSplit.customers.push({ id: 'c-1', code: 'C1', name: 'Nordic' } as any);
    sSplit.orders.push({
      id: 'o-s1', code: 'SO-S1', customerId: 'c-1', customer: 'Nordic', type: 'garment', season: 'AW26', currency: 'USD', due: '2026-12-31',
      handoffAt: '2026-12-20T00:00:00Z',
      checklist: [{ id: 'ck-1', label: '核对', done: true, note: 'ok' }],
      governance: { status: 'approved', effectiveVersion: 1, contract, rounds: [] },
    } as any);
    sSplit.orderLines.push(
      { id: 'ls-1', orderId: 'o-s1', name: 'Coat A', style: 'A', qty: 10, unit: '件', price: 20 } as any,
      { id: 'ls-2', orderId: 'o-s1', name: 'Coat B', style: 'B', qty: 10, unit: '件', price: 20 } as any,
    );
    sSplit.platform.invoiceDrafts.push({ id: 'id-1', orderId: 'o-s1', due: '2026-12-31', amount: 100, note: 'draft', state: 'Draft', createdAt: '2026-12-20T00:00:00Z' });
    expect(() => applyOrderSplitCommand(sSplit, { type: 'order.split', payload: { orderId: 'o-s1', lines: [{ lineId: 'ls-2' }], reason: '分单' } }, makeCtx())).toThrow(/发票草稿/);
    sSplit.platform.invoiceDrafts = [];
    applyOrderSplitCommand(sSplit, { type: 'order.split', payload: { orderId: 'o-s1', lines: [{ lineId: 'ls-2' }], reason: '分单' } }, makeCtx());
    const sourceAfterSplit = sSplit.orders.find(o => o.id === 'o-s1')!;
    expect(sourceAfterSplit.handoffAt).toBeNull();
    expect(sourceAfterSplit.checklist.every(c => !c.done)).toBe(true);

    // AC2-12: crm.opportunity.reopen rejects archived customer & relationBusiness catches real open devs/credits
    const sArch = emptyState();
    sArch.customers.push({ id: 'c-a', code: 'CA', name: 'ArchivedCo' } as any);
    sArch.market.relations.push({ id: 'rel-a', category: 'Customer', customerId: 'c-a', supplierId: '', name: 'ArchivedCo', status: 'archived', aliases: [], contacts: [], fileIds: [], note: '', createdAt: '', updatedAt: '' } as any);
    sArch.crm.opportunities.push({ id: 'opp-1', customerId: 'c-a', title: 'Deal', stage: 'lost', history: [], currency: 'USD', estimatedValue: '100', updatedAt: '' } as any);
    expect(() => applyCrmCommand(sArch, { type: 'crm.opportunity.reopen', payload: { id: 'opp-1', stage: 'quoting', note: '重开' } }, makeCtx())).toThrow(/客户已停用/);

    sArch.market.relations[0].status = 'active';
    sArch.devs.push({ id: 'dev-open', code: 'DEV-1', name: 'OpenDev', customerId: 'c-a', versionIds: ['v-1'] } as any);
    expect(relationBusiness(sArch, sArch.market.relations[0]).devs).toHaveLength(1);
    expect(() => applyMarketCommand(sArch, { type: 'market.relation.status', payload: { id: 'rel-a', status: 'archived' } }, makeCtx())).toThrow(/进行中开发案 1/);

    // AC2-13a: quotation feedback & shipping basis history cap
    sArch.market.quotations.push({
      id: 'q-cap', code: 'QT-1', customerId: 'c-a', status: 'Sent', currency: 'USD', total: '100', validUntil: '2026-12-31',
      deliveryTerms: 'FOB Shanghai', paymentTerms: 'T/T', lines: [], feedback: Array.from({ length: 200 }, (_, i) => ({ id: `fb-${i}` })),
    } as any);
    expect(() => applyMarketCommand(sArch, { type: 'market.quotation.feedback.add', payload: { quotationId: 'q-cap', expectedTarget: 'x', input: {} } } as any, makeCtx())).toThrow(/200 条/);

    const sBasis = emptyState();
    sBasis.orders.push({ id: 'o-b', code: 'SO-B', type: 'garment', governance: { status: 'approved', contract } } as any);
    sBasis.orderLines.push({ id: 'l-b', orderId: 'o-b', name: 'Coat', style: 'S1', qty: 10, unit: '件' } as any);
    sBasis.productions.push({ id: 'pr-b', orderId: 'o-b', lineId: 'l-b', code: 'PR-B' } as any);
    sBasis.fulfillment.shipments.push({ id: 'sh-b', code: 'SHP-B', state: 'preparing', lines: [{ orderId: 'o-b', lineId: 'l-b', productionId: 'pr-b', quantity: 10 }] } as any);
    sBasis.fulfillment.samples.push({
      id: 'smp-b', code: 'SMP-B', role: 'shipping', shipmentId: 'sh-b', quantity: 1, unit: '件', available: 1,
      shippingQuantityBasis: { id: 'b0', kind: 'independent' },
      shippingQuantityBasisHistory: Array.from({ length: 50 }, (_, i) => ({ id: `h-${i}` })),
      source: { kind: 'orderLine', orderId: 'o-b', lineId: 'l-b', productionId: 'pr-b' },
    } as any);
    const snap = shippingSampleSourceSnapshot(sBasis, sBasis.fulfillment.samples[0]);
    expect(() => confirmShippingSampleBasis(sBasis, {
      id: 'smp-b', kind: 'independent', evidence: '核对', independentSource: '独立样', fileIds: [], sourceSnapshot: snap,
    }, makeCtx())).toThrow(/50 条/);

    // AC2-13b: Credit Note HTML renders max-precision high-value currency amounts cleanly without literal "undefined"
    const cnHtml = renderCreditNoteHtml({
      code: 'CN-BIG', sourceVersion: 1, issueDate: '2026-12-28', currency: 'VND', amount: 999_999_999_999.99,
      sourceInvoiceCode: 'CI-1', orderCode: 'SO-1', claimCode: 'CLM-1', issuedBy: '财务',
      issuer: { legalName: 'Issuer Co', address: 'Shanghai' },
      customer: { name: 'Buyer Co', city: 'Hanoi', country: 'VN' },
      sourceLines: [{ kind: 'Allowance', amount: 999_999_999_999.99 }],
    } as any);
    expect(cnHtml).not.toContain('undefined');
    expect(cnHtml).toContain('SAY: VND NINE HUNDRED NINETY-NINE BILLION');
  });
});
