import { BAMBOOK_PUBLIC_ORIGINS } from '../../../../server/src/shared/bambookPublicOrigins';

export const MANUAL_ROLE_KEYS = ['sales', 'sales_manager', 'qc', 'logistics', 'finance', 'admin'] as const;
export type ManualRoleKey = (typeof MANUAL_ROLE_KEYS)[number];
const MANUAL_ROLE_SET = new Set<string>(MANUAL_ROLE_KEYS);
const LEGACY_MANUAL_ROLE_ALIASES: Readonly<Record<string, ManualRoleKey>> = {
  procurement: 'sales',
  production_qc: 'qc',
};

export interface ManualRoleSubject {
  role?: string | null;
  roles?: readonly string[] | null;
  roleIds?: readonly string[] | null;
  roleLabels?: ReadonlyArray<{ id?: string | null; name?: string | null }> | null;
  permissions?: readonly string[] | null;
  permissionCeiling?: readonly string[] | null;
  platformRole?: string | null;
  department?: string | null;
  isDepartmentHead?: boolean | null;
}

export function normalizeManualRole(value: string | null | undefined): ManualRoleKey | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim().toLowerCase().replace(/-/g, '_');
  if (normalized in LEGACY_MANUAL_ROLE_ALIASES) return LEGACY_MANUAL_ROLE_ALIASES[normalized];
  return MANUAL_ROLE_SET.has(normalized) ? (normalized as ManualRoleKey) : null;
}

function hasAnyToken(tokens: readonly string[], pattern: RegExp): boolean {
  return tokens.some(token => pattern.test(token));
}

const SPECIFIC_NON_SALES_MANAGER_TOKEN = /\b(logistics|shipping|shipment|customs|doc|document|documentation|production_qc|qc|qa|quality|inspector|inspection)\b|role-logistics|role-qc|船务|单证|报关|储运|物流|后勤|质检|品控|检验|跟厂/;

function isExplicitSalesManagerRoleToken(token: string): boolean {
  return /\b(sales_manager|sales-manager)\b|role-sales-manager|销售主管|业务主管|面料主管|成衣主管/.test(token);
}

function isSalesManagerRoleToken(token: string): boolean {
  if (SPECIFIC_NON_SALES_MANAGER_TOKEN.test(token)) return false;
  if (isExplicitSalesManagerRoleToken(token) || /\b(dept_head|department_head|team_lead)\b|部门主管|主管/.test(token)) {
    return true;
  }
  return /\bmanager\b/.test(token) && !/\baccount_manager\b/.test(token);
}

/**
 * 根据当前登录用户的 role / roleLabels / permissions / isDepartmentHead 推导离线手册默认岗位主页（真实 6 大岗位）：
 * 统一优先级：admin > finance > sales_manager > logistics > qc > sales。
 */
