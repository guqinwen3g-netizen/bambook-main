import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { projectState } from './access';
import { restrictedSensitiveFiles } from './filePrivacy';
import { relationBusiness } from '../shared/mistRelationBusiness';
import { accountHandoverBlockers } from '../shared/mistHandover';
import { fabricStageBalance } from '../shared/mistFabricStage';
import { applyProductionIntake } from '../shared/mistProductionIntake';
import { applyQcDispositionCommand } from '../shared/mistQcDisposition';
import { rebatePlan } from '../shared/mistExportRebate';
import type { TokenPayload } from '../auth/service';

function makeActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-1',
    username: 'u1',
    displayName: '同事甲',
    role: 'sales',
    permissions: ['orders:read', 'products:read', 'relations:read', 'crm:read'],
    companyId: 'co-1',
    ...overrides,
  } as TokenPayload;
}

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `ae2-${++seq}`,
    now: '2026-12-28T04:00:00Z',
    actorId: 'u-boss',
    actorName: '主管',
    members: [
      { id: 'u-boss', name: '主管', role: '经理', active: true },
      { id: 'u-emp', name: '小王', role: '业务员', active: true },
      { id: 'u-other', name: '小李', role: '财务', active: true },
    ],
    can: () => true,
    ...overrides,
  };
}

