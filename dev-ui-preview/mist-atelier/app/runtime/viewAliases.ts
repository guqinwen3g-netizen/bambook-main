/**
 * 前端视图别名单一真源（纯函数，零 React / DOM / 服务端依赖）。
 *
 * 约定：
 * - `AGENT_NAVIGATE_VIEW_ALIASES` 仅收录未在 `pageRegistry.tsx` 主路由表中注册的别名
 *   （后端归一化短名、历史旧名、单复数简写与建单别名），统一映射至真实前端规范路由 ID。
 * - `GUIDE_LEGACY_VIEW_ALIASES` 收录仍在 `pageRegistry.tsx` 注册、但需在引导与路径等价比较中
 *   折叠为同一规范键的历史设置页路由（如 `settings`、`system-settings`、`admin-panel`、`workspace-settings`、`account-settings`）。
 *   导航解析 `resolveAgentNavigateTarget` 刻意不改写这组路由，以保留 `platformOnly` 的
 *   `PlatformSettingsPage` 分发以及 `SettingsPage` / `personalSettingsSection` 的分区语义。
 * - 所有目标路由均为 `buildPages(false)` 中的规范路由，且不存在别名环或键与主路由冲突。
 */

export type ParsedViewPath = {
  view: string;
  section?: string;
};

export const AGENT_NAVIGATE_VIEW_ALIASES: Readonly<Record<string, string>> = {
  // 此前 aiGuide.ts 方向相反；前端规范路由为 cockpit / document-center / business-tools。
  home: 'cockpit',
  workbench: 'cockpit',
  documents: 'document-center',
  document: 'document-center',
  doc: 'document-center',
  docs: 'document-center',
  tools: 'business-tools',
  tool: 'business-tools',
  'business-tool': 'business-tools',

  // 此前 aiGuide.ts 遗漏，仅在 WorkspaceApp / uiAgentExecutor 中存在。
  'cost-accounting': 'bom',
  cost: 'bom',
  costing: 'bom',
  boms: 'bom',

  // 建单与子路径精确别名（优先于首段别名匹配）。
  'order-create': 'orders/new',
  'orders/create': 'orders/new',
  'dev-create': 'development/new',
  'development/create': 'development/new',
  'development-detail': 'development/detail',

  // 由 aiGuide.ts 汇入的模块/单复数别名（统一指向真实前端规范路由）。
  'fabric-sourcing': 'development',
  dev: 'development',
  developments: 'development',
  order: 'orders',
  approval: 'approvals',
  notification: 'notifications',
  campaign: 'marketing',
  campaigns: 'marketing',
  lead: 'marketing',
  leads: 'marketing',
  lookbook: 'marketing',
  lookbooks: 'marketing',
  catalog: 'marketing',
  schedule: 'calendar',
  schedules: 'calendar',
  'processing-history': 'mes',
  'fabric-rolls': 'inventory',
  payables: 'payment-vouchers',
  payable: 'payment-vouchers',
  receipts: 'payment-vouchers',
  receipt: 'payment-vouchers',
  payments: 'payment-vouchers',
  payment: 'payment-vouchers',
  voucher: 'payment-vouchers',
  vouchers: 'payment-vouchers',
  settlement: 'payment-vouchers',
  settlements: 'payment-vouchers',
  company: 'company-settings',
  'company-profile': 'company-settings',
  admin: 'company-settings',
  roles: 'company-settings',
  seals: 'company-settings',
  profile: 'account',
  overview: 'dashboard',
  import: 'data-center',
  'data-import': 'data-center',
  product: 'products',
  invoice: 'invoices',
  risk: 'risks',
  claim: 'claims',
  relation: 'relations',
  season: 'seasons',
  show: 'seasons',
  shows: 'seasons',
  production: 'production-board',
  productions: 'production-board',
  qc: 'qc-workbench',
  quality: 'qc-workbench',
  shipment: 'shipments',
  shipping: 'shipments',
  'shipping-plans': 'shipments',
  'fabric-costing': 'pricing',
  price: 'pricing',
  finance: 'payment-vouchers',
  quotation: 'quotations',
  quote: 'quotations',
  quotes: 'quotations',
  customers: 'crm',
  customer: 'crm',
  supplier: 'suppliers',
  vendor: 'suppliers',
  vendors: 'suppliers',
  purchase: 'procurement',
  purchases: 'procurement',
  purchasing: 'procurement',
  po: 'procurement',
  custom: 'customs',
  declaration: 'customs',
  declarations: 'customs',
  rebate: 'customs',
  rebates: 'customs',
  lc: 'customs',
  warehouse: 'inventory',
  warehouses: 'inventory',
  stock: 'inventory',
  sample: 'samples',
  email: 'emails',
  'email-compose': 'emails',
  mail: 'emails',
  mails: 'emails',
  inbox: 'emails',
  organization: 'hr',
  org: 'hr',
  team: 'hr',
  teams: 'hr',
  employee: 'hr',
  employees: 'hr',
  report: 'reports',
};

