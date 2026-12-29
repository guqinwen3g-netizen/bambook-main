import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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
} from '../shared/mistWorkspace';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyOrderCostCommand } from '../shared/mistOrderCost';
import { applyCrmCommand } from '../shared/mistCrm';
import { applyAgentProposalCommand } from '../shared/mistAgentProposals';
import { applyRfqCommand } from '../shared/mistSourcing';
import { applyOrderGovernanceCommand, orderCancelBlockers } from '../shared/mistOrderGovernance';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { isProcurementPriceCommand, projectState } from './access';
import { restrictedSensitiveFiles } from './filePrivacy';
import { buildDailyBriefFacts } from './dailyBrief';
import { CodexSubscriptionService } from '../ai/codexSubscription';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

const NOW = '2026-10-20T08:00:00Z';
const COMPANY_ID = '44444444-4444-4444-8444-444444444444';

function makeActor(id: string, permissions: string[], extra: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    roles: ['member'],
    permissions: permissions as any,
    authorizationLoaded: true,
    companyId: COMPANY_ID,
    ...extra,
  };
}

function makeCtx(actorId = 'u-1', actorName = 'User One', extra: Partial<MistContext> = {}): MistContext {
  let n = 0;
  return {
    id: () => `ba2-${++n}`,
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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave BA2 Backend & Ops 0-DDL Deep Hardening (+ BA1-01 BE)', () => {
  it('BA2-01: POST /admin/users reactivation locks Department -> Team -> UserAccount before updating governance pointers', async () => {
    const lockOrder: string[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM "Team"')) lockOrder.push('Team');
        else if (sql.includes('FROM "Department"')) lockOrder.push('Department');
        else if (sql.includes('FROM "UserAccount"')) lockOrder.push('UserAccount');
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
    expect(lockOrder).toEqual(['Department', 'Team', 'UserAccount']);
  });

  it('BA2-02, BA2-03 & BA2-04: cost.expense.payable blocks pending-cancel orders & erpReadKeys blocks stale rebases across expense/claim/qc-concession/dev-move/followUp-void', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mist-ba2-rebase-'));
    try {
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      const allPerms = [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)];
      const owner = makeActor('u-owner', allPerms, { roles: ['owner'] });
      auth.users.set('u-owner', { active: true, permissions: allPerms as any });
      db.companyMembers.push({ companyId: COMPANY_ID, userId: 'u-owner', status: 'active' });
      const repo = new MistRepository(
        db,
        { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
        new MistPrivateFiles(dir),
        auth.authorize,
        () => new Date(NOW),
      );
      const wsId = randomUUID();
      const state = createMistState(makeCtx('u-owner', 'Owner'), 'demo');
      db.workspaces.set(wsId, {
        id: wsId,
        slug: `company@${COMPANY_ID}`,
        name: 'BA2 Rebase Co',
        ownerId: 'u-owner',
        companyId: COMPANY_ID,
        revision: 5,
        state,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });
      const ws = { id: wsId };
      const stored = db.workspaces.get(ws.id)!;
      const ord = state.orders[0];
      const sup = state.market.suppliers[0];

      // 1. Direct BA2-02 domain guard: pending-cancel order blocks cost.expense.payable
      const pendingOrd = {
        ...ord,
        id: 'ord-pending-cancel',
        code: 'SO-PEND-1',
        governance: {
          ...(ord.governance || { status: 'approved', contract: { kind: 'external' } }),
          status: 'approved',
          cancellation: { id: 'cn-1', status: 'pending', reason: '客户暂缓', requesterId: 'u-1', requesterName: 'U1', requestedAt: NOW, reviewerIds: ['u-2'] },
        },
      } as any;
      state.orders.push(pendingOrd);
      state.orderCosts = {
        expenses: [{
          id: 'exp-pending-1',
          code: 'FY-2026-9901',
          category: 'freight',
          vendor: '货代A',
          ref: 'INV-EXP-1',
          date: '2026-10-18',
          currency: 'CNY',
          amount: 500,
          note: '',
          scope: 'orders',
          basis: 'equal',
          shares: [{ orderId: pendingOrd.id, orderCode: pendingOrd.code, basisValue: 1, amount: 500 }],
          createdAt: NOW,
          createdBy: '财务',
        }],
      };
      expect(() => applyOrderCostCommand(state, {
        type: 'cost.expense.payable',
        payload: { id: 'exp-pending-1', supplierId: sup.id, invoiceNo: 'AP-EXP-1', due: '2026-10-30', taxAmount: 0 },
      }, makeCtx())).toThrow(/取消审批中/);

      // 2. BA2-02 erpReadKeys: concurrent order mutation blocks stale cost.expense.payable (409)
      stored.revision = 5;
      const setRevChange = (rev: number, changeKeys: string[][]) => {
        db.receipts.set(`${ws.id}:mist-revision:${rev}`, {
          id: `rev-marker-${rev}`,
          workspaceId: ws.id,
          requestId: `mist-revision:${rev}`,
          actorId: 'u-owner',
          inputHash: `m${rev}`,
          expectedRevision: rev - 1,
          result: { revision: rev, changeKeys },
        });
      };
      setRevChange(5, [['k:orders', 'i:' + pendingOrd.id]]);
      await expect(repo.execute(owner, ws.id, {
        requestId: 'ba2-02-stale-expense-payable',
        expectedRevision: 4,
        command: {
          type: 'cost.expense.payable',
          payload: { id: 'exp-pending-1', supplierId: sup.id, invoiceNo: 'AP-EXP-2', due: '2026-10-30', taxAmount: 0 },
        } as any,
      })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // 3. BA2-03 erpReadKeys: platform.claim.execute conflicts when warehouses change concurrently
      state.platform = state.platform || ({} as any);
      state.platform.claims = [{
        id: 'clm-ba2',
        code: 'CLM-2026-9901',
        orderId: ord.id,
        customerId: ord.customerId,
        customerName: ord.customer,
        currency: ord.currency,
        state: 'Approved',
        dispositions: [{ id: 'disp-ba2', kind: 'returnGoods', status: 'approved', amount: 100 }],
      } as any];
      setRevChange(5, [['k:fulfillment', 'k:warehouses', 'i:wh-1']]);
      await expect(repo.execute(owner, ws.id, {
        requestId: 'ba2-03-stale-claim-exec',
        expectedRevision: 4,
        command: { type: 'platform.claim.execute', payload: { id: 'disp-ba2' } } as any,
      })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // 4. BA2-03 erpReadKeys: fulfillment.qc.concession.decide conflicts when qcReports or productionFacts change concurrently
      const line = state.orderLines.find(l => l.orderId === ord.id)!;
      const prod = state.productions[0];
      state.fulfillment.qcTasks.push({
        id: 'qct-ba2',
        code: 'QC-BA2',
        kind: 'production',
        state: 'blocked',
        source: { kind: 'orderLine', orderId: ord.id, lineId: line.id, productionId: prod?.id || 'prod-ba2' },
        reportIds: [],
        dispositions: [{ id: 'qcd-ba2', kind: 'concession', status: 'pending', reportId: 'qcr-1', requesterId: 'u-other', reviewerIds: ['u-owner'], scope: '轻微色差' }],
      } as any);
      setRevChange(5, [['k:fulfillment', 'k:qcReports', 'i:qcr-new']]);
      await expect(repo.execute(owner, ws.id, {
        requestId: 'ba2-03-stale-concession',
        expectedRevision: 4,
        command: { type: 'fulfillment.qc.concession.decide', payload: { id: 'qcd-ba2', decision: 'approved', note: '同意' } } as any,
      })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // 5. BA2-04 erpReadKeys: development.move conflicts when currentVersion changes concurrently
      const dev = state.devs[0];
      if (dev?.currentVersionId) {
        setRevChange(5, [['k:versions', 'i:' + dev.currentVersionId]]);
        await expect(repo.execute(owner, ws.id, {
          requestId: 'ba2-04-stale-dev-move',
          expectedRevision: 4,
          command: { type: 'development.move', payload: { devId: dev.id, stage: 'confirmed' } } as any,
        })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
      }

      // 6. BA2-04 erpReadKeys: crm.followUp.void conflicts when linked invoice changes concurrently
      const inv = state.invoices[0];
      state.crm = state.crm || { followUps: [], opportunities: [] };
      state.crm.followUps.push({
        id: 'fu-ba2',
        customerId: ord.customerId,
        at: NOW,
        channel: 'phone',
        summary: '催收一次',
        actor: 'U1',
        collection: true,
        link: { kind: 'invoice', id: inv.id },
      } as any);
      setRevChange(5, [['k:invoices', 'i:' + inv.id]]);
      await expect(repo.execute(owner, ws.id, {
        requestId: 'ba2-04-stale-followup-void',
        expectedRevision: 4,
        command: { type: 'crm.followUp.void', payload: { id: 'fu-ba2', reason: '误录' } } as any,
      })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('BA2-05: filePrivacy denies supplier settlement & deduction files to agent actors even with procurement/finance scopes', () => {
    const state = createMistState(makeCtx(), 'demo');
    state.files.push(
      { id: 'f-settle-doc', name: '供应商结算单.pdf', mimeType: 'application/pdf', size: 1200, uploadedAt: NOW, uploadedBy: '财务' } as any,
      { id: 'f-deduct-doc', name: '质量扣款协议.pdf', mimeType: 'application/pdf', size: 1100, uploadedAt: NOW, uploadedBy: '财务' } as any,
    );
    state.payables = state.payables || { bills: [], settlements: [], requests: [], plans: [] } as any;
    state.payables.settlements.push({
      id: 'st-ba2',
      code: 'JS-2026-9901',
      purchaseId: 'po-1',
      supplierId: state.market.suppliers[0].id,
      supplier: state.market.suppliers[0].name,
      currency: 'CNY',
      fileIds: ['f-settle-doc'],
      confirmation: { at: NOW, by: '采购', deductionFileIds: ['f-deduct-doc'] },
    } as any);

    const scopes = ['procurement:write', 'invoices:write', 'vouchers:read', 'invoices:reconcile', 'reports:admin', 'sensitive:tax_base'];
    const humanActor = makeActor('u-human', scopes);
    const agentActor = makeActor('u-human', scopes, { actorKind: 'agent' } as any);

    const humanDenied = restrictedSensitiveFiles(state, humanActor, 'u-human');
    const agentDenied = restrictedSensitiveFiles(state, agentActor, 'u-human');
    expect(humanDenied.has('f-settle-doc')).toBe(false);
    expect(humanDenied.has('f-deduct-doc')).toBe(false);
    expect(agentDenied.has('f-settle-doc')).toBe(true);
    expect(agentDenied.has('f-deduct-doc')).toBe(true);
  });

  it('BA2-06 & BA2-10: masks quarantine recovery amounts/reasons, procurement/pricing notices, and tightens dailyBrief receipt amount scope', () => {
    expect(isProcurementPriceCommand('fulfillment.inventory.quarantine.recovery')).toBe(true);
    expect(isProcurementPriceCommand('fulfillment.inventory.quarantine.recovery.revoke')).toBe(true);
    expect(isProcurementPriceCommand('fulfillment.inventory.quarantine.noRecovery')).toBe(true);

    const state = createMistState(makeCtx(), 'demo');
    state.fulfillment.stockMovements.push({
      id: 'mv-q-ba2',
      stockId: state.fulfillment.stock[0]?.id || 'st-1',
      kind: 'reject',
      quantity: 10,
      location: '隔离区',
      person: '仓管',
      note: '退料采购单价 88.50 CNY，供应商扣款金额 885.00 CNY',
      at: NOW,
      actor: '仓管',
      quarantineDisposition: {
        decision: 'supplierReturn',
        taskId: 'qt-1',
        reportId: 'qr-1',
        movementId: 'mv-q-ba2',
        evidence: '合同金额 8850.00 CNY 退回',
        actor: '质量',
        at: NOW,
        recoveryDecision: { id: 'rd-1', actorId: 'u-1', actor: '采购', at: NOW, amount: 885, currency: 'CNY', reason: '按采购单价 88.50 CNY 追偿' },
        recoveryHistory: [{ id: 'rd-0', actorId: 'u-1', actor: '采购', at: NOW, amount: 700, currency: 'CNY', reason: '原采购单价 70.00 CNY', revokedAt: NOW, revokedBy: '采购', revokeReason: '采购单价 88.50 CNY 重算' }],
        noRecoveryDecision: { actorId: 'u-1', actor: '采购', at: NOW, evidence: '工厂报价 88.50 CNY 协商免追' },
      },
    } as any);
    state.notifications.push(
      { id: 'n-fab', title: '面料寻源结果', detail: '供应商报价 42.50 CNY/米', target: { view: 'fabric-sourcing', id: 'f-1' }, recipientIds: ['u-wh'], at: NOW, read: false, category: 'general' } as any,
      { id: 'n-prod', title: '档案价格更新', detail: '进货单价 99.00 CNY/件', target: { view: 'products', id: 'p-1' }, recipientIds: ['u-wh'], at: NOW, read: false, category: 'general' } as any,
      { id: 'n-pricing', title: '核价测算完成', detail: '单位成本 12.30 USD，毛利率 28%', target: { view: 'pricing', id: 'pr-1' }, recipientIds: ['u-wh', 'u-pr'], at: NOW, read: false, category: 'general' } as any,
    );

    const warehouseActor = makeActor('u-wh', ['inventory:read', 'qc:read', 'development:read', 'products:read', 'quotations:read']);
    const projected = projectState(state, warehouseActor, () => createMistState(makeCtx(), 'empty'), 'u-owner');
    const mv = projected.state.fulfillment.stockMovements.find(m => m.id === 'mv-q-ba2')!;
    expect(mv.note).not.toContain('88.50');
    expect(mv.quarantineDisposition?.recoveryDecision?.amount).toBe(0);
    expect(mv.quarantineDisposition?.recoveryDecision?.amountMasked).toBe(true);
    expect(mv.quarantineDisposition?.recoveryDecision?.reason).not.toContain('88.50');
    expect(mv.quarantineDisposition?.recoveryHistory?.[0]?.amount).toBe(0);
    expect(mv.quarantineDisposition?.recoveryHistory?.[0]?.amountMasked).toBe(true);
    expect(mv.quarantineDisposition?.recoveryHistory?.[0]?.revokeReason).not.toContain('88.50');
    expect(mv.quarantineDisposition?.noRecoveryDecision?.evidence).not.toContain('88.50');

    const fabNotice = projected.state.notifications.find(n => n.id === 'n-fab')!;
    expect(fabNotice).toBeTruthy();
    expect(fabNotice.detail).not.toContain('42.50');
    const prodNotice = projected.state.notifications.find(n => n.id === 'n-prod')!;
    expect(prodNotice).toBeTruthy();
    expect(prodNotice.detail).not.toContain('99.00');
    // Without pricing:read, pricing-targeted notice is hidden completely; with pricing:read (no sensitive:profit), profit margin is masked
    expect(projected.state.notifications.find(n => n.id === 'n-pricing')).toBeUndefined();
    const pricingReader = makeActor('u-pr', ['pricing:read', 'quotations:read']);
    const projectedPricing = projectState(state, pricingReader, () => createMistState(makeCtx(), 'empty'), 'u-owner');
    const pricingNotice = projectedPricing.state.notifications.find(n => n.id === 'n-pricing')!;
    expect(pricingNotice).toBeTruthy();
    expect(pricingNotice.detail).not.toContain('28%');

    // BA2-10 dailyBrief: finance:read alone must NOT reveal unmatched receipt amount
    state.receipts.unshift({ id: 'rc-ba2', code: 'SK-BA2', payer: 'Demo Buyer', currency: 'USD', amount: 12345, remaining: 12345, date: '2026-10-19' } as any);
    const wsSnap = { id: 'ws-ba2', name: 'Demo', revision: 1, state, access: { role: 'member', hidden: [] } } as any;
    const financeOnlyActor = makeActor('u-fin-only', ['ai:chat', 'finance:read']);
    const factsFinOnly = buildDailyBriefFacts(wsSnap, financeOnlyActor, '2026-10-20', 'zh-CN');
    const unmatchedFinOnly = factsFinOnly.facts.find(f => f.category === 'unmatched_receipts');
    expect(unmatchedFinOnly?.detail || '').not.toContain('12345');

    const fullVoucherActor = makeActor('u-voucher', ['ai:chat', 'invoices:read', 'vouchers:read']);
    const factsFull = buildDailyBriefFacts(wsSnap, fullVoucherActor, '2026-10-20', 'zh-CN');
    const unmatchedFull = factsFull.facts.find(f => f.category === 'unmatched_receipts');
    expect(unmatchedFull?.detail || '').toContain('12345 USD');
  });

  it('BA2-07: orderCancelBlockers and voidOrder block orders with active internalDeliveries so internal orders cannot deadlock in pending cancel', () => {
    const state = createMistState(makeCtx(), 'demo');
    const ord = {
      ...state.orders[0],
      id: 'ord-int-ba2',
      code: 'SO-INT-BA2',
      ownerId: 'u-1',
      governance: { status: 'draft', contract: { kind: 'internal' } },
    } as any;
    state.orders.push(ord);
    state.internalDeliveries = [{
      id: 'id-ba2-1',
      orderId: ord.id,
      lineId: 'line-int-1',
      productionId: 'prod-int-1',
      quantity: 10,
      reserved: 10,
      deliveredAt: NOW,
      actor: 'U1',
    } as any];

    const blockers = orderCancelBlockers(state, ord);
    expect(blockers.some(b => b.includes('内部交付'))).toBe(true);

    expect(() => applyOrderGovernanceCommand(state, {
      type: 'order.governance.void',
      payload: { orderId: ord.id, reason: '测试作废' },
    }, makeCtx('u-1', 'User One'))).toThrow(/内部交付/);
  });

  it('BA2-08: crm.followUp.void blocks voiding the sole collection record backing an active badDebt writeoff', () => {
    const state = createMistState(makeCtx(), 'demo');
    const inv = state.invoices[0];
    state.allocations = state.allocations.filter(a => a.invoiceId !== inv.id);
    inv.writeoffs = [{
      id: 'wo-bd-1',
      kind: 'badDebt',
      amount: 100,
      currency: inv.currency,
      reason: '长期逾期坏账',
      at: NOW,
      actor: '财务',
    }];
    state.crm = {
      followUps: [{
        id: 'fu-sole',
        customerId: state.customers[0].id,
        at: NOW,
        channel: 'phone',
        summary: '唯一催收记录',
        actor: '业务员',
        collection: true,
        link: { kind: 'invoice', id: inv.id },
      } as any],
      opportunities: [],
    };

    expect(() => applyCrmCommand(state, {
      type: 'crm.followUp.void',
      payload: { id: 'fu-sole', reason: '误操作作废' },
    }, makeCtx())).toThrow(/唯一依据/);

    // Adding a second active collection follow-up allows voiding the first
    state.crm.followUps.push({
      id: 'fu-second',
      customerId: state.customers[0].id,
      at: NOW,
      channel: 'email',
      summary: '第二次书面催收',
      actor: '业务员',
      collection: true,
      link: { kind: 'invoice', id: inv.id },
    } as any);
    const voided = applyCrmCommand(state, {
      type: 'crm.followUp.void',
      payload: { id: 'fu-sole', reason: '已有新催收替代' },
    }, makeCtx());
    expect(voided.id).toBe('fu-sole');
  });

  it('BA2-11: bounds settled agentProposals, orderCosts.expenses (20000), rfqs (5000), and single RFQ quotes (200)', () => {
    const state = createMistState(makeCtx(), 'demo');
    // 1. Settled agentProposals trimmed to latest 1000 while keeping pending untouched
    state.agentProposals = [
      ...Array.from({ length: 1005 }, (_, i) => ({
        id: `settled-${i}`,
        ownerId: 'u-1',
        owner: 'User One',
        command: { type: 'task.complete', payload: { id: 't-1' } },
        risk: 'low' as const,
        summary: ['历史'],
        createdAt: `2026-10-${String(1 + (i % 20)).padStart(2, '0')}T00:00:00Z`,
        decidedAt: `2026-10-20T${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`,
        state: 'rejected' as const,
      })),
      {
        id: 'pending-keep',
        ownerId: 'u-1',
        owner: 'User One',
        command: { type: 'task.complete', payload: { id: 't-1' } },
        risk: 'low' as const,
        summary: ['待处理'],
        createdAt: NOW,
        state: 'pending' as const,
      },
    ];
    applyAgentProposalCommand(state, {
      type: 'agent.proposal.create',
      payload: { command: { type: 'task.complete', payload: { id: 't-2' } }, summary: ['新提议'] },
    }, makeCtx('u-1', 'User One', { viaAgent: true }));
    expect(state.agentProposals!.filter(p => p.state !== 'pending').length).toBe(1000);
    expect(state.agentProposals!.some(p => p.id === 'pending-keep')).toBe(true);

    // 2. cost.expense.register cap at 20000
    state.orderCosts = { expenses: new Array(20000).fill(null).map((_, i) => ({ id: `e-${i}`, code: `FY-2026-${i}` } as any)) };
    expect(() => applyOrderCostCommand(state, {
      type: 'cost.expense.register',
      payload: {
        category: 'freight',
        basis: 'equal',
        scope: 'orders',
        orderIds: [state.orders[0].id],
        date: '2026-10-18',
        currency: 'CNY',
        amount: 100,
        vendor: '货代',
        ref: 'R1',
      } as any,
    }, makeCtx())).toThrow(/上限/);

    // 3. rfq.save cap at 5000 & rfq.quote cap at 200
    state.rfqs = new Array(5000).fill(null).map((_, i) => ({ id: `rfq-${i}`, code: `RFQ-${i}`, state: 'open', quotes: [] } as any));
    expect(() => applyRfqCommand(state, {
      type: 'rfq.save',
      payload: { input: {} as any },
    }, makeCtx())).toThrow(/上限/);

    const rfqOrder = state.orders[0];
    const rfqLine = state.orderLines.find(l => l.orderId === rfqOrder.id)!;
    const activeRfq = {
      id: 'rfq-cap-1',
      code: 'RFQ-CAP-1',
      orderId: rfqOrder.id,
      lineId: rfqLine.id,
      kind: 'finished',
      domain: 'garment',
      description: 'desc',
      quantity: 10,
      unit: '件',
      currency: 'CNY',
      due: '2026-12-01',
      destination: '上海',
      deadline: '2026-11-01',
      supplierIds: [state.market.suppliers[0].id, state.market.suppliers[1]?.id || state.market.suppliers[0].id],
      quotes: new Array(200).fill(null).map((_, i) => ({ id: `q-${i}` } as any)),
      note: '',
      state: 'open',
      createdAt: NOW,
      actor: 'U1',
    } as any;
    state.rfqs = [activeRfq];
    expect(() => applyRfqCommand(state, {
      type: 'rfq.quote',
      payload: { id: 'rfq-cap-1', supplierId: state.market.suppliers[0].id, declined: true, declineReason: '忙' },
    }, makeCtx())).toThrow(/上限/);
  });

  it('BA2-09 & BA2-12: proxy python test suite passes, Codex SSE rejects keep-alive-only stalls, and clean-drill-residue uses secure mkdtemp 0o700 + 0o600', async () => {
    // 1. Run Python proxy security test suite (verifies BA2-09 & fixed _StrictHttpsRedirectHandler default)
    const repoRoot = path.resolve(process.cwd(), '..');
    const proxyTestOut = execFileSync('python3', [path.join(repoRoot, 'scripts/deploy/test_bambook_dev_proxy.py')], { encoding: 'utf8' });
    expect(proxyTestOut).toBeDefined();

    // 2. BA2-12 part 2: clean-drill-residue.mjs uses mkdtempSync + 0o700 + wx/0o600 (no predictable /tmp write)
    const cleanScript = fs.readFileSync(path.join(repoRoot, 'scripts/clean-drill-residue.mjs'), 'utf8');
    expect(cleanScript).toContain('fs.mkdtempSync');
    expect(cleanScript).toContain('0o700');
    expect(cleanScript).toContain("flag: 'wx', mode: 0o600");
    expect(cleanScript).not.toContain('`/tmp/bambook-drill-residue-backup-');

    // 3. BA2-12 part 1: CodexSubscriptionService.readStream does NOT renew idle timeout on comment-only SSE keep-alive chunks
    vi.useFakeTimers();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-ba2-12-'));
    try {
      const service = new CodexSubscriptionService({ dir, enabled: true });
      const encoder = new TextEncoder();
      let pulls = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls++;
          return new Promise<void>(resolve => {
            setTimeout(() => {
              try {
                controller.enqueue(encoder.encode(': keep-alive\n\n'));
              } catch { /* cancelled */ }
              resolve();
            }, 10_000);
          });
        },
      });
      const res = new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      const controller = new AbortController();
      const promise = (service as any).readStream(res, { signal: controller.signal, system: '', messages: [] });
      const caught = promise.catch((err: unknown) => err);
      await vi.advanceTimersByTimeAsync(35_000);
      const err = await caught;
      expect(err).toMatchObject({ code: 'AI_SUBSCRIPTION_TIMEOUT', status: 504 });
      expect(pulls).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('BA1-01 BE: market.product.save without suppliers:read preserves existing supplierId/supplierCode and rejects forged supplier overwrite', () => {
    const state = createMistState(makeCtx(), 'demo');
    const prod = state.market.products[0];
    const origSupId = state.market.suppliers[0].id;
    prod.supplierId = origSupId;
    prod.supplierCode = 'SUP-LOCKED-01';
    const limitedCtx = makeCtx('u-1', 'User One', {
      can: (perm: string) => ['products:read', 'products:write', 'sensitive:cost'].includes(perm),
    });
    applyMarketCommand(state, {
      type: 'market.product.save',
      payload: {
        id: prod.id,
        input: {
          sku: prod.sku,
          name: '保留原供应商测试',
          category: prod.category,
          season: prod.season,
          supplierId: '',
          supplierCode: '',
          composition: prod.composition,
          specification: prod.specification,
          color: prod.color,
          unit: prod.unit,
          cost: prod.cost,
          refPrice: prod.refPrice,
          currency: prod.currency,
          note: '',
          sourceDevId: prod.sourceDevId,
          sourceVersionId: prod.sourceVersionId,
        },
      },
    }, limitedCtx);
    const saved = state.market.products.find(p => p.id === prod.id)!;
    expect(saved.name).toBe('保留原供应商测试');
    expect(saved.supplierId).toBe(origSupId);
    expect(saved.supplierCode).toBe('SUP-LOCKED-01');

    expect(() => applyMarketCommand(state, {
      type: 'market.product.save',
      payload: {
        id: prod.id,
        input: {
          sku: prod.sku,
          name: prod.name,
          category: prod.category,
          season: prod.season,
          supplierId: 'sup-other',
          supplierCode: 'FORGED',
          composition: prod.composition,
          specification: prod.specification,
          color: prod.color,
          unit: prod.unit,
          cost: prod.cost,
          refPrice: prod.refPrice,
          currency: prod.currency,
          note: '',
          sourceDevId: prod.sourceDevId,
          sourceVersionId: prod.sourceVersionId,
        },
      },
    }, limitedCtx)).toThrow(/供应商查看权限/);
  });
});
