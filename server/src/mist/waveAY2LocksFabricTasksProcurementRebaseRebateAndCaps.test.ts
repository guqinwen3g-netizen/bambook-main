import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/tokenHelpers';
import { createAuthService } from '../auth/service';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { setCompanyAccountAccess } from '../admin/companyAccountLifecycle';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { createAdminRouter } from '../admin/route';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { createHrService } from '../hr/hrService';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  MAX_CALENDAR_EVENTS,
  MAX_PERSONAL_CALENDAR_PER_USER,
  MAX_PERSONAL_TASKS_GLOBAL,
  MAX_PERSONAL_TASKS_PER_USER,
  mistCommandPermission,
  normalizeMistState,
  type MistContext,
} from '../shared/mistWorkspace';
import { riskSignals } from '../shared/mistRisk';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';

const NOW = '2026-10-20T08:00:00.000Z';
const COMPANY_UUID = '22222222-2222-4222-8222-222222222222';

function baseCtx(seqStart = 0): MistContext {
  let seq = seqStart;
  return {
    id: () => `ay2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: NOW,
    actorId: 'u-owner',
    actorName: 'Owner',
    can: () => true,
    members: [
      { id: 'u-owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-fabric', name: 'Fabric Merch', active: true, groups: ['fabric'] },
      { id: 'u-garment', name: 'Garment Merch', active: true, groups: ['garment'] },
      { id: 'u-tax', name: 'Tax Finance', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-approver', name: 'Approver', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.fabric': { userIds: ['u-approver'], version: 1 },
        'supplierCommitment.approvers.purchase.garment': { userIds: ['u-approver'], version: 1 },
        'supplierCommitment.approvers.processing.fabric': { userIds: ['u-approver'], version: 1 },
      },
      claimReviewerId: 'u-approver',
      claimReviewerIds: ['u-approver'],
    },
  };
}

function makeActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-owner',
    displayName: 'Owner',
    roles: ['sales'],
    permissions: ['*'],
    departmentIds: [],
    companyId: COMPANY_UUID,
    ...overrides,
  };
}

async function withMistRepo(
  fn: (env: {
    repo: MistRepository;
    db: MemoryMistDatabase;
    owner: TokenPayload;
    wsId: string;
    seedState: (mutate: (state: ReturnType<typeof createMistState>) => void) => void;
    setAuthorize: (fn: (tx: any, actor: TokenPayload) => Promise<TokenPayload>) => void;
  }) => Promise<void>,
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'bambook-ay2-'));
  const prevLocal = process.env.MIST_LOCAL_WORKSPACE;
  process.env.MIST_LOCAL_WORKSPACE = '1';
  let authImpl: (tx: any, actor: TokenPayload) => Promise<TokenPayload> = async (_tx, actor) => actor;
  try {
    const db = new MemoryMistDatabase();
    const repo = new MistRepository(
      db,
      { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
      new MistPrivateFiles(dir),
      (tx, actor) => authImpl(tx, actor),
    );
    const owner = makeActor({
      userId: 'local-manager',
      displayName: 'Manager',
      roles: ['owner'],
      permissions: ['*'],
      companyId: undefined,
      mistLocal: true,
    } as any);
    const ws = await repo.create(owner, { name: 'AY2 Co', seed: 'empty' });
    const wsId = ws.id;
    const seedState = (mutate: (state: ReturnType<typeof createMistState>) => void) => {
      const row = db.workspaces.get(wsId)!;
      mutate(row.state);
    };
    await fn({ repo, db, owner, wsId, seedState, setAuthorize: (f) => { authImpl = f; } });
  } finally {
    if (prevLocal === undefined) delete process.env.MIST_LOCAL_WORKSPACE;
    else process.env.MIST_LOCAL_WORKSPACE = prevLocal;
    await rm(dir, { recursive: true, force: true });
  }
}

describe('Wave AY2 backend 0-DDL locks, fabric delivery, task scope, procurement closure, rebase, HR, rebate & caps', () => {
  it('AY2-01: enforces unified global lock order Company -> Department -> Team -> UserAccount across lifecycle, assignment and employment', async () => {
    const queries: string[] = [];
    const baseTx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        queries.push(strings.join('?'));
        return [{ id: COMPANY_UUID }];
      }),
      company: { findUnique: vi.fn().mockResolvedValue({ id: COMPANY_UUID, status: 'active', seatLimit: null }) },
      companyMember: {
        findUnique: vi.fn().mockResolvedValue({
          companyId: COMPANY_UUID,
          userId: 'u-1',
          status: 'active',
          company: { id: COMPANY_UUID, seatLimit: null },
          user: { id: 'u-1', status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: {}, roles: [] },
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-1', status: 'active', primaryDeptId: 'dept-1', displayName: 'Staff', metadata: {} }),
        update: vi.fn().mockResolvedValue({ id: 'u-1', status: 'suspended', displayName: 'Staff' }),
      },
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'dept-2', companyId: COMPANY_UUID, status: 'active', parentId: 'dept-root', name: 'Dept 2' }),
        findFirst: vi.fn().mockResolvedValue({ id: 'dept-2', companyId: COMPANY_UUID, status: 'active', parentId: 'dept-root', name: 'Dept 2' }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      team: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      teamMember: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      userRole: {
        findMany: vi.fn().mockResolvedValue([{ roleId: `role-sales@${COMPANY_UUID}`, departmentId: 'dept-1', role: { id: `role-sales@${COMPANY_UUID}`, companyId: COMPANY_UUID, code: 'role-sales' } }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
      role: { findMany: vi.fn().mockResolvedValue([{ id: `role-sales@${COMPANY_UUID}`, companyId: COMPANY_UUID, code: 'role-sales' }]) },
      employeeProfile: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue({ id: 'prof-1', userId: 'u-1', status: 'Regular', employmentStatus: 'Regular', hireDate: '2025-01-01', departmentId: 'dept-1', position: 'Sales', jobLevel: null, deletedAt: null }),
        update: vi.fn().mockResolvedValue({ id: 'prof-1', userId: 'u-1', status: 'Suspended', employmentStatus: 'Suspended', departmentId: 'dept-1' }),
      },
      employmentEvent: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'ev-1', type: 'Suspend' }),
      },
      userSession: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(baseTx)) };

    // 1. setCompanyAccountAccess(enabled: false) -> 4-step lock order
    await setCompanyAccountAccess(prisma, { companyId: COMPANY_UUID, userId: 'u-1', actorId: 'owner-1', enabled: false, actorIsOwner: true });
    expect(queries.map(q => q.match(/FROM "(\w+)"/)?.[1])).toEqual(['Company', 'Department', 'Team', 'UserAccount']);

    // 2. saveCompanyAccountAssignment(departmentId change) -> 4-step lock order
    queries.length = 0;
    await saveCompanyAccountAssignment(prisma, {
      companyId: COMPANY_UUID,
      userId: 'u-1',
      actorId: 'owner-1',
      actorIsOwner: true,
      departmentId: 'dept-2',
    });
    expect(queries.map(q => q.match(/FROM "(\w+)"/)?.[1])).toEqual(['Company', 'Department', 'Team', 'UserAccount']);

    // 3. companyEmploymentService(Suspend) -> 4-step lock order
    queries.length = 0;
    const empSvc = createCompanyEmploymentService(prisma, COMPANY_UUID, 'owner-1', { canAssignJobs: true });
    await empSvc.recordEmploymentEvent('owner-1', {
      userId: 'u-1',
      type: 'Suspend',
      effectiveDate: '2026-10-20',
      reason: '暂停',
    });
    expect(queries.map(q => q.match(/FROM "(\w+)"/)?.[1])).toEqual(['Company', 'Department', 'Team', 'UserAccount']);
  });

  it('AY2-02: allows fabric-only merchandiser to confirm fabric-stage greige material delivery', () => {
    const ctx = baseCtx();
    const state = createMistState(ctx, 'empty');
    state.customers.push({ id: 'c-1', code: 'C-1', name: 'Buyer', country: 'US', currency: 'USD', ownerId: 'u-fabric', owner: 'Fabric Merch', since: '2026-01-01' } as any);
    state.orders.push({
      id: 'ord-f1',
      code: 'SO-F-001',
      customerId: 'c-1',
      customer: 'Buyer',
      type: 'fabric',
      currency: 'USD',
      amount: 5000,
      createdAt: NOW,
      due: '2026-11-30',
      progress: 0,
      state: '生产中',
      tone: 'accent',
      owner: 'Fabric Merch',
      ownerId: 'u-fabric',
      governance: { status: 'approved', effectiveVersion: 1, contract: {} },
    } as any);
    state.orderLines.push({ id: 'ol-f1', orderId: 'ord-f1', style: 'FAB-01', name: 'Cotton Twill', qty: 1000, unit: '米', price: 5 } as any);
    state.fulfillment.purchases.push(
      {
        id: 'po-greige',
        code: 'PO-F-001',
        orderId: 'ord-f1',
        lineId: 'ol-f1',
        kind: 'material',
        materialKind: 'greige',
        domain: 'fabric',
        supplierId: 'sup-1',
        supplier: 'Weaving Mill',
        description: 'Greige fabric',
        quantity: 1000,
        unit: '米',
        price: 10,
        currency: 'CNY',
        due: '2026-11-10',
        terms: 'T/T',
        destination: 'Dyeing Mill',
        note: '',
        fileIds: [],
        state: 'approved',
        requesterId: 'u-fabric',
        createdBy: 'Fabric Merch',
        createdAt: NOW,
        reviewerIds: ['u-approver'],
        configVersions: {},
        received: 500,
      } as any,
      {
        id: 'po-dye',
        code: 'PO-F-002',
        orderId: 'ord-f1',
        lineId: 'ol-f1',
        kind: 'processing',
        domain: 'fabric',
        supplierId: 'sup-2',
        supplier: 'Dyeing Mill',
        description: 'Dyeing',
        quantity: 1000,
        unit: '米',
        price: 5,
        currency: 'CNY',
        due: '2026-11-20',
        terms: 'T/T',
        destination: 'Warehouse',
        note: '',
        fileIds: [],
        state: 'approved',
        requesterId: 'u-fabric',
        createdBy: 'Fabric Merch',
        createdAt: NOW,
        reviewerIds: ['u-approver'],
        configVersions: {},
        received: 0,
      } as any,
    );
    state.fulfillment.receipts.push({
      id: 'rc-greige-1',
      purchaseId: 'po-greige',
      date: '2026-10-18',
      quantity: 500,
      rejected: 0,
      unit: '米',
      actor: 'Fabric Merch',
      at: NOW,
      materialDelivery: {
        contractId: 'po-dye',
        orderId: 'ord-f1',
        lineId: 'ol-f1',
        supplierId: 'sup-2',
        supplier: 'Dyeing Mill',
        receiverId: 'u-fabric',
        receiver: 'Fabric Merch',
      },
    } as any);

    const fabricCtx: MistContext = { ...ctx, actorId: 'u-fabric', actorName: 'Fabric Merch' };
    const out = applyMistCommand(state, {
      type: 'fulfillment.materials.confirm',
      payload: { kind: 'direct', id: 'rc-greige-1', evidence: '染厂已签收 500 米坯布' },
    }, fabricCtx);
    expect(out.result).toMatchObject({ id: 'rc-greige-1', orderId: 'ord-f1' });
    expect(out.state.fulfillment.receipts[0].materialDelivery?.confirmation).toMatchObject({
      actorId: 'u-fabric',
      actor: 'Fabric Merch',
    });
  });

  it('AY2-03: blocks data-scoped non-supervisor from creating or reassigning personal tasks to out-of-scope users', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bambook-ay2-scope-'));
    try {
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      auth.users.set('u-owner', { active: true, permissions: getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN) });
      auth.users.set('u-sales-a', { active: true, permissions: getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES) });
      auth.users.set('u-ceo', { active: true, permissions: getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN) });
      db.companyMembers.push(
        { companyId: COMPANY_UUID, userId: 'u-owner', status: 'active' },
        { companyId: COMPANY_UUID, userId: 'u-sales-a', status: 'active' },
        { companyId: COMPANY_UUID, userId: 'u-ceo', status: 'active' },
      );
      const state = createMistState(baseCtx(), 'empty');
      state.tasks.push({
        id: 't-own-personal',
        title: 'Own task',
        due: '2026-10-25',
        done: false,
        kind: 'personal',
        target: { view: 'cockpit' },
        assigneeIds: ['u-sales-a'],
      });
      const wsId = randomUUID();
      db.workspaces.set(wsId, {
        id: wsId,
        ownerId: 'u-owner',
        companyId: COMPANY_UUID,
        slug: `company@${COMPANY_UUID}`,
        name: 'AY2 Scoped Co',
        revision: 0,
        state,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });
      const repo = new MistRepository(
        db,
        { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
        new MistPrivateFiles(dir),
        auth.authorize,
        () => new Date(NOW),
      );
      const scopedSales: any = {
        userId: 'u-sales-a',
        displayName: 'Sales A',
        roles: [],
        roleIds: [`${SYSTEM_ROLE_IDS.SALES}@${COMPANY_UUID}`],
        departmentIds: [],
        companyId: COMPANY_UUID,
        authorizationLoaded: true,
      };

      // 1. Creating new personal task for out-of-scope CEO -> 403
      await expect(repo.execute(scopedSales, wsId, {
        requestId: 'ay2-03-new',
        expectedRevision: db.workspaces.get(wsId)!.revision,
        command: { type: 'task.save', payload: { title: '跨范围骚扰', due: '2026-10-26', assigneeId: 'u-ceo' } },
      })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

      // 2. Reassigning existing personal task to out-of-scope CEO -> 403
      await expect(repo.execute(scopedSales, wsId, {
        requestId: 'ay2-03-reassign',
        expectedRevision: db.workspaces.get(wsId)!.revision,
        command: { type: 'task.save', payload: { id: 't-own-personal', title: 'Own task', due: '2026-10-26', assigneeId: 'u-ceo' } },
      })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

      // 3. Creating personal task for self -> allowed
      const ok = await repo.execute(scopedSales, wsId, {
        requestId: 'ay2-03-self',
        expectedRevision: db.workspaces.get(wsId)!.revision,
        command: { type: 'task.save', payload: { title: '本人待办', due: '2026-10-26', assigneeId: 'u-sales-a' } },
      });
      expect(ok.receipt.result.id).toBeTruthy();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('AY2-04 & AY2-05: blocks procurement lifecycle on closed/pending lines, blocks repointing existing PO line/order, and rejects duplicate lines in merged PO submit', () => {
    const ctx = baseCtx();
    let state = createMistState(ctx, 'demo');
    const run = (cmd: any, c: MistContext = ctx) => {
      const res = applyMistCommand(state, cmd, c);
      state = res.state;
      return res.result;
    };
    const sup = state.market.suppliers.find(s => !s.status || s.status === 'active')!;
    const ord = state.orders.find(o => o.type === 'fabric' && o.governance?.status === 'approved' && o.governance.approvedSnapshot && !o.governance.contract?.internalSupply)!;
    const existingLine = state.orderLines.find(l => l.orderId === ord.id)!;
    const existingSnapLine = ord.governance!.approvedSnapshot!.lines.find(l => l.id === existingLine.id) || ord.governance!.approvedSnapshot!.lines[0];
    const lineOpen1 = { ...existingLine, id: 'line-open-1', style: 'F-01', name: 'Open Fabric 1', qty: 500, unit: '米', price: 10 };
    const lineOpen2 = { ...existingLine, id: 'line-open-2', style: 'F-02', name: 'Open Fabric 2', qty: 500, unit: '米', price: 10 };
    const lineClosed = {
      ...existingLine,
      id: 'line-closed',
      style: 'F-03',
      name: 'Closed Fabric',
      qty: 500,
      unit: '米',
      price: 10,
      closure: { id: 'cl-1', status: 'closed', quantity: 480, ordered: 500, min: 475, max: 525, reason: '短装结案', requesterId: 'u-owner', requesterName: 'Owner', requestedAt: NOW, reviewerIds: [] },
    };
    state.orderLines.push(lineOpen1 as any, lineOpen2 as any, lineClosed as any);
    for (const l of [lineOpen1, lineOpen2, lineClosed]) {
      ord.governance!.approvedSnapshot!.lines.push({
        ...existingSnapLine,
        id: l.id,
        style: l.style,
        name: l.name,
        qty: l.qty,
        unit: l.unit,
        price: l.price,
      } as any);
    }

    const poBase = {
      orderId: ord.id,
      kind: 'finished' as const,
      supplierId: sup.id,
      description: '成品布采购',
      quantity: 500,
      unit: '米',
      price: 30,
      currency: 'CNY',
      due: '2026-11-15',
      terms: '月结30天',
      destination: '仓库',
      note: '',
      fileIds: [],
    };

    // AY2-04: procurement.save blocked on closed line
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.save', payload: { ...poBase, lineId: 'line-closed' } }, ctx)).toThrow(/已结案，不能再新建或变更采购/);

    // AY2-04: procurement.saveBatch blocked if any line is closed
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished',
        supplierId: sup.id,
        currency: 'CNY',
        due: '2026-11-15',
        terms: '月结30天',
        destination: '仓库',
        note: '',
        fileIds: [],
        items: [
          { orderId: ord.id, lineId: 'line-open-1', description: '项1', quantity: 100, unit: '米', price: 30 },
          { orderId: ord.id, lineId: 'line-closed', description: '项2', quantity: 100, unit: '米', price: 30 },
        ],
      },
    }, ctx)).toThrow(/已结案，不能再新建或变更采购/);

    // Create draft PO on open line 1
    const po1Id = run({ type: 'fulfillment.procurement.save', payload: { ...poBase, lineId: 'line-open-1' } }).id as string;

    // AY2-05: cannot repoint existing PO to another lineId
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.save', payload: { ...poBase, id: po1Id, lineId: 'line-open-2' } }, ctx)).toThrow(/已有采购单不能更换来源订单或订单条目/);

    const openLine = () => state.orderLines.find(l => l.id === 'line-open-1') as any;

    // AY2-04: close line-open-1 to pending -> submit blocked
    openLine().closure = { id: 'cl-p', status: 'pending', quantity: 100, ordered: 500, min: 475, max: 525, reason: '待审', requesterId: 'u-owner', requesterName: 'Owner', requestedAt: NOW, reviewerIds: ['u-approver'] };
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.submit', payload: { id: po1Id } }, ctx)).toThrow(/结案审批中，不能再新建或变更采购/);

    // Reopen line-open-1, submit PO, then close line-open-1 -> approve blocked
    delete openLine().closure;
    run({ type: 'fulfillment.procurement.submit', payload: { id: po1Id } });
    openLine().closure = { id: 'cl-c', status: 'closed', quantity: 480, ordered: 500, min: 475, max: 525, reason: '结案', requesterId: 'u-owner', requesterName: 'Owner', requestedAt: NOW, reviewerIds: [] };
    const approverCtx: MistContext = { ...ctx, actorId: 'u-approver', actorName: 'Approver' };
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.decide', payload: { id: po1Id, decision: 'approved', note: '同意' } }, approverCtx)).toThrow(/已结案，不能再新建或变更采购/);

    // Reopen -> approve -> close -> amend blocked; reopen -> amend -> close -> amend.decide(approved) blocked
    delete openLine().closure;
    run({ type: 'fulfillment.procurement.decide', payload: { id: po1Id, decision: 'approved', note: '同意' } }, approverCtx);
    openLine().closure = { id: 'cl-c2', status: 'closed', quantity: 480, ordered: 500, min: 475, max: 525, reason: '结案', requesterId: 'u-owner', requesterName: 'Owner', requestedAt: NOW, reviewerIds: [] };
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.amend',
      payload: { id: po1Id, quantity: 500, price: 32, due: '2026-11-20', reason: '调价', evidence: '供应商确认' },
    }, ctx)).toThrow(/已结案，不能再新建或变更采购/);

    delete openLine().closure;
    const amendId = run({
      type: 'fulfillment.procurement.amend',
      payload: { id: po1Id, quantity: 500, price: 32, due: '2026-11-20', reason: '调价', evidence: '供应商确认' },
    }).id as string;
    openLine().closure = { id: 'cl-c3', status: 'closed', quantity: 480, ordered: 500, min: 475, max: 525, reason: '结案', requesterId: 'u-owner', requesterName: 'Owner', requestedAt: NOW, reviewerIds: [] };
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.amend.decide',
      payload: { id: amendId, decision: 'approved', note: '同意' },
    }, approverCtx)).toThrow(/已结案，不能再新建或变更采购/);

    // AY2-05: merged PO with duplicate lineId rejected on submit
    delete openLine().closure;
    const batch = run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished',
        supplierId: sup.id,
        currency: 'CNY',
        due: '2026-11-15',
        terms: '月结30天',
        destination: '仓库',
        note: '',
        fileIds: [],
        items: [
          { orderId: ord.id, lineId: 'line-open-1', description: '项1', quantity: 100, unit: '米', price: 30 },
          { orderId: ord.id, lineId: 'line-open-2', description: '项2', quantity: 100, unit: '米', price: 30 },
        ],
      },
    }) as { id: string; ids: string[] };
    state.fulfillment.purchases.find(p => p.id === batch.ids[1])!.lineId = 'line-open-1';
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.submit', payload: { id: batch.id } }, ctx)).toThrow(/合并采购单内不能包含重复的订单条目/);
  });

  it('AY2-06 & AY2-07: blocks stale concurrent rebase on settings.update, email.purge, and email.link/followUp/submitExtraction', async () => {
    await withMistRepo(async ({ repo, db, owner, wsId, seedState }) => {
      seedState(s => {
        s.customers.push({ id: 'c-1', code: 'C-1', name: 'Client One', country: 'US', currency: 'USD', ownerId: owner.userId, owner: owner.displayName, since: '2026-01-01' } as any);
        s.email.accounts.push({
          id: 'acc-1',
          address: 'team@example.test',
          aliases: [],
          name: 'Team Box',
          kind: 'shared',
          ownerId: owner.userId,
          memberIds: [owner.userId],
          connection: 'connected',
          credentialSet: true,
        } as any);
        s.email.messages.push(
          {
            id: 'msg-1',
            accountId: 'acc-1',
            folder: 'inbox',
            subject: 'PO Confirmation',
            from: { name: 'Buyer', address: 'buyer@example.test' },
            to: [{ name: 'Team', address: 'team@example.test' }],
            at: NOW,
            body: 'Order details',
            read: false,
            flagged: false,
            attachments: [],
            links: [],
            extracted: [{ field: 'PO', value: 'PO-1' }],
            submissions: [],
            followUpTaskIds: [],
          } as any,
          {
            id: 'msg-trash',
            accountId: 'acc-1',
            folder: 'trash',
            subject: 'Old mail',
            from: { name: 'Buyer', address: 'buyer@example.test' },
            to: [{ name: 'Team', address: 'team@example.test' }],
            at: NOW,
            body: 'Old',
            read: true,
            flagged: false,
            attachments: [],
            links: [],
            extracted: [],
            submissions: [],
            followUpTaskIds: [],
          } as any,
        );
      });

      // AY2-06: Two concurrent settings.update on companyProfile from same revision -> second conflicts (409)
      const rev0 = db.workspaces.get(wsId)!.revision;
      await repo.execute(owner, wsId, {
        requestId: 'ay2-06-a',
        expectedRevision: rev0,
        command: { type: 'settings.update', payload: { companyProfile: { legalName: 'First Co' } } },
      });
      await expect(repo.execute(owner, wsId, {
        requestId: 'ay2-06-b',
        expectedRevision: rev0,
        command: { type: 'settings.update', payload: { companyProfile: { address: 'Addr B' } } },
      })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AY2-07a: email.purge is NON_REBASABLE -> even an unrelated concurrent commit blocks stale email.purge (409)
      const rev1 = db.workspaces.get(wsId)!.revision;
      await repo.execute(owner, wsId, {
        requestId: 'ay2-07-unrelated',
        expectedRevision: rev1,
        command: { type: 'task.save', payload: { title: 'Unrelated task', due: '2026-10-30' } },
      });
      await expect(repo.execute(owner, wsId, {
        requestId: 'ay2-07-purge-stale',
        expectedRevision: rev1,
        command: { type: 'email.purge', payload: { ids: ['msg-trash'] } },
      })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AY2-07b: email.link from stale revision when message was concurrently updated -> 409 REVISION_CONFLICT
      const rev2 = db.workspaces.get(wsId)!.revision;
      await repo.execute(owner, wsId, {
        requestId: 'ay2-07-flag',
        expectedRevision: rev2,
        command: { type: 'email.flag', payload: { id: 'msg-1', flag: 'starred', value: true } },
      });
      await expect(repo.execute(owner, wsId, {
        requestId: 'ay2-07-link-stale',
        expectedRevision: rev2,
        command: { type: 'email.link', payload: { id: 'msg-1', link: { kind: 'customer', id: 'c-1' } } },
      })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
    });
  });

  it('AY2-08 & AY2-10: HR restores soft-deleted profile on upsertProfile/Onboard and updateEnrollment reads fresh post-lock status', async () => {
    // AY2-08a: upsertProfile clears deletedAt when updating soft-deleted profile
    let updatedProfileData: any = null;
    const upsertTx: any = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-del', companyMemberships: [{ companyId: COMPANY_UUID, status: 'active' }] }),
      },
      employeeProfile: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'prof-del',
          userId: 'u-del',
          employmentStatus: 'Resigned',
          deletedAt: new Date('2026-09-01T00:00:00.000Z'),
          hireDate: new Date('2025-01-01T00:00:00.000Z'),
          departmentId: null,
          employeeNo: 'E001',
        }),
        findUnique: vi.fn().mockResolvedValue({
          id: 'prof-del',
          userId: 'u-del',
          employmentStatus: 'Resigned',
          deletedAt: new Date('2026-09-01T00:00:00.000Z'),
          hireDate: new Date('2025-01-01T00:00:00.000Z'),
          departmentId: null,
          employeeNo: 'E001',
        }),
        update: vi.fn(async ({ data }: any) => {
          updatedProfileData = data;
          return { id: 'prof-del', userId: 'u-del', ...data };
        }),
      },
    };
    const hr1 = createHrService({ $transaction: vi.fn(async (fn: any) => fn(upsertTx)), ...upsertTx } as any);
    await hr1.upsertProfile({ userId: 'u-del', workLocation: 'Shanghai' });
    expect(updatedProfileData).toMatchObject({ deletedAt: null, regularDate: null, workLocation: 'Shanghai' });

    // AY2-08b: recordEmploymentEvent Onboard on soft-deleted profile restores deletedAt: null and re-enables suspended account
    let onboardProfileUpdate: any = null;
    let accountReenabled = false;
    const onboardTx: any = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'u-del' }]),
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-del', status: 'suspended', deletedAt: null, companyMemberships: [{ companyId: COMPANY_UUID, status: 'suspended' }] }),
        update: vi.fn(async ({ data }: any) => { if (data.status === 'active') accountReenabled = true; return { id: 'u-del', status: 'active' }; }),
      },
      companyMember: {
        findMany: vi.fn().mockResolvedValue([{ id: 'cm-1', companyId: COMPANY_UUID, status: 'suspended' }]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      employeeProfile: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'prof-del',
          userId: 'u-del',
          employmentStatus: 'Resigned',
          deletedAt: new Date('2026-09-01T00:00:00.000Z'),
          hireDate: '2025-01-01',
          departmentId: null,
        }),
        findUnique: vi.fn().mockResolvedValue({
          id: 'prof-del',
          userId: 'u-del',
          employmentStatus: 'Resigned',
          deletedAt: new Date('2026-09-01T00:00:00.000Z'),
          hireDate: '2025-01-01',
          departmentId: null,
        }),
        update: vi.fn(async ({ data }: any) => {
          onboardProfileUpdate = { ...(onboardProfileUpdate || {}), ...data };
          return { id: 'prof-del', userId: 'u-del', employmentStatus: 'Resigned', ...onboardProfileUpdate };
        }),
      },
      employmentEvent: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'ev-onboard', type: 'Onboard' }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const hr2 = createHrService({ $transaction: vi.fn(async (fn: any) => fn(onboardTx)) } as any);
    await hr2.recordEmploymentEvent('owner-1', {
      userId: 'u-del',
      type: 'Onboard',
      effectiveDate: '2026-10-20',
      reason: '重新入职',
    });
    expect(onboardProfileUpdate).toMatchObject({ deletedAt: null, employmentStatus: 'Probation', hireDate: '2026-10-20' });
    expect(accountReenabled).toBe(true);

    // AY2-10: updateEnrollment sees post-lock Dropped status -> checks capacity and blocks when full
    const enrollTx: any = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'course-1' }]),
      trainingCourse: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'course-1',
          status: 'Ongoing',
          capacity: 1,
          enrollments: [
            { id: 'enr-1', status: 'Dropped' }, // changed concurrently AFTER pre-lock read!
            { id: 'enr-other', status: 'Enrolled' }, // fills the 1 slot
          ],
        }),
      },
      trainingEnrollment: {
        findUnique: vi.fn().mockResolvedValue({ id: 'enr-1', courseId: 'course-1', status: 'Enrolled' }),
        update: vi.fn(),
      },
    };
    const enrollPrisma: any = {
      trainingEnrollment: {
        findUnique: vi.fn().mockResolvedValue({ id: 'enr-1', courseId: 'course-1', status: 'Enrolled' }), // stale pre-lock read
      },
      $transaction: vi.fn(async (fn: any) => fn(enrollTx)),
    };
    const hr3 = createHrService(enrollPrisma);
    await expect(hr3.updateEnrollment('enr-1', { status: 'Completed' })).rejects.toThrow(/名额已满|已满/);
    expect(enrollTx.trainingEnrollment.update).not.toHaveBeenCalled();
  });

  it('AY2-09: post-rebate claim ReturnRefund creates review task, notifications, dual audit & critical risk signal, and withdraw closes them', () => {
    const ctx = baseCtx();
    let state = createMistState(ctx, 'empty');
    const run = (cmd: any, c: MistContext = ctx) => {
      const res = applyMistCommand(state, cmd, c);
      state = res.state;
      return res.result;
    };
    state.customers.push({ id: 'c-1', code: 'C-1', name: 'Global Buyer', country: 'US', currency: 'USD', ownerId: 'u-owner', owner: 'Owner', since: '2026-01-01' } as any);
    state.orders.push({
      id: 'ord-exp',
      code: 'SO-F-099',
      customerId: 'c-1',
      customer: 'Global Buyer',
      type: 'fabric',
      currency: 'USD',
      amount: 10000,
      createdAt: '2026-10-01T08:00:00.000Z',
      due: '2026-11-30',
      progress: 100,
      state: '已出运',
      tone: 'accent',
      owner: 'Owner',
      ownerId: 'u-owner',
      governance: {
        status: 'approved',
        effectiveVersion: 1,
        contract: {},
        rounds: [{
          id: 'r-1',
          status: 'approved',
          decidedAt: '2026-10-02T08:00:00.000Z',
          snapshot: {
            currency: 'USD',
            customerId: 'c-1',
            lines: [{ id: 'ol-exp', style: 'F-99', name: 'Silk Blend', qty: 1000, unit: '米', price: 10 }],
          },
        }],
      },
    } as any);
    state.orderLines.push({ id: 'ol-exp', orderId: 'ord-exp', style: 'F-99', name: 'Silk Blend', qty: 1000, unit: '米', price: 10 } as any);
    state.fulfillment.warehouses.push({ id: 'wh-1', code: 'WH-1', name: 'Main Warehouse', active: true } as any);
    state.fulfillment.shipments.push({
      id: 'shp-1',
      code: 'SHP-2026-001',
      customerId: 'c-1',
      state: 'departed',
      departedAt: '2026-10-05T08:00:00.000Z',
      lines: [{ orderId: 'ord-exp', lineId: 'ol-exp', quantity: 1000 }],
    } as any);
    state.fulfillment.documents.push({
      id: 'doc-ci-1',
      type: 'CI',
      shipmentId: 'shp-1',
      orderId: 'ord-exp',
      invoiceId: 'inv-1',
      status: 'issued',
      issuedAt: '2026-10-05T09:00:00.000Z',
    } as any);
    state.fulfillment.customs.push({
      id: 'cus-1',
      code: 'CUS-2026-001',
      shipmentId: 'shp-1',
      status: 'cleared',
      hsCode: '5407.10',
    } as any);
    state.invoices.push({
      id: 'inv-1',
      code: 'CI-2026-001',
      orderId: 'ord-exp',
      order: 'SO-F-099',
      customerId: 'c-1',
      customer: 'Global Buyer',
      amount: 10000,
      open: 10000,
      currency: 'USD',
      issuedAt: '2026-10-05',
      due: '2026-11-05',
      financeStatus: 'confirmed',
    } as any);
    state.exportRebate = {
      rates: [],
      claims: [{
        id: 'reb-1',
        code: 'REB-2026-001',
        customsId: 'cus-1',
        customsCode: 'CUS-2026-001',
        declarationNo: 'DEC-001',
        shipmentId: 'shp-1',
        shipmentCode: 'SHP-2026-001',
        orderIds: ['ord-exp'],
        hsCode: '5407.10',
        exportDate: '2026-10-05',
        rateId: 'rate-1',
        rate: '13',
        lines: [{ billId: 'b-1', billCode: 'BILL-1', invoiceNo: 'FP-001', supplier: 'Mill', invoiceDate: '2026-10-03', taxable: 50000, rebate: 6500 }],
        taxable: 50000,
        expected: 6500,
        filedAt: '2026-10-10',
        batchRef: '202610-01',
        fileIds: [],
        note: '',
        state: 'filed',
        receipts: [],
        createdAt: '2026-10-10T08:00:00.000Z',
        actor: 'Tax Finance',
        actorId: 'u-tax',
      }],
    };
    state.files.push({ id: 'file-ev-1', name: 'defect.jpg', mimeType: 'image/jpeg', size: 100, storageKey: 'k1', uploadedAt: NOW, uploadedBy: 'Owner' } as any);

    // Create, draft, submit, approve, and execute a ReturnRefund claim
    const claimId = run({
      type: 'platform.claim.create',
      payload: { orderId: 'ord-exp', invoiceId: 'inv-1', problem: '色差退货', fileIds: ['file-ev-1'] },
    }).id as string;
    const dispId = run({
      type: 'platform.claim.disposition',
      payload: {
        claimId,
        sourceLineId: 'ol-exp',
        sourceProductionId: '',
        kind: 'ReturnRefund',
        amount: 2000,
        quantity: 200,
        unit: '米',
        returnDisposition: 'Scrap',
        basis: '批次色差 200 米退货退款',
        fileIds: ['file-ev-1'],
      },
    }).id as string;
    run({ type: 'platform.claim.submit', payload: { id: dispId } });
    const approverCtx: MistContext = { ...ctx, actorId: 'u-approver', actorName: 'Approver' };
    run({ type: 'platform.claim.decide', payload: { id: dispId, decision: 'approved', note: '批准退货' } }, approverCtx);
    run({ type: 'platform.claim.execute', payload: { id: dispId, warehouseId: 'wh-1' } });

    // Task created for tax actor targeting customs rebate section
    const reviewTask = state.tasks.find(t => t.kind === 'rebate-post-return-review:reb-1');
    expect(reviewTask).toBeDefined();
    expect(reviewTask!.done).toBe(false);
    expect(reviewTask!.target).toEqual({ view: 'customs', id: 'cus-1', section: 'rebate' });
    expect(reviewTask!.assigneeIds).toEqual(['u-tax']);

    // Notification sent to u-tax
    expect(state.notifications.some(n => n.title.includes('REB-2026-001') && n.recipientIds?.includes('u-tax'))).toBe(true);

    // Dual audit events on both claim and rebate
    expect(state.events.some(e => e.entityType === 'claim' && e.entityId === claimId && e.text.includes('REB-2026-001'))).toBe(true);
    expect(state.events.some(e => e.entityType === 'rebate' && e.entityId === 'reb-1' && e.text.includes('200 米'))).toBe(true);

    // Dynamic critical risk signal emitted (without leaking tax_base amounts)
    const signals = riskSignals(state, '2026-10-20');
    const rebSignal = signals.find(s => s.key === 'rebate-post-return:reb-1');
    expect(rebSignal).toMatchObject({ type: 'compliance', level: 'critical', orderId: 'ord-exp' });
    expect(rebSignal!.basis).not.toContain('6500');
    expect(rebSignal!.basis).not.toContain('50000');

    // Withdrawing the rebate claim auto-closes the review task & clears the risk signal
    const taxCtx: MistContext = { ...ctx, actorId: 'u-tax', actorName: 'Tax Finance' };
    run({ type: 'rebate.claim.withdraw', payload: { id: 'reb-1', reason: '因售后退货撤回重报' } }, taxCtx);
    expect(state.tasks.find(t => t.kind === 'rebate-post-return-review:reb-1')?.done).toBe(true);
    expect(riskSignals(state, '2026-10-20').some(s => s.key === 'rebate-post-return:reb-1')).toBe(false);
  });

  it('AY2-11: erase-personal-data locks in global order and cleans verification codes for both pre-lock and locked email', async () => {
    const queries: string[] = [];
    let deleteCodeArgs: any = null;
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        queries.push(sql);
        if (sql.includes('"UserAccount"')) return [{ id: 'u-erase', email: 'post-lock@example.test', deletedAt: null, status: 'suspended' }];
        return [{ id: COMPANY_UUID }];
      }),
      agentToolRun: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentMemory: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentMessage: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentSession: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      userRole: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      companyMember: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), count: vi.fn().mockResolvedValue(2) },
      department: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      team: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      teamMember: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-erase', email: 'post-lock@example.test' }),
        update: vi.fn().mockResolvedValue({ id: 'u-erase' }),
      },
      userSession: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      userVerificationCode: {
        deleteMany: vi.fn(async (args: any) => {
          deleteCodeArgs = args;
          return { count: 1 };
        }),
      },
      employeeProfile: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      companyMember: { findUnique: vi.fn().mockResolvedValue({ companyId: COMPANY_UUID, userId: 'u-erase', status: 'suspended' }) },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (where?.id === 'owner-1') {
            return {
              id: 'owner-1',
              status: 'active',
              deletedAt: null,
              platformRole: 'platform_admin',
              roles: [],
              companyMemberships: [{ companyId: COMPANY_UUID, status: 'active' }],
            };
          }
          return {
            id: 'u-erase',
            email: 'pre-lock@example.test',
            status: 'suspended',
            deletedAt: null,
            companyMemberships: [{ companyId: COMPANY_UUID }],
          };
        }),
      },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma, auditExportRateLimit: false }));
    const token = createAuthService().signToken({
      userId: 'owner-1',
      displayName: 'Test Owner',
      roles: ['owner'],
      companyId: COMPANY_UUID,
      permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write'],
      departmentIds: [],
    } as any);

    const res = await request(app)
      .post('/admin/users/u-erase/erase-personal-data')
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'GDPR erasure' });
    expect(res.status).toBe(200);
    expect(queries.map(q => q.match(/FROM "(\w+)"/)?.[1])).toEqual(['Company', 'Department', 'Team', 'UserAccount']);
    expect(deleteCodeArgs?.where?.OR).toEqual([
      { id: { in: ['access:invite:u-erase', 'access:recovery:u-erase'] } },
      { email: { in: ['pre-lock@example.test', 'post-lock@example.test'] } },
    ]);
  });

  it('AY2-12: contact.save syncs contacts into linked market.relations preserving primary flag and updatedAt', () => {
    const ctx = baseCtx();
    let state = createMistState(ctx, 'empty');
    const run = (cmd: any) => {
      const res = applyMistCommand(state, cmd, ctx);
      state = res.state;
      return res.result;
    };
    state.customers.push({ id: 'c-sync', code: 'C-SYNC', name: 'Sync Buyer', country: 'US', currency: 'USD', ownerId: 'u-owner', owner: 'Owner', since: '2026-01-01' } as any);
    state.market.relations.push({
      id: 'rel-sync',
      code: 'REL-1',
      name: 'Sync Buyer',
      category: 'Customer',
      customerId: 'c-sync',
      status: 'active',
      contacts: [],
      updatedAt: '2026-10-01T00:00:00.000Z',
    } as any);

    // First contact gets primary: true in relation
    const c1 = run({
      type: 'contact.save',
      payload: { customerId: 'c-sync', name: 'Alice', role: 'Buyer', email: 'alice@example.test', phone: '1001' },
    }).id as string;
    expect(state.market.relations[0].contacts).toEqual([{ id: c1, name: 'Alice', role: 'Buyer', email: 'alice@example.test', phone: '1001', primary: true }]);
    expect(state.market.relations[0].updatedAt).toBe(NOW);

    // Second contact gets primary: false
    const c2 = run({
      type: 'contact.save',
      payload: { customerId: 'c-sync', name: 'Bob', role: 'QA', email: 'bob@example.test', phone: '1002' },
    }).id as string;
    expect(state.market.relations[0].contacts.find(x => x.id === c2)?.primary).toBe(false);

    // Updating first contact preserves primary: true
    run({
      type: 'contact.save',
      payload: { id: c1, customerId: 'c-sync', name: 'Alice Updated', role: 'VP Buyer', email: 'alice2@example.test', phone: '1009' },
    });
    expect(state.market.relations[0].contacts.find(x => x.id === c1)).toEqual({
      id: c1,
      name: 'Alice Updated',
      role: 'VP Buyer',
      email: 'alice2@example.test',
      phone: '1009',
      primary: true,
    });
  });

  it('AY2-13: enforces per-user and global capacity caps on NEW calendar events and personal tasks while allowing edits', () => {
    const ctx = baseCtx();
    const state = createMistState(ctx, 'empty');

    // Fill per-user personal calendar to MAX_PERSONAL_CALENDAR_PER_USER
    for (let i = 0; i < MAX_PERSONAL_CALENDAR_PER_USER; i++) {
      state.calendar.push({ id: `cal-u-${i}`, title: `E-${i}`, date: '2026-10-20', time: '09:00', note: '', ownerId: 'u-owner', owner: 'Owner' });
    }
    expect(() => applyMistCommand(state, {
      type: 'calendar.save',
      payload: { title: 'Over cap', date: '2026-10-21', time: '10:00', note: '', personal: true },
    }, ctx)).toThrow(/个人日程已达上限/);
    // Editing existing personal calendar entry still succeeds at cap
    const editedCal = applyMistCommand(state, {
      type: 'calendar.save',
      payload: { id: 'cal-u-0', title: 'Updated E-0', date: '2026-10-21', time: '10:00', note: '', personal: true },
    }, ctx);
    expect(editedCal.result.id).toBe('cal-u-0');

    // Fill global calendar to MAX_CALENDAR_EVENTS
    while (state.calendar.length < MAX_CALENDAR_EVENTS) {
      state.calendar.push({ id: `cal-g-${state.calendar.length}`, title: 'Shared', date: '2026-10-20', time: '11:00', note: '' });
    }
    expect(() => applyMistCommand(state, {
      type: 'calendar.save',
      payload: { title: 'Over global cap', date: '2026-10-21', time: '10:00', note: '', personal: false },
    }, ctx)).toThrow(/日程总数已达上限/);

    // Fill per-user personal tasks to MAX_PERSONAL_TASKS_PER_USER
    for (let i = 0; i < MAX_PERSONAL_TASKS_PER_USER; i++) {
      state.tasks.push({ id: `task-u-${i}`, title: `T-${i}`, due: '2026-10-20', done: false, kind: 'personal', target: { view: 'cockpit' }, assigneeIds: ['u-owner'] });
    }
    expect(() => applyMistCommand(state, {
      type: 'task.save',
      payload: { title: 'Over task cap', due: '2026-10-21' },
    }, ctx)).toThrow(/个人待办已达上限/);
    // Editing existing personal task still succeeds at cap
    const editedTask = applyMistCommand(state, {
      type: 'task.save',
      payload: { id: 'task-u-0', title: 'Updated T-0', due: '2026-10-22' },
    }, ctx);
    expect(editedTask.result.id).toBe('task-u-0');

    // Fill global personal tasks to MAX_PERSONAL_TASKS_GLOBAL
    while (state.tasks.filter(t => t.kind === 'personal').length < MAX_PERSONAL_TASKS_GLOBAL) {
      state.tasks.push({ id: `task-g-${state.tasks.length}`, title: 'Other', due: '2026-10-20', done: false, kind: 'personal', target: { view: 'cockpit' }, assigneeIds: ['u-fabric'] });
    }
    expect(() => applyMistCommand(state, {
      type: 'task.save',
      payload: { title: 'Over global task cap', due: '2026-10-21', assigneeId: 'u-garment' },
    }, ctx)).toThrow(/个人待办总数已达上限/);
  });
});
