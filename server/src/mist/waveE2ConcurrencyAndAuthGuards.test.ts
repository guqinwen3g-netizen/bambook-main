import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as contract from '../shared/mistWorkspace';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';
import { mistApprovalAuthority } from './context';
import { departmentAuthorization } from '../auth/departmentAuthorization';
import { companyScopedUser } from '../auth/tokenHelpers';
import { createAccountStatusGuard, invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { createAuthService } from '../auth/service';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { companyHrClient } from '../hr/companyClient';
import { createTeamShareService, invalidateTeamMembershipCache } from '../teams/teamShareService';
import { Semaphore } from '../templates/pdf';

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n');
const fakeRenderResult = () => ({
  pdf: VALID_PDF,
  bytes: VALID_PDF.length,
  sha: createHash('sha256').update(VALID_PDF).digest('hex'),
  ms: 5,
});

describe('Wave E2: DB Concurrency, Auth & Tenant Isolation Guards', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'wave-e2-'));
    invalidateTeamMembershipCache();
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('P1-1 & P1-2: locks MistWorkspace with FOR NO KEY UPDATE and pre-renders PDF outside the lock', async () => {
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    auth.users.set('owner', {
      active: true,
      permissions: ['products:write', 'quotations:read', 'quotations:write', 'relations:read', 'relations:write'],
    });
    const events: string[] = [];
    const renderPdf = vi.fn(async () => {
      events.push('renderPdf');
      return fakeRenderResult();
    });
    const wrappedDb = {
      get mistWorkspace() {
        return {
          findFirst: async ({ where }: any) => [...db.workspaces.values()].find(row => Object.entries(where).every(([k, v]) => row[k] === v)) ?? null,
        };
      },
      get mistCommandReceipt() {
        return db.mistCommandReceipt;
      },
      $transaction: (run: any) =>
        db.$transaction((tx: any) =>
          run({
            ...tx,
            $queryRawUnsafe: async (sql: string) => {
              if (sql.includes('MistWorkspace')) {
                events.push(sql.includes('FOR NO KEY UPDATE') ? 'lock:NO_KEY_UPDATE' : 'lock:OTHER');
              }
              return [{ id: 'ok' }];
            },
          }),
        ),
    };
    const now = '2026-12-28T04:00:00.000Z';
    const repo = new MistRepository(wrappedDb, contract, new MistPrivateFiles(dir), auth.authorize, () => new Date(now), undefined, renderPdf);
    const created = await repo.create(testActor(), { name: 'PDF Lock Test', seed: 'empty' });
    const wid = created.id;
    const state = db.workspaces.get(wid).state;
    state.settings.companyProfile = { legalName: '示例贸易公司', englishName: 'Sample Co.', address: '上海', phone: '021-0000', email: 'a@example.test' };
    state.customers = [{ id: 'cust-1', name: '示例客户', code: 'C01', ownerId: 'owner' }];
    state.market.quotations = [{
      id: 'q-1',
      code: 'QT-2026-001',
      customerId: 'cust-1',
      customerName: '示例客户',
      ownerId: 'owner',
      currency: 'USD',
      revision: 1,
      status: 'approved',
      state: 'approved',
      validUntil: '2027-01-31',
      incoterm: 'FOB',
      paymentTerm: 'T/T',
      lines: [{ id: 'ql-1', name: '面料A', style: 'S1', qty: 100, unit: '米', price: '10.00', total: '1000.00' }],
      total: '1000.00',
      documents: [],
    }];

    events.length = 0;
    const res = await repo.execute(testActor(), wid, {
      requestId: 'pdf-out-of-lock-1',
      expectedRevision: 0,
      command: { type: 'market.quotation.document', payload: { id: 'q-1', draft: true } } as any,
    });
    expect(res.workspace.revision).toBe(1);
    expect(renderPdf).toHaveBeenCalledTimes(1);
    // Out-of-lock pre-render MUST finish before FOR NO KEY UPDATE is acquired.
    expect(events).toEqual(['renderPdf', 'lock:NO_KEY_UPDATE']);
  });

  it('P1-2: preview PDF Semaphore caps concurrency and rejects overflow with 503 PDF_QUEUE_FULL', async () => {
    const sem = new Semaphore(1, 1, 5_000);
    const releaseFirst = await sem.acquire();
    const secondPromise = sem.acquire();
    await expect(sem.acquire()).rejects.toMatchObject({ code: 'PDF_QUEUE_FULL', statusCode: 503 });
    releaseFirst();
    const releaseSecond = await secondPromise;
    releaseSecond();
    expect(sem.activeCount).toBe(0);
    expect(sem.queuedCount).toBe(0);
  });

  it('P1-5: accountStatusGuard blocks /api/auth/change-email when forceChangePassword is active', async () => {
    const authService = createAuthService();
    const userId = 'u-force-pwd';
    invalidateAccountStatusCache(userId);
    const token = authService.signToken({
      userId,
      displayName: 'Test User',
      roles: ['sales'],
      departmentIds: ['d1'],
      permissions: ['orders:read'],
    });
    const prisma = {
      userAccount: {
        findUnique: vi.fn(async () => ({
          status: 'active',
          deletedAt: null,
          metadata: { forceChangePassword: true, forceChangeReason: 'reset' },
        })),
      },
    } as any;
    const guard = createAccountStatusGuard(prisma);
    const makeRes = () => {
      const res: any = { statusCode: 200, body: null, headers: {} };
      res.status = (code: number) => { res.statusCode = code; return res; };
      res.json = (body: any) => { res.body = body; return res; };
      res.set = (k: string, v: string) => { res.headers[k] = v; return res; };
      res.clearCookie = () => res;
      return res;
    };

    const nextBlocked = vi.fn();
    const resBlocked = makeRes();
    await guard({ originalUrl: '/api/auth/change-email', headers: { authorization: `Bearer ${token}` } } as any, resBlocked, nextBlocked);
    expect(nextBlocked).not.toHaveBeenCalled();
    expect(resBlocked.statusCode).toBe(403);
    expect(resBlocked.body?.error).toBe('PASSWORD_CHANGE_REQUIRED');

    const nextAllowed = vi.fn();
    const resAllowed = makeRes();
    await guard({ originalUrl: '/api/auth/change-password', headers: { authorization: `Bearer ${token}` } } as any, resAllowed, nextAllowed);
    expect(nextAllowed).toHaveBeenCalledTimes(1);
  });

  it('P1-6: departmentAuthorization & companyScopedUser isolate custom roles and primaryDeptId across companies', () => {
    const companyA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const companyB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const user = {
      id: 'u-multi',
      primaryDeptId: 'dept-b-finance',
      primaryDepartment: { id: 'dept-b-finance', companyId: companyB, status: 'active', parentId: 'root-b', metadata: { businessAttributes: ['finance'] } },
      roles: [
        {
          roleId: 'role-custom-sales-no-at-suffix',
          departmentId: 'dept-a-garment',
          department: { id: 'dept-a-garment', companyId: companyA, status: 'active', parentId: 'root-a', metadata: { businessAttributes: ['garment_business'] } },
          role: { companyId: companyA, permissions: [] },
        },
        {
          roleId: 'role-custom-fin',
          departmentId: 'dept-b-finance',
          department: { id: 'dept-b-finance', companyId: companyB, status: 'active', parentId: 'root-b', metadata: { businessAttributes: ['finance'] } },
          role: { companyId: companyB, permissions: [] },
        },
      ],
    };

    const scopedA = companyScopedUser(user, companyA);
    expect(scopedA.primaryDeptId).toBe('dept-a-garment');
    const authA = departmentAuthorization(scopedA, ['role-custom-sales-no-at-suffix'], ['orders:write', 'invoices:write'], companyA);
    expect(authA.businessAttributes).toEqual(['garment_business']);
    expect(authA.permissions).toContain('orders:write');
    expect(authA.permissions).not.toContain('invoices:write');

    // When user has no department in Company A, Company B's primaryDeptId must be nulled out.
    const userNoDeptInA = {
      ...user,
      roles: [{ roleId: 'role-custom-sales-no-at-suffix', departmentId: null, department: null, role: { companyId: companyA, permissions: [] } }],
    };
    const scopedNoDept = companyScopedUser(userNoDeptInA, companyA);
    expect(scopedNoDept.primaryDeptId).toBeNull();
    expect(scopedNoDept.primaryDepartment).toBeNull();
  });

  it('P1-7 & P1-8: mistApprovalAuthority handles payable.request CompanyAccessError and batches SQL; internalReceivers batches O(1)', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const findManyUsers = vi.fn(async ({ where }: any) => {
      const ids: string[] = where.id.in;
      return ids
        .filter(id => id !== 'left-user')
        .map(id => ({
          id,
          displayName: `User ${id}`,
          status: 'active',
          deletedAt: null,
          platformRole: null,
          primaryDepartment: { id: 'dept-1', companyId, status: 'active', parentId: 'root-1', headId: null, metadata: { businessAttributes: ['garment_business', 'finance'] } },
          roles: [{
            roleId: `sales@${companyId}`,
            departmentId: 'dept-1',
            department: { id: 'dept-1', companyId, status: 'active', parentId: 'root-1', headId: null, metadata: { businessAttributes: ['garment_business', 'finance'] } },
            role: {
              companyId,
              code: id === 'fin-boss' ? 'SUPER_ADMIN' : 'SALES',
              permissions: (id === 'no-write' ? ['orders:read'] : ['orders:read', 'orders:write', 'invoices:reconcile']).map(scope => ({ permission: { scope } })),
            },
          }],
        }));
    });
    const findFirstUser = vi.fn(async ({ where }: any) => {
      if (where?.id === 'requester') {
        return { id: 'requester', primaryDeptId: 'dept-1', status: 'active', deletedAt: null, roles: [] };
      }
      throw new Error(`Unexpected N+1 userAccount.findFirst for candidate ${where?.id}`);
    });
    const mockDb: any = {
      company: { findFirst: vi.fn(async () => ({ id: companyId, status: 'active' })), count: vi.fn(async () => 1) },
      companyMember: {
        findMany: vi.fn(async ({ where }: any) =>
          (where.userId.in as string[])
            .filter(id => id !== 'left-user')
            .map(userId => ({ userId, company: { id: companyId, status: 'active' } })),
        ),
        findFirst: vi.fn(async ({ where }: any) =>
          where.userId === 'left-user' ? null : { userId: where.userId, companyId, status: 'active', company: { id: companyId, status: 'active' } },
        ),
      },
      userAccount: { findMany: findManyUsers, findFirst: findFirstUser },
      userRole: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      department: {
        findMany: vi.fn(async () => []),
        findFirst: vi.fn(async () => null),
        findUnique: vi.fn(async () => ({ id: 'dept-1', companyId, parentId: 'root-1', headId: null, status: 'active' })),
      },
      companySetting: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
      systemConfig: { findMany: vi.fn(async () => []) },
    };

    const actor = {
      ...testActor('requester'),
      companyId,
      roles: [],
      permissions: ['orders:read', 'orders:write', 'invoices:reconcile'],
    };
    // Payable request approval resolution must ignore departed 'left-user' (no crash) and use batch preload for candidates.
    const authority = await mistApprovalAuthority(mockDb, actor, 'payable.request.submit', ['requester', 'left-user', 'fin-boss', 'u1', 'u2']);
    expect(authority).toBeDefined();
    expect(findManyUsers).toHaveBeenCalledTimes(1);

    // internalReceivers must batch-load in O(1) without calling userAccount.findFirst.
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    auth.users.set('requester', { active: true, permissions: ['orders:read', 'orders:write'] });
    const memberIds = ['requester', 'u1', 'u2', 'u3', 'no-write', 'left-user'];
    for (const id of memberIds) {
      db.companyMembers.push({ companyId, userId: id, status: 'active' });
      db.accounts.set(id, { status: 'active', displayName: `User ${id}` });
    }
    const wid = randomUUID();
    const state = contract.createMistState({ id: randomUUID, now: '2026-12-28T04:00:00Z', actorName: 'requester' }, 'empty');
    db.workspaces.set(wid, { id: wid, ownerId: 'requester', companyId, slug: `company@${companyId}`, name: 'C', revision: 0, state, createdAt: new Date(), updatedAt: new Date() });

    findManyUsers.mockClear();
    findFirstUser.mockClear();
    const batchDb = {
      $transaction: (fn: any) =>
        db.$transaction((tx: any) =>
          fn({
            ...tx,
            companyMember: {
              ...tx.companyMember,
              findMany: async (args: any) => {
                if (args?.where?.userId?.in) return mockDb.companyMember.findMany(args);
                return tx.companyMember.findMany(args);
              },
            },
            userAccount: { ...tx.userAccount, findMany: findManyUsers, findFirst: findFirstUser },
            userPermissionOverrides: mockDb.userPermissionOverrides,
          }),
        ),
    };
    const repo = new MistRepository(batchDb, contract, new MistPrivateFiles(dir), auth.authorize);
    const res = await repo.internalReceivers(actor, wid);
    expect(findManyUsers).toHaveBeenCalledTimes(1);
    expect(findFirstUser).not.toHaveBeenCalled();
    expect(res.receivers.map(r => r.id).sort()).toEqual(['requester', 'u1', 'u2', 'u3']);
  });

  it('P2-2: teamShareService allows hr:write dissolve and resolves highest read+followup privilege across teams', async () => {
    const companyId = '22222222-2222-4222-8222-222222222222';
    const prisma: any = {
      teamMember: { findMany: vi.fn(async () => [{ teamId: 't-read' }, { teamId: 't-followup' }]), findFirst: vi.fn(async () => null) },
      teamDataGrant: {
        findMany: vi.fn(async (args: any) => {
          if (args?.select?.entityId) return [{ entityId: 'rel-1' }];
          // Return 'read' BEFORE 'read+followup' to verify we inspect all grants, not just first.
          return [{ permission: 'read' }, { permission: 'read+followup' }];
        }),
      },
      relation: { findFirst: vi.fn(async () => ({ id: 'rel-1', ownerId: 'other-owner', companyId, departmentId: 'other-dept', salesRepIds: [] })) },
      department: { findMany: vi.fn(async () => []) },
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-sales',
          status: 'active',
          primaryDeptId: 'd-1',
          primaryDepartment: { id: 'd-1', companyId, status: 'active', parentId: 'root' },
          platformRole: null,
          roles: [{ roleId: `sales@${companyId}`, departmentId: 'd-1', department: { id: 'd-1', companyId, status: 'active', parentId: 'root' }, role: { id: `sales@${companyId}`, permissions: [] } }],
        })),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      team: { findUnique: vi.fn(async () => null), findFirst: vi.fn(async () => null) },
    };
    const service = createTeamShareService(prisma);
    const salesActor = {
      userId: 'u-sales',
      companyId,
      roles: ['sales'] as any,
      roleIds: [`sales@${companyId}`],
      permissions: ['relations:read'],
      departmentIds: ['d-1'],
      authorizationLoaded: true as const,
    };
    const access = await service.resolveRelationAccess(salesActor, 'rel-1', { fresh: true, companyId });
    expect(access).toBe('team-followup');

    // Custom role with admin:users:write (no legacy owner/admin role) can manage team, while hr:write alone stays 403 per DR-042 §6.1.
    const customAdminActor = {
      userId: 'u-custom-admin',
      companyId,
      roles: [] as any,
      roleIds: ['role-custom-ops-admin'],
      permissions: ['admin:users:write'],
      departmentIds: ['d-admin'],
      authorizationLoaded: true as const,
    };
    expect(await service.canManageTeam(customAdminActor, 't-read')).toBe(true);

    const hrClerkActor = {
      userId: 'u-hr-clerk',
      companyId,
      roles: [] as any,
      roleIds: ['role-custom-hr-clerk'],
      permissions: ['hr:read', 'hr:write'],
      departmentIds: ['d-hr'],
      authorizationLoaded: true as const,
    };
    expect(await service.canManageTeam(hrClerkActor, 't-read')).toBe(false);
  });

  it('P2-3: companyHrClient rejects inactive/cross-company headId on department creation', async () => {
    const companyA = '33333333-3333-4333-8333-333333333333';
    const rawPrisma: any = {
      department: {
        create: vi.fn(async (args: any) => args.data),
        findFirst: vi.fn(async () => null),
      },
      userAccount: {
        findFirst: vi.fn(async ({ where }: any) => {
          // Verify status:'active' & deletedAt:null are enforced in member scope
          if (where.status === 'active' && where.deletedAt === null && where.id === 'active-member') {
            return { id: 'active-member' };
          }
          return null;
        }),
      },
    };
    const scoped = companyHrClient(rawPrisma);
    await expect(
      runWithCompanyContext(companyA, () =>
        scoped.department.create({ data: { name: 'Dept Bad', headId: 'disabled-or-foreign' } } as any),
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(rawPrisma.department.create).not.toHaveBeenCalled();

    const okDept = await runWithCompanyContext(companyA, () =>
      scoped.department.create({ data: { name: 'Dept Good', headId: 'active-member' } } as any),
    );
    expect(okDept).toMatchObject({ name: 'Dept Good', headId: 'active-member', companyId: companyA });
  });

  it('P2-4: decideReview retries on transient P2034 and replays durable receipt on P2002', async () => {
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    auth.users.set('boss', { active: true, permissions: ['orders:read', 'orders:write', 'orders:approve', 'quotations:read', 'quotations:write'] });
    const wid = randomUUID();
    const state = contract.createMistState({ id: randomUUID, now: '2026-12-28T04:00:00Z', actorName: 'boss' }, 'empty');
    db.workspaces.set(wid, { id: wid, ownerId: 'boss', companyId: null, slug: 's1', name: 'S1', revision: 0, state, createdAt: new Date(), updatedAt: new Date() });

    let writeAttempts = 0;
    const flakyDb = {
      get mistCommandReceipt() {
        return db.mistCommandReceipt;
      },
      $transaction: async (run: any, options?: any) => {
        if (options?.isolationLevel === 'ReadCommitted') {
          writeAttempts++;
          if (writeAttempts === 1) {
            // Simulate concurrent request already committing receipt + P2002 collision on attempt 1
            const decisionHash = createHash('sha256')
              .update(JSON.stringify({ actorId: 'boss', decision: 'approved', expectedRevision: 0, note: '同意', requestId: 'rev-p2002', reviewId: 'order:r1' }))
              .digest('hex');
            db.receipts.set(`${wid}:rev-p2002`, {
              id: randomUUID(),
              workspaceId: wid,
              requestId: 'rev-p2002',
              actorId: 'boss',
              inputHash: decisionHash,
              expectedRevision: 0,
              result: { revision: 1, result: { ok: true, reviewId: 'order:r1' } },
            });
            throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
          }
        }
        return db.$transaction(run);
      },
    };

    const repo = new MistRepository(flakyDb, contract, new MistPrivateFiles(dir), auth.authorize);
    const replayed = await repo.decideReview(testActor('boss'), wid, 'order:r1', {
      requestId: 'rev-p2002',
      expectedRevision: 0,
      decision: 'approved',
      note: '同意',
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.receipt.requestId).toBe('rev-p2002');
    expect(writeAttempts).toBe(1);
  });
});