export const GUIDE_LEGACY_VIEW_ALIASES: Readonly<Record<string, string>> = {
  'account-settings': 'account',
  'workspace-settings': 'company-settings',
  settings: 'company-settings',
  'admin-panel': 'company-settings',
  'system-settings': 'company-settings',
};

export const VIEW_EQUIVALENCE_ALIASES: Readonly<Record<string, string>> = {
  ...AGENT_NAVIGATE_VIEW_ALIASES,
  ...GUIDE_LEGACY_VIEW_ALIASES,
};

function lookupAlias(aliasMap: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(aliasMap, key) ? aliasMap[key] : undefined;
}

/**
 * 拆分 `view` 或 `view:section`：
 * - 拒绝含 `://` 的协议 URL（返回 `null`）。
 * - 去除路径首尾空白及前后连续斜杠（如 `/home`、`//orders`、`documents/`）。
 * - 路径部分为空（如 `""`、`"   "`、`":plans"`、`"///"`）时返回 `null`。
 */
export function splitViewAndSection(rawView: string): ParsedViewPath | null {
  const trimmed = String(rawView ?? '').trim();
  if (!trimmed || trimmed.includes('://')) return null;
  const colonIdx = trimmed.indexOf(':');
  const rawPath = (colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed).trim().replace(/^\/+|\/+$/g, '');
  const section = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() || undefined : undefined;
  if (!rawPath) return null;
  return section ? { view: rawPath, section } : { view: rawPath };
}

/**
 * 按「先精确子路径别名（如 `orders/create`、`development/create`），再首段别名」映射路径。
 * 使用 own-property 查找避免命中 `constructor` / `__proto__` / `toString` 等原型属性。
 * 大小写策略：
 * - `lowercaseTail: false`（用于导航）仅将匹配到的别名或首段转小写，保留尾段原大小写（如 `orders/ORD-100`）；
 * - `lowercaseTail: true`（用于到达对比与引导归一化）将首段与全部尾段统一转小写。
 */
function mapViewPath(
  rawPath: string,
  aliasMap: Readonly<Record<string, string>>,
  options: { lowercaseTail?: boolean } = {},
): string {
  const cleaned = rawPath.trim().replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase();
  const exact = lookupAlias(aliasMap, lower);
  if (exact) return exact;
  const segments = cleaned.split('/');
  const lowerHead = segments[0].toLowerCase();
  const mappedHead = lookupAlias(aliasMap, lowerHead) ?? lowerHead;
  if (segments.length <= 1) return mappedHead;
  const tail = options.lowercaseTail
    ? segments.slice(1).map(seg => seg.toLowerCase())
    : segments.slice(1);
  return [mappedHead, ...tail].join('/');
}

/**
 * 将视图字符串（可含 `foo/bar` 子路径与 `:section` 后缀）归一化为前端规范导航路由字符串。
 * 精确子路径别名优先于首段别名；尾段与 `:section` 保留原大小写。
 */
export function resolveCanonicalViewAlias(
  rawView: string,
  aliasMap: Readonly<Record<string, string>> = AGENT_NAVIGATE_VIEW_ALIASES,
): string {
  const parsed = splitViewAndSection(rawView);
  if (!parsed) return '';
  const mapped = mapViewPath(parsed.view, aliasMap, { lowercaseTail: false });
  return parsed.section ? `${mapped}:${parsed.section}` : mapped;
}

/**
 * 解析导航目标 `{ view, section? }`；仅应用 `AGENT_NAVIGATE_VIEW_ALIASES`。
 * 精确子路径别名优先于首段别名；保留子路径尾段与 `:section` 原大小写；无效/协议输入返回 `null`。
 */
export function resolveAgentNavigateTarget(rawView: string): ParsedViewPath | null {
  const parsed = splitViewAndSection(rawView);
  if (!parsed) return null;
  const view = mapViewPath(parsed.view, AGENT_NAVIGATE_VIEW_ALIASES, { lowercaseTail: false });
  if (!view) return null;
  return parsed.section ? { view, section: parsed.section } : { view };
}

/**
 * 归一化视图路径用于导航前后到达对比（剥离 `:section`，折叠全部等价别名，首尾段统一小写）。
 */
export function normalizeCompareViewPath(rawView: string): string {
  const parsed = splitViewAndSection(rawView);
  if (!parsed) return '';
  return mapViewPath(parsed.view, VIEW_EQUIVALENCE_ALIASES, { lowercaseTail: true });
}

/**
 * 归一化基础视图键用于 AI 引导：
 * - 通过 `splitViewAndSection` 剥离 `:section` 并拒绝协议 URL；
 * - 空值、`:plans`、`///` 或协议 URL 均回退为 `'cockpit'`；
 * - 折叠全部等价别名并统一小写，保留未知子路径。
 */
export function normalizeGuideAliasBase(rawBase: string): string {
  const parsed = splitViewAndSection(rawBase);
  if (!parsed) return 'cockpit';
  return mapViewPath(parsed.view, VIEW_EQUIVALENCE_ALIASES, { lowercaseTail: true });
}
