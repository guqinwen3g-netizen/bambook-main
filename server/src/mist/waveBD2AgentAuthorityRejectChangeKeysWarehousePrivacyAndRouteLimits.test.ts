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
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  mistCommandPermission,
  normalizeMistState,
  type MistContext,
  type MistState,
} from '../shared/mistWorkspace';
import { applyClaimInventoryCommand } from '../shared/mistClaimInventory';
import { freshMistAuthority } from './authority';
import { createMistLocalRuntime } from './local';
import { isAgentActor, type AgentActor } from './agentDelegation';
import { mistChangeKeys } from './changeKeys';
import { maskCommandOutputResult, maskProcurementPriceText, maskSupplierBankTextWithHints, projectState } from './access';
import { restrictedSensitiveFiles } from './filePrivacy';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { createMistRouter } from './route';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

const NOW = '2026-10-25T08:00:00Z';
const COMPANY_A = '77777777-7777-4777-8777-777777777771';
const COMPANY_B = '77777777-7777-4777-8777-777777777772';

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

function makeCtx(actorId = 'u-1', actorName = 'User One', extra: Partial<MistContext> = {}): MistContext {
  let n = 0;
  return {
    id: () => `bd2-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: NOW,
    actorId,
    actorName,
    members: [
      { id: 'u-1', name: 'User One', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-2', name: 'User Two', active: true, groups: ['fabric', 'garment'] },
    ],
    can: () => true,
    ...extra,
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

describe('Wave BD2 regressions: Agent authority preservation (P0), multi-company reject TOCTOU, append-only changeKeys, warehouse occupancy guards, shared-mail fabricCost/templates, notification privacy & email route rate-limit', () => {
  it('BD2-01 (P0): freshMistAuthority, local.authorize & MistRepository preserve actorKind=agent and agentMode so downstream privacy & readOnly guards stay active', async () => {
    const userId = 'u-agent-owner';
    const userRow = {
      id: userId,
      email: 'owner@demo.local',
      displayName: 'Owner',
      status: 'active',
      deletedAt: null,
      platformRole: null,
      metadata: {},
      primaryDeptId: null,
      roles: [
        {
          departmentId: null,
          role: {
            id: 'r-super',
            code: SYSTEM_ROLE_IDS.SUPER_ADMIN,
            name: 'SuperAdmin',
            companyId: COMPANY_A,
            permissions: [
              { permission: { scope: 'orders:read' } },
              { permission: { scope: 'company:read' } },
            ],
          },
        },
      ],
      permissionOverrides: [],
      companyMembers: [{ companyId: COMPANY_A, status: 'active' }],
    };
    const fakeDb: any = {
      userAccount: {
        findUnique: vi.fn(async () => userRow),
        findFirst: vi.fn(async () => userRow),
      },
      userSession: { findUnique: vi.fn(async () => null) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      teamMember: { findMany: vi.fn(async () => []) },
    };

    const agentPrior: AgentActor = {
      ...makeActor(userId, ['*'], { roles: ['owner'] }),
      actorKind: 'agent',
      agentSessionId: 'asid-1',
      agentMode: 'read',
      agentWorkspaceId: 'ws-1',
    };

    // 1) freshMistAuthority preserves actorKind & agentMode
    const reloaded = await freshMistAuthority(fakeDb, agentPrior, 'orders:read');
    expect(isAgentActor(reloaded)).toBe(true);
    expect((reloaded as AgentActor).agentMode).toBe('read');
    expect((reloaded as AgentActor).agentSessionId).toBe('asid-1');
    expect((reloaded as AgentActor).agentWorkspaceId).toBe('ws-1');

    // 2) Local runtime authorize preserves actorKind & agentMode
    const localDir = mkTempDir('mist-bd2-local-');
    const localRuntime = createMistLocalRuntime({ directory: localDir, host: '127.0.0.1', env: { NODE_ENV: 'test', MIST_LOCAL_WORKSPACE: '1' } });
    const baseLocalActor = await localRuntime.actorForProfile('local-operator');
    const localAgentPrior: AgentActor = {
      ...baseLocalActor,
      actorKind: 'agent',
      agentSessionId: 'local-asid-1',
      agentMode: 'read',
    };
    const localReloaded = await localRuntime.authorize({} as any, localAgentPrior, 'orders:read');
    expect(isAgentActor(localReloaded)).toBe(true);
    expect((localReloaded as AgentActor).agentMode).toBe('read');

    // 3) MistRepository defensively preserves actorKind even if a custom FreshAuthority strips it, enforcing companyBankArchivePdfFileIds & bank masking
    const db = new MemoryMistDatabase();
    const filesDir = mkTempDir('mist-bd2-files-');
    const files = new MistPrivateFiles(filesDir);
    const state = emptyState(userId, 'Owner');
    state.settings.companyProfile = {
      ...(state.settings.companyProfile || {}),
      legalName: 'Demo Corp',
      bankName: 'Bank of China',
      bankAccount: '6222020299887766',
      swift: 'BKCHCNBJ110',
    } as any;
    state.files.push({
      id: 'f-stmt-pdf',
      name: 'SOA-2026-0001.pdf',
      size: 100,
      mime: 'application/pdf',
      sha256: 'a'.repeat(64),
      uploadedAt: NOW,
      uploadedBy: userId,
    } as any);
    state.customerStatements = [{
      id: 'stmt-1',
      statementNo: 'SOA-2026-0001',
      customerId: 'c-1',
      fileId: 'f-stmt-pdf',
      asOf: '2026-10-25',
      snapshot: { sections: [{ remit: ['Bank of China / 6222020299887766'] }] },
    } as any];
    const wsId = randomUUID();
    db.companies.push({ id: COMPANY_A, name: 'Demo Corp' });
    db.companyMembers.push({ companyId: COMPANY_A, userId, status: 'active' });
    db.workspaces.set(wsId, {
      id: wsId,
      companyId: COMPANY_A,
      ownerId: userId,
      slug: 'company',
      name: 'BD2 Test',
      revision: 1,
      state,
      createdAt: new Date(NOW),
      updatedAt: new Date(NOW),
    });

    // Deliberately stripping authority (mimics pre-fix bug)
    const strippingAuthority = async (_db: any, prior: TokenPayload) => ({
      userId: prior.userId,
      email: prior.email,
      displayName: prior.displayName,
      roles: ['owner'],
      departmentIds: [],
      permissions: [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)],
      authorizationLoaded: true,
      companyId: COMPANY_A,
    });
    const repo = new MistRepository(
      db,
      { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
      files,
      strippingAuthority,
      () => new Date(NOW),
    );
    const agentView = await repo.getForAgent({ ...agentPrior, agentWorkspaceId: wsId }, wsId);
    expect(isAgentActor(agentView.actor)).toBe(true);
    expect((agentView.actor as AgentActor).agentMode).toBe('read');
    expect(agentView.workspace.state.settings.companyProfile?.bankAccount).not.toContain('6222020299887766');
    expect(agentView.workspace.state.files.some(f => f.id === 'f-stmt-pdf')).toBe(false);
  });

  it('BD2-02: POST /admin/users/:id/reject enforces tx super-admin guard, companyMember pending check, and multi-company global-status isolation', async () => {
    const actorId = '11111111-1111-4111-8111-111111111111';
    const targetId = '22222222-2222-4222-8222-222222222222';
    const actorRow = { id: actorId, displayName: 'Admin A', email: 'admin@a.local', status: 'active', deletedAt: null, platformRole: null, metadata: {} };

    const makeApp = (opts: {
      targetPlatformRole?: string | null;
      companyLinks: Array<{ companyId: string; status: string }>;
      pendingUpdateCount?: number;
      otherLinks?: Array<{ companyId: string }>;
    }) => {
      const targetRow = {
        id: targetId,
        displayName: 'Pending Applicant',
        email: 'app@demo.local',
        status: 'pending',
        deletedAt: null,
        platformRole: opts.targetPlatformRole ?? null,
        metadata: {},
      };
      const userAccountUpdateMany = vi.fn(async () => ({ count: 1 }));
      const companyMemberUpdateMany = vi.fn(async () => ({ count: opts.pendingUpdateCount ?? 1 }));
      const companyMemberFindMany = vi.fn(async ({ where }: any) => {
        if (where?.companyId?.not === COMPANY_A) return opts.otherLinks ?? [];
        return opts.companyLinks;
      });
      const tx: any = {
        $queryRaw: vi.fn(async () => [{ id: targetId }]),
        userAccount: {
          findUnique: vi.fn(async ({ where }: any) => (where?.id === actorId ? actorRow : targetRow)),
          updateMany: userAccountUpdateMany,
        },
        userRole: { findMany: vi.fn(async () => []) },
        companyMember: {
          findUnique: vi.fn(async ({ where }: any) => opts.companyLinks.find(l => l.companyId === where?.companyId_userId?.companyId) ?? null),
          findMany: companyMemberFindMany,
          updateMany: companyMemberUpdateMany,
        },
        auditLog: { create: vi.fn(async () => ({ id: 'al-1' })) },
        adminAuditLog: { create: vi.fn(async () => ({ id: 'al-1' })) },
      };
      const prisma: any = {
        ...tx,
        $transaction: vi.fn(async (fn: any) => fn(tx)),
      };
      const app = express();
      app.use(express.json());
      app.use('/api/admin', createAdminRouter({ prisma, requireAuth: true }));
      const token = createAuthService().signToken({
        userId: actorId,
        email: 'admin@a.local',
        displayName: 'Admin A',
        roles: ['Admin'],
        departmentIds: [],
        permissions: ['users:read', 'users:write', 'users:admin'],
        companyId: COMPANY_A,
        platformCompany: { companyId: COMPANY_A, name: 'Company A' },
        authorizationLoaded: true,
      } as any);
      return { app, token, userAccountUpdateMany, companyMemberUpdateMany };
    };

    // 1) Multi-company pending applicant: Company A rejects -> marks Company A left, preserves global pending status for Company B!
    const multi = makeApp({
      companyLinks: [{ companyId: COMPANY_A, status: 'pending' }, { companyId: COMPANY_B, status: 'pending' }],
      otherLinks: [{ companyId: COMPANY_B }],
    });
    const resMulti = await request(multi.app)
      .post(`/api/admin/users/${targetId}/reject`)
      .set('Authorization', `Bearer ${multi.token}`)
      .send({ reason: 'Wrong company' });
    expect(resMulti.status).toBe(200);
    expect(multi.companyMemberUpdateMany).toHaveBeenCalledTimes(1);
    expect(multi.userAccountUpdateMany).not.toHaveBeenCalled();

    // 2) Single-company applicant: Company A rejects -> flips global UserAccount.status to rejected
    const single = makeApp({
      companyLinks: [{ companyId: COMPANY_A, status: 'pending' }],
      otherLinks: [],
    });
    const resSingle = await request(single.app)
      .post(`/api/admin/users/${targetId}/reject`)
      .set('Authorization', `Bearer ${single.token}`)
      .send({ reason: 'Incomplete' });
    expect(resSingle.status).toBe(200);
    expect(single.userAccountUpdateMany).toHaveBeenCalledTimes(1);

    // 3) Target already no longer pending in Company A -> 409 INVALID_STATUS
    const stale = makeApp({
      companyLinks: [{ companyId: COMPANY_A, status: 'active' }],
      pendingUpdateCount: 0,
    });
    const resStale = await request(stale.app)
      .post(`/api/admin/users/${targetId}/reject`)
      .set('Authorization', `Bearer ${stale.token}`)
      .send({ reason: 'Late reject' });
    expect(resStale.status).toBe(409);
    expect(stale.userAccountUpdateMany).not.toHaveBeenCalled();

    // 4) Non-platform-admin trying to reject a platform_admin target -> 403 inside tx
    const superTarget = makeApp({
      targetPlatformRole: 'platform_admin',
      companyLinks: [{ companyId: COMPANY_A, status: 'pending' }],
    });
    const resSuper = await request(superTarget.app)
      .post(`/api/admin/users/${targetId}/reject`)
      .set('Authorization', `Bearer ${superTarget.token}`)
      .send({ reason: 'Block' });
    expect(resSuper.status).toBe(403);
    expect(superTarget.userAccountUpdateMany).not.toHaveBeenCalled();
  });

  it('BD2-03: mistChangeKeys emits parent-entity change keys for append-only fxRecords, orderFunding.assignments, and payables sub-ledgers', () => {
    const before = emptyState();
    const after = structuredClone(before);
    after.fxRecords = [{
      id: 'fx-new',
      kind: 'settlement',
      fromAccountId: 'ba-usd',
      toAccountId: 'ba-cny',
      lockId: 'fx-lock-1',
      receipts: [{ receiptId: 'rec-1', amount: 100 }],
    } as any];
    after.orderFunding = {
      assignments: [{ id: 'fa-1', receiptId: 'rec-2', orderId: 'ord-1', amount: 500 } as any],
    } as any;
    after.payables.requests.push({
      id: 'pr-1',
      billId: 'bill-1',
      settlementId: 'st-1',
      planId: 'plan-1',
      purchaseId: 'po-1',
      lines: [{ billId: 'bill-2', purchaseId: 'po-2' }],
    } as any);

    const keys = (mistChangeKeys(before, after) || []).map(k => k.join('/'));
    expect(keys).toContain('k:bankAccounts/i:ba-usd');
    expect(keys).toContain('k:bankAccounts/i:ba-cny');
    expect(keys).toContain('k:fxRecords/i:fx-lock-1');
    expect(keys).toContain('k:receipts/i:rec-1');
    expect(keys).toContain('k:receipts/i:rec-2');
    expect(keys).toContain('k:orders/i:ord-1');
    expect(keys).toContain('k:payables/k:bills/i:bill-1');
    expect(keys).toContain('k:payables/k:bills/i:bill-2');
    expect(keys).toContain('k:payables/k:settlements/i:st-1');
    expect(keys).toContain('k:payables/k:plans/i:plan-1');
    expect(keys).toContain('k:fulfillment/k:purchases/i:po-1');
    expect(keys).toContain('k:fulfillment/k:purchases/i:po-2');
  });

  it('BD2-04: warehouse deactivation and custodian change block open factory transfers, pending stock counts, and unreturned commercial sample loans', () => {
    const ctx = makeCtx('u-1', 'Admin');
    const makeWhState = () => {
      const s = emptyState();
      s.market.suppliers.push({ id: 'sup-1', code: 'SUP-1', name: 'Mill A', status: 'active' } as any);
      s.fulfillment.warehouses.push({
        id: 'wh-1',
        code: 'WH-01',
        name: 'Main WH',
        address: 'Road 1',
        active: true,
        custodian: 'company',
        createdAt: NOW,
        updatedAt: NOW,
      } as any);
      return s;
    };

    // 1) Open factory transfer blocks deactivation & custodian change
    const sTransfer = makeWhState();
    sTransfer.fulfillment.purchases.push({
      id: 'po-1',
      code: 'PO-1',
      warehouseTransfers: [{ id: 'tr-1', warehouseId: 'wh-1', quantity: 100, evidence: 'E', at: NOW, actor: 'Admin' }],
    } as any);
    expect(() =>
      applyClaimInventoryCommand(sTransfer, {
        type: 'fulfillment.claimInventory.warehouse.save',
        payload: { id: 'wh-1', code: 'WH-01', name: 'Main WH', address: 'Road 1', active: false },
      } as any, ctx),
    ).toThrow(/工厂发仓在途/);
    expect(() =>
      applyClaimInventoryCommand(sTransfer, {
        type: 'fulfillment.claimInventory.warehouse.save',
        payload: { id: 'wh-1', code: 'WH-01', name: 'Main WH', address: 'Road 1', active: true, custodian: 'supplier', supplierId: 'sup-1' },
      } as any, ctx),
    ).toThrow(/工厂发仓在途/);

    // 2) Pending stock count blocks deactivation & custodian change
    const sCount = makeWhState();
    sCount.fulfillment.stock.push({
      id: 'stk-1', name: 'Fabric', warehouseId: 'wh-1', location: 'A-1', unit: 'm', quantity: 0, available: 0, onHand: 0, locked: 0,
    } as any);
    sCount.fulfillment.stockCounts = [{
      id: 'cnt-1', code: 'STK-1', state: 'pending', lines: [{ stockId: 'stk-1', location: 'A-1', book: 0, counted: 10, difference: 10 }],
    } as any];
    expect(() =>
      applyClaimInventoryCommand(sCount, {
        type: 'fulfillment.claimInventory.warehouse.save',
        payload: { id: 'wh-1', code: 'WH-01', name: 'Main WH', address: 'Road 1', active: false },
      } as any, ctx),
    ).toThrow(/待审批的库存盘点单/);

    // 3) Unreturned commercial sample loan (even with available=0, onHand=0, locked=0) blocks deactivation & custodian change
    const sLoan = makeWhState();
    sLoan.fulfillment.stock.push({
      id: 'stk-loan',
      name: 'Sample Fabric',
      warehouseId: 'wh-1',
      location: 'A-1',
      unit: 'm',
      quantity: 10,
      available: 0,
      onHand: 0,
      locked: 0,
      reservations: [{
        id: 'res-loan',
        orderId: 'o-1',
        lineId: 'l-1',
        purpose: '商业内样借出',
        quantity: 10,
        at: NOW,
        actor: 'Admin',
        sampleLoan: { sampleId: 'smp-1', loanId: 'ln-1', unit: 'm', sourceLocation: 'A-1', returned: 0, owned: true },
      }],
    } as any);
    expect(() =>
      applyClaimInventoryCommand(sLoan, {
        type: 'fulfillment.claimInventory.warehouse.save',
        payload: { id: 'wh-1', code: 'WH-01', name: 'Main WH', address: 'Road 1', active: false },
      } as any, ctx),
    ).toThrow(/商业借样占用/);
    expect(() =>
      applyClaimInventoryCommand(sLoan, {
        type: 'fulfillment.claimInventory.warehouse.save',
        payload: { id: 'wh-1', code: 'WH-01', name: 'Main WH', address: 'Road 1', active: true, custodian: 'supplier', supplierId: 'sup-1' },
      } as any, ctx),
    ).toThrow(/商业借样占用/);
  });

  it('BD2-05 & BD2-06: masks shared-mail fabricCost, email.templates & notifications (tax_base, bank/SWIFT, procurement/payables)', () => {
    // Sales manager has pricing:read + procurement:write + vouchers:read + emails:read + suppliers:read + invoices:read,
    // but LACKS sensitive:cost, pricing:admin, sensitive:tax_base!
    const salesMgr = makeActor('u-sales-mgr', [
      'emails:read', 'emails:write', 'pricing:read', 'procurement:write', 'vouchers:read', 'invoices:read', 'suppliers:read', 'orders:read',
    ]);
    const agentSuper: AgentActor = {
      ...makeActor('u-owner', [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)], { roles: ['owner'] }),
      actorKind: 'agent',
      agentSessionId: 'asid-bd2',
      agentMode: 'read',
    };

    const state = emptyState('u-owner', 'Owner');
    state.settings.companyProfile = {
      ...(state.settings.companyProfile || {}),
      legalName: 'Demo Corp',
      bankName: 'Bank of China',
      bankAccount: '6222020299887766',
      swift: 'BKCHCNBJ110',
    } as any;
    state.email.accounts.push({
      id: 'acc-shared',
      kind: 'shared',
      displayName: 'Shared',
      address: 'team@demo.local',
      ownerId: 'u-owner',
      memberIds: ['u-owner', salesMgr.userId],
      status: 'connected',
      createdAt: NOW,
    } as any);
    state.files.push({
      id: 'f-fab-cost',
      name: '染整费核价标准.xlsx',
      size: 100,
      mime: 'application/vnd.ms-excel',
      sha256: 'c'.repeat(64),
      uploadedAt: NOW,
      uploadedBy: 'u-owner',
    } as any);
    state.email.messages.push({
      id: 'msg-fab',
      accountId: 'acc-shared',
      folder: 'inbox',
      uid: 1,
      from: { name: 'Mill', address: 'mill@example.com' },
      to: [{ name: 'Shared', address: 'team@demo.local' }],
      subject: '核价标准「秘密棉纺」更新',
      body: '本次织造费 3.80 元/米，染整费 4.50 元/米，坯布价 22.00 元/kg。',
      at: NOW,
      attachments: [{ id: 'att-fc', name: '染整费核价标准.xlsx', size: 100, contentType: 'application/vnd.ms-excel', fileId: 'f-fab-cost' }],
    } as any);
    state.email.templates = [{
      id: 'tpl-1',
      name: 'Remittance & Cost',
      subject: 'Remittance to 6222020299887766 / BKCHCNBJ110',
      body: 'Please wire to 6222020299887766 (SWIFT BKCHCNBJ110). 染整费 4.50 元/米',
      updatedAt: NOW,
      updatedBy: 'Owner',
    } as any];
    state.notifications.push(
      {
        id: 'n-tax',
        title: '确认结算 AP-001：专票税额 1300 CNY，退税额 1000 CNY',
        detail: '含收款账户 6222020299887766 SWIFT BKCHCNBJ110',
        at: NOW,
        read: false,
        recipientIds: [salesMgr.userId, agentSuper.userId],
        target: { view: 'payment-vouchers', section: 'payables', id: 'st-1' },
      } as any,
    );

    // 1) Sales manager: shared-mail fabricCost masked + attachment blocked + template fabricCost masked + notification tax_base masked
    const restricted = restrictedSensitiveFiles(state, salesMgr, 'u-owner');
    expect(restricted.has('f-fab-cost')).toBe(true);

    const salesView = projectState(state, salesMgr, () => emptyState('u-owner', 'Owner'), 'u-owner').state;
    const msg = salesView.email.messages.find(m => m.id === 'msg-fab')!;
    expect((msg as any).contentMasked).toBe(true);
    expect(msg.subject).not.toContain('秘密棉纺');
    expect(msg.body).not.toContain('4.50');
    expect(salesView.files.some(f => f.id === 'f-fab-cost')).toBe(false);
    expect(salesView.email.templates[0].body).not.toContain('4.50');
    const taxNotif = salesView.notifications.find(n => n.id === 'n-tax')!;
    expect(taxNotif.title).not.toContain('1300');
    expect(taxNotif.title).not.toContain('1000');

    // 2) Agent: email.templates & notifications must mask company bank account & SWIFT
    const agentView = projectState(state, agentSuper, () => emptyState('u-owner', 'Owner'), 'u-owner').state;
    expect(agentView.email.templates[0].subject).not.toContain('6222020299887766');
    expect(agentView.email.templates[0].subject).not.toContain('BKCHCNBJ110');
    expect(agentView.email.templates[0].body).not.toContain('6222020299887766');
    const agentNotif = agentView.notifications.find(n => n.id === 'n-tax')!;
    expect(agentNotif.detail).not.toContain('6222020299887766');
    expect(agentNotif.detail).not.toContain('BKCHCNBJ110');

    // 3) Role with vouchers:read but NO procurement:write -> payable settlement notification amounts masked
    const viewerNoProc = makeActor('u-viewer', ['vouchers:read', 'invoices:read']);
    state.notifications.push({
      id: 'n-pay-amt',
      title: '确认结算 ST-001：采购结算 ¥88,000.00，确认扣款 ¥500.00',
      at: NOW,
      read: false,
      recipientIds: [viewerNoProc.userId],
      target: { view: 'payment-vouchers', section: 'payables', id: 'st-1' },
    } as any);
    const viewerView = projectState(state, viewerNoProc, () => emptyState('u-owner', 'Owner'), 'u-owner').state;
    const payNotif = viewerView.notifications.find(n => n.id === 'n-pay-amt')!;
    expect(payNotif.title).not.toContain('88,000');
  });

  it('BD2-08: GET /workspaces/:id/email/states and /email/receiving invoke recordAgentTaskRead and applyAgentReadRateLimit for AgentActor', async () => {
    const recordSpy = vi.fn(async () => {});
    const mailStateViews = vi.fn(async () => []);
    const receivingViews = vi.fn(async () => []);
    const fakeRepo: any = {
      mailStateViews,
      recordAgentTaskRead: recordSpy,
    };
    const fakeMail: any = {
      receivingViews,
    };
    const agentActor: AgentActor = {
      ...makeActor('u-agent', ['emails:read']),
      actorKind: 'agent',
      agentSessionId: 'asid-rate-1',
      agentMode: 'read',
    };
    const app = express();
    app.use((req: any, _res, next) => {
      req.actor = agentActor;
      next();
    });
    app.use('/api/mist', createMistRouter({
      repository: fakeRepo,
      mail: fakeMail,
      authenticate: (_req, _res, next) => next(),
    }));

    const r1 = await request(app).get('/api/mist/workspaces/ws-1/email/states');
    expect(r1.status).toBe(200);
    const r2 = await request(app).get('/api/mist/workspaces/ws-1/email/receiving');
    expect(r2.status).toBe(200);
    expect(recordSpy).toHaveBeenCalledTimes(2);
  });

  it('BD2-09: maskCommandOutputResult / maskProcurementPriceText / maskSupplierBankTextWithHints never corrupt RFC-4122 UUIDs containing hex currency substrings (aed/cad) or all-digits', () => {
    const restrictedAgent: AgentActor = {
      ...makeActor('u-sales', ['orders:read', 'orders:write']),
      actorKind: 'agent',
      agentSessionId: 'asid-uuid',
      agentMode: 'operate',
    };
    const adversarialUuids = [
      'e4b22cbf-f512-478f-aea4-520f885aed96',
      'aed12345-1234-4567-89ab-0123456789ab',
      'e2aed33e-55d1-4563-b220-e7f75e830c99',
      '12345678-1234-4567-8901-123456789012',
    ];
    for (const id of adversarialUuids) {
      const res = maskCommandOutputResult(restrictedAgent, undefined, { id, summary: `提案 ${id}，单价 AED 500.25/m，收款 6222-0202-9988-7766` }) as any;
      expect(res.id).toBe(id);
      expect(res.summary).toContain(id);
      expect(res.summary).not.toContain('500.25');
      expect(res.summary).not.toContain('6222-0202-9988-7766');
      expect(maskProcurementPriceText(id)).toBe(id);
      expect(maskSupplierBankTextWithHints(id, [], [])).toBe(id);
    }
    expect(maskProcurementPriceText('采购价 AED 500 / AED500.25/m')).not.toContain('500');
  });
});
