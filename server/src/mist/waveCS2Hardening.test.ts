import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { createMistState, applyMistCommand, type MistContext } from '../shared/mistWorkspace';
import { projectState } from './access';
import { garmentTrimTaskAttachmentFileIds, restrictedSensitiveFiles } from './filePrivacy';
import { createAuthService, type TokenPayload } from '../auth/service';
import { createAdminRouter } from '../admin/route';
import { setSupplierApprovalAuthority } from '../procurement/supplierCommitmentAuthority';
import { createCreditService } from '../credit/creditService';
import { createCrmService } from '../crm/crmService';

const SRC_DIR = path.resolve(__dirname, '..');
const readSrc = (rel: string) => fs.readFileSync(path.join(SRC_DIR, rel), 'utf8');

function baseActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-sales',
    displayName: '业务甲',
    roles: ['sales'],
    permissions: ['orders:read', 'products:read', 'development:read', 'customs:read', 'marketing:read', 'emails:read', 'emails:write'],
    departmentIds: [],
    ...overrides,
  };
}

describe('Wave CS2 Backend 0-DDL Hardening (CS2-01..CS2-10)', () => {
  it('CS2-01: admin user write paths re-verify live admin/owner/company status in tx and bound all findMany queries', async () => {
    const adminRoute = readSrc('admin/route.ts');
    expect(adminRoute).toContain('async function assertLiveAdminOrOwnerInTx(');
    expect(adminRoute).toContain('const { isLiveOwner, isLivePlatformAdmin } = await assertLiveAdminOrOwnerInTx(tx, req, companyId);');
    expect(adminRoute).toContain('if (isSuperAdminRole(role) && !isLiveOwner)');
    expect(adminRoute).toContain('take: ADMIN_ROLE_TAKE_LIMIT + 1');

    const assignSrc = readSrc('admin/companyAccountAssignment.ts');
    expect(assignSrc).toContain("lockedCompany.status !== 'active'");
    expect(assignSrc).toContain("platformRole === 'platform_admin'");
    expect(assignSrc).toContain('actorHasUsersAdmin');

    const lifeSrc = readSrc('admin/companyAccountLifecycle.ts');
    expect(lifeSrc).toContain("member.company.status !== 'active'");
    expect(lifeSrc).toContain('actorCanManage');
    expect(lifeSrc).toContain('if (!liveActorIsOwner');

    // 运行时行为验证：持旧 owner JWT 但事务内已被降权（userRole.findFirst 返回 null）-> 403 FORBIDDEN
    const cid = '11111111-1111-4111-8111-111111111111';
    const staleOwnerJwt = createAuthService().signToken({
      userId: 'demoted-owner',
      displayName: '旧老板',
      roles: ['owner'],
      companyId: cid,
      permissions: ['users:admin', 'users:write'],
      departmentIds: [],
    } as any);
    const txDemoted: any = {
      $queryRaw: vi.fn(async () => []),
      company: { findUnique: vi.fn(async () => ({ id: cid, status: 'active', settings: {} })) },
      companyMember: {
        findMany: vi.fn(async () => [{ companyId: cid, status: 'active' }]),
        findUnique: vi.fn(async () => ({ companyId: cid, userId: 'demoted-owner', status: 'active' })),
      },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => ({
          id: where.id,
          status: 'active',
          deletedAt: null,
          platformRole: null,
          metadata: {},
          email: `${where.id}@example.test`,
        })),
        update: vi.fn(async () => ({})),
      },
      userRole: {
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => []),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const prismaDemoted: any = { ...txDemoted, $transaction: vi.fn(async (fn: any) => fn(txDemoted)) };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma: prismaDemoted }));
    const resDemoted = await request(app)
      .post('/admin/users/u-target/reset-password')
      .set('Authorization', `Bearer ${staleOwnerJwt}`)
      .send({});
    expect(resDemoted.status).toBe(403);
    expect(txDemoted.userAccount.update).not.toHaveBeenCalled();
  });

  it('CS2-02: PATCH /auth/me blocks agent & api-key sessions and setSupplierApprovalAuthority blocks multi-tenant global & inactive company', async () => {
    const authRoute = readSrc('auth/route.ts');
    const patchMeIdx = authRoute.indexOf("router.patch('/me'");
    expect(patchMeIdx).toBeGreaterThan(-1);
    expect(authRoute.slice(patchMeIdx, patchMeIdx + 1200)).toContain("authSource === 'api-key'");

    const actor = baseActor({
      userId: 'u-admin',
      roles: ['admin'],
      permissions: ['dictionary:write', 'procurement:approve', 'users:admin'],
      companyId: undefined,
    });
    const adminUserRow = (companyId?: string) => ({
      id: 'u-admin',
      displayName: '管理员',
      status: 'active',
      deletedAt: null,
      metadata: {},
      primaryDeptId: null,
      primaryDepartment: null,
      roles: [{
        roleId: companyId ? `role-admin@${companyId}` : 'role-admin',
        departmentId: null,
        department: null,
        role: {
          id: companyId ? `role-admin@${companyId}` : 'role-admin',
          code: 'role-admin',
          name: '管理员',
          companyId: companyId ?? null,
          permissions: [
            { permission: { scope: 'dictionary:write' } },
            { permission: { scope: 'procurement:approve' } },
            { permission: { scope: 'users:admin' } },
          ],
        },
      }],
    });

    // 多租户库中未传 companyId -> 403 FORBIDDEN（不落入 global）
    const txMulti: any = {
      company: { count: vi.fn(async () => 2) },
      $queryRaw: vi.fn(async () => []),
      userAccount: { findFirst: vi.fn(async () => adminUserRow()), findUnique: vi.fn(async () => adminUserRow()) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      auditLog: { findFirst: vi.fn(async () => null) },
    };
    const prismaMulti: any = { $transaction: vi.fn(async (fn: any) => fn(txMulti)) };
    await expect(
      setSupplierApprovalAuthority({
        prisma: prismaMulti,
        actor,
        kind: 'purchase',
        family: 'fabric',
        requestKey: 'rk-cs2-02-multi',
        userIds: ['u-admin'],
        expectedConfigVersion: 0,
        reason: '测试多租户隔离',
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // 停用公司 -> 409 COMPANY_INACTIVE（在 company 校验停用时立即阻断）
    const cid = '11111111-1111-4111-8111-111111111111';
    const actorComp = baseActor({
      userId: 'u-admin',
      roles: ['admin'],
      permissions: ['dictionary:write', 'procurement:approve', 'users:admin'],
      companyId: cid,
    });
    const txInactive: any = {
      company: {
        findUnique: vi.fn(async () => ({ id: cid, status: 'suspended', settings: {} })),
      },
      companyMember: {
        findFirst: vi.fn(async () => ({ userId: 'u-admin', companyId: cid, status: 'active', company: { id: cid, status: 'active', settings: {} } })),
        findUnique: vi.fn(async () => ({ userId: 'u-admin', companyId: cid, status: 'active', company: { id: cid, status: 'active', settings: {} } })),
      },
      $queryRaw: vi.fn(async () => []),
      userAccount: { findFirst: vi.fn(async () => adminUserRow(cid)), findUnique: vi.fn(async () => adminUserRow(cid)) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      auditLog: { findFirst: vi.fn(async () => null) },
    };
    const prismaInactive: any = { $transaction: vi.fn(async (fn: any) => fn(txInactive)) };
    await expect(
      setSupplierApprovalAuthority({
        prisma: prismaInactive,
        actor: actorComp,
        kind: 'purchase',
        family: 'fabric',
        requestKey: 'rk-cs2-02-inactive',
        userIds: ['u-admin'],
        expectedConfigVersion: 0,
        reason: '测试停用公司阻断',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'COMPANY_INACTIVE' });
  });

  it('CS2-03: projectState masks plain-object table rows, signatures, orders[].documents, lookbooks[].documents, trimTasks text & attachments', () => {
    const ctx: MistContext = { id: () => 'cs2-id', now: '2027-01-02T08:00:00Z', actorId: 'u-owner', actorName: '老板', can: () => true };
    const state = createMistState(ctx, 'empty');
    state.customers.push({
      id: 'cust-secret', code: 'C001', name: '隐秘客户服饰', country: 'US', city: '', industry: '',
      owner: '业务甲', ownerId: 'u-sales', grade: 'A', currency: 'USD', terms: '', incoterm: '',
      categories: [], since: '2026-01-01', creditLimit: 0, img: 'coat',
    } as any);
    state.market.suppliers.push({
      id: 'sup-secret', code: 'S001', name: '机密纽扣工厂', type: '辅料厂', country: 'CN', address: '',
      capabilities: [], capacity: 1000, capacityUnit: '个', leadDays: 10, status: 'active',
      contacts: [], note: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', fileIds: [],
    } as any);
    state.files.push(
      { id: 'f-trim-att', name: '机密纽扣图.pdf', mimeType: 'application/pdf', size: 128, storageKey: 'k1', createdAt: ctx.now } as any,
      { id: 'f-trim-conf', name: '机密纽扣确认.pdf', mimeType: 'application/pdf', size: 128, storageKey: 'k2', createdAt: ctx.now } as any,
    );
    const sampleSnap = {
      templateVersion: 1,
      kind: 'PI',
      number: 'PI-001',
      date: '2027-01-02',
      title: { zh: '形式发票', en: 'PI' },
      issuer: { legalName: '我司', englishName: '', address: '', englishAddress: '', phone: '', email: '', taxId: '', customsCode: '' },
      parties: [{ label: { zh: '买方', en: 'Buyer' }, name: '隐秘客户服饰', detail: '机密纽扣工厂 供货' }],
      facts: [{ label: { zh: '说明', en: 'Note' }, value: '隐秘客户服饰 定制' }],
      table: {
        columns: [{ key: 'desc', label: { zh: '品名', en: 'Item' } }],
        rows: [{ desc: '隐秘客户服饰 专供 · 机密纽扣工厂 纽扣' }],
      },
      paragraphs: [{ text: '专供 隐秘客户服饰' }],
      signatures: [{ label: { zh: '买方签字', en: 'Buyer' }, name: '隐秘客户服饰 授权人' }],
      generatedAt: ctx.now,
      generatedBy: '业务甲',
      generatedById: 'u-sales',
    };
    state.orders.push({
      id: 'ord-1', code: 'SO-001', type: 'garment', customerId: 'cust-secret', customer: '隐秘客户服饰',
      season: 'SS27', currency: 'USD', amount: 1000, due: '2027-03-01', owner: '业务甲', ownerId: 'u-sales',
      state: '生产中', tone: 'accent', progress: 0,
      documents: [{ id: 'od-1', kind: 'PI', orderKind: 'PI', version: 1, number: 'PI-001', fileId: 'f-pi', fileName: 'PI-001-隐秘客户服饰.pdf', sha256: 'x', bytes: 10, templateVersion: 1, snapshotFingerprint: 'fp', snapshot: structuredClone(sampleSnap), generatedAt: ctx.now, generatedBy: '业务甲' }],
    } as any);
    state.market.lookbooks.push({
      id: 'lb-1', code: 'LB-001', name: '隐秘客户服饰 27SS 画册', customerId: 'cust-secret', productIds: [],
      status: 'Prepared', preparedAt: ctx.now,
      snapshots: [{ id: 'sn-1', sku: 'SKU-1', name: '隐秘客户服饰 外套', specification: '机密纽扣工厂 扣', customerCode: 'CUST-SECRET-01' }],
      documents: [{ id: 'lbd-1', kind: 'LOOKBOOK', number: 'LB-001', fileId: 'f-lb', fileName: 'LB-001-隐秘客户服饰.pdf', sha256: 'x', bytes: 10, templateVersion: 1, snapshotFingerprint: 'fp', snapshot: structuredClone(sampleSnap), generatedAt: ctx.now, generatedBy: '业务甲' }],
      createdAt: ctx.now, updatedAt: ctx.now,
    } as any);
    state.devs.push({
      id: 'dev-1', code: 'DEV-001', name: '外套开发', style: 'ST-1', customer: '隐秘客户服饰', customerId: 'cust-secret',
      owner: '业务甲', ownerId: 'u-sales', due: '2027-03-01', stage: 1, state: '打样中', tone: 'accent', ver: 'V1',
      factory: '机密纽扣工厂', fac: 1, goal: '', img: 'coat', values: {}, versionIds: [],
      trimTasks: [{
        id: 'tt-1', code: 'DEV-001-TL01', supplierId: 'sup-secret', supplierName: '机密纽扣工厂',
        contact: '机密纽扣工厂 联系人', requirements: '给 隐秘客户服饰 打 机密纽扣工厂 四孔扣',
        quantity: '100', unit: '个', dueDate: '2027-02-01', fileIds: ['f-trim-att'],
        confirmed: { name: '隐秘客户服饰 定制扣', specification: '机密纽扣工厂 18mm', color: '绿', fileIds: ['f-trim-conf'], at: ctx.now, by: '业务甲', actorId: 'u-sales' },
        notices: [],
      }],
    } as any);

    // 1. filePrivacy 收集辅料任务附件并在无 suppliers:read 时拦截
    const trimAttIds = garmentTrimTaskAttachmentFileIds(state);
    expect(trimAttIds.has('f-trim-att')).toBe(true);
    expect(trimAttIds.has('f-trim-conf')).toBe(true);
    const noReadActor = baseActor({ permissions: ['orders:read', 'products:read', 'development:read', 'marketing:read', 'customs:read'] });
    const denied = restrictedSensitiveFiles(state, noReadActor);
    expect(denied.has('f-trim-att')).toBe(true);
    expect(denied.has('f-trim-conf')).toBe(true);

    // 2. projectState 投影 orders[].documents / lookbooks[].documents / trimTasks
    const projected = projectState(state, noReadActor, () => createMistState(ctx, 'empty')).state;
    const orderDoc = (projected.orders[0] as any).documents[0];
    expect(orderDoc.fileName).not.toContain('隐秘客户服饰');
    expect(orderDoc.snapshot.table.rows[0].desc).not.toContain('隐秘客户服饰');
    expect(orderDoc.snapshot.table.rows[0].desc).not.toContain('机密纽扣工厂');
    expect(orderDoc.snapshot.signatures[0].name).not.toContain('隐秘客户服饰');

    const lb = projected.market.lookbooks[0];
    expect(lb.customerId).toBe('');
    expect(lb.name).not.toContain('隐秘客户服饰');
    expect(lb.snapshots[0].name).not.toContain('隐秘客户服饰');
    expect(lb.snapshots[0].customerCode).toBe('已隐藏');
    expect(lb.documents![0].snapshot.title!.zh).not.toContain('隐秘客户服饰');
    expect(lb.documents![0].snapshot.table!.rows[0].desc).not.toContain('隐秘客户服饰');

    const trimTask = projected.devs[0].trimTasks![0];
    expect(trimTask.fileIds).toEqual([]);
    expect(trimTask.confirmed!.fileIds).toEqual([]);
    expect(trimTask.requirements).not.toContain('隐秘客户服饰');
    expect(trimTask.requirements).not.toContain('机密纽扣工厂');
    expect(trimTask.confirmed!.name).not.toContain('隐秘客户服饰');
  });

  it('CS2-04: mail intelligence & dailyBrief exclude internal orders and wire supplierBankHints in getForAssistant', () => {
    const mailSrc = readSrc('mist/mail/intelligence.ts');
    expect(mailSrc).toContain('collectHiddenPartyNamesForActor(state, actor)');
    expect(mailSrc).toContain('maskSupplierBankTextWithHints');
    expect(mailSrc).toContain('supplierBankHints');
    expect(mailSrc).toContain('missingSuppliers || additionalScopeMasked');

    const briefSrc = readSrc('mist/dailyBrief.ts');
    expect(briefSrc).toContain("o?.governance?.contract?.kind !== 'internal'");

    const repoSrc = readSrc('mist/repository.ts');
    expect(repoSrc).toContain('const supplierBankHints=!canReadSupplierBank(actor)?collectSupplierBankMaskHints(row.state):undefined');
  });

  it('CS2-05: creditService fails closed on >500 creditLimit rows, bounds cursor loops, and rejects soft-deleted relation under lock', async () => {
    // 501 条 Active 额度 -> 503 CREDIT_CAPACITY_EXCEEDED
    const overflowRows = Array.from({ length: 501 }, (_, i) => ({ id: `cl-${i}`, relationId: 'rel-1', status: 'Active' }));
    const prismaOverflow: any = {
      creditLimit: { findMany: vi.fn(async () => overflowRows) },
    };
    const svcOverflow = createCreditService({ prisma: prismaOverflow });
    const resOverflow = await svcOverflow.freezeCredit({ relationId: 'rel-1', reason: '超限测试', actorId: 'u-1' });
    expect(resOverflow.ok).toBe(false);
    if (!resOverflow.ok) expect(resOverflow.error.statusCode).toBe(503);

    // 软删客户 -> 404 NOT_FOUND
    const txDeleted: any = {
      $executeRaw: vi.fn(async () => 0),
      relation: { findUnique: vi.fn(async () => ({ id: 'rel-del', deletedAt: new Date() })) },
      creditLimit: { findMany: vi.fn(async () => [{ id: 'cl-1', relationId: 'rel-del', status: 'Active' }]) },
    };
    const prismaDeleted: any = {
      creditLimit: { findMany: vi.fn(async () => [{ id: 'cl-1', relationId: 'rel-del', status: 'Active' }]) },
      $transaction: vi.fn(async (fn: any) => fn(txDeleted)),
    };
    const svcDeleted = createCreditService({ prisma: prismaDeleted });
    const resDeleted = await svcDeleted.freezeCredit({ relationId: 'rel-del', reason: '已软删', actorId: 'u-1' });
    expect(resDeleted.ok).toBe(false);
    if (!resDeleted.ok) expect(resDeleted.error.statusCode).toBe(404);

    const creditSrc = readSrc('credit/creditService.ts');
    expect(creditSrc).toContain('const MAX_CREDIT_SCAN_PAGES = 500');
  });

  it('CS2-06 & CS2-07: approval caps fix off-by-one / add CAP+1 overflow 503, and MOQ / garment / orderMain audit queries fail closed on >50', () => {
    const createSrc = readSrc('approvals/approvalCreateService.ts');
    expect(createSrc).toContain('take: DEDUP_PENDING_CAP + 1');
    expect(createSrc).toContain("orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]");
    expect(createSrc).toContain('const DEPT_CHUNK = 200');

    const routingSrc = readSrc('approvals/approvalRoutingService.ts');
    expect(routingSrc).toContain('take: REQUESTER_ROLE_CAP + 1');
    expect(routingSrc).toContain('if (rows.length > REQUESTER_ROLE_CAP)');
    expect(routingSrc).toContain('take: CLAIM_LEADER_CAP + 1');
    expect(routingSrc).toContain('if (rows.length <= CLAIM_LEADER_CAP && ids.length === 1)');

    const leaderSrc = readSrc('approvals/quotationBusinessLeader.ts');
    expect(leaderSrc).toContain('take: OWNER_ROLE_CAP + 1');
    expect(leaderSrc).toContain('if (rows.length > OWNER_ROLE_CAP)');
    expect(leaderSrc).toContain('take: TEAM_CAP + 1');
    expect(leaderSrc).toContain('if (teams.length > TEAM_CAP)');

    const moqSrc = readSrc('orderChanges/quantityPlanMoqGate.ts');
    expect(moqSrc).toContain('take:51');
    expect(moqSrc).toContain("orderBy:[{effectiveFrom:'desc'},{id:'desc'}]");
    expect(moqSrc).toContain("orderBy:[{createdAt:'desc'},{id:'desc'}]");

    const garmentSrc = readSrc('development/garmentNativeSourceEvidence.ts');
    expect(garmentSrc).toContain('take: 51');
    expect(garmentSrc).toContain('AUDIT_EVIDENCE_OVERFLOW');

    const mainEvSrc = readSrc('orders/orderMainApprovalEvidence.ts');
    expect(mainEvSrc).toContain('take: 51');
    expect(mainEvSrc).toContain('AUDIT_EVIDENCE_OVERFLOW');

    const mainSvcSrc = readSrc('orders/orderMainApprovalService.ts');
    expect(mainSvcSrc).toContain('take: 51');
    expect(mainSvcSrc).toContain('AUDIT_EVIDENCE_OVERFLOW');
  });

  it('CS2-08: relationMutationService acquires credit lock, relationServiceV2 uses count/aggregate + tie-breaker, and crmService uses groupBy / 503 overflow', async () => {
    const mutSrc = readSrc('relations/relationMutationService.ts');
    expect(mutSrc).toContain('pg_advisory_xact_lock(hashtextextended(${relationId}, 73))');
    expect(mutSrc).toContain('take: 1');

    const v2Src = readSrc('relations/relationServiceV2.ts');
    expect(v2Src).toContain("orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]");
    expect(v2Src).toContain('(prisma as any).order.aggregate(');

    // crmService groupBy 精准聚合 + findMany >5000 溢出 503
    const crmGroup = createCrmService({
      opportunity: {
        groupBy: vi.fn(async () => [{ stage: 'Proposal', _count: { _all: 12000 }, _sum: { amount: 98765.5 } }]),
      },
    } as any);
    const grouped = await crmGroup.getOpportunityPipelineSummary();
    expect(grouped).toEqual({ Proposal: { count: 12000, totalAmount: 98765.5 } });

    const crmOverflow = createCrmService({
      opportunity: {
        findMany: vi.fn(async () => Array.from({ length: 5001 }, () => ({ stage: 'Lead', amount: 10 }))),
      },
    } as any);
    await expect(crmOverflow.getOpportunityPipelineSummary()).rejects.toMatchObject({ status: 503, code: 'QUERY_LIMIT_EXCEEDED' });
  });

  it('CS2-09: saveTrimProfile blocks pure Customer relation, blocks service/paused/held supplier even when retaining manufacturer, and permits null unlink & undefined tech-only edit', () => {
    let seq = 0;
    const ctx: MistContext = { id: () => `t-${++seq}`, now: '2027-01-02T00:00:00Z', actorId: 'u1', actorName: '业务', can: () => true };
    let state = createMistState(ctx, 'empty');
    const run = (cmd: any) => {
      const r = applyMistCommand(state, cmd, ctx);
      state = r.state;
      return r.result;
    };
    const supId = String(run({ type: 'market.supplier.save', payload: { input: { name: '合规纽扣厂', type: '辅料' } } }).id);
    const prodId = String(run({
      type: 'market.product.save',
      payload: { input: { sku: 'TR-CS2', name: '四孔扣', category: 'trimming', season: '', supplierId: supId, supplierCode: 'S1', composition: '树脂', specification: '18mm', color: '黑', unit: '个', cost: '0.2', currency: 'CNY', sourceDevId: '', sourceVersionId: '' } },
    }).id);
    state.customers.push({
      id: 'c-pure', code: 'C-PURE', name: '纯客户公司', country: 'US', city: '', industry: '',
      owner: '业务', ownerId: 'u1', grade: 'A', currency: 'USD', terms: '', incoterm: '',
      categories: [], since: '2026-01-01', creditLimit: 0, img: 'coat',
    } as any);
    const custRelId = String(run({ type: 'market.relation.save', payload: { input: { name: '纯客户公司', category: 'Customer', customerId: 'c-pure', supplierId: '', country: 'US', address: '', aliases: [], contacts: [] } } }).id);
    const supRelId = state.market.relations.find(r => r.supplierId === supId)!.id;

    // 1. 纯客户关系被拦截
    expect(() => run({ type: 'market.product.trimProfile.save', payload: { productId: prodId, category: 'buttons', manufacturerRelationId: custRelId, parameters: { material: '树脂' } } })).toThrow('所选生产厂家资料不可用');

    // 2. 正常供应商可绑定
    run({ type: 'market.product.trimProfile.save', payload: { productId: prodId, category: 'buttons', manufacturerRelationId: supRelId, parameters: { material: '树脂' } } });
    expect(state.market.products.find(p => p.id === prodId)?.trimProfile?.manufacturerRelationId).toBe(supRelId);

    // 3. 保留已绑冻结厂家仅修改技术参数保持合法豁免（对齐 waveBZ2）；但切换到新的冻结/暂停/服务商或非制造分类（Government）一律拦截
    const supRel = state.market.relations.find(r => r.id === supRelId)!;
    supRel.hold = { reason: '合规复核', at: ctx.now, by: '风控' } as any;
    run({ type: 'market.product.trimProfile.save', payload: { productId: prodId, category: 'buttons', manufacturerRelationId: supRelId, parameters: { material: '树脂改参数' } } });
    expect(state.market.products.find(p => p.id === prodId)?.trimProfile?.parameters).toMatchObject({ material: '树脂改参数' });
    delete supRel.hold;

    const govRelId = String(run({ type: 'market.relation.save', payload: { input: { name: '监管机构', category: 'Government', customerId: '', supplierId: '', country: 'CN', address: '', aliases: [], contacts: [] } } }).id);
    expect(() => run({ type: 'market.product.trimProfile.save', payload: { productId: prodId, category: 'buttons', manufacturerRelationId: govRelId, parameters: { material: '树脂' } } })).toThrow('所选生产厂家资料不可用');

    const sup2Id = String(run({ type: 'market.supplier.save', payload: { input: { name: '暂停纽扣厂', type: '辅料' } } }).id);
    const sup2 = state.market.suppliers.find(s => s.id === sup2Id)!;
    sup2.status = 'paused';
    const sup2RelId = state.market.relations.find(r => r.supplierId === sup2Id)!.id;
    expect(() => run({ type: 'market.product.trimProfile.save', payload: { productId: prodId, category: 'buttons', manufacturerRelationId: sup2RelId, parameters: { material: '树脂改' } } })).toThrow();

    // 4. 即使 status 为空但 type 为 '服务商'，无论是切换还是保留都禁止作为生产供应商
    const sup = state.market.suppliers.find(s => s.id === supId)!;
    (sup as any).status = '';
    sup.type = '服务商';
    expect(() => run({ type: 'market.product.trimProfile.save', payload: { productId: prodId, category: 'buttons', manufacturerRelationId: supRelId, parameters: { material: '树脂改2' } } })).toThrow('服务商');

    // 5. 豁免：不传 manufacturerRelationId (undefined) 仅改技术参数放行
    run({ type: 'market.product.trimProfile.save', payload: { productId: prodId, category: 'buttons', parameters: { material: '改技术参数' } } });
    expect(state.market.products.find(p => p.id === prodId)?.trimProfile?.parameters).toMatchObject({ material: '改技术参数' });

    // 6. 豁免：显式传 null 允许解绑脏厂家
    run({ type: 'market.product.trimProfile.save', payload: { productId: prodId, category: 'buttons', manufacturerRelationId: null, parameters: { material: '已解绑' } } });
    expect(state.market.products.find(p => p.id === prodId)?.trimProfile?.manufacturerRelationId).toBeUndefined();
  });

  it('CS2-10: admin read endpoints add tie-breakers, LIMIT+1 overflow guards, and redactCredentialsDeep on audit-logs list & export', () => {
    const adminSrc = readSrc('admin/route.ts');
    expect(adminSrc).toContain("orderBy: [{ name: 'asc' }, { id: 'asc' }]");
    expect(adminSrc).toContain("orderBy: [{ scope: 'asc' }, { id: 'asc' }]");
    expect(adminSrc).toContain("orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]");
    expect(adminSrc).toContain('take: ADMIN_DEPARTMENT_TAKE_LIMIT + 1');
    expect(adminSrc).toContain('take: ADMIN_PERMISSION_TAKE_LIMIT + 1');
    expect(adminSrc).toContain('take: ADMIN_AGENT_TOOL_TAKE_LIMIT + 1');
    expect(adminSrc).toContain('take: ADMIN_KNOWLEDGE_DOC_TAKE_LIMIT + 1');
    expect(adminSrc).toContain('redactCredentialsDeep(sanitizeAuditLogsForSalaryAccess(logs, canReadSalary))');
    expect(adminSrc).toContain('redactCredentialsDeep(sanitizeAuditLogsForSalaryAccess(rows, canReadSalary))');
  });
});
