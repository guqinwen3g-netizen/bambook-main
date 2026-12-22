import { describe, expect, it } from 'vitest';
import { buildAuthTokenPayload, buildLoadedAuthTokenPayload, deriveIsDepartmentHead } from './tokenHelpers';
import { resolveAssistantRoleFromActor } from '../mist/assistant';
import { computeDailyBriefScopeHash } from '../mist/dailyBrief';

describe('Wave 6 P2-2: isDepartmentHead 统一派生与公司隔离', () => {
  const companyA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const companyB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it('deriveIsDepartmentHead 与 buildAuthTokenPayload 仅在当前公司维度下派生 isDepartmentHead', () => {
    const user = {
      id: 'u-head-1',
      displayName: '部门负责人',
      status: 'active',
      deletedAt: null,
      primaryDeptId: 'dept-a',
      primaryDepartment: { id: 'dept-a', companyId: companyA, headId: 'u-head-1', name: '成衣一部' },
      roles: [
        {
          roleId: 'role-custom-a',
          departmentId: 'dept-a',
          department: { id: 'dept-a', companyId: companyA, headId: 'u-head-1' },
          role: {
            id: 'role-custom-a',
            companyId: companyA,
            code: 'custom-sales',
            permissions: [{ permission: { scope: 'orders:approve:change_delivery' } }],
          },
        },
        {
          roleId: 'role-custom-b',
          departmentId: 'dept-b',
          department: { id: 'dept-b', companyId: companyB, headId: 'someone-else' },
          role: {
            id: 'role-custom-b',
            companyId: companyB,
            code: 'custom-sales',
            permissions: [{ permission: { scope: 'orders:read' } }],
          },
        },
      ],
    };

    expect(deriveIsDepartmentHead(user)).toBe(true);

    const payloadA = buildAuthTokenPayload(user, companyA);
    expect(payloadA.isDepartmentHead).toBe(true);
    expect(resolveAssistantRoleFromActor(payloadA)).toBe('sales_manager');

    // 切到公司 B（非负责人部门）时不得泄露公司 A 的 isDepartmentHead
    const payloadB = buildAuthTokenPayload(user, companyB);
    expect(payloadB.isDepartmentHead).toBeUndefined();

    // scopeHash 随 isDepartmentHead 变化而区分
    expect(computeDailyBriefScopeHash({ ...payloadB, isDepartmentHead: true }, 'zh-CN'))
      .not.toBe(computeDailyBriefScopeHash(payloadB, 'zh-CN'));
  });

  it('buildLoadedAuthTokenPayload 保留公司内 isDepartmentHead，平台无公司视图不携带 isDepartmentHead', async () => {
    const user = {
      id: 'u-head-2',
      displayName: '主管',
      status: 'active',
      deletedAt: null,
      platformRole: 'platform_admin',
      primaryDeptId: 'dept-a',
      primaryDepartment: { id: 'dept-a', companyId: companyA, headUserId: 'u-head-2' },
      roles: [
        {
          roleId: 'r-a',
          departmentId: 'dept-a',
          department: { id: 'dept-a', companyId: companyA, headUserId: 'u-head-2' },
          role: { id: 'r-a', companyId: companyA, code: 'role-sales', permissions: [{ permission: { scope: 'orders:read' } }] },
        },
      ],
    };
    const fakePrisma = {
      companyMembership: { findFirst: async () => ({ status: 'active' }) },
      company: { findFirst: async () => ({ id: companyA, status: 'active' }) },
      userPermissionOverrides: { findMany: async () => [] },
    } as any;

    const loadedCompany = await buildLoadedAuthTokenPayload(fakePrisma, user, companyA);
    expect(loadedCompany.isDepartmentHead).toBe(true);

    const loadedPlatformOnly = await buildLoadedAuthTokenPayload(fakePrisma, user, null);
    expect(loadedPlatformOnly.platformOnly).toBe(true);
    expect(loadedPlatformOnly.isDepartmentHead).toBeUndefined();
  });
});
