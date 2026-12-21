import React from 'react';
import { isChunkLoadError } from './runtime/chunkRecovery';

/** 页面按需加载：登录页与外壳先到，进入哪个页面再取哪个页面的代码。 */
type PageModule = Record<string, unknown>;
type PageLoader = () => Promise<PageModule>;
type PageCacheEntry = { pending: Promise<PageModule>; ready?: PageModule };
const cache = new Map<PageLoader, PageCacheEntry>();
const preloaders = new WeakMap<React.FC, PageLoader>();
const load = (loader: () => Promise<PageModule>) => {
  let entry = cache.get(loader);
  if (!entry) {
    entry = { pending: undefined as never };
    const current = entry;
    current.pending = Promise.resolve().then(loader).then(module => { current.ready = module; return module; }, failure => { if (cache.get(loader) === current) cache.delete(loader); throw failure; });
    cache.set(loader, current);
  }
  return entry.pending;
};
export const loadWithTransientRetry = async <T,>(loader: () => Promise<T>): Promise<T> => {
  try {
    return await loader();
  } catch (failure) {
    if (!isChunkLoadError(failure)) throw failure;
    await new Promise<void>(resolve => { setTimeout(resolve, 250); });
    return await loader();
  }
};
export function page(loader: PageLoader, pick: (module: PageModule) => unknown): React.FC {
  const buildLazy = () => React.lazy(() => {
    const ready = cache.get(loader)?.ready;
    if (ready) {
      // React.lazy accepts a thenable. Resolve immediately when idle preloading has
      // already completed, so its first render does not flash the Suspense fallback.
      return { then: (resolve: (value: { default: React.FC }) => void) => resolve({ default: pick(ready) as React.FC }) } as unknown as Promise<{ default: React.FC }>;
    }
    return loadWithTransientRetry(() => load(loader)).then(
      module => ({ default: pick(module) as React.FC }),
      failure => {
        // Rotate the lazy wrapper after rejection so React's internal Rejected status never permanently poisons future navigation to this route.
        currentLazy = buildLazy();
        throw failure;
      },
    );
  });
  let currentLazy = buildLazy();
  const LazyRouteHost: React.FC = () => {
    const ActiveLazy = currentLazy;
    return <ActiveLazy />;
  };
  preloaders.set(LazyRouteHost, loader);
  return LazyRouteHost;
}
export function preloadPage(component: React.FC): Promise<unknown> { const loader = preloaders.get(component); return loader ? load(loader) : Promise.resolve(); }
export function pagePreloadKey(component: React.FC): PageLoader | React.FC { return preloaders.get(component) ?? component; }
const named = (loader: () => Promise<PageModule>, name: string) => page(loader, module => module[name]);

const settings = () => import('./pages/SettingsPage');
const account = () => import('./pages/AccountPage');

/** 按 view 作为页面身份的模块页；与各模块文件导出的映射保持一致（测试核对）。 */
export const MODULE_VIEWS = {
  FULFILLMENT_PAGES: ['samples', 'qc-workbench', 'shipments', 'procurement', 'inventory', 'customs', 'document-center', 'mes'],
  MARKET_PAGES: ['products', 'quotations', 'suppliers', 'relations', 'seasons', 'marketing'],
  PLATFORM_PAGES: ['invoices', 'pricing', 'bom', 'risks', 'claims', 'reports', 'dashboard', 'data-center', 'hr', 'business-tools', 'assistant'],
} as const;
export const MODULE_VIEW_SET = new Set<string>(Object.values(MODULE_VIEWS).flat());

