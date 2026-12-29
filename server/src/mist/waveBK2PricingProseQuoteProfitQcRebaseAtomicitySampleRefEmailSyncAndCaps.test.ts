import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyPlatformCommand } from '../shared/mistPlatform';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyProductionIntakeCommand } from '../shared/mistProductionIntake';
import { applyQcDispositionCommand } from '../shared/mistQcDisposition';
import { applyRiskCommand } from '../shared/mistRisk';
import { applyLetterOfCreditCommand } from '../shared/mistLetterOfCredit';
import { applySourcingCommand } from '../shared/mistSourcing';
import { applySampleRequestCommand } from '../shared/mistSampleRequests';
import { applyDevelopmentReferenceCommand } from '../shared/mistDevelopmentSampleReferences';
import { applyEmailCommand, applyMailObservation } from '../shared/mistEmail';
import { applyOrderGovernanceCommand } from '../shared/mistOrderGovernance';
import { applyFulfillmentCommand } from '../shared/mistFulfillment';
import { maskCommandOutputText, projectState } from './access';
import { erpReadKeys, qcReportReadKeys } from './repository';
import type { TokenPayload } from '../auth/tokenService';

const NOW = '2026-12-30T10:00:00.000Z';
const COMPANY_A = '99999999-9999-4999-8999-999999999996';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bk2-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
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
    members: [
      { id: 'u-1', name: '测试员', active: true, groups: ['garment', 'fabric'] } as any,
      { id: 'u-2', name: '审批人', active: true, groups: ['garment', 'fabric'] } as any,
    ],
    ...overrides,
  };
}

function makeActor(id: string, permissions: string[]): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    companyId: COMPANY_A,
    roles: ['member'],
    departmentIds: [],
    permissions: permissions as any,
  } as TokenPayload;
}

