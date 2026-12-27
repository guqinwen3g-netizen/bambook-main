import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createAuthService } from '../auth/service';
import { createAuthRouter } from '../auth/route';
import { createVerificationStore } from '../auth/verification';
import { createAccountStatusGuard, invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { createAdminRouter } from '../admin/route';
import { setCompanyAccountAccess } from '../admin/companyAccountLifecycle';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { createHRRouter } from '../hr/route';
import { buildAuditLogQuery } from '../audit/entityQuery';
import { createPlatformVoiceStore } from '../ai/platformVoice';
import { generatedDocumentImages } from './generatedDocumentPrint';
import { mistInvoiceDate } from '../shared/mistFxRates';
import { __resetDailyBriefForceCooldownForTest } from './repository';
import { deferPlatformJob, TASK_FIELD, TASK_HASH, TASK_PREFIX } from './agentTasks';
import { createMistLocalRuntime } from './local';
import { createMistServer } from './server';
import { resetDailyBriefProcessStateForTests, waitDailyBriefInFlightForTests } from './dailyBrief';
import { sessionRevocationStore } from '../auth/__tests__/sessionRevocationStore';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await waitDailyBriefInFlightForTests();
  resetDailyBriefProcessStateForTests();
  __resetDailyBriefForceCooldownForTest();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function callMcpServer(kbDir: string, calls: Array<{ id: number; method: string; params?: any }>): Promise<any[]> {
  const scriptPath = path.resolve(__dirname, '../../knowledge-base-scripts/bambook-mcp-server.js');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      env: { ...process.env, BAMBOOK_KB_DIR: kbDir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const responses: any[] = [];
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('MCP server timed out'));
    }, 10_000);
    child.stdout.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) responses.push(JSON.parse(line));
        nl = buffer.indexOf('\n');
      }
      if (responses.length >= calls.length) {
        clearTimeout(timer);
        child.kill('SIGTERM');
        resolve(responses);
      }
    });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    for (const msg of calls) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
    }
  });
}

