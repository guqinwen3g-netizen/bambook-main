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
import { applyEmailCommand, MAX_EMAIL_SENDS } from '../shared/mistEmail';
import { applyPayablesCommand } from '../shared/mistPayables';
import { applyExportRebateCommand } from '../shared/mistExportRebate';
import { prepareCustomerStatementSnapshot } from '../shared/mistCustomerStatement';
import { applySampleRequestCommand } from '../shared/mistSampleRequests';
import { applyPlatformCommand } from '../shared/mistPlatform';
import { projectState } from './access';
import { restrictedSensitiveFiles } from './filePrivacy';
import { MistPrivateFiles } from './files';
import { MistRepository, REVISION_MARKER_HASH, REVISION_MARKER_PREFIX } from './repository';
import { MistMailService } from './mail/service';
import { MistMailCredentials } from './mail/credentials';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

const NOW = '2026-10-25T08:00:00Z';
const COMPANY_ID = '66666666-6666-4666-8666-666666666666';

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
    id: () => `bc2-${++n}`,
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
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

function createRepoWithWorkspace(actors: TokenPayload[], state: MistState) {
  const db = new MemoryMistDatabase();
  const dir = mkTempDir('mist-bc2-files-');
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
  const ownerId = actors[0].userId;
  db.workspaces.set(wsId, {
    id: wsId,
    companyId: COMPANY_ID,
    ownerId,
    slug: 'company',
    name: 'BC2 Workspace',
    revision: 1,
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
      actorId: ownerId,
      commandType: 'system.revision',
      requestHash: REVISION_MARKER_HASH,
      result: { base: prevRev, revision: row.revision, keys: changeKeys },
      createdAt: new Date(NOW),
    });
    return row.revision;
  };
  return { db, repo, wsId, files, bumpWithMarker };
}

