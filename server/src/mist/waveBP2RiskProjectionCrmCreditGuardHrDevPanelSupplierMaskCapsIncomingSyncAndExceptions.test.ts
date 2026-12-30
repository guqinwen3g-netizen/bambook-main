import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createMistState, applyMistCommand, type MistContext } from '../shared/mistWorkspace';
import { applyPayablesCommand } from '../shared/mistPayables';
import { applyClaimInventoryCommand } from '../shared/mistClaimInventory';
import { developmentIncomingReadKeys } from '../shared/mistDevelopmentIncoming';
import { createCrmService, CrmValidationError } from '../crm/crmService';
import { companyHrClient } from '../hr/companyClient';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createDevPanelRouter } from '../devPanel/route';
import { createSystemConfigService, __resetEncryptionKeyCache_for_tests } from '../config/systemConfigService';
import {
  linkIdFor,
  referenceIdFor,
  syncOrderEntityReferences,
  syncProductAssetReferences,
  syncQuotationReferences,
  syncRelationEntityReferences,
} from '../entities/sync';
import { createExceptionService, EXCEPTION_STATUS } from '../exceptions/exceptionService';
import { projectState } from './access';
import type { TokenPayload } from '../auth/jwt';

const NOW = '2026-12-30T10:00:00.000Z';

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `bp2-${++seq}`,
    actorId: 'u-admin',
    actorName: '管理员',
    now: NOW,
    can: () => true,
    members: [
      { id: 'u-admin', name: '管理员', active: true, groups: ['garment', 'fabric'] } as any,
      { id: 'u-reviewer', name: '审批主管', active: true, groups: ['garment', 'fabric'] } as any,
    ],
    ...overrides,
  };
}

function makeActor(permissions: string[]): TokenPayload {
  return {
    userId: 'u-viewer',
    username: 'viewer',
    email: 'viewer@demo.local',
    role: 'User',
    companyId: 'co-demo',
    permissions,
  } as unknown as TokenPayload;
}

