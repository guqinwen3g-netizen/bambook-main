import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAuthService } from '../auth/service';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { createAdminRouter } from '../admin/route';
import { createPlatformRouter } from '../platform/route';
import { createOrderMainApprovalService } from '../orders/orderMainApprovalService';
import { createMistState, applyMistCommand, type MistCommand, type MistContext } from '../shared/mistWorkspace';
import { quotationCostingTarget } from '../shared/mistQuotationCosting';
import { ACCOUNTS, monthlyVouchers } from '../shared/mistVoucherExport';
import { fixture } from './__tests__/professionalFulfillment';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const BOSS_ROLE_ID = `role-super-admin@${COMPANY_ID}`;
const SALES_ROLE_ID = `role-sales@${COMPANY_ID}`;

describe('Wave K backend ERP, voucher, HR & admin regression guards', () => {
  it('[K2 P0-1 & P1-3] enforces active actor, admin protection, LAST_OWNER/LAST_ADMIN, cleanup on resign, and left-member profile archive', async () => {
    const state = {
      actorStatus: 'suspended' as 'active' | 'suspended',
      actorRoleId: BOSS_ROLE_ID,
      targetRoleId: SALES_ROLE_ID,
      targetMemberStatus: 'active' as 'active' | 'suspended' | 'left',
      targetEmploymentStatus: 'Regular',
      administrators: ['admin-1'] as string[],
      otherCount: 0,
      overridesDeactivated: 0,
      companySettingsUpdated: null as any,
      profileDeletedAt: null as bigint | null,
    };

    const tx: any = {
      $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
      company: {
        findUnique: vi.fn(async () => ({
          id: COMPANY_ID,
          status: 'active',
          seatLimit: null,
          settings: { administratorIds: [...state.administrators] },
        })),
        update: vi.fn(async ({ data }: any) => {
          state.companySettingsUpdated = data.settings;
          if (Array.isArray(data.settings?.administratorIds)) {
            state.administrators = [...data.settings.administratorIds];
          }
          return { id: COMPANY_ID, settings: data.settings };
        }),
      },
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => {
          const uid = where.companyId_userId.userId;
          if (uid === 'actor-1') {
            return {
              companyId: COMPANY_ID,
              userId: 'actor-1',
              status: state.actorStatus,
              user: {
                id: 'actor-1',
                status: 'active',
                deletedAt: null,
                primaryDeptId: null,
                metadata: null,
                roles: [{ roleId: state.actorRoleId, departmentId: null, role: { id: state.actorRoleId, companyId: COMPANY_ID, code: state.actorRoleId.split('@')[0], name: '岗位' }, department: null }],
              },
            };
          }
          return {
            companyId: COMPANY_ID,
            userId: uid,
            status: state.targetMemberStatus,
            user: {
              id: uid,
              status: 'active',
              deletedAt: null,
              primaryDeptId: null,
              metadata: null,
              roles: [{ roleId: state.targetRoleId, departmentId: null, role: { id: state.targetRoleId, companyId: COMPANY_ID, code: state.targetRoleId.split('@')[0], name: '岗位' }, department: null }],
            },
          };
        }),
        count: vi.fn(async () => state.otherCount),
        update: vi.fn(async () => ({})),
      },
      employeeProfile: {
        findUnique: vi.fn(async ({ where }: any) => ({
          id: 'prof-1',
          companyId: COMPANY_ID,
          userId: where.companyId_userId.userId,
          hireDate: '2026-01-01',
          employmentStatus: state.targetEmploymentStatus,
          deletedAt: state.profileDeletedAt,
        })),
        update: vi.fn(async ({ data }: any) => {
          if (data.employmentStatus) state.targetEmploymentStatus = data.employmentStatus;
          if (data.deletedAt) state.profileDeletedAt = data.deletedAt;
          return {};
        }),
      },
      employmentEvent: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: any) => data),
      },
      userAccount: { update: vi.fn(async () => ({})) },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      team: { updateMany: vi.fn(async () => ({ count: 0 })) },
      department: { updateMany: vi.fn(async () => ({ count: 0 })) },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 0 })) },
      userPermissionOverrides: {
        updateMany: vi.fn(async () => {
          state.overridesDeactivated += 1;
          return { count: 1 };
        }),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(tx)) };
    const svc = createCompanyEmploymentService(prisma, COMPANY_ID, 'actor-1', { canAssignJobs: true });

    // 1. Suspended actor cannot perform HR writes even inside lock
    await expect(svc.recordEmploymentEvent('actor-1', {
      userId: 'staff-1', type: 'Resign', effectiveDate: '2026-10-10',
    })).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // 2. Non-admin HR cannot suspend/resign a company administrator
    state.actorStatus = 'active';
    state.actorRoleId = SALES_ROLE_ID;
    await expect(svc.recordEmploymentEvent('actor-1', {
      userId: 'admin-1', type: 'Suspend', effectiveDate: '2026-10-10',
    })).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // 3. Last active SUPER_ADMIN cannot be suspended/resigned
    state.actorRoleId = BOSS_ROLE_ID;
    state.targetRoleId = BOSS_ROLE_ID;
    state.otherCount = 0;
    await expect(svc.recordEmploymentEvent('actor-1', {
      userId: 'boss-2', type: 'Resign', effectiveDate: '2026-10-10',
    })).rejects.toMatchObject({ code: 'LAST_OWNER', statusCode: 409 });

    // 4. Last active administrator cannot be resigned when no other admin/owner exists
    state.targetRoleId = SALES_ROLE_ID;
    state.otherCount = 0;
    await expect(svc.recordEmploymentEvent('actor-1', {
      userId: 'admin-1', type: 'Resign', effectiveDate: '2026-10-10',
    })).rejects.toMatchObject({ code: 'LAST_OWNER', statusCode: 409 });

    // 5. Resigning a company administrator when another admin/owner exists deactivates overrides and removes administratorIds
    state.otherCount = 1;
    await svc.recordEmploymentEvent('actor-1', {
      userId: 'admin-1', type: 'Resign', effectiveDate: '2026-10-10',
    });
    expect(state.overridesDeactivated).toBe(1);
    expect(state.companySettingsUpdated?.administratorIds).toEqual([]);

    // 6. Left + Resigned profile can be archived cleanly (no 404 USER_NOT_FOUND)
    state.targetMemberStatus = 'left';
    state.targetEmploymentStatus = 'Resigned';
    await expect(svc.deleteProfile('admin-1')).resolves.toEqual({ deleted: true });
    expect(state.profileDeletedAt).not.toBeNull();
  });

  it('[K2 P1-3] platform member removal marks non-resigned EmployeeProfile as Resigned and appends Resign EmploymentEvent', async () => {
    const updates: any[] = [];
    const createdEvents: any[] = [];
    const tx: any = {
      $queryRawUnsafe: vi.fn(async () => [{ id: COMPANY_ID }]),
      companyMember: {
        findUnique: vi.fn(async () => ({ companyId: COMPANY_ID, userId: 'u-emp', status: 'active' })),
        count: vi.fn(async () => 2),
        update: vi.fn(async () => ({})),
      },
      userRole: { findFirst: vi.fn(async () => null), deleteMany: vi.fn(async () => ({ count: 1 })) },
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, settings: { administratorIds: [] } })), update: vi.fn(async () => ({})) },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any = {}) => (
          where?.id === 'plat-1'
            ? { id: 'plat-1', status: 'active', deletedAt: null, platformRole: 'platform_admin', companyMembers: [], roles: [] }
            : { id: 'u-emp', metadata: null, primaryDeptId: null, primaryDepartment: null }
        )),
        update: vi.fn(async () => ({})),
      },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      team: { updateMany: vi.fn(async () => ({ count: 0 })) },
      department: { updateMany: vi.fn(async () => ({ count: 0 })) },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 0 })) },
      userPermissionOverrides: { updateMany: vi.fn(async () => ({ count: 0 })) },
      employeeProfile: {
        findUnique: vi.fn(async () => ({
          id: 'prof-emp', companyId: COMPANY_ID, userId: 'u-emp', hireDate: '2026-01-01', employmentStatus: 'Regular', deletedAt: null,
        })),
        update: vi.fn(async (args: any) => { updates.push(args); return {}; }),
      },
      employmentEvent: {
        create: vi.fn(async ({ data }: any) => { createdEvents.push(data); return data; }),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const prisma: any = {
      $transaction: vi.fn(async (fn: any) => fn(tx)),
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'plat-1', status: 'active', deletedAt: null, platformRole: 'platform_admin', metadata: null,
        })),
      },
    };
    const app = express();
    app.use(express.json());
    app.use('/api/platform', createPlatformRouter({ prisma }));
    const platToken = createAuthService().signToken({
      userId: 'plat-1', displayName: '平台管理员', roles: [], permissions: [], departmentIds: [], platformRole: 'platform_admin',
    } as any);
    const res = await request(app)
      .delete(`/api/platform/companies/${COMPANY_ID}/members/u-emp`)
      .set('Authorization', `Bearer ${platToken}`);
    expect(res.status).toBe(200);
    expect(updates).toEqual([expect.objectContaining({ where: { id: 'prof-emp' }, data: { employmentStatus: 'Resigned' } })]);
    expect(createdEvents).toEqual([expect.objectContaining({ companyId: COMPANY_ID, userId: 'u-emp', type: 'Resign', fromStatus: 'Regular', toStatus: 'Resigned' })]);
  });

  it('[K2 P0-2 & P2-1] voucher export suppresses input VAT on non-deductible bills and splits multi-kind bills proportionally', () => {
    const ctx: MistContext = { id: () => 'vk', now: '2026-10-15T04:00:00Z', actorId: 'fin', actorName: '林舒' };
    const state = createMistState(ctx, 'empty');
    state.fxPeriodRates = [
      { id: 'fx-09', code: 'FXM-09', month: '2026-09', currency: 'USD', rate: '7.10', source: '央行', createdAt: ctx.now, actor: '林舒' },
      { id: 'fx-10', code: 'FXM-10', month: '2026-10', currency: 'USD', rate: '7.20', source: '央行', createdAt: ctx.now, actor: '林舒' },
    ];
    state.fulfillment.purchases.push(
      { id: 'po-mat', code: 'PO-MAT', orderId: 'o1', lineId: 'l1', supplierId: 's1', supplier: '面辅料商', kind: 'material', item: '面料', quantity: 100, unit: 'm', price: 10, currency: 'CNY', due: '2026-10-20', state: 'approved', note: '', fileIds: [] } as any,
      { id: 'po-proc', code: 'PO-PROC', orderId: 'o1', lineId: 'l1', supplierId: 's1', supplier: '面辅料商', kind: 'processing', item: '加工费', quantity: 100, unit: 'pcs', price: 20, currency: 'CNY', due: '2026-10-20', state: 'approved', note: '', fileIds: [] } as any,
    );
    state.payables!.bills.push(
      // Non-deductible vat-general bill with taxAmount > 0 -> full amount to 1403, ZERO 2221.01.01
      {
        id: 'b-gen', code: 'AP-GEN-1', supplierId: 's1', supplier: '面辅料商', invoiceNo: 'GEN-1',
        invoiceDate: '2026-10-05', invoiceType: 'vat-general', currency: 'CNY', amount: 1130, taxAmount: 130, taxRate: '13%',
        lines: [{ purchaseId: 'po-mat', purchaseCode: 'PO-MAT', kind: 'material', amount: 1130 }],
        terms: [], due: '2026-10-30', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '林舒',
      },
      // Commercial invoice with taxAmount > 0 -> full amount to 1408, ZERO 2221.01.01
      {
        id: 'b-com', code: 'AP-COM-1', supplierId: 's1', supplier: '面辅料商', invoiceNo: 'COM-1',
        invoiceDate: '2026-10-06', invoiceType: 'commercial', currency: 'CNY', amount: 565, taxAmount: 65, taxRate: '13%',
        lines: [{ purchaseId: 'po-proc', purchaseCode: 'PO-PROC', kind: 'processing', amount: 565 }],
        terms: [], due: '2026-10-30', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '林舒',
      },
      // Multi-kind merged vat-special bill (material 1000 + processing 2000, tax 345.13 -> net 2654.87 split 1:2)
      {
        id: 'b-mix', code: 'AP-MIX-1', supplierId: 's1', supplier: '面辅料商', invoiceNo: 'MIX-1',
        invoiceDate: '2026-10-08', invoiceType: 'vat-special', currency: 'CNY', amount: 3000, taxAmount: 345.13, taxRate: '13%',
        lines: [
          { purchaseId: 'po-mat', purchaseCode: 'PO-MAT', kind: 'material', amount: 1000 },
          { purchaseId: 'po-proc', purchaseCode: 'PO-PROC', kind: 'processing', amount: 2000 },
        ],
        terms: [], due: '2026-10-30', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '林舒',
      },
    );

    const oct = monthlyVouchers(state, '2026-10');
    // Every voucher balanced
    for (const no of new Set(oct.map(l => l.no))) {
      const voucher = oct.filter(l => l.no === no);
      const dr = voucher.reduce((s, l) => s + Math.round((l.debit || 0) * 100), 0);
      const cr = voucher.reduce((s, l) => s + Math.round((l.credit || 0) * 100), 0);
      expect(dr).toBe(cr);
    }

    // 1. vat-general & commercial book full amount without input VAT
    const genLines = oct.filter(l => l.source === 'AP-GEN-1');
    expect(genLines.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.rawMaterial[0], 1130, null],
      [ACCOUNTS.payable[0], null, 1130],
    ]);
    const comLines = oct.filter(l => l.source === 'AP-COM-1');
    expect(comLines.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.outsourcedProcessing[0], 565, null],
      [ACCOUNTS.payable[0], null, 565],
    ]);

    // 2. Multi-kind bill splits 2654.87 into 1403 (884.96) + 1408 (1769.91) + 2221.01.01 (345.13) = 3000
    const mixLines = oct.filter(l => l.source === 'AP-MIX-1');
    expect(mixLines.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.rawMaterial[0], 884.96, null],
      [ACCOUNTS.outsourcedProcessing[0], 1769.91, null],
      [ACCOUNTS.inputVat[0], 345.13, null],
      [ACCOUNTS.payable[0], null, 3000],
    ]);
  });

  it('[K2 P1-1] saveCompanyAccountAssignment enforces LAST_OWNER even for platform admin and re-verifies actor SUPER_ADMIN inside lock', async () => {
    const makeTx = (opts: { otherOwners: number; actorOwnerRole: { id: string } | null; actorMemberStatus?: string }) => ({
      $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => ({
          id: where.id, displayName: '用户', email: 'u@example.test', status: 'active', deletedAt: null,
          platformRole: where.id === 'plat-1' ? 'platform_admin' : null,
        })),
        update: vi.fn(async () => ({})),
      },
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => ({
          companyId: COMPANY_ID,
          userId: where.companyId_userId.userId,
          status: where.companyId_userId.userId === 'actor-boss' ? (opts.actorMemberStatus ?? 'active') : 'active',
          user: { status: 'active', deletedAt: null },
        })),
        count: vi.fn(async () => opts.otherOwners),
      },
      userRole: {
        findMany: vi.fn(async () => [{ roleId: BOSS_ROLE_ID, departmentId: null }]),
        findFirst: vi.fn(async () => opts.actorOwnerRole),
        deleteMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async ({ data }: any) => data),
      },
      role: { findMany: vi.fn(async ({ where }: any) => where.id.in.map((id: string) => ({ id, companyId: COMPANY_ID, code: id.split('@')[0] }))) },
      department: { findFirst: vi.fn(async () => ({ id: 'dept-1', companyId: COMPANY_ID, status: 'active', parentId: 'root' })) },
      employeeProfile: { findFirst: vi.fn(async () => null) },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      team: { updateMany: vi.fn(async () => ({ count: 0 })) },
      auditLog: { create: vi.fn(async () => ({})) },
    });

    // Platform admin demoting sole owner -> 409 LAST_OWNER
    const txLast = makeTx({ otherOwners: 0, actorOwnerRole: null });
    await expect(saveCompanyAccountAssignment({ $transaction: (fn: any) => fn(txLast) } as any, {
      companyId: COMPANY_ID, userId: 'boss-1', actorId: 'plat-1', actorIsOwner: true, actorIsPlatform: true,
      roles: [SALES_ROLE_ID], departmentId: 'dept-1',
    })).rejects.toMatchObject({ statusCode: 409, code: 'LAST_OWNER' });

    // Non-platform actor whose SUPER_ADMIN role was concurrently revoked -> 403 FORBIDDEN
    const txStaleActor = makeTx({ otherOwners: 2, actorOwnerRole: null });
    await expect(saveCompanyAccountAssignment({ $transaction: (fn: any) => fn(txStaleActor) } as any, {
      companyId: COMPANY_ID, userId: 'boss-2', actorId: 'actor-boss', actorIsOwner: true, actorIsPlatform: false,
      roles: [SALES_ROLE_ID], departmentId: 'dept-1',
    })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('[K2 P1-4] QC disposition blocks rework/concession/decision on closed production branch and caps cumulative chargeback amount & count', () => {
    const f = fixture();
    const { productionId, purchaseId } = f.released();
    f.receiveAndComplete(productionId, purchaseId);
    const taskId = f.productionTask(productionId);
    f.report(taskId, 'reject');
    f.state.files.push({ id: 'ev-1', name: 'ok.pdf', mimeType: 'application/pdf', size: 1, storageKey: 'k/1', createdAt: f.context.now });
    const run = (cmd: MistCommand, actorId = 'sales') => {
      const r = applyMistCommand(f.state, cmd, { ...f.context, actorId, actorName: actorId });
      Object.assign(f.state, r.state);
      return r.result;
    };

    // Open chargebacks capped at 20 per purchase (prevents permanent 50-item settlement deadlock)
    for (let i = 0; i < 20; i += 1) {
      run({ type: 'fulfillment.qc.dispose', payload: { id: taskId, kind: 'chargeback', note: `扣款 ${i + 1}`, amount: 1 } });
    }
    expect(() => run({ type: 'fulfillment.qc.dispose', payload: { id: taskId, kind: 'chargeback', note: '超出20条', amount: 1 } })).toThrow('待结算质量扣款已达上限（20 条）');

    // Submit concession, then close production branch -> concession decision and rework both blocked
    const { dispositionId } = run({ type: 'fulfillment.qc.dispose', payload: { id: taskId, kind: 'concession', note: '让步', scope: '局部', customerEvidence: '邮件同意', fileIds: ['ev-1'] } }) as any;
    const branch = f.state.productions.find(p => p.id === productionId)!;
    branch.closed = { at: f.context.now, actor: '主管', reason: '取消分支' } as any;
    expect(() => run({ type: 'fulfillment.qc.concession.decide', payload: { id: dispositionId, decision: 'approved', note: '批准' } }, 'reviewer')).toThrow('生产分支已关闭');
    expect(() => run({ type: 'fulfillment.qc.dispose', payload: { id: taskId, kind: 'rework', note: '返工', due: '2026-10-20' } })).toThrow('生产分支已关闭');
  });

  it('[K2 P1-5 & P1-6] admin role permission route blocks SUPER_ADMIN mutation, caps batch arrays, and order approval authority rejects >200 userIds', async () => {
    const roleLookup = vi.fn(async ({ where }: any) => (
      where.id === BOSS_ROLE_ID
        ? { id: BOSS_ROLE_ID, companyId: COMPANY_ID, name: '总经理', code: 'role-super-admin', isSystem: true, updatedAt: new Date() }
        : { id: SALES_ROLE_ID, companyId: COMPANY_ID, name: '业务员', code: 'role-sales', isSystem: true, updatedAt: new Date() }
    ));
    const prisma: any = {
      role: { findUnique: roleLookup, findFirst: roleLookup },
      permission: { findMany: vi.fn(async () => []) },
      $transaction: vi.fn(),
    };
    const app = express();
    app.use(express.json());
    app.use('/api/admin', createAdminRouter({ prisma }));
    const ownerToken = createAuthService().signToken({
      userId: 'owner-1', displayName: '总经理', companyId: COMPANY_ID, roles: ['owner'], permissions: ['*'], departmentIds: [],
    } as any);

    // 1. SUPER_ADMIN role permissions cannot be mutated
    const bossRes = await request(app)
      .patch(`/api/admin/roles/${encodeURIComponent(BOSS_ROLE_ID)}/permissions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ removePermissions: ['orders:read'] });
    expect(bossRes.status).toBe(409);
    expect(bossRes.body.error).toBe('SYSTEM_ROLE');

    // 2. Oversized permissions arrays (>500) rejected cleanly before tx
    const tooManyPerms = Array.from({ length: 501 }, (_, i) => `perm:${i}`);
    const addOverflow = await request(app)
      .patch(`/api/admin/roles/${encodeURIComponent(SALES_ROLE_ID)}/permissions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ addPermissions: tooManyPerms });
    expect(addOverflow.status).toBe(400);

    // 3. Oversized order-approval-authorities userIds (>200) rejected
    const tooManyUsers = Array.from({ length: 201 }, (_, i) => `u-${i}`);
    const authRes = await request(app)
      .put('/api/admin/order-approval-authorities/fabric')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ userIds: tooManyUsers });
    expect(authRes.status).toBe(400);

    const approvalSvc = createOrderMainApprovalService(prisma);
    await expect(approvalSvc.replaceAuthorityConfig({
      businessLine: 'fabric',
      userIds: tooManyUsers,
      actorId: 'owner-1',
      companyId: COMPANY_ID,
    })).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
  });

  it('[K2 P2-2] quotation submit approval detail labels proposedPrice with converted target currency and unit', () => {
    const ctx: MistContext = {
      id: (() => { let n = 0; return () => `mk-${++n}`; })(),
      now: '2026-10-15T04:00:00Z',
      actorId: 'sales-1',
      actorName: '顾言',
      authority: { businessReviewerIds: ['mgr-1'] },
    };
    const state = createMistState(ctx, 'empty');
    state.customers.push({ id: 'c1', code: 'C01', name: '测试客户', ownerId: 'sales-1' } as any);
    state.market.suppliers.push({ id: 's1', code: 'S01', name: '测试织厂', role: 'manufacturer' } as any);
    state.market.quotations.push({
      id: 'q1', code: 'QT-01', customerId: 'c1', currency: 'USD', deliveryTerms: 'FOB', paymentTerms: 'TT30',
      validUntil: '2026-12-31', status: 'Draft', total: '1000', fileIds: [], updatedAt: ctx.now,
      lines: [{ id: 'ql-1', name: '真丝面料', style: 'ST-01', qty: '100', unit: 'yd', price: '10', amount: '1000', cost: '' }],
    } as any);

    const q = state.market.quotations[0]!;
    const line = q.lines[0]!;
    const saved = applyMistCommand(state, {
      type: 'market.quotation.costing.save',
      payload: {
        quotationId: 'q1',
        lineId: 'ql-1',
        expectedTarget: quotationCostingTarget(q, line),
        applyPrice: true,
        input: {
          mode: 'supplier',
          supplierId: 's1',
          currency: 'CNY',
          unit: 'm',
          sourceSpecification: '100% 桑蚕丝 16姆米',
          supplierPrice: '35',
          sourceDate: '2026-10-14',
          sourceTerms: '出厂含税',
          components: [],
          method: 'margin',
          targetPercent: '20',
          proposedPrice: '5.80',
          basis: '工厂书面报盘',
          strategyBasis: '常规出口毛利',
          fileIds: [],
          conversion: {
            currency: 'USD',
            unit: 'yd',
            rate: '0.14',
            unitFactor: '0.9144',
            basis: '当日银行牌价与码米换算',
          },
        },
      },
    } as any, ctx);
    const submitted = applyMistCommand(saved.state, { type: 'market.quotation.submit', payload: { id: 'q1' } }, ctx);
    const detail = submitted.state.market.quotations[0]!.approval!.details.find(d => d.label === '核算依据')!;
    expect(detail.value).toContain('USD/yd');
    expect(detail.value).toMatch(/人工拟报价\s+[0-9.]+\s+USD\/yd/);
    expect(detail.value).not.toMatch(/人工拟报价\s+[0-9.]+\s+CNY\/m/);
  });
});
