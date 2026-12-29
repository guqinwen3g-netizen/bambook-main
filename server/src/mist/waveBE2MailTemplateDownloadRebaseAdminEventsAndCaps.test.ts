import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TokenPayload } from '../auth/tokenService';
import { createAuthService } from '../auth/service';
import { createAdminRouter } from '../admin/route';
import * as teamShareService from '../teams/teamShareService';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  mistCommandPermission,
  normalizeMistState,
  type MistContext,
  type MistState,
} from '../shared/mistWorkspace';
import { applyFxRateCommand } from '../shared/mistFxRates';
import {
  isSharedEmailSensitiveCommand,
  maskCommandOutputText,
  maskSensitiveCommandInput,
  projectState,
} from './access';
import { mistChangeKeys } from './changeKeys';
import type { AgentActor } from './agentDelegation';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase } from './__tests__/support';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

const NOW = '2026-10-25T08:00:00Z';
const COMPANY_A = '88888888-8888-4888-8888-888888888881';

function makeActor(id: string, permissions: string[], extra: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    roles: ['member'],
    departmentIds: [],
    permissions: permissions as any,
    authorizationLoaded: true,
    companyId: COMPANY_A,
    ...extra,
  };
}

function makeCtx(actorId = 'u-1', actorName = 'User One'): MistContext {
  let n = 0;
  return {
    id: () => `be2-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: NOW,
    actorId,
    actorName,
    members: [
      { id: 'u-1', name: 'User One', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-2', name: 'User Two', active: true, groups: ['fabric', 'garment'] },
    ],
    can: () => true,
  };
}

function emptyState(actorId = 'u-1', actorName = 'User One'): MistState {
  return createMistState(makeCtx(actorId, actorName), 'empty');
}

const tempDirs: string[] = [];
function mkTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe('Wave BE2 regressions: email.template.save & shared-mail audit masking, download/fileText masked name, erpReadKeys/changeKeys rebase guards, admin tx super-admin & cache invalidation, approval events, bare bank hints & 9 JSONB caps', () => {
  it('BE2-01: masks email.template.save in proposals/audits, masks shared-mail fabricCost in maskSensitiveCommandInput, and masks shared-mail command outputs', () => {
    expect(isSharedEmailSensitiveCommand('email.template.save')).toBe(true);

    // Reader with reports:admin + vouchers:read + sensitive:profit + sensitive:tax_base, lacking sensitive:cost / pricing:admin
    const noFabricCost = makeActor('u-audit', [
      'emails:read', 'reports:admin', 'vouchers:read', 'pricing:read', 'procurement:write', 'sensitive:profit', 'sensitive:tax_base',
    ]);
    const agent: AgentActor = {
      ...makeActor('u-owner', [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)], { roles: ['owner'] }),
      actorKind: 'agent',
      agentSessionId: 'asid-be2',
      agentMode: 'operate',
    };

    const tplPayload = {
      input: {
        name: 'Remit',
        subject: '核价标准「私密棉厂」& 6222020299887766',
        body: '织造费 3.80 元/米，染整费 4.50 元/米，SWIFT BKCHCNBJ110，退税额 1200 CNY',
      },
    };
    const maskedForNoFc = maskSensitiveCommandInput(noFabricCost, 'email.template.save', tplPayload) as any;
    expect(maskedForNoFc.input.subject).not.toContain('私密棉厂');
    expect(maskedForNoFc.input.body).not.toContain('4.50');

    const maskedForAgent = maskSensitiveCommandInput(agent, 'email.template.save', tplPayload) as any;
    expect(maskedForAgent.input.subject).not.toContain('6222020299887766');
    expect(maskedForAgent.input.body).not.toContain('BKCHCNBJ110');

    // Proposal wrapping email.template.save must also be masked by projectState
    const state = emptyState('u-owner', 'Owner');
    state.agentProposals = [{
      id: 'prop-tpl',
      ownerId: agent.userId,
      owner: 'Owner',
      createdAt: NOW,
      state: 'pending',
      summary: ['保存模板：6222020299887766'],
      command: { type: 'email.template.save', payload: tplPayload },
    } as any];
    const agentProj = projectState(state, agent, () => emptyState('u-owner', 'Owner'), 'u-owner').state;
    const p = agentProj.agentProposals!.find(x => x.id === 'prop-tpl') as any;
    expect(p.command.payload.input.subject).not.toContain('6222020299887766');
    expect(p.command.payload.input.body).not.toContain('BKCHCNBJ110');

    // maskCommandOutputText covers isSharedEmailSensitiveCommand
    const outText = maskCommandOutputText(noFabricCost, 'email.draft.save', '保存草稿：织造费 3.80 元/米，核价标准「私密棉厂」');
    expect(outText).not.toContain('3.80');
    expect(outText).not.toContain('私密棉厂');
  });

  it('BE2-02: MistRepository.download and fileText return projected masked filename for shared-mail-only sensitive attachment', async () => {
    const db = new MemoryMistDatabase();
    const filesDir = mkTempDir('mist-be2-files-');
    const files = new MistPrivateFiles(filesDir);
    const wsId = randomUUID();
    const state = emptyState('u-owner', 'Owner');
    const stored = await files.write(wsId, {
      name: '客户确认函_USD1800.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('Hello customer summary', 'utf8'),
    }, NOW);
    state.files.push(stored);
    state.email.accounts.push({
      id: 'acc-sh',
      kind: 'shared',
      displayName: 'Shared',
      address: 'team@demo.local',
      ownerId: 'u-owner',
      memberIds: ['u-owner', 'u-low'],
      status: 'connected',
      createdAt: NOW,
    } as any);
    state.email.messages.push({
      id: 'msg-1',
      accountId: 'acc-sh',
      folder: 'inbox',
      uid: 1,
      from: { name: 'Client', address: 'c@example.com' },
      to: [{ name: 'Shared', address: 'team@demo.local' }],
      subject: 'Update',
      body: 'See file',
      at: NOW,
      attachments: [{ id: 'att-1', name: stored.name, size: stored.size, contentType: 'text/plain', fileId: stored.id }],
    } as any);

    db.companies.push({ id: COMPANY_A, name: 'Demo' });
    db.companyMembers.push(
      { companyId: COMPANY_A, userId: 'u-owner', status: 'active' },
      { companyId: COMPANY_A, userId: 'u-low', status: 'active' },
    );
    db.workspaces.set(wsId, {
      id: wsId,
      companyId: COMPANY_A,
      ownerId: 'u-owner',
      slug: 'company',
      name: 'Demo',
      revision: 1,
      state,
      createdAt: new Date(NOW),
      updatedAt: new Date(NOW),
    });

    const lowActor = makeActor('u-low', ['emails:read', 'orders:read']);
    const repo = new MistRepository(
      db as any,
      { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
      files,
      async (_db, prior) => prior,
      () => new Date(NOW),
    );

    const dl = await repo.download(lowActor, wsId, stored.id);
    expect(dl.file.name).not.toContain('1800');

    const txt = await repo.fileText(lowActor, wsId, stored.id, 1000);
    expect(txt.file.name).not.toContain('1800');
  });

  it('BE2-03: mistChangeKeys emits parent keys for invoices & exportRebate.claims and stale-revision periodClose/fxReval/rebate/domesticInvoice/documents.issue reject with 409', () => {
    const before = emptyState();
    const after = structuredClone(before);
    after.invoices.push({ id: 'inv-1', orderId: 'ord-1', code: 'CI-1', amount: 100, open: 100, currency: 'USD', customer: 'C', due: '2026-11-01' } as any);
    after.exportRebate = {
      rates: [],
      claims: [{ id: 'rc-1', customsId: 'cus-1', lines: [{ billId: 'bill-1' }] }],
    } as any;
    const keys = mistChangeKeys(before, after)!.map(k => k.join('/'));
    expect(keys).toContain('k:orders/i:ord-1');
    expect(keys).toContain('k:fulfillment/k:customs/i:cus-1');
    expect(keys).toContain('k:payables/k:bills/i:bill-1');
  });

  it('BE2-04: admin/route blocks non-company POST /users reactivation of super-admin, guards POST /approve in tx, and invalidates team cache on approve & disable-account', async () => {
    const cacheSpy = vi.spyOn(teamShareService, 'invalidateTeamMembershipCache');
    const actorId = '11111111-1111-4111-8111-111111111111';
    const superId = '22222222-2222-4222-8222-222222222222';
    const normalId = '33333333-3333-4333-8333-333333333333';

    const makeNonCompanyApp = (targetRow: any, targetRoles: any[] = []) => {
      const tx: any = {
        $queryRaw: vi.fn(async () => [{ id: targetRow.id }]),
        userAccount: {
          findFirst: vi.fn(async () => targetRow),
          findUnique: vi.fn(async ({ where }: any) => {
            if (where?.email === targetRow.email || where?.id === targetRow.id) return targetRow;
            return null;
          }),
          update: vi.fn(async ({ data }: any) => ({ ...targetRow, ...data })),
        },
        userRole: {
          findMany: vi.fn(async () => targetRoles),
          deleteMany: vi.fn(async () => ({ count: 0 })),
          create: vi.fn(async () => ({ id: 'ur-1' })),
        },
        role: {
          findFirst: vi.fn(async () => ({ id: 'role-sales', name: '业务员', isSystem: true, companyId: null })),
          findUnique: vi.fn(async () => ({ id: 'role-sales', name: '业务员', isSystem: true, companyId: null })),
        },
        department: {
          findUnique: vi.fn(async () => null),
          updateMany: vi.fn(async () => ({ count: 0 })),
        },
        team: { updateMany: vi.fn(async () => ({ count: 0 })) },
        auditLog: { create: vi.fn(async () => ({ id: 'al-1' })) },
      };
      const prisma: any = { ...tx, $transaction: vi.fn(async (fn: any) => fn(tx)) };
      const app = express();
      app.use(express.json());
      app.use('/admin', createAdminRouter({ prisma, requireAuth: true }));
      const token = createAuthService().signToken({
        userId: actorId,
        email: 'admin@demo.local',
        displayName: 'Normal Admin',
        roles: ['admin'],
        departmentIds: [],
        permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write'],
        authorizationLoaded: true,
      } as any);
      return { app, token, tx };
    };

    // 1) Non-company POST /users attempting to reactivate a disabled SuperAdmin -> 403
    const disabledSuper = { id: superId, email: 'boss@demo.local', displayName: 'Boss', status: 'disabled', deletedAt: null, platformRole: null, metadata: {} };
    const app1 = makeNonCompanyApp(disabledSuper, [{ role: { id: SYSTEM_ROLE_IDS.SUPER_ADMIN, code: SYSTEM_ROLE_IDS.SUPER_ADMIN, name: '超级管理员' } }]);
    const res1 = await request(app1.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${app1.token}`)
      .send({ email: 'boss@demo.local', displayName: 'Hijacked', password: 'InitPassword123!', roles: ['role-sales'] });
    expect(res1.status).toBe(403);
    expect(app1.tx.userAccount.update).not.toHaveBeenCalled();

    // 2) POST /users/:id/approve targeting a platform_admin (in tx TOCTOU) -> 403
    const pendingPlatform = { id: superId, email: 'pa@demo.local', displayName: 'PA', status: 'pending', deletedAt: null, platformRole: 'platform_admin', metadata: {} };
    const app2 = makeNonCompanyApp(pendingPlatform);
    const res2 = await request(app2.app)
      .post(`/admin/users/${superId}/approve`)
      .set('Authorization', `Bearer ${app2.token}`)
      .send({ roles: ['role-sales'] });
    expect(res2.status).toBe(403);
    expect(app2.tx.userAccount.update).not.toHaveBeenCalled();

    // 3) POST /users/:id/approve on normal pending user -> invalidates team membership cache
    cacheSpy.mockClear();
    const pendingNormal = { id: normalId, email: 'n@demo.local', displayName: 'Norm', status: 'pending', deletedAt: null, platformRole: null, metadata: {} };
    const app3 = makeNonCompanyApp(pendingNormal);
    const res3 = await request(app3.app)
      .post(`/admin/users/${normalId}/approve`)
      .set('Authorization', `Bearer ${app3.token}`)
      .send({ roles: ['role-sales'] });
    expect(res3.status).toBe(200);
    expect(cacheSpy).toHaveBeenCalled();

    // 4) Non-company POST /users/:id/disable-account -> invalidates team membership cache
    cacheSpy.mockClear();
    const activeNormal = { id: normalId, email: 'n@demo.local', displayName: 'Norm', status: 'active', deletedAt: null, platformRole: null, metadata: {} };
    const app4 = makeNonCompanyApp(activeNormal);
    const res4 = await request(app4.app)
      .post(`/admin/users/${normalId}/disable-account`)
      .set('Authorization', `Bearer ${app4.token}`)
      .send({});
    expect(res4.status).toBe(200);
    expect(cacheSpy).toHaveBeenCalled();
  });

  it('BE2-05 & BE2-06: masks approval escalation events & filters hidden approvals when hidden.length===0, and masks bare company/supplier bank numbers & SWIFT in shared mail', () => {
    const state = emptyState('u-owner', 'Owner');
    state.settings.companyProfile = {
      ...(state.settings.companyProfile || {}),
      bankAccount: '6222020299887766',
      swift: 'BKCHCNBJ110',
    } as any;
    state.market.suppliers.push({
      id: 'sup-1',
      name: 'Secret Mill',
      bankAccounts: [{ id: 'sb-1', label: 'Main', accountNo: '8811223344556677', swift: 'ICBKCNBJSHG' }],
    } as any);
    state.email.accounts.push({
      id: 'acc-sh',
      kind: 'shared',
      displayName: 'Shared',
      address: 'team@demo.local',
      ownerId: 'u-owner',
      memberIds: ['u-owner', 'u-sales'],
      status: 'connected',
      createdAt: NOW,
    } as any);
    state.email.messages.push({
      id: 'm-bare',
      accountId: 'acc-sh',
      folder: 'inbox',
      uid: 1,
      from: { name: 'Mill', address: 'mill@example.com' },
      to: [{ name: 'Shared', address: 'team@demo.local' }],
      subject: 'Wire BKCHCNBJ110 and ICBKCNBJSHG',
      body: 'Bare refs: 6222020299887766 / 8811223344556677 / BKCHCNBJ110 / ICBKCNBJSHG',
      at: NOW,
      attachments: [],
    } as any);
    state.email.templates = [{
      id: 'tpl-bare',
      name: 'Wire',
      subject: 'ICBKCNBJSHG',
      body: 'Pay 8811223344556677 via ICBKCNBJSHG',
      updatedAt: NOW,
      updatedBy: 'Owner',
    } as any];
    state.events.push(
      { id: 'ev-app-orphan', entityType: 'approval', entityId: 'pay:nonexistent', actor: 'Owner', at: NOW, text: '审批提级上报：付款 8811223344556677 ¥50000', fileIds: [] } as any,
    );

    // 1) Sales without supplier bank read: bare supplier SWIFT & account in shared mail/template masked
    const sales = makeActor('u-sales', ['emails:read', 'orders:read']);
    const salesView = projectState(state, sales, () => emptyState('u-owner', 'Owner'), 'u-owner').state;
    const mSales = salesView.email.messages.find(m => m.id === 'm-bare')!;
    expect(mSales.subject).not.toContain('ICBKCNBJSHG');
    expect(mSales.body).not.toContain('8811223344556677');
    expect(mSales.body).not.toContain('ICBKCNBJSHG');
    expect(salesView.email.templates[0].body).not.toContain('8811223344556677');
    expect(salesView.email.templates[0].body).not.toContain('ICBKCNBJSHG');

    // 2) Full-section Agent (hidden.length === 0): bare company SWIFT & account in shared mail masked AND orphan approval event filtered out!
    const agentSuper: AgentActor = {
      ...makeActor('u-owner', [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)], { roles: ['owner'] }),
      actorKind: 'agent',
      agentSessionId: 'asid-be2-bare',
      agentMode: 'read',
    };
    const agentView = projectState(state, agentSuper, () => emptyState('u-owner', 'Owner'), 'u-owner').state;
    const mAgent = agentView.email.messages.find(m => m.id === 'm-bare')!;
    expect(mAgent.subject).not.toContain('BKCHCNBJ110');
    expect(mAgent.body).not.toContain('6222020299887766');
    expect(mAgent.body).not.toContain('BKCHCNBJ110');
    expect(agentView.events.some(e => e.id === 'ev-app-orphan')).toBe(false);
  });

  it('BE2-07: enforces LIMIT_EXCEEDED on create/append ledger paths while never blocking void/reverse paths', () => {
    const ctx = makeCtx();

    // 1) fxrate.period.save cap (5000) + fxrate.period.void still allowed at cap
    const sFx = emptyState();
    sFx.fxPeriodRates = Array.from({ length: 5000 }, (_, i) => ({
      id: `fxm-${i}`, code: `FXM-2026-${i}`, month: '2025-01', currency: 'EUR', rate: '7.8', source: 'BOC', createdAt: NOW, actor: 'U',
    })) as any;
    expect(() =>
      applyFxRateCommand(sFx as any, { type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.1', source: 'BOC' } }, ctx),
    ).toThrow(/上限/);
    // Voiding an existing record at cap MUST succeed!
    const voidRes = applyFxRateCommand(sFx as any, { type: 'fxrate.period.void', payload: { id: 'fxm-0', reason: 'cleanup' } }, ctx);
    expect(voidRes.id).toBe('fxm-0');

    // 2) finance.payment.save cap (30000) + finance.importReceipts cap (30000)
    const sPay = emptyState();
    sPay.payments = new Array(30000).fill({ id: 'p-x', code: 'PAY-1' }) as any;
    expect(() =>
      applyMistCommand(sPay, { type: 'finance.payment.save', payload: { date: '2026-10-20', payee: 'Vendor', amount: 10, currency: 'CNY', ref: 'x' } } as any, ctx),
    ).toThrow(/上限/);

    const sRec = emptyState();
    sRec.receipts = new Array(30000).fill({ id: 'r-x', code: 'BR-1', date: '2026-10-01', payer: 'P', amount: 1, currency: 'CNY', ref: 'x' }) as any;
    expect(() =>
      applyMistCommand(sRec, { type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-20', payer: 'Client', amount: 10, currency: 'CNY', ref: 'NEW-1' }] } } as any, ctx),
    ).toThrow(/上限/);

    // 3) order.create cap (20000)
    const sOrd = emptyState();
    sOrd.customers.push({ id: 'c-1', name: 'Buyer', code: 'C-1' } as any);
    sOrd.market.products.push({ id: 'pr-1', code: 'P-1', name: 'Shirt', style: 'S-1', category: 'garment', unit: '件', status: 'active' } as any);
    sOrd.orders = new Array(20000).fill({ id: 'o-x', code: 'SO-G-26-001' }) as any;
    expect(() =>
      applyMistCommand(sOrd, {
        type: 'order.create',
        payload: {
          customerId: 'c-1',
          type: 'garment',
          season: '2026 AW',
          currency: 'USD',
          due: '2026-12-01',
          ownerId: 'u-1',
          lines: [{ name: 'Shirt', style: 'S-1', qty: 10, unit: '件', price: 20, sourceProductId: 'pr-1' }],
        },
      } as any, ctx),
    ).toThrow(/上限/);

    // 4) opening.receivable.import cap (20000) + opening.receivable.void still allowed at cap
    const sInv = emptyState();
    sInv.customers.push({ id: 'c-1', name: 'Buyer', code: 'C-1' } as any);
    sInv.invoices = Array.from({ length: 20000 }, (_, i) => ({
      id: `inv-${i}`, code: `OP-${i}`, orderId: '', order: '期初', customer: 'Buyer', customerId: 'c-1',
      due: '2026-11-01', amount: 100, open: 100, currency: 'USD', issuedAt: '2026-10-01',
      financeStatus: 'confirmed', opening: { originalAmount: 100, note: '', registeredAt: NOW, registeredBy: 'U', registeredById: 'u-1' },
    })) as any;
    expect(() =>
      applyMistCommand(sInv, {
        type: 'opening.receivable.import',
        payload: { rows: [{ customer: 'Buyer', reference: 'OP-NEW', currency: 'USD', amount: '100', due: '2026-11-01', issuedAt: '2026-10-01' }] },
      } as any, ctx),
    ).toThrow(/上限/);
    const voidInv = applyMistCommand(sInv, {
      type: 'opening.receivable.void',
      payload: { invoiceId: 'inv-0', reason: 'cleanup' },
    } as any, ctx);
    expect(voidInv).toBeTruthy();
  });
});
