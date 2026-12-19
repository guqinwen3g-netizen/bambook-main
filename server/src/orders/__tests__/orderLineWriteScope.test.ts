import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../../auth/service';
import { authorizeOrderLineWrite, currentOrderLineWriteActor } from '../orderLineWriteAccess';
import { runWithCompanyContext } from '../../auth/requestCompanyContext';

// Real current-account, personal-grant and ceiling resolution. Storage only is
// substituted; this suite never creates a PrismaClient or HTTP listener.
const prior: TokenPayload = { userId: 'sales-current', roles: ['owner'], permissions: ['*'], departmentIds: [] };
function storage(scopes = ['orders:write'], roleId = 'role-sales') {
  const user = { id: prior.userId, status: 'active', deletedAt: null as Date | null, primaryDeptId: 'sales-dept',
    // 订单写入须由服装 / 面料业务部门成员持有（部门属性约束现有授权，不另行授予）。
    primaryDepartment: { id: 'sales-dept', status: 'active', parentId: 'company-root', metadata: { businessAttributes: ['garment_business'] } },
    roles: [{ roleId, role: { id: roleId, permissions: scopes.map(scope => ({ permission: { scope } })) } }] };
  const tx = { userAccount: { findFirst: vi.fn(async (): Promise<typeof user | null> => user) }, userPermissionOverrides: { findMany: vi.fn(async () => []) } };
  return { tx, user };
}

