import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from '../shared/mistWorkspace';
import { agentQuery } from './agentRead';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';
import { setCompanyAccountAccess } from '../admin/companyAccountLifecycle';
import { prepaymentTransferTargets } from '../shared/mistPayables';
import { assertOrderChangeAllowed } from '../shared/mistOrderChangeImpact';
import { createClaimReplacementOrder } from '../shared/mistClaimReplacement';
import { applyDevelopmentIncomingCommand, developmentIncomingReadKeys } from '../shared/mistDevelopmentIncoming';
import { applyDevelopmentReferenceCommand, developmentReferenceReadKeys } from '../shared/mistDevelopmentSampleReferences';
import { applyClaimInventoryCommand } from '../shared/mistClaimInventory';
import { applyGarmentMaterial, materialReadKeys } from '../shared/mistGarmentMaterials';
import type { TokenPayload } from '../auth/service';

function makeActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-admin-sales',
    username: 'admin_sales',
    displayName: '兼任管理员业务员',
    roles: ['sales'],
    permissions: ['orders:read', 'users:admin'],
    companyId: 'co-af2',
    ...overrides,
  } as TokenPayload;
}

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `af2-${++seq}`,
    now: '2026-12-28T04:00:00Z',
    actorId: 'u-boss',
    actorName: '主管',
    members: [
      { id: 'u-boss', name: '主管', role: '经理', active: true, groups: ['garment', 'fabric'] },
      { id: 'u-sales', name: '业务员甲', role: '业务员', active: true, groups: ['garment', 'fabric'] },
      { id: 'u-reviewer', name: '审批人', role: '经理', active: true, groups: ['garment', 'fabric'] },
    ],
    authority: {
      orderReviewerIds: { garment: ['u-reviewer'], fabric: ['u-reviewer'] },
      supplier: {},
    },
    can: () => true,
    ...overrides,
  };
}

