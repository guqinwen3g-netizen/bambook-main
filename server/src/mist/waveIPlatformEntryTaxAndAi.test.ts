import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAuthService } from '../auth/service';
import { createMistServer } from './server';
import { projectState } from './access';
import { createMistState } from '../shared/mistWorkspace';
import { sessionRevocationStore } from '../auth/__tests__/sessionRevocationStore';
import { withPrivateFileLock } from '../ai/ioHelpers';
import { aiFetch } from '../ai/outboundProxy';
import { globalErrorHandler, registerUnhandledRejectionGuard } from '../lib/asyncHandler';
import { logger } from '../lib/logger';
import { createHealthHandler } from '../healthRoute';
import { teamRow } from '../shared/mistTeam';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

const emptyState = () => createMistState({ id: () => 'id', now: '2026-12-28T00:00:00Z', actorName: 'Test' }, 'empty');

describe('Wave I regression guards: platform entry P0, tax rebate isolation, lock safety, AI abort, error redaction & team clock', () => {
  it('[I2 P0-1] bambook-admin.sylway.cloud allows platform_admin on /api/mist/ai/platform-model while enforcing cross-entry isolation on /api/auth/me and /api/mist/workspaces', async () => {
    const auth = createAuthService();
    const platformToken = auth.signToken({
      userId: 'u-platform-1',
      email: 'ops@example.test',
      name: 'Platform Ops',
      role: 'platform_admin',
      permissions: [],
      platformRole: 'platform_admin',
      platformOnly: true,
      companyId: null,
      tokenVersion: 1,
    });
    const companyToken = auth.signToken({
      userId: 'u-company-1',
      email: 'member@example.test',
      name: 'Company Member',
      role: 'admin',
      permissions: ['orders:read'],
      companyId: COMPANY_A,
      tokenVersion: 1,
    });

    const prismaStub = {
      authSessionRevocation: sessionRevocationStore(),
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (where?.id === 'u-platform-1') {
            return { id: 'u-platform-1', email: 'ops@example.test', name: 'Platform Ops', status: 'active', isActive: true, tokenVersion: 1, platformRole: 'platform_admin', companyId: null, role: 'platform_admin' };
          }
          if (where?.id === 'u-company-1') {
            return { id: 'u-company-1', email: 'member@example.test', name: 'Company Member', status: 'active', isActive: true, tokenVersion: 1, platformRole: null, companyId: COMPANY_A, role: 'admin' };
          }
          return null;
        }),
      },
      company: {
        findUnique: vi.fn(async () => ({ id: COMPANY_A, name: 'Mock Co', status: 'active' })),
      },
      $queryRawUnsafe: vi.fn(async () => [{ '?column?': 1 }]),
    } as any;

    const app = createMistServer(prismaStub, { build: 'wave-i-test' });

    // 1) Platform entry calling /api/mist/ai/platform-model MUST reach the platform-model handler (NOT 403 COMPANY_ENTRY_ONLY)
    const platformModelRes = await request(app)
      .get('/api/mist/ai/platform-model')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Authorization', `Bearer ${platformToken}`);
    expect(platformModelRes.status).toBe(200);
    expect(platformModelRes.body?.error).not.toBe('COMPANY_ENTRY_ONLY');

    // 2) Platform entry calling company mist routes MUST still be blocked with 403 COMPANY_ENTRY_ONLY
    const platformWorkspacesRes = await request(app)
      .get('/api/mist/workspaces')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Authorization', `Bearer ${platformToken}`);
    expect(platformWorkspacesRes.status).toBe(403);
    expect(platformWorkspacesRes.body?.error).toBe('COMPANY_ENTRY_ONLY');

    // 3) Company token hitting platform entry /api/auth/me MUST be blocked with COMPANY_ENTRY_ONLY (req.actor populated)
    const companyOnAdminRes = await request(app)
      .get('/api/auth/me')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Authorization', `Bearer ${companyToken}`);
    expect(companyOnAdminRes.status).toBe(403);
    expect(companyOnAdminRes.body?.error).toBe('COMPANY_ENTRY_ONLY');

    // 4) Platform token hitting company entry /api/auth/me MUST be blocked with PLATFORM_ENTRY_ONLY
    const platformOnCompanyRes = await request(app)
      .get('/api/auth/me')
      .set('Host', 'bambook.sylway.cloud')
      .set('Authorization', `Bearer ${platformToken}`);
    expect(platformOnCompanyRes.status).toBe(403);
    expect(platformOnCompanyRes.body?.error).toBe('PLATFORM_ENTRY_ONLY');
  });

  it('[I2 P1-2] projectState hides treasury rebate receipts from receipts and partialReceipts when actor lacks tax:read and sensitive:tax_base', () => {
    const state = emptyState();
    state.receipts = [
      { id: 'rc-normal', code: 'RC-001', date: '2026-12-01', payer: 'Demo Buyer', amount: 1000, remaining: 1000, currency: 'USD', ref: 'INV-1', state: 'unmatched' },
      { id: 'rc-rebate', code: 'RC-TAX-1', date: '2026-12-02', payer: '国家税务总局退税专户', amount: 8888, remaining: 8888, currency: 'CNY', ref: 'REBATE-1', state: 'unmatched' },
    ];
    state.partialReceipts = [
      { id: 'rc-rebate', code: 'RC-TAX-1', date: '2026-12-02', payer: '国家税务总局退税专户', currency: 'CNY', visibleAllocatedAmount: 100, hiddenCount: 1 },
    ];
    state.exportRebate = {
      claims: [{
        id: 'reb-1',
        code: 'REB-001',
        period: '2026-12',
        status: 'received',
        taxable: 60000,
        expected: 8888,
        receipts: [{ id: 'rr-1', receiptId: 'rc-rebate', amount: 8888, date: '2026-12-02', actor: 'Finance' }],
        lines: [],
        createdAt: '2026-12-01',
        actor: 'Finance',
      }],
    } as any;

    const actor = {
      userId: 'u-fin-no-tax',
      email: 'fin@example.test',
      name: 'Finance Viewer',
      role: 'finance',
      permissions: ['invoices:read', 'vouchers:read'],
      companyId: COMPANY_A,
    } as any;

    const projected = projectState(state, actor, emptyState, 'u-owner');
    expect(projected.state.receipts.map(r => r.id)).toEqual(['rc-normal']);
    expect((projected.state.partialReceipts || []).map(r => r.id)).not.toContain('rc-rebate');
  });

  it('[I2 P1-4] withPrivateFileLock rejects symlink lockfile, reclaims stale lock atomically without leaking host paths', async () => {
    const dir = await makeTempDir('wavei-lock-');
    const targetFile = path.join(dir, 'secret-target.txt');
    await writeFile(targetFile, 'ORIGINAL', 'utf8');
    const lockPath = path.join(dir, 'store.json.lock');
    await symlink(targetFile, lockPath);

    let caughtError: Error | null = null;
    try {
      await withPrivateFileLock(path.join(dir, 'store.json'), () => 'nope');
    } catch (err) {
      caughtError = err as Error;
    }
    expect(caughtError).toBeInstanceOf(Error);
    expect(caughtError!.message).toContain('ELOOP');
    expect(caughtError!.message).not.toContain(dir);
    expect(await readFile(targetFile, 'utf8')).toBe('ORIGINAL');

    // Stale regular lockfile (> 30s) is atomically reclaimed
    await rm(lockPath, { force: true });
    await writeFile(lockPath, 'stale', 'utf8');
    const oldTime = new Date(Date.now() - 120_000);
    await utimes(lockPath, oldTime, oldTime);

    const res = await withPrivateFileLock(path.join(dir, 'store.json'), () => 'reclaimed-ok');
    expect(res).toBe('reclaimed-ok');
  });

  it('[I2 P1-5] aiFetch honors AbortSignal during hung DNS resolution', async () => {
    const ac = new AbortController();
    const hangingLookup = () => new Promise<Array<{ address: string; family: number }>>(() => { /* never resolves */ });
    const fetchPromise = aiFetch(
      'https://api.example.com/v1/chat',
      { method: 'POST', signal: ac.signal },
      { production: true, lookup: hangingLookup as any },
    );
    setTimeout(() => ac.abort(Object.assign(new Error('Client aborted'), { name: 'AbortError' })), 30);
    await expect(fetchPromise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('[I2 P2-6] globalErrorHandler maps 413/400 safely, strips query tokens and redacts credentials in logs; healthRoute redacts error logs', async () => {
    const app = express();
    app.post('/too-large', (_req, _res, next) => next(Object.assign(new Error('request entity too large'), { type: 'entity.too.large', status: 413, expose: true })));
    app.post('/bad-json', (_req, _res, next) => next(Object.assign(new SyntaxError('Unexpected token x in JSON at position 3: sk-secret-1234567890abcdef'), { type: 'entity.parse.failed', status: 400, expose: true })));
    app.get('/boom', (_req, _res, next) => next(new Error('upstream failed Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig')));
    app.use(globalErrorHandler);

    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => logger);

    const r413 = await request(app).post('/too-large');
    expect(r413.status).toBe(413);
    expect(r413.body).toEqual({ ok: false, error: 'BODY_TOO_LARGE', message: '请求超过大小限制' });

    const r400 = await request(app).post('/bad-json');
    expect(r400.status).toBe(400);
    expect(r400.body).toEqual({ ok: false, error: 'BAD_REQUEST', message: '请求格式无效' });

    const r500 = await request(app).get('/boom?token=eyJhbGciOiJIUzI1NiJ9.secret.sig');
    expect(r500.status).toBe(500);
    const [, loggedMeta] = errorSpy.mock.calls.at(-1) as [string, any];
    expect(loggedMeta.path).toBe('/boom');
    expect(String(loggedMeta.error)).not.toContain('eyJhbGciOiJIUzI1NiJ9');

    const dispose = registerUnhandledRejectionGuard();
    try {
      process.emit('unhandledRejection', new Error('leak Bearer sk-live-secret-999999999999'), Promise.resolve());
      const [, rejMeta] = errorSpy.mock.calls.at(-1) as [string, any];
      expect(String(rejMeta.reason)).not.toContain('sk-live-secret-999999999999');
    } finally {
      dispose();
    }

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const healthApp = express();
    healthApp.get('/api/health', createHealthHandler({
      prisma: { $queryRaw: async () => { throw new Error('postgres://admin:supersecret@db.internal:5432/bambook failed'); } },
      build: 'wave-i',
      authRequired: true,
      tts: () => ({ provider: 'melo', ok: false, error: 'http://user:ttspass@127.0.0.1:8888/health failed' }),
    }));
    const hRes = await request(healthApp).get('/api/health');
    expect(hRes.status).toBe(503);
    const loggedText = consoleErrorSpy.mock.calls.map(c => c.join(' ')).join('\n');
    expect(loggedText).not.toContain('supersecret');
    expect(loggedText).not.toContain('ttspass');
  });

  it('[I2 P2-7] teamRow uses isOverdueMistInvoice and guards malformed order due dates against NaN lateDays', () => {
    const state = emptyState();
    state.orders = [
      { id: 'o-bad-due', code: 'SO-BAD-DUE', customerId: 'c1', customer: 'Demo Co', season: '26AW', type: 'garment', lines: 1, qty: 100, amount: 1000, currency: 'USD', progress: 20, due: '待确认交期', orderDate: '2026-12-01', ownerId: 'u1', owner: 'Sales A', state: '生产中', tone: 'accent' } as any,
    ];
    state.invoices = [
      { id: 'inv-pending', code: 'CI-PEND', orderId: 'o-bad-due', order: 'SO-BAD-DUE', customerId: 'c1', customer: 'Demo Co', amount: 500, open: 500, currency: 'USD', due: '2026-11-01', financeStatus: 'pending' } as any,
      { id: 'inv-void', code: 'CI-VOID', orderId: 'o-bad-due', order: 'SO-BAD-DUE', customerId: 'c1', customer: 'Demo Co', amount: 500, open: 500, currency: 'USD', due: '2026-11-01', voidedAt: '2026-11-05' } as any,
      { id: 'inv-overdue', code: 'CI-OK', orderId: 'o-bad-due', order: 'SO-BAD-DUE', customerId: 'c1', customer: 'Demo Co', amount: 300, open: 300, currency: 'USD', due: '2026-12-01' } as any,
    ];

    const row = teamRow(state, { id: 'u1', name: 'Sales A' }, '2026-12-28');
    expect(row.orders).toHaveLength(1);
    expect(row.orders[0].status).toBe('nodue');
    expect(row.orders[0].lateDays).toBe(0);
    expect(Number.isNaN(row.orders[0].lateDays)).toBe(false);
    expect(row.receivables.map(r => r.id)).toEqual(['inv-overdue']);
  });
});
