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
import { applyMarketCommand } from '../shared/mistMarket';
import { applyFulfillmentCommand } from '../shared/mistFulfillment';
import {
  applyEmailCommand,
  MAX_EMAIL_ACCOUNTS_PER_USER,
  MAX_EMAIL_CALENDAR_EVENTS,
  MAX_EMAIL_CRM_FOLLOWUPS,
  MAX_EMAIL_DRAFTS_PER_ACCOUNT,
  MAX_EMAIL_FOLLOWUPS_PER_MESSAGE,
  MAX_EMAIL_SUBMISSIONS_PER_MESSAGE,
  MAX_EMAIL_TASKS_GLOBAL,
  MAX_EMAIL_TEMPLATES,
} from '../shared/mistEmail';
import { applyDataScope, scopedHiddenFiles } from '../shared/mistDataScopeCore';
import { MistPrivateFiles } from './files';
import { MistRepository, mistChangeKeys, REVISION_MARKER_HASH, REVISION_MARKER_PREFIX } from './repository';
import { readFileTextWindow } from './agentFileWindow';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { companyBankArchivePdfFileIds, restrictedSensitiveFiles, sensitiveOriginalFileIds } from './filePrivacy';
import { createLlmCompleter, resetLlmProviderCircuitBreakers } from '../ai/llmProviders';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

const NOW = '2026-10-25T08:00:00Z';
const COMPANY_ID = '55555555-5555-4555-8555-555555555555';

function makeActor(id: string, permissions: string[], extra: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    roles: ['member'],
    departmentIds: [],
    permissions: permissions as any,
    authorizationLoaded: true,
    companyId: COMPANY_ID,
    ...extra,
  };
}

