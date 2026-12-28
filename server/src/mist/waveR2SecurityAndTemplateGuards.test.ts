import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { publicOriginAllowed } from '../shared/bambookPublicOrigins';
import { createPublicEntryHostGuard } from '../auth/publicEntryHostGuard';
import { DOC_PRINT_BASE_STYLES } from '../templates/docPrintBase';
import { renderCustomerStatementHtml } from '../templates/customerStatement';
import { createAuthRouter } from '../auth/route';
import { createAuthService } from '../auth/service';
import { listTeamMemberCandidates } from '../hr/teamMembershipService';

describe('Wave R2 企业入口 CSRF、HR 降职清理、认证/路由入参校验与 PDF 版面防护', () => {
  it('R2 P1-1: publicOriginAllowed 与 publicEntryHostGuard 对企业入口强制同源 HTTPS，阻断兄弟子域/外域/明文降级/伪造 Referer CSRF', async () => {
    expect(publicOriginAllowed('bambook.sylway.cloud', 'https://bambook.sylway.cloud')).toBe(true);
    expect(publicOriginAllowed('bambook.sylway.cloud', 'https://bambook-customer.sylway.cloud')).toBe(false);
    expect(publicOriginAllowed('bambook.sylway.cloud', 'https://evil.example')).toBe(false);
    expect(publicOriginAllowed('bambook.sylway.cloud', 'http://bambook.sylway.cloud')).toBe(false);
    expect(publicOriginAllowed('bambook.sylway.cloud', 'null')).toBe(false);

    const app = express();
    app.use('/api', createPublicEntryHostGuard('main'));
    app.post('/api/auth/logout', (_req, res) => res.json({ ok: true }));

    expect((await request(app).post('/api/auth/logout').set('Host', 'bambook.sylway.cloud').set('Origin', 'https://bambook-customer.sylway.cloud')).status).toBe(403);
    expect((await request(app).post('/api/auth/logout').set('Host', 'bambook.sylway.cloud').set('Referer', 'https://evil.example/csrf.html')).status).toBe(403);
    expect((await request(app).post('/api/auth/logout').set('Host', 'bambook.sylway.cloud').set('Origin', 'https://bambook.sylway.cloud')).status).toBe(200);
  });

  it('R2 P2-1: listTeamMemberCandidates 显式使用轻量 select（不含 avatarUrl）与有界 take', async () => {
    const userFindMany = vi.fn(async () => [
      { id: 'u-1', displayName: '员工甲', email: 'a@test.local', status: 'active', deletedAt: null, passwordHash: 'hash', metadata: {} },
    ]);
    const tmFindMany = vi.fn(async () => []);
    const prisma: any = {
      team: {
        findUnique: vi.fn(async () => ({
          id: 't-1', deletedAt: null, status: 'active', departmentId: 'd-1',
          department: { id: 'd-1', parentId: 'root', status: 'active', companyId: 'co-1' },
        })),
      },
      userAccount: { findMany: userFindMany },
      teamMember: { findMany: tmFindMany },
    };
    const res = await listTeamMemberCandidates(prisma, 't-1');
    expect(res).toEqual([{ id: 'u-1', displayName: '员工甲', email: 'a@test.local' }]);
    const userQuery = userFindMany.mock.calls[0][0];
    expect(userQuery.select).toBeDefined();
    expect(userQuery.select.avatarUrl).toBeUndefined();
    expect(userQuery.take).toBeLessThanOrEqual(2000);
    expect(tmFindMany.mock.calls[0][0].take).toBeLessThanOrEqual(5000);
  });

  it('R2 P2-4: /auth/switch-company 拦截非 UUID companyId 返回 400，/auth/change-password 与 /change-email 拦截非字符串密码返回 400', async () => {
    const auth = createAuthService();
    const token = auth.signToken({ userId: 'u-1', displayName: '测试', roles: ['sales'] as any, permissions: [], departmentIds: [] });
    const companyMemberFindFirst = vi.fn(async () => null);
    const mockUser = {
      id: 'u-1', email: 'u1@test.local', displayName: '测试', status: 'active', deletedAt: null,
      passwordHash: '$2a$10$abcdefghijklmnopqrstuv', metadata: {}, roles: [],
    };
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn(async () => mockUser),
        findFirst: vi.fn(async () => mockUser),
      },
      authSessionRevocation: { findUnique: vi.fn(async () => null) },
      companyMember: { findFirst: companyMemberFindFirst },
    };
    const app = express();
    app.use(express.json());
    app.use('/api/auth', createAuthRouter({ prisma, loginRateLimit: false, passwordVerifyRateLimit: false }));

    const sw = await request(app)
      .post('/api/auth/switch-company')
      .set('Authorization', `Bearer ${token}`)
      .send({ companyId: 'not-a-valid-uuid' });
    expect(sw.status).toBe(400);
    expect(companyMemberFindFirst).not.toHaveBeenCalled();

    const cp = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: { bad: 1 }, newPassword: 'NewStrongPassword123!' });
    expect(cp.status).toBe(400);

    const ce = await request(app)
      .post('/api/auth/change-email')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 123456, newEmail: 'new@test.local', code: '123456' });
    expect(ce.status).toBe(400);
  });

  it('R2 P2-6: docPrintBase .doc-meta 具备 max-width 与换行约束，customerStatement 仅锁 invoice-group 而不锁待核销整表 tbody', () => {
    expect(DOC_PRINT_BASE_STYLES).toMatch(/\.doc-meta\s*\{[^}]*max-width:\s*45%[^}]*overflow-wrap:\s*anywhere/);
    const html = renderCustomerStatementHtml({
      statementNo: 'SOA-2026-0001',
      seq: 1,
      templateVersion: 2,
      asOf: '2026-10-15',
      generatedAt: '2026-10-15T08:00:00Z',
      generatedBy: '财务',
      generatedById: 'u-fin',
      issuer: { legalName: '演示公司', englishName: 'Demo Co.', address: '上海', englishAddress: 'Shanghai', phone: '123', email: 'a@b.c' },
      customer: { id: 'c1', name: '客户甲', code: 'C01', city: 'Paris', country: 'FR', terms: 'T/T' },
      sections: [{
        currency: 'USD',
        lines: [{ invoiceId: 'i1', code: 'CI-1', reference: 'SO-1', issuedAt: '2026-10-01', due: '2026-10-31', amount: '100.00', received: '0.00', credited: '0.00', open: '100.00', daysOverdue: null, bucket: 'not-due' }],
        unapplied: [{ receiptId: 'r1', code: 'BR-1', date: '2026-10-10', reference: 'WIRE', amount: '50.00' }],
        totalOpen: '100.00', totalUnapplied: '50.00', net: '50.00', aging: [{ bucket: 'not-due', amount: '100.00' }], remit: [],
      }],
    });
    expect(html).toContain('<tbody class="invoice-group">');
    expect(html).toContain('tbody.invoice-group{break-inside:avoid;page-break-inside:avoid}');
    expect(html).not.toMatch(/[^.]tbody\{break-inside:avoid/);
  });
});
