import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistState } from '../shared/mistWorkspace';
import { applyPlatformCommand } from '../shared/mistPlatform';
import { applyEmailCommand } from '../shared/mistEmail';
import { applyPayablesCommand } from '../shared/mistPayables';
import { currentCompanyId, runWithCompanyContext } from '../auth/requestCompanyContext';
import { companyHrClient } from '../hr/companyClient';
import { createModuleAuthGuard } from '../auth/moduleGuard';
import { createRelationServiceV2 } from '../relations/relationServiceV2';
import { moqActorHasScope, MOQ_CONFIG_WRITE_SCOPE } from '../moq/moqConfigService';
import { createAdminRouter } from '../admin/route';
import { supplierAuthorityScope } from '../procurement/supplierCommitmentAuthority';
import { orderApprovalCompanyScope } from '../orders/orderMainApprovalService';
import { assertFabricSealEligible } from '../development/fabricBatchHistory';
import { readOrderMainRejection, readOrderMainWithdrawal } from '../orders/orderMainApprovalEvidence';
import { buildDailyBriefFacts } from './dailyBrief';
import { agentGet } from './agentRead';
import { readableCommand } from './agentAuditRead';
import { erpReadKeys } from './repository';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import type { TokenPayload } from '../auth/service';

function makeActor(perms: string[], extra: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-cf2',
    email: 'tester-cf2@example.test',
    displayName: '合成测试员',
    roles: [],
    roleIds: [],
    permissions: perms as any,
    departmentIds: [],
    authorizationLoaded: true,
    ...extra,
  };
}

function makeCtx(perms: string[] = ['relations:read', 'relations:write', 'suppliers:read', 'suppliers:write', 'products:read', 'products:write', 'bom:write', 'invoices:write', 'vouchers:write', 'emails:write']) {
  const set = new Set(perms);
  let seq = 1;
  return {
    now: '2026-07-01T08:00:00.000Z',
    actorId: 'u-cf2',
    actorName: '合成测试员',
    id: () => `cf2-id-${seq++}`,
    can: (scope: string) => set.has(scope),
  };
}

