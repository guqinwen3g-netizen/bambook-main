import { describe, expect, it, vi } from 'vitest';
import { createApprovalCreateService } from '../approvals/approvalCreateService';
import { applyMistCommand, createMistState, getMistReviewTasks, type MistContext, type MistState } from '../shared/mistWorkspace';
import { activeProductionIntake } from '../shared/mistProductionIntake';
import { orderActualCost } from '../shared/mistOrderCost';
import { customerStatementContent } from '../shared/mistCustomerStatement';
import { renderPurchaseDocumentHtml } from '../templates/purchaseDocument';
import { renderCreditNoteHtml } from '../templates/creditNote';
import { prepareShipmentDocumentSnapshot } from '../shared/mistDocumentGeneration';

function makeBaseContext(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `wn-${++seq}`,
    now: '2026-10-20T02:00:00Z',
    actorId: 'u-sales',
    actorName: '林晓',
    members: [
      { id: 'u-sales', name: '林晓', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-mgr', name: '周经理', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-succ', name: '陈舟', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-qc', name: '质检员', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      supplier: {},
      orderReviewerIds: { fabric: ['u-mgr'], garment: ['u-mgr'] },
    },
    ...overrides,
  };
}

describe('Wave N2 后端 ERP 引擎、模板、审批与交接回归防护', () => {
  it('N2 P1-1: approvalCreateService 隔离跨租户 DEPT_NONE 碰撞，且同公司调岗不绕过防重', async () => {
    const COMPANY_A = '00000000-0000-4000-8000-00000000000a';
    const COMPANY_B = '00000000-0000-4000-8000-00000000000b';
    const rows: any[] = [];
    const depts = [
      { id: 'dept-a-1', companyId: COMPANY_A },
      { id: 'dept-a-2', companyId: COMPANY_A },
    ];
    let deptToResolve = 'DEPT_NONE';
    const routingService = {
      resolveClaimLeader: vi.fn(),
      resolveReviewerByDepartment: vi.fn(async () => ({
        reviewerId: 'u-shared-boss',
        route: 'COMPANY_TOP',
        departmentSnapshotId: deptToResolve,
      })),
    };
    const prisma: any = {
      approvalRequest: {
        findFirst: vi.fn(async () => rows[0] ?? null),
        findMany: vi.fn(async ({ where }: any) =>
          rows.filter(
            r =>
              r.requesterId === where.requesterId
              && r.actionType === where.actionType
              && r.targetType === where.targetType
              && r.targetId === where.targetId
              && r.status === where.status,
          ),
        ),
        create: vi.fn(async ({ data }: any) => {
          rows.unshift({ ...data, createdAt: new Date() });
          return data;
        }),
      },
      department: {
        findMany: vi.fn(async ({ where }: any) =>
          depts.filter(d => where.id.in.includes(d.id) && d.companyId === where.companyId),
        ),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };

    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });

    // 1) 公司 A 在无部门（DEPT_NONE）下创建 targetId=null 待审单
    const createdA = await svc.createBusinessApproval({
      requesterId: 'u-multi',
      actionType: 'order:moq-exemption',
      targetType: 'Order',
      targetId: null,
      companyId: COMPANY_A,
      payload: { moqGap: '20%', customer: 'A' },
    });
    expect(createdA.departmentSnapshotId).toBe('DEPT_NONE');

    // 2) 同一账号+同一审批人在公司 B（同 DEPT_NONE）提交不同 payload → 不得撞公司 A 抛 409 或复用
    const createdB = await svc.createBusinessApproval({
      requesterId: 'u-multi',
      actionType: 'order:moq-exemption',
      targetType: 'Order',
      targetId: null,
      companyId: COMPANY_B,
      payload: { moqGap: '50%', customer: 'B' },
    });
    expect(createdB.id).not.toBe(createdA.id);

    // 3) 同一账号在公司 A 调岗（dept-a-1 -> dept-a-2）重提交同 targetId → 仍命中防重，不重复建单
    deptToResolve = 'dept-a-1';
    const dept1Approval = await svc.createBusinessApproval({
      requesterId: 'u-multi',
      actionType: 'order:moq-exemption',
      targetType: 'Order',
      targetId: 'SO-A-1',
      companyId: COMPANY_A,
      payload: { moqGap: '15%' },
    });
    deptToResolve = 'dept-a-2';
    const dedupAfterTransfer = await svc.createBusinessApproval({
      requesterId: 'u-multi',
      actionType: 'order:moq-exemption',
      targetType: 'Order',
      targetId: 'SO-A-1',
      companyId: COMPANY_A,
      payload: { moqGap: '15%' },
    });
    expect(dedupAfterTransfer.id).toBe(dept1Approval.id);
    await expect(
      svc.createBusinessApproval({
        requesterId: 'u-multi',
        actionType: 'order:moq-exemption',
        targetType: 'Order',
        targetId: 'SO-A-1',
        companyId: COMPANY_A,
        payload: { moqGap: '25%' },
      }),
    ).rejects.toMatchObject({ code: 'APPROVAL_PENDING_CONTENT_CHANGED', statusCode: 409 });
  });

  it('N2 P1-2: sourcing.purchase.transfer 换厂转移指定收货加工厂的坯布单不再因 deliverToSupplier 派生键抛 422', () => {
    const ctx = makeBaseContext();
    let state = createMistState(ctx, 'empty');
    const run = (cmd: any, actor = ctx) => {
      const out = applyMistCommand(state, cmd, actor);
      state = out.state;
      return out.result;
    };
    state.customers.push({
      id: 'c-1', code: 'C1', name: '客户甲', country: '美国', city: '纽约', industry: '',
      owner: '林晓', ownerId: 'u-sales', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '面料', creditLimit: 0, since: '2026-01-01',
    });
    state.files.push({ id: 'f-1', name: 'po.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k1', createdAt: ctx.now });
    state.market.suppliers.push(
      { id: 'sup-greige-1', code: 'S1', name: '坯布原厂', status: 'active', categories: ['fabric'], handlers: {} } as any,
      { id: 'sup-greige-2', code: 'S2', name: '坯布新厂', status: 'active', categories: ['fabric'], handlers: {} } as any,
      { id: 'sup-dye', code: 'S3', name: '协作染厂', status: 'active', categories: ['fabric'], handlers: {} } as any,
    );
    state.market.relations.push(
      { id: 'rel-s1', kind: 'supplier', supplierId: 'sup-greige-1', name: '坯布原厂', status: 'active', updatedAt: ctx.now } as any,
      { id: 'rel-s2', kind: 'supplier', supplierId: 'sup-greige-2', name: '坯布新厂', status: 'active', updatedAt: ctx.now } as any,
      { id: 'rel-s3', kind: 'supplier', supplierId: 'sup-dye', name: '协作染厂', status: 'active', updatedAt: ctx.now } as any,
    );
    const ordId = run({
      type: 'order.create',
      payload: {
        type: 'fabric', customerId: 'c-1', season: 'AW26', currency: 'USD', due: '2026-12-01', ownerId: 'u-sales',
        governance: { kind: 'external', poNumber: 'PO-F-1', confirmationFileIds: ['f-1'], paymentMethod: 'TT', depositPercent: 30, preShipmentPercent: 30, paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: '上海' },
        lines: [{ name: '全棉斜纹', style: 'TW-1', qty: 1000, price: 3, unit: '米', img: 'fabric' }],
      },
    }).orderId!;
    run({ type: 'order.governance.submit', payload: { orderId: ordId } });
    run({ type: 'order.governance.decide', payload: { id: ordId, decision: 'approved', note: '批准' } }, { ...ctx, actorId: 'u-mgr', actorName: '周经理' });

    const poId = run({
      type: 'fulfillment.procurement.save',
      payload: {
        orderId: ordId, lineId: state.orderLines[0].id, kind: 'material', materialKind: 'greige',
        stageTerms: { kgPerMetre: 0.45, deliverToSupplierId: 'sup-dye' },
        supplierId: 'sup-greige-1', supplier: '坯布原厂', description: '全棉坯布', quantity: 450, unit: '公斤', price: 22, currency: 'CNY',
        due: '2026-11-10', terms: '月结30天', destination: '协作染厂', note: '', fileIds: [],
      },
    }).id!;
    const po = state.fulfillment.purchases.find(p => p.id === poId)!;
    expect(po.stageTerms?.deliverToSupplier).toBe('协作染厂');
    po.state = 'approved';

    const transferred = run({
      type: 'sourcing.purchase.transfer',
      payload: {
        purchaseId: poId, supplierId: 'sup-greige-2', reason: '原厂交期延误换厂', due: '2026-11-12', price: 23, currency: 'CNY', terms: '月结30天',
      },
    });
    const nextPo = state.fulfillment.purchases.find(p => p.id === transferred.id)!;
    expect(nextPo.supplierId).toBe('sup-greige-2');
    expect(nextPo.stageTerms).toEqual({ kgPerMetre: 0.45, deliverToSupplierId: 'sup-dye', deliverToSupplier: '协作染厂' });
  });

  it('N2 P1-3: 被退回的在制承接不再绕过生产放行门禁，阻止继续 observe，并允许重提时修正更早 asOf', () => {
    const ctx = makeBaseContext();
    let state = createMistState(ctx, 'empty');
    const run = (cmd: any, actor = ctx) => {
      const out = applyMistCommand(state, cmd, actor);
      state = out.state;
      return out.result;
    };
    state.customers.push({
      id: 'c-1', code: 'C1', name: '客户甲', country: '美国', city: '纽约', industry: '',
      owner: '林晓', ownerId: 'u-sales', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '面料', creditLimit: 0, since: '2026-01-01',
    });
    state.files.push({ id: 'f-1', name: 'po.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k1', createdAt: ctx.now });
    const ordId = run({
      type: 'order.create',
      payload: {
        type: 'fabric', customerId: 'c-1', season: 'AW26', currency: 'USD', due: '2026-12-01', ownerId: 'u-sales',
        governance: { kind: 'external', poNumber: 'PO-I-1', confirmationFileIds: ['f-1'], paymentMethod: 'TT', depositPercent: 30, preShipmentPercent: 30, paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: '上海' },
        lines: [{ name: '测试面料', style: 'F-1', qty: 100, price: 5, unit: '米', img: 'fabric' }],
      },
    }).orderId!;
    run({ type: 'order.governance.submit', payload: { orderId: ordId } });
    run({ type: 'order.governance.decide', payload: { id: ordId, decision: 'approved', note: '批准' } }, { ...ctx, actorId: 'u-mgr', actorName: '周经理' });
    state.productions.push({
      id: 'prod-1', code: 'FUL-1', orderId: ordId, lineId: state.orderLines[0].id, order: state.orders[0].code,
      name: '测试面料', factory: '测试厂', qty: 100, pct: 0, col: 'cut', due: '2026-12-01', img: 'fabric',
    });

    run({
      type: 'fulfillment.production.intake',
      payload: { productionId: 'prod-1', asOf: '2026-10-19', sourceName: '工厂', evidence: '误填较晚截至日', fileIds: ['f-1'], stage: 'cut', percent: 20, quantity: 20 },
    });
    const roundId = state.fulfillment.productionFacts[0].intakes![0].id;
    run({ type: 'fulfillment.production.intake.decide', payload: { id: roundId, decision: 'rejected', note: '截至日有误，退回重报' } }, { ...ctx, actorId: 'u-mgr', actorName: '周经理' });

    // 1) 被退回后 activeProductionIntake 必须为 undefined，且 QC 报告必须重新受生产放行/定金门禁约束
    expect(activeProductionIntake(state, 'prod-1')).toBeUndefined();
    const qcTaskId = run({
      type: 'fulfillment.qc.request',
      payload: { source: { kind: 'orderLine', orderId: ordId, lineId: state.orderLines[0].id, productionId: 'prod-1' }, domain: 'fabric', kind: 'production', factory: '测试厂', location: '工厂', contact: '', due: '2026-10-20' },
    }).id!;
    const qcActor = { ...ctx, actorId: 'u-qc', actorName: '质检员' };
    run({ type: 'fulfillment.qc.claim', payload: { id: qcTaskId, domain: 'fabric' } }, qcActor);
    expect(() => run({
      type: 'fulfillment.qc.report',
      payload: { id: qcTaskId, domain: 'fabric', result: 'pass', report: 'QC-1', location: '工厂', opinion: 'ok', reviewedAt: ctx.now, measurements: [], fileIds: ['f-1'] },
    }, qcActor)).toThrow();

    // 2) 被退回后禁止继续 observe
    expect(() => run({
      type: 'fulfillment.production.observe',
      payload: { productionId: 'prod-1', asOf: '2026-10-19', sourceName: '工厂', evidence: '越权追加', fileIds: ['f-1'], stage: 'sew', percent: 40, quantity: 40 },
    })).toThrow('已退回');

    // 3) 重新提交在制承接允许修正为更早的 asOf
    run({
      type: 'fulfillment.production.intake',
      payload: { productionId: 'prod-1', asOf: '2026-10-15', sourceName: '工厂', evidence: '更正真实截至日', fileIds: ['f-1'], stage: 'cut', percent: 20, quantity: 20 },
    });
    expect(activeProductionIntake(state, 'prod-1')?.snapshot.asOf).toBe('2026-10-15');
  });

  it('N2 P1-4: 内部面料供纯内销成衣订单时，专票进项税扣除与内部加成口径供需完全守恒', () => {
    const ctx = makeBaseContext();
    const state = createMistState(ctx, 'empty');
    state.orders.push(
      {
        id: 'ord-fab', code: 'SO-F-2026-001', type: 'fabric', customerId: 'internal', customer: '内部', season: 'AW26',
        lines: 1, qty: 100, amount: 11300, currency: 'CNY', due: '2026-12-01', progress: 0, state: '生产中', tone: 'ok',
        owner: '林晓', ownerId: 'u-sales', img: 'fabric', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now,
        governance: {
          status: 'approved', effectiveVersion: 1, rounds: [],
          contract: {
            kind: 'internal', poNumber: '', confirmationFileIds: [], internalPurpose: '内销成衣用料', receiver: '成衣 / 林晓',
            paymentMethod: 'OTHER', depositPercent: null, paymentNote: '内部结算', incoterm: '', deliveryPlace: '',
            internalSupply: { group: 'garment', receiverId: 'u-sales', markupPercent: 10 },
          },
        },
      } as any,
      {
        id: 'ord-garm-dom', code: 'SO-G-2026-001', type: 'garment', tradeScope: 'domestic', customerId: 'c-dom', customer: '内销客户', season: 'AW26',
        lines: 1, qty: 50, amount: 22600, currency: 'CNY', due: '2026-12-15', progress: 0, state: '生产中', tone: 'ok',
        owner: '林晓', ownerId: 'u-sales', img: 'coat', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now,
        governance: {
          status: 'approved', effectiveVersion: 1, rounds: [],
          contract: { kind: 'external', poNumber: 'DOM-1', confirmationFileIds: [], internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 30, paymentNote: '内销含税', incoterm: '国内交货', deliveryPlace: '杭州' },
        },
      } as any,
    );
    state.orderLines.push(
      { id: 'ol-fab', orderId: 'ord-fab', name: '精纺毛呢', style: 'FAB-1', qty: 100, unit: '米', price: 113, due: '2026-12-01', img: 'fabric' } as any,
      { id: 'ol-garm', orderId: 'ord-garm-dom', name: '羊毛大衣', style: 'COAT-1', qty: 50, unit: '件', price: 452, due: '2026-12-15', img: 'coat', fulfillmentMode: 'cmt', cmtIncludedItems: [] } as any,
    );
    state.fulfillment.purchases.push({
      id: 'po-fab-1', code: 'PO-F-001', orderId: 'ord-fab', lineId: 'ol-fab', domain: 'fabric', kind: 'material',
      supplierId: 'sup-1', supplier: '毛纺厂', description: '精纺毛呢', quantity: 100, unit: '米', price: 113, currency: 'CNY',
      due: '2026-11-10', terms: '月结', destination: '仓库', received: 100, state: 'approved', createdAt: ctx.now, updatedAt: ctx.now,
    } as any);
    state.payables!.bills.push({
      id: 'bill-1', code: 'PB-001', supplierId: 'sup-1', supplier: '毛纺厂', currency: 'CNY', amount: 11300,
      invoiceType: 'vat-special', taxAmount: 1300, state: 'confirmed', date: '2026-10-15',
      lines: [{ purchaseId: 'po-fab-1', amount: 11300 }],
    } as any);
    const basis = [{ purchaseId: 'po-fab-1', weights: [{ orderId: 'ord-garm-dom', weight: '1' }] }] as any;

    const fabCost = orderActualCost(state, 'ord-fab', 'month', '2026-10', '2026-10-20', basis);
    const garmCost = orderActualCost(state, 'ord-garm-dom', 'month', '2026-10', '2026-10-20', basis);

    // 不含税成本 10000 + 10% 加成 1000 = 11000，供需双方严格一致
    const garmInternalTotal = garmCost.purchases.reduce((sum, row) => sum + (row.cny || 0), 0);
    const garmMarkup = garmCost.purchases.find(row => row.key === 'mk:po-fab-1')?.cny;
    expect(garmInternalTotal).toBe(11000);
    expect(garmMarkup).toBe(1000);
    expect(fabCost.internalSale).toEqual({ revenueCny: 11000, profitCny: 1000, markupPercent: 10 });
  });

  it('N2 P1-5: handover.account 不泄露私人待办，不改派继任者无权访问的邮件待办，保留有权共享邮箱待办交接', () => {
    const ctx = makeBaseContext({ actorId: 'u-mgr', actorName: '周经理' });
    let state = createMistState(ctx, 'empty');
    state.members = [
      { userId: 'u-sales', name: '林晓' },
      { userId: 'u-succ', name: '陈舟' },
      { userId: 'u-other', name: '他组主管' },
    ];
    state.email.accounts.push(
      { id: 'acc-personal', address: 'lin@example.test', displayName: '林晓个人', kind: 'personal', ownerId: 'u-sales', ownerName: '林晓', memberIds: [], memberNames: [], aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false, credentialSet: true },
      { id: 'acc-shared-other', address: 'team-other@example.test', displayName: '他组共享', kind: 'shared', ownerId: 'u-other', ownerName: '他组主管', memberIds: ['u-sales'], memberNames: ['林晓'], aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false, credentialSet: true },
      { id: 'acc-shared-owned', address: 'sales@example.test', displayName: '业务共享', kind: 'shared', ownerId: 'u-sales', ownerName: '林晓', memberIds: [], memberNames: [], aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false, credentialSet: true },
    );
    state.email.messages.push(
      { id: 'msg-personal', accountId: 'acc-personal', folder: 'inbox', from: { name: 'A', address: 'a@x.test' }, to: [], cc: [], subject: '私信', body: '', at: ctx.now, read: false, attachments: [], links: [], submissions: [] } as any,
      { id: 'msg-shared-other', accountId: 'acc-shared-other', folder: 'inbox', from: { name: 'B', address: 'b@x.test' }, to: [], cc: [], subject: '他组邮件', body: '', at: ctx.now, read: false, attachments: [], links: [], submissions: [] } as any,
      { id: 'msg-shared-owned', accountId: 'acc-shared-owned', folder: 'inbox', from: { name: 'C', address: 'c@x.test' }, to: [], cc: [], subject: '本组邮件', body: '', at: ctx.now, read: false, attachments: [], links: [], submissions: [] } as any,
    );
    state.tasks.push(
      { id: 't-personal', title: '私人备忘', due: '2026-10-25', done: false, kind: 'personal', target: { view: 'workspace' }, assigneeIds: ['u-sales'] },
      { id: 't-mail-priv', title: '个人邮箱跟进', due: '2026-10-25', done: false, kind: 'email-follow-up', target: { view: 'emails', id: 'msg-personal' }, assigneeIds: ['u-sales'] },
      { id: 't-mail-other', title: '他组共享邮箱跟进', due: '2026-10-25', done: false, kind: 'email-follow-up', target: { view: 'emails', id: 'msg-shared-other' }, assigneeIds: ['u-sales'] },
      { id: 't-mail-owned', title: '交接共享邮箱跟进', due: '2026-10-25', done: false, kind: 'email-follow-up', target: { view: 'emails', id: 'msg-shared-owned' }, assigneeIds: ['u-sales'] },
    );

    state = applyMistCommand(state, {
      type: 'handover.account',
      payload: { fromUserId: 'u-sales', toUserId: 'u-succ', reason: '离职交接' },
    }, ctx).state;

    expect(state.tasks.find(t => t.id === 't-personal')?.assigneeIds).toEqual(['u-sales']);
    expect(state.tasks.find(t => t.id === 't-mail-priv')?.assigneeIds).toEqual(['u-sales']);
    expect(state.tasks.find(t => t.id === 't-mail-other')?.assigneeIds).toEqual(['u-sales']);
    expect(state.tasks.find(t => t.id === 't-mail-owned')?.assigneeIds).toEqual(['u-succ']);
  });

  it('N2 P1-6: 历史对账单按 asOf 准确还原发票 open 余额、重新纳回后结清发票与后核销水单', () => {
    const ctx = makeBaseContext();
    const state = createMistState(ctx, 'empty');
    state.customers.push({
      id: 'c-1', code: 'C1', name: 'Northstar Ltd', country: 'US', city: 'NYC', industry: '',
      owner: '林晓', ownerId: 'u-sales', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01',
    });
    // 发票在 10-01 签发 1000 USD；10-10 到账 400（10-25 才全额核销完，导致当前 open=0, remaining=0）
    state.invoices.push({
      id: 'inv-1', code: 'CI-HIST-1', orderId: '', customerId: 'c-1', customer: 'Northstar Ltd',
      currency: 'USD', amount: 1000, open: 0, issuedAt: '2026-10-01', due: '2026-11-01', financeStatus: 'confirmed',
    } as any);
    state.receipts.push(
      { id: 'rcpt-1', code: 'BR-HIST-1', date: '2026-10-10', payer: 'Northstar Ltd', amount: 400, remaining: 0, currency: 'USD', ref: 'R1', state: 'matched' },
      { id: 'rcpt-2', code: 'BR-HIST-2', date: '2026-10-25', payer: 'Northstar Ltd', amount: 600, remaining: 0, currency: 'USD', ref: 'R2', state: 'matched' },
    );
    state.allocations.push(
      { id: 'al-1', receiptId: 'rcpt-1', invoiceId: 'inv-1', amount: 400, currency: 'USD', createdAt: '2026-10-25T02:00:00Z', actor: '林晓' } as any,
      { id: 'al-2', receiptId: 'rcpt-2', invoiceId: 'inv-1', amount: 600, currency: 'USD', createdAt: '2026-10-25T02:00:00Z', actor: '林晓' } as any,
    );

    const hist = customerStatementContent(state, 'c-1', '2026-10-20');
    expect(hist.sections).toHaveLength(1);
    expect(hist.sections[0].lines).toHaveLength(1);
    expect(hist.sections[0].lines[0]).toMatchObject({ code: 'CI-HIST-1', amount: '1000.00', received: '0.00', open: '1000.00' });
    expect(hist.sections[0].unapplied).toHaveLength(1);
    expect(hist.sections[0].unapplied[0]).toMatchObject({ code: 'BR-HIST-1', amount: '400.00' });
    expect(hist.sections[0]).toMatchObject({ totalOpen: '1000.00', totalUnapplied: '400.00', net: '600.00' });

    // 10-30 核销完成后双方均结清
    expect(customerStatementContent(state, 'c-1', '2026-10-30').sections).toEqual([]);
  });

  it('N2 P1-7 & P2-12: 跨年拼单生成不冲突 CI 编号，且已归档/已放货提单不可覆写审计记录或篡改补料关联', () => {
    const ctx = makeBaseContext();
    const state = createMistState(ctx, 'empty');
    state.settings.companyProfile = { ...state.settings.companyProfile, legalName: '杭州测试有限公司', englishName: 'Hangzhou Test Co., Ltd.' } as any;
    state.customers.push({
      id: 'c-1', code: 'C1', name: 'Buyer Co', country: 'US', city: 'LA', industry: '',
      owner: '林晓', ownerId: 'u-sales', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2025-01-01',
    });
    state.orders.push(
      { id: 'o-25', code: 'SO-G-2025-001', type: 'garment', customerId: 'c-1', customer: 'Buyer Co', season: 'AW25', currency: 'USD', due: '2026-12-01', governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-25', paymentMethod: 'TT', incoterm: 'FOB', deliveryPlace: 'Shanghai', paymentNote: 'TT', confirmationFileIds: [], internalPurpose: '', receiver: '', depositPercent: 0, preShipmentPercent: 0 } } } as any,
      { id: 'o-26', code: 'SO-G-2026-001', type: 'garment', customerId: 'c-1', customer: 'Buyer Co', season: 'AW26', currency: 'USD', due: '2026-12-01', governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-26', paymentMethod: 'TT', incoterm: 'FOB', deliveryPlace: 'Shanghai', paymentNote: 'TT', confirmationFileIds: [], internalPurpose: '', receiver: '', depositPercent: 0, preShipmentPercent: 0 } } } as any,
    );
    state.orderLines.push(
      { id: 'l-25', orderId: 'o-25', name: '外套25', style: 'ST-25', qty: 100, unit: '件', price: 20, due: '2026-12-01', img: 'coat' } as any,
      { id: 'l-26', orderId: 'o-26', name: '外套26', style: 'ST-26', qty: 100, unit: '件', price: 25, due: '2026-12-01', img: 'coat' } as any,
    );
    state.fulfillment.shipments.push({
      id: 'shp-1', code: 'SHP-2026-001', customerId: 'c-1', customer: 'Buyer Co', state: 'booked', mode: 'sea',
      portOfLoading: 'Shanghai', portOfDischarge: 'Los Angeles', plannedDate: '2026-11-15',
      lines: [
        { orderId: 'o-25', lineId: 'l-25', quantity: 50, factoryConfirmedAt: ctx.now },
        { orderId: 'o-26', lineId: 'l-26', quantity: 50, factoryConfirmedAt: ctx.now },
      ],
    } as any);

    const ci25 = prepareShipmentDocumentSnapshot(state, { shipmentId: 'shp-1', type: 'CI', orderId: 'o-25', dueDate: '2026-12-15' }, ctx);
    const ci26 = prepareShipmentDocumentSnapshot(state, { shipmentId: 'shp-1', type: 'CI', orderId: 'o-26', dueDate: '2026-12-15' }, ctx);
    expect(ci25.snapshot.number).not.toBe(ci26.snapshot.number);
    expect(ci25.snapshot.number).toContain('2025-001');
    expect(ci26.snapshot.number).toContain('2026-001');

    // P2-12: 提单审计不可覆写 + 已归档/已放货冻结 siDocumentId
    state.fulfillment.documents.push(
      { id: 'doc-si', shipmentId: 'shp-1', type: 'SI', number: 'SI-001', status: 'issued', version: 1, orderId: '', fileIds: [] } as any,
      { id: 'doc-bl', shipmentId: 'shp-1', type: 'BL', number: 'BL-001', status: 'draft', version: 1, orderId: '', fileIds: [] } as any,
    );
    let next = applyMistCommand(state, {
      type: 'fulfillment.documents.bl',
      payload: { id: 'doc-bl', blNo: 'BL-001', kind: 'telex', siDocumentId: 'doc-si', confirmDraft: '核对收发货人无误' },
    }, ctx).state;
    // 禁止覆写已登记的草稿核对记录
    expect(() => applyMistCommand(next, {
      type: 'fulfillment.documents.bl',
      payload: { id: 'doc-bl', blNo: 'BL-001', kind: 'telex', confirmDraft: '篡改核对依据' },
    }, ctx)).toThrow('不能覆写');

    // 登记电放后禁止覆写放货记录，且禁止清空 siDocumentId
    next = applyMistCommand(next, {
      type: 'fulfillment.documents.bl',
      payload: { id: 'doc-bl', blNo: 'BL-001', kind: 'telex', release: '客户付清尾款电放' },
    }, ctx).state;
    expect(() => applyMistCommand(next, {
      type: 'fulfillment.documents.bl',
      payload: { id: 'doc-bl', blNo: 'BL-001', kind: 'telex', release: '篡改放货依据' },
    }, ctx)).toThrow('不能覆写');
    expect(() => applyMistCommand(next, {
      type: 'fulfillment.documents.bl',
      payload: { id: 'doc-bl', blNo: 'BL-001', kind: 'telex', siDocumentId: '' },
    }, ctx)).toThrow('不能修改或清空补料关联');
  });

  it('N2 P1-8: 订单取消通过时不误关已放行/已发料但 pct=0 的生产分支，并生成清理待办', () => {
    const ctx = makeBaseContext();
    let state = createMistState(ctx, 'empty');
    const run = (cmd: any, actor = ctx) => {
      const out = applyMistCommand(state, cmd, actor);
      state = out.state;
      return out.result;
    };
    state.customers.push({
      id: 'c-1', code: 'C1', name: '客户甲', country: '美国', city: '纽约', industry: '',
      owner: '林晓', ownerId: 'u-sales', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01',
    });
    state.files.push({ id: 'f-1', name: 'po.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k1', createdAt: ctx.now });
    const ordId = run({
      type: 'order.create',
      payload: {
        type: 'garment', customerId: 'c-1', season: 'AW26', currency: 'USD', due: '2026-12-01', ownerId: 'u-sales',
        governance: { kind: 'external', poNumber: 'PO-C-1', confirmationFileIds: ['f-1'], paymentMethod: 'TT', depositPercent: 0, preShipmentPercent: 0, paymentNote: 'OA', incoterm: 'FOB', deliveryPlace: '上海' },
        lines: [{ name: '风衣', style: 'TR-1', qty: 100, price: 30, unit: '件', img: 'coat', fulfillmentMode: 'full_package', cmtIncludedItems: [] }],
      },
    }).orderId!;
    run({ type: 'order.governance.submit', payload: { orderId: ordId } });
    run({ type: 'order.governance.decide', payload: { id: ordId, decision: 'approved', note: 'ok' } }, { ...ctx, actorId: 'u-mgr', actorName: '周经理' });

    const lineId = state.orderLines[0].id;
    state.productions.push(
      { id: 'p-idle', code: 'FUL-IDLE', orderId: ordId, lineId, order: state.orders[0].code, name: '未开工', factory: '厂A', qty: 50, pct: 0, col: 'cut', due: '2026-12-01', img: 'coat' },
      { id: 'p-released', code: 'FUL-REL', orderId: ordId, lineId, order: state.orders[0].code, name: '已放行未填进度', factory: '厂B', qty: 50, pct: 0, col: 'cut', due: '2026-12-01', img: 'coat' },
    );
    state.fulfillment.productionFacts.push({
      productionId: 'p-released', sizes: [], revision: 1,
      release: { at: ctx.now, actor: '林晓', note: '已发产前样放行' },
    });

    run({ type: 'order.governance.requestCancel', payload: { orderId: ordId, reason: '客户撤单' } });
    const cancelReview = getMistReviewTasks(state).find(t => t.id.startsWith('order-cancel:'))!;
    run({ type: 'order.governance.decide', payload: { id: cancelReview.entityId, decision: 'approved', note: '同意取消' } }, { ...ctx, actorId: 'u-mgr', actorName: '周经理' });

    expect(state.productions.find(p => p.id === 'p-idle')?.closed).toBeDefined();
    expect(state.productions.find(p => p.id === 'p-released')?.closed).toBeUndefined();
    expect(state.tasks.some(t => t.kind === `order-cancelled:${ordId}:production:p-released`)).toBe(true);
  });

  it('N2 P2-10: mistEmail 拒绝畸形 links/fileIds/unlink、封堵他邮草稿/发送私有附件、并在 retry 内复核邮箱状态', () => {
    const ctx = makeBaseContext();
    const state = createMistState(ctx, 'empty');
    state.files.push({ id: 'priv-draft-file', name: 'secret.pdf', mimeType: 'application/pdf', size: 10, storageKey: 's1', createdAt: ctx.now });
    state.email.accounts.push(
      { id: 'acc-mine', address: 'mine@example.test', displayName: '我方', kind: 'personal', ownerId: 'u-sales', ownerName: '林晓', memberIds: [], memberNames: [], aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false, credentialSet: true },
      { id: 'acc-other', address: 'other@example.test', displayName: '他人', kind: 'personal', ownerId: 'u-mgr', ownerName: '周经理', memberIds: [], memberNames: [], aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false, credentialSet: true },
    );
    state.email.drafts.push({
      id: 'd-other', accountId: 'acc-other', from: 'other@example.test', to: 'x@y.test', cc: '', bcc: '', subject: '机密', body: '', template: '', links: [], fileIds: ['priv-draft-file'], updatedAt: ctx.now,
    });
    state.email.messages.push({
      id: 'm-mine', accountId: 'acc-mine', folder: 'inbox', from: { name: 'X', address: 'x@y.test' }, to: [], cc: [], subject: 'Hi', body: '', at: ctx.now, read: false, attachments: [], links: [], submissions: [],
    } as any);

    // 1) 非数组 links / fileIds 返回领域校验错误而非 TypeError
    expect(() => applyMistCommand(state, {
      type: 'email.draft.save',
      payload: { input: { accountId: 'acc-mine', from: 'mine@example.test', to: 'a@b.test', cc: '', bcc: '', subject: 'S', body: 'B', template: '', links: 'bad' as any, fileIds: [] } },
    }, ctx)).toThrow('关联对象格式无效');
    expect(() => applyMistCommand(state, {
      type: 'email.unlink',
      payload: { id: 'm-mine', link: null as any },
    }, ctx)).toThrow('请指定要移除的关联对象');

    // 2) 他人不可见草稿中的私有附件不能挂进我方草稿
    expect(() => applyMistCommand(state, {
      type: 'email.draft.save',
      payload: { input: { accountId: 'acc-mine', from: 'mine@example.test', to: 'a@b.test', cc: '', bcc: '', subject: 'S', body: 'B', template: '', links: [], fileIds: ['priv-draft-file'] } },
    }, ctx)).toThrow('附件不在本公司');

    // 3) retry 发送在邮箱断连/移除后必须被拒绝
    state.email.sends.push({
      id: 'snd-1', accountId: 'acc-mine', requestKey: 'req-12345678', from: 'mine@example.test', to: 'a@b.test', cc: '', bcc: '',
      subject: 'Retry', body: 'B', template: '', links: [], fileIds: [], status: 'failed',
      recipients: [{ address: 'a@b.test', field: 'to', status: 'failed', reply: 'err', at: ctx.now }],
      attempts: [], createdAt: ctx.now, updatedAt: ctx.now, createdBy: '林晓', createdById: 'u-sales',
    } as any);
    state.email.accounts[0].connection = 'not_connected';
    expect(() => applyMistCommand(state, {
      type: 'email.server.send.begin',
      payload: { mode: 'retry', id: 'snd-1' },
    }, ctx)).toThrow('尚未完成凭据绑定');
  });

  it('N2 P2-13: 合并采购单不把单行 stageTerms 泄露为全单条款；贷项通知单更正重签版 <title> 显示真实版本号', () => {
    const mergedPoHtml = renderPurchaseDocumentHtml({
      code: 'PO-2026-MERGE',
      revision: 1,
      date: '2026-10-20',
      orderCode: 'SO-F-001 / SO-F-002',
      total: 3000,
      issuer: { legalName: '杭州竹语有限公司', englishName: 'Hangzhou Bamboo Co.' },
      supplier: { name: '示范染整厂' },
      contract: {
        kind: 'processing',
        currency: 'CNY',
        due: '2026-11-20',
        destination: '仓库',
        terms: '月结30天',
        description: '行1加工',
        quantity: 100,
        unit: '米',
        price: 10,
        stageTerms: { lossPercent: 5 },
      },
      lines: [
        { code: 'PO-1', orderCode: 'SO-F-001', description: '行1加工', quantity: 100, unit: '米', price: 10, amount: 1000, stageTerms: '约定加工损耗 5%（按出缸米数计费）' },
        { code: 'PO-2', orderCode: 'SO-F-002', description: '行2加工', quantity: 200, unit: '米', price: 10, amount: 2000, stageTerms: '约定加工损耗 8%（按出缸米数计费）' },
      ],
    } as any);
    expect(mergedPoHtml).toContain('约定加工损耗 5%');
    expect(mergedPoHtml).toContain('约定加工损耗 8%');
    // 不得在底部全单 .terms 区打印单行工序约定
    expect(mergedPoHtml).not.toContain('<b>工序约定：</b>');

    const cnHtml = renderCreditNoteHtml({
      code: 'CN-2026-0001',
      sourceVersion: 1,
      printRevision: 2,
      issueDate: '2026-10-20',
      sourceInvoiceCode: 'INV-001',
      orderCode: 'SO-001',
      claimCode: 'CLM-001',
      currency: 'USD',
      amount: 120,
      issuedBy: '财务主管',
      issuer: { legalName: '杭州竹语有限公司', address: '杭州' },
      customer: { name: 'Buyer Co', city: 'LA', country: 'US' },
      sourceLines: [{ kind: 'Allowance', amount: 120 }],
    } as any);
    expect(cnHtml).toContain('<title>CN-2026-0001 - Credit Note v2</title>');
    expect(cnHtml).toContain('Version 2');
  });
});