describe('Wave BK2: pricing prose redaction, quote profit fields, QC/finance rebase keys, atomicity, email sync & terminal-exempt caps', () => {
  it('BK2-01: redacts strategy/deviation prose in pricing events, notifications, approval details & command text when lacking profit or fabric-cost scope', () => {
    const s = makeState();
    s.events.unshift(
      { id: 'ev-p1', entityType: 'pricing', entityId: 'pt-1', actor: '管理员', at: NOW, text: '定价试算 QT-1 成本加成 12% 低于标准 20%（V1）；理由：战略客户特批底价', fileIds: [] },
      { id: 'ev-p2', entityType: 'pricing', entityId: 'mf-1', actor: '管理员', at: NOW, text: '设置成衣最低毛利率 V2：15%，2027-01-01 起生效；原因：Q1 清库冲量策略', fileIds: [] },
    );
    s.notifications = [
      { id: 'n-p1', title: '定价试算偏离；理由：核心客户返点秘密', detail: '调整标准；原因：内部保底利润调整', at: NOW, target: { view: 'pricing', id: 'pt-1' }, read: false, category: 'general', recipientIds: ['u-no-profit'] } as any,
    ];
    const q = s.market.quotations[0];
    q.approval = {
      id: 'qa-1',
      requesterId: 'u-1',
      reviewerId: 'u-2',
      reviewerIds: ['u-2'],
      status: 'pending',
      submittedAt: NOW,
      fileIds: [],
      details: [{ label: '定价试算 · 行1', value: '净成本 5.00 USD；成本加成 10%；依据：内部测算；续段原料单价 42 元/kg；偏离理由：大客户独家让利方案；二段特批细节' }],
    } as any;

    const noProfitActor = makeActor('u-no-profit', ['orders:read', 'quotations:read', 'pricing:read', 'sensitive:cost']);
    const { state: proj1 } = projectState(s, noProfitActor, () => makeState());
    const ev1 = proj1.events.find(e => e.id === 'ev-p1')!;
    const ev2 = proj1.events.find(e => e.id === 'ev-p2')!;
    expect(ev1.text).not.toContain('战略客户特批底价');
    expect(ev2.text).not.toContain('Q1 清库冲量策略');
    const n1 = proj1.notifications?.find(n => n.id === 'n-p1');
    expect(n1?.title).not.toContain('核心客户返点秘密');
    expect(n1?.detail).not.toContain('内部保底利润调整');

    const noCostActor = makeActor('u-no-cost', ['orders:read', 'quotations:read', 'pricing:read', 'sensitive:profit']);
    const { state: proj2 } = projectState(s, noCostActor, () => makeState());
    expect(proj2.events.find(e => e.id === 'ev-p1')!.text).not.toContain('战略客户特批底价');
    const pq = proj2.market.quotations.find(x => x.id === q.id)!;
    // BK-B2: semicolon-separated continuations inside 依据/偏离理由 are also swallowed
    expect(pq.approval?.details[0].value).not.toContain('大客户独家让利方案');
    expect(pq.approval?.details[0].value).not.toContain('续段原料单价');
    expect(pq.approval?.details[0].value).not.toContain('二段特批细节');
    expect(pq.approval?.details[0].value).toContain('偏离理由：已隐藏');

    const maskedCmd = maskCommandOutputText(noProfitActor, 'platform.pricing.save', '定价试算 QT-1 低于标准；理由：特批保底毛利');
    expect(maskedCmd).not.toContain('特批保底毛利');
    // BK-B1: unknown commandType preserves non-pricing prose containing ；原因：
    const nonPricingText = '条目标记不再转：客户取消；原因：款号停产';
    expect(maskCommandOutputText(noProfitActor, undefined, nonPricingText)).toContain('款号停产');
    expect(maskCommandOutputText(noCostActor, undefined, nonPricingText)).toContain('款号停产');
    expect(maskCommandOutputText(noProfitActor, undefined, '定价试算低于标准；理由：特批让利')).not.toContain('特批让利');
  });

  it('BK2-02: redacts profit/margin prose across quotation note, evidences, skipped.reason & feedback.input fields without sensitive:profit', () => {
    const s = makeState();
    const q = s.market.quotations[0];
    q.note = '本次毛利率 28% 谈判底线';
    q.deliveryEvidence = '客户要求利润率 12% 内回复';
    q.responseEvidence = '接受但要求成本加成 15%';
    q.lines[0].skipped = { reason: '低于底线毛利率 18% 放弃', at: NOW, by: '测试员', byId: 'u-1' };
    q.feedback = [{
      id: 'fb-bk2-1',
      quotationId: q.id,
      createdAt: NOW,
      actorId: 'u-1',
      actor: '测试员',
      files: [],
      input: {
        evidence: '客户嫌毛利率 25% 偏高',
        reasonDetail: '目标利润率 10%',
        requestedTerms: '成本加成 8%',
        correctionReason: '更正毛利 14%',
        nextAction: '按底线毛利率 16% 复报',
        lines: [{ lineId: q.lines[0].id, conditions: '净成本加成 11%' }],
        fileIds: [],
      },
      target: { lines: [structuredClone(q.lines[0])] },
    } as any];

    // BK-B3: costingSnapshots input.basis / conversion.basis & historyEvidence.source.{deliveryEvidence, responseEvidence, costing.basis}
    q.costingSnapshots = [{
      id: 'cs-bk-b3',
      quotationId: q.id,
      lineId: q.lines[0].id,
      modelVersion: '1',
      createdAt: NOW,
      actorId: 'u-1',
      actor: '测试员',
      appliedPrice: false,
      input: { mode: 'breakdown', basis: '按毛利率 21% 核定', strategyBasis: '利润 19%', conversion: { basis: '汇率按毛利率 22% 折算' }, fileIds: [] },
      result: { approvalCost: '10.00', proposedPrice: '15.00', marginPercent: '33.33' },
      target: { line: structuredClone(q.lines[0]) },
      historyEvidence: {
        version: 'v1',
        reason: '参考历史毛利率 24%',
        source: {
          quotationId: q.id,
          lineId: q.lines[0].id,
          deliveryEvidence: '历史发盘毛利率 27%',
          responseEvidence: '历史回盘利润率 13%',
          costing: { basis: '历史成本加成 17%', strategyBasis: '历史策略毛利 26%' },
          line: structuredClone(q.lines[0]),
        },
      },
      supplier: null,
      files: [],
    } as any];

    const noProfitActor = makeActor('u-no-profit', ['orders:read', 'quotations:read', 'sensitive:cost']);
    const { state: proj } = projectState(s, noProfitActor, () => makeState());
    const pq = proj.market.quotations.find(x => x.id === q.id)!;
    expect(pq.note).not.toContain('28%');
    expect(pq.deliveryEvidence).not.toContain('12%');
    expect(pq.responseEvidence).not.toContain('15%');
    expect(pq.lines[0].skipped?.reason).not.toContain('18%');
    const fbIn = (pq.feedback![0] as any).input;
    expect(fbIn.evidence).not.toContain('25%');
    expect(fbIn.reasonDetail).not.toContain('10%');
    expect(fbIn.requestedTerms).not.toContain('8%');
    expect(fbIn.correctionReason).not.toContain('14%');
    expect(fbIn.nextAction).not.toContain('16%');
    expect(fbIn.lines[0].conditions).not.toContain('11%');
    const cs = (pq.costingSnapshots![0] as any);
    expect(cs.input.basis).not.toContain('21%');
    expect(cs.input.conversion.basis).not.toContain('22%');
    expect(cs.historyEvidence.source.deliveryEvidence).not.toContain('27%');
    expect(cs.historyEvidence.source.responseEvidence).not.toContain('13%');
    expect(cs.historyEvidence.source.costing.basis).not.toContain('17%');
  });

  it('BK2-03 & BK2-04: erpReadKeys covers QC quarantine/sample.shipment/fileIds, payable.payment.plan bills, finance.account.close & allocation.reverse', () => {
    const s = makeState();
    const sample = s.fulfillment.samples[0];
    (sample as any).shipmentId = 'shp-bk2-1';
    const qcTask = {
      id: 'qc-bk2-1',
      code: 'QC-BK2-01',
      kind: 'quarantine',
      sampleId: sample.id,
      source: { kind: 'sample', sampleId: sample.id },
      quarantine: { returnId: 'sm-ret-1', stockId: 'stk-q-1' },
      reportIds: [],
    } as any;
    s.fulfillment.qcTasks.push(qcTask);

    const qcKeys = qcReportReadKeys(s, { type: 'fulfillment.qc.report', payload: { id: 'qc-bk2-1', fileIds: ['f-qc-1'] } } as any);
    const keyStrings = qcKeys.map(k => k.join('/'));
    expect(keyStrings).toContain('k:fulfillment/k:stockMovements/i:sm-ret-1');
    expect(keyStrings).toContain('k:fulfillment/k:stock/i:stk-q-1');
    expect(keyStrings).toContain('k:fulfillment/k:shipments/i:shp-bk2-1');
    expect(keyStrings).toContain('k:files/i:f-qc-1');

    // BK2-04a: payable.payment.plan includes allocated bills
    s.payables.payments.push({ id: 'sp-bk2', supplierId: s.market.suppliers[0].id } as any);
    s.payables.bills.push({ id: 'pb-bk2', lines: [{ purchaseId: 'po-bk2', settlementId: 'ps-bk2' }] } as any);
    s.payables.allocations.push({ id: 'pa-bk2', supplierPaymentId: 'sp-bk2', billId: 'pb-bk2', amount: 100 } as any);
    const planKeys = erpReadKeys(s, { type: 'payable.payment.plan', payload: { supplierPaymentId: 'sp-bk2', planId: 'pl-bk2' } } as any).map(k => k.join('/'));
    expect(planKeys).toContain('k:payables/k:bills/i:pb-bk2');
    expect(planKeys).toContain('k:payables/k:settlements/i:ps-bk2');

    // BK2-04b: finance.account.close includes periodCloses, receipts, payments, fxRecords
    const closeKeys = erpReadKeys(s, { type: 'finance.account.close', payload: { id: 'ba-1' } } as any).map(k => k.join('/'));
    expect(closeKeys).toContain('k:periodCloses');
    expect(closeKeys).toContain('k:receipts');
    expect(closeKeys).toContain('k:payments');
    expect(closeKeys).toContain('k:fxRecords');

    // BK2-04c: finance.allocation.reverse includes periodCloses & receipt bank account keys
    s.receipts.push({ id: 'rc-bk2', accountId: 'ba-bk2', amount: 100, currency: 'USD', date: '2026-12-20' } as any);
    s.allocations.push({ id: 'al-bk2', receiptId: 'rc-bk2', invoiceId: s.invoices[0]?.id || 'inv-1', amount: 100 } as any);
    const revKeys = erpReadKeys(s, { type: 'finance.allocation.reverse', payload: { allocationId: 'al-bk2' } } as any).map(k => k.join('/'));
    expect(revKeys).toContain('k:periodCloses');
    expect(revKeys).toContain('k:bankAccounts/i:ba-bk2');
  });

  it('BK2-05: platform.pricing.apply, platform.claim.submit, platform.claim.decide & platform.claim.execute leave zero partial mutations on validation failure', () => {
    const s = makeState();
    const ctx = makeCtx({ authority: { claimReviewerId: 'u-2', claimReviewerIds: ['u-2'] } as any });

    // 1. platform.pricing.apply with empty note must NOT mutate quotation line or trial.appliedAt
    const q = s.market.quotations[0];
    q.status = 'Draft';
    q.approval = null;
    q.convertedOrderId = null;
    const origPrice = q.lines[0].price;
    const trial = { id: 'pt-atom-1', quotationId: q.id, lineId: q.lines[0].id, currency: q.currency, unit: q.lines[0].unit, finalUnitPrice: 88.88, netUsdCost: 50, createdAt: NOW } as any;
    s.platform.pricing.push(trial);
    expect(() => applyPlatformCommand(s, { type: 'platform.pricing.apply', payload: { id: trial.id, note: '   ' } } as any, ctx)).toThrow();
    expect(q.lines[0].price).toBe(origPrice);
    expect(trial.appliedAt).toBeUndefined();

    // 2. platform.claim.submit with missing fileId must NOT clear prior reviewDecision or flip state
    const inv = s.invoices.find(i => !i.voidedAt)!;
    inv.financeStatus = 'confirmed';
    const claim = {
      id: 'clm-atom-1',
      code: 'CLM-2026-901',
      orderId: inv.orderId,
      invoiceId: inv.id,
      problem: '色差',
      fileIds: ['missing-file-id'],
      state: 'Processing',
      createdAt: NOW,
      dispositions: [{
        id: 'disp-atom-1',
        kind: 'Allowance',
        amount: 10,
        quantity: 1,
        unit: '件',
        returnDisposition: 'None',
        basis: '协议',
        fileIds: [],
        state: 'rejected',
        reviewDecision: 'rejected',
        decisionNote: '旧意见',
      }],
    } as any;
    s.platform.claims.push(claim);
    expect(() => applyPlatformCommand(s, { type: 'platform.claim.submit', payload: { id: 'disp-atom-1' } } as any, ctx)).toThrow();
    expect(claim.dispositions[0].state).toBe('rejected');
    expect(claim.dispositions[0].reviewDecision).toBe('rejected');

    // 3. platform.claim.decide with empty note must NOT mutate row.state
    claim.dispositions[0].state = 'pending';
    claim.dispositions[0].requesterId = 'u-1';
    claim.dispositions[0].reviewerId = 'u-2';
    claim.dispositions[0].snapshot = JSON.stringify({ case: claim.code, claimId: claim.id, orderId: inv.orderId, invoiceId: inv.id, kind: 'Allowance', amount: 10, currency: inv.currency, quantity: 1, unit: '件', destination: 'None', basis: '协议', attachments: [] });
    const reviewerCtx = makeCtx({ actorId: 'u-2', actorName: '审批人', authority: { claimReviewerId: 'u-2', claimReviewerIds: ['u-2'] } as any });
    expect(() => applyPlatformCommand(s, { type: 'platform.claim.decide', payload: { id: 'disp-atom-1', decision: 'approved', note: '' } } as any, reviewerCtx)).toThrow();
    expect(claim.dispositions[0].state).toBe('pending');

    // 4. platform.claim.execute with invoice credit cap overflow must NOT push claimGoods or flip state to Executed
    claim.fileIds = [];
    claim.dispositions[0].state = 'Draft';
    delete claim.dispositions[0].reviewDecision;
    claim.dispositions[0].amount = inv.amount + 9999;
    applyPlatformCommand(s, { type: 'platform.claim.submit', payload: { id: 'disp-atom-1' } } as any, ctx);
    applyPlatformCommand(s, { type: 'platform.claim.decide', payload: { id: 'disp-atom-1', decision: 'approved', note: '同意测试' } } as any, reviewerCtx);
    expect(() => applyPlatformCommand(s, { type: 'platform.claim.execute', payload: { id: 'disp-atom-1' } } as any, ctx)).toThrow(/超出/);
    expect(claim.dispositions[0].state).toBe('approved');
  });

  it('BK2-06: validate-before-mutate atomicity across quotation.decide, risk.transition/plan, lc.amend, rfq.cancel, sample.request.cancel, production.update & settings.update', () => {
    const s = makeState();
    const ctx = makeCtx({ actorId: 'u-2', actorName: '审批人', authority: { businessReviewerId: 'u-2', businessReviewerIds: ['u-2'], risk: { all: true } } as any });

    // market.quotation.decide with empty note
    const q = s.market.quotations[0];
    q.approval = { id: 'qa-atom', requesterId: 'u-1', reviewerId: 'u-2', reviewerIds: ['u-2'], status: 'pending', submittedAt: NOW, fileIds: [], details: [] } as any;
    expect(() => applyMarketCommand(s, { type: 'market.quotation.decide', payload: { id: q.id, decision: 'rejected', note: '' } } as any, ctx)).toThrow(/审批意见/);
    expect(q.approval?.status).toBe('pending');

    // platform.risk.transition & risk.plan with empty resolution / bad planDue
    const risk = { id: 'rk-atom', code: 'RSK-1', title: '交期风险', level: 'info', state: 'Acknowledged', orderId: s.orders[0].id, ownerId: 'u-2', owner: '审批人', basis: '事实', plan: '', createdAt: NOW, updatedAt: NOW } as any;
    s.platform.risks.push(risk);
    expect(() => applyRiskCommand(s, s.platform.risks, { type: 'platform.risk.transition', payload: { id: 'rk-atom', state: 'Resolved', resolution: '' } } as any, ctx)).toThrow(/关闭依据/);
    expect(risk.state).toBe('Acknowledged');
    expect(() => applyRiskCommand(s, s.platform.risks, { type: 'platform.risk.plan', payload: { id: 'rk-atom', plan: '加急', planDue: 'not-a-date' } } as any, ctx)).toThrow(/计划完成日/);
    expect(risk.plan).toBe('');
    expect(risk.state).toBe('Acknowledged');

    // lc.amend with overly long note must NOT apply Object.assign(lc, next)
    const lc = { id: 'lc-atom', lcNo: 'LC-001', customerId: s.customers[0].id, orderIds: [s.orders[0].id], currency: 'USD', amount: 1000, tolerancePct: 0, issueDate: '2026-12-01', latestShipmentDate: '2026-12-25', expiryDate: '2027-01-20', presentationDays: 15, partialShipment: true, transhipment: true, documentsRequired: 'CI', amendments: [], presentations: [] } as any;
    (s as any).letterOfCredits = [lc];
    expect(() => applyLetterOfCreditCommand(s, { type: 'lc.amend', payload: { id: 'lc-atom', date: '2026-12-20', changes: { amount: 1200 }, note: 'x'.repeat(2005) } } as any, ctx)).toThrow();
    expect(lc.amount).toBe(1000);

    // rfq.cancel & sample.request.cancel with empty reason
    const rfq = { id: 'rfq-atom', code: 'RFQ-1', state: 'open', orderId: s.orders[0].id, lineId: s.orderLines[0].id, quotes: [] } as any;
    (s as any).rfqs = [rfq];
    expect(() => applySourcingCommand(s, { type: 'rfq.cancel', payload: { id: 'rfq-atom', reason: '' } } as any, ctx)).toThrow();
    expect(rfq.state).toBe('open');

    const sr = { id: 'sr-atom', code: 'SR-1', customerId: s.customers[0].id, customer: s.customers[0].name, state: 'open', shipments: [] } as any;
    (s as any).sampleRequests = [sr];
    expect(() => applySampleRequestCommand(s, { type: 'sample.request.cancel', payload: { id: 'sr-atom', reason: '' } } as any, ctx)).toThrow();
    expect(sr.state).toBe('open');

    // production.update with startDate > due must NOT mutate job.pct or job.due
    const prod = s.productions[0];
    const origPct = prod.pct, origDue = prod.due;
    expect(() => applyMistCommand(s, { type: 'production.update', payload: { id: prod.id, pct: 55, due: '2026-12-20', startDate: '2026-12-25' } } as any, ctx)).toThrow(/不得晚于/);
    expect(prod.pct).toBe(origPct);
    expect(prod.due).toBe(origDue);

    // settings.update with invalid onboarding must NOT mutate companyProfile
    const prevProfile = structuredClone(s.settings.companyProfile);
    expect(() => applyMistCommand(s, { type: 'settings.update', payload: { companyProfile: { legalName: '临时改名公司' }, onboarding: { unknownKey: true } } } as any, ctx)).toThrow(/未知字段/);
    expect(s.settings.companyProfile).toEqual(prevProfile);

    // intake.decide & qc.concession.decide empty note atomicity
    const fact = { productionId: prod.id, intakes: [{ id: 'in-1', status: 'pending', requesterId: 'u-1', reviewerIds: ['u-2'], scope: { orderId: prod.orderId, lineId: prod.lineId, factory: prod.factory, quantity: prod.qty } }] } as any;
    s.fulfillment.productionFacts.push(fact);
    expect(() => applyProductionIntakeCommand(s, { type: 'fulfillment.production.intake.decide', payload: { id: 'in-1', decision: 'rejected', note: '' } } as any, ctx)).toThrow();
    expect(fact.intakes[0].status).toBe('pending');

    const qt = { id: 'qt-disp', code: 'QC-D1', kind: 'production', state: 'blocked', factory: '厂A', due: '2026-12-30', source: { kind: 'orderLine', orderId: prod.orderId, lineId: prod.lineId, productionId: prod.id }, reportIds: ['r-d1'], dispositions: [{ id: 'cd-1', kind: 'concession', status: 'pending', reportId: 'r-d1', requesterId: 'u-1', reviewerIds: ['u-2'] }] } as any;
    s.fulfillment.qcTasks.push(qt);
    s.fulfillment.qcReports.push({ id: 'r-d1', result: 'reject' } as any);
    expect(() => applyQcDispositionCommand(s, { type: 'fulfillment.qc.concession.decide', payload: { id: 'cd-1', decision: 'rejected', note: '' } } as any, ctx)).toThrow();
    expect(qt.dispositions[0].status).toBe('pending');
  });

  it('BK2-07: development.reference.dispatch pre-checks 500 expenses cap before lending samples (zero partial stock mutation)', () => {
    const s = makeState();
    const dev = s.devs[0];
    const ver = s.versions.find(v => v.devId === dev.id)!;
    const sup = s.market.suppliers.find(x => x.status === 'active')!;
    ver.task = true;
    ver.minor = false;
    ver.factoryId = sup.id;
    ver.factory = sup.name;
    const sample = s.fulfillment.samples[0];
    sample.available = 10;
    sample.positions = [{ location: 'A1', available: 10 }];
    dev.billing = { makingFees: [], expenses: Array.from({ length: 500 }, (_, i) => ({ id: `exp-${i}`, amount: 1, currency: 'CNY', description: '费', date: '2026-12-01', at: NOW, actor: '测试员' } as any)) };
    const ctx = makeCtx();
    const addRes = applyDevelopmentReferenceCommand(s, { type: 'development.reference.add', payload: { devId: dev.id, sampleId: sample.id, purpose: '比色', fileIds: [] } } as any, ctx);
    const beforeAvail = sample.available;
    const beforeMoves = s.fulfillment.sampleMovements.length;
    expect(() => applyDevelopmentReferenceCommand(s, {
      type: 'development.reference.dispatch',
      payload: {
        devId: dev.id,
        taskVersionId: ver.id,
        items: [{ referenceId: addRes.referenceId, quantity: 1, sourceLocation: 'A1' }],
        sentAt: '2026-12-30',
        delivery: { kind: 'handover', recipient: '张三', address: '厂区', carrier: '', trackingNo: '', evidence: '签收单' },
        postage: { amount: 25, currency: 'CNY', zeroReason: '' },
        note: '测试',
      },
    } as any, ctx)).toThrow(/杂费记录已达上限/);
    expect(sample.available).toBe(beforeAvail);
    expect(s.fulfillment.sampleMovements.length).toBe(beforeMoves);
  });

  it('BK2-08: email.server.state / applyMailObservation return 400 on malformed observation, and email.server.sync rolls back atomically on mid-sync error', () => {
    const s = makeState();
    const ctx = makeCtx();
    const acc = { id: 'acc-bk2', address: 'sales@demo.local', displayName: '销售邮箱', kind: 'personal', ownerId: 'u-1', ownerName: '测试员', memberIds: [], memberNames: [], aliases: [], signature: '', transport: { imapHost: 'imap.demo.local', imapPort: 993, imapSecure: true, smtpHost: 'smtp.demo.local', smtpPort: 465, smtpSecure: true, username: 'sales@demo.local' }, connection: 'connected', credentialSet: true, lastError: null, lastSyncAt: null, failedFolders: [], folders: [], syncStartedAt: null, sourceGeneration: 1, example: false } as any;
    s.email.accounts.push(acc);

    expect(() => applyEmailCommand(s, { type: 'email.server.state', payload: { accountId: acc.id, source: 1, observation: null as any } } as any, ctx)).toThrow(/格式无效/);
    expect(() => applyMailObservation(s, acc.id, { id: 'm1', expected: null as any } as any, ctx)).toThrow(/格式无效/);

    // Atomic rollback on mid-sync failure (1st message valid, 2nd message invalid folder)
    const beforeMsgs = s.email.messages.length;
    expect(() => applyEmailCommand(s, {
      type: 'email.server.sync',
      payload: {
        accountId: acc.id,
        source: 1,
        at: NOW,
        folders: [{ remote: 'INBOX', folder: 'inbox', uidValidity: 1, lastUid: 2, lastSyncAt: NOW }],
        messages: [
          { folder: 'inbox', remote: { folder: 'INBOX', uid: 1, uidValidity: 1 }, subject: '合法邮件', body: '正文', from: { name: 'A', address: 'a@demo.local' }, to: [{ name: 'S', address: 'sales@demo.local' }], cc: [], at: NOW, attachments: [], read: false, starred: false },
          { folder: 'invalid_folder' as any, remote: { folder: 'INBOX', uid: 2, uidValidity: 1 }, subject: '坏邮件', body: '', from: { name: 'A', address: 'a@demo.local' }, to: [], cc: [], at: NOW, attachments: [], read: false, starred: false },
        ],
        files: [],
      },
    } as any, ctx)).toThrow(/邮件文件夹无效/);
    expect(s.email.messages.length).toBe(beforeMsgs);
    expect(acc.folders.length).toBe(0);
  });

  it('BK2-09: JSONB caps block growth at limit while strictly exempting terminal/unfreeze/block/full-clearing paths', () => {
    const s = makeState();
    const supAuth = { userIds: ['u-2'], version: 1 };
    const ctx = makeCtx({ actorId: 'u-1', actorName: '测试员', authority: { risk: { all: true }, riskReviewerIds: ['u-2'], orderReviewerIds: { garment: ['u-2'], fabric: ['u-2'] }, supplier: { 'supplierCommitment.approvers.purchase.garment': supAuth, 'supplierCommitment.approvers.processing.garment': supAuth, 'supplierCommitment.approvers.purchase.fabric': supAuth, 'supplierCommitment.approvers.processing.fabric': supAuth } } as any });

    // 1. risk.escalate caps normal actions at 200 but EXEMPTS close & waive
    const riskOrder = s.orders[0];
    riskOrder.ownerId = 'u-1';
    const risk = { id: 'rk-cap', code: 'RSK-CAP', title: '高风险', level: 'critical', state: 'InProgress', orderId: riskOrder.id, ownerId: 'u-1', owner: '测试员', basis: '事实', plan: '方案', escalations: Array.from({ length: 200 }, (_, i) => ({ id: `e-${i}`, decision: 'rejected' })), createdAt: NOW, updatedAt: NOW } as any;
    s.platform.risks.push(risk);
    expect(() => applyRiskCommand(s, s.platform.risks, { type: 'platform.risk.escalate', payload: { id: 'rk-cap', action: 'release', reason: '申请放行' } } as any, ctx)).toThrow(/已达上限/);
    expect(() => applyRiskCommand(s, s.platform.risks, { type: 'platform.risk.escalate', payload: { id: 'rk-cap', action: 'close', reason: '核实关闭' } } as any, ctx)).not.toThrow();

    // 2. market.supplier.status caps paused/active at 500 but EXEMPTS blocked
    const sup = s.market.suppliers[0];
    sup.status = 'active';
    sup.statusHistory = Array.from({ length: 500 }, () => ({ status: 'paused', reason: '历史', effectiveDate: '2026-01-01', at: NOW, actor: '管理员' })) as any;
    expect(() => applyMarketCommand(s, { type: 'market.supplier.status', payload: { id: sup.id, status: 'paused', reason: '暂停测试' } } as any, ctx)).toThrow(/已达上限/);
    expect(() => applyMarketCommand(s, { type: 'market.supplier.status', payload: { id: sup.id, status: 'blocked', reason: '正式停用' } } as any, ctx)).not.toThrow();

    // 3. market.relation.hold caps freeze at 500 but EXEMPTS unfreeze (frozen: false)
    const rel = s.market.relations[0];
    rel.hold = null;
    rel.holdHistory = Array.from({ length: 500 }, () => ({ action: 'freeze', reason: '历史', at: NOW, actor: '管理员' })) as any;
    expect(() => applyMarketCommand(s, { type: 'market.relation.hold', payload: { id: rel.id, frozen: true, reason: '再次冻结' } } as any, ctx)).toThrow(/已达上限/);
    rel.hold = { reason: '已冻结', at: NOW, actor: '管理员' };
    expect(() => applyMarketCommand(s, { type: 'market.relation.hold', payload: { id: rel.id, frozen: false, reason: '合规解冻' } } as any, ctx)).not.toThrow();

    // 4. platform.credit.apply caps partial at 50000 but EXEMPTS both credit full-clearing AND invoice full-clearing (BK-B4)
    const inv = s.invoices.find(i => !i.voidedAt)!;
    inv.financeStatus = 'confirmed';
    inv.amount = 1000;
    inv.open = 1000;
    s.allocations = [];
    const credit = { id: 'cn-cap', code: 'CN-CAP', claimId: 'clm-cap', customerId: s.orders.find(o => o.id === inv.orderId)!.customerId, currency: inv.currency, amount: 100, sourceInvoiceId: inv.id, createdAt: NOW } as any;
    s.platform.credits.push(credit);
    s.platform.creditApplications = Array.from({ length: 50000 }, (_, i) => ({ id: `ca-${i}`, creditId: 'other-cn', invoiceId: 'other-inv', amount: 1, at: NOW, actor: '财务' })) as any;
    expect(() => applyPlatformCommand(s, { type: 'platform.credit.apply', payload: { creditId: 'cn-cap', invoiceId: inv.id, amount: 40 } } as any, ctx)).toThrow(/已达上限/);
    expect(() => applyPlatformCommand(s, { type: 'platform.credit.apply', payload: { creditId: 'cn-cap', invoiceId: inv.id, amount: 100 } } as any, ctx)).not.toThrow();
    // BK-B4: large credit (500) fully clearing smaller invoice (200) is also exempt
    const smallInv = { ...structuredClone(inv), id: 'inv-small-cap', code: 'INV-SMALL-CAP', amount: 200, open: 200 };
    s.invoices.push(smallInv);
    const bigCredit = { ...structuredClone(credit), id: 'cn-big-cap', code: 'CN-BIG-CAP', amount: 500, sourceInvoiceId: smallInv.id };
    s.platform.credits.push(bigCredit);
    expect(() => applyPlatformCommand(s, { type: 'platform.credit.apply', payload: { creditId: 'cn-big-cap', invoiceId: smallInv.id, amount: 200 } } as any, ctx)).not.toThrow();

    // 5a. procurement.amendments cap (200) on existing approved purchase
    const pur = s.fulfillment.purchases.find(p => p.state === 'approved')!;
    const activeSup = s.market.suppliers.find(x => x.status === 'active')!;
    pur.supplierId = activeSup.id;
    pur.amendments = Array.from({ length: 200 }, (_, i) => ({ id: `am-${i}`, state: 'rejected' })) as any;
    expect(() => applyFulfillmentCommand(s, { type: 'fulfillment.procurement.amend', payload: { id: pur.id, quantity: pur.quantity + 1, price: pur.price, due: pur.due, reason: '加量', evidence: '邮件', fileIds: [] } } as any, ctx)).toThrow(/合同变更记录已达上限/);

    // 5b. order.governance.submit rounds cap (200) & overShips cap (50)
    const ord = s.orders.find(o => o.customerId && s.customers.some(c => c.id === o.customerId)) as any;
    s.internalFabricAllocations = [];
    const fileId = s.files[0]?.id || 'f-bk2-1';
    if (!s.files.some(f => f.id === fileId)) s.files.push({ id: fileId, name: 'po.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'po', createdAt: NOW } as any);
    const validContract = { kind: 'external', poNumber: 'PO-1', paymentMethod: 'TT', depositPercent: 30, preShipmentPercent: 100, paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: 'SH', overPercent: 5, shortPercent: 5, confirmationFileIds: [fileId] };
    ord.governance = {
      status: 'approved',
      effectiveVersion: 1,
      rounds: Array.from({ length: 200 }, (_, i) => ({ id: `r-${i}`, kind: 'initial', status: 'approved' })),
      contract: validContract,
      changeDraft: { status: 'draft', reason: '测试', contract: validContract, orderPatch: { season: ord.season, currency: ord.currency, due: ord.due }, lines: s.orderLines.filter(l => l.orderId === ord.id) },
    };
    expect(() => applyOrderGovernanceCommand(s, { type: 'order.governance.submit', payload: { orderId: ord.id } } as any, ctx)).toThrow(/审批轮次已达上限/);

    const line = s.orderLines.find(l => l.orderId === ord.id) as any;
    line.overShips = Array.from({ length: 50 }, (_, i) => ({ id: `os-${i}`, status: 'rejected' }));
    expect(() => applyOrderGovernanceCommand(s, { type: 'order.governance.requestOverShip', payload: { orderId: ord.id, lineId: line.id, quantity: line.qty * 2, reason: '超量' } } as any, ctx)).toThrow(/超量出运申请已达上限/);
  });
});
