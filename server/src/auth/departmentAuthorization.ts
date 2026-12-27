import { departmentBusinessAttributes } from '../hr/departmentBusinessAttributes';
import { SYSTEM_ROLE_IDS, systemRoleCode } from '../_shared/rolePermissionMatrix';

/** Department eligibility constrains an existing action grant; it never creates one. */
export function departmentAuthorization(user: any, roleIds: string[], grantedPermissions: string[], explicitCompanyId?: string | null) {
  const inferredRoleCompanyId = Array.isArray(user?.roles)
    ? user.roles.find((r: any) => roleIds.includes(r.roleId) && r.role?.companyId)?.role?.companyId
    : undefined;
  const companyId = explicitCompanyId !== undefined
    ? (explicitCompanyId || undefined)
    : (roleIds.find(id => id.includes('@'))?.split('@')[1] ?? inferredRoleCompanyId);
  const department = !companyId ? user.primaryDepartment : user.roles?.find((r: any) => roleIds.includes(r.roleId) && r.department?.companyId === companyId)?.department ?? (user.primaryDepartment?.companyId === companyId ? user.primaryDepartment : null);
  const businessAttributes = departmentBusinessAttributes(department);
  // 公司角色 id 带 `@<companyId>` 后缀，按角色码判断是否为老板。
  const globalBusinessScope = roleIds.some(id => systemRoleCode(id) === SYSTEM_ROLE_IDS.SUPER_ADMIN);
  const has = (...attributes: string[]) => globalBusinessScope || attributes.some(attribute => businessAttributes.includes(attribute as any));
  const permissions = grantedPermissions.filter(scope => {
    if (globalBusinessScope) return true;
    if (scope === 'orders:write' || scope === 'orders:delete' || scope === 'products:write') return has('fabric_business', 'garment_business');
    if (scope === 'qc:inspect') return has('fabric_qc', 'garment_qc');
    // Business staff may arrange inspections; professional signing still requires qc:inspect.
    if (scope === 'qc:write') return has('fabric_business', 'garment_business', 'fabric_qc', 'garment_qc');
    if (scope === 'qc:fabric_chain:write') return has('fabric_business', 'fabric_qc');
    if (scope === 'qc:garment_chain:write') return has('garment_business', 'garment_qc');
    if (scope === 'shipments:write' || scope === 'customs:write') return has('logistics');
    // Recording the customs-cleared fact belongs to logistics/documentation staff only.
    if (scope === 'customs:clear') return has('logistics');
    // The logistics duty marker only routes hand-over work; it follows the same department as the work itself.
    if (scope === 'logistics:handle') return has('logistics');
    // Payment requests and business approvals belong to their original role gates.
    if (/^(invoices|vouchers):write$/.test(scope)) return has('finance');
    return true;
  });
  return { businessAttributes, globalBusinessScope, grantedPermissions, permissions };
}
