/** 财务、平台与工具模块兼容入口：每个页面已拆至独立文件逐页懒加载，此处仅保留视图映射与既有导出。 */
import type React from 'react';
import { PricingPage, validatePlatformPricingDraft } from './PricingPage';
import { InvoicePage } from './InvoicePage';
import { RisksPage } from './RisksPage';
import { HrOrganizationPage } from './HrOrganization';
import { PlatformReportsPage, buildCustomerSales, buildReceivableAging, buildOrderProgress } from './PlatformReports';
import { BomPage, parseBomLines } from './BomPage';
import { ClaimsPage } from './ClaimsPage';
import { DashboardPage, buildPlatformReport } from './DashboardPage';
import { DataCenterPage, platformDataIssues, platformDataIssueChecks, type PlatformDataIssueScope } from './DataCenterPage';
import { BusinessToolsPage } from './BusinessToolsPage';
import { AssistantPage } from './AssistantPage';

export {
  PricingPage,
  validatePlatformPricingDraft,
  InvoicePage,
  RisksPage,
  PlatformReportsPage as ReportsPage,
  buildCustomerSales,
  buildReceivableAging,
  buildOrderProgress,
  parseBomLines,
  BomPage,
  ClaimsPage,
  buildPlatformReport,
  DashboardPage,
  platformDataIssues,
  platformDataIssueChecks,
  DataCenterPage,
  BusinessToolsPage,
  AssistantPage,
  type PlatformDataIssueScope,
};

export const PLATFORM_PAGES: Record<string, React.FC> = {
  invoices: InvoicePage,
  pricing: PricingPage,
  bom: BomPage,
  risks: RisksPage,
  claims: ClaimsPage,
  reports: PlatformReportsPage,
  dashboard: DashboardPage,
  'data-center': DataCenterPage,
  hr: HrOrganizationPage,
  'business-tools': BusinessToolsPage,
  assistant: AssistantPage,
};