describe('Wave AF2 backend auth, mail, finance, replacement and relation-hold guards', () => {
  it('AF2-01: users:admin without wildcard * cannot observe unrelated pending reviews via agentQuery', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'demo');
    const order = state.orders[0];
    order.governance = {
      ...(order.governance as any),
      status: 'pending',
      rounds: [
        {
          id: 'round-af2-1',
          kind: 'initial',
          status: 'pending',
          requesterId: 'u-sales',
          reviewerIds: ['u-reviewer'],
          submittedAt: '2026-12-28T03:00:00Z',
          reason: '主单审批',
          snapshot: {
            orderId: order.id,
            code: order.code,
            type: order.type,
            customerId: order.customerId,
            customer: order.customer,
            season: order.season,
            currency: order.currency,
            due: order.due,
            contract: order.governance!.contract,
            lines: state.orderLines.filter(l => l.orderId === order.id),
          },
        },
      ],
    };

    const companyAdminOnly = makeActor({ userId: 'u-hr-admin', permissions: ['orders:read', 'users:admin'] });
    const adminRes = agentQuery(state, companyAdminOnly, { type: 'pending_review' });
    expect(adminRes.results.some((r: any) => r.id === 'order:round-af2-1')).toBe(false);

    const superAdmin = makeActor({ userId: 'u-super', roles: ['owner'], permissions: ['*'] });
    const superRes = agentQuery(state, superAdmin, { type: 'pending_review' });
    expect(superRes.results.some((r: any) => r.id === 'order:round-af2-1')).toBe(true);
  });

  it('AF2-02: setCompanyAccountAccess removes userId from company.settings.administratorIds when disabling', async () => {
    const companyUpdate = vi.fn().mockResolvedValue({});
    const tx: any = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      companyMember: {
        findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
          if (where.companyId_userId.userId === 'u-target') {
            return {
              id: 'cm-target',
              status: 'active',
              company: { id: 'co-1', status: 'active', seatLimit: null, settings: { administratorIds: ['u-actor', 'u-target'], keepFlag: true } },
              user: { id: 'u-target', status: 'active', deletedAt: null, metadata: {} },
            };
          }
          return { id: 'cm-actor', status: 'active', user: { id: 'u-actor', status: 'active', deletedAt: null } };
        }),
        count: vi.fn().mockResolvedValue(2),
        update: vi.fn().mockResolvedValue({}),
      },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      department: { updateMany: vi.fn().mockResolvedValue({}) },
      team: { updateMany: vi.fn().mockResolvedValue({}) },
      teamMember: { updateMany: vi.fn().mockResolvedValue({}) },
      orderApprovalAuthority: { updateMany: vi.fn().mockResolvedValue({}) },
      userPermissionOverrides: { updateMany: vi.fn().mockResolvedValue({}) },
      company: { update: companyUpdate },
      userAccount: { update: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = { $transaction: async (fn: any) => fn(tx) };

    await setCompanyAccountAccess(prisma, { companyId: 'co-1', userId: 'u-target', actorId: 'u-actor', enabled: false });
    expect(companyUpdate).toHaveBeenCalledWith({
      where: { id: 'co-1' },
      data: { settings: { administratorIds: ['u-actor'], keepFlag: true } },
    });
  });

  it('AF2-03: calendar.save and task.save enforce emails:write, mailbox access, personal-only email calendar, and participant/assignee mailbox access on creation', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mist-af2-mail-'));
    try {
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      auth.users.get('owner')!.permissions = ['orders:read', 'emails:read', 'emails:write'];
      auth.users.get('other')!.permissions = ['orders:read', 'emails:read'];
      auth.users.set('writer-other', { active: true, permissions: ['orders:read', 'emails:read', 'emails:write'] });
      const repo = new MistRepository(db, contract, new MistPrivateFiles(dir), auth.authorize, () => new Date('2026-12-28T04:00:00Z'));
      const ownerActor = { ...testActor('owner'), roles: [], authorizationLoaded: true as const };
      const readerActor = { ...testActor('other'), roles: [], authorizationLoaded: true as const };
      const otherWriterActor = { ...testActor('writer-other'), roles: [], authorizationLoaded: true as const };

      const ws = await repo.create(ownerActor, { name: 'AF2 Mail Guard', seed: 'empty' });
      const st = db.workspaces.get(ws.id).state as MistState;
      st.memberIds = ['owner', 'other', 'writer-other'];
      st.members = [
        { userId: 'owner', name: 'owner', addedBy: 'owner', addedByName: 'owner', addedAt: '2026-12-28T00:00:00Z' },
        { userId: 'other', name: 'other', addedBy: 'owner', addedByName: 'owner', addedAt: '2026-12-28T00:00:00Z' },
        { userId: 'writer-other', name: 'writer-other', addedBy: 'owner', addedByName: 'owner', addedAt: '2026-12-28T00:00:00Z' },
      ] as any;
      st.email = {
        accounts: [{ id: 'priv-owner', label: 'Owner Priv', address: 'owner@example.test', kind: 'personal', ownerId: 'owner', ownerName: 'owner', memberIds: [], status: 'connected', createdAt: '2026-12-28T00:00:00Z' } as any],
        messages: [{ id: 'em-priv-1', accountId: 'priv-owner', folder: 'inbox', read: false, starred: false, from: { name: 'Buyer', address: 'buyer@example.test' }, to: [], cc: [], subject: 'Private', body: 'Private', at: '2026-12-28T01:00:00Z', attachments: [], links: [] } as any],
        drafts: [], sends: [], templates: [],
      };
      const exec = (subject: any, command: MistCommand, reqId: string) =>
        repo.execute(subject, ws.id, { requestId: reqId, expectedRevision: db.workspaces.get(ws.id).revision, command });

      // 1. emails:read-only member cannot create email-targeted calendar or task
      await expect(exec(readerActor, { type: 'calendar.save', payload: { title: '偷挂', date: '2026-12-29', time: '10:00', note: '', personal: true, target: { view: 'emails', id: 'em-priv-1' } } } as any, 'af2-m1')).rejects.toMatchObject({ status: 403 });
      await expect(exec(readerActor, { type: 'task.save', payload: { title: '偷挂待办', due: '2026-12-29', target: { view: 'emails', id: 'em-priv-1' } } } as any, 'af2-m2')).rejects.toMatchObject({ status: 403 });

      // 2. emails:write member without access to owner's private mailbox cannot link that email
      await expect(exec(otherWriterActor, { type: 'calendar.save', payload: { title: '跨箱', date: '2026-12-29', time: '10:00', note: '', personal: true, target: { view: 'emails', id: 'em-priv-1' } } } as any, 'af2-m3')).rejects.toMatchObject({ status: 403 });
      await expect(exec(otherWriterActor, { type: 'task.save', payload: { title: '跨箱待办', due: '2026-12-29', target: { view: 'emails', id: 'em-priv-1' } } } as any, 'af2-m4')).rejects.toMatchObject({ status: 403 });

      // 3. Mailbox owner cannot create shared calendar event for email, nor invite/assign someone without mailbox access
      await expect(exec(ownerActor, { type: 'calendar.save', payload: { title: '共享泄漏', date: '2026-12-29', time: '10:00', note: '', personal: false, target: { view: 'emails', id: 'em-priv-1' } } } as any, 'af2-m5')).rejects.toMatchObject({ status: 403 });
      await expect(exec(ownerActor, { type: 'calendar.save', payload: { title: '拉人泄漏', date: '2026-12-29', time: '10:00', note: '', personal: true, participantIds: ['other'], target: { view: 'emails', id: 'em-priv-1' } } } as any, 'af2-m6')).rejects.toMatchObject({ status: 422 });
      await expect(exec(ownerActor, { type: 'task.save', payload: { title: '跨人指派泄漏', due: '2026-12-29', assigneeId: 'other', target: { view: 'emails', id: 'em-priv-1' } } } as any, 'af2-m7')).rejects.toMatchObject({ status: 422 });

      // 4. Owner creating personal email calendar & self task succeeds
      await exec(ownerActor, { type: 'calendar.save', payload: { title: '本人邮件跟进', date: '2026-12-29', time: '10:00', note: '', personal: true, target: { view: 'emails', id: 'em-priv-1' } } } as any, 'af2-m8');
      expect((db.workspaces.get(ws.id).state as MistState).calendar.some(c => c.title === '本人邮件跟进')).toBe(true);
      await exec(ownerActor, { type: 'task.save', payload: { title: '本人邮件待办', due: '2026-12-29', target: { view: 'emails', id: 'em-priv-1' } } } as any, 'af2-m9');
      expect((db.workspaces.get(ws.id).state as MistState).tasks.some(t => t.title === '本人邮件待办')).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('AF2-04: prepaymentTransferTargets excludes cancelled-order POs and transfer/cancel enforce target contract net room', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'demo');
    const supplier = state.market.suppliers[0];
    const openOrder = state.orders[0];
    const cancelledOrder = { ...state.orders[0], id: 'ord-cancelled-af2', code: 'SO-G-26-999', governance: { ...(state.orders[0].governance as any), status: 'cancelled' } };
    state.orders.push(cancelledOrder as any);

    const srcPo: any = {
      id: 'po-src-af2', code: 'PO-SRC-AF2', orderId: openOrder.id, lineId: state.orderLines[0].id,
      kind: 'material', supplierId: supplier.id, supplier: supplier.name, currency: 'CNY',
      quantity: 100, price: 100, amount: 10000, state: 'approved', description: 'Source PO',
    };
    const smallTargetPo: any = {
      id: 'po-small-af2', code: 'PO-SMALL-AF2', orderId: openOrder.id, lineId: state.orderLines[0].id,
      kind: 'material', supplierId: supplier.id, supplier: supplier.name, currency: 'CNY',
      quantity: 10, price: 100, amount: 1000, state: 'approved', description: 'Small target PO',
    };
    const cancelledOrderPo: any = {
      id: 'po-cancel-ord-af2', code: 'PO-CANCORD-AF2', orderId: cancelledOrder.id, lineId: state.orderLines[0].id,
      kind: 'material', supplierId: supplier.id, supplier: supplier.name, currency: 'CNY',
      quantity: 200, price: 100, amount: 20000, state: 'approved', description: 'Cancelled order PO',
    };
    state.fulfillment.purchases.push(srcPo, smallTargetPo, cancelledOrderPo);

    // Cancelled-order PO is excluded from transfer targets
    const targets = prepaymentTransferTargets(state, srcPo.id).map(t => t.id);
    expect(targets).toContain(smallTargetPo.id);
    expect(targets).not.toContain(cancelledOrderPo.id);

    // Give srcPo 3,000 CNY prepayment
    state.payables!.payments.push({
      id: 'spay-af2-1', paymentId: 'pay-af2-1', code: 'PAY-AF2-1', supplierId: supplier.id, supplier: supplier.name,
      date: '2026-12-20', amount: 3000, currency: 'CNY', reference: 'REF-AF2-1', fileIds: [], note: '',
      createdAt: '2026-12-20T01:00:00Z', actor: '财务', actorId: 'u-boss', purpose: 'prepayment', purchaseId: srcPo.id,
    } as any);

    // Cancelling srcPo with transfer of 3,000 CNY into 1,000 CNY smallTargetPo must fail
    expect(() => applyMistCommand(state, {
      type: 'payable.purchase.cancel',
      payload: { purchaseId: srcPo.id, reason: '不再采购', prepayment: 'transfer', targetPurchaseId: smallTargetPo.id },
    }, ctx)).toThrow(/剩余可承接预付空间/);

    // Mark srcPo cancelled with refund, then attempt direct transfer of 1,500 CNY (> 1,000 room) -> must fail
    srcPo.state = 'cancelled';
    srcPo.cancellation = { at: ctx.now, actor: ctx.actorName, actorId: ctx.actorId, reason: '取消', prepaid: 3000, prepayment: 'refund' };
    expect(() => applyMistCommand(state, {
      type: 'payable.prepayment.transfer',
      payload: { purchaseId: srcPo.id, targetPurchaseId: smallTargetPo.id, amount: 1500, reason: '超额转抵' },
    }, ctx)).toThrow(/剩余可承接预付空间/);

    // Transfer within room (800 <= 1,000) succeeds
    const okRes = applyMistCommand(state, {
      type: 'payable.prepayment.transfer',
      payload: { purchaseId: srcPo.id, targetPurchaseId: smallTargetPo.id, amount: 800, reason: '合理转抵' },
    }, ctx);
    expect(okRes.result.id).toBeTruthy();
  });

  it('AF2-05: assertOrderChangeAllowed blocks currency change when Draft invoiceDrafts exist (while leaving funded amendment decision boundary intact)', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'demo');
    const order = state.orders[0];
    state.invoices = state.invoices.filter(i => i.orderId !== order.id);
    state.letterOfCredits = [];
    const lines = state.orderLines.filter(l => l.orderId === order.id).map(l => ({ id: l.id, name: l.name, style: l.style, unit: l.unit, qty: l.qty }));
    const nextCurrency = order.currency === 'USD' ? 'EUR' : 'USD';

    // Draft invoiceDraft blocks currency change before mis-issuing under the new currency
    state.platform!.invoiceDrafts = [{ id: 'idraft-1', orderId: order.id, amount: 100, due: '2027-01-10', note: '', state: 'Draft' } as any];
    expect(() => assertOrderChangeAllowed(state, order, lines, nextCurrency)).toThrow(/未签发发票草稿/);
  });

  it('AF2-06: createClaimReplacementOrder & order.governance.submit succeed even if original product/version was archived', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'demo');
    const order = state.orders.find(o => o.customerId && state.customers.some(c => c.id === o.customerId))!;
    const line = state.orderLines.find(l => l.orderId === order.id)!;
    const product = state.market.products.find(p => p.category === order.type) || state.market.products[0];
    product.category = order.type;
    product.status = 'archived';
    delete (product as any).sourceDevId;
    delete (product as any).sourceVersionId;
    (line as any).sourceProductId = product.id;
    delete (line as any).sourceDevId;
    delete (line as any).sourceVersionId;

    state.files.push({ id: 'file-claim-af2', name: 'confirm.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k-af2', createdAt: ctx.now });
    const claimId = 'clm-af2-1', dispId = 'disp-af2-1', goodsId = 'cg-af2-1';
    const goodsSource = { orderId: order.id, lineId: line.id, customerId: order.customerId, style: line.style, name: line.name, unit: line.unit, currency: order.currency, quantity: 5 };
    const snap = JSON.stringify({ kind: 'Replace', amount: 0, quantity: 5, unit: line.unit, destination: 'Scrap', basis: '换货补发', goodsSource });
    state.platform!.claimGoods.push({ id: goodsId, claimId, dispositionId: dispId, destination: 'Scrap', quantity: 5, state: 'Received', events: [] } as any);
    state.platform!.claims.push({
      id: claimId, code: 'CLM-AF2-1', orderId: order.id, customerId: order.customerId, state: 'Open', fileIds: ['file-claim-af2'],
      dispositions: [{
        id: dispId, kind: 'Replace', state: 'Executed', reviewDecision: 'approved', amount: 0, quantity: 5, unit: line.unit,
        returnDisposition: 'Scrap', basis: '换货补发', goodsId, goodsSource, fileIds: ['file-claim-af2'],
        requesterId: 'u-sales', reviewerId: 'u-reviewer', submittedAt: '2026-12-27T01:00:00Z', snapshot: snap,
      }],
    } as any);

    const created = createClaimReplacementOrder(state, { id: dispId, due: '2027-02-01', incoterm: 'FOB', deliveryPlace: 'Shanghai', confirmationFileIds: ['file-claim-af2'] }, ctx);
    expect(created.orderId).toBeTruthy();

    // Submit the replacement order for governance approval — must not fail on archived original product!
    const submitted = applyMistCommand(state, { type: 'order.governance.submit', payload: { orderId: created.orderId! } }, ctx);
    expect(submitted.result.reviewId).toBeTruthy();
  });

  it('AF2-07: platform.fabricCost.material.save blocks renaming fiberKey when referenced by active standard without backup', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'demo');
    state.platform!.fabricCostMaterials = [
      { id: 'mat-af2-1', name: '澳毛', fiberKey: 'wool', pricePerKg: 95, isSpecialFiber: false, updatedAt: ctx.now, updatedBy: '主管' } as any,
    ];
    state.platform!.fabricCostStandards = [
      {
        id: 'std-af2-1', supplierName: '精纺厂', version: 1, active: true, effectiveFrom: '2026-01-01',
        baseFeeMatrix: { primaryFiberKeys: ['wool'], rules: [] },
        orderTiers: [], specialBlendAddons: [], seriesAddons: [], finishAddons: [], selvedgeTextFee: 0,
      } as any,
    ];

    expect(() => applyMistCommand(state, {
      type: 'platform.fabricCost.material.save',
      payload: { id: 'mat-af2-1', name: '澳毛', fiberKey: 'cotton', pricePerKg: 95, isSpecialFiber: false },
    }, ctx)).toThrow(/正被启用中的核价标准.*引用/);
  });

  it('AF2-08, AF2-09 & AF2-10: relationHoldReason blocks incoming/reference/claim-repair dispatch and trim offer freeze (plus readKeys include k:relations)', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'demo');
    const supplier = state.market.suppliers.find(s => s.status === 'active')!;
    supplier.type = '成衣厂';
    // Freeze supplier relation
    const rel = state.market.relations.find(r => r.supplierId === supplier.id);
    if (rel) {
      rel.hold = { at: ctx.now, actor: '主管', reason: '合规冻结测试' } as any;
    } else {
      state.market.relations.push({ id: 'rel-held-af2', category: 'Supplier', name: supplier.name, supplierId: supplier.id, country: 'CN', address: '', aliases: [], contacts: [], note: '', fileIds: [], status: 'active', hold: { at: ctx.now, actor: '主管', reason: '合规冻结测试' } } as any);
    }

    // Pick a garment dev (or ensure domain is garment) so AF2-10 reaches offer freeze
    const dev = state.devs.find(d => d.values?.domain !== 'fabric') || state.devs[0];
    (dev.values as any).domain = 'garment';
    const ver = state.versions.find(v => v.devId === dev.id)!;
    ver.task = { assignedAt: ctx.now } as any;
    ver.factoryId = supplier.id;
    delete (ver as any).minor;
    delete (ver as any).archivedAt;
    delete (ver as any).qcDecision;
    const incomingCmd = {
      type: 'development.incoming.dispatch' as const,
      payload: { devId: dev.id, taskVersionId: ver.id, items: [{ sampleId: 's-1', quantity: 1, sourceLocation: 'A' }], sentAt: '2026-12-28', returnExpected: false, delivery: { kind: 'handover' as const, recipient: '张', address: '厂址', evidence: '交接单' }, postage: { amount: 0, currency: 'CNY', zeroReason: '自送' }, note: '' },
    };
    expect(() => applyDevelopmentIncomingCommand(state, incomingCmd, ctx)).toThrow(/冻结/);
    expect(developmentIncomingReadKeys(state, incomingCmd)).toContainEqual(['k:market', 'k:relations']);

    // AF2-08b: development.reference.dispatch
    const refCmd = {
      type: 'development.reference.dispatch' as const,
      payload: { devId: dev.id, taskVersionId: ver.id, items: [{ referenceId: 'ref-1', quantity: 1, sourceLocation: 'A' }], sentAt: '2026-12-28', expectedReturn: '2027-01-10', delivery: { kind: 'handover' as const, recipient: '张', address: '厂址', evidence: '交接单' }, postage: { amount: 0, currency: 'CNY', zeroReason: '自送' }, note: '' },
    };
    expect(() => applyDevelopmentReferenceCommand(state, refCmd, ctx)).toThrow(/冻结/);
    expect(developmentReferenceReadKeys(state, refCmd)).toContainEqual(['k:market', 'k:relations']);

    // AF2-10: development.material.add offer freeze
    const trimProd: any = {
      id: 'trim-af2-1', sku: 'TRM-AF2-1', name: '牛角扣', category: 'trimming', status: 'active',
      supplierCode: '', composition: '', specification: '20mm', color: '棕', unit: '颗', specs: {}, fileIds: [],
      sources: [{ supplierId: supplier.id, supplierCode: 'S1', price: '1.2', currency: 'CNY', moq: '100', leadDays: 7, quoteTerms: { quotedAt: '2026-12-01', priceUnit: '颗', taxIncluded: true } }],
    };
    state.market.products.push(trimProd);
    delete (ver as any).returnedAt;
    delete (ver as any).qc;
    ver.confirmations = [];
    delete (dev as any).closure;
    delete (dev as any).billing;
    const matCmd = {
      type: 'development.material.add' as const,
      payload: { devId: dev.id, versionId: ver.id, nature: 'existing' as const, productId: trimProd.id, offerSupplierId: supplier.id, position: '前门襟', specification: '20mm', color: '棕', perPiece: '4', unit: '颗', provider: 'company' as const, colorMode: 'specified' as const, colorReference: '' },
    };
    expect(() => applyGarmentMaterial(state, matCmd, ctx)).toThrow(/冻结/);
    expect(materialReadKeys(state, matCmd)).toContainEqual(['k:market', 'k:relations']);

    // AF2-09: fulfillment.claimInventory.repair.dispatch
    state.files.push({ id: 'file-rep-af2', name: 'rep.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k-rep', createdAt: ctx.now });
    const homeWh = { id: 'wh-home-af2', code: 'WH-H', name: '主仓', address: '上海', active: true, custodian: 'company', createdAt: ctx.now, updatedAt: ctx.now };
    const extWh = { id: 'wh-ext-af2', code: 'WH-E', name: '外修点', address: '苏州', active: true, custodian: 'supplier', supplierId: supplier.id, createdAt: ctx.now, updatedAt: ctx.now };
    const order = state.orders[0];
    const line = state.orderLines.find(l => l.orderId === order.id)!;
    const goodsSource = { orderId: order.id, lineId: line.id, customerId: order.customerId, style: line.style, name: line.name, unit: line.unit, currency: order.currency, quantity: 3 };
    const repSnap = JSON.stringify({ kind: 'Repair', amount: 0, quantity: 3, unit: line.unit, destination: 'Repair', basis: '返修', goodsSource });
    state.fulfillment.stock.push({ id: 'stk-af2', sku: line.style, name: line.name, unit: line.unit, warehouseId: homeWh.id, location: 'A1', onHand: 3, locked: 3, reservations: [] } as any);
    state.platform!.claimGoods.push({ id: 'cg-rep-af2', claimId: 'clm-rep-af2', dispositionId: 'disp-rep-af2', destination: 'Repair', quantity: 3, state: 'Repairing', source: { ...goodsSource, claimId: 'clm-rep-af2', dispositionId: 'disp-rep-af2', invoiceId: 'inv-rep-af2', documentId: 'doc-rep-af2', sourceQuantity: 3 }, events: [] } as any);
    state.platform!.claims.push({
      id: 'clm-rep-af2', code: 'CLM-REP-AF2', orderId: order.id, invoiceId: 'inv-rep-af2', customerId: order.customerId, state: 'Open', fileIds: ['file-rep-af2'],
      dispositions: [{
        id: 'disp-rep-af2', kind: 'Repair', state: 'Executed', reviewDecision: 'approved', amount: 0, quantity: 3, unit: line.unit,
        returnDisposition: 'Repair', basis: '返修', goodsId: 'cg-rep-af2',
        goodsSource: { ...goodsSource, claimId: 'clm-rep-af2', dispositionId: 'disp-rep-af2', invoiceId: 'inv-rep-af2', documentId: 'doc-rep-af2', sourceQuantity: 3 },
        fileIds: ['file-rep-af2'], requesterId: 'u-sales', reviewerId: 'u-reviewer', submittedAt: '2026-12-27T01:00:00Z',
        snapshot: JSON.stringify({ kind: 'Repair', amount: 0, quantity: 3, unit: line.unit, destination: 'Repair', basis: '返修', goodsSource: { ...goodsSource, claimId: 'clm-rep-af2', dispositionId: 'disp-rep-af2', invoiceId: 'inv-rep-af2', documentId: 'doc-rep-af2', sourceQuantity: 3 } }),
      }],
    } as any);
    (state.fulfillment as any).claimInventory = {
      warehouses: [homeWh, extWh],
      returnReceipts: [],
      receivedRecords: [{
        id: 'rec-af2', returnReceiptId: 'rr-1', goodsId: 'cg-rep-af2', stockId: 'stk-af2', source: goodsSource,
        quantity: 3, unit: line.unit, warehouseId: homeWh.id, batchNumber: 'B1', location: 'A1',
        ownership: 'Transferred', ownerCustomerId: order.customerId, ownershipDate: '2026-12-20',
        ownershipEvidence: '客户退回', receivedAt: '2026-12-20', basis: '签收', fileIds: ['file-rep-af2'],
        at: ctx.now, actorId: 'u-boss', actor: '主管', inboundMovementId: 'm1', holdMovementId: 'm2',
      }],
    };
    void repSnap;
    expect(() => applyClaimInventoryCommand(state, {
      type: 'fulfillment.claimInventory.repair.dispatch',
      payload: { goodsId: 'cg-rep-af2', receivedEventId: 'rec-af2', supplierId: supplier.id, warehouseId: extWh.id, location: '修补区', date: '2026-12-28', recipient: '厂长', reference: 'OUT-AF2', basis: '外修交接', fileIds: ['file-rep-af2'] },
    }, ctx)).toThrow(/冻结/);
  });

  it('AF2-11: market.lead.convertToCrm blocks converting a lead into an archived customer', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'demo');
    const customer = state.customers[0];
    const rel = state.market.relations.find(r => r.customerId === customer.id);
    if (rel) rel.status = 'archived';
    else state.market.relations.push({ id: 'rel-arch-af2', category: 'Customer', name: customer.name, customerId: customer.id, country: 'US', address: '', aliases: [], contacts: [], note: '', fileIds: [], status: 'archived' } as any);
    const leadId = 'lead-af2-1';
    state.market.leads.push({
      id: leadId, code: 'LD-AF2-1', source: 'show', parentId: 'show-1', name: '联系人', company: customer.name,
      email: 'a@example.com', phone: '123', demand: '秋季大衣', currency: 'USD', status: 'New',
      ownerId: 'u-sales', owner: '业务员甲', createdAt: ctx.now, updatedAt: ctx.now,
    } as any);

    expect(() => applyMistCommand(state, {
      type: 'market.lead.convertToCrm',
      payload: { id: leadId, customerId: customer.id },
    }, ctx)).toThrow(/客户已停用/);
  });
});
