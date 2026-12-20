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
  documents: 'document-center',
  document: 'document-center',
  tools: 'business-tools',

  // 此前 aiGuide.ts 遗漏，仅在 WorkspaceApp / uiAgentExecutor 中存在。
  'cost-accounting': 'bom',
  cost: 'bom',
  costing: 'bom',

  // 建单与子路径精确别名（优先于首段别名匹配）。
  'order-create': 'orders/new',
  'orders/create': 'orders/new',
  'development/create': 'development/new',

  // 由 aiGuide.ts 汇入的模块/单复数别名（统一指向真实前端规范路由）。
  'fabric-sourcing': 'development',
  product: 'products',
  invoice: 'invoices',
  risk: 'risks',
  claim: 'claims',
  relation: 'relations',
  season: 'seasons',
  production: 'production-board',
  qc: 'qc-workbench',
  'shipping-plans': 'shipments',
  'fabric-costing': 'pricing',
  finance: 'payment-vouchers',
  quotation: 'quotations',
  customers: 'crm',
  supplier: 'suppliers',
  rebate: 'customs',
  lc: 'customs',
  warehouse: 'inventory',
  sample: 'samples',
  email: 'emails',
  mail: 'emails',
  organization: 'hr',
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

/** 拆分 `view` 或 `view:section`，保留子路径并去除首尾空白与路径末尾斜杠。 */
export function splitViewAndSection(rawView: string): ParsedViewPath | null {
  const trimmed = String(rawView ?? '').trim();
  if (!trimmed) return null;
  const colonIdx = trimmed.indexOf(':');
  const rawPath = (colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed).trim().replace(/\/+$/, '');
  const section = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() || undefined : undefined;
  if (!rawPath) return null;
  return section ? { view: rawPath, section } : { view: rawPath };
}

function mapViewPath(
  rawPath: string,
  aliasMap: Readonly<Record<string, string>>,
  options: { lowercaseTail?: boolean } = {},
): string {
  const cleaned = rawPath.trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase();
  const exact = aliasMap[lower];
  if (exact) return exact;
  const segments = cleaned.split('/');
  const lowerHead = segments[0].toLowerCase();
  const mappedHead = aliasMap[lowerHead] ?? lowerHead;
  if (segments.length <= 1) return mappedHead;
  const tail = options.lowercaseTail
    ? segments.slice(1).map(seg => seg.toLowerCase())
    : segments.slice(1);
  return [mappedHead, ...tail].join('/');
}

/** 将视图字符串（可含 `foo/bar` 子路径与 `:section` 后缀）归一化为前端规范导航路由字符串。 */
export function resolveCanonicalViewAlias(
  rawView: string,
  aliasMap: Readonly<Record<string, string>> = AGENT_NAVIGATE_VIEW_ALIASES,
): string {
  const parsed = splitViewAndSection(rawView);
  if (!parsed) return '';
  const mapped = mapViewPath(parsed.view, aliasMap, { lowercaseTail: false });
  return parsed.section ? `${mapped}:${parsed.section}` : mapped;
}

/** 解析导航目标 `{ view, section? }`；仅应用 `AGENT_NAVIGATE_VIEW_ALIASES`，保留子路径与 `:section`。 */
export function resolveAgentNavigateTarget(rawView: string): ParsedViewPath | null {
  const parsed = splitViewAndSection(rawView);
  if (!parsed) return null;
  const view = mapViewPath(parsed.view, AGENT_NAVIGATE_VIEW_ALIASES, { lowercaseTail: false });
  if (!view) return null;
  return parsed.section ? { view, section: parsed.section } : { view };
}

/** 归一化视图路径用于导航前后到达对比（剥离 `:section`，折叠别名与历史设置页路由）。 */
export function normalizeCompareViewPath(rawView: string): string {
  const parsed = splitViewAndSection(rawView);
  if (!parsed) return '';
  return mapViewPath(parsed.view, VIEW_EQUIVALENCE_ALIASES, { lowercaseTail: true });
}

/** 归一化基础视图键用于 AI 引导（空值默认 `cockpit`，折叠全部等价别名，保留未知子路径）。 */
export function normalizeGuideAliasBase(rawBase: string): string {
  const cleaned = String(rawBase ?? '').trim().toLowerCase().replace(/\/+$/, '');
  if (!cleaned) return 'cockpit';
  return mapViewPath(cleaned, VIEW_EQUIVALENCE_ALIASES, { lowercaseTail: true });
}