function makeCtx(actorId = 'u-1', actorName = 'User One', extra: Partial<MistContext> = {}): MistContext {
  let n = 0;
  return {
    id: () => `bb2-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: NOW,
    actorId,
    actorName,
    members: [
      { id: 'u-1', name: 'User One', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-2', name: 'User Two', active: true, groups: ['fabric', 'garment'] },
    ],
    ...extra,
  };
}

function emptyState(actorId = 'u-1', actorName = 'User One'): MistState {
  return createMistState(makeCtx(actorId, actorName), 'empty');
}

function createRepoWithWorkspace(actors: TokenPayload[], state: MistState) {
  const db = new MemoryMistDatabase();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mist-bb2-'));
  const files = new MistPrivateFiles(dir);
  const auth = testAuthority();
  for (const a of actors) {
    auth.users.set(a.userId, { active: true, permissions: [...(a.permissions || [])] });
    db.companyMembers.push({ companyId: COMPANY_ID, userId: a.userId, status: 'active' });
  }
  const repo = new MistRepository(
    db,
    { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
    files,
    auth.authorize,
    () => new Date(NOW),
  );
  const wsId = randomUUID();
  db.workspaces.set(wsId, {
    id: wsId,
    companyId: COMPANY_ID,
    ownerId: actors[0].userId,
    slug: 'company',
    name: 'BB2 Test',
    revision: 0,
    state,
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
  });
  const bumpWithMarker = (mutate: (s: MistState) => void, changeKeys: string[][]) => {
    const row = db.workspaces.get(wsId)!;
    const prevRev = row.revision;
    mutate(row.state);
    row.revision = prevRev + 1;
    db.receipts.set(`${wsId}:${REVISION_MARKER_PREFIX}${row.revision}`, {
      id: randomUUID(),
      workspaceId: wsId,
      requestId: `${REVISION_MARKER_PREFIX}${row.revision}`,
      actorId: actors[0].userId,
      commandType: 'system.revision',
      requestHash: REVISION_MARKER_HASH,
      result: { base: prevRev, revision: row.revision, keys: changeKeys },
      createdAt: new Date(NOW),
    });
    return row.revision;
  };
  return { db, dir, files, repo, wsId, bumpWithMarker };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetLlmProviderCircuitBreakers();
});

describe('Wave BB2 Backend & Ops 0-DDL Deep Hardening (+ BB1-01 BE)', () => {
  it('BB2-01: POST /admin/users reactivation SQL includes ::uuid casts for Department and Team companyId locks', async () => {
    const rawSqls: string[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        rawSqls.push(strings.join('?'));
        return [{ id: 'u-old' }];
      }),
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-old',
          status: 'disabled',
          deletedAt: null,
          platformRole: null,
          metadata: {},
        })),
        update: vi.fn(async ({ data }: any) => ({ id: 'u-old', ...data })),
      },
      company: {
        findUnique: vi.fn(async () => ({ id: COMPANY_ID, seatLimit: 50 })),
      },
      companyMember: {
        findMany: vi.fn(async () => [{ companyId: COMPANY_ID, status: 'suspended' }]),
        count: vi.fn(async () => 2),
        upsert: vi.fn(async () => ({})),
      },
      userRole: {
        findMany: vi.fn(async () => [{ role: { id: 'role-sales', companyId: COMPANY_ID, name: '业务员' } }]),
        deleteMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async () => ({})),
      },
      department: {
        findFirst: vi.fn(async () => ({ id: 'dept-1', companyId: COMPANY_ID, parentId: 'root', status: 'active' })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      team: {
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 0 })) },
      userPermissionOverrides: { updateMany: vi.fn(async () => ({ count: 0 })) },
      userVerificationCode: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      employeeProfile: { findFirst: vi.fn(async () => null) },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-old',
          status: 'disabled',
          deletedAt: null,
          platformRole: null,
          metadata: {},
        })),
        findUnique: vi.fn(async () => ({
          id: 'u-admin',
          status: 'active',
          deletedAt: null,
          platformRole: null,
          metadata: {},
        })),
      },
      role: {
        findMany: vi.fn(async () => [{ id: 'role-sales', companyId: COMPANY_ID, name: '业务员' }]),
        findUnique: vi.fn(async () => ({ id: 'role-sales', companyId: COMPANY_ID, name: '业务员' })),
      },
      department: {
        findFirst: vi.fn(async () => ({ id: 'dept-1', companyId: COMPANY_ID, parentId: 'root', status: 'active' })),
        findUnique: vi.fn(async () => ({ id: 'dept-1', companyId: COMPANY_ID, parentId: 'root', status: 'active' })),
      },
      companyMember: {
        findFirst: vi.fn(async () => ({ companyId: COMPANY_ID, status: 'active' })),
      },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma, requireAuth: true }));
    const accessToken = createAuthService().signToken({
      userId: 'u-admin',
      email: 'admin@demo.local',
      displayName: 'Admin',
      roles: ['admin'],
      permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'departments:read'],
      departmentIds: [],
      companyId: COMPANY_ID,
      authorizationLoaded: true,
    } as any);
    const res = await request(app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        displayName: 'Reactivated User',
        email: 'old@demo.local',
        password: 'StrongPassword#2026',
        roles: ['role-sales'],
        departmentId: 'dept-1',
      });
    expect(res.status).toBe(200);
    const deptLock = rawSqls.find(s => s.includes('FROM "Department"') && s.includes('"headId"'));
    const teamLock = rawSqls.find(s => s.includes('FROM "Team"') && s.includes('"leaderId"'));
    expect(deptLock).toContain('"companyId" = ?::uuid');
    expect(teamLock).toContain('"companyId" = ?::uuid');
  });

  it('BB2-02: fileText masks full extracted text BEFORE window slicing, defeating sliding-window oracle and boundary splitting', async () => {
    const pad = 'A'.repeat(210);
    const secretAccount = '6222020200123456';
    const secretSwift = 'BKCHCNBJ110';
    const rawContent = `${pad}收款银行账号 ${secretAccount} 汇款 SWIFT: ${secretSwift} 内部毛利率 38.5% 采购价 ¥42.5 结束`;
    const bytes = Buffer.from(rawContent, 'utf8');

    const owner = makeActor('u-owner', [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)], { roles: ['owner'] });
    const restricted = makeActor('u-sales', ['files:read', 'orders:read']);
    const state = emptyState('u-owner', 'Owner');
    state.market.suppliers.push({
      id: 'sup-bb2',
      code: 'SUP-BB2',
      name: 'Demo Mill',
      type: 'Fabric',
      country: 'CN',
      currency: 'CNY',
      terms: 'TT',
      leadDays: 14,
      categories: 'fabric',
      bankAccounts: [{ id: 'ba-1', label: 'Main', accountName: 'Demo Mill', bankName: 'BOC', accountNo: secretAccount, swift: secretSwift }],
    } as any);

    const { db, dir, files, repo, wsId } = createRepoWithWorkspace([owner, restricted], state);
    try {
      const stored = await files.write(wsId, { name: 'note.txt', mimeType: 'text/plain', bytes }, NOW);
      const fileId = stored.id;
      const wsState = db.workspaces.get(wsId)!.state;
      wsState.files.push({ ...stored, uploadedBy: 'u-sales' } as any);
      wsState.orders.push({ id: 'ord-note', code: 'SO-NOTE', customerId: 'c-1', customer: 'Buyer', ownerId: 'u-sales', owner: 'Sales', currency: 'USD', status: 'in_production', fileIds: [fileId] } as any);
      wsState.events.push({ id: 'ev-note', entityType: 'order', entityId: 'ord-note', actor: 'User One', at: NOW, text: '附件说明', fileIds: [fileId] } as any);

      // 攻击 1：滑窗末 4 位预言机 — 依次在账号起始偏移附近微调 maxChars，绝不能吐出中间任意明文数字段
      for (const maxChars of [218, 220, 222, 223, 224, 225, 226, 228, 235]) {
        const w = await repo.fileText(restricted, wsId, fileId, maxChars);
        expect(w.text).not.toContain('62220');
        expect(w.text).not.toContain('622202');
        expect(w.text).not.toContain('2020');
        expect(w.text).not.toContain('0012');
        expect(w.text).not.toContain(secretSwift);
      }

      // 攻击 2：跨窗边界劈裂 — 在 "SWIFT: " 或 "毛利率 " 与数值之间切断窗口，下窗绝不能吐出明文
      let cursor: unknown;
      let joined = '';
      for (let i = 0; i < 6; i++) {
        const w = await repo.fileText(restricted, wsId, fileId, 200, cursor);
        joined += w.text;
        cursor = w.nextCursor;
        if (!cursor) break;
      }
      expect(joined).not.toContain('622202020012');
      expect(joined).not.toContain(secretSwift);
      expect(joined).not.toContain('38.5%');
      expect(joined).not.toContain('¥42.5');
      expect(joined).toContain('3456'); // 仅保留银行账号末 4 位

      // 策略指纹纳入 sourceHash：跨策略续读游标被 409 拒绝
      const firstWin = await readFileTextWindow(
        { workspaceId: wsId, fileId },
        { name: 'note.txt', mimeType: 'text/plain' },
        bytes,
        200,
        undefined,
        { policyFingerprint: 'policy-a', transformFullText: t => t },
      );
      await expect(readFileTextWindow(
        { workspaceId: wsId, fileId },
        { name: 'note.txt', mimeType: 'text/plain' },
        bytes,
        200,
        firstWin.nextCursor,
        { policyFingerprint: 'policy-b', transformFullText: t => t },
      )).rejects.toMatchObject({ code: 'FILE_TEXT_SOURCE_CHANGED', status: 409 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('BB2-04: mistChangeKeys tracks receipt/payment accountId changes onto bankAccounts, blocking stale finance.payment.save rebase on assign or supplier freeze', async () => {
    const keys = mistChangeKeys(
      { receipts: [{ id: 'rcpt-1', accountId: 'acc-a', amount: 1000 }] },
      { receipts: [{ id: 'rcpt-1', accountId: 'acc-b', amount: 1000 }] },
    );
    expect(keys).toEqual(expect.arrayContaining([
      ['k:receipts', 'i:rcpt-1'],
      ['k:bankAccounts', 'i:acc-a'],
      ['k:bankAccounts', 'i:acc-b'],
    ]));

    const finPerms = [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)];
    const fin1 = makeActor('fin-1', finPerms, { roles: ['owner'] });
    const fin2 = makeActor('fin-2', finPerms, { roles: ['owner'] });
    const state = emptyState('fin-1', 'Fin One');
    state.bankAccounts = [
      { id: 'acc-a', name: 'USD A', bankName: 'BOC', accountNo: '111122223333', currency: 'USD', kind: 'general', active: true } as any,
      { id: 'acc-b', name: 'USD B', bankName: 'ICBC', accountNo: '444455556666', currency: 'USD', kind: 'general', active: true } as any,
    ];
    state.receipts.push({
      id: 'rcpt-1',
      code: 'RC-1',
      accountId: 'acc-a',
      customerId: 'cust-1',
      customer: 'Buyer One',
      amount: 10000,
      unallocated: 10000,
      currency: 'USD',
      date: '2026-10-20',
      method: 'TT',
      reference: 'REF-1',
    } as any);
    state.market.suppliers.push({ id: 'sup-1', code: 'SUP-1', name: 'Mill Alpha', type: 'Fabric', country: 'CN', currency: 'USD', terms: 'TT', leadDays: 10, categories: 'fabric' } as any);
    state.market.relations.push({ id: 'rel-sup-1', supplierId: 'sup-1', category: 'Supplier', name: 'Mill Alpha', contacts: [], aliases: [], fileIds: [], screenings: [] } as any);

    const { dir, repo, wsId } = createRepoWithWorkspace([fin1, fin2], state);
    try {
      // 场景 A：fin2 把收款 rcpt-1 从 acc-a 划转到 acc-b；fin1 携旧 rev0 在 acc-a 登记付款 → 必须 409 REVISION_CONFLICT
      await repo.execute(fin2, wsId, {
        requestId: 'req-assign-1',
        expectedRevision: 0,
        command: { type: 'finance.account.assign', payload: { kind: 'receipt', id: 'rcpt-1', accountId: 'acc-b', reason: '纠错归户' } } as any,
      });
      await expect(repo.execute(fin1, wsId, {
        requestId: 'req-pay-stale-1',
        expectedRevision: 0,
        command: {
          type: 'finance.payment.save',
          payload: { accountId: 'acc-a', date: '2026-10-25', amount: 500, currency: 'USD', payee: 'Mill Alpha', ref: 'P-1' },
        } as any,
      })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 场景 B：fin2 并发冻结供应商往来；fin1 携旧 rev1 在 acc-b 登记付款给该供应商 → 必须 409 REVISION_CONFLICT
      const rev1 = (await repo.get(fin1, wsId)).revision;
      await repo.execute(fin2, wsId, {
        requestId: 'req-hold-sup',
        expectedRevision: rev1,
        command: { type: 'market.relation.hold', payload: { id: 'rel-sup-1', frozen: true, reason: '质检核查中' } } as any,
      });
      await expect(repo.execute(fin1, wsId, {
        requestId: 'req-pay-stale-2',
        expectedRevision: rev1,
        command: {
          type: 'finance.payment.save',
          payload: { accountId: 'acc-b', date: '2026-10-25', amount: 500, currency: 'USD', payee: 'Mill Alpha', ref: 'P-2' },
        } as any,
      })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('BB2-05: payable.settlement.submit conflicts on concurrent upstream greige stock issue or period close', async () => {
    const allPerms = [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)];
    const actor1 = makeActor('u-1', allPerms, { roles: ['owner'] });
    const state = emptyState('u-1', 'User One');
    state.orders.push({ id: 'ord-1', code: 'SO-1', customerId: 'c1', customer: 'Buyer', ownerId: 'u-1', owner: 'User One', currency: 'USD', status: 'in_production' } as any);
    state.orderLines.push({ id: 'line-1', orderId: 'ord-1', product: 'Cotton Twill', qty: 1000, unit: '米', price: 5, currency: 'USD' } as any);
    state.fulfillment.purchases.push(
      {
        id: 'po-greige',
        code: 'PO-G-1',
        orderId: 'ord-1',
        lineId: 'line-1',
        domain: 'fabric',
        kind: 'material',
        materialKind: 'greige',
        supplierId: 'sup-weave',
        supplier: 'Weave Mill',
        unit: '米',
        qty: 1000,
        price: 2,
        currency: 'CNY',
        state: 'confirmed',
        stageTerms: { deliverToSupplierId: 'sup-dye', deliverToSupplier: 'Dye Mill' },
      } as any,
      {
        id: 'po-dye',
        code: 'PO-D-1',
        orderId: 'ord-1',
        lineId: 'line-1',
        domain: 'fabric',
        kind: 'processing',
        supplierId: 'sup-dye',
        supplier: 'Dye Mill',
        unit: '米',
        qty: 950,
        price: 1.5,
        currency: 'CNY',
        state: 'confirmed',
        stageTerms: { lossPercent: 5 },
      } as any,
    );
    state.fulfillment.receipts.push({
      id: 'rec-dye-1',
      purchaseId: 'po-dye',
      qty: 900,
      accepted: 900,
      rejected: 0,
      date: '2026-10-20',
      warehouse: 'WH1',
    } as any);
    state.fulfillment.stock.push({
      id: 'stk-greige-1',
      purchaseId: 'po-greige',
      orderId: 'ord-1',
      lineId: 'line-1',
      item: 'Greige Twill',
      unit: '米',
      qty: 1000,
      available: 1000,
      warehouse: 'WH1',
      status: 'available',
    } as any);

    const { dir, repo, wsId, bumpWithMarker } = createRepoWithWorkspace([actor1], state);
    try {
      // 模拟上游坯布库存在 rev0 -> rev1 发生并发发料（仅变更上游 stock/stockMovements）
      bumpWithMarker(
        s => {
          s.fulfillment.stock[0].available = 0;
          s.fulfillment.stockMovements.push({
            id: 'mv-greige-out',
            stockId: 'stk-greige-1',
            kind: 'out',
            qty: 1000,
            at: NOW,
            actor: 'User Two',
            materialDelivery: {
              contractId: 'po-dye',
              orderId: 'ord-1',
              lineId: 'line-1',
              supplierId: 'sup-weave',
              supplier: 'Weave Mill',
              receiverId: 'sup-dye',
              receiver: 'Dye Mill',
              confirmation: { at: NOW, actorId: 'u-2', actor: 'User Two', evidence: '收料确认' },
            },
          } as any);
        },
        [
          ['k:fulfillment', 'k:stock', 'i:stk-greige-1'],
          ['k:fulfillment', 'k:stockMovements', 'i:mv-greige-out'],
        ],
      );

      await expect(repo.execute(actor1, wsId, {
        requestId: 'req-settle-stale',
        expectedRevision: 0,
        command: {
          type: 'payable.settlement.submit',
          payload: { purchaseId: 'po-dye', receiptIds: ['rec-dye-1'], final: true },
        } as any,
      })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('BB2-06: finance.receivable.confirm/reject conflicts on concurrent orderFunding.assignments or periodCloses update', async () => {
    const fin = makeActor('fin-1', [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)], { roles: ['owner'] });
    const state = emptyState('fin-1', 'Fin One');
    state.orders.push({ id: 'ord-1', code: 'SO-1', customerId: 'c1', customer: 'Buyer', ownerId: 'fin-1', owner: 'Fin One', currency: 'USD', status: 'shipped' } as any);
    state.invoices.push({
      id: 'inv-1',
      code: 'INV-1',
      orderId: 'ord-1',
      customerId: 'c1',
      customer: 'Buyer',
      sourceType: 'CI',
      amount: 5000,
      open: 5000,
      currency: 'USD',
      date: '2026-10-20',
      due: '2026-11-20',
      financeStatus: 'pending',
    } as any);

    const { dir, repo, wsId, bumpWithMarker } = createRepoWithWorkspace([fin], state);
    try {
      const rev1 = bumpWithMarker(
        s => {
          s.orderFunding = {
            assignments: [{ id: 'fa-1', orderId: 'ord-1', receiptId: 'rcpt-1', amount: 1000, currency: 'USD', at: NOW, actor: 'Fin' } as any],
          };
        },
        [['k:orderFunding', 'k:assignments', 'i:fa-1']],
      );

      await expect(repo.execute(fin, wsId, {
        requestId: 'req-recv-confirm-stale',
        expectedRevision: 0,
        command: { type: 'finance.receivable.confirm', payload: { id: 'inv-1' } } as any,
      })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      bumpWithMarker(
        s => {
          s.periodCloses = [{ month: '2026-10', closedAt: NOW, closedBy: 'Fin' } as any];
        },
        [['k:periodCloses']],
      );

      await expect(repo.execute(fin, wsId, {
        requestId: 'req-recv-reject-stale',
        expectedRevision: rev1,
        command: { type: 'finance.receivable.reject', payload: { id: 'inv-1', reason: '核对退回' } } as any,
      })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('BB2-07: denies company bank archive PDFs (statements/CN/PI/CI) for Agents only, and hides scoped-out customer relation files', () => {
    const state = emptyState();
    state.bankAccounts = [{ id: 'ba-1', name: 'USD', bankName: 'BOC', accountNo: '998877665544', currency: 'USD', kind: 'general', active: true } as any];
    state.files.push(
      { id: 'f-stmt', name: 'statement.pdf', mimeType: 'application/pdf', size: 101, sha256: '1'.repeat(64) } as any,
      { id: 'f-cn', name: 'credit-note.pdf', mimeType: 'application/pdf', size: 102, sha256: '2'.repeat(64) } as any,
      { id: 'f-pi', name: 'PI-001.pdf', mimeType: 'application/pdf', size: 103, sha256: '3'.repeat(64) } as any,
      { id: 'f-ci', name: 'CI-001.pdf', mimeType: 'application/pdf', size: 104, sha256: '4'.repeat(64) } as any,
      { id: 'f-pl', name: 'PL-001.pdf', mimeType: 'application/pdf', size: 105, sha256: '5'.repeat(64) } as any,
      { id: 'f-cust-rel', name: 'cust-kyc.pdf', mimeType: 'application/pdf', size: 106, sha256: '6'.repeat(64) } as any,
      { id: 'f-cust-scr', name: 'cust-screen.pdf', mimeType: 'application/pdf', size: 107, sha256: '7'.repeat(64) } as any,
      { id: 'f-cust-hold', name: 'cust-hold.pdf', mimeType: 'application/pdf', size: 108, sha256: '8'.repeat(64) } as any,
      { id: 'f-sup-src', name: 'sup-cert.pdf', mimeType: 'application/pdf', size: 109, sha256: '9'.repeat(64) } as any,
    );
    state.customerStatements = [{
      id: 'st-1',
      fileId: 'f-stmt',
      snapshot: { sections: [{ currency: 'USD', remit: [{ accountNo: '998877665544', swift: 'BKCHCNBJ110' }] }] },
    } as any];
    state.platform.credits.push({
      id: 'cr-1',
      printVersions: [{ id: 'pv-1', fileId: 'f-cn', snapshot: { issuer: { bankAccount: '998877665544', swift: 'BKCHCNBJ110' } } }],
    } as any);
    state.orders.push({
      id: 'ord-1',
      documents: [{ fileId: 'f-pi', snapshot: { paragraphs: [{ title: { zh: '收款账户', en: 'Bank Account' }, text: '账号 / Account No.: 998877665544' }] } }],
    } as any);
    state.fulfillment.documents.push(
      { id: 'doc-ci', type: 'CI', generated: [{ fileId: 'f-ci', snapshot: { paragraphs: [{ text: 'SWIFT / BIC: BKCHCNBJ110' }] } }] } as any,
      { id: 'doc-pl', type: 'PL', generated: [{ fileId: 'f-pl', snapshot: { paragraphs: [{ text: 'Packing details only' }] } }] } as any,
    );

    const bankArchiveIds = companyBankArchivePdfFileIds(state);
    expect([...bankArchiveIds].sort()).toEqual(['f-ci', 'f-cn', 'f-pi', 'f-stmt']);
    const allSensitive = sensitiveOriginalFileIds(state);
    for (const id of ['f-stmt', 'f-cn', 'f-pi', 'f-ci']) expect(allSensitive.has(id)).toBe(true);
    expect(bankArchiveIds.has('f-pl')).toBe(false);

    const human = makeActor('u-human', ['relations:read', 'orders:read', 'invoices:read', 'aftersales:read', 'customs:read']);
    const agent = makeActor('u-agent', ['relations:read', 'orders:read', 'invoices:read', 'aftersales:read', 'customs:read'], { actorKind: 'agent' } as any);
    const humanDenied = restrictedSensitiveFiles(state, human);
    const agentDenied = restrictedSensitiveFiles(state, agent);
    for (const id of ['f-stmt', 'f-cn', 'f-pi', 'f-ci']) {
      expect(humanDenied.has(id)).toBe(false);
      expect(agentDenied.has(id)).toBe(true);
    }
    expect(agentDenied.has('f-pl')).toBe(false);

    // 跨组客户关系裁剪补调 hideFiles()
    state.customers.push(
      { id: 'cust-mine', name: 'My Buyer', ownerId: 'u-sales-a' } as any,
      { id: 'cust-other', name: 'Other Buyer', ownerId: 'u-sales-b' } as any,
    );
    state.market.relations.push({
      id: 'rel-dual',
      customerId: 'cust-other',
      supplierId: 'sup-shared',
      fileIds: ['f-cust-rel', 'f-sup-src'],
      screenings: [
        { id: 'scr-cust', fileIds: ['f-cust-scr'] },
        { id: 'scr-sup', fileIds: ['f-sup-src'] },
      ],
      hold: { reason: 'secret hold', at: NOW, actor: 'Boss', fileIds: ['f-cust-hold'] },
      supplierRelationSource: {
        relation: { fileIds: ['f-sup-src'], screenings: [{ id: 'scr-sup', fileIds: ['f-sup-src'] }], holdHistory: [] },
      },
    } as any);

    const scoped = applyDataScope(state, { actorId: 'u-sales-a', userIds: ['u-sales-a'], teamIds: [] }, 'u-sales-a');
    const hidden = scopedHiddenFiles(scoped);
    expect(hidden.has('f-cust-rel')).toBe(true);
    expect(hidden.has('f-cust-scr')).toBe(true);
    expect(hidden.has('f-cust-hold')).toBe(true);
    expect(hidden.has('f-sup-src')).toBe(false);
  });

  it('BB2-08: fulfillment.documents.void blocks voiding CI/BL under discrepant waiverRequested/collection L/C, allows corrected or refused', () => {
    const state = emptyState();
    state.orders.push({ id: 'ord-1', code: 'SO-1', customerId: 'c1', customer: 'Buyer', currency: 'USD', status: 'shipped' } as any);
    state.fulfillment.shipments.push({
      id: 'shp-1',
      code: 'SHP-1',
      state: 'booked',
      lines: [{ orderId: 'ord-1', lineId: 'l1', qty: 100 }],
    } as any);
    state.fulfillment.documents.push({
      id: 'doc-ci-1',
      shipmentId: 'shp-1',
      orderId: 'ord-1',
      type: 'CI',
      status: 'issued',
      number: 'CI-1',
      title: 'Commercial Invoice',
      content: 'CI',
      fileIds: [],
    } as any);
    state.letterOfCredits = [{
      id: 'lc-1',
      code: 'LC-1',
      lcNo: 'LC2026-001',
      customerId: 'c1',
      customer: 'Buyer',
      currency: 'USD',
      amount: 10000,
      orderIds: ['ord-1'],
      cancelled: false,
      presentations: [{
        id: 'pr-1',
        shipmentId: 'shp-1',
        result: 'discrepant',
        discrepancyAction: { kind: 'waiverRequested', date: '2026-10-21', at: NOW, actor: 'User One', note: '等待开证人接受不符点' },
        presentedAt: '2026-10-20',
        amount: 5000,
      }],
    } as any];

    expect(() => applyFulfillmentCommand(
      state,
      { type: 'fulfillment.documents.void', payload: { id: 'doc-ci-1', reason: '改单' } } as any,
      makeCtx(),
    )).toThrow(/信用证.*有效交单或承付/);

    // 改为托收 (collection) 同样有效在途，阻断作废
    state.letterOfCredits[0].presentations[0].discrepancyAction = { kind: 'collection', date: '2026-10-21', at: NOW, actor: 'User One', note: '改托收' } as any;
    expect(() => applyFulfillmentCommand(
      state,
      { type: 'fulfillment.documents.void', payload: { id: 'doc-ci-1', reason: '改单' } } as any,
      makeCtx(),
    )).toThrow(/信用证.*有效交单或承付/);

    // 更正重交 (corrected) 允许作废旧单据以便重出单证
    const correctedState = structuredClone(state);
    correctedState.letterOfCredits[0].presentations[0].discrepancyAction = { kind: 'corrected', date: '2026-10-21', at: NOW, actor: 'User One', note: '改单重交' } as any;
    expect(applyFulfillmentCommand(
      correctedState,
      { type: 'fulfillment.documents.void', payload: { id: 'doc-ci-1', reason: '改单重交' } } as any,
      makeCtx(),
    ).id).toBe('doc-ci-1');

    // 当银行明确拒付 (refused) 后允许作废
    state.letterOfCredits[0].presentations[0].result = 'refused';
    const res = applyFulfillmentCommand(
      state,
      { type: 'fulfillment.documents.void', payload: { id: 'doc-ci-1', reason: '拒付后重开' } } as any,
      makeCtx(),
    );
    expect(res.id).toBe('doc-ci-1');
    expect(state.fulfillment.documents[0].status).toBe('void');
  });

  it('BB2-09: mistEmail enforces create/append JSONB caps while never blocking edits or deletions', () => {
    const state = emptyState();
    const ctx = makeCtx('u-1', 'User One');
    const realAccount = {
      id: 'acc-1',
      address: 'sales@demo.local',
      displayName: 'Sales',
      kind: 'personal' as const,
      ownerId: 'u-1',
      ownerName: 'User One',
      memberIds: [],
      memberNames: [],
      aliases: [],
      signature: '',
      connection: 'connected' as const,
      credentialSet: true,
      lastSyncAt: NOW,
      failedFolders: [],
      example: false,
    };
    state.email.accounts.push(realAccount);
    state.email.messages.push({
      id: 'msg-1',
      accountId: 'acc-1',
      folder: 'inbox',
      threadId: 'th-1',
      from: { name: 'Buyer', address: 'buyer@ext.local' },
      to: [{ name: 'Sales', address: 'sales@demo.local' }],
      cc: [],
      subject: 'Order Inquiry',
      body: 'Details',
      at: NOW,
      attachments: [],
      read: true,
      starred: false,
      important: false,
      category: { label: '询盘', source: 'rule', detail: '' },
      extracted: [{ field: 'qty', value: '500' }],
      links: [{ kind: 'customer', id: 'cust-1' }],
      followUpTaskIds: [],
      submissions: [],
      example: true,
    } as any);
    state.customers.push({ id: 'cust-1', name: 'Buyer', ownerId: 'u-1' } as any);

    // 1) Templates cap: blocks new create, still allows editing existing
    state.email.templates = Array.from({ length: MAX_EMAIL_TEMPLATES }, (_, i) => ({
      id: `tpl-${i}`, name: `T${i}`, subject: 'S', body: 'B', updatedAt: NOW, updatedBy: 'User One',
    }));
    expect(() => applyEmailCommand(state, {
      type: 'email.template.save',
      payload: { name: 'Overflow', subject: 'S', body: 'B' },
    } as any, ctx)).toThrow(/模板已达上限/);
    expect(() => applyEmailCommand(state, {
      type: 'email.template.save',
      payload: { id: 'tpl-0', name: 'T0-edited', subject: 'S', body: 'B' },
    } as any, ctx)).not.toThrow();

    // 2) Drafts per-account cap: blocks new create, still allows edit & delete
    state.email.drafts = Array.from({ length: MAX_EMAIL_DRAFTS_PER_ACCOUNT }, (_, i) => ({
      id: `dr-${i}`, accountId: 'acc-1', to: [{ name: '', address: 'buyer@ext.local' }], cc: [], subject: 'S', body: 'B', fileIds: [], links: [], createdAt: NOW, updatedAt: NOW, updatedBy: 'User One',
    }));
    expect(() => applyEmailCommand(state, {
      type: 'email.draft.save',
      payload: { input: { accountId: 'acc-1', from: 'sales@demo.local', to: ['buyer@ext.local'], subject: 'New', body: 'Body' } },
    } as any, ctx)).toThrow(/草稿已达上限/);
    expect(() => applyEmailCommand(state, {
      type: 'email.draft.save',
      payload: { id: 'dr-0', input: { accountId: 'acc-1', from: 'sales@demo.local', to: ['buyer@ext.local'], subject: 'Updated', body: 'Body' } },
    } as any, ctx)).not.toThrow();
    expect(() => applyEmailCommand(state, {
      type: 'email.draft.delete',
      payload: { id: 'dr-0' },
    } as any, ctx)).not.toThrow();

    // 3) Personal accounts per-user cap
    const accState = emptyState();
    accState.members = [{ userId: 'u-1', name: 'User One', role: 'member' } as any];
    accState.email.accounts = Array.from({ length: MAX_EMAIL_ACCOUNTS_PER_USER }, (_, i) => ({
      ...realAccount,
      id: `p-acc-${i}`,
      address: `sales${i}@demo.local`,
    }));
    expect(() => applyEmailCommand(accState, {
      type: 'email.account.save',
      payload: {
        input: {
          address: 'overflow@demo.local',
          displayName: 'Overflow',
          kind: 'personal',
          signature: '',
          aliases: [],
          transport: { imapHost: 'imap.demo.local', imapPort: 993, imapSecure: true, smtpHost: 'smtp.demo.local', smtpPort: 465, smtpSecure: true, username: 'overflow@demo.local' },
        },
      },
    } as any, ctx)).toThrow(/个人邮箱账号已达上限/);

    // 4) email.followUp enforces per-message / tasks / calendar / crm.followUps caps
    const fuState = structuredClone(state);
    fuState.email.messages[0].followUpTaskIds = new Array(MAX_EMAIL_FOLLOWUPS_PER_MESSAGE).fill('t');
    expect(() => applyEmailCommand(fuState, {
      type: 'email.followUp',
      payload: { id: 'msg-1', due: '2026-11-01', note: 'n' },
    } as any, ctx)).toThrow(/跟进任务已达上限/);

    const calState = structuredClone(state);
    calState.calendar = new Array(MAX_EMAIL_CALENDAR_EVENTS).fill({ id: 'c' }) as any;
    expect(() => applyEmailCommand(calState, {
      type: 'email.followUp',
      payload: { id: 'msg-1', due: '2026-11-01', note: 'n' },
    } as any, ctx)).toThrow(/日程总数已达上限/);

    const crmState = structuredClone(state);
    crmState.crm.followUps = new Array(MAX_EMAIL_CRM_FOLLOWUPS).fill({ id: 'f' }) as any;
    expect(() => applyEmailCommand(crmState, {
      type: 'email.followUp',
      payload: { id: 'msg-1', due: '2026-11-01', note: 'n' },
    } as any, ctx)).toThrow(/跟进记录已达上限/);

    const taskState = structuredClone(state);
    taskState.tasks = new Array(MAX_EMAIL_TASKS_GLOBAL).fill({ id: 't', kind: 'email-follow-up' }) as any;
    expect(() => applyEmailCommand(taskState, {
      type: 'email.followUp',
      payload: { id: 'msg-1', due: '2026-11-01', note: 'n' },
    } as any, ctx)).toThrow(/邮件派生待办已达上限/);

    // 5) email.submitExtraction enforces per-message submission cap
    const subState = structuredClone(state);
    subState.email.messages[0].submissions = new Array(MAX_EMAIL_SUBMISSIONS_PER_MESSAGE).fill({
      at: NOW, actor: 'User One', link: { kind: 'order', id: 'o-other' }, taskId: 't-other',
    }) as any;
    expect(() => applyEmailCommand(subState, {
      type: 'email.submitExtraction',
      payload: { id: 'msg-1', link: { kind: 'customer', id: 'cust-1' } },
    } as any, ctx)).toThrow(/提交资料记录已达上限/);
  });

  it('BB2-11: OpenAI-compatible streamChatCompletion honors deadlineAt even during slow-drip SSE chunks', async () => {
    const encoder = new TextEncoder();
    const timers: Array<ReturnType<typeof setInterval>> = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const signal = init?.signal as AbortSignal | undefined;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let tick = 0;
          const send = () => {
            if (signal?.aborted) {
              clearInterval(iv);
              try { controller.error(new DOMException('Aborted', 'AbortError')); } catch {}
              return;
            }
            tick++;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: `c${tick} ` } }] })}\n\n`));
          };
          send();
          const iv = setInterval(send, 25);
          timers.push(iv);
          signal?.addEventListener('abort', () => {
            clearInterval(iv);
            try { controller.error(new DOMException('Aborted', 'AbortError')); } catch {}
          }, { once: true });
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });

    const completer = createLlmCompleter({
      platformProviders: {
        chain: () => [{ kind: 'api', provider: { id: 'p-bb2', baseUrl: 'https://llm.example.test/v1', apiKey: 'sk-test', model: 'test-model' } }],
      } as any,
      streamFirstByteTimeoutMs: 5_000,
      streamIdleTimeoutMs: 5_000,
    });

    const deltas: string[] = [];
    const start = Date.now();
    try {
      await expect(completer({
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        signal: new AbortController().signal,
        deadlineAt: start + 140,
        onDelta: chunk => deltas.push(chunk),
      })).rejects.toThrow(/STREAM_TOTAL_TIMEOUT|TIMEOUT|ABORT/i);
      const elapsed = Date.now() - start;
      expect(deltas.length).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(1500);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      for (const iv of timers) clearInterval(iv);
    }
  });

  it('BB1-01 (BE Channel A2): market.quotation.save preserves original cost/costBasis/pricingTrialId when writer has quotations:cost:write but lacks sensitive:profit', () => {
    const state = emptyState();
    state.customers.push({ id: 'c-1', name: 'Buyer One', code: 'C001', ownerId: 'u-1', owner: 'User One', currency: 'USD', country: 'US', city: 'NY', industry: 'Apparel', grade: 'A', terms: 'TT', incoterm: 'FOB', categories: 'fabric', creditLimit: 0, since: '2026-01-01' });
    state.market.products.push({
      id: 'prod-1',
      sku: 'CP-001',
      name: 'Cotton Poplin',
      style: 'CP-001',
      spec: '120gsm',
      unit: '米',
      cost: '',
      currency: 'USD',
      status: 'active',
      sourceDevId: '',
      sourceVersionId: '',
      category: '面料',
    } as any);
    state.market.quotations.push({
      id: 'q-bb1',
      code: 'QT-BB1-1',
      customerId: 'c-1',
      customer: 'Buyer One',
      season: 'SS26',
      currency: 'USD',
      deliveryTerms: 'FOB',
      paymentTerms: 'TT',
      validUntil: '2026-12-31',
      status: 'Draft',
      version: 1,
      ownerId: 'u-1',
      owner: 'User One',
      lines: [{
        id: 'ql-1',
        productId: 'prod-1',
        sourceDevId: '',
        sourceVersionId: '',
        name: 'Cotton Poplin',
        style: 'CP-001',
        specification: '120gsm',
        unit: '米',
        qty: '1000',
        cost: '4.5',
        costBasis: 'unverified',
        pricingTrialId: 'tr-9',
        price: '6.2',
        amount: '6200',
      }],
    } as any);

    const ctx = makeCtx('u-1', 'User One', {
      can: (scope: string) => scope === 'quotations:write' || scope === 'quotations:cost:write',
    });
    applyMarketCommand(state, {
      type: 'market.quotation.save',
      payload: {
        id: 'q-bb1',
        input: {
          customerId: 'c-1',
          season: 'SS26',
          currency: 'USD',
          deliveryTerms: 'FOB',
          paymentTerms: 'TT',
          validUntil: '2026-12-31',
          note: 'Updated delivery remark only',
          lines: [{
            id: 'ql-1',
            productId: 'prod-1',
            sourceDevId: '',
            sourceVersionId: '',
            name: 'Cotton Poplin',
            style: 'CP-001',
            specification: '120gsm',
            unit: '米',
            qty: '1000',
            cost: '',
            price: '6.2',
          }],
        },
      },
    } as any, ctx);

    const savedLine = state.market.quotations[0].lines[0] as any;
    expect(state.market.quotations[0].note).toBe('Updated delivery remark only');
    expect(savedLine.cost).toBe('4.5');
    expect(savedLine.costBasis).toBe('unverified');
    expect(savedLine.pricingTrialId).toBe('tr-9');
  });
});