/** 所有模块页均逐页独立懒加载，避免点击单页时下载整包聚合模块。 */
const STANDALONE_MODULE_PAGES: Record<string, React.FC> = {
  samples: named(() => import('./pages/modules/SamplesPage'), 'SamplesPage'),
  'qc-workbench': named(() => import('./pages/modules/QcWorkbenchPage'), 'QcWorkbenchPage'),
  shipments: named(() => import('./pages/modules/ShipmentsPage'), 'ShipmentsPage'),
  procurement: named(() => import('./pages/modules/ProcurementPage'), 'ProcurementPage'),
  inventory: named(() => import('./pages/modules/InventoryPage'), 'InventoryPage'),
  customs: named(() => import('./pages/modules/CustomsPage'), 'CustomsPage'),
  'document-center': named(() => import('./pages/modules/DocumentCenterPage'), 'DocumentCenterPage'),
  mes: named(() => import('./pages/modules/MesHistoryPage'), 'MesHistoryPage'),
  products: named(() => import('./pages/modules/ProductsPage'), 'ProductPage'),
  quotations: named(() => import('./pages/modules/QuotationModulePage'), 'QuotationPage'),
  suppliers: named(() => import('./pages/modules/SupplierModulePage'), 'SupplierPage'),
  relations: named(() => import('./pages/modules/RelationModulePage'), 'RelationPage'),
  seasons: named(() => import('./pages/modules/SeasonModulePage'), 'SeasonPage'),
  marketing: named(() => import('./pages/modules/MarketingModulePage'), 'MarketingPage'),
  invoices: named(() => import('./pages/modules/InvoicePage'), 'InvoicePage'),
  pricing: named(() => import('./pages/modules/PricingPage'), 'PricingPage'),
  bom: named(() => import('./pages/modules/BomPage'), 'BomPage'),
  risks: named(() => import('./pages/modules/RisksPage'), 'RisksPage'),
  claims: named(() => import('./pages/modules/ClaimsPage'), 'ClaimsPage'),
  reports: named(() => import('./pages/modules/PlatformReports'), 'PlatformReportsPage'),
  dashboard: named(() => import('./pages/modules/DashboardPage'), 'DashboardPage'),
  'data-center': named(() => import('./pages/modules/DataCenterPage'), 'DataCenterPage'),
  hr: named(() => import('./pages/modules/HrOrganization'), 'HrOrganizationPage'),
  'business-tools': named(() => import('./pages/modules/BusinessToolsPage'), 'BusinessToolsPage'),
  assistant: named(() => import('./pages/modules/AssistantPage'), 'AssistantPage'),
};

export const AccountPage = named(account, 'AccountPage');
export const SettingsPage = named(settings, 'SettingsPage');
export const SaasAdminPage = named(() => import('./pages/SaasAdminPage'), 'SaasAdminPage');
export const PlatformSettingsPage = named(() => import('./pages/PlatformSettingsPage'), 'PlatformSettingsPage');
export const PlatformCompanySettingsPage = named(() => import('./pages/PlatformCompanySettingsPage'), 'PlatformCompanySettingsPage');
export const StatesPage = named(() => import('./pages/StatesPage'), 'StatesPage');
export const DesignSystemPage = named(() => import('./pages/DesignSystemPage'), 'DesignSystemPage');

export function buildPages(referencePreview: boolean): Record<string, React.FC> {
  const modules = Object.fromEntries(Object.values(MODULE_VIEWS).flat().map(view => [view, STANDALONE_MODULE_PAGES[view]]));
  return {
    'platform-admin': SaasAdminPage, account: AccountPage, 'account-settings': AccountPage,
    ...modules,
    emails: named(() => import('./pages/modules/EmailsPage'), 'EmailsPage'),
    cockpit: named(() => import('./pages/HomePage'), 'HomePage'),
    development: named(() => import('./pages/DevListPage'), 'DevListPage'),
    'development/detail': named(() => import('./pages/DevDetailPage'), 'DevDetailPage'),
    'development/new': named(() => import('./pages/DevCreatePage'), 'DevCreatePage'),
    orders: named(() => import('./pages/OrderListPage'), 'OrderListPage'),
    'orders/detail': named(() => import('./pages/OrderDetailPage'), 'OrderDetailPage'),
    'orders/new': named(() => import('./pages/OrderCreatePage'), 'OrderCreatePage'),
    calendar: named(() => import('./pages/CalendarPage'), 'CalendarPage'),
    'payment-vouchers': named(() => import('./pages/FinancePage'), 'FinancePage'),
    crm: named(() => import('./pages/CustomerPage'), 'CustomerPage'),
    'production-board': named(() => import('./pages/ProductionPage'), 'ProductionPage'),
    // 公司管理：原公司设置与公司后台的地址都打开同一页的对应分区；人事管理（hr）保留独立页面。
    'system-settings': SettingsPage, settings: SettingsPage, 'company-settings': SettingsPage, 'workspace-settings': SettingsPage, 'admin-panel': SettingsPage,
    approvals: named(() => import('./pages/ApprovalsPage'), 'ApprovalsPage'),
    notifications: named(() => import('./pages/NotificationsPage'), 'NotificationsPage'),
    search: named(() => import('./pages/SearchPage'), 'SearchPage'),
    ...(referencePreview ? { states: StatesPage, 'design-system': DesignSystemPage } : {}),
  };
}

export { PageLoadBoundary } from './PageLoading';