describe('Wave AE2 backend security, privacy, deadlock and ERP guards', () => {
  it('AE2-02 & AE2-03: hides supervision nudge events from unrelated colleagues and blocks nudged employee from editing/reassigning supervision task', () => {
    const ctx = makeCtx();
    let state = createMistState(ctx, 'demo');
    const order = state.orders[0];
    const nudgeRes = applyMistCommand(state, {
      type: 'team.nudge',
      payload: {
        assigneeId: 'u-emp',
        title: '抓紧催客户确认大货样',
        note: '私密督办评语：此单利润预警请抓紧',
        due: '2026-12-30',
        target: { view: 'orders/detail', id: order.id },
      },
    }, ctx);
    state = nudgeRes.state;
    const taskId = String(nudgeRes.result.id);

    // Unrelated colleague with orders:read must NOT see the supervision event or note
    const empty = () => createMistState(ctx, 'empty');
    const otherProj = projectState(state, makeActor({ userId: 'u-other', displayName: '小李', permissions: ['orders:read', 'invoices:read'] }), empty).state;
    expect(otherProj.tasks.some(t => t.id === taskId)).toBe(false);
    expect(otherProj.events.some(e => e.text.includes('私密督办评语'))).toBe(false);

    // Nudged employee and sender CAN see the supervision event
    const empProj = projectState(state, makeActor({ userId: 'u-emp', displayName: '小王', permissions: ['orders:read'] }), empty).state;
    expect(empProj.tasks.some(t => t.id === taskId)).toBe(true);
    expect(empProj.events.some(e => e.supervisionTaskId === taskId)).toBe(true);

    // Nudged employee cannot delay or reassign supervision task via task.save
    const empCtx = makeCtx({ actorId: 'u-emp', actorName: '小王', can: () => false });
    expect(() => applyMistCommand(state, {
      type: 'task.save',
      payload: { id: taskId, title: '督办：抓紧催客户确认大货样', due: '2027-06-01', assigneeId: 'u-other' },
    }, empCtx)).toThrow(/督办事项仅发起人或主管可调整/);

    // Sender CAN adjust the supervision task
    const bossUpdated = applyMistCommand(state, {
      type: 'task.save',
      payload: { id: taskId, title: '督办：抓紧催客户确认大货样', due: '2026-12-31', assigneeId: 'u-emp' },
    }, makeCtx({ actorId: 'u-boss', actorName: '主管', can: () => false }));
    expect(bossUpdated.state.tasks.find(t => t.id === taskId)?.due).toBe('2026-12-31');
  });

  it('AE2-04: masks garment dev trimTasks supplier/contact and restricts trim notice files when lacking suppliers:read', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.files.push({ id: 'file-trim-1', name: 'trim-notice.pdf', mimeType: 'application/pdf', size: 1234, storageKey: 'k1', createdAt: ctx.now });
    state.devs.push({
      id: 'dev-g1',
      code: 'DEV-G-001',
      name: '大衣开发',
      style: 'C-01',
      owner: '主管',
      ownerId: 'u-boss',
      due: '2027-01-10',
      dueRel: '',
      stage: 1,
      state: '工厂制作中',
      tone: 'neutral',
      ver: '—',
      fac: 0,
      img: 'coat',
      factory: '待定',
      sample: '—',
      fabric: '',
      goal: '开发',
      customer: '',
      customerId: '',
      currentVersionId: null,
      versionIds: [],
      values: { domain: 'garment', name: '大衣开发', style: 'C-01', factories: [] } as any,
      fileIds: [],
      createdAt: ctx.now,
      updatedAt: ctx.now,
      trimTasks: [{
        id: 'tt-1',
        code: 'TT-01',
        requirements: '金属扣',
        supplierId: 'sup-secret',
        supplierName: '机密辅料厂',
        contact: '张厂长 13800001111',
        quantity: '100',
        unit: '套',
        dueDate: '2027-01-05',
        fileIds: [],
        notices: [{
          fileId: 'file-trim-1',
          noticeNo: 'TT-01-N01',
          generatedAt: ctx.now,
          snapshot: {
            title: '辅料开发通知单', devCode: 'DEV-G-001', devName: '大衣开发', taskId: 'tt-1', taskCode: 'TT-01',
            issuer: { legalName: 'Demo Co', address: 'Addr', phone: '123' },
            supplier: '机密辅料厂', contact: '张厂长 13800001111', quantity: '100', unit: '套',
            dueDate: '2027-01-05', requirements: '金属扣', attachments: [],
            noticeNo: 'TT-01-N01', generatedAt: ctx.now, generatedBy: '主管',
          },
        }],
      }],
    });

    const empty = () => createMistState(ctx, 'empty');
    const noSupActor = makeActor({ permissions: ['products:read'] });
    const projected = projectState(state, noSupActor, empty).state;
    const task = projected.devs[0].trimTasks![0];
    expect(task.supplierId).toBe('');
    expect(task.supplierName).not.toContain('机密辅料厂');
    expect(task.contact).toBe('');
    expect(task.supplierMasked).toBe(true);
    expect(task.notices[0].snapshot.supplier).not.toContain('机密辅料厂');
    expect(task.notices[0].snapshot.contact).toBe('');

    const denied = restrictedSensitiveFiles(state, noSupActor);
    expect(denied.has('file-trim-1')).toBe(true);

    const withSupActor = makeActor({ permissions: ['products:read', 'suppliers:read'] });
    expect(restrictedSensitiveFiles(state, withSupActor).has('file-trim-1')).toBe(false);
    expect(projectState(state, withSupActor, empty).state.devs[0].trimTasks![0].supplierName).toBe('机密辅料厂');
  });

  it('AE2-08 & AE2-09: allows rejecting pending procurement, intake, and QC concession after order cancel/branch close, and auto-rejects pending concessions on cancel approval', () => {
    const ctx = makeCtx({ authority: { supplier: { k1: { version: 1, userIds: ['u-boss'] } }, orderReviewerIds: { garment: ['u-boss'], fabric: ['u-boss'] } } as any });
    const state = createMistState(ctx, 'demo');
    const branch = state.productions[0];
    const order = state.orders.find(o => o.id === branch.orderId)!;
    const line = state.orderLines.find(l => l.id === branch.lineId)!;
    // Mark order cancelled
    order.governance = {
      ...(order.governance || {}),
      status: 'cancelled',
      contract: { kind: 'external', poNumber: 'PO-1', paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: 'SH' },
    } as any;

    // AE2-08a: pending procurement can be REJECTED (but NOT approved) when order is cancelled
    const pendingPo = {
      ...state.fulfillment.purchases[0],
      id: 'po-pending-cancel',
      code: 'CG-CANCEL-1',
      orderId: order.id,
      lineId: line.id,
      state: 'pending' as const,
      requesterId: 'u-emp',
      reviewerIds: ['u-boss'],
      configVersions: { k1: 1 },
    };
    state.fulfillment.purchases.push(pendingPo);
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.decide',
      payload: { id: pendingPo.id, decision: 'approved', note: '试图批准' },
    }, ctx)).toThrow();
    const rejectedPoRes = applyMistCommand(state, {
      type: 'fulfillment.procurement.decide',
      payload: { id: pendingPo.id, decision: 'rejected', note: '订单已取消退回' },
    }, ctx);
    expect(rejectedPoRes.state.fulfillment.purchases.find(p => p.id === pendingPo.id)?.state).toBe('rejected');

    // AE2-08b: pending intake on closed branch / cancelled order can be REJECTED (not approved)
    branch.closed = true;
    const fact = state.fulfillment.productionFacts.find(f => f.productionId === branch.id) || (() => {
      const f = { productionId: branch.id, sizes: [], milestones: [], observations: [], intakes: [] } as any;
      state.fulfillment.productionFacts.push(f);
      return f;
    })();
    fact.intakes = [{
      id: 'intake-1',
      status: 'pending',
      requesterId: 'u-emp',
      reviewerIds: ['u-boss'],
      scope: { orderId: branch.orderId, lineId: branch.lineId, factory: branch.factory, quantity: branch.qty },
      percent: 50,
      evidence: 'test',
      createdAt: ctx.now,
    }];
    expect(() => applyProductionIntake(state, {
      type: 'fulfillment.production.intake.decide',
      payload: { id: 'intake-1', decision: 'approved', note: 'try approve' },
    }, ctx)).toThrow();
    applyProductionIntake(state, {
      type: 'fulfillment.production.intake.decide',
      payload: { id: 'intake-1', decision: 'rejected', note: '分支已关退回' },
    }, ctx);
    expect(fact.intakes[0].status).toBe('rejected');

    // AE2-09: pending QC concession on cancelled order/closed branch can be REJECTED (not approved)
    state.fulfillment.qcTasks.push({
      id: 'qc-disp-1',
      code: 'QC-D-1',
      domain: 'garment',
      kind: 'production',
      state: 'blocked',
      source: { kind: 'orderLine', orderId: order.id, lineId: line.id, productionId: branch.id },
      factory: branch.factory,
      location: 'SH',
      contact: '',
      due: '2026-12-30',
      requestedBy: '小王',
      reportIds: ['rep-1'],
      dispositions: [{
        id: 'disp-1',
        kind: 'concession',
        reportId: 'rep-1',
        status: 'pending',
        scope: '轻微色差',
        reason: '客户确认',
        requesterId: 'u-emp',
        requester: '小王',
        reviewerIds: ['u-boss'],
        at: ctx.now,
      }],
    } as any);
    expect(() => applyQcDispositionCommand(state, {
      type: 'fulfillment.qc.concession.decide',
      payload: { id: 'disp-1', decision: 'approved', note: 'try approve' },
    }, ctx)).toThrow();
    applyQcDispositionCommand(state, {
      type: 'fulfillment.qc.concession.decide',
      payload: { id: 'disp-1', decision: 'rejected', note: '订单已取消退回' },
    }, ctx);
    expect(state.fulfillment.qcTasks.find(t => t.id === 'qc-disp-1')!.dispositions![0].status).toBe('rejected');
  });

  it('AE2-10, AE2-11, AE2-12, AE2-13, AE2-14: enforces reversed-credit archive block, archived-customer/held-factory dev blocks, masked fabric lossCost null, changeDraft handover blocker, and season review exclusions', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'demo');

    // AE2-10: reversed refund payment restores credit balance so relationBusiness still flags open credit
    const cust = state.customers[0];
    const rel = state.market.relations.find(r => r.customerId === cust.id)!;
    state.payments.push(
      { id: 'pay-rev-1', code: 'PV-REV-1', date: '2026-12-20', payee: cust.name, amount: 500, currency: 'USD', ref: 'CR-1' } as any,
      { id: 'pay-rev-2', code: 'PV-REV-2', date: '2026-12-21', payee: cust.name, amount: -500, currency: 'USD', ref: 'CR-1', reversalOf: 'pay-rev-1' } as any,
    );
    state.platform.credits.push({ id: 'cr-ae2', code: 'CR-AE2', claimId: 'cl-1', customerId: cust.id, amount: 500, currentAmount: 500, currency: 'USD', createdAt: ctx.now } as any);
    state.platform.creditApplications.push({ id: 'ca-ae2', creditId: 'cr-ae2', paymentId: 'pay-rev-1', amount: 500, at: ctx.now, actor: '主管' } as any);
    const biz = relationBusiness(state, rel);
    expect(biz.credits.some(c => c.id === 'cr-ae2')).toBe(true);

    // AE2-11: archived customer cannot create or reopen development; held supplier cannot be chosen as dev factory
    const archivedCust = { id: 'cust-arch', name: '已归档客户', country: 'US', contacts: [], paymentTerm: 'TT' } as any;
    state.customers.push(archivedCust);
    state.market.relations.push({ id: 'rel-arch', kind: 'customer', customerId: archivedCust.id, name: archivedCust.name, status: 'archived', aliases: [], tags: [], createdAt: ctx.now, updatedAt: ctx.now } as any);
    const heldSup = { id: 'sup-held', code: 'S-HELD', name: '冻结工厂', type: '成衣加工', capabilities: '成衣', status: 'active', contacts: [], fileIds: [], ratings: [] } as any;
    state.market.suppliers.push(heldSup);
    state.market.relations.push({ id: 'rel-held', kind: 'supplier', supplierId: heldSup.id, name: heldSup.name, status: 'active', hold: { reason: '质量纠纷冻结', at: ctx.now, actor: '主管' }, aliases: [], tags: [], createdAt: ctx.now, updatedAt: ctx.now } as any);

    expect(() => applyMistCommand(state, {
      type: 'development.submit',
      payload: {
        values: {
          domain: 'garment', kind: 'new', initiator: 'customer', requestType: 'design', customer: archivedCust.id, name: '新开发', style: 'S-1',
          category: '大衣', due: '2027-02-01', goal: '打样', factories: [],
        } as any,
        fileIds: [],
      },
    }, ctx)).toThrow(/客户已停用/);

    expect(() => applyMistCommand(state, {
      type: 'development.submit',
      payload: {
        values: {
          domain: 'garment', kind: 'new', initiator: 'internal', requester: '研发部', name: '冻结厂开发', style: 'S-2',
          category: '大衣', due: '2027-02-01', goal: '打样', factories: [heldSup.id],
        } as any,
        fileIds: [],
      },
    }, ctx)).toThrow(/冻结/);

    // AE2-12: fabricStageBalance returns lossCost: null when source or contract price is masked
    const maskedState = createMistState(ctx, 'empty');
    maskedState.fulfillment.purchases = [
      { id: 'po-greige', code: 'CG-1', domain: 'fabric', kind: 'material', materialKind: 'greige', orderId: 'o1', lineId: 'l1', supplierId: 's1', supplier: 'S1', description: '坯布', quantity: 1000, unit: '米', price: 0, priceMasked: true, currency: 'CNY', due: '2027-01-01', received: 1000, state: 'approved' } as any,
      { id: 'po-dye', code: 'CG-2', domain: 'fabric', kind: 'processing', orderId: 'o1', lineId: 'l1', supplierId: 's2', supplier: 'S2', description: '染整', quantity: 900, unit: '米', price: 0, priceMasked: true, currency: 'CNY', due: '2027-01-10', received: 900, state: 'approved', stageTerms: { stage: 'dyeing', agreedLossPercent: 5, fedByPurchaseIds: ['po-greige'] } } as any,
    ];
    maskedState.fulfillment.receipts = [
      { id: 'r1', purchaseId: 'po-greige', quantity: 1000, rejected: 0, date: '2026-12-10', destination: 'processor', materialDelivery: { targetPurchaseId: 'po-dye' } } as any,
      { id: 'r2', purchaseId: 'po-dye', quantity: 900, rejected: 0, date: '2026-12-20', destination: 'warehouse' } as any,
    ];
    const bal = fabricStageBalance(maskedState, 'po-dye');
    expect(bal).not.toBeNull();
    expect(bal!.lossCost).toBeNull();

    // AE2-13: accountHandoverBlockers blocks handover when pending changeDraft names fromId as internalSupply.receiverId
    const order = state.orders[0];
    order.ownerId = 'u-other';
    order.governance = {
      status: 'approved',
      contract: { kind: 'external', poNumber: 'PO-1', paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: 'SH' },
      changeDraft: {
        status: 'pending',
        contract: { kind: 'internal', internalSupply: { receiverId: 'u-emp', receiver: '小王' } },
      },
    } as any;
    const blockers = accountHandoverBlockers(state, 'u-emp');
    expect(blockers.some(b => b.includes(order.code))).toBe(true);

    // AE2-14: market.season.review excludes void/cancelled orders and cancelled developments
    const seasonState = createMistState(ctx, 'empty');
    seasonState.market.seasons.push({ id: 'ss-26', code: 'SS26', name: '2026春夏', startDate: '2026-01-01', endDate: '2026-06-30', milestones: [], status: 'Active', createdAt: ctx.now, updatedAt: ctx.now } as any);
    seasonState.orders.push(
      { id: 'o-ok', code: 'SO-1', type: 'garment', customer: 'C', customerId: 'c1', season: 'SS26', amount: 1000, currency: 'USD', governance: { status: 'approved', contract: { kind: 'external' } } } as any,
      { id: 'o-void', code: 'SO-2', type: 'garment', customer: 'C', customerId: 'c1', season: 'SS26', amount: 9000, currency: 'USD', governance: { status: 'void', contract: { kind: 'external' } } } as any,
      { id: 'o-cancel', code: 'SO-3', type: 'garment', customer: 'C', customerId: 'c1', season: 'SS26', amount: 5000, currency: 'USD', governance: { status: 'cancelled', contract: { kind: 'external' } } } as any,
    );
    seasonState.orderLines.push(
      { id: 'l-ok', orderId: 'o-ok', style: 'S1', name: 'Coat', qty: 10, price: 100, unit: '件' } as any,
      { id: 'l-void', orderId: 'o-void', style: 'S2', name: 'Coat', qty: 90, price: 100, unit: '件' } as any,
      { id: 'l-cancel', orderId: 'o-cancel', style: 'S3', name: 'Coat', qty: 50, price: 100, unit: '件' } as any,
    );
    seasonState.devs.push(
      { id: 'd-ok', code: 'DEV-1', values: { season: 'SS26' } } as any,
      { id: 'd-cancel', code: 'DEV-2', values: { season: 'SS26' }, closure: { kind: 'cancelled', reason: '取消', at: ctx.now, by: '主管' } } as any,
    );
    const revRes = applyMistCommand(seasonState, { type: 'market.season.review', payload: { id: 'ss-26' } }, ctx);
    const review = revRes.state.market.seasons.find(s => s.id === 'ss-26')!.review!;
    expect(review.orderCount).toBe(1);
    expect(review.developmentCount).toBe(1);
    expect(review.amounts).toEqual([{ currency: 'USD', amount: '1000.00' }]);
  });

  it('AE2-07: exportRebateCandidates does not reject fabric outsourced greige material purchase exceeding net exported finished fabric meters', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.orders.push({ id: 'o-f1', code: 'SO-F-1', type: 'fabric', customerId: 'c1', customer: 'Cust', currency: 'USD', amount: 10000, governance: { status: 'approved', contract: { kind: 'external' } } } as any);
    state.orderLines.push({ id: 'l-f1', orderId: 'o-f1', name: '染色面料', style: 'FAB-1', qty: 1000, unit: '米', price: 10 } as any);
    state.fulfillment.purchases.push({
      id: 'po-greige-1', code: 'CG-F-1', domain: 'fabric', kind: 'material', materialKind: 'greige',
      orderId: 'o-f1', lineId: 'l-f1', supplierId: 'sup-1', supplier: '坯布厂',
      description: '坯布', quantity: 1050, unit: '米', price: 5, currency: 'CNY', due: '2026-12-01', received: 1050, state: 'approved',
    } as any);
    state.fulfillment.shipments.push({
      id: 'shp-f1', code: 'SHP-F-1', domain: 'fabric', customerId: 'c1', customer: 'Cust', state: 'departed',
      departedAt: '2026-12-10T00:00:00Z',
      lines: [{ orderId: 'o-f1', lineId: 'l-f1', quantity: 1000 }],
    } as any);
    state.fulfillment.customs.push({
      id: 'cus-f1', shipmentId: 'shp-f1', status: 'cleared', channel: 'general', declarationNo: 'DEC-001',
      hsCode: '5407', clearedAt: '2026-12-10',
    } as any);
    state.fulfillment.documents.push({
      id: 'doc-ci-1', shipmentId: 'shp-f1', orderId: 'o-f1', type: 'CI', status: 'issued', number: 'CI-F-1',
    } as any);
    state.payables = {
      bills: [{
        id: 'bill-greige-1', code: 'AP-1', supplierId: 'sup-1', supplier: '坯布厂', invoiceNo: 'VAT-001',
        invoiceType: 'vat-special', date: '2026-12-05', due: '2027-01-05', currency: 'CNY',
        amount: 5932.5, taxAmount: 682.5, state: 'open',
        lines: [{ purchaseId: 'po-greige-1', quantity: 1050, amount: 5932.5 }],
      }],
      payments: [], settlements: [], plans: [], deductions: [], prepaymentMoves: [],
    } as any;
    state.exportRebate = {
      rates: [{ id: 'rate-1', hsCode: '5407', rate: '13', effectiveFrom: '2020-01-01', source: 'tax', createdAt: ctx.now, actor: '主管' }],
      claims: [],
    } as any;
    const plan = rebatePlan(state, state.fulfillment.customs[0], '2026-12-10', state.payables!.bills);
    expect(plan.blockers.some(b => b.includes('净出口数量'))).toBe(false);
  });
});