describe('Wave BC2 regressions: mail outbound integrity, admin TOCTOU, shared-mail file names, rebase readKeys, badDebt guard & JSONB caps', () => {
  it('BC2-01 (P0): mailSnapshot preserves author raw subject/body on shared mailbox delivery while blocking cross-actor sensitive retry with 403 and filtering restricted files', async () => {
    const owner = makeActor('u-owner', [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)], { roles: ['owner'] });
    const author = makeActor('u-author', ['emails:read', 'emails:write', 'orders:read']);
    const colleague = makeActor('u-colleague', ['emails:read', 'emails:write']);
    const state = emptyState(owner.userId, 'Owner');
    state.email.accounts.push({
      id: 'acc-shared',
      kind: 'shared',
      label: 'Sales Shared',
      address: 'sales@demo.local',
      ownerId: owner.userId,
      memberIds: [owner.userId, author.userId, colleague.userId],
      status: 'connected',
      createdAt: NOW,
    } as any);
    state.files.push(
      { id: 'file-ok', name: 'spec-sheet.pdf', size: 120, mime: 'application/pdf', sha256: 'a'.repeat(64), uploadedAt: NOW, uploadedBy: author.userId } as any,
      { id: 'file-bank', name: 'wire-transfer-receipt.pdf', size: 120, mime: 'application/pdf', sha256: 'b'.repeat(64), uploadedAt: NOW, uploadedBy: owner.userId } as any,
    );
    state.email.messages.push({
      id: 'msg-bank-1',
      accountId: 'acc-shared',
      folder: 'inbox',
      uid: 1,
      from: { name: 'Bank', address: 'bank@example.com' },
      to: [{ name: 'Shared', address: 'sales@demo.local' }],
      subject: 'Wire receipt',
      body: 'Attached',
      at: NOW,
      attachments: [{ id: 'att-b1', name: 'wire-transfer-receipt.pdf', size: 120, contentType: 'application/pdf', fileId: 'file-bank' }],
    } as any);
    state.email.sends.push({
      id: 'send-1',
      accountId: 'acc-shared',
      to: [{ name: 'Buyer', address: 'buyer@example.com' }],
      cc: [],
      bcc: [],
      subject: 'Shipment PO-20261234 Tracking 9876543210',
      body: 'Please confirm PO-20261234 and AWB 9876543210 with total 12345678.',
      fileIds: ['file-ok'],
      links: [],
      status: 'failed',
      createdAt: NOW,
      createdBy: 'Author',
      createdById: author.userId,
      updatedAt: NOW,
      attempts: [{ at: NOW, ok: false, error: 'temporary smtp failure' }],
    } as any);

    const { repo, wsId } = createRepoWithWorkspace([owner, author, colleague], state);

    // 1) Normal mailSnapshot masks 6+ digit sequences for lower-privilege actor
    const normalView = await repo.mailSnapshot(author, wsId);
    const maskedSend = normalView.state.email.sends.find(s => s.id === 'send-1')!;
    expect(maskedSend.subject).not.toContain('9876543210');

    // 2) Delivery mailSnapshot for the author restores raw subject & body while still filtering restricted bank file
    const deliverView = await repo.mailSnapshot(author, wsId, { forSendDeliveryId: 'send-1' });
    const authorSend = deliverView.state.email.sends.find(s => s.id === 'send-1')!;
    expect(authorSend.subject).toBe('Shipment PO-20261234 Tracking 9876543210');
    expect(authorSend.body).toBe('Please confirm PO-20261234 and AWB 9876543210 with total 12345678.');
    expect(deliverView.state.files.some(f => f.id === 'file-bank')).toBe(false);

    // 3) Different lower-privilege colleague attempting to deliver/retry must receive 403 FORBIDDEN
    await expect(
      repo.mailSnapshot(colleague, wsId, { forSendDeliveryId: 'send-1' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 4) End-to-end MistMailService.retry passes forSendDeliveryId and rejects colleague before SMTP
    const credsDir = mkTempDir('mist-bc2-creds-');
    const creds = new MistMailCredentials(credsDir);
    const transportSend = vi.fn();
    const mailSvc = new MistMailService(repo, creds, { send: transportSend } as any, { MIST_MAIL_ALLOWED_HOSTS: '127.0.0.1' });
    await expect(mailSvc.retry(colleague, wsId, 'send-1', 1)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(transportSend).not.toHaveBeenCalled();
  });

  it('BC2-02: non-company PATCH /users/:id and PATCH /users/:id/roles reject mutating a super_admin target inside $transaction', async () => {
    const targetId = '22222222-2222-4222-8222-222222222222';
    const actorId = '11111111-1111-4111-8111-111111111111';
    const targetRow = {
      id: targetId,
      displayName: 'Platform Root',
      email: 'root@demo.local',
      status: 'active',
      metadata: {},
      primaryDeptId: null,
      platformRole: 'platform_admin',
    };

    const actorRow = {
      id: actorId,
      displayName: 'Regular Admin',
      email: 'admin@demo.local',
      status: 'active',
      deletedAt: null,
      metadata: {},
      primaryDeptId: null,
      platformRole: null,
    };

    const tx = {
      $queryRaw: vi.fn(async () => [{ id: targetId }]),
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => (where?.id === actorId ? actorRow : targetRow)),
        update: vi.fn(async () => targetRow),
      },
      userRole: {
        findMany: vi.fn(async () => []),
        deleteMany: vi.fn(async () => ({ count: 0 })),
        createMany: vi.fn(async () => ({ count: 0 })),
      },
      role: {
        findMany: vi.fn(async () => [{ id: 'role-sales', name: 'Sales' }]),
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
    const accessToken = createAuthService().signToken({
      userId: actorId,
      email: 'admin@demo.local',
      displayName: 'Regular Admin',
      roles: ['Admin'],
      departmentIds: [],
      permissions: ['users:read', 'users:write', 'users:admin', 'roles:read'],
      authorizationLoaded: true,
    } as any);

    const r1 = await request(app)
      .patch(`/api/admin/users/${targetId}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ displayName: 'Hijacked' });
    expect(r1.status).toBe(403);
    expect(tx.userAccount.update).not.toHaveBeenCalled();

    const r2 = await request(app)
      .patch(`/api/admin/users/${targetId}/roles`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ roles: ['Sales'], departmentId: null });
    expect(r2.status).toBe(403);
    expect(tx.userRole.deleteMany).not.toHaveBeenCalled();
  });

  it('BC2-03: projectState masks shared-mail-only file names while preserving non-mail business files, and filePrivacy hides expanded bank/cost filenames', () => {
    const actor = makeActor('u-sales', ['emails:read', 'orders:read', 'customers:read']);
    const state = emptyState('u-owner', 'Owner');
    state.email.accounts.push({
      id: 'acc-s',
      kind: 'shared',
      label: 'Shared',
      address: 'info@demo.local',
      ownerId: 'u-owner',
      memberIds: ['u-owner', actor.userId],
      status: 'connected',
      createdAt: NOW,
    } as any);
    state.files.push(
      { id: 'f-mail-only', name: 'Shipment-Notice-USD 12500.pdf', size: 100, mime: 'application/pdf', sha256: '1'.repeat(64), uploadedAt: NOW, uploadedBy: 'u-owner' } as any,
      { id: 'f-shared-biz', name: 'TechPack-USD 12500.pdf', size: 100, mime: 'application/pdf', sha256: '2'.repeat(64), uploadedAt: NOW, uploadedBy: 'u-owner' } as any,
      { id: 'f-cost-sheet', name: '工厂底价核价单.xlsx', size: 100, mime: 'application/vnd.ms-excel', sha256: '3'.repeat(64), uploadedAt: NOW, uploadedBy: 'u-owner' } as any,
      { id: 'f-bank-cn', name: '回单水单扫描.pdf', size: 100, mime: 'application/pdf', sha256: '4'.repeat(64), uploadedAt: NOW, uploadedBy: 'u-owner' } as any,
    );
    state.orders.push({
      id: 'ord-1',
      code: 'SO-2026-0001',
      customerId: 'c-1',
      customer: 'Buyer',
      type: 'fabric',
      currency: 'USD',
      amount: 1000,
      state: '生产中',
      delivery: '2026-12-01',
      owner: 'Sales',
      ownerId: actor.userId,
      fileIds: ['f-shared-biz'],
      lines: [],
    } as any);
    state.email.messages.push({
      id: 'msg-1',
      accountId: 'acc-s',
      folder: 'inbox',
      uid: 1,
      from: { name: 'Vendor', address: 'v@example.com' },
      to: [{ name: 'Shared', address: 'info@demo.local' }],
      subject: 'Hello',
      body: 'Body',
      at: NOW,
      attachments: [
        { id: 'a1', name: 'Shipment-Notice-USD 12500.pdf', size: 100, contentType: 'application/pdf', fileId: 'f-mail-only' },
        { id: 'a2', name: 'TechPack-USD 12500.pdf', size: 100, contentType: 'application/pdf', fileId: 'f-shared-biz' },
        { id: 'a3', name: '工厂底价核价单.xlsx', size: 100, contentType: 'application/vnd.ms-excel', fileId: 'f-cost-sheet' },
        { id: 'a4', name: '回单水单扫描.pdf', size: 100, contentType: 'application/pdf', fileId: 'f-bank-cn' },
      ],
    } as any);

    const restricted = restrictedSensitiveFiles(state, actor, 'u-owner');
    expect(restricted.has('f-cost-sheet')).toBe(true);
    expect(restricted.has('f-bank-cn')).toBe(true);

    const projected = projectState(state, actor, () => emptyState('u-owner', 'Owner'), 'u-owner').state;
    const mailOnlyFile = projected.files.find(f => f.id === 'f-mail-only');
    const bizFile = projected.files.find(f => f.id === 'f-shared-biz');
    expect(mailOnlyFile).toBeTruthy();
    expect(mailOnlyFile!.name).not.toContain('12500');
    expect(bizFile).toBeTruthy();
    expect(bizFile!.name).toBe('TechPack-USD 12500.pdf');
    expect(projected.files.some(f => f.id === 'f-cost-sheet')).toBe(false);
    expect(projected.files.some(f => f.id === 'f-bank-cn')).toBe(false);
  });

  it('BC2-04 / BC2-05 / BC2-06: erpReadKeys detects concurrent stale-revision conflicts on lc.files, finance.fx.settle, rebate.claim.receive, finance.account.assign, email.account.remove, market.product.source.save', async () => {
    const admin = makeActor('u-admin', [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)], { roles: ['owner'] });
    const state = emptyState(admin.userId, 'Admin');
    state.bankAccounts = [
      { id: 'ba-usd', code: 'BA-001', name: 'USD Account', bankName: 'BOC', accountNo: 'USD1001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 50000, createdAt: NOW, actor: 'Admin' },
      { id: 'ba-cny', code: 'BA-002', name: 'CNY Account', bankName: 'BOC', accountNo: 'CNY1002', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 100000, createdAt: NOW, actor: 'Admin' },
    ];
    state.payments.push({ id: 'pay-1', code: 'PAY-2026-0001', date: '2026-10-10', payee: 'Mill A', amount: 100, currency: 'CNY', ref: 'REF-1' } as any);
    state.market.suppliers.push({ id: 'sup-1', code: 'SUP-001', name: 'Mill A', status: 'active' } as any);
    state.market.products.push({ id: 'prod-1', code: 'PRD-001', name: 'Poplin', family: 'fabric', status: 'active' } as any);
    state.files.push({ id: 'f-lc-1', name: 'lc.pdf', size: 100, mime: 'application/pdf', sha256: '5'.repeat(64), uploadedAt: NOW, uploadedBy: admin.userId } as any);
    state.letterOfCredits = [{
      id: 'lc-1', code: 'LC-2026-0001', lcNo: 'LC999', customerId: 'cust-1', customer: 'Buyer', orderIds: ['ord-1'],
      issuingBank: 'HSBC', advisingBank: '', confirmed: false, availableBy: 'sight', usanceDays: 0, currency: 'USD',
      amount: 10000, tolerancePct: 0, issueDate: '2026-10-01', latestShipmentDate: '2026-11-01', expiryDate: '2026-12-01',
      expiryPlace: 'Shanghai', presentationDays: 21, partialShipment: false, transhipment: false, documentsRequired: '',
      note: '', fileIds: [], amendments: [], presentations: [], createdAt: NOW, actor: 'Admin',
    }];
    state.email.accounts.push({ id: 'acc-1', kind: 'personal', label: 'My Mail', address: 'me@demo.local', ownerId: admin.userId, memberIds: [admin.userId], status: 'connected', createdAt: NOW } as any);

    const { db, repo, wsId, bumpWithMarker } = createRepoWithWorkspace([admin], state);
    const ws = db.workspaces.get(wsId)!;

    // 1) finance.fx.settle against stale rev=1 when fxRevaluations changed in rev=2 -> 409 conflict
    const rev1 = ws.revision;
    bumpWithMarker(s => {
      s.fxRevaluations = [{ id: 'rv-1', code: 'FXR-2026-10', month: '2026-10', rates: {}, entries: [], totalDiffCny: 0, createdAt: NOW, actor: 'Admin' } as any];
    }, [['k:fxRevaluations']]);
    await expect(
      repo.execute(admin, wsId, {
        requestId: 'req-fx-1',
        expectedRevision: rev1,
        command: {
          type: 'finance.fx.settle',
          payload: { date: '2026-10-20', amount: 1000, localAmount: 7100, ref: 'FX-SLIP-1', fromAccountId: 'ba-usd', toAccountId: 'ba-cny' },
        },
      }),
    ).rejects.toMatchObject({ status: 409 });

    // 2) finance.account.assign (payment) against stale rev=2 when periodCloses changed in rev=3 -> 409 conflict
    const rev2 = ws.revision;
    bumpWithMarker(() => {}, [['k:periodCloses']]);
    await expect(
      repo.execute(admin, wsId, {
        requestId: 'req-acc-1',
        expectedRevision: rev2,
        command: {
          type: 'finance.account.assign',
          payload: { kind: 'payment', id: 'pay-1', accountId: 'ba-cny' },
        },
      }),
    ).rejects.toMatchObject({ status: 409 });

    // 3) lc.files against stale rev=3 when file f-lc-1 changed in rev=4 -> 409 conflict
    const rev3 = ws.revision;
    bumpWithMarker(() => {}, [['k:files', 'i:f-lc-1']]);
    await expect(
      repo.execute(admin, wsId, {
        requestId: 'req-lc-1',
        expectedRevision: rev3,
        command: {
          type: 'lc.files',
          payload: { id: 'lc-1', fileIds: ['f-lc-1'] },
        },
      }),
    ).rejects.toMatchObject({ status: 409 });

    // 4) email.account.remove against stale rev=4 when email.sends changed in rev=5 -> 409 conflict
    const rev4 = ws.revision;
    bumpWithMarker(() => {}, [['k:email', 'k:sends']]);
    await expect(
      repo.execute(admin, wsId, {
        requestId: 'req-em-1',
        expectedRevision: rev4,
        command: {
          type: 'email.account.remove',
          payload: { id: 'acc-1' },
        },
      }),
    ).rejects.toMatchObject({ status: 409 });

    // 5) market.product.source.save against stale rev=5 when market.relations changed in rev=6 -> 409 conflict
    const rev5 = ws.revision;
    bumpWithMarker(() => {}, [['k:market', 'k:relations']]);
    await expect(
      repo.execute(admin, wsId, {
        requestId: 'req-ps-1',
        expectedRevision: rev5,
        command: {
          type: 'market.product.source.save',
          payload: { productId: 'prod-1', supplierId: 'sup-1', article: 'ART-1' },
        },
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('BC2-08: finance.allocation.reverse blocks reversing last receipt under unsupported badDebt writeoff, succeeds with active CRM collection follow-up, and detects concurrent follow-up void via erpReadKeys', async () => {
    const actor = makeActor('u-fin', [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)], { roles: ['owner'] });
    const state = emptyState(actor.userId, 'Finance');
    state.customers.push({ id: 'c-1', code: 'CUS-001', name: 'Buyer A', country: 'US', owner: 'Sales', ownerId: actor.userId } as any);
    state.invoices.push({
      id: 'inv-1',
      code: 'INV-2026-0001',
      orderId: '',
      order: 'SO-1',
      customerId: 'c-1',
      customer: 'Buyer A',
      due: '2026-10-01',
      issuedAt: '2026-09-01',
      amount: 1000,
      open: 0,
      currency: 'USD',
      financeStatus: 'confirmed',
      fileIds: [],
      writeoffs: [
        { id: 'wo-bd-1', kind: 'badDebt', amount: 400, currency: 'USD', reason: 'Bankruptcy notice', at: NOW, actor: 'Finance' },
      ],
    } as any);
    state.receipts.push({ id: 'rec-1', code: 'RCV-2026-0001', date: '2026-09-15', payer: 'Buyer A', amount: 600, currency: 'USD', ref: 'SWIFT-1' } as any);
    state.allocations.push({ id: 'alloc-1', receiptId: 'rec-1', invoiceId: 'inv-1', amount: 600, currency: 'USD', createdAt: NOW, actor: 'Finance' });

    // Without active CRM collection follow-up -> must block
    expect(() =>
      applyMistCommand(
        structuredClone(state),
        { type: 'finance.allocation.reverse', payload: { allocationId: 'alloc-1', reason: 'Misallocated' } },
        makeCtx(actor.userId, 'Finance'),
      ),
    ).toThrow(/无催收记录支撑的未冲回坏账核销/);

    // With active CRM collection follow-up -> allowed
    const withCollection = structuredClone(state);
    withCollection.crm.followUps.push({
      id: 'fu-col-1',
      customerId: 'c-1',
      customer: 'Buyer A',
      date: '2026-10-05',
      channel: 'email',
      summary: 'Formal collection notice sent',
      collection: true,
      link: { kind: 'invoice', id: 'inv-1', code: 'INV-2026-0001' },
      createdAt: NOW,
      actor: 'Finance',
    } as any);
    expect(() =>
      applyMistCommand(
        structuredClone(withCollection),
        { type: 'finance.allocation.reverse', payload: { allocationId: 'alloc-1', reason: 'Misallocated' } },
        makeCtx(actor.userId, 'Finance'),
      ),
    ).not.toThrow();

    // Repository erpReadKeys detects concurrent change to invoice-linked CRM follow-up -> 409 conflict
    const { db, repo, wsId, bumpWithMarker } = createRepoWithWorkspace([actor], withCollection);
    const ws = db.workspaces.get(wsId)!;
    const rev1 = ws.revision;
    bumpWithMarker(() => {}, [['k:crm', 'k:followUps', 'i:fu-col-1']]);
    await expect(
      repo.execute(actor, wsId, {
        requestId: 'req-alloc-rev-1',
        expectedRevision: rev1,
        command: {
          type: 'finance.allocation.reverse',
          payload: { allocationId: 'alloc-1', reason: 'Misallocated' },
        },
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('BC2-09: JSONB create/append caps throw LIMIT_EXCEEDED at limit while edit/reverse/void/cancel/close paths remain unblocked', () => {
    const ctx = makeCtx('u-1', 'Admin');

    // 1) mistEmail: sends cap = MAX_EMAIL_SENDS (20000)
    const sEmail = emptyState();
    sEmail.email.accounts.push({ id: 'acc-1', kind: 'personal', label: 'Mail', address: 'me@demo.local', ownerId: 'u-1', memberIds: ['u-1'], credentialSet: true, connection: 'connected', status: 'connected', createdAt: NOW } as any);
    sEmail.email.sends = new Array(MAX_EMAIL_SENDS).fill({ id: 'old', accountId: 'acc-1', status: 'sent', createdById: 'u-2', attempts: [] }) as any;
    expect(() =>
      applyEmailCommand(sEmail, {
        type: 'email.server.send.begin',
        payload: {
          mode: 'new',
          requestKey: 'req_bc2_cap_test_01',
          messageId: '<bc2-msg@demo.local>',
          input: {
            accountId: 'acc-1',
            from: 'me@demo.local',
            to: 'b@example.com',
            cc: '',
            bcc: '',
            subject: 'Hi',
            body: 'Test',
            fileIds: [],
            links: [],
          },
        },
      } as any, ctx),
    ).toThrow(/已达上限/);

    // 2) mistPayables: bills cap 20000, while voiding an existing bill at cap STILL succeeds
    const sPay = emptyState();
    sPay.market.suppliers.push({ id: 'sup-1', code: 'SUP-1', name: 'Mill A', status: 'active' } as any);
    sPay.fulfillment.purchases.push({
      id: 'po-1',
      code: 'PO-2026-0001',
      kind: 'finished',
      orderId: 'ord-1',
      lineId: 'line-1',
      supplierId: 'sup-1',
      supplier: 'Mill A',
      description: 'Poplin',
      quantity: 100,
      unit: 'm',
      price: 10,
      amount: 1000,
      currency: 'CNY',
      terms: 'Net 30',
      state: 'approved',
    } as any);
    sPay.payables.bills = new Array(20000).fill(null).map((_, i) => ({
      id: `bill-${i}`,
      code: `PB-${i}`,
      supplierId: 'sup-1',
      supplier: 'Mill A',
      invoiceNo: `INV-${i}`,
      invoiceDate: '2026-10-01',
      due: '2026-11-01',
      currency: 'CNY',
      amount: 100,
      taxAmount: 0,
      state: 'open',
      lines: [],
      fileIds: [],
      createdAt: NOW,
      actor: 'Admin',
    })) as any;
    expect(() =>
      applyPayablesCommand(sPay, {
        type: 'payable.bill.register',
        payload: {
          supplierId: 'sup-1',
          invoiceNo: 'INV-OVER',
          invoiceDate: '2026-10-10',
          due: '2026-11-10',
          dueBasis: 'Net 30',
          currency: 'CNY',
          amount: 100,
          lines: [{ purchaseId: 'po-1', amount: 100, awaitingSettlement: true }],
        },
      } as any, ctx),
    ).toThrow(/应付票据台账已达上限/);
    // Voiding existing bill at cap must NOT be blocked
    expect(() =>
      applyPayablesCommand(sPay, {
        type: 'payable.bill.void',
        payload: { id: 'bill-0', reason: 'Duplicate entry' },
      } as any, ctx),
    ).not.toThrow();

    // 3) mistExportRebate: rates cap 2000, while voiding existing rate STILL succeeds
    const sReb = emptyState();
    sReb.exportRebate.rates = new Array(2000).fill(null).map((_, i) => ({
      id: `r-${i}`,
      code: `TXR-${i}`,
      hsCode: '52081100',
      rate: '13',
      effectiveFrom: '2020-01-01',
      basis: 'Notice',
      createdAt: NOW,
      actor: 'Admin',
    }));
    expect(() =>
      applyExportRebateCommand(sReb, {
        type: 'rebate.rate.save',
        payload: { hsCode: '61091000', rate: '13', effectiveFrom: '2026-01-01', basis: 'Notice 2026' },
      } as any, ctx),
    ).toThrow(/退税率版本台账已达上限/);
    expect(() =>
      applyExportRebateCommand(sReb, {
        type: 'rebate.rate.void',
        payload: { id: 'r-0', reason: 'Superseded' },
      } as any, ctx),
    ).not.toThrow();

    // 4) mistLetterOfCredit: amendments cap 200 & presentations cap 200
    const sLc = emptyState();
    sLc.letterOfCredits = [{
      id: 'lc-cap', code: 'LC-2026-0001', lcNo: 'LC-CAP', customerId: 'c-1', customer: 'Buyer', orderIds: ['o-1'],
      issuingBank: 'HSBC', advisingBank: '', confirmed: false, availableBy: 'sight', usanceDays: 0, currency: 'USD',
      amount: 10000, tolerancePct: 0, issueDate: '2026-10-01', latestShipmentDate: '2026-11-01', expiryDate: '2026-12-01',
      expiryPlace: 'SH', presentationDays: 21, partialShipment: false, transhipment: false, documentsRequired: '',
      note: '', fileIds: [],
      amendments: new Array(200).fill({ no: 1, date: '2026-10-05', changes: [], note: '', at: NOW, actor: 'Admin' }),
      presentations: new Array(200).fill({ id: 'p', no: 1, shipmentId: 's', shipmentCode: 'SHP', shipmentDate: '2026-10-05', presentedAt: '2026-10-06', deadline: '2026-10-27', amount: 10, documents: 'CI', autoDiscrepancies: [], discrepancies: '', result: 'pending', history: [], createdAt: NOW, actor: 'Admin' }),
      createdAt: NOW, actor: 'Admin',
    }];
    expect(() =>
      applyMistCommand(sLc, {
        type: 'lc.amend',
        payload: { id: 'lc-cap', date: '2026-10-10', changes: { amount: 12000 } },
      } as any, ctx),
    ).toThrow(/单张信用证修改记录已达上限/);

    // 5) mistCustomerStatement: customerStatements cap 10000
    const sStmt = emptyState();
    sStmt.settings.companyProfile = { ...(sStmt.settings.companyProfile || {}), legalName: 'Demo Trading Co., Ltd.' } as any;
    sStmt.customers.push({ id: 'c-1', code: 'CUS-1', name: 'Buyer', country: 'US', owner: 'Admin', ownerId: 'u-1' } as any);
    sStmt.invoices.push({
      id: 'inv-1', code: 'INV-1', orderId: '', order: 'SO-1', customerId: 'c-1', customer: 'Buyer',
      due: '2026-11-01', issuedAt: '2026-10-01', amount: 500, open: 500, currency: 'USD', financeStatus: 'confirmed', fileIds: [],
    } as any);
    sStmt.customerStatements = new Array(10000).fill({ id: 'st', statementNo: 'SOA-2026-0001', seq: 1 }) as any;
    expect(() =>
      prepareCustomerStatementSnapshot(sStmt, { customerId: 'c-1' }, ctx),
    ).toThrow(/客户对账单记录已达上限/);

    // 6) mistSampleRequests: create cap 10000, while editing existing request & cancelling STILL succeed
    const sSr = emptyState();
    sSr.customers.push({ id: 'c-1', code: 'CUS-1', name: 'Buyer', country: 'US', owner: 'Admin', ownerId: 'u-1' } as any);
    sSr.sampleRequests = new Array(10000).fill(null).map((_, i) => ({
      id: `sr-${i}`,
      code: `SR-2026-${i}`,
      customerId: 'c-1',
      customer: 'Buyer',
      description: 'Swatch',
      quantity: 2,
      unit: 'm',
      recipient: 'Alice',
      address: '1 Main St',
      neededBy: '2026-11-01',
      note: '',
      state: 'open',
      requesterId: 'u-1',
      requester: 'Admin',
      createdAt: NOW,
      shipments: [],
    })) as any;
    expect(() =>
      applySampleRequestCommand(sSr, {
        type: 'sample.request.save',
        payload: { customerId: 'c-1', description: 'New swatch', quantity: 1, unit: 'm', recipient: 'Bob', address: '2 Main St', neededBy: '2026-11-05' },
      } as any, ctx),
    ).toThrow(/索样申请台账已达上限/);
    // Edit existing & cancel at cap MUST still succeed
    expect(() =>
      applySampleRequestCommand(sSr, {
        type: 'sample.request.save',
        payload: { id: 'sr-0', customerId: 'c-1', description: 'Updated swatch', quantity: 2, unit: 'm', recipient: 'Alice', address: '1 Main St', neededBy: '2026-11-05' },
      } as any, ctx),
    ).not.toThrow();
    expect(() =>
      applySampleRequestCommand(sSr, {
        type: 'sample.request.cancel',
        payload: { id: 'sr-0', reason: 'No longer needed' },
      } as any, ctx),
    ).not.toThrow();

    // 7) mistPlatform: employees cap 5000 (edit still succeeds) & claims cap 10000
    const sPlat = emptyState();
    sPlat.platform.employees = new Array(5000).fill(null).map((_, i) => ({
      id: `emp-${i}`, name: `E${i}`, department: 'Sales', position: 'Rep', contact: '', startDate: '2025-01-01', note: 'init', active: true, history: [],
    }));
    expect(() =>
      applyPlatformCommand(sPlat, {
        type: 'platform.employee.save',
        payload: { name: 'Overflow', department: 'Sales', position: 'Rep', contact: '', startDate: '2026-01-01', note: 'new', active: true },
      } as any, ctx),
    ).toThrow(/业务人员档案已达上限/);
    expect(() =>
      applyPlatformCommand(sPlat, {
        type: 'platform.employee.save',
        payload: { id: 'emp-0', name: 'Edited', department: 'Sales', position: 'Rep', contact: '', startDate: '2025-01-01', note: 'edit', active: true },
      } as any, ctx),
    ).not.toThrow();

    // 8) mistWorkspace: bankAccounts cap 500 (edit/close still succeed), fabrics 10000, contacts 20000 (edit/delete still succeed), fxRecords 20000 (reverse still succeeds)
    const sWs = emptyState();
    sWs.customers.push({ id: 'c-1', code: 'CUS-1', name: 'Buyer', country: 'US', owner: 'Admin', ownerId: 'u-1' } as any);
    sWs.bankAccounts = new Array(500).fill(null).map((_, i) => ({
      id: `ba-${i}`, code: `BA-${i}`, name: `Bank ${i}`, bankName: 'BOC', accountNo: `ACC${i}`, currency: 'USD', openingDate: '2026-01-01', openingBalance: 0, createdAt: NOW, actor: 'Admin',
    }));
    expect(() =>
      applyMistCommand(sWs, {
        type: 'finance.account.save',
        payload: { name: 'Extra', bankName: 'BOC', accountNo: 'ACC9999', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 },
      }, ctx),
    ).toThrow(/银行账户数量已达上限/);
    // Closing an existing account at cap MUST still succeed
    expect(() =>
      applyMistCommand(sWs, {
        type: 'finance.account.close',
        payload: { id: 'ba-0', date: '2026-10-20', reason: 'Closed unused account' },
      }, ctx),
    ).not.toThrow();

    sWs.fabrics = new Array(10000).fill({ id: 'fab', code: 'SR-F-2026-001' }) as any;
    expect(() =>
      applyMistCommand(sWs, {
        type: 'fabric.create',
        payload: { name: 'Linen', request: '200gsm', ownerId: 'u-1', due: '2026-11-01' },
      }, ctx),
    ).toThrow(/面料寻样台账已达上限/);

    sWs.contacts = new Array(20000).fill(null).map((_, i) => ({
      id: `ct-${i}`, customerId: 'c-1', name: `Contact ${i}`, role: 'Buyer', email: '', phone: '', tone: 'accent',
    }));
    expect(() =>
      applyMistCommand(sWs, {
        type: 'contact.save',
        payload: { customerId: 'c-1', name: 'Overflow Contact', role: 'Buyer', email: '', phone: '' },
      }, ctx),
    ).toThrow(/客户联系人数量已达上限/);
    expect(() =>
      applyMistCommand(sWs, {
        type: 'contact.delete',
        payload: { id: 'ct-0' },
      }, ctx),
    ).not.toThrow();

    sWs.fxRecords = new Array(20000).fill(null).map((_, i) => ({
      id: `fx-${i}`, code: `FX-${i}`, kind: 'lock', date: '2026-10-01', amount: 100, currency: 'USD', localCurrency: 'CNY', localAmount: 710, rate: '7.10', settleBy: '2026-12-01', bankName: 'BOC', ref: `REF-${i}`, note: '', createdAt: NOW, actor: 'Admin',
    })) as any;
    expect(() =>
      applyMistCommand(sWs, {
        type: 'finance.fx.lock',
        payload: { date: '2026-10-20', amount: 100, currency: 'USD', localCurrency: 'CNY', rate: '7.10', settleBy: '2026-12-01', bankName: 'BOC', ref: 'REF-OVER' },
      }, ctx),
    ).toThrow(/锁汇与结汇台账已达上限/);
    expect(() =>
      applyMistCommand(sWs, {
        type: 'finance.fx.reverse',
        payload: { id: 'fx-0', reason: 'Cancelled lock' },
      }, ctx),
    ).not.toThrow();
  });
});