describe('current Orders action scopes authorize order-line business work', () => {
  it('allows a current sales account with orders:write to maintain its draft', async () => {
    const f = storage();
    await expect(currentOrderLineWriteActor(f.tx, prior, 'create')).resolves.toMatchObject({
      userId: prior.userId, roles: ['sales'], permissions: ['orders:write'], authorizationLoaded: true,
    });
    expect(f.tx.userAccount.findFirst).toHaveBeenCalledTimes(1);
    expect(f.tx.userPermissionOverrides.findMany).toHaveBeenCalledTimes(1);
  });
  it.each(['update', 'version'] as const)('allows a sales writer to perform %s, including shared fulfillment callers', async action => {
    const f = storage();
    await expect(currentOrderLineWriteActor(f.tx, prior, action)).resolves.toMatchObject({ roles: ['sales'] });
  });
  it('uses an explicit custom-role grant rather than the display role as authority', async () => {
    const f = storage(['orders:write'], 'role-order-operator');
    await expect(currentOrderLineWriteActor(f.tx, prior, 'update')).resolves.toMatchObject({ roles: [], permissions: ['orders:write'] });
  });
  it('orders:write never grants delete', async () => {
    await expect(currentOrderLineWriteActor(storage().tx, prior, 'delete')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('a sales account with an explicit orders:delete grant can delete within the draft boundary', async () => {
    await expect(currentOrderLineWriteActor(storage(['orders:delete']).tx, prior, 'delete')).resolves.toMatchObject({ roles: ['sales'] });
  });
  it.each([{ permissionCeiling: [] }, { permissionCeiling: ['orders:read'] }])('a current grant cannot widen signed credential ceiling $permissionCeiling', async ({ permissionCeiling }) => {
    await expect(currentOrderLineWriteActor(storage().tx, { ...prior, permissionCeiling }, 'update')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('reloads a revoked grant instead of trusting the signed owner role', async () => {
    await expect(currentOrderLineWriteActor(storage(['orders:read']).tx, prior, 'update')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it.each(['inactive', 'deleted', 'absent'])('rejects a current %s account', async state => {
    const f = storage();
    if (state === 'absent') f.tx.userAccount.findFirst.mockResolvedValue(null);
    else if (state === 'inactive') f.user.status = 'inactive';
    else f.user.deletedAt = new Date();
    await expect(currentOrderLineWriteActor(f.tx, prior, 'update')).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED' });
  });
  it('fails closed when current personal grants cannot be loaded', async () => {
    const f = storage(); f.tx.userPermissionOverrides.findMany.mockRejectedValue(Error('grant read failed'));
    await expect(currentOrderLineWriteActor(f.tx, prior, 'update')).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE' });
  });
  it('passes explicit companyId to role reloading and rejects mismatched company context', async () => {
    const COMPANY_A = '00000000-0000-4000-8000-00000000000a';
    const COMPANY_B = '00000000-0000-4000-8000-00000000000b';
    const user = {
      id: prior.userId,
      status: 'active',
      deletedAt: null,
      primaryDeptId: null,
      primaryDepartment: null,
      roles: [
        { roleId: `role-sales@${COMPANY_A}`, departmentId: 'dept-a', department: { id: 'dept-a', companyId: COMPANY_A, status: 'active', parentId: 'root-a', metadata: { businessAttributes: ['fabric_business'] } }, role: { id: `role-sales@${COMPANY_A}`, companyId: COMPANY_A, code: 'role-sales', permissions: [{ permission: { scope: 'orders:read' } }] } },
        { roleId: `role-sales@${COMPANY_B}`, departmentId: 'dept-b', department: { id: 'dept-b', companyId: COMPANY_B, status: 'active', parentId: 'root-b', metadata: { businessAttributes: ['fabric_business'] } }, role: { id: `role-sales@${COMPANY_B}`, companyId: COMPANY_B, code: 'role-sales', permissions: [{ permission: { scope: 'orders:write' } }] } },
      ],
    };
    const tx: any = {
      userAccount: { findFirst: vi.fn(async () => user) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      companyMember: { findFirst: vi.fn(async () => ({ status: 'active', company: { status: 'active' } })) },
    };
    await expect(currentOrderLineWriteActor(tx, { ...prior, companyId: COMPANY_A }, 'update')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(runWithCompanyContext(COMPANY_A, () => currentOrderLineWriteActor(tx, { ...prior, companyId: COMPANY_B }, 'update'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(currentOrderLineWriteActor(tx, { ...prior, companyId: COMPANY_B }, 'update')).resolves.toMatchObject({ companyId: COMPANY_B, permissions: ['orders:write'] });
  });
  it.each([
    ['Apparel', 'fabric_business', 'FORBIDDEN'],
    ['clothing', 'fabric_business', 'FORBIDDEN'],
    ['成衣', 'fabric_business', 'FORBIDDEN'],
    ['服装', 'fabric_business', 'FORBIDDEN'],
    ['面料', 'garment_business', 'FORBIDDEN'],
    ['capsule', 'fabric_business', 'CONFLICT'],
  ] as const)('normalizes order businessLine/type alias %s and enforces %s department attribute', async (alias, attr, expectedCode) => {
    const order = { id: 'ord-alias', ownerId: prior.userId, businessLine: alias, type: alias, status: 'Pending', deletedAt: null };
    const user = {
      id: prior.userId,
      status: 'active',
      deletedAt: null,
      primaryDeptId: 'sales-dept',
      primaryDepartment: { id: 'sales-dept', status: 'active', parentId: 'company-root', metadata: { businessAttributes: [attr] } },
      roles: [{ roleId: 'role-admin', role: { id: 'role-admin', permissions: [{ permission: { scope: 'orders:write' } }] } }],
    };
    const tx: any = {
      userAccount: { findFirst: vi.fn(async () => user), findUnique: vi.fn(async () => user) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      teamMember: { findMany: vi.fn(async () => []) },
      order: { findFirst: vi.fn(async () => order) },
      approvalRequest: { findFirst: vi.fn(async () => null) },
      $queryRaw: vi.fn(async () => [{ id: order.id }]),
    };
    await expect(authorizeOrderLineWrite(tx, order.id, prior, 'update')).rejects.toMatchObject({ code: expectedCode });
  });
  it.each([
    ['Apparel', 'garment_business'],
    ['面料', 'fabric_business'],
  ] as const)('allows matching alias %s for %s department attribute', async (alias, attr) => {
    const order = { id: 'ord-alias-ok', ownerId: prior.userId, businessLine: alias, type: alias, status: 'Pending', deletedAt: null };
    const user = {
      id: prior.userId,
      status: 'active',
      deletedAt: null,
      primaryDeptId: 'sales-dept',
      primaryDepartment: { id: 'sales-dept', status: 'active', parentId: 'company-root', metadata: { businessAttributes: [attr] } },
      roles: [{ roleId: 'role-admin', role: { id: 'role-admin', permissions: [{ permission: { scope: 'orders:write' } }] } }],
    };
    const tx: any = {
      userAccount: { findFirst: vi.fn(async () => user), findUnique: vi.fn(async () => user) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      teamMember: { findMany: vi.fn(async () => []) },
      order: { findFirst: vi.fn(async () => order) },
      approvalRequest: { findFirst: vi.fn(async () => null) },
      $queryRaw: vi.fn(async () => [{ id: order.id }]),
    };
    await expect(authorizeOrderLineWrite(tx, order.id, prior, 'update')).resolves.toMatchObject({ order });
  });
});
