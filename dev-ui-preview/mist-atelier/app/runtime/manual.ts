import { BAMBOOK_PUBLIC_ORIGINS } from '../../../../server/src/shared/bambookPublicOrigins';

export const MANUAL_ROLE_KEYS = ['sales', 'procurement', 'production_qc', 'logistics', 'finance', 'admin'] as const;
export type ManualRoleKey = (typeof MANUAL_ROLE_KEYS)[number];
const MANUAL_ROLE_SET = new Set<string>(MANUAL_ROLE_KEYS);

export interface ManualRoleSubject {
  role?: string | null;
  roles?: readonly string[] | null;
  roleIds?: readonly string[] | null;
  roleLabels?: ReadonlyArray<{ id?: string | null; name?: string | null }> | null;
  permissions?: readonly string[] | null;
  platformRole?: string | null;
  department?: string | null;
}

export function normalizeManualRole(value: string | null | undefined): ManualRoleKey | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase().replace(/-/g, '_');
  return MANUAL_ROLE_SET.has(normalized) ? (normalized as ManualRoleKey) : null;
}

function hasAnyToken(tokens: readonly string[], pattern: RegExp): boolean {
  return tokens.some(token => pattern.test(token));
}

/**
 * 根据当前登录用户的 role / roleLabels / permissions 推导离线手册默认岗位主页：
 * 财务 -> finance，管理员/总经理 -> admin，船务 -> logistics，QC/生产 -> production_qc，采购 -> procurement，业务 -> sales。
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

  if (hasAnyToken(roleTokens, /\b(finance|accountant|accounting|cashier|treasury)\b|财务|会计|出纳/)) return 'finance';
  if (hasAnyToken(roleTokens, /\b(owner|admin|super_admin|platform_admin|ceo|gm)\b|管理员|总经理|老板|总裁/)) return 'admin';
  if (hasAnyToken(roleTokens, /\b(logistics|shipping|shipment|customs|doc|document|documentation)\b|船务|单证|报关|储运|物流|后勤/)) return 'logistics';
  if (hasAnyToken(roleTokens, /\b(production_qc|qc|qa|quality|production|inspector|inspection)\b|质检|生产|跟厂/)) return 'production_qc';
  if (hasAnyToken(roleTokens, /\b(procurement|purchasing|purchase|buyer|sourcing)\b|采购|跟单/)) return 'procurement';
  if (hasAnyToken(roleTokens, /\b(sales|salesperson|merchandiser|account_manager)\b|业务|销售/)) return 'sales';

  const permissions = (subject.permissions ?? [])
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim().toLowerCase());

  if (permissions.length) {
    if (hasAnyToken(permissions, /^(\*|admin:|roles:|users:|settings:|company:write|company:manage|permissions:)/)) return 'admin';
    const hasFinanceScope = hasAnyToken(
      permissions,
      /^(finance|accounting|settlements|tax_refund|receivables|payables):|^(vouchers|payments|invoices):(write|approve|reconcile)/,
    ) || (permissions.includes('invoices:read') && permissions.includes('vouchers:read'));
    if (hasFinanceScope) return 'finance';
    if (hasAnyToken(permissions, /^(shipments|shipping|logistics|customs|documents|lc):/)) return 'logistics';
    if (hasAnyToken(permissions, /^(qc|quality|inspections|production|samples:qc)/)) return 'production_qc';
    if (hasAnyToken(permissions, /^(procurement|purchasing|purchase|purchase_orders|subcontract|suppliers:write)/)) return 'procurement';
    if (hasAnyToken(permissions, /^(orders|quotes|quotations|customers|relations|pricing|samples|sales):/)) return 'sales';
  }

  const department = typeof subject.department === 'string' ? subject.department.trim().toLowerCase() : '';
  if (department) {
    if (/财务|会计|出纳|finance/.test(department)) return 'finance';
    if (/船务|单证|报关|物流|储运|后勤|logistics|shipping/.test(department)) return 'logistics';
    if (/qc|质检|品控|生产|production/.test(department)) return 'production_qc';
    if (/采购|跟单|procurement|purchasing/.test(department)) return 'procurement';
    if (/业务|销售|外贸|内销|sales/.test(department)) return 'sales';
    if (/总经办|管理|行政|admin/.test(department)) return 'admin';
  }

  if (hasAnyToken(roleTokens, /\bmanager\b|主管|经理/)) return 'sales';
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
