/** 客户与市场模块兼容入口：每个页面已拆至独立文件逐页懒加载，此处仅保留视图映射与既有导出。 */
import type React from 'react';
import { ProductPage } from './ProductsPage';
import { QuotationPage, QuotationEditor, quoteTermDefaults, defaultQuoteValidUntil } from './QuotationModulePage';
import { SupplierPage } from './SupplierModulePage';
import { RelationPage } from './RelationModulePage';
import { SeasonPage } from './SeasonModulePage';
import { MarketingPage } from './MarketingModulePage';

export { preferredMarketCurrency } from './marketShared';
export { QuotationEditor, quoteTermDefaults, defaultQuoteValidUntil };

export const MARKET_PAGES: Record<string, React.FC> = {
  products: ProductPage,
  quotations: QuotationPage,
  suppliers: SupplierPage,
  relations: RelationPage,
  seasons: SeasonPage,
  marketing: MarketingPage,
};
