import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createMistServer } from './server';
import { createAuthService } from '../auth/service';
import { createAuthRouter } from '../auth/route';
import { createPublicEntryHostGuard } from '../auth/publicEntryHostGuard';
import { createMistState, applyMistCommand, type MistContext } from '../shared/mistWorkspace';
import { ACCOUNTS, monthlyVouchers } from '../shared/mistVoucherExport';
import { shipmentCancelBlockers } from '../shared/mistFulfillment';
import { applyCustomsDeclarationCommand } from '../shared/mistCustomsDeclaration';

const ADMIN_HOST = 'bambook-admin.sylway.cloud';
const COMPANY_HOST = 'bambook.sylway.cloud';

describe('Wave L2 backend P0/P1/P2 regression guards', () => {
  it('[L2 P0-1 & P1-1] platform entry guard allows platformCompany on /api/admin & /api/hr and platform change_email send-code while blocking company register/tokens', async () => {
    const makeApp = (actor?: Record<string, unknown>) => {
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        if (actor) (req as any).actor = actor;
        next();
      });
      app.use('/api', createPublicEntryHostGuard('main'));
      app.use((_req, res) => res.json({ ok: true }));
      return app;
    };

    // Platform company session allowed on /api/admin and /api/hr on admin host
    const platCo = { userId: 'plat-1', platformCompany: { companyId: 'c1', companyName: '测试公司' } };
    expect((await request(makeApp(platCo)).get('/api/admin/users').set('Host', ADMIN_HOST)).status).toBe(200);
    expect((await request(makeApp(platCo)).get('/api/hr/personnel').set('Host', ADMIN_HOST)).status).toBe(200);
    // Ordinary company token denied on admin host
    expect((await request(makeApp({ userId: 'u1', companyId: 'c1' })).get('/api/admin/users').set('Host', ADMIN_HOST)).status).toBe(403);

    // send-code: register / anonymous denied on admin host; authenticated platform change_email allowed
    expect((await request(makeApp()).post('/api/auth/send-code').set('Host', ADMIN_HOST).send({ email: 'a@example.test', purpose: 'register' })).status).toBe(403);
    expect((await request(makeApp()).post('/api/auth/send-code').set('Host', ADMIN_HOST).send({ email: 'a@example.test', purpose: 'change_email' })).status).toBe(403);
    expect((await request(makeApp({ userId: 'plat-1', platformOnly: true })).post('/api/auth/send-code').set('Host', ADMIN_HOST).send({ email: 'a@example.test', purpose: 'change_email' })).status).toBe(200);
    expect((await request(makeApp({ userId: 'plat-1', platformOnly: true })).post('/api/auth/send-code').set('Host', ADMIN_HOST).send({ email: 'a@example.test', purpose: 'register' })).status).toBe(403);
  });

  it('[L2 P0-2] remote Mist server handles expired/malformed cookies and customer tokens on /api/auth/* cleanly without throwing 500', async () => {
    const prisma: any = {
      userAccount: { findUnique: vi.fn(async () => null) },
      revokedSession: { findUnique: vi.fn(async () => null) },
      $queryRaw: vi.fn(async () => [{ ok: 1 }]),
    };
    const app = createMistServer({ prisma, localMode: false, filesRoot: '/tmp/bambook-wave-l2-test' });
    const expiredToken = jwt.sign({ userId: 'u-exp', roles: [], permissions: [] }, process.env.JWT_SECRET || 'dev-secret-change-in-production', { expiresIn: -10 });

    // Expired cookie on /api/auth/me must return 401 (never 500)
    const meExpired = await request(app)
      .get('/api/auth/me')
      .set('Host', COMPANY_HOST)
      .set('Cookie', `bambook_session=${expiredToken}`);
    expect(meExpired.status).toBe(401);

    // Malformed bearer on /api/auth/logout must NOT crash with 500
    const logoutBad = await request(app)
      .post('/api/auth/logout')
      .set('Host', COMPANY_HOST)
      .set('Authorization', 'Bearer not.a.valid.jwt');
    expect(logoutBad.status).not.toBe(500);
  });

  it('[L2 P1-1] POST /api/auth/send-code (change_email) rejects single-device logged-out tokens via isCurrentSessionRevoked', async () => {
    const auth = createAuthService();
    const token = auth.signToken({
      userId: 'u-1', displayName: '员工', roles: [], permissions: [], departmentIds: [], sid: 'sid-revoked-1',
    } as any);
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn(async () => ({ id: 'u-1', status: 'active', deletedAt: null, metadata: null })),
        findFirst: vi.fn(async () => null),
      },
      authSessionRevocation: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (typeof where?.id === 'string') {
            return { expiresAt: new Date(Date.now() + 60_000) };
          }
          return null;
        }),
      },
    };
    const app = express();
    app.use(express.json());
    app.use('/api/auth', createAuthRouter({ prisma, sendCodeRateLimit: false }));

    const res = await request(app)
      .post('/api/auth/send-code')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'new@example.test', purpose: 'change_email' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('SESSION_REVOKED');
  });

  it('[L2 P1-2] cross-invoice credit application splits VAT by credit source invoice rather than target invoice', () => {
    const ctx: MistContext = { id: () => 'vl-1', now: '2026-10-15T04:00:00Z', actorId: 'fin', actorName: '林舒' };
    const state = createMistState(ctx, 'empty');
    state.invoices.push(
      // Source invoice: 13% domestic VAT
      {
        id: 'dvi-src', code: 'DVI-SRC', orderId: 'o1', order: 'SO-1', customerId: 'c1', customer: '华东客户',
        due: '2026-11-15', issuedAt: '2026-10-01', amount: 11300, open: 0, currency: 'CNY',
        financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 1300, vatInvoiceNo: 'V001',
      } as any,
      // Target invoice: opening receivable (NOT domestic_vat)
      {
        id: 'open-tgt', code: 'OP-TGT', orderId: '', order: '', customerId: 'c1', customer: '华东客户',
        due: '2026-11-20', issuedAt: '2026-09-01', amount: 5000, open: 3870, currency: 'CNY',
        financeStatus: 'confirmed', opening: { originalAmount: 5000, note: '期初', registeredAt: ctx.now, registeredBy: '林舒' },
      } as any,
      // Export 0% CNY invoice
      {
        id: 'exp-src', code: 'CI-EXP', orderId: 'o2', order: 'SO-2', customerId: 'c1', customer: '华东客户',
        due: '2026-11-15', issuedAt: '2026-10-02', amount: 2000, open: 0, currency: 'CNY', financeStatus: 'confirmed',
      } as any,
      // Another 13% domestic VAT target
      {
        id: 'dvi-tgt', code: 'DVI-TGT', orderId: 'o3', order: 'SO-3', customerId: 'c1', customer: '华东客户',
        due: '2026-11-20', issuedAt: '2026-10-03', amount: 11300, open: 10300, currency: 'CNY',
        financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 1300, vatInvoiceNo: 'V002',
      } as any,
    );
    state.platform.credits.push(
      { id: 'cn-dom', code: 'CN-DOM', claimId: 'cl-1', sourceInvoiceId: 'dvi-src', customerId: 'c1', currency: 'CNY', amount: 1130, createdAt: ctx.now } as any,
      { id: 'cn-exp', code: 'CN-EXP', claimId: 'cl-2', sourceInvoiceId: 'exp-src', customerId: 'c1', currency: 'CNY', amount: 1000, createdAt: ctx.now } as any,
    );
    state.platform.creditApplications.push(
      { id: 'ca-1', creditId: 'cn-dom', invoiceId: 'open-tgt', amount: 1130, at: '2026-10-12T04:00:00Z', actor: '林舒' } as any,
      { id: 'ca-2', creditId: 'cn-exp', invoiceId: 'dvi-tgt', amount: 1000, at: '2026-10-13T04:00:00Z', actor: '林舒' } as any,
    );

    const rows = monthlyVouchers(state, '2026-10');
    // Domestic credit applied to opening invoice MUST still split 13% VAT (1000 + 130)
    expect(rows.filter(l => l.source === 'CN-DOM').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 1000, null],
      [ACCOUNTS.outputVat[0], 130, null],
      [ACCOUNTS.receivable[0], null, 1130],
    ]);
    // Export 0% credit applied to domestic VAT invoice MUST NOT falsely split output VAT
    expect(rows.filter(l => l.source === 'CN-EXP').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 1000, null],
      [ACCOUNTS.receivable[0], null, 1000],
    ]);
  });

  it('[L2 P1-3, P2-1, P2-2, P2-3] blocks cancelling/editing domestic shipment with active invoice, blocks purchase cancel with pending amendment or warehouse transfer, and caps customs styles & shipment lines', () => {
    const ctx: MistContext = { id: (() => { let n = 0; return () => `vl-${++n}`; })(), now: '2026-10-15T04:00:00Z', actorId: 'ops', actorName: '后勤' };
    const state = createMistState(ctx, 'empty');

    // L2 P1-3: shipmentCancelBlockers flags active domesticShipmentId invoice
    state.invoices.push({
      id: 'dvi-1', code: 'DVI-001', orderId: 'o1', order: 'SO-1', customerId: 'c1', customer: '内销客户',
      due: '2026-11-15', issuedAt: '2026-10-10', amount: 1130, open: 1130, currency: 'CNY',
      financeStatus: 'confirmed', invoiceKind: 'domestic_vat', domesticShipmentId: 'shp-dom-1',
    } as any);
    expect(shipmentCancelBlockers(state, { id: 'shp-dom-1' } as any)).toContain('已关联有效国内含税发票，请先驳回或作废关联发票');

    // Rejected or voided domestic invoice no longer blocks
    state.invoices[0]!.financeStatus = 'rejected';
    expect(shipmentCancelBlockers(state, { id: 'shp-dom-1' } as any)).toEqual([]);

    // L2 P2-1: payable.purchase.cancel blocks pending amendment and warehouseTransfers
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-1', orderId: 'o1', lineId: 'l1', supplierId: 's1', supplier: '织厂',
      kind: 'material', item: '面料', quantity: 100, unit: 'm', price: 10, currency: 'CNY',
      due: '2026-10-30', state: 'approved', note: '', fileIds: [],
      amendments: [{ id: 'am-1', state: 'pending' }],
    } as any);
    expect(() => applyMistCommand(state, { type: 'payable.purchase.cancel', payload: { purchaseId: 'po-1', reason: '不再需要' } }, ctx))
      .toThrow('待审批的合同变更');

    state.fulfillment.purchases[0]!.amendments = [];
    (state.fulfillment.purchases[0] as any).warehouseTransfers = [{ id: 'wt-1', quantity: 20 }];
    expect(() => applyMistCommand(state, { type: 'payable.purchase.cancel', payload: { purchaseId: 'po-1', reason: '不再需要' } }, ctx))
      .toThrow('发往仓库的在途记录');

    // L2 P2-2: customs classify caps p.styles at 200
    expect(() => applyCustomsDeclarationCommand(state, {
      type: 'fulfillment.customs.classify.save',
      payload: {
        family: 'fabric',
        hsCode: '5007201100',
        declaredName: '真丝绸',
        brandType: '0',
        preference: '0',
        elements: ['机织', '桑蚕丝100%', '染色', '114cm', '68g/m2'],
        styles: Array.from({ length: 201 }, (_, i) => `ST-${i}`),
      },
    } as any, ctx)).toThrow('最多填写 200 个款号');

    // L2 P2-3: shipments.save caps p.lines at 200
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.shipments.save',
      payload: { lines: Array.from({ length: 201 }, (_, i) => ({ orderId: 'o1', lineId: `l-${i}`, quantity: 1 })) },
    }, ctx)).toThrow('最多包含 200 条明细');
  });
});