describe('Wave CF2: Tenant/Unbound, Audit Bounded Read, DailyBrief/AgentRead/AuditRead Masking, Cancelled Dev BOM, Email Atomicity, ReadKeys & Caps', () => {
  it('CF2-01: blank/whitespace/unbound companyId fails closed across HR companyClient, auth moduleGuard, relationServiceV2, moqConfigService & admin route', async () => {
    // 1. HR companyClient fails closed on whitespace-only companyId
    const deptFindMany = vi.fn().mockResolvedValue([]);
    const hrDb = companyHrClient({ department: { findMany: deptFindMany } } as any);
    await runWithCompanyContext('   ', async () => {
      await expect(hrDb.department.findMany()).rejects.toMatchObject({ code: 'TENANT_ROUTE_UNAVAILABLE' });
    });
    expect(deptFindMany).not.toHaveBeenCalled();

    // 2. auth moduleGuard normalizes whitespace companyId to null (unbound fail-closed)
    let seenCompany: string | null | undefined = 'unset';
    const appGuard = express();
    appGuard.use(createModuleAuthGuard({
      requireAuth: false,
      devActorFactory: () => makeActor(['orders:read'], { companyId: '   ' }),
    }));
    appGuard.get('/probe', (_req, res) => {
      seenCompany = currentCompanyId();
      res.json({ ok: true });
    });
    await request(appGuard).get('/probe').expect(200);
    expect(seenCompany).toBeNull();

    // 3. relationServiceV2 teamId filter fails closed on whitespace companyId
    const teamDataGrantFindMany = vi.fn().mockResolvedValue([]);
    const relPrisma = new Proxy(
      {
        teamDataGrant: { findMany: teamDataGrantFindMany },
        relation: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
      } as Record<string, any>,
      {
        get(target, prop: string) {
          if (prop in target) return target[prop];
          return {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
            findUnique: vi.fn().mockResolvedValue(null),
            count: vi.fn().mockResolvedValue(0),
          };
        },
      },
    );
    const relSvc = createRelationServiceV2(relPrisma as any);
    await runWithCompanyContext('   ', async () => {
      const res = await relSvc.listRelations(makeActor(['relations:read'], { roles: ['owner'] }), { teamId: 'team-1' });
      expect(res.ok ? res.data.items : []).toEqual([]);
      expect(teamDataGrantFindMany).not.toHaveBeenCalled();
    });

    // 4. moqActorHasScope fails closed on unbound null / blank ALS and blank actor.companyId
    const moqActor = makeActor([MOQ_CONFIG_WRITE_SCOPE], { companyId: 'co-a' });
    runWithCompanyContext(null, () => {
      expect(moqActorHasScope(moqActor, MOQ_CONFIG_WRITE_SCOPE)).toBe(false);
    });
    runWithCompanyContext('   ', () => {
      expect(moqActorHasScope(moqActor, MOQ_CONFIG_WRITE_SCOPE)).toBe(false);
    });
    expect(moqActorHasScope(makeActor([MOQ_CONFIG_WRITE_SCOPE], { companyId: '   ' }), MOQ_CONFIG_WRITE_SCOPE)).toBe(false);
    runWithCompanyContext(' co-a ', () => {
      expect(moqActorHasScope(moqActor, MOQ_CONFIG_WRITE_SCOPE)).toBe(true);
    });

    // 5. admin route rejects whitespace-only companyId on actor
    const adminApp = express();
    adminApp.use(express.json());
    adminApp.use((req, _res, next) => {
      (req as any).actor = makeActor(['users:admin', 'users:read'], { companyId: '   ' });
      next();
    });
    adminApp.use('/api/admin', createAdminRouter({ prisma: {} as any, requireAuth: false }));
    const adminRes = await request(adminApp).get('/api/admin/users');
    expect(adminRes.status).toBe(403);
    expect(adminRes.body.error).toBe('COMPANY_SELECTION_REQUIRED');
  });

  it('CF2-02: supplierAuthorityScope and orderApprovalCompanyScope fail closed 403 on rawCtx === null and null-downgrade while preserving rawCtx === undefined', () => {
    // Legacy single-tenant outside ALS still resolves to global/null
    expect(supplierAuthorityScope(undefined)).toEqual({ companyId: null, scope: 'global' });
    expect(orderApprovalCompanyScope(undefined)).toBeNull();

    // Explicitly unbound multi-tenant session (rawCtx === null) MUST fail closed 403
    runWithCompanyContext(null, () => {
      expect(() => supplierAuthorityScope(undefined)).toThrow(/请求公司上下文无效/);
      expect(() => supplierAuthorityScope('co-a')).toThrow(/请求公司上下文无效/);
      expect(() => orderApprovalCompanyScope(undefined)).toThrow(/请求公司上下文无效/);
      expect(() => orderApprovalCompanyScope('co-a')).toThrow(/请求公司上下文无效/);
    });

    // Active tenant session cannot downgrade to null/global
    runWithCompanyContext('co-a', () => {
      expect(() => supplierAuthorityScope(null)).toThrow(/跨公司会话/);
      expect(() => orderApprovalCompanyScope(null)).toThrow(/跨公司上下文/);
      expect(supplierAuthorityScope(undefined)).toEqual({ companyId: 'co-a', scope: 'company:co-a' });
      expect(orderApprovalCompanyScope(undefined)).toBe('co-a');
    });
  });

  it('CF2-03: assertFabricSealEligible trims unknownActorClaim & rejects spoofed actorId; readOrderMainRejection & readOrderMainWithdrawal use bounded findMany(take:50) + newest-valid', async () => {
    // 1. assertFabricSealEligible rejects mismatched direct actorId & accepts trimmed unknownActorClaim
    const snapshot = { status: 'approved', qcStatus: 'passed', customerConfirmed: true };
    const seal = { id: 'seal-1', developmentCaseId: 'dev-1', status: 'confirmed' };
    const batch = {
      id: 'b-1',
      developmentCaseId: 'dev-1',
      round: 1,
      status: 'approved',
      approvedAt: '2026-07-01T07:00:00Z',
      approvedBy: 'u-sealer',
      sampleVersionId: null,
      attachments: {
        fabricHistory: {
          schemaVersion: 1,
          revision: 1,
          events: [
            { id: 'ev-1', kind: 'seal', round: 1, auditId: 'aud-seal-1', actorId: 'u-sealer', before: snapshot, after: { sealId: 'seal-1' } },
          ],
        },
      },
    };
    const badDb: any = {
      sealSampleBatch: { findMany: vi.fn().mockResolvedValue([{ sampleBatchId: 'b-1' }]) },
      sampleBatch: { findMany: vi.fn().mockResolvedValue([batch]) },
      auditLog: {
        findFirst: vi.fn()
          .mockResolvedValueOnce({ id: 'aud-seal-1', actorId: 'u-other', detail: { after: { batchFacts: [{ batchId: 'b-1', snapshot }] } } })
          .mockResolvedValueOnce({ id: 'aud-seal-1', actorId: SYSTEM_AUDIT_ACTOR, detail: { unknownActorClaim: ' u-sealer ', after: { batchFacts: [{ batchId: 'b-1', snapshot }] } } }),
      },
    };
    await expect(assertFabricSealEligible(badDb, seal)).resolves.toBeUndefined();

    // 2. readOrderMainRejection passes orderBy + take: 50 and picks newest valid trimmed actor
    const rejFindMany = vi.fn().mockResolvedValue([
      { id: 'a1', actorId: ' u-rev ', createdAt: new Date('2026-07-01T08:00:00Z'), detail: { after: { rejectionReason: '旧退回', requestedChanges: '旧改' } } },
      { id: 'a2', actorId: SYSTEM_AUDIT_ACTOR, createdAt: new Date('2026-07-02T08:00:00Z'), detail: { unknownActorClaim: ' u-rev ', after: { rejectionReason: '最新退回', requestedChanges: '最新改' } } },
    ]);
    const rej = await readOrderMainRejection({ auditLog: { findMany: rejFindMany } }, { id: 'apr-1', status: 'rejected', reviewerId: 'u-rev' });
    expect(rejFindMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 51,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(rej).toEqual({ rejectionReason: '最新退回', requestedChanges: '最新改' });

    // 3. readOrderMainWithdrawal passes orderBy + take: 50 and picks newest valid row
    const wdFindMany = vi.fn().mockResolvedValue([
      { id: 'w-invalid', actorId: 'u-spoof', createdAt: new Date('2026-07-03T08:00:00Z'), detail: { after: { withdrawnBy: 'u-real', reason: '伪造', commandAck: { approvalId: 'apr-2', actorId: 'u-real', status: 'cancelled' } } } },
      { id: 'w-ok', actorId: SYSTEM_AUDIT_ACTOR, createdAt: new Date('2026-07-02T08:00:00Z'), detail: { unknownActorClaim: ' u-real ', after: { withdrawnBy: 'u-real', reason: '业务主动撤回', commandAck: { approvalId: 'apr-2', actorId: 'u-real', status: 'cancelled' } } } },
    ]);
    const wd = await readOrderMainWithdrawal({ auditLog: { findMany: wdFindMany } }, { id: 'apr-2', status: 'cancelled' });
    expect(wdFindMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 51,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(wd.withdrawnBy).toBe('u-real');
    expect(wd.withdrawalReason).toBe('业务主动撤回');
  });

  it('CF2-04: dailyBrief gates customer & payer mentions across orders, shipments, invoices & receipts when relations:read is absent', () => {
    const state = createMistState(makeCtx(), 'empty');
    state.orders.push(
      { id: 'o-pend', code: 'SO-PEND-1', customerId: 'c1', customer: '星河服饰', ownerId: 'u-cf2', state: '待审批', governance: { status: 'pending', contract: { kind: 'external' } } } as any,
      { id: 'o-act', code: 'SO-ACT-1', customerId: 'c1', customer: '星河服饰', ownerId: 'u-cf2', state: '生产中', governance: { status: 'approved', contract: { kind: 'external' } } } as any,
    );
    state.fulfillment.shipments.push(
      { id: 'sh-1', code: 'SHP-CF2-1', customer: '星河服饰', state: 'preparing', handoff: { at: '2026-07-01' }, plannedDate: '2026-07-03', lines: [] } as any,
    );
    state.invoices.push(
      { id: 'inv-1', code: 'INV-CF2-1', customer: '星河服饰', open: 5000, amount: 5000, currency: 'USD', due: '2026-06-15', status: 'confirmed' } as any,
    );
    state.receipts.push(
      { id: 'rc-1', code: 'RC-CF2-1', payer: '星河服饰', remaining: 2000, amount: 2000, currency: 'USD', date: '2026-07-01' } as any,
    );
    const actorNoRel = makeActor(['orders:read', 'shipments:read', 'invoices:read', 'vouchers:read', 'suppliers:read']);
    const facts = buildDailyBriefFacts({ id: 'ws-cf2', revision: 1, state } as any, actorNoRel, '2026-07-01', 'zh-CN');
    const serialized = JSON.stringify(facts.facts);
    expect(serialized).toContain('SO-PEND-1');
    expect(serialized).toContain('SHP-CF2-1');
    expect(serialized).toContain('INV-CF2-1');
    expect(serialized).toContain('RC-CF2-1');
    expect(serialized).not.toContain('星河服饰');
  });

  it('CF2-05: agentRead redacts supplier details in development values/billing, sample_movement delivery/note/person/location & claim coordination free text without suppliers:read', () => {
    const state = createMistState(makeCtx(), 'empty');
    state.market.suppliers.push({ id: 'sup-1', code: 'S-1', name: '晨光织造', type: '面料厂', capabilities: '织造' } as any);
    state.devs.push({
      id: 'dev-1',
      code: 'DEV-CF2-1',
      name: '双面呢',
      customerId: 'c1',
      customer: '星河服饰',
      ownerId: 'u-cf2',
      values: { factory: '晨光织造', factoryId: 'sup-1', supplierName: '晨光织造', factories: ['sup-1'], stages: [{ factoryId: 'sup-1', factory: '晨光织造', supplierName: '晨光织造', process: '织造' }] },
      billing: {
        expenses: [{ id: 'e1', vendor: '晨光织造', supplierId: 'sup-1', label: '晨光织造打样费', note: '付给晨光织造' }],
        request: { lines: [{ label: '晨光织造样布费' }] },
        requestHistory: [{ lines: [{ label: '历史晨光织造样费' }] }],
      },
    } as any);
    state.fulfillment.samples.push({ id: 'smp-1', code: 'SMP-1', name: '样布1', unit: '米', quantity: 5 } as any);
    state.fulfillment.sampleMovements.push({
      id: 'mv-1',
      sampleId: 'smp-1',
      kind: 'returnFactory',
      person: '晨光织造王工',
      location: '晨光织造车间',
      note: '寄回晨光织造复核',
      incomingTransfer: { supplierId: 'sup-1', supplierName: '晨光织造', delivery: { recipient: '晨光织造收发室', address: '晨光织造园区8号', evidence: '晨光织造单号' } },
    } as any);
    state.platform.claims.push({
      id: 'clm-1',
      code: 'CLM-CF2-1',
      state: 'Processing',
      orderId: 'o1',
      invoiceId: 'i1',
      problem: '色差',
      fileIds: [],
      createdAt: '2026-07-01T08:00:00Z',
      dispositions: [],
      coordination: {
        notices: [{ id: 'n1', supplierId: 'sup-1', supplierName: '晨光织造', note: '通知晨光织造', factoryNote: '晨光织造回复确认', internalNote: '内部沟通晨光织造' }],
        verifications: [{ id: 'v1', factoryResponse: '晨光织造称染缸偏差', scope: '晨光织造批次', mitigation: '由晨光织造重染' }],
        recoveries: [{ id: 'r1', supplierId: 'sup-1', supplierName: '晨光织造', basis: '向晨光织造追偿', agreedNote: '晨光织造同意赔付', events: [{ note: '联系晨光织造' }] }],
      },
    } as any);

    const noSupActor = makeActor(['products:read', 'aftersales:read', 'relations:read']);
    const devRes = agentGet(state, noSupActor, 'development', 'dev-1');
    expect(JSON.stringify(devRes)).not.toContain('晨光织造');
    const mvRes = agentGet(state, noSupActor, 'sample_movement', 'mv-1');
    expect(JSON.stringify(mvRes)).not.toContain('晨光织造');
    const clmRes = agentGet(state, noSupActor, 'claim', 'clm-1');
    expect(JSON.stringify(clmRes)).not.toContain('晨光织造');
  });

  it('CF2-06: agentAuditRead readableCommand requires suppliers:read for supplier bank, product source, relation supplier links/nested input & supplier attachment/contact', () => {
    const noSupActor = makeActor(['relations:read', 'products:read', 'invoices:read', 'vouchers:read']);
    const withSupActor = makeActor(['relations:read', 'products:read', 'invoices:read', 'vouchers:read', 'suppliers:read']);
    const cmds = [
      { type: 'market.supplier.bank.save', payload: { supplierId: 's1' } },
      { type: 'market.product.source.save', payload: { productId: 'p1', supplierId: 's1' } },
      { type: 'market.relation.linkSupplier', payload: { id: 'r1', supplierId: 's1' } },
      { type: 'market.relation.linkCustomer', payload: { id: 'r1', customerId: 'c1' } },
      { type: 'market.relation.unlinkSupplier', payload: { id: 'r1' } },
      { type: 'market.relation.save', payload: { input: { category: 'Supplier', name: '晨光织造' } } },
      { type: 'market.relation.save', payload: { input: { supplierId: 's1', name: '晨光织造' } } },
      { type: 'market.attachment.set', payload: { kind: 'supplier', id: 's1' } },
      { type: 'market.contact.save', payload: { kind: 'supplier', id: 's1' } },
    ] as any[];

    for (const cmd of cmds) {
      expect(readableCommand(cmd, noSupActor, mistCommandPermission as any)).toBe(false);
    }
    expect(readableCommand({ type: 'market.relation.save', payload: { input: { category: 'Customer', name: '星河服饰' } } } as any, noSupActor, mistCommandPermission as any)).toBe(true);
    expect(readableCommand({ type: 'market.supplier.bank.save', payload: { supplierId: 's1' } } as any, withSupActor, mistCommandPermission as any)).toBe(true);
    expect(readableCommand({ type: 'market.relation.linkSupplier', payload: { id: 'r1', supplierId: 's1' } } as any, withSupActor, mistCommandPermission as any)).toBe(true);
  });

  it('CF2-07: platform.bom.save blocks creating or re-linking BOM onto a cancelled dev case while preserving same-version edits & Archived transition', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.devs.push(
      { id: 'dev-cancel', code: 'DEV-C', name: '已取消案', closure: { kind: 'cancelled', reason: '取消', at: ctx.now, actor: ctx.actorName } } as any,
      { id: 'dev-ok', code: 'DEV-OK', name: '正常案' } as any,
    );
    state.versions.push(
      { id: 'ver-cancel', devId: 'dev-cancel', label: 'V1' } as any,
      { id: 'ver-ok', devId: 'dev-ok', label: 'V1' } as any,
    );
    const bomLines = [{ description: '面布', quantity: 2, unit: '米', wastagePercent: 3, unitCost: 50 }];

    // Creating new BOM on cancelled dev fails closed
    expect(() => applyPlatformCommand(state as any, {
      type: 'platform.bom.save',
      payload: { devId: 'dev-cancel', versionId: 'ver-cancel', currency: 'CNY', description: '新BOM', lines: bomLines, labor: 10, overhead: 5 },
    } as any, ctx)).toThrow(/来源开发案已取消/);

    // Creating BOM on active dev succeeds
    const created = applyPlatformCommand(state as any, {
      type: 'platform.bom.save',
      payload: { devId: 'dev-ok', versionId: 'ver-ok', currency: 'CNY', description: '正常BOM', lines: bomLines, labor: 10, overhead: 5 },
    } as any, ctx);
    const bomId = created.id!;

    // Re-linking existing draft BOM onto cancelled dev fails closed
    expect(() => applyPlatformCommand(state as any, {
      type: 'platform.bom.save',
      payload: { id: bomId, devId: 'dev-cancel', versionId: 'ver-cancel', currency: 'CNY', description: '改挂取消案', lines: bomLines, labor: 10, overhead: 5 },
    } as any, ctx)).toThrow(/来源开发案已取消/);

    // Cancel dev-ok AFTER BOM exists: editing draft keeping same versionId AND archiving still succeed
    (state.devs.find(d => d.id === 'dev-ok') as any).closure = { kind: 'cancelled', reason: '后续取消', at: ctx.now, actor: ctx.actorName };
    expect(() => applyPlatformCommand(state as any, {
      type: 'platform.bom.save',
      payload: { id: bomId, devId: 'dev-ok', versionId: 'ver-ok', currency: 'CNY', description: '同版本修订', lines: bomLines, labor: 12, overhead: 5 },
    } as any, ctx)).not.toThrow();
    expect(() => applyPlatformCommand(state as any, {
      type: 'platform.bom.transition',
      payload: { id: bomId, state: 'Archived' },
    } as any, ctx)).not.toThrow();
  });

  it('CF2-08: email.server.send.finish has zero pre-mutation on precondition/validation failure', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.email.accounts.push({ id: 'acc-1', address: 'me@example.test', aliases: [], ownerId: 'u-cf2' } as any);
    state.email.sends.push({
      id: 'snd-1',
      accountId: 'acc-1',
      ownerId: 'u-cf2',
      to: 'buyer@example.test',
      cc: '',
      subject: '测试发送',
      status: 'accepted',
      attempts: [],
      createdAt: ctx.now,
      updatedAt: ctx.now,
    } as any);
    const sendRow = state.email.sends[0];
    expect(sendRow.recipients).toBeUndefined();
    const before = structuredClone(sendRow);

    expect(() => applyEmailCommand(state, {
      type: 'email.server.send.finish',
      payload: { id: 'snd-1', outcome: 'verified', foundIn: ['inbox'] },
    } as any, ctx)).toThrow(/只有结果待核对/);
    expect(sendRow).toEqual(before);
    expect(sendRow.recipients).toBeUndefined();
  });

  it('CF2-09: erpReadKeys covers market.relation.save fallback, lookbook/trend/campaign fileIds & platform.bom.save missing-ver/cap boundary', () => {
    const state = createMistState(makeCtx(), 'empty');

    // 1. market.relation.save without existing relation for customerId/supplierId includes ['k:market', 'k:relations']
    const relKeys = erpReadKeys(state, {
      type: 'market.relation.save',
      payload: { input: { customerId: 'c-new', name: '星河服饰' } },
    } as any);
    expect(relKeys).toContainEqual(['k:market', 'k:relations']);

    // 2. lookbook/trend/campaign.save include fileIds in read keys
    expect(erpReadKeys(state, { type: 'market.lookbook.save', payload: { input: { fileIds: ['f-lb'] } } } as any)).toContainEqual(['k:files', 'i:f-lb']);
    expect(erpReadKeys(state, { type: 'market.trend.save', payload: { input: { fileIds: ['f-tr'] } } } as any)).toContainEqual(['k:files', 'i:f-tr']);
    expect(erpReadKeys(state, { type: 'market.campaign.save', payload: { input: { fileIds: ['f-cp'] } } } as any)).toContainEqual(['k:files', 'i:f-cp']);

    // 3. platform.bom.save with missing versionId in stale state includes ['k:devs'], and near cap includes ['k:platform', 'k:boms']
    const bomMissingVerKeys = erpReadKeys(state, {
      type: 'platform.bom.save',
      payload: { versionId: 'ver-not-in-base' },
    } as any);
    expect(bomMissingVerKeys).toContainEqual(['k:devs']);
    state.platform.boms = Array.from({ length: 19995 }, (_, i) => ({ id: `b-${i}` })) as any;
    const bomCapKeys = erpReadKeys(state, { type: 'platform.bom.save', payload: { orderId: 'o1' } } as any);
    expect(bomCapKeys).toContainEqual(['k:platform', 'k:boms']);
  });

  it('CF2-10: JSONB caps enforce limits on bill.invoiceTypeHistory(200), contact.save rel.contacts(200), and email send non-terminal attempts(100) while exempting updates/deletes/terminal/void', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');

    // 1. bill.invoiceTypeHistory cap 200 (void remains allowed)
    state.files.push({ id: 'f-bill', name: 'inv.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k', createdAt: ctx.now } as any);
    state.payables!.bills.push({
      id: 'bill-cap',
      code: 'AP-CAP',
      supplierId: 's1',
      supplier: '晨光织造',
      invoiceNo: 'INV-CAP',
      invoiceDate: '2026-07-01',
      currency: 'CNY',
      amount: 1000,
      taxAmount: 100,
      lines: [],
      terms: [],
      due: '2026-07-30',
      dueBasis: '协议',
      fileIds: ['f-bill'],
      note: '',
      state: 'open',
      registeredAt: ctx.now,
      registeredBy: ctx.actorName,
      invoiceType: 'vat-general',
      invoiceTypeHistory: Array.from({ length: 200 }, (_, i) => ({ invoiceType: 'vat-general', fileIds: ['f-bill'], reason: `r${i}`, at: ctx.now, actor: ctx.actorName, actorId: ctx.actorId })),
    } as any);
    expect(() => applyPayablesCommand(state as any, {
      type: 'payable.bill.classify',
      payload: { id: 'bill-cap', invoiceType: 'vat-special', reason: '超限核对', fileIds: ['f-bill'] },
    } as any, ctx)).toThrow(/已达上限/);
    expect(() => applyPayablesCommand(state as any, {
      type: 'payable.bill.void',
      payload: { id: 'bill-cap', reason: '正常作废不受限' },
    } as any, ctx)).not.toThrow();

    // 2. contact.save rel.contacts cap 200 on create; update & delete remain allowed
    state.customers.push({ id: 'c-cap', code: 'C-CAP', name: '星河服饰', ownerId: 'u-cf2', currency: 'USD' } as any);
    const existingContact = { id: 'ct-0', customerId: 'c-cap', name: '原联系人', role: '买手', email: '', phone: '', tone: 'accent' as const };
    state.contacts.push(existingContact);
    state.market.relations.push({
      id: 'rel-cap',
      customerId: 'c-cap',
      name: '星河服饰',
      category: 'Customer',
      status: 'active',
      contacts: Array.from({ length: 200 }, (_, i) => ({ id: `ct-${i}`, name: `联系人${i}`, role: '', email: '', phone: '', primary: i === 0 })),
    } as any);
    expect(() => applyMistCommand(state, {
      type: 'contact.save',
      payload: { customerId: 'c-cap', name: '超限新建', role: '买手', email: '', phone: '' },
    } as any, ctx)).toThrow(/已达上限/);
    expect(() => applyMistCommand(state, {
      type: 'contact.save',
      payload: { id: 'ct-0', customerId: 'c-cap', name: '更新已有联系人', role: '买手', email: '', phone: '' },
    } as any, ctx)).not.toThrow();
    expect(() => applyMistCommand(state, {
      type: 'contact.delete',
      payload: { id: 'ct-0' },
    } as any, ctx)).not.toThrow();

    // 3. email.server.send.finish attempts cap 100 blocks not_found & copy_found, NEVER blocks terminal verified
    state.email.accounts.push({ id: 'acc-cap', address: 'me@example.test', aliases: [], ownerId: 'u-cf2' } as any);
    state.email.sends.push({
      id: 'snd-cap',
      accountId: 'acc-cap',
      ownerId: 'u-cf2',
      from: 'me@example.test',
      to: 'me@example.test',
      cc: '',
      subject: '核对封顶测试',
      body: '',
      fileIds: [],
      links: [],
      messageId: '<m-cap@example.test>',
      status: 'unknown',
      recipients: [{ address: 'me@example.test', status: 'unknown', reply: '', at: ctx.now }],
      attempts: Array.from({ length: 100 }, () => ({ at: ctx.now, actor: ctx.actorName, outcome: 'not_found', code: '', message: '' })),
      createdAt: ctx.now,
      updatedAt: ctx.now,
    } as any);
    expect(() => applyEmailCommand(state, {
      type: 'email.server.send.finish',
      payload: { id: 'snd-cap', outcome: 'not_found' },
    } as any, ctx)).toThrow(/已达上限/);
    expect(() => applyEmailCommand(state, {
      type: 'email.server.send.finish',
      payload: { id: 'snd-cap', outcome: 'verified', foundIn: ['sent'] },
    } as any, ctx)).toThrow(/已达上限/);
    // Terminal verified (self-inbox confirmation) MUST STILL SUCCEED!
    const verifiedRes = applyEmailCommand(state, {
      type: 'email.server.send.finish',
      payload: { id: 'snd-cap', outcome: 'verified', foundIn: ['inbox'] },
    } as any, ctx);
    expect(verifiedRes.confirmed).toBe(true);
    expect(verifiedRes.status).toBe('sent');
  });

  it('CF2-PartA: moduleGuard avoids platformCompany split-brain, agentRead redacts billing.expenses.description & claim.recoveries.settlements & receipt_record, and contact.save caps desynced rel.contacts', async () => {
    // 1. moduleGuard split-brain: companyId=null + valid platformCompany => currentCompanyId()===null AND no platformCompany leakage
    const { currentPlatformCompanyContext } = await import('../auth/requestCompanyContext');
    let seenComp: any = 'unset';
    let seenPlat: any = 'unset';
    const appSplit = express();
    appSplit.use(createModuleAuthGuard({
      requireAuth: false,
      devActorFactory: () => makeActor(['orders:read'], {
        companyId: null as any,
        platformCompany: { companyId: 'co-plat', companyName: '平台测试公司', startedAt: '2026-07-01T00:00:00Z' },
      }),
    }));
    appSplit.get('/probe', (_req, res) => {
      seenComp = currentCompanyId();
      seenPlat = currentPlatformCompanyContext();
      res.json({ ok: true });
    });
    await request(appSplit).get('/probe').expect(200);
    expect(seenComp).toBeNull();
    expect(seenPlat).toBeUndefined();

    // 2. agentRead redacts development.billing.expenses.description, claim.coordination.recoveries.settlements & receipt_record
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.market.suppliers.push({ id: 'sup-1', code: 'S-1', name: '晨光织造', type: '面料厂', capabilities: '织造' } as any);
    state.devs.push({
      id: 'dev-a',
      code: 'DEV-A',
      name: '双面呢',
      ownerId: 'u-cf2',
      values: {},
      billing: {
        expenses: [{ id: 'e1', description: '参考实物寄厂邮费 · 晨光织造 · 顺丰' }],
        charges: [{ id: 'ch1', description: '晨光织造打样杂费', evidence: '晨光织造凭证' }],
      },
    } as any);
    state.platform.claims.push({
      id: 'clm-a',
      code: 'CLM-A',
      state: 'Processing',
      orderId: 'o1',
      invoiceId: 'i1',
      problem: '晨光织造批次色差',
      fileIds: [],
      createdAt: ctx.now,
      dispositions: [{ id: 'd1', basis: '晨光织造责任' }],
      coordination: {
        notices: [{ id: 'n1', supplierId: 'sup-1', supplierName: '晨光织造', factoryChannel: '晨光织造微信群', note: '' }],
        verifications: [],
        recoveries: [{
          id: 'r1',
          supplierId: 'sup-1',
          supplierName: '晨光织造',
          basis: '',
          settlements: [{ id: 's1', kind: 'receipt', payerBasis: '晨光织造财务代付', reference: '晨光织造水单#1', reversed: { reason: '晨光织造退回' } }],
        }],
      },
    } as any);
    state.receipts.push({ id: 'rec-a', code: 'RC-A', payer: '星河服饰', ref: '晨光织造退款', currency: 'CNY', amount: 500, remaining: 500, date: '2026-07-01', state: 'unmatched' } as any);
    const noSupRelActor = makeActor(['products:read', 'aftersales:read', 'invoices:read', 'vouchers:read']);
    expect(JSON.stringify(agentGet(state, noSupRelActor, 'development', 'dev-a'))).not.toContain('晨光织造');
    expect(JSON.stringify(agentGet(state, noSupRelActor, 'claim', 'clm-a'))).not.toContain('晨光织造');
    const recRes = JSON.stringify(agentGet(state, noSupRelActor, 'receipt_record', 'rec-a'));
    expect(recRes).not.toContain('星河服饰');
    expect(recRes).not.toContain('晨光织造');

    // 3. contact.save blocks updating a desynced contact when rel.contacts is already at 200
    state.customers.push({ id: 'c-desync', code: 'C-D', name: '星河服饰', ownerId: 'u-cf2', currency: 'USD' } as any);
    state.contacts.push({ id: 'ct-desync', customerId: 'c-desync', name: '老联系人', role: '买手', email: '', phone: '', tone: 'accent' });
    state.market.relations.push({
      id: 'rel-desync',
      customerId: 'c-desync',
      name: '星河服饰',
      category: 'Customer',
      status: 'active',
      contacts: Array.from({ length: 200 }, (_, i) => ({ id: `other-${i}`, name: `人${i}`, role: '', email: '', phone: '', primary: i === 0 })),
    } as any);
    expect(() => applyMistCommand(state, {
      type: 'contact.save',
      payload: { id: 'ct-desync', customerId: 'c-desync', name: '改名老联系人', role: '买手', email: '', phone: '' },
    } as any, ctx)).toThrow(/已达上限/);
  });
});
