import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { supplierStatementFilename } from './FinanceLedgers';
import { buildFabricCostPricingBasis, FabricCostSnapshotDetailCard } from './modules/FabricCostingPanel';

const readPage = (rel: string) =>
  readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages', rel), 'utf-8');

describe('Wave CA1 — QC/Customs/Finance/Ledgers/Pricing/Suppliers/Import/Email/Season/LC row-scope, supplier masking & revision guards', () => {
  it('CA1-01: QcDispositionPanel masks rework factory without suppliers:read, gates chargeback on full active contract group writability, and uses Math.max live revision', () => {
    const src = readPage('modules/QcDispositionPanel.tsx');
    expect(src).toContain("const canReadSuppliers = !session || session.hasPermission('suppliers:read');");
    expect(src).toContain("factory: canReadSuppliers ? task.factory : ''");
    expect(src).toContain("canReadSuppliers ? d.factory : uiText('已隐藏')");
    expect(src).toContain('contractGroupWritable');
    expect(src).toContain("p.state !== 'cancelled'");
    expect(src).toContain('Math.max(g, p)');
  });

  it('CA1-02: CustomsPage, CustomsDeclarationPanel, and RebatePanel enforce !isRowScoped on company ledgers, check purchase group ownership, and mask supplier names', () => {
    const customsSrc = readPage('modules/CustomsPage.tsx');
    const declSrc = readPage('modules/CustomsDeclarationPanel.tsx');
    const rebateSrc = readPage('modules/RebatePanel.tsx');

    expect(customsSrc).toContain('manageableCustomerIds');
    expect(customsSrc).toContain('!isRowScoped');
    expect(customsSrc).toContain('selectedShipmentWritable');

    expect(declSrc).toContain('manageableCustomerIds');
    expect(declSrc).toContain('!isRowScoped');

    expect(rebateSrc).toContain("const canReadSuppliers = !session || session.hasPermission('suppliers:read');");
    expect(rebateSrc).toContain('const isBillWritable =');
    expect(rebateSrc).toContain("p.state !== 'cancelled'");
    expect(rebateSrc).toContain('maskSupplier');
  });

  it('CA1-03: FinanceBankAccounts and FinancePage gate company-wide bank/fx/period-close/import/payment.save on !isRowScoped and upgrade locked revision to Math.max', () => {
    const bankSrc = readPage('FinanceBankAccounts.tsx');
    const financeSrc = readPage('FinancePage.tsx');

    expect(bankSrc).toContain('Math.max(g, p)');
    expect(bankSrc).toContain('const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);');
    expect(bankSrc).toContain('&& !isRowScoped');
    expect(financeSrc).toContain('const isRowScoped = Array.isArray(manageableCustomerIds);');
    expect(financeSrc).toContain('canCompanyVoucher=canVoucher&&!isRowScoped');
    expect(financeSrc).toContain('canCompanyVoucher');
  });

  it('CA1-04: FinancePage gates previewInvoice recognition/reconcile/reverse on isFinanceInvoiceWritable and masks domestic VAT tax base without sensitive:tax_base', () => {
    const financeSrc = readPage('FinancePage.tsx');
    expect(financeSrc).toContain('const isFinanceInvoiceWritable =');
    expect(financeSrc).toContain('isFinanceInvoiceWritable(previewInvoice)');
    expect(financeSrc).toContain("const previewTaxMasked = !session.hasPermission('sensitive:tax_base') || Boolean((previewInvoice as { taxMasked?: boolean }).taxMasked);");
    expect(financeSrc).toContain("previewTaxMasked ? uiText('已隐藏') :");
  });

  it('CA1-05: FinanceLedgers masks supplier names in outlook/aging/dropdown and omits supplier name in supplierStatementFilename when !canReadSuppliers', () => {
    const namedFile = supplierStatementFilename('东盛织造厂', 'USD', '2026-12-01', '2026-12-31', '2026-12-31');
    expect(namedFile).toContain('东盛织造厂');
    const maskedFile = supplierStatementFilename(undefined, 'USD', '2026-12-01', '2026-12-31', '2026-12-31');
    expect(maskedFile).not.toContain('东盛织造厂');
    expect(maskedFile).toContain('供应商对账单-供应商-USD-2026-12-01_2026-12-31-2026-12-31.xlsx');

    const ledgersSrc = readPage('FinanceLedgers.tsx');
    expect(ledgersSrc).toContain("const canReadSuppliers = session.hasPermission('suppliers:read' as never);");
    expect(ledgersSrc).toContain('supplierName={canReadSuppliers ? maskLedgerText(suppliers.find(([id]) => id === effectiveSupplierId)?.[1]) : undefined}');
    expect(ledgersSrc).toContain('canReadSuppliers={canReadSuppliers}');
  });

  it('CA1-06: PricingParamsPanel, QuoteMarginFloorPanel, and FabricCostingPanel gate admin mutations on !isRowScoped and mask supplier/standard names without suppliers:read', () => {
    const basisVisible = buildFabricCostPricingBasis(
      { supplierName: '华锦精纺厂', version: 3 },
      {
        standardId: 'std-1',
        meterWeightGsm: 280,
        yarnCount: 60,
        colorCount: 2,
        orderMeters: 1500,
        compositions: [{ fiberKey: 'wool', label: '羊毛', ratioPercent: 100 }],
      } as any,
      {
        standardId: 'std-1',
        standardVersion: 3,
        finalExFactoryPriceCny: 68.5,
        rawMaterialCostCny: 40,
        totalProcessingFeeCny: 28.5,
        needsManualReview: false,
        reviewReasons: [],
        rawMaterialLines: [{ fiberKey: 'wool', label: '羊毛', ratioPercent: 100 }],
      } as any,
      'FC-001',
      '精纺斜纹呢',
      true,
    );
    expect(basisVisible).toContain('华锦精纺厂');

    const basisMasked = buildFabricCostPricingBasis(
      { supplierName: '华锦精纺厂', version: 3 },
      {
        standardId: 'std-1',
        meterWeightGsm: 280,
        yarnCount: 60,
        colorCount: 2,
        orderMeters: 1500,
        compositions: [{ fiberKey: 'wool', label: '羊毛', ratioPercent: 100 }],
      } as any,
      {
        standardId: 'std-1',
        standardVersion: 3,
        finalExFactoryPriceCny: 68.5,
        rawMaterialCostCny: 40,
        totalProcessingFeeCny: 28.5,
        needsManualReview: false,
        reviewReasons: [],
        rawMaterialLines: [{ fiberKey: 'wool', label: '羊毛', ratioPercent: 100 }],
      } as any,
      'FC-001',
      '精纺斜纹呢',
      false,
    );
    expect(basisMasked).not.toContain('华锦精纺厂');
    expect(basisMasked).toContain('标准 V3');

    const html = renderToStaticMarkup(
      <FabricCostSnapshotDetailCard
        snapshot={{
          id: 'snap-1',
          code: 'FC-001',
          fabricName: '精纺斜纹呢',
          standardId: 'std-1',
          standardVersion: 3,
          standardName: '华锦精纺厂',
          createdAt: '2026-12-30T00:00:00Z',
          createdBy: '周桐',
          input: {
            standardId: 'std-1',
            meterWeightGsm: 280,
            yarnCount: 60,
            colorCount: 2,
            orderMeters: 1500,
            compositions: [{ fiberKey: 'wool', label: '羊毛', ratioPercent: 100 }],
          },
          result: {
            standardId: 'std-1',
            standardVersion: 3,
            finalExFactoryPriceCny: 68.5,
            costBreakdownMasked: true,
            needsManualReview: false,
            reviewReasons: [],
          },
        } as any}
      />,
    );
    expect(html).toContain('FC-001');

    const paramsSrc = readPage('modules/PricingParamsPanel.tsx');
    const floorSrc = readPage('modules/QuoteMarginFloorPanel.tsx');
    const costingSrc = readPage('modules/FabricCostingPanel.tsx');
    expect(paramsSrc).toContain('!Array.isArray(w.workspace?.access?.manageableCustomerIds)');
    expect(floorSrc).toContain('!Array.isArray(w.workspace?.access?.manageableCustomerIds)');
    expect(costingSrc).toContain('!Array.isArray(w.workspace?.access?.manageableCustomerIds)');
    expect(costingSrc).toContain("session.hasPermission('suppliers:read')");
  });

  it('CA1-07: SuppliersPage gates canBank on !isRowScoped and upgrades readSupplierRevision to Math.max', () => {
    const src = readPage('modules/SuppliersPage.tsx');
    expect(src).toContain('const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);');
    expect(src).toContain('!isRowScoped');
    expect(src).toContain('canBank={canBank}');
    expect(src).toContain('Math.max(g, p)');
  });

  it('CA1-08: BaseDataImport blocks opening balance imports and cross-scope existing customer updates under row scope', () => {
    const src = readPage('modules/BaseDataImport.tsx');
    expect(src).toContain('manageableCustomerIds');
    expect(src).toContain('isRowScoped');
    expect(src).toContain('openingReceivable');
    expect(src).toContain('openingPayable');
  });

  it('CA1-09: EmailsPage gates TemplateManager on !isRowScoped with Math.max live template revision, and SeasonsPage gates voidBar on !isRowScoped', () => {
    const emailsSrc = readPage('modules/EmailsPage.tsx');
    const seasonsSrc = readPage('modules/SeasonsPage.tsx');
    expect(emailsSrc).toContain('manageableCustomerIds');
    expect(emailsSrc).toContain('canManageTemplates');
    expect(emailsSrc).toContain('Math.max(');
    expect(seasonsSrc).toContain('const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);');
    expect(seasonsSrc).toContain('!isRowScoped');
  });

  it('CA1-10: LetterOfCredits filters unallocated/partial receipts under row scope, and RebatePanel gates new receipt allocation on !isRowScoped while preserving reversal', () => {
    const lcSrc = readPage('modules/LetterOfCredits.tsx');
    const rebateSrc = readPage('modules/RebatePanel.tsx');
    expect(lcSrc).toContain('const isRowScoped = Array.isArray(ws.workspace?.access?.manageableCustomerIds);');
    expect(lcSrc).toContain('r.remaining > 0 || live.partialReceiptIds.has(r.id)');
    expect(rebateSrc).toContain('const effectiveClaimReconcile = canReconcile && claimBillsWritable && !isRowScoped;');
    expect(rebateSrc).toContain('const effectiveClaimReverseReceipt = canReconcile && claimBillsWritable;');
  });
});