export function resolveManualRole(subject: ManualRoleSubject | null | undefined): ManualRoleKey | null {
  if (!subject) return null;
  const roleTokens = [
    subject.platformRole,
    subject.role,
    ...(subject.roles ?? []),
    ...(subject.roleIds ?? []),
    ...(subject.roleLabels ?? []).flatMap(item => [item?.id, item?.name]),
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim().toLowerCase());

  const ceiling = Array.isArray(subject.permissionCeiling)
    ? subject.permissionCeiling
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .map(value => value.trim().toLowerCase())
    : null;
  const permissions = (subject.permissions ?? [])
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim().toLowerCase())
    .filter(perm => !ceiling || ceiling.includes('*') || ceiling.includes(perm));
  const hasBusinessApprovalScope = hasAnyToken(permissions, /^(orders|procurement|quotations):approve/);
  const isSalesToken = hasAnyToken(
    roleTokens,
    /\b(sales|salesperson|merchandiser|account_manager|procurement|purchasing|purchase|buyer|sourcing)\b|role-sales|业务|销售|采购|跟单/,
  );

  if (hasAnyToken(roleTokens, /\b(owner|admin|super_admin|platform_admin|ceo|gm)\b|role-admin|role-super-admin|管理员|总经理|老板|总裁/)) return 'admin';
  if (hasAnyToken(roleTokens, /\b(finance|accountant|accounting|cashier|treasury)\b|role-finance|财务|会计|出纳/)) return 'finance';
  if (roleTokens.some(isExplicitSalesManagerRoleToken)) return 'sales_manager';
  if (hasAnyToken(roleTokens, /\b(logistics|shipping|shipment|customs|doc|document|documentation)\b|role-logistics|船务|单证|报关|储运|物流|后勤/)) return 'logistics';
  if (hasAnyToken(roleTokens, /\b(production_qc|qc|qa|quality|inspector|inspection)\b|role-qc|质检|品控|检验员|跟厂/)) return 'qc';
  if (roleTokens.some(isSalesManagerRoleToken)) return 'sales_manager';
  if ((subject.isDepartmentHead === true && hasBusinessApprovalScope) || (isSalesToken && hasBusinessApprovalScope)) return 'sales_manager';
  if (isSalesToken) return 'sales';

  if (permissions.length) {
    if (hasAnyToken(permissions, /^(\*|admin:|roles:|users:|settings:(?!account$)|company:write|company:manage|permissions:)/)) return 'admin';
    const hasFinanceWriteScope = hasAnyToken(
      permissions,
      /^(finance|accounting|settlements|tax_refund|receivables|payables):(write|reconcile|admin)|^(vouchers|payments|invoices):(write|reconcile)|^(vat|tax):write|^tax:approve|^fx:lock/,
    );
    if (hasFinanceWriteScope) return 'finance';
    if (hasBusinessApprovalScope) return 'sales_manager';
    if (hasAnyToken(permissions, /^(logistics:handle|customs:(clear|admin))/)) return 'logistics';
    if (hasAnyToken(permissions, /^qc:(inspect|fabric_chain:write|garment_chain:write)/)) return 'qc';
    if (hasAnyToken(permissions, /^(orders|quotations|procurement|purchasing|purchase|purchase_orders|subcontract|sales):write/)) return 'sales';
    const hasFinanceReadScope = hasAnyToken(
      permissions,
      /^(finance|accounting|settlements|tax_refund|receivables|payables):/,
    ) || (permissions.includes('invoices:read') && permissions.includes('vouchers:read'));
    if (hasFinanceReadScope) return 'finance';
    if (hasAnyToken(permissions, /^(shipments|shipping|logistics|customs|documents|lc):/)) return 'logistics';
    if (hasAnyToken(permissions, /^(qc|quality|inspections|production|samples:qc)/)) return 'qc';
    if (hasAnyToken(permissions, /^(orders|quotes|quotations|customers|relations|pricing|samples|sales|procurement|purchasing|purchase|suppliers:write)/)) return 'sales';
  }

  const department = typeof subject.department === 'string' ? subject.department.trim().toLowerCase() : '';
  if (department) {
    if (/总经办|管理|行政|admin/.test(department)) return 'admin';
    if (/财务|会计|出纳|finance/.test(department)) return 'finance';
    if (/船务|单证|报关|物流|储运|后勤|logistics|shipping/.test(department)) return 'logistics';
    if (/qc|质检|品控|检验|production/.test(department)) return 'qc';
    if (/业务|销售|外贸|内销|采购|跟单|sales|procurement|purchasing/.test(department)) return 'sales';
  }

  if (hasAnyToken(roleTokens, /经理/)) return 'sales_manager';
  return null;
}

/** Web stays at its own application mount; packaged Electron opens the current service's manual. */
export function manualUrl(
  locationHref: string,
  applicationBase = '/',
  apiBase = '',
  role?: ManualRoleKey | null,
): string {
  const normalizedRole = normalizeManualRole(role);
  const hash = normalizedRole ? `#role-${normalizedRole}` : '';
  const current = new URL(locationHref);
  if (current.protocol === 'http:' || current.protocol === 'https:') {
    const base = new URL(applicationBase, current);
    // A CDN asset base must not move the employee manual to another service.
    const pathname = base.origin === current.origin ? base.pathname.replace(/\/?$/, '/') : '/';
    return new URL(pathname + 'manual/' + hash, current.origin).href;
  }
  try {
    const endpoint = new URL(apiBase);
    if (['http:', 'https:'].includes(endpoint.protocol) && !endpoint.username && !endpoint.password) {
      return new URL('/manual/' + hash, endpoint.origin).href;
    }
  } catch { /* Relative API bases have no origin in a packaged renderer. */ }
  return new URL('/manual/' + hash, BAMBOOK_PUBLIC_ORIGINS.company).href;
}
