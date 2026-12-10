import { describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import {
  DEMO_EMAIL_PATTERNS,
  DEMO_DEFAULT_PASSWORD,
  buildDemoEmailWhere,
  runProductionInit,
} from './production-init';

const STRONG_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://bambook:secret@db.prod.internal:5432/bambook_prod?schema=public',
  JWT_SECRET: 's'.repeat(48),
  MIST_MAIL_CREDENTIAL_KEY: 'm'.repeat(48),
  MIST_FILES_DIR: '/srv/bambook/shared/mist-files',
  MIST_MAIL_CREDENTIAL_DIR: '/srv/bambook/shared/mist-mail-credentials',
  RESEND_API_KEY: 're_live_123',
};

const silentLogger = { log: vi.fn(), error: vi.fn() };

describe('production-init', () => {
  it('strips both leading and trailing % from DEMO_EMAIL_PATTERNS with insensitive mode and covers @bambook.example.invalid & @sylway.local', () => {
    const where = buildDemoEmailWhere();
    const containsList = where.OR.map((c) => c.email.contains);
    expect(containsList.every((c) => !c.includes('%'))).toBe(true);
    expect(where.OR.every((c) => c.email.mode === 'insensitive')).toBe(true);
    expect(containsList).toContain('@bambook.local');
    expect(containsList).toContain('@bambook.example.invalid');
    expect(containsList).toContain('@sylway.local');
    expect(containsList).toContain('@portal.demo');
    expect(containsList).toContain('@test.local');
    expect(containsList).toContain('@example.com');
    expect(containsList).toContain('wp-owner@');
    expect(DEMO_EMAIL_PATTERNS.length).toBeGreaterThanOrEqual(7);
  });

  it('refuses --apply on demo databases unless PROD_INIT_ALLOW_DEMO=1', async () => {
    const prisma = { userAccount: { findMany: vi.fn() } };
    const result = await runProductionInit({
      prisma,
      apply: true,
      env: { ...STRONG_ENV, DATABASE_URL: 'postgresql://u:p@localhost:5432/panda_hub_local' },
      logger: silentLogger,
    });
    expect(result.exitCode).toBe(1);
    expect(result.refusedDemoDb).toBe(true);
    expect(prisma.userAccount.findMany).not.toHaveBeenCalled();
  });

  it('--apply disables demo accounts with sessionsRevokedAt + credentialVersion, cleans @example.com pending residue, and exits 0 when all checks pass', async () => {
    const safeHash = bcrypt.hashSync('UniqueStrongProd#987', 4);
    const updates: Array<{ id: string; data: any }> = [];
    const prisma = {
      userAccount: {
        findMany: vi.fn(async ({ where }: any) => {
          if (where?.status === 'pending') {
            return [{ id: 'usr_pending_1', email: 'E2E@EXAMPLE.COM', status: 'pending', metadata: { selfRegistration: 'join' } }];
          }
          if (where?.OR?.some((c: any) => c?.email?.contains === '@bambook.local')) {
            return [
              { id: 'usr_demo_1', email: 'alice@bambook.local', status: 'active', metadata: { roleHint: 'demo' } },
              { id: 'usr_demo_2', email: 'seed@bambook.example.invalid', status: 'active', metadata: null },
              { id: 'usr_demo_3', email: 'dev@sylway.local', status: 'active', metadata: { existing: true } },
              { id: 'usr_pending_1', email: 'E2E@EXAMPLE.COM', status: 'pending', metadata: { selfRegistration: 'join' } },
            ];
          }
          // owner query
          return [{ id: 'usr_owner_real', email: 'owner@realcompany.com', passwordHash: safeHash, status: 'active' }];
        }),
        update: vi.fn(async ({ where, data }: any) => {
          updates.push({ id: where.id, data });
          return { id: where.id, ...data };
        }),
      },
      customerUser: {
        findMany: vi.fn(async () => [{ id: 'cusu_1', email: 'buyer@portal.demo', status: 'active' }]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      companyMember: {
        updateMany: vi.fn(async () => ({ count: 4 })),
      },
      userVerificationCode: {
        count: vi.fn(async () => 3),
        deleteMany: vi.fn(async () => ({ count: 3 })),
      },
    };

    const fixedNow = new Date('2026-12-10T10:00:00.000Z');
    const result = await runProductionInit({
      prisma,
      apply: true,
      env: STRONG_ENV,
      serverRoot: '/srv/bambook/releases/r1/server',
      now: fixedNow,
      logger: silentLogger,
    });

    expect(result.exitCode).toBe(0);
    expect(result.highRiskIssues).toEqual([]);
    expect(result.cleanedPendingCount).toBe(1);
    expect(result.disabledInternalCount).toBe(3);
    expect(result.deactivatedMemberCount).toBe(4);
    expect(result.disabledPortalCount).toBe(1);
    expect(result.deletedCodeCount).toBe(3);

    // CompanyMember rows for disabled demo/pending users are synchronously set to status='inactive'
    expect(prisma.companyMember.updateMany).toHaveBeenCalledWith({
      where: {
        userId: { in: expect.arrayContaining(['usr_pending_1', 'usr_demo_1', 'usr_demo_2', 'usr_demo_3']) },
        status: { not: 'inactive' },
      },
      data: { status: 'inactive' },
    });

    // Every disabled internal user has status='disabled', sessionsRevokedAt, and unique credentialVersion
    expect(updates).toHaveLength(4);
    const pendingUpdate = updates.find((u) => u.id === 'usr_pending_1')!;
    expect(pendingUpdate.data.status).toBe('disabled');
    expect(pendingUpdate.data.deletedAt).toBe(BigInt(fixedNow.getTime()));
    expect(pendingUpdate.data.metadata.sessionsRevokedAt).toBe(fixedNow.toISOString());
    expect(typeof pendingUpdate.data.metadata.credentialVersion).toBe('string');
    expect(pendingUpdate.data.metadata.selfRegistration).toBe('join');

    const demoUpdate = updates.find((u) => u.id === 'usr_demo_1')!;
    expect(demoUpdate.data.status).toBe('disabled');
    expect(demoUpdate.data.deletedAt).toBeUndefined();
    expect(demoUpdate.data.metadata.roleHint).toBe('demo');
    expect(demoUpdate.data.metadata.sessionsRevokedAt).toBe(fixedNow.toISOString());
    expect(demoUpdate.data.metadata.credentialVersion).not.toBe(pendingUpdate.data.metadata.credentialVersion);
  });

  it('checks ALL active owner/admin accounts for default password and returns exitCode 2 on unresolved high-risk items', async () => {
    const safeHash = bcrypt.hashSync('AnotherGoodPass#1', 4);
    const demoHash = bcrypt.hashSync(DEMO_DEFAULT_PASSWORD, 4);

    const prisma = {
      userAccount: {
        findMany: vi.fn(async ({ where }: any) => {
          if (where?.status === 'pending') return [];
          if (where?.OR?.some((c: any) => c?.email?.contains === '@bambook.local')) return [];
          // Multiple owners: first is safe, second STILL has default password!
          return [
            { id: 'usr_owner_1', email: 'owner@co-a.com', passwordHash: safeHash, status: 'active' },
            { id: 'usr_owner_2', email: 'boss@co-b.com', passwordHash: demoHash, status: 'active' },
          ];
        }),
        update: vi.fn(),
      },
      customerUser: {
        findMany: vi.fn(async () => []),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      userVerificationCode: {
        count: vi.fn(async () => 0),
        deleteMany: vi.fn(async () => ({ count: 0 })),
      },
    };

    const result = await runProductionInit({
      prisma,
      apply: true,
      env: {
        DATABASE_URL: STRONG_ENV.DATABASE_URL,
        JWT_SECRET: 'short', // fatal
        BAMBOOK_DEV_PANEL: '1', // fatal
        // missing MIST_FILES_DIR & MIST_MAIL_CREDENTIAL_KEY -> fatal
      },
      serverRoot: '/srv/bambook/releases/r1/server',
      logger: silentLogger,
    });

    expect(result.exitCode).toBe(2);
    expect(result.ownersChecked).toBe(2);
    expect(result.ownersWithDefaultPassword).toEqual(['boss@co-b.com']);
    expect(result.highRiskIssues.some((m) => m.includes('boss@co-b.com'))).toBe(true);
    expect(result.highRiskIssues.some((m) => m.includes('JWT_SECRET'))).toBe(true);
    expect(result.highRiskIssues.some((m) => m.includes('MIST_FILES_DIR'))).toBe(true);
    expect(result.highRiskIssues.some((m) => m.includes('MIST_MAIL_CREDENTIAL_KEY'))).toBe(true);
    expect(result.highRiskIssues.some((m) => m.includes('BAMBOOK_DEV_PANEL'))).toBe(true);
  });

  it('dry-run exits 2 when demo accounts still remain active', async () => {
    const safeHash = bcrypt.hashSync('UniqueStrongProd#987', 4);
    const prisma = {
      userAccount: {
        findMany: vi.fn(async ({ where }: any) => {
          if (where?.status === 'pending') return [];
          if (where?.OR?.some((c: any) => c?.email?.contains === '@bambook.local')) {
            return [{ id: 'u1', email: 'demo@sylway.local', status: 'active', metadata: null }];
          }
          return [{ id: 'o1', email: 'owner@co.com', passwordHash: safeHash, status: 'active' }];
        }),
        update: vi.fn(),
      },
      customerUser: { findMany: vi.fn(async () => []), updateMany: vi.fn() },
      userVerificationCode: { count: vi.fn(async () => 0), deleteMany: vi.fn() },
    };

    const result = await runProductionInit({
      prisma,
      apply: false,
      env: STRONG_ENV,
      serverRoot: '/srv/bambook/releases/r1/server',
      logger: silentLogger,
    });

    expect(result.exitCode).toBe(2);
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });
});
