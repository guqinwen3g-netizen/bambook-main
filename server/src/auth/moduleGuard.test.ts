import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createModuleAuthGuard } from './moduleGuard';
import { createAuthorizationSnapshotGuard } from './authorizationSnapshotGuard';
import type { TokenPayload } from './service';

const validKey = 'bambook-test-api-key-header-only-01';

const agentPrincipal: TokenPayload = {
  userId: 'agent-svc-1',
  displayName: 'Agent Service',
  roles: ['viewer'],
  roleIds: ['role-viewer'],
  permissions: ['orders:read'],
  departmentIds: ['dept-1'],
  companyId: 'comp-1',
};

function makeGuardedApp(withSnapshot = false) {
  const apiKeys = new Set([validKey]);
  const apiKeyActors = new Map<string, TokenPayload>([[validKey, agentPrincipal]]);

  const userRow = {
    id: agentPrincipal.userId,
    displayName: agentPrincipal.displayName,
    email: 'agent@example.test',
    status: 'active',
    deletedAt: null,
    platformRole: null,
    metadata: {},
    primaryDeptId: 'dept-1',
    primaryDepartment: { name: 'Sales' },
    companyMembers: [{ companyId: 'comp-1', status: 'active' }],
    roles: [
      {
        roleId: 'role-viewer',
        departmentId: 'dept-1',
        role: {
          id: 'role-viewer',
          companyId: 'comp-1',
          code: 'role-viewer',
          name: 'viewer',
          isSystem: false,
          permissions: [{ permission: { scope: 'orders:read' } }],
        },
      },
    ],
  };

  const prisma: any = {
    userAccount: {
      findFirst: vi.fn(async ({ where }: any) => (where.id === userRow.id ? userRow : null)),
      findUnique: vi.fn(async ({ where }: any) => (where.id === userRow.id ? userRow : null)),
    },
    company: {
      findFirst: vi.fn(async () => ({ id: 'comp-1', status: 'active' })),
      findUnique: vi.fn(async () => ({ id: 'comp-1', status: 'active' })),
    },
    companyMember: {
      findFirst: vi.fn(async () => ({ companyId: 'comp-1', userId: userRow.id, status: 'active', company: { id: 'comp-1', status: 'active' } })),
    },
    userPermissionGrant: { findMany: vi.fn(async () => []) },
    personalPermissionGrant: { findMany: vi.fn(async () => []) },
    userPermissionOverrides: { findMany: vi.fn(async () => []) },
  };

  const app = express();
  if (withSnapshot) {
    app.use('/api', createAuthorizationSnapshotGuard({ prisma, apiKeys, apiKeyActors }));
  }
  app.use('/api', createModuleAuthGuard({ requireAuth: true, apiKeys, apiKeyActors }));
  app.get('/api/ping', (req, res) => {
    res.json({
      ok: true,
      userId: (req as any).actor?.userId ?? null,
      authSource: (req as any).authSource ?? null,
      authorizationLoaded: (req as any).actor?.authorizationLoaded ?? false,
    });
  });

  return { app, prisma };
}

describe('API key header-only enforcement (rejects URL ?apiKey= leakage)', () => {
  it('createModuleAuthGuard rejects ?apiKey= query parameter with 401', async () => {
    const { app } = makeGuardedApp(false);
    const res = await request(app).get(`/api/ping?apiKey=${encodeURIComponent(validKey)}`);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('UNAUTHORIZED');
  });

  it('createModuleAuthGuard accepts X-Bambook-API-Key and legacy X-Api-Key headers', async () => {
    const { app } = makeGuardedApp(false);

    const canonical = await request(app)
      .get('/api/ping')
      .set('X-Bambook-API-Key', validKey);
    expect(canonical.status).toBe(200);
    expect(canonical.body).toMatchObject({ ok: true, userId: agentPrincipal.userId, authSource: 'api-key' });

    const legacy = await request(app)
      .get('/api/ping')
      .set('X-Api-Key', validKey);
    expect(legacy.status).toBe(200);
    expect(legacy.body).toMatchObject({ ok: true, userId: agentPrincipal.userId, authSource: 'api-key' });
  });

  it('createAuthorizationSnapshotGuard ignores ?apiKey= without DB hydration and downstream guard returns 401', async () => {
    const { app, prisma } = makeGuardedApp(true);

    const viaQuery = await request(app).get(`/api/ping?apiKey=${encodeURIComponent(validKey)}`);
    expect(viaQuery.status).toBe(401);
    expect(prisma.userAccount.findFirst).not.toHaveBeenCalled();

    const viaHeader = await request(app)
      .get('/api/ping')
      .set('X-Bambook-API-Key', validKey);
    expect(viaHeader.status).toBe(200);
    expect(viaHeader.body).toMatchObject({
      ok: true,
      userId: agentPrincipal.userId,
      authSource: 'api-key',
      authorizationLoaded: true,
    });
    expect(prisma.userAccount.findFirst).toHaveBeenCalledTimes(1);

    const viaLegacyHeader = await request(app)
      .get('/api/ping')
      .set('X-Api-Key', validKey);
    expect(viaLegacyHeader.status).toBe(200);
    expect(viaLegacyHeader.body).toMatchObject({
      ok: true,
      userId: agentPrincipal.userId,
      authSource: 'api-key',
      authorizationLoaded: true,
    });
    expect(prisma.userAccount.findFirst).toHaveBeenCalledTimes(2);
  });

  it('rejects ?apiKey= even when combined with an invalid API key header', async () => {
    const { app, prisma } = makeGuardedApp(true);
    const res = await request(app)
      .get(`/api/ping?apiKey=${encodeURIComponent(validKey)}`)
      .set('X-Bambook-API-Key', 'wrong-key');
    expect(res.status).toBe(401);
    expect(prisma.userAccount.findFirst).not.toHaveBeenCalled();
  });

  it('rejects duplicate non-string array API key headers cleanly with 401', async () => {
    const guard = createModuleAuthGuard({
      requireAuth: true,
      apiKeys: new Set([validKey]),
      apiKeyActors: new Map([[validKey, agentPrincipal]]),
    });
    const status = vi.fn().mockReturnThis();
    const json = vi.fn().mockReturnThis();
    const next = vi.fn();
    guard(
      { headers: { 'x-bambook-api-key': [validKey, validKey] }, query: { apiKey: validKey } } as any,
      { status, json } as any,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });
});