describe('Wave G security, multi-tenant lifecycle, HR, approval, PDF & clock integrity', () => {
  it('[G1 P1-1] bambook-mcp-server blocks shell injection, unsafe git flags, sibling-prefix traversal & symlink escape while allowing safe read-only calls', async () => {
    const base = await makeTempDir('waveg-mcp-');
    const kbDir = path.join(base, 'kb');
    const siblingDir = path.join(base, 'kb-secret');
    await mkdir(kbDir, { recursive: true });
    await mkdir(siblingDir, { recursive: true });
    await writeFile(path.join(kbDir, 'ok.md'), 'hello-bambook\n', 'utf8');
    await writeFile(path.join(siblingDir, 'leak.txt'), 'secret-sibling\n', 'utf8');
    await symlink(path.join(siblingDir, 'leak.txt'), path.join(kbDir, 'escape-link.txt'));

    const res = await callMcpServer(kbDir, [
      { id: 1, method: 'tools/call', params: { name: 'execute_command', arguments: { command: 'ls; id' } } },
      { id: 2, method: 'tools/call', params: { name: 'execute_command', arguments: { command: 'git -c core.sshCommand=id status' } } },
      { id: 3, method: 'tools/call', params: { name: 'execute_command', arguments: { command: 'node -e "process.exit(0)"' } } },
      { id: 4, method: 'tools/call', params: { name: 'read_file', arguments: { filePath: path.join(siblingDir, 'leak.txt') } } },
      { id: 5, method: 'tools/call', params: { name: 'read_file', arguments: { filePath: 'escape-link.txt' } } },
      { id: 6, method: 'tools/call', params: { name: 'read_file', arguments: { filePath: 'ok.md' } } },
      { id: 7, method: 'tools/call', params: { name: 'execute_command', arguments: { command: 'pwd' } } },
    ]);

    const byId = new Map(res.map(r => [r.id, r]));
    const parsePayload = (id: number) => JSON.parse(byId.get(id)?.result?.content?.[0]?.text || '{}');
    expect(parsePayload(1)).toMatchObject({ success: false });
    expect(parsePayload(2)).toMatchObject({ success: false });
    expect(parsePayload(3)).toMatchObject({ success: false });
    expect(byId.get(4)?.error).toBeDefined();
    expect(byId.get(5)?.error).toBeDefined();
    expect(byId.get(6)?.result?.content?.[0]?.text).toContain('hello-bambook');
    expect(parsePayload(7)).toMatchObject({ success: true });
    expect(String(parsePayload(7).stdout)).toContain('kb');
  });

  it('[G1 P1-2 & P2-1 & P2-2] auth/me preserves platformCompany session on suspended company; send-code rejects reset_password & unauthenticated change_email; accountStatusGuard blocks PATCH /api/auth/me under forceChangePassword', async () => {
    const auth = createAuthService();
    const verification = createVerificationStore();
    const roleId = `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${COMPANY_A}`;
    const platformToken = auth.signToken({
      userId: 'plat-op-1',
      displayName: 'Platform Ops',
      roles: ['owner'],
      permissions: ['users:admin'],
      departmentIds: [],
      companyId: COMPANY_A,
      platformCompany: { companyId: COMPANY_A, companyName: 'Suspended Tenant', startedAt: new Date().toISOString() },
    } as any);
    const tenantToken = auth.signToken({
      userId: 'tenant-u-1',
      displayName: 'Tenant User',
      roles: ['sales'],
      permissions: [],
      departmentIds: [],
      companyId: COMPANY_A,
    } as any);

    const prisma: any = {
      authSessionRevocation: sessionRevocationStore(),
      company: {
        findUnique: vi.fn(async () => ({ id: COMPANY_A, name: 'Suspended Tenant', slug: 'susp', status: 'suspended', settings: {} })),
        findFirst: vi.fn(async () => ({ id: COMPANY_A, name: 'Suspended Tenant', slug: 'susp', status: 'suspended', settings: {} })),
      },
      role: {
        findFirst: vi.fn(async () => ({
          id: roleId,
          companyId: COMPANY_A,
          code: SYSTEM_ROLE_IDS.SUPER_ADMIN,
          name: '超级管理员',
          permissions: [{ permission: { scope: 'users:admin' } }],
        })),
      },
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => (
          where?.companyId_userId?.userId === 'tenant-u-1'
            ? { companyId: COMPANY_A, userId: 'tenant-u-1', status: 'active', company: { id: COMPANY_A, status: 'suspended' } }
            : null
        )),
        findFirst: vi.fn(async ({ where }: any) => (
          where?.userId === 'tenant-u-1'
            ? { companyId: COMPANY_A, userId: 'tenant-u-1', status: 'active', company: { id: COMPANY_A, status: 'suspended' } }
            : null
        )),
        findMany: vi.fn(async () => []),
      },
      department: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => ({
          id: where.id,
          email: `${where.id}@demo.test`,
          displayName: where.id,
          platformRole: where.id === 'plat-op-1' ? 'platform_admin' : null,
          status: 'active',
          deletedAt: null,
          primaryDeptId: null,
          primaryDepartment: null,
          metadata: where.id === 'must-change-1' ? { forceChangePassword: true } : {},
          roles: [],
          companyMembers: where.id === 'tenant-u-1' ? [{ companyId: COMPANY_A, status: 'active', company: { id: COMPANY_A, status: 'suspended' } }] : [],
        })),
        findFirst: vi.fn(async () => null),
      },
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };

    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/auth', createAuthRouter({ prisma, auth, verification, email: { sendVerificationCode: vi.fn().mockResolvedValue(undefined) } as any }));

    // Suspended company blocks normal tenant /me -> 403, but allows platformCompany /me -> 200
    const tenantMe = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tenantToken}`);
    expect(tenantMe.status).toBe(403);
    const platMe = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${platformToken}`);
    expect(platMe.status).toBe(200);
    expect(platMe.body.user?.platformCompany?.companyId).toBe(COMPANY_A);

    // send-code rejects reset_password (400) and unauthenticated change_email (401)
    const resetRes = await request(app).post('/api/auth/send-code').send({ email: 'a@demo.test', purpose: 'reset_password' });
    expect(resetRes.status).toBe(400);
    expect(resetRes.body.error).toBe('INVALID_PURPOSE');

    const unauthChange = await request(app).post('/api/auth/send-code').send({ email: 'new@demo.test', purpose: 'change_email' });
    expect(unauthChange.status).toBe(401);

    // accountStatusGuard allows GET /api/auth/me but blocks PATCH /api/auth/me when forceChangePassword is set
    invalidateAccountStatusCache('must-change-1');
    const guardApp = express();
    guardApp.use(express.json());
    guardApp.use('/api', createAccountStatusGuard(prisma));
    guardApp.get('/api/auth/me', (_req, res) => res.json({ ok: true }));
    guardApp.patch('/api/auth/me', (_req, res) => res.json({ ok: true }));

    const forceToken = auth.signToken({
      userId: 'must-change-1',
      displayName: 'Need Change',
      roles: ['sales'],
      permissions: [],
      departmentIds: [],
      companyId: COMPANY_A,
    } as any);

    await request(guardApp).get('/api/auth/me').set('Authorization', `Bearer ${forceToken}`).expect(200);
    const patchRes = await request(guardApp).patch('/api/auth/me').set('Authorization', `Bearer ${forceToken}`).send({ displayName: 'Hijacked' });
    expect(patchRes.status).toBe(403);
    expect(patchRes.body.error).toBe('PASSWORD_CHANGE_REQUIRED');

    // Verify platformToken decodes platformCompany claim cleanly
    expect(auth.verifyToken(platformToken)?.platformCompany?.companyId).toBe(COMPANY_A);
  });

  it('[G1 P1-3] setCompanyAccountAccess prevents disabling last owner, last admin, and concurrent-revoked actor', async () => {
    const makeTx = (opts: { actorStatus?: string; targetRoleCode?: string; otherCount?: number }) => {
      const tx: any = {
        $queryRaw: vi.fn(async () => [{ id: COMPANY_A }]),
        companyMember: {
          findUnique: vi.fn(async ({ where }: any) => {
            const uid = where.companyId_userId.userId;
            if (uid === 'actor-1') {
              return { companyId: COMPANY_A, userId: 'actor-1', status: opts.actorStatus ?? 'active', user: { id: 'actor-1', status: 'active', deletedAt: null } };
            }
            return {
              companyId: COMPANY_A,
              userId: uid,
              status: 'active',
              company: { id: COMPANY_A, status: 'active', settings: { administratorIds: [] } },
              user: { id: uid, status: 'active', deletedAt: null },
            };
          }),
          count: vi.fn(async () => opts.otherCount ?? 0),
          update: vi.fn(async () => ({})),
        },
        userRole: {
          findMany: vi.fn(async () => [{ role: { id: `${opts.targetRoleCode}@${COMPANY_A}`, code: opts.targetRoleCode, companyId: COMPANY_A } }]),
        },
        employeeProfile: { findFirst: vi.fn(async () => null) },
      };
      return { $transaction: async (fn: any) => fn(tx) } as any;
    };

    await expect(setCompanyAccountAccess(makeTx({ actorStatus: 'suspended', targetRoleCode: SYSTEM_ROLE_IDS.SALES }), {
      companyId: COMPANY_A, userId: 'target-1', actorId: 'actor-1', enabled: false,
    })).rejects.toMatchObject({ statusCode: 401, code: 'SESSION_REVOKED' });

    await expect(setCompanyAccountAccess(makeTx({ targetRoleCode: SYSTEM_ROLE_IDS.SUPER_ADMIN, otherCount: 0 }), {
      companyId: COMPANY_A, userId: 'owner-last', actorId: 'actor-1', enabled: false,
    })).rejects.toMatchObject({ statusCode: 409, code: 'LAST_OWNER' });

    await expect(setCompanyAccountAccess(makeTx({ targetRoleCode: SYSTEM_ROLE_IDS.ADMIN, otherCount: 0 }), {
      companyId: COMPANY_A, userId: 'admin-last', actorId: 'actor-1', enabled: false,
    })).rejects.toMatchObject({ statusCode: 409, code: 'LAST_ADMIN' });
  });

  it('[G1 P1-4 / G2 P1-1 & G1 P1-5] erase-personal-data wipes EmployeeProfile PII & 6 governance pointers; reset-password rejects pending & shared multi-company accounts', async () => {
    const auth = createAuthService();
    const ownerTok = auth.signToken({
      userId: 'owner-1',
      displayName: 'Owner',
      roles: ['owner'],
      permissions: ['users:read', 'users:write', 'users:admin'],
      departmentIds: [],
      companyId: COMPANY_A,
    } as any);

    const empUpdateMany = vi.fn(async () => ({ count: 1 }));
    const deptUpdateMany = vi.fn(async () => ({ count: 1 }));
    const teamUpdateMany = vi.fn(async () => ({ count: 1 }));
    const teamMemberUpdateMany = vi.fn(async () => ({ count: 1 }));
    const orderApprovalUpdateMany = vi.fn(async () => ({ count: 1 }));
    const overrideUpdateMany = vi.fn(async () => ({ count: 1 }));
    const companyUpdate = vi.fn(async () => ({}));

    const txErase: any = {
      $queryRaw: vi.fn(async () => [{ id: 'target-erase' }]),
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'target-erase',
          displayName: 'Departed User',
          email: 'departed@demo.test',
          status: 'active',
          deletedAt: null,
          metadata: {},
          roles: [{ role: { id: 'r1', code: SYSTEM_ROLE_IDS.SALES, name: '业务员', companyId: COMPANY_A } }],
        })),
        update: vi.fn(async () => ({})),
      },
      companyMember: {
        findUnique: vi.fn(async () => ({ companyId: COMPANY_A, userId: 'target-erase', status: 'active' })),
        findMany: vi.fn(async () => [{ companyId: COMPANY_A, status: 'active' }]),
        count: vi.fn(async () => 1),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      userRole: {
        findMany: vi.fn(async () => [{ role: { id: 'r1', code: SYSTEM_ROLE_IDS.SALES, name: '业务员', companyId: COMPANY_A } }]),
        deleteMany: vi.fn(async () => ({ count: 1 })),
      },
      agentToolRun: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      agentMemory: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      agentMessage: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      agentSession: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      employeeProfile: { updateMany: empUpdateMany },
      department: { updateMany: deptUpdateMany },
      team: { updateMany: teamUpdateMany },
      teamMember: { updateMany: teamMemberUpdateMany },
      orderApprovalAuthority: { updateMany: orderApprovalUpdateMany },
      userPermissionOverrides: { updateMany: overrideUpdateMany },
      company: {
        findUnique: vi.fn(async () => ({ id: COMPANY_A, settings: { administratorIds: ['owner-1', 'target-erase'] } })),
        update: companyUpdate,
      },
      authSessionRevocation: sessionRevocationStore(),
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };

    const prismaErase: any = {
      ...txErase,
      $transaction: async (fn: any) => fn(txErase),
    };
    const appErase = express();
    appErase.use(express.json());
    appErase.use('/admin', createAdminRouter({ prisma: prismaErase }));

    const eraseRes = await request(appErase)
      .post('/admin/users/target-erase/erase-personal-data')
      .set('Authorization', `Bearer ${ownerTok}`)
      .send({ reason: 'GDPR erasure test' });
    expect(eraseRes.status).toBe(200);
    expect(empUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ phone: null, emergencyContact: null, workLocation: null, notes: null, employmentStatus: 'Resigned' }),
    }));
    expect(deptUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ headId: 'target-erase' }), data: { headId: null } }));
    expect(teamUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ leaderId: 'target-erase' }), data: { leaderId: null } }));
    expect(teamMemberUpdateMany).toHaveBeenCalled();
    expect(orderApprovalUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ active: false }) }));
    expect(overrideUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isActive: false }) }));
    expect(companyUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: { settings: { administratorIds: ['owner-1'] } },
    }));

    // reset-password rejects pending account (409) and multi-company shared account (409)
    for (const scenario of ['pending', 'shared'] as const) {
      const txReset: any = {
        $queryRaw: vi.fn(async () => [{ id: 'u-reset' }]),
        userAccount: {
          findUnique: vi.fn(async () => ({
            id: 'u-reset',
            displayName: 'User Reset',
            email: 'reset@demo.test',
            status: scenario === 'pending' ? 'pending' : 'active',
            deletedAt: null,
            metadata: {},
            roles: [],
          })),
          update: vi.fn(async () => ({})),
        },
        companyMember: {
          findUnique: vi.fn(async () => ({ companyId: COMPANY_A, userId: 'u-reset', status: 'active' })),
          findMany: vi.fn(async () =>
            scenario === 'shared'
              ? [{ companyId: COMPANY_A, status: 'active' }, { companyId: '22222222-2222-4222-8222-222222222222', status: 'active' }]
              : [{ companyId: COMPANY_A, status: 'active' }],
          ),
        },
        authSessionRevocation: sessionRevocationStore(),
        auditLog: { create: vi.fn(async ({ data }: any) => data) },
      };
      const prismaReset: any = { ...txReset, $transaction: async (fn: any) => fn(txReset) };
      const appReset = express();
      appReset.use(express.json());
      appReset.use('/admin', createAdminRouter({ prisma: prismaReset }));
      const resetRes = await request(appReset)
        .post('/admin/users/u-reset/reset-password')
        .set('Authorization', `Bearer ${ownerTok}`)
        .send({});
      expect(resetRes.status).toBe(scenario === 'pending' ? 409 : 403);
      expect(txReset.userAccount.update).not.toHaveBeenCalled();
    }
  });

  it('[G1 P1-6] platformVoice encrypts apiKey at rest with MIST_AI_CREDENTIAL_KEY and refuses symlinks', async () => {
    const dir = await makeTempDir('waveg-voice-');
    const keyHex = randomBytes(32).toString('hex');
    const store = createPlatformVoiceStore({ dir, env: { MIST_AI_CREDENTIAL_KEY: keyHex } });
    const secret = 'vk-secret-demo-key-987654321';
    const saved = store.save({
      revision: 0,
      enabled: true,
      apiKey: secret,
      voice: 'zh_female_qingchezizi_uranus_bigtts',
      speed: 0,
      loudness: 0,
    });
    expect(saved.hasKey).toBe(true);
    expect(saved.configured).toBe(true);

    const diskRaw = await readFile(path.join(dir, 'platform-voice.json'), 'utf8');
    expect(diskRaw).not.toContain(secret);
    expect(store.runtime()?.apiKey).toBe(secret);

    // Symlink at platform-voice.json must be rejected
    const symDir = await makeTempDir('waveg-voice-sym-');
    const outside = path.join(dir, 'outside.json');
    await writeFile(outside, '{}', 'utf8');
    await symlink(outside, path.join(symDir, 'platform-voice.json'));
    const symStore = createPlatformVoiceStore({ dir: symDir, env: { MIST_AI_CREDENTIAL_KEY: keyHex } });
    expect(() => symStore.view()).toThrow();
  });

  it('[G2 P1-7] buildAuditLogQuery rejects nested qs objects and over-long filters with 400 INVALID_FILTER', () => {
    const nested = buildAuditLogQuery({ action: { contains: 'admin' } as any });
    expect(nested).toMatchObject({ ok: false, status: 400, error: 'INVALID_FILTER' });
    const tooLong = buildAuditLogQuery({ targetId: 'x'.repeat(129) });
    expect(tooLong).toMatchObject({ ok: false, status: 400, error: 'INVALID_FILTER' });
    const valid = buildAuditLogQuery({ action: 'user.reset_password', targetId: 'u-1' });
    expect(valid).toMatchObject({ ok: true, where: { action: 'user.reset_password', targetId: 'u-1' } });
  });

  it('[G2 P1-2 & P2-1 & P2-2] same-dept demotion clears leadership & approval authority; HR PII is redacted for hr:read-only finance; cross-dept team leader is rejected', async () => {
    const orderApprovalUpdateMany = vi.fn(async () => ({ count: 1 }));
    const teamUpdateMany = vi.fn(async () => ({ count: 1 }));
    const deptUpdateMany = vi.fn(async () => ({ count: 1 }));
    const txDemote: any = {
      $queryRaw: vi.fn(async () => [{ id: COMPANY_A }]),
      companyMember: {
        findUnique: vi.fn(async () => ({
          companyId: COMPANY_A,
          userId: 'mgr-1',
          status: 'active',
          user: { id: 'mgr-1', displayName: 'Former Manager', email: 'mgr@demo.test', status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: {} },
          company: { id: COMPANY_A, status: 'active', settings: {} },
        })),
      },
      role: {
        findMany: vi.fn(async () => [{ id: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`, code: SYSTEM_ROLE_IDS.SALES, name: '业务员', companyId: COMPANY_A }]),
      },
      department: {
        findFirst: vi.fn(async () => ({ id: 'dept-1', companyId: COMPANY_A, deletedAt: null })),
        updateMany: deptUpdateMany,
      },
      userRole: {
        findMany: vi.fn(async () => [{ roleId: `${SYSTEM_ROLE_IDS.SALES_MANAGER}@${COMPANY_A}`, departmentId: 'dept-1', role: { id: `${SYSTEM_ROLE_IDS.SALES_MANAGER}@${COMPANY_A}`, code: SYSTEM_ROLE_IDS.SALES_MANAGER, companyId: COMPANY_A } }]),
        deleteMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async () => ({})),
      },
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'mgr-1', displayName: 'Former Manager', email: 'mgr@demo.test', status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: {},
        })),
        update: vi.fn(async () => ({})),
      },
      orderApprovalAuthority: { updateMany: orderApprovalUpdateMany },
      team: { updateMany: teamUpdateMany },
      employeeProfile: { findFirst: vi.fn(async () => null) },
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };
    await saveCompanyAccountAssignment({ $transaction: async (fn: any) => fn(txDemote) } as any, {
      companyId: COMPANY_A,
      userId: 'mgr-1',
      actorId: 'owner-1',
      actorIsOwner: true,
      roles: [SYSTEM_ROLE_IDS.SALES],
      departmentId: 'dept-1',
    });
    expect(orderApprovalUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ active: false }) }));
    expect(teamUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { leaderId: null } }));
    expect(deptUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { headId: null } }));

    // HR route PII redaction & grants 403 & cross-department team leader check
    const auth = createAuthService();
    const financeTok = auth.signToken({ userId: 'fin-1', displayName: 'Finance', roles: ['finance'], permissions: [], departmentIds: [], companyId: COMPANY_A } as any);
    const ownerTok = auth.signToken({ userId: 'owner-1', displayName: 'Owner', roles: ['owner'], permissions: [], departmentIds: [], companyId: COMPANY_A } as any);
    const hrPrisma: any = {
      employeeProfile: {
        findMany: vi.fn(async () => [{
          id: 'ep-1', userId: 'u-1', companyId: COMPANY_A, phone: '13800001111', emergencyContact: 'Mom 139', notes: 'Private medical note', employmentStatus: 'Active',
        }]),
      },
      employmentEvent: {
        findMany: vi.fn(async () => [{
          id: 'ev-1', userId: 'u-1', companyId: COMPANY_A, type: 'Terminate', reason: 'Confidential disciplinary reason', effectiveDate: '2026-12-20',
        }]),
      },
      department: {
        findFirst: vi.fn(async () => ({ id: 'dept-a', companyId: COMPANY_A, parentId: 'root-dept', status: 'active', deletedAt: null })),
        findUnique: vi.fn(async () => ({ id: 'dept-a', companyId: COMPANY_A, parentId: 'root-dept', status: 'active', deletedAt: null })),
      },
      companyMember: { findUnique: vi.fn(async () => ({ companyId: COMPANY_A, userId: 'u-other-dept', status: 'active' })) },
      userRole: { findFirst: vi.fn(async () => null) },
      team: { create: vi.fn() },
    };
    const hrApp = express();
    hrApp.use(express.json());
    hrApp.use('/hr', createHRRouter({ prisma: hrPrisma }));

    const empRes = await request(hrApp).get('/hr/employees').set('Authorization', `Bearer ${financeTok}`);
    expect(empRes.status).toBe(200);
    expect(empRes.body.employees[0]).toMatchObject({ phone: null, emergencyContact: null, notes: null });

    const evtRes = await request(hrApp).get('/hr/employment-events').set('Authorization', `Bearer ${financeTok}`);
    expect(evtRes.status).toBe(200);
    expect(evtRes.body.events[0].reason).toBeNull();

    const grantsRes = await request(hrApp).get('/hr/teams/team-1/grants').set('Authorization', `Bearer ${financeTok}`);
    expect(grantsRes.status).toBe(403);

    const crossLeaderRes = await request(hrApp)
      .post('/hr/teams')
      .set('Authorization', `Bearer ${ownerTok}`)
      .send({ departmentId: 'dept-a', name: 'Group A', leaderId: 'u-other-dept' });
    expect(crossLeaderRes.status).toBe(400);
    expect(hrPrisma.team.create).not.toHaveBeenCalled();
  });

  it('[G2 P1-5 & P1-8 & G1 P2-3 & P2-5] generatedDocumentImages enforces 8 MiB total cap; mistInvoiceDate uses Asia/Shanghai; deferPlatformJob supports 1h backoff; dailyBrief manual forceRefresh enforces cross-locale 60s cooldown', async () => {
    // 1) G2 P1-5 cumulative 8 MiB cap across multiple images
    const img5MB = Buffer.alloc(5 * 1024 * 1024, 1);
    const readSpy = vi.fn(async () => img5MB);
    const snapshot: any = {
      table: {
        columns: [{ key: 'img', label: '图', image: true }],
        rows: [{ img: 'f1' }, { img: 'f2' }, { img: 'f3' }],
      },
    };
    const inlined = await generatedDocumentImages(
      snapshot,
      [
        { id: 'f1', mimeType: 'image/png', size: img5MB.length },
        { id: 'f2', mimeType: 'image/png', size: img5MB.length },
        { id: 'f3', mimeType: 'image/png', size: img5MB.length },
      ],
      readSpy,
    );
    expect(Object.keys(inlined)).toEqual(['f1']);
    expect(readSpy).toHaveBeenCalledTimes(1);

    // 2) G2 P1-8 UTC 16:30+ maps to next Asia/Shanghai business day
    const shanghaiDay = mistInvoiceDate({ generatedDocuments: [] } as any, { issuedAt: '2026-12-31T16:30:00.000Z' });
    expect(shanghaiDay).toBe('2027-01-01');

    // 3) G1 P2-3 deferPlatformJob honours 1h delay when version matches and ignores mismatched version
    const now = Date.UTC(2026, 11, 28, 0, 0, 0);
    const taskId = randomUUID();
    const wsUuid = randomUUID();
    const storedTask = {
      schemaVersion: 1,
      workspaceId: wsUuid,
      id: taskId,
      ownerId: 'u-1',
      executor: 'platform',
      state: 'queued',
      version: 2,
      stepsUsed: 0,
      expiresAt: now + 7 * 86_400_000,
      platform: { nextRunAt: now, runtimeMs: 0, steps: [] },
    };
    let savedResult: any = null;
    const mockDb: any = {
      $queryRawUnsafe: vi.fn(async () => []),
      mistCommandReceipt: {
        findUnique: vi.fn(async () => ({
          id: 'rcpt-1',
          workspaceId: wsUuid,
          requestId: TASK_PREFIX + taskId,
          actorId: 'u-1',
          inputHash: TASK_HASH,
          result: { [TASK_FIELD]: storedTask },
        })),
        updateMany: vi.fn(async ({ data }: any) => { savedResult = data.result?.[TASK_FIELD]; return { count: 1 }; }),
      },
    };
    await deferPlatformJob(mockDb, { workspaceId: wsUuid, taskId, ownerId: 'u-1', version: 0 }, now, 3_600_000);
    expect(savedResult).toBeNull();
    await deferPlatformJob(mockDb, { workspaceId: wsUuid, taskId, ownerId: 'u-1', version: 2 }, now, 3_600_000);
    expect(savedResult?.version).toBe(3);
    expect(savedResult?.platform?.nextRunAt).toBe(now + 3_600_000);

    // 4) G1 P2-5 cross-locale manual forceRefresh cooldown (zh-CN -> en-US within 60s reuses single LLM call / skips second force call)
    const dir = await makeTempDir('waveg-brief-');
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
    const complete = vi.fn(async () => JSON.stringify({
      headline: 'Cross-locale brief test',
      items: [{ ref: 'R1', strong: 'Focus', text: 'Check active work.', urgency: 'high' }],
      followUp: 'What next?',
    }));
    const local = createMistLocalRuntime({ directory: dir });
    const app = createMistServer(undefined, { local, assistantDeps: { complete } });
    const human = request.agent(app);
    await human.get('/api/mist/session').expect(200);
    const wsId = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace.id;

    await human.post(`/api/mist/workspaces/${wsId}/daily-brief/refresh`).send({ locale: 'zh-CN' }).expect(200);
    await waitDailyBriefInFlightForTests();
    expect(complete).toHaveBeenCalledTimes(1);

    const secondLocaleRefresh = (await human.post(`/api/mist/workspaces/${wsId}/daily-brief/refresh`).send({ locale: 'en-US' }).expect(200)).body;
    await waitDailyBriefInFlightForTests();
    expect(secondLocaleRefresh.canRefresh).toBe(false);
    expect(complete).toHaveBeenCalledTimes(1);
  });
});