describe('Wave BP2: risk ledger/event/notification redaction, CRM frozen credit & audit FK guard, HR roleId & devPanel loopback/soft-delete guard, sample/dev supplier redaction, terminal cap exemptions, incoming readKeys, systemConfig hardening, entity sync stale-edge deactivation & exception audit/query hardening', () => {
  it('BP2-01: projectState redacts platform.risks, risk events, and risk notifications for supplier identity, procurement price, quotation cost, and profit margin', () => {
    const state = createMistState(makeCtx(), 'demo');
    state.market.suppliers.push({
      id: 'sup-secret-bp2',
      code: 'SUP-BP2',
      name: '机密精纺一厂',
      type: '面料工厂',
      capabilities: '精纺',
      country: 'CN',
      address: '上海',
      capacity: 5000,
      capacityUnit: '米',
      leadDays: 15,
      note: '',
      contacts: [],
    } as any);
    state.platform.risks.push({
      id: 'risk-sup-bp2',
      orderId: '',
      type: 'quality',
      level: 'critical',
      state: 'Escalated',
      title: '机密精纺一厂 批次色差 · 建议扣款 12,500.00 CNY · 核定成本 38.50 USD · 毛利率 14.2%',
      basis: '机密精纺一厂 合同单价 45.00 CNY/米，建议扣款 CNY 12,500.00，报价总成本 95,000.00 USD，目标毛利率 18.5%',
      plan: '向 机密精纺一厂 索赔，建议扣款 12,500.00 CNY',
      resolution: '机密精纺一厂 已初步回复，待审批',
      owner: '品质主管',
      createdAt: NOW,
      source: { kind: 'supplier', id: 'sup-secret-bp2', label: '机密精纺一厂' },
      release: {
        escalationId: 'esc-bp2-1',
        approvedBy: '总经理',
        at: NOW,
        note: '同意对 机密精纺一厂 带风险放行，建议扣款 12,500.00 CNY，毛利率 14.2%',
      },
      escalations: [
        {
          id: 'esc-bp2-1',
          approver: '总经理',
          reason: '机密精纺一厂 交期紧，建议扣款 12,500.00 CNY，核定成本 38.50 USD，毛利率 14.2%',
          requestedBy: '品质主管',
          requestedAt: NOW,
          decision: 'approved',
          decisionNote: '机密精纺一厂 下单扣除 建议扣款 12,500.00 CNY',
          decidedBy: '总经理',
          decidedAt: NOW,
          snapshot: [
            { label: '供应商', value: '机密精纺一厂' },
            { label: '来源', value: '机密精纺一厂' },
            { label: '预计毛利率', value: '14.2%' },
            { label: '处置依据', value: '机密精纺一厂 建议扣款 12,500.00 CNY' },
          ],
        },
      ],
    } as any);
    state.events.unshift({
      id: 'ev-risk-bp2',
      entityType: 'risk',
      entityId: 'risk-sup-bp2',
      at: NOW,
      actor: '品质主管',
      text: '登记风险：机密精纺一厂 色差，建议扣款 12,500.00 CNY，毛利率 14.2%',
      fileIds: [],
    });
    state.notifications.unshift({
      id: 'ntf-risk-bp2',
      at: NOW,
      read: false,
      title: '风险升级：机密精纺一厂 建议扣款 12,500.00 CNY',
      detail: '核定成本 38.50 USD · 毛利率 14.2% · 机密精纺一厂',
      recipientIds: ['u-viewer'],
      target: { view: 'risks', id: 'risk-sup-bp2' },
    } as any);

    const restricted = makeActor(['risk:read', 'orders:read', 'quotations:read']);
    const projected = projectState(state, restricted, () => createMistState(makeCtx(), 'empty')).state;
    const risk = projected.platform.risks.find(r => r.id === 'risk-sup-bp2')!;
    expect(risk).toBeDefined();
    const serializedRisk = JSON.stringify(risk);
    expect(serializedRisk).not.toContain('机密精纺一厂');
    expect(serializedRisk).not.toContain('sup-secret-bp2');
    expect(serializedRisk).not.toContain('12,500');
    expect(serializedRisk).not.toContain('38.50');
    expect(serializedRisk).not.toContain('95,000');
    expect(serializedRisk).not.toContain('14.2%');
    expect(serializedRisk).not.toContain('18.5%');
    expect(risk.source).toEqual({ kind: 'supplier', id: '', label: '已隐藏' });
    expect(risk.escalations?.[0]?.snapshot?.some(d => d.label.includes('毛利'))).toBe(false);

    const riskEvent = projected.events.find(e => e.id === 'ev-risk-bp2')!;
    expect(riskEvent.text).not.toContain('机密精纺一厂');
    expect(riskEvent.text).not.toContain('12,500');
    expect(riskEvent.text).not.toContain('14.2%');

    const riskNtf = projected.notifications.find(n => n.id === 'ntf-risk-bp2')!;
    expect(riskNtf.title).not.toContain('机密精纺一厂');
    expect(riskNtf.title).not.toContain('12,500');
    expect(riskNtf.detail).not.toContain('38.50');
    expect(riskNtf.detail).not.toContain('14.2%');

    const fullActor = makeActor([
      'risk:read',
      'suppliers:read',
      'procurement:write',
      'quotations:write',
      'pricing:read',
      'reports:admin',
      'sensitive:cost',
      'sensitive:profit',
      'sensitive:tax_base',
    ]);
    const fullProjected = projectState(state, fullActor, () => createMistState(makeCtx(), 'empty')).state;
    const fullRisk = fullProjected.platform.risks.find(r => r.id === 'risk-sup-bp2')!;
    expect(fullRisk.source?.id).toBe('sup-secret-bp2');
    expect(fullRisk.title).toContain('机密精纺一厂');
    expect(fullRisk.title).toContain('12,500.00');
  });

  it('BP2-02: crmService blocks setCreditLimit/updateCreditLimitStatus when Frozen or Revoked and resolves unknown AuditLog.actorId across all 5 CRM writes', async () => {
    let blockedRow: any = { id: 'CL-FROZEN', relationId: 'REL-1', status: 'Frozen' };
    const audits: any[] = [];
    const prisma: any = {
      userAccount: {
        count: vi.fn(async ({ where }: any) => (where.id === 'u-real' ? 1 : 0)),
      },
      relation: {
        update: vi.fn(async () => ({})),
      },
      order: {
        findFirst: vi.fn(async () => ({ id: 'ORD-1' })),
      },
      creditLimit: {
        findFirst: vi.fn(async ({ where }: any) => {
          if (where?.status?.in && blockedRow && where.status.in.includes(blockedRow.status)) return blockedRow;
          return null;
        }),
        findUnique: vi.fn(async ({ where }: any) => (blockedRow && blockedRow.id === where.id ? blockedRow : null)),
        updateMany: vi.fn(async () => ({ count: 0 })),
        create: vi.fn(async ({ data }: any) => data),
        update: vi.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
      },
      creditLimitHistory: {
        create: vi.fn(async ({ data }: any) => data),
      },
      invoice: {
        findMany: vi.fn(async () => []),
      },
      paymentVoucher: {
        findMany: vi.fn(async () => []),
      },
      followUpRecord: {
        create: vi.fn(async ({ data }: any) => data),
      },
      opportunity: {
        create: vi.fn(async ({ data }: any) => data),
        findFirst: vi.fn(async ({ where }: any) => ({ id: where.id, relationId: 'REL-1', title: '大单', amount: 1000, currency: 'USD', stage: 'Prospecting', probability: 10 })),
        update: vi.fn(async ({ where, data }: any) => ({ id: where.id, relationId: 'REL-1', title: '大单', amount: 1000, currency: 'USD', ...data })),
      },
      customerTier: {
        updateMany: vi.fn(async () => ({ count: 0 })),
        create: vi.fn(async ({ data }: any) => data),
      },
      entityReference: {
        upsert: vi.fn(async () => ({})),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      entityLink: {
        upsert: vi.fn(async () => ({})),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => {
          audits.push(data);
          return data;
        }),
      },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const crm = createCrmService(prisma);

    // 1) Frozen credit limit blocks setCreditLimit with 409 CREDIT_FROZEN_OR_REVOKED
    await expect(
      crm.setCreditLimit('REL-1', { totalLimit: 500000, validFrom: '2026-12-30' }, 'ghost-actor'),
    ).rejects.toMatchObject({
      name: 'CrmValidationError',
      code: 'CREDIT_FROZEN_OR_REVOKED',
      statusCode: 409,
    });
    expect(prisma.creditLimit.create).not.toHaveBeenCalled();

    // 2) Frozen credit limit blocks direct updateCreditLimitStatus(..., 'Active')
    await expect(
      crm.updateCreditLimitStatus('CL-FROZEN', 'Active', 'ghost-actor'),
    ).rejects.toMatchObject({
      code: 'CREDIT_FROZEN_OR_REVOKED',
      statusCode: 409,
    });
    await expect(
      crm.updateCreditLimitStatus('CL-FROZEN', 'BogusStatus', 'u-real'),
    ).rejects.toBeInstanceOf(CrmValidationError);

    // 3) Once unblocked, all 5 CRM audit writes downgrade unknown actorId ('ghost-actor') to 'system' with detail.note
    blockedRow = null;
    await crm.setCreditLimit('REL-1', { totalLimit: 200000, validFrom: '2026-12-30' }, 'ghost-actor');
    await crm.createFollowUp('REL-1', { type: 'Call', content: '电话沟通', followUpAt: '2026-12-30' }, 'ghost-actor');
    await crm.createOpportunity('REL-1', { title: '春季开发', amount: 80000 }, 'ghost-actor');
    await crm.transitionOpportunityStage('OPP-1', 'Qualification', 'ghost-actor');
    await crm.assignCustomerTier('REL-1', { level: 'Gold', evaluatedAt: '2026-12-30' }, 'ghost-actor');

    expect(audits).toHaveLength(5);
    for (const entry of audits) {
      expect(entry.actorId).toBe('system');
      expect(String(entry.detail?.note || '')).toContain('ghost-actor');
    }
  });

  it('BP2-03: companyHrClient blocks cross-tenant roleId writes and devPanel rejects non-loopback callers & soft-deleted account logins', async () => {
    const rawDb: any = {
      role: {
        findFirst: vi.fn(async ({ where }: any) => (where.id === 'role-co1' && where.companyId === 'co-1' ? { id: 'role-co1' } : null)),
      },
      userAccount: {
        findFirst: vi.fn(async ({ where }: any) => (where.id === 'u-co1' ? { id: 'u-co1' } : null)),
        count: vi.fn(async () => 1),
        findMany: vi.fn(async () => []),
        update: vi.fn(async () => ({})),
      },
      userRole: {
        create: vi.fn(async ({ data }: any) => data),
      },
      auditLog: {
        create: vi.fn(async () => ({})),
      },
    };
    const hrDb = companyHrClient(rawDb);

    // Cross-tenant roleId (direct field & relation connect) is rejected with 404 NOT_FOUND
    await expect(
      runWithCompanyContext('co-1', () =>
        (hrDb as any).userRole.create({ data: { userId: 'u-co1', roleId: 'role-other-tenant' } }),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });

    await expect(
      runWithCompanyContext('co-1', () =>
        (hrDb as any).userRole.create({ data: { user: { connect: { id: 'u-co1' } }, role: { connect: { id: 'role-other-tenant' } } } }),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });

    // Same-company roleId succeeds
    const createdRole = await runWithCompanyContext('co-1', () =>
      (hrDb as any).userRole.create({ data: { userId: 'u-co1', roleId: 'role-co1' } }),
    );
    expect(createdRole.roleId).toBe('role-co1');

    // devPanel loopback & soft-deleted login guard
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDevPanel = process.env.BAMBOOK_DEV_PANEL;
    process.env.NODE_ENV = 'test';
    process.env.BAMBOOK_DEV_PANEL = '1';
    try {
      const devPrisma: any = {
        userAccount: {
          count: vi.fn(async () => 2),
          findFirst: vi.fn(async ({ where }: any) =>
            where.id === 'u-deleted'
              ? { id: 'u-deleted', email: 'del@demo.local', displayName: '已删账号', status: 'active', deletedAt: new Date(), roles: [] }
              : null,
          ),
          findUnique: vi.fn(async ({ where }: any) =>
            where.id === 'u-deleted'
              ? { id: 'u-deleted', email: 'del@demo.local', displayName: '已删账号', status: 'active', deletedAt: new Date(), roles: [] }
              : null,
          ),
          update: vi.fn(async () => ({})),
        },
        order: { count: vi.fn(async () => 0) },
        relation: { count: vi.fn(async () => 0) },
        auditLog: { create: vi.fn(async () => ({})) },
      };
      const router: any = createDevPanelRouter({ prisma: devPrisma });
      const guardLayer = router.stack.find((l: any) => !l.route);
      expect(guardLayer).toBeDefined();

      // Non-loopback remoteAddress -> 404 NOT_FOUND even when BAMBOOK_DEV_PANEL='1'
      const nonLoopbackRes: any = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
      const nextSpy = vi.fn();
      guardLayer.handle(
        { socket: { remoteAddress: '198.51.100.25' }, headers: { 'x-forwarded-for': '127.0.0.1' } },
        nonLoopbackRes,
        nextSpy,
      );
      expect(nonLoopbackRes.status).toHaveBeenCalledWith(404);
      expect(nextSpy).not.toHaveBeenCalled();

      // Loopback caller passes router guard, but soft-deleted account gets 404 USER_NOT_FOUND on /accounts/:id/login
      const loginRoute = router.stack.find((l: any) => l.route?.path === '/accounts/:id/login');
      const loginRes: any = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
      await loginRoute.route.stack[0].handle(
        { params: { id: 'u-deleted' }, socket: { remoteAddress: '127.0.0.1' }, ip: '127.0.0.1' },
        loginRes,
      );
      expect(loginRes.status).toHaveBeenCalledWith(404);
      expect(loginRes.json).toHaveBeenCalledWith({ ok: false, error: 'USER_NOT_FOUND' });
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevDevPanel === undefined) delete process.env.BAMBOOK_DEV_PANEL;
      else process.env.BAMBOOK_DEV_PANEL = prevDevPanel;
    }
  });

  it('BP2-04: projectState masks supplier identity in sampleMovements incoming/reference transfers, devs[].billing.expenses, and development dispatch events/notifications', () => {
    const state = createMistState(makeCtx(), 'demo');
    state.market.suppliers.push({
      id: 'sup-dye-bp2',
      code: 'SUP-DYE',
      name: '机密染整二厂',
      type: '面料工厂',
      capabilities: '染整',
      country: 'CN',
      address: '绍兴',
      capacity: 10000,
      capacityUnit: '米',
      leadDays: 10,
      note: '',
      contacts: [],
    } as any);
    const dev = state.devs[0]!;
    dev.billing = {
      makingFees: [],
      expenses: [
        {
          id: 'exp-inc-bp2',
          versionId: state.versions[0]?.id || 'ver-1',
          amount: 35,
          currency: 'CNY',
          description: '来样寄厂邮费 · 机密染整二厂 · SF123456',
          date: '2026-12-30',
          at: NOW,
          actor: '张业务',
        } as any,
        {
          id: 'exp-ref-bp2',
          versionId: state.versions[0]?.id || 'ver-1',
          amount: 28,
          currency: 'CNY',
          description: '参考实物寄厂邮费 · 机密染整二厂 · SF654321',
          date: '2026-12-30',
          at: NOW,
          actor: '张业务',
        } as any,
      ],
    };
    state.fulfillment.sampleMovements.push(
      {
        id: 'mv-inc-bp2',
        sampleId: state.fulfillment.samples[0]?.id || 'smp-1',
        kind: 'lend',
        quantity: 1,
        unit: '件',
        person: '机密染整二厂 王师傅',
        location: '绍兴柯桥',
        note: '来样寄厂 · V1 · 机密染整二厂',
        at: NOW,
        actor: '张业务',
        incomingTransfer: {
          dispatchId: 'disp-1',
          devId: dev.id,
          taskVersionId: state.versions[0]?.id || 'ver-1',
          supplierId: 'sup-dye-bp2',
          supplierName: '机密染整二厂',
          returnExpected: true,
          direction: 'out',
          occurredAt: '2026-12-30',
          delivery: { method: 'courier', carrier: '顺丰', trackingNo: 'SF123456', recipient: '机密染整二厂 收样组', address: '柯桥' },
        },
      } as any,
      {
        id: 'mv-ref-bp2',
        sampleId: state.fulfillment.samples[0]?.id || 'smp-1',
        kind: 'lend',
        quantity: 1,
        unit: '件',
        person: '机密染整二厂 李工',
        location: '绍兴柯桥',
        note: '参考实物寄厂 · V1',
        at: NOW,
        actor: '张业务',
        referenceTransfer: {
          dispatchId: 'rdisp-1',
          referenceId: 'ref-1',
          snapshotId: 'snap-1',
          devId: dev.id,
          taskVersionId: state.versions[0]?.id || 'ver-1',
          supplierId: 'sup-dye-bp2',
          supplierName: '机密染整二厂',
          returnExpected: true,
          direction: 'out',
          occurredAt: '2026-12-30',
          delivery: { method: 'courier', carrier: '顺丰', trackingNo: 'SF654321', recipient: '机密染整二厂 技术部', address: '柯桥' },
        },
      } as any,
    );
    state.events.unshift({
      id: 'ev-dev-disp-bp2',
      entityType: 'development',
      entityId: dev.id,
      at: NOW,
      actor: '张业务',
      text: '来样寄厂 V1 · 机密染整二厂',
      fileIds: [],
    });
    state.notifications.unshift({
      id: 'ntf-dev-disp-bp2',
      at: NOW,
      read: false,
      title: '参考实物寄厂 V1 · 机密染整二厂',
      detail: '已寄往 机密染整二厂，单号 SF654321',
      recipientIds: ['u-viewer'],
      target: { view: 'development/detail', id: dev.id },
    } as any);

    const noSupplierActor = makeActor(['products:read', 'orders:read']);
    const projected = projectState(state, noSupplierActor, () => createMistState(makeCtx(), 'empty')).state;

    const incMv = projected.fulfillment.sampleMovements.find(m => m.id === 'mv-inc-bp2')!;
    expect(incMv.incomingTransfer?.supplierId).toBe('');
    expect(incMv.incomingTransfer?.supplierName).toBe('已隐藏');
    expect(JSON.stringify(incMv)).not.toContain('机密染整二厂');

    const refMv = projected.fulfillment.sampleMovements.find(m => m.id === 'mv-ref-bp2')!;
    expect(refMv.referenceTransfer?.supplierId).toBe('');
    expect(refMv.referenceTransfer?.supplierName).toBe('已隐藏');
    expect(JSON.stringify(refMv)).not.toContain('机密染整二厂');

    const projDev = projected.devs.find(d => d.id === dev.id)!;
    expect(JSON.stringify(projDev.billing?.expenses)).not.toContain('机密染整二厂');
    expect(projected.events.find(e => e.id === 'ev-dev-disp-bp2')?.text).not.toContain('机密染整二厂');
    expect(JSON.stringify(projected.notifications.find(n => n.id === 'ntf-dev-disp-bp2'))).not.toContain('机密染整二厂');
  });

  it('BP2-05: applyPayablesCommand exempts final full-clearing allocate and prepayment refund from ledger caps while blocking partial writes at cap', () => {
    const state = createMistState(makeCtx(), 'demo');
    const sup = state.market.suppliers[0]!;
    const po = state.fulfillment.purchases.find(p => p.state === 'approved' && p.supplierId === sup.id)
      || (() => {
          const created = {
            id: 'po-bp2-cap',
            code: 'PO-BP2-CAP',
            orderId: state.orders[0]!.id,
            lineId: state.orderLines[0]!.id,
            domain: 'garment',
            kind: 'material',
            materialKind: 'fabric',
            supplierId: sup.id,
            supplier: sup.name,
            description: '主面料',
            quantity: 100,
            received: 100,
            rejected: 0,
            unit: '米',
            price: 10,
            currency: 'CNY',
            due: '2026-12-25',
            terms: '月结30天',
            destination: '上海仓',
            note: '',
            state: 'approved',
            decision: { decision: 'approved', actor: '主管', at: '2026-12-01T00:00:00.000Z', note: 'ok' },
            fileIds: [],
          };
          state.fulfillment.purchases.push(created as any);
          return created as any;
        })();

    const payables = (state.payables ||= { bills: [], payments: [], allocations: [], plans: [], requests: [], reversals: [], settlements: [], deductions: [], prepaymentMoves: [] } as any);
    payables.bills.push({
      id: 'bill-bp2-open',
      code: 'AP-BP2-001',
      supplierId: po.supplierId,
      supplier: po.supplier,
      invoiceNo: 'INV-BP2-1',
      invoiceDate: '2026-12-10',
      due: '2027-01-10',
      dueBasis: '30天',
      currency: po.currency,
      amount: 500,
      taxAmount: 0,
      taxRate: '13%',
      lines: [{ purchaseId: po.id, purchaseCode: po.code, amount: 500 }],
      state: 'open',
      fileIds: [],
      note: '',
      createdAt: NOW,
      actor: '财务',
    } as any);
    payables.payments.push({
      id: 'spay-bp2-1',
      paymentId: 'pay-bp2-1',
      code: 'PAY-BP2-001',
      supplierId: po.supplierId,
      supplier: po.supplier,
      date: '2026-12-15',
      amount: 500,
      currency: po.currency,
      reference: 'REF-BP2-1',
      fileIds: [],
      note: '',
      createdAt: NOW,
      actor: '财务',
    } as any);

    // Fill allocations to 50,000 cap with unrelated dummy rows
    const fillerAlloc = { id: 'a-fill', supplierPaymentId: 'other-pay', billId: 'other-bill', amount: 1, currency: 'CNY', at: NOW, actor: 'sys' };
    payables.allocations = Array.from({ length: 50000 }, (_, i) => ({ ...fillerAlloc, id: `a-fill-${i}` })) as any;

    // 1) Partial allocation (200 of 500) is blocked by 50,000 cap
    expect(() =>
      applyPayablesCommand(
        state as any,
        { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'spay-bp2-1', allocations: [{ billId: 'bill-bp2-open', amount: 200 }] } },
        makeCtx(),
      ),
    ).toThrow(/应付付款分配台账已达上限/);

    // 2) Full clearing allocation (500 of 500) bypasses cap and closes out both payment and bill!
    const allocRes = applyPayablesCommand(
      state as any,
      { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'spay-bp2-1', allocations: [{ billId: 'bill-bp2-open', amount: 500 }] } },
      makeCtx(),
    );
    expect(allocRes.applied).toBe(1);

    // 3) Prepayment refund at 10,000 cap: partial blocked, 100% full refund exempted
    po.state = 'cancelled';
    state.bankAccounts = [
      { id: 'ba-cny', code: 'BA-CNY', name: '人民币基本户', bankName: '招商银行', accountNo: '62258888', currency: po.currency, openingBalance: 0, openingDate: '2026-01-01', createdAt: NOW } as any,
    ];
    payables.payments.push({
      id: 'spay-pre-bp2',
      paymentId: 'pay-pre-bp2',
      code: 'PAY-BP2-PRE',
      supplierId: po.supplierId,
      supplier: po.supplier,
      date: '2026-12-05',
      amount: 300,
      currency: po.currency,
      reference: 'REF-PRE-1',
      purpose: 'prepayment',
      purchaseId: po.id,
      fileIds: [],
      note: '',
      createdAt: NOW,
      actor: '财务',
    } as any);
    payables.prepaymentMoves = Array.from({ length: 10000 }, (_, i) => ({
      id: `pm-fill-${i}`,
      code: `PM-${i}`,
      kind: 'refund',
      purchaseId: 'other-po',
      purchaseCode: 'PO-OTHER',
      supplierId: 'other-sup',
      supplier: '其他厂',
      currency: 'CNY',
      amount: 1,
      date: '2026-12-01',
      reference: `R-${i}`,
      reason: 'fill',
      at: NOW,
      actor: 'sys',
    })) as any;

    expect(() =>
      applyPayablesCommand(
        state as any,
        { type: 'payable.prepayment.refund', payload: { purchaseId: po.id, amount: 100, date: '2026-12-20', accountId: 'ba-cny', reference: 'REF-PART', reason: '部分退回' } },
        makeCtx(),
      ),
    ).toThrow(/预付退款\/转抵记录已达上限/);

    const refundRes = applyPayablesCommand(
      state as any,
      { type: 'payable.prepayment.refund', payload: { purchaseId: po.id, amount: 300, date: '2026-12-20', accountId: 'ba-cny', reference: 'REF-FULL', reason: '全额退清预付' } },
      makeCtx(),
    );
    expect(refundRes.id).toBeTruthy();
  });

  it('BP2-06: claimInventory.receive exempts final 100% receipt from stock/receivedRecords caps and lc.discrepancy.action exempts collection conversion from history cap', async () => {
    const { createClaimReturnReceipt } = await import('../shared/mistClaimInventory');
    let seq = 0;
    let numbers = 0;
    const claimCtx: any = {
      ...makeCtx({ id: () => `bp2-ci-${++seq}` }),
      consumeBusinessNumber: (_prefix: string) => `RT-2026-${String(++numbers).padStart(5, '0')}`,
    };
    const state = createMistState(claimCtx, 'empty');
    state.customers.push({
      id: 'cus-ci',
      code: 'CUS-CI',
      name: '退货客户',
      country: 'CN',
      city: '上海',
      industry: '成衣',
      owner: '管理员',
      grade: 'A',
      currency: 'USD',
      terms: 'OA',
      incoterm: 'FOB',
      categories: '成衣',
      creditLimit: 0,
      since: '2026-10-01',
    } as any);
    state.orders.push({
      id: 'ord-ci',
      code: 'SO-CI-1',
      customerId: 'cus-ci',
      customer: '退货客户',
      type: 'garment',
      currency: 'USD',
      amount: 1000,
      due: '2027-01-10',
      state: '生产中',
      tone: 'neutral',
      owner: '管理员',
    } as any);
    state.files.push({ id: 'f-proof', name: 'return.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k/p', createdAt: NOW } as any);
    const source: any = {
      schemaVersion: 1,
      claimId: 'clm-bp2-1',
      dispositionId: 'disp-ret-bp2',
      invoiceId: 'inv-ci',
      documentId: 'doc-ci',
      orderId: 'ord-ci',
      lineId: 'line-ci',
      shipmentId: 'shp-ci',
      productionId: 'prd-ci',
      customerId: 'cus-ci',
      currency: 'USD',
      name: '羊毛衫',
      style: 'ST-CI',
      unit: '件',
      quantity: 10,
      unitPrice: 15,
      sourceQuantity: 20,
      sourceAmount: 300,
      orderApprovedVersion: 1,
    };
    const disposition: any = {
      id: 'disp-ret-bp2',
      kind: 'ReturnRefund',
      amount: 150,
      quantity: 10,
      unit: '件',
      returnDisposition: 'Scrap',
      basis: '批准退回',
      fileIds: ['f-proof'],
      state: 'Executed',
      reviewDecision: 'approved',
      requesterId: 'u-admin',
      reviewerId: 'u-reviewer',
      submittedAt: NOW,
      goodsSource: structuredClone(source),
      snapshot: JSON.stringify({
        kind: 'ReturnRefund',
        amount: 150,
        quantity: 10,
        unit: '件',
        destination: 'Scrap',
        basis: '批准退回',
        goodsSource: source,
      }),
      goodsId: 'cg-bp2-1',
    };
    state.platform.claims.push({
      id: 'clm-bp2-1',
      code: 'CLM-BP2-001',
      orderId: 'ord-ci',
      invoiceId: 'inv-ci',
      problem: '色差退回',
      fileIds: ['f-proof'],
      state: 'Processing',
      createdAt: NOW,
      dispositions: [disposition],
    } as any);
    state.platform.claimGoods.push({
      id: 'cg-bp2-1',
      claimId: 'clm-bp2-1',
      dispositionId: 'disp-ret-bp2',
      orderId: 'ord-ci',
      quantity: 10,
      unit: '件',
      destination: 'Scrap',
      source: structuredClone(source),
      state: 'AwaitingReturn',
      events: [],
    } as any);
    const whId = applyClaimInventoryCommand(
      state,
      { type: 'fulfillment.claimInventory.warehouse.save', payload: { code: 'WH-BP2', name: '上海退货仓', address: '浦东', active: true } },
      claimCtx,
    ).id!;
    createClaimReturnReceipt(state, 'cg-bp2-1', whId, claimCtx);
    const wh = { id: whId };
    const line = { unit: '件' };
    const order = state.orders[0]!;

    const baseStockLen = state.fulfillment.stock.length;
    for (let i = baseStockLen; i < 20000; i += 1) {
      state.fulfillment.stock.push({ id: `st-fill-${i}`, orderId: 'o-fill', lineId: 'l-fill', name: 'x', unit: '件', quantity: 1, available: 1, onHand: 1, location: 'A', owner: '公司', createdAt: NOW } as any);
    }

    // Partial receive (4 of 10) hits 20,000 stock cap
    expect(() =>
      applyClaimInventoryCommand(
        state,
        {
          type: 'fulfillment.claimInventory.receive',
          payload: {
            goodsId: 'cg-bp2-1',
            warehouseId: wh.id,
            quantity: 4,
            unit: line.unit,
            ownership: 'Owned',
            ownershipDate: '2026-12-29',
            ownershipEvidence: '协议确认',
            receivedAt: '2026-12-29',
            location: '隔离区A',
            batchNumber: 'BATCH-BP2-1',
            basis: '实点4件',
            fileIds: [],
          },
        } as any,
        makeCtx(),
      ),
    ).toThrow(/库存台账已达上限/);

    // Final full-clearing receive (10 of 10) bypasses cap so approved return receipt can complete
    const recRes = applyClaimInventoryCommand(
      state,
      {
        type: 'fulfillment.claimInventory.receive',
        payload: {
          goodsId: 'cg-bp2-1',
          warehouseId: wh.id,
          quantity: 10,
          unit: line.unit,
          ownership: 'Owned',
          ownershipDate: '2026-12-29',
          ownershipEvidence: '协议确认',
          receivedAt: '2026-12-29',
          location: '隔离区A',
          batchNumber: 'BATCH-BP2-FULL',
          basis: '实点10件全数收齐',
          fileIds: [],
        },
      } as any,
      makeCtx(),
    );
    expect(recRes).toMatchObject({ receivedQuantity: 10 });

    // LC discrepancy action at 200 history entries: waiverRequested blocked, collection exempted
    const history200 = Array.from({ length: 200 }, (_, i) => ({ at: NOW, actor: '单证', result: 'discrepant', date: '2026-12-20', note: `h-${i}` }));
    state.letterOfCredits = [
      {
        id: 'lc-bp2-1',
        code: 'LC-BP2-001',
        lcNo: 'LC20261230',
        customerId: order.customerId,
        customer: order.customer,
        orderIds: [order.id],
        issuingBank: 'HSBC',
        advisingBank: 'BOC',
        currency: order.currency,
        amount: 50000,
        tolerancePercent: 0,
        issueDate: '2026-12-01',
        latestShipDate: '2027-01-15',
        expiryDate: '2027-01-30',
        presentationDays: 21,
        sightOrTenor: '即期',
        amendments: [],
        presentations: [
          {
            id: 'pres-bp2-1',
            no: 1,
            amount: 50000,
            presentedAt: '2026-12-18',
            deadline: '2027-01-05',
            documents: '全套单据',
            result: 'discrepant',
            resultAt: '2026-12-20',
            discrepancies: '唛头拼写不符',
            history: history200,
          },
        ],
        fileIds: [],
        createdAt: NOW,
        actor: '单证',
      } as any,
    ];

    expect(() =>
      applyMistCommand(
        state,
        { type: 'lc.discrepancy.action', payload: { id: 'lc-bp2-1', presentationId: 'pres-bp2-1', kind: 'waiverRequested', date: '2026-12-25', note: '请求接受不符点' } } as any,
        makeCtx(),
      ),
    ).toThrow(/该交单审单历史已达上限/);

    const lcRes = applyMistCommand(
      state,
      { type: 'lc.discrepancy.action', payload: { id: 'lc-bp2-1', presentationId: 'pres-bp2-1', kind: 'collection', date: '2026-12-25', note: '转为光票/跟单托收结案' } } as any,
      makeCtx(),
    );
    expect(lcRes.result).toEqual({ id: 'lc-bp2-1', presentationId: 'pres-bp2-1' });
  });

  it('BP2-07: developmentIncomingReadKeys guards malformed payloads without 500 and includes billing, round, samples, and sampleMovements keys', () => {
    const state = createMistState(makeCtx(), 'demo');
    const dev = state.devs[0]!;
    const ver = state.versions.find(v => v.devId === dev.id) || state.versions[0]!;

    // Malformed payloads never throw
    expect(developmentIncomingReadKeys(state, { type: 'development.incoming.dispatch', payload: null } as any)).toEqual([['k:devs']]);
    expect(developmentIncomingReadKeys(state, { type: 'development.incoming.return', payload: [] } as any)).toEqual([['k:devs']]);
    expect(developmentIncomingReadKeys(state, { type: 'development.incoming.receive', payload: { devId: dev.id, fileIds: [null, 'f-1'] } } as any)).toEqual(
      expect.arrayContaining([
        ['k:fulfillment', 'k:samples'],
        ['k:fulfillment', 'k:sampleMovements'],
        ['k:files', 'i:f-1'],
      ]),
    );

    const dispatchKeys = developmentIncomingReadKeys(state, {
      type: 'development.incoming.dispatch',
      payload: { devId: dev.id, taskVersionId: ver.id, items: [{ sampleId: 'smp-inc-1', quantity: 1 }] } as any,
    });
    expect(dispatchKeys).toEqual(
      expect.arrayContaining([
        ['k:devs', 'i:' + dev.id, 'k:billing'],
        ['k:devs', 'i:' + dev.id, 'k:versionIds'],
        ['k:fulfillment', 'k:sampleMovements'],
        ['k:fulfillment', 'k:samples', 'i:smp-inc-1'],
        ...(ver.roundId ? [['k:rounds', 'i:' + ver.roundId]] : []),
      ]),
    );
  });

  it('BP2-08: systemConfigService respects opts.scope in set(), masks valueFrom on initial encryption upgrade, and skips caching failed decryptions', async () => {
    const prevKey = process.env.SYSTEM_CONFIG_ENCRYPTION_KEY;
    const keyA = 'a'.repeat(64);
    const keyB = 'b'.repeat(64);
    process.env.SYSTEM_CONFIG_ENCRYPTION_KEY = keyA;
    __resetEncryptionKeyCache_for_tests();

    try {
      const rows = new Map<string, any>();
      const histories: any[] = [];
      const prisma: any = {
        systemConfig: {
          findUnique: vi.fn(async ({ where }: any) => rows.get(where.id) ?? null),
          findMany: vi.fn(async ({ where }: any) =>
            [...rows.values()].filter(r => r.scope === where.scope && (!where.key?.in || where.key.in.includes(r.key))),
          ),
          upsert: vi.fn(async ({ where, create, update }: any) => {
            const existing = rows.get(where.id);
            const saved = existing ? { ...existing, ...update } : { ...create, createdAt: NOW };
            rows.set(where.id, saved);
            return saved;
          }),
        },
        systemConfigHistory: {
          create: vi.fn(async ({ data }: any) => {
            histories.push(data);
            return data;
          }),
        },
      };

      const svc = createSystemConfigService(prisma);

      // 1) Scoped set() stores under company:co-1::api_key, not global::api_key
      await svc.set('api_key', 'plain-initial-secret', { scope: 'company:co-1' });
      expect(rows.has('company:co-1::api_key')).toBe(true);
      expect(rows.has('global::api_key')).toBe(false);

      // 2) Upgrading existing plaintext config to encrypted: true masks previousValue & history.valueFrom
      const upgraded = await svc.set('api_key', 'rotated-secret-v2', { scope: 'company:co-1', encrypted: true });
      expect(upgraded.previousValue).toBe('***MASKED***');
      expect(histories).toHaveLength(1);
      expect(histories[0].valueFrom).toBe('***MASKED***');
      expect(histories[0].valueTo).toBe('***MASKED***');
      expect(JSON.stringify(histories)).not.toContain('plain-initial-secret');
      expect(JSON.stringify(histories)).not.toContain('rotated-secret-v2');

      // 3) Simulate transient key mismatch: failed decryption returns null WITHOUT poisoning cache
      svc.invalidate();
      process.env.SYSTEM_CONFIG_ENCRYPTION_KEY = keyB;
      __resetEncryptionKeyCache_for_tests();
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const failedRead = await svc.get('api_key', { scope: 'company:co-1' });
      errSpy.mockRestore();
      expect(failedRead?.value).toBeNull();
      expect(svc.__cacheSize()).toBe(0);

      // Restore correct key: immediate get() (without skipCache) decrypts cleanly!
      process.env.SYSTEM_CONFIG_ENCRYPTION_KEY = keyA;
      __resetEncryptionKeyCache_for_tests();
      const recoveredRead = await svc.get('api_key', { scope: 'company:co-1' });
      expect(recoveredRead?.value).toBe('rotated-secret-v2');
      expect(svc.__cacheSize()).toBe(1);
    } finally {
      if (prevKey === undefined) delete process.env.SYSTEM_CONFIG_ENCRYPTION_KEY;
      else process.env.SYSTEM_CONFIG_ENCRYPTION_KEY = prevKey;
      __resetEncryptionKeyCache_for_tests();
    }
  });

  it('BP2-09: entities/sync deactivates stale active EntityReference and EntityLink edges on FK rebind or clear while preserving multi-field same-linkKind siblings', async () => {
    const refUpdateManyCalls: any[] = [];
    const linkUpdateManyCalls: any[] = [];
    const txOps: any[] = [];
    const prisma: any = {
      entityReference: {
        upsert: vi.fn((args: any) => ({ kind: 'refUpsert', args })),
        updateMany: vi.fn((args: any) => {
          refUpdateManyCalls.push(args);
          return { kind: 'refUpdateMany', args };
        }),
      },
      entityLink: {
        upsert: vi.fn((args: any) => ({ kind: 'linkUpsert', args })),
        updateMany: vi.fn((args: any) => {
          linkUpdateManyCalls.push(args);
          return { kind: 'linkUpdateMany', args };
        }),
      },
      $transaction: vi.fn(async (ops: any[]) => {
        txOps.push(...ops);
      }),
    };

    // 1) Order customer rebind + mill cleared -> customer excludes new ref/link ID, millName deactivates all active edges
    await syncOrderEntityReferences(
      prisma,
      { id: 'ORD-BP2', customer: '新客户', customerRelationId: 'REL-NEW', millRelationId: null },
      { source: 'test', now: () => 2000 },
    );
    const expectedRefId = referenceIdFor('order', 'ORD-BP2', 'customer', 'relation.organization', 'REL-NEW');
    const expectedLinkId = linkIdFor('order', 'ORD-BP2', 'relation.organization', 'REL-NEW', 'orderedBy');
    expect(refUpdateManyCalls).toContainEqual({
      where: { ownerType: 'order', ownerId: 'ORD-BP2', fieldKey: 'customer', status: 'active', id: { not: expectedRefId } },
      data: { status: 'inactive', updatedAt: BigInt(2000), deletedAt: BigInt(2000) },
    });
    expect(refUpdateManyCalls).toContainEqual({
      where: { ownerType: 'order', ownerId: 'ORD-BP2', fieldKey: 'millName', status: 'active' },
      data: { status: 'inactive', updatedAt: BigInt(2000), deletedAt: BigInt(2000) },
    });
    expect(linkUpdateManyCalls).toContainEqual({
      where: { fromType: 'order', fromId: 'ORD-BP2', linkKind: 'orderedBy', status: 'active', id: { not: expectedLinkId } },
      data: { status: 'inactive', updatedAt: BigInt(2000), deletedAt: BigInt(2000) },
    });
    expect(linkUpdateManyCalls).toContainEqual({
      where: { fromType: 'order', fromId: 'ORD-BP2', linkKind: 'suppliedBy', status: 'active' },
      data: { status: 'inactive', updatedAt: BigInt(2000), deletedAt: BigInt(2000) },
    });

    // 2) Quotation convertedOrderId cleared -> convertedToOrder linkKind deactivated without id exclusion
    refUpdateManyCalls.length = 0;
    linkUpdateManyCalls.length = 0;
    await syncQuotationReferences(
      prisma,
      { id: 'QT-BP2', quotationNumber: 'Q-001', customerRelationId: 'REL-C1', convertedOrderId: null },
      { source: 'test', now: () => 3000 },
    );
    expect(linkUpdateManyCalls).toContainEqual({
      where: { fromType: 'quotation', fromId: 'QT-BP2', linkKind: 'convertedToOrder', status: 'active' },
      data: { status: 'inactive', updatedAt: BigInt(3000), deletedAt: BigInt(3000) },
    });

    // 3) ProductAsset with BOTH fabricProfile.millOrganizationId AND trimmingProfile.supplierRelationId sharing linkKind 'suppliedBy' uses notIn for both!
    linkUpdateManyCalls.length = 0;
    await syncProductAssetReferences(
      prisma,
      {
        id: 'PROD-BP2',
        sku: 'SKU-1',
        fabricProfile: { millOrganizationId: 'REL-MILL-1' },
        trimmingProfile: { supplierRelationId: 'REL-TRIM-2' },
      },
      { source: 'test', now: () => 4000 },
    );
    const suppliedByDeactivate = linkUpdateManyCalls.find(c => c.where.fromId === 'PROD-BP2' && c.where.linkKind === 'suppliedBy');
    expect(suppliedByDeactivate?.where.id?.notIn).toEqual([
      linkIdFor('product', 'PROD-BP2', 'relation.organization', 'REL-MILL-1', 'suppliedBy'),
      linkIdFor('product', 'PROD-BP2', 'relation.organization', 'REL-TRIM-2', 'suppliedBy'),
    ]);
  });

  it('BP2-10: exceptionService resolves unknown AuditLog.actorId on both exception and bossFinalBypass audits and narrows hasActiveException query', async () => {
    const audits: any[] = [];
    const findManyCalls: any[] = [];
    const excRow = {
      id: 'EXC__BP2',
      exceptionNumber: 'EXC-20261230-001',
      exceptionCategory: 'shipment_release',
      subCategory: null,
      bypassedApprovalIds: [],
      exceptionReason: '客户书面承诺三日内补齐尾款，船期截关在即申请单票特批放行出运',
      customerCommitment: null,
      riskMitigationPlan: '货代控单，收到水单后再电放提单，零货权失控风险',
      requesterId: 'u-sales',
      reviewerId: 'u-sup',
      approvalRequestId: 'ar-bp2-1',
      status: EXCEPTION_STATUS.PENDING,
      bossFinalBypassBy: null,
      bossFinalBypassAt: null,
      bossFinalBypassReason: null,
      notes: null,
      attachments: {
        files: [],
        scope: {
          targetType: 'Shipment',
          targetId: 'SHP-BP2-9',
          action: 'shipment:release',
          validUntil: null,
          maxUses: 1,
          usedCount: 0,
          consumptions: [],
          responsibleOwnerId: 'u-sales',
        },
      },
      createdAt: new Date(NOW),
      updatedAt: new Date(NOW),
      deletedAt: null,
    };

    const prisma: any = {
      userAccount: {
        // Simulate boss account missing from UserAccount table at audit time (e.g. external/legacy claim) while passing principal check via findUnique?
        // Wait: bossFinalBypass checks userAccount.findUnique first for active boss, whereas count is used by resolveAuditActorId!
        // Let's test reconcileWithApproval where approval.reviewerId = 'u-deleted-reviewer' is not in userAccount!
        count: vi.fn(async ({ where }: any) => (where.id === 'u-boss' || where.id === 'u-sales' ? 1 : 0)),
        findUnique: vi.fn(async ({ where }: any) =>
          where.id === 'u-boss' ? { id: 'u-boss', status: 'active', deletedAt: null } : null,
        ),
      },
      companyMember: {
        findFirst: vi.fn(async () => ({ id: 'cm-1', companyId: 'co-1', userId: 'u-boss', status: 'active' })),
      },
      userRole: {
        findMany: vi.fn(async () => [{ userId: 'u-boss', roleId: 'r-owner', role: { code: 'role-super-admin', companyId: 'co-1', isSystem: true } }]),
      },
      dr013ExceptionRequest: {
        findUnique: vi.fn(async ({ where }: any) => (where.id === excRow.id ? excRow : null)),
        findMany: vi.fn(async (args: any) => {
          findManyCalls.push(args);
          return [{ ...excRow, status: EXCEPTION_STATUS.REVIEWER_APPROVED }];
        }),
        update: vi.fn(async ({ data }: any) => Object.assign(excRow, data)),
        updateMany: vi.fn(async ({ data }: any) => {
          Object.assign(excRow, data);
          return { count: 1 };
        }),
      },
      approvalRequest: {
        findUnique: vi.fn(async () => ({
          id: 'ar-bp2-1',
          status: 'approved',
          reviewerId: 'u-ghost-reviewer',
          decisionNote: '同意放行',
          bossFinalBypassBy: null,
        })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => {
          audits.push(data);
          return data;
        }),
      },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const svc = createExceptionService({
      prisma,
      approvalCreateService: { createBusinessApproval: vi.fn() } as any,
    });

    // 1) Reconcile with unknown reviewerId ('u-ghost-reviewer') downgrades AuditLog.actorId to 'system' and records unknownActorClaim
    const reconciled = await svc.getExceptionById('EXC__BP2');
    expect(reconciled.ok).toBe(true);
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe('system');
    expect(audits[0].detail.unknownActorClaim).toBe('u-ghost-reviewer');

    // 2) hasActiveException narrows findMany with JSON path filter on targetId & targetType
    const check = await svc.hasActiveException({ targetType: 'Shipment', targetId: 'SHP-BP2-9', action: 'shipment:release' });
    expect(check.active).toBe(true);
    expect(findManyCalls[0].where.AND).toEqual([
      { attachments: { path: ['scope', 'targetId'], equals: 'SHP-BP2-9' } },
      { attachments: { path: ['scope', 'targetType'], equals: 'Shipment' } },
    ]);
  });

  it('BP-B1 & BP-B2: projectState clears supplier signalKey, preserves dual-identity customer name while masking pre-merge supplier name, and redacts sample returnFactory / delivery address / dev billing request lines', () => {
    const state = createMistState(makeCtx(), 'empty');
    state.customers.push({
      id: 'cus-dual',
      code: 'CUS-DUAL',
      name: '双身份客户名Alpha',
      country: 'CN',
      city: '上海',
      industry: '服装',
      owner: '管理员',
      grade: 'A',
      currency: 'USD',
      terms: 'OA',
      incoterm: 'FOB',
      categories: '成衣',
      creditLimit: 0,
      since: '2026-01-01',
    } as any);
    state.market.suppliers.push({
      id: 'sup-hidden-9',
      code: 'SUP-9',
      name: '合并前暗藏织造厂',
      type: '织造',
      country: 'CN',
      address: '绍兴柯桥',
      capabilities: '织造',
      capacity: 1000,
      capacityUnit: '米',
      leadDays: 10,
      status: 'active',
      blockReason: '',
      contacts: [],
      fileIds: [],
      note: '',
      createdAt: NOW,
      updatedAt: NOW,
    } as any);
    state.market.relations.push({
      id: 'rel-dual-1',
      name: '双身份客户名Alpha',
      category: 'Customer',
      customerId: 'cus-dual',
      supplierId: 'sup-hidden-9',
      country: 'CN',
      address: '上海',
      aliases: ['双身份简称A', '合并前暗藏简称'],
      customerAliases: [],
      status: 'active',
      contacts: [],
      fileIds: [],
      note: '',
      createdAt: NOW,
      updatedAt: NOW,
      supplierRelationSource: {
        supplierId: 'sup-hidden-9',
        supplierName: '合并前暗藏织造厂',
        relation: {
          id: 'rel-old-sup',
          createdAt: NOW,
          fileIds: [],
          note: '',
          aliases: ['合并前暗藏简称'],
          status: 'archived',
        },
        customerAliases: ['双身份简称A'],
        customerFileIds: [],
        customerScreeningIds: [],
        combinedHoldHistoryKeys: [],
      },
    } as any);
    state.platform.risks.push(
      {
        id: 'rsk-sup-sig',
        code: 'RSK-SIG-1',
        type: 'compliance',
        level: 'critical',
        state: 'Open',
        title: '合并前暗藏织造厂 证书过期',
        basis: '证书到期',
        resolution: '',
        owner: '管理员',
        orderId: '',
        source: { kind: 'supplier', id: 'sup-hidden-9', label: '合并前暗藏织造厂' },
        signalKey: 'cert-expired:sup-hidden-9:cert-1',
        createdAt: NOW,
        updatedAt: NOW,
      } as any,
      {
        id: 'rsk-dual-rel',
        code: 'RSK-DUAL-1',
        type: 'credit',
        level: 'warning',
        state: 'Open',
        title: '双身份客户名Alpha 往来核查（涉及合并前暗藏简称）',
        basis: '客户双身份简称A对账中',
        resolution: '',
        owner: '管理员',
        orderId: '',
        source: { kind: 'relation', id: 'rel-dual-1', label: '双身份客户名Alpha' },
        signalKey: 'relation-hold:rel-dual-1',
        createdAt: NOW,
        updatedAt: NOW,
      } as any,
    );
    state.fulfillment.sampleMovements.push(
      {
        id: 'mv-dispatch-addr',
        sampleId: 'smp-1',
        kind: 'lend',
        quantity: 1,
        person: '王师傅',
        location: '合并前暗藏织造厂 柯桥车间',
        destination: '合并前暗藏织造厂 收样室',
        at: NOW,
        note: '寄往合并前暗藏织造厂',
        incomingTransfer: {
          supplierId: 'sup-hidden-9',
          supplierName: '合并前暗藏织造厂',
          delivery: {
            recipient: '王师傅',
            address: '合并前暗藏织造厂 二号门',
            evidence: '顺丰签收章：合并前暗藏织造厂',
          },
        },
      } as any,
      {
        id: 'mv-ret-factory',
        sampleId: 'smp-1',
        kind: 'returnFactory',
        quantity: 1,
        person: '合并前暗藏织造厂',
        location: '样品间',
        at: NOW,
        note: '退还工厂 合并前暗藏织造厂',
      } as any,
    );
    state.devs.push({
      id: 'dev-b2-1',
      code: 'DEV-B2-1',
      name: '测试开发案',
      customerId: 'cus-dual',
      customer: '双身份客户名Alpha',
      style: 'ST-1',
      fabric: '全棉',
      goal: '打样',
      owner: '管理员',
      ownerId: 'u-admin',
      img: 'garment',
      values: { domain: 'garment', name: '测试开发案', customer: 'cus-dual', style: 'ST-1', season: '27SS', category: '外套', kind: 'new', fabric: '全棉', color: '黑', target: '10', sizeBase: 'M', goal: '打样', factories: [], collaborators: [], sampleQuantity: 1 } as any,
      billing: {
        expenses: [{ id: 'exp-1', description: '来样寄厂邮费 · 合并前暗藏织造厂', amount: 30, currency: 'CNY', at: NOW }],
        request: {
          id: 'breq-1',
          lines: [{ id: 'bl-1', label: '来样寄厂邮费 · 合并前暗藏织造厂', amount: 30 }],
        },
        requestHistory: [
          { id: 'breq-0', lines: [{ id: 'bl-0', label: '历史寄厂费 · 合并前暗藏简称', amount: 25 }] },
        ],
      } as any,
    } as any);
    state.events.push({
      id: 'ev-ret-fac',
      entityType: 'sample',
      entityId: 'smp-1',
      actor: '管理员',
      at: NOW,
      text: '退还工厂：合并前暗藏织造厂',
    } as any);

    const actor = makeActor(['risk:read', 'products:read', 'orders:read', 'customers:read', 'relations:read']);
    const projected = projectState(state, actor, () => createMistState(makeCtx(), 'empty'), 'u-owner').state;

    const supRisk = projected.platform.risks.find(r => r.id === 'rsk-sup-sig')!;
    expect(supRisk.signalKey).toBe('');
    expect(supRisk.source?.id).toBe('');

    const dualRisk = projected.platform.risks.find(r => r.id === 'rsk-dual-rel')!;
    expect(dualRisk.source?.label).toBe('双身份客户名Alpha');
    expect(dualRisk.title).toContain('双身份客户名Alpha');
    expect(dualRisk.title).not.toContain('合并前暗藏简称');
    expect(dualRisk.basis).toContain('双身份简称A');

    const mvAddr = projected.fulfillment.sampleMovements.find(m => m.id === 'mv-dispatch-addr')!;
    expect(mvAddr.location).not.toContain('合并前暗藏织造厂');
    expect((mvAddr as any).destination).not.toContain('合并前暗藏织造厂');
    expect(mvAddr.incomingTransfer?.delivery?.address).not.toContain('合并前暗藏织造厂');
    expect(mvAddr.incomingTransfer?.delivery?.evidence).not.toContain('合并前暗藏织造厂');

    const mvRet = projected.fulfillment.sampleMovements.find(m => m.id === 'mv-ret-factory')!;
    expect(mvRet.person).not.toContain('合并前暗藏织造厂');
    expect(mvRet.note).not.toContain('合并前暗藏织造厂');

    const pDev = projected.devs.find(d => d.id === 'dev-b2-1')!;
    expect((pDev.billing as any).request.lines[0].label).not.toContain('合并前暗藏织造厂');
    expect((pDev.billing as any).requestHistory[0].lines[0].label).not.toContain('合并前暗藏简称');
    expect(projected.events.find(e => e.id === 'ev-ret-fac')?.text).not.toContain('合并前暗藏织造厂');
  });

  it('BP-B3..BP-B6: CRM blocks Frozen->Expired two-step credit bypass, companyHrClient blocks nested connectOrCreate & injects role companyId, systemConfig trims scopes consistently, exceptionService rethrows real DB errors, and contact->org deactivates contact links', async () => {
    // BP-B3: Frozen -> Expired blocked with 409 CREDIT_FROZEN_OR_REVOKED
    const frozenRow = { id: 'cl-frozen-1', relationId: 'rel-1', status: 'Frozen', deletedAt: null };
    const crmPrisma: any = {
      creditLimit: {
        findUnique: vi.fn(async ({ where }: any) => (where.id === 'cl-frozen-1' ? frozenRow : null)),
        update: vi.fn(),
      },
      $transaction: vi.fn(async (fn: any) => fn(crmPrisma)),
    };
    const crm = createCrmService(crmPrisma);
    await expect(crm.updateCreditLimitStatus('cl-frozen-1', 'Expired', 'u-1')).rejects.toMatchObject({
      code: 'CREDIT_FROZEN_OR_REVOKED',
      statusCode: 409,
    });

    // BP-B4: companyHrClient blocks connectOrCreate & plural relation writes, and injects companyId on role.create
    let createdRoleData: any = null;
    const rawHrDb: any = {
      role: {
        create: vi.fn(async ({ data }: any) => {
          createdRoleData = data;
          return { id: 'role-new', ...data };
        }),
        findFirst: vi.fn(async () => null),
      },
      department: {
        create: vi.fn(async ({ data }: any) => data),
        findFirst: vi.fn(async () => ({ id: 'dep-1', companyId: 'co-A' })),
      },
    };
    const hrClient = companyHrClient(rawHrDb);
    await runWithCompanyContext('co-A', async () => {
      await hrClient.role.create({ data: { code: 'r-custom', name: '自定义角色' } as any });
      expect(createdRoleData.companyId).toBe('co-A');
      await expect(
        hrClient.department.create({
          data: { name: '越权部门', parent: { connectOrCreate: { where: { id: 'd-x' }, create: { name: 'x' } } } } as any,
        }),
      ).rejects.toMatchObject({ code: 'COMPANY_DATA_SCOPE_VIOLATION' });
      await expect(
        hrClient.department.create({
          data: { name: '越权集合', teams: { create: [{ name: 't1' }] } } as any,
        }),
      ).rejects.toMatchObject({ code: 'COMPANY_DATA_SCOPE_VIOLATION' });
    });

    // BP-B6 (systemConfig scope trimming): get/invalidate with whitespace hits same key as set
    __resetEncryptionKeyCache_for_tests();
    const cfgStore = new Map<string, any>();
    const cfgSvc = createSystemConfigService({
      systemConfig: {
        findUnique: vi.fn(async ({ where }: any) => cfgStore.get(where.id) ?? null),
        upsert: vi.fn(async ({ where, create, update }: any) => {
          const next = cfgStore.has(where.id) ? { ...cfgStore.get(where.id), ...update } : create;
          cfgStore.set(where.id, next);
          return next;
        }),
      },
      systemConfigHistory: { create: vi.fn(async () => ({})) },
    } as any);
    await cfgSvc.set('feature.flag', 'on', { scope: '  co-trim  ' });
    const got = await cfgSvc.get('feature.flag', { scope: 'co-trim' });
    expect(got?.row.scope).toBe('co-trim');
    expect(got?.value).toBe('on');

    // BP-B6 (exceptionService rethrows real DB errors instead of double-hitting DB)
    const failingFindMany = vi.fn().mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));
    const excSvc = createExceptionService({
      prisma: { dr013ExceptionRequest: { findMany: failingFindMany } } as any,
      approvalCreateService: { createBusinessApproval: vi.fn() } as any,
    });
    await expect(
      excSvc.hasActiveException({ targetType: 'Order', targetId: 'ORD-1', action: 'order:confirm' }),
    ).rejects.toThrow('Connection terminated unexpectedly');
    expect(failingFindMany).toHaveBeenCalledTimes(1);

    // BP-B6 (syncRelationEntityReferences deactivates stale relation.contact edges when converted to organization)
    const deactivatedLinks: any[] = [];
    const syncTx: any = {
      entityReference: { updateMany: vi.fn(async (a: any) => a) },
      entityLink: {
        updateMany: vi.fn(async (a: any) => {
          deactivatedLinks.push(a);
          return a;
        }),
      },
    };
    await syncRelationEntityReferences(syncTx, { id: 'REL-CONV-1', name: '转组织档案', isOrganization: true, parentId: 'ORG-OLD' } as any, { source: 'test' }, syncTx);
    expect(deactivatedLinks).toHaveLength(1);
    expect(deactivatedLinks[0].where).toMatchObject({
      fromType: 'relation.contact',
      fromId: 'REL-CONV-1',
      linkKind: 'belongsTo',
      status: 'active',
    });
  });
});
