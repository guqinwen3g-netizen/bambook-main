import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { moduleSearchRecords } from '../runtime/search';
import { financeRecords } from './FinanceWorkspace';
import { costEvidenceRows, costOrderEvidence } from './modules/CostEvidence';
import { repairReturnSpec } from './modules/ClaimRepairWork';

const readPage = (rel: string) =>
  readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages', rel), 'utf-8');

const readRuntime = (rel: string) =>
  readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/runtime', rel), 'utf-8');

const makeState = () => {
  let seq = 0;
  return createMistState({ id: () => `cb1-${++seq}`, now: '2026-12-31T08:00:00.000Z', actorId: 'u-1', actorName: '林澈' } as any, 'empty');
};

describe('Wave CB1 — Inventory/Finance/Payables/TeamScopes/Products/Procurement/Claims/OrderDev/Search/Cost/Revision guards', () => {
  it('CB1-01: InventoryPage gates warehouse create/edit on !isRowScoped, filters & gates StockDetail shipments on isShipmentWritable, and uses Math.max live revision', () => {
    const src = readPage('modules/InventoryPage.tsx');
    expect(src).toContain('const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);');
    expect(src).toContain('const isShipmentWritable =');
    expect(src).toContain('!isRowScoped');
    expect(src).toContain('if (isRowScoped) throw new Error(');
    expect(src).toContain('isShipmentWritable(s)');
    expect(src).toContain('Math.max(g, p)');
  });

  it('CB1-02: FinanceDevBilling gates 确认应收 on isInvoiceWritable and FinancePage gates advances/funding mutations on row scope', () => {
    const devBillingSrc = readPage('FinanceDevBilling.tsx');
    expect(devBillingSrc).toContain('isInvoiceWritable?: (invoice: MistInvoice) => boolean');
    expect(devBillingSrc).toContain('const canConfirm = canInvoice && (!isInvoiceWritable || isInvoiceWritable(invoice));');
    expect(devBillingSrc).toContain('disabled={busy || !canConfirm}');

    const financeSrc = readPage('FinancePage.tsx');
    expect(financeSrc).toContain('isInvoiceWritable={isFinanceInvoiceWritable}');
    expect(financeSrc).toContain('const canApplyAdvance=!isRowScoped||(Boolean(b.orderId)&&isOrderWritableInScope(stateMaps.orderById.get(b.orderId!),state,finAccess,meUserId));');
    expect(financeSrc).toContain('const canEditFunding=!isRowScoped||(Boolean(row.orderId)&&isOrderWritableInScope(stateMaps.orderById.get(row.orderId!),state,finAccess,meUserId));');
  });

  it('CB1-03: FinancePayables decouples isPayableRowScoped from teamViews, fails closed on source-less bills under row scope, and filters Backfill/PlanLink candidates', () => {
    const payablesSrc = readPage('FinancePayables.tsx');
    const paymentsSrc = readPage('FinancePayments.tsx');
    expect(payablesSrc).toContain('const isPayableRowScoped = Array.isArray(payableAccess?.manageableCustomerIds);');
    expect(payablesSrc).not.toContain('payableAccess?.teamViews !== undefined');
    expect(payablesSrc).toContain('return false;');
    expect(payablesSrc).toContain('isBillWritable={b => isBillWritable(');
    expect(payablesSrc).toContain('isPurchaseWritable={isPurchaseGroupWritable}');
    expect(paymentsSrc).toContain('!isBillWritable || isBillWritable(o.bill)');
    expect(paymentsSrc).toContain('!isPurchaseWritable || isPurchaseWritable(p.purchaseId)');
  });

  it('CB1-04: TeamScopesSection tightens effectiveCanEdit with hasOutOfScopeExistingScope and upgrades 409 refresh revision to Math.max', () => {
    const src = readPage('TeamScopesSection.tsx');
    expect(src).toContain('hasOutOfScopeExistingScope');
    expect(src).toContain('查看范围');
    expect(src).toContain('Math.max(renderedRevisionRef.current, liveNow)');
  });

  it('CB1-05: ProductsPage filters fromVersion under row scope, masks v.factory without suppliers:read, and gates CSV customer column on relations:read', () => {
    const src = readPage('modules/ProductsPage.tsx');
    expect(src).toContain('isDevWritableInScope');
    expect(src).toContain("liveCanReadSup ? maskLive(v.factory) : uiText('已隐藏')");
    expect(src).toContain("const canReadRelations = w.session.hasPermission('relations:read');");
  });

  it('CB1-06: ProcurementPage filters prepaymentTransferTargets by isPurchaseGroupWritable and masks supplier name in cancelSpec/transferSpec without suppliers:read', () => {
    const src = readPage('modules/ProcurementPage.tsx');
    expect(src).toContain('isPurchaseGroupWritable(tp)');
    expect(src).toContain('maskSupplierName(p.supplier)');
  });

  it('CB1-07: ClaimCoordination and ClaimRepairWork mask supplier names without suppliers:read and upgrade all 4 revision locks to Math.max', () => {
    const state = makeState();
    state.fulfillment.warehouses = [{ id: 'wh-1', code: 'WH1', name: '主仓', address: '上海', active: true, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }];
    const goods = { id: 'g1', quantity: 5, unit: '件', claimId: 'c1', events: [] } as any;
    const record = { id: 'r1', batchNumber: 'B-1', quantity: 5, unit: '件', warehouseId: 'wh-1', location: 'A1' } as any;
    const trip = { id: 'd1', batchNumber: 'B-1', supplierName: '东华保密整理厂', warehouseName: '外部仓', location: 'A1' } as any;

    const specMasked = repairReturnSpec(state, goods, record, trip, async () => ({}), 3, false);
    expect(specMasked.initialValues.supplier).not.toContain('东华保密整理厂');
    expect(specMasked.initialValues.supplier).toBe('已隐藏');

    const specVisible = repairReturnSpec(state, goods, record, trip, async () => ({}), 3, true);
    expect(specVisible.initialValues.supplier).toBe('东华保密整理厂');

    const coordSrc = readPage('modules/ClaimCoordination.tsx');
    const repairSrc = readPage('modules/ClaimRepairWork.tsx');
    const invSrc = readPage('modules/InventoryPage.tsx');
    expect(coordSrc).toContain('maskSupplier');
    expect(coordSrc).toContain('Math.max(g, p)');
    expect(repairSrc).toContain('canReadSuppliers');
    expect(repairSrc).toContain('Math.max(g,p)');
    expect(invSrc).toContain('canReadSuppliers');
  });

  it('CB1-08: Order/Dev/Material components mask supplier/factory & cost fields when unauthorized and upgrade revision locks to Math.max', () => {
    const lineFulfillSrc = readPage('OrderLineFulfillment.tsx');
    const changeImpactSrc = readPage('OrderChangeImpactList.tsx');
    const matDeliverySrc = readPage('MaterialDeliveryPanel.tsx');
    const devNoticesSrc = readPage('DevNotices.tsx');
    const devTaskSrc = readPage('DevTaskLifecycle.tsx');
    const garmentMatSrc = readPage('GarmentMaterials.tsx');

    expect(lineFulfillSrc).toContain("session.hasPermission('suppliers:read')");
    expect(lineFulfillSrc).toContain('Math.max(...revs)');
    expect(changeImpactSrc).toContain("hasPermission('suppliers:read')");
    expect(matDeliverySrc).toContain("hasPermission('suppliers:read')");
    expect(devNoticesSrc).toContain("hasPermission('suppliers:read')");
    expect(devTaskSrc).toContain("hasPermission('suppliers:read')");
    expect(devTaskSrc).toContain('Math.max');
    expect(garmentMatSrc).toContain('canReadSuppliers');
    expect(garmentMatSrc).toContain('canReadCost');
  });

  it('CB1-09: moduleSearchRecords filters Supplier relations without suppliers:read; financeRecords and CostEvidence mask supplier-linked payees & commitments', () => {
    const state = makeState();
    state.market.relations = [
      { id: 'rel-sup-1', name: '机密印染供应商', category: 'Supplier', customerId: '', supplierId: 'sup-1', country: 'CN', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: '2026-12-01T00:00:00Z' } as any,
      { id: 'rel-cust-1', name: '示例客户A', category: 'Customer', customerId: 'cust-1', supplierId: '', country: 'US', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: '2026-12-01T00:00:00Z' } as any,
    ];
    const withoutSupplierPerm = moduleSearchRecords(state, v => v === 'relations');
    expect(withoutSupplierPerm.some(h => h.id === 'rel-sup-1')).toBe(false);
    expect(withoutSupplierPerm.some(h => h.id === 'rel-cust-1')).toBe(true);
    const withSupplierPerm = moduleSearchRecords(state, v => v === 'relations' || v === 'suppliers');
    expect(withSupplierPerm.some(h => h.id === 'rel-sup-1')).toBe(true);

    // FinanceWorkspace: supplier-linked payment & its reversal
    state.payments = [
      { id: 'pay-sup-1', code: 'PV-001', payee: '机密印染供应商', ref: 'PO-001', date: '2026-12-10', amount: 1200, currency: 'CNY', method: 'bank' } as any,
      { id: 'pay-rev-1', code: 'PV-002', payee: '机密印染供应商', ref: '冲回 SP-001', date: '2026-12-11', amount: -1200, currency: 'CNY', method: 'bank' } as any,
      { id: 'pay-other-1', code: 'PV-003', payee: '顺丰快递', ref: '运费', date: '2026-12-12', amount: 80, currency: 'CNY', method: 'bank' } as any,
    ];
    state.payables.payments = [
      { id: 'sp-1', code: 'SP-001', paymentId: 'pay-sup-1', supplierId: 'sup-1', supplier: '机密印染供应商', amount: 1200, currency: 'CNY', date: '2026-12-10' } as any,
    ];
    const maskedFinance = financeRecords(state, false);
    expect(maskedFinance.find(r => r.id === 'pay-sup-1')?.party).toBe('已隐藏');
    expect(maskedFinance.find(r => r.id === 'pay-rev-1')?.party).toBe('已隐藏');
    expect(maskedFinance.find(r => r.id === 'pay-other-1')?.party).toBe('已隐藏');
    expect(financeRecords(state, true).find(r => r.id === 'pay-sup-1')?.party).toBe('机密印染供应商');
    expect(financeRecords(state, true).find(r => r.id === 'pay-other-1')?.party).toBe('顺丰快递');

    // CostEvidence: commitment fallback supplier masking + reversalOf supplier payment excluded from unassigned
    state.payments.push({ id: 'pay-rev-by-id', code: 'PV-004', payee: '机密印染供应商', ref: '人工冲回', reversalOf: 'pay-sup-1', date: '2026-12-12', amount: -1200, currency: 'CNY', method: 'bank' } as any);
    state.orders = [{ id: 'ord-1', code: 'SO-001', customer: '示例客户A', customerId: 'cust-1', amount: 5000, currency: 'USD', owner: '林澈', ownerId: 'u-1', due: '2027-02-01' } as any];
    state.fulfillment.purchases = [
      { id: 'po-1', code: 'PO-001', orderId: 'ord-1', lineId: 'l-1', state: 'approved', description: '', supplier: '机密印染供应商', supplierId: 'sup-1', quantity: 100, price: 10, currency: 'CNY' } as any,
    ];
    const evidenceMasked = costEvidenceRows(state, false);
    expect(evidenceMasked.find(e => e.id === 'commitment:po-1')?.description).toBe('已隐藏');
    expect(evidenceMasked.some(e => e.sourceId === 'pay-rev-by-id')).toBe(false);
    expect(costOrderEvidence(state, false)[0].evidence.find(e => e.id === 'commitment:po-1')?.description).toBe('已隐藏');
    expect(costEvidenceRows(state, true).find(e => e.id === 'commitment:po-1')?.description).toBe('机密印染供应商');

    expect(readRuntime('search.ts')).toContain("r.category!=='Supplier'");
    expect(readPage('FinancePage.tsx')).toContain('paymentPayeeText');
    const costPageSrc = readPage('modules/CostPage.tsx');
    expect(costPageSrc).toContain('evidenceVisibility={canReadSuppliers,canReadCustomers,');
    expect(costPageSrc).toContain('claimsHidden,payablesHidden');
    expect(readPage('modules/CostPage.tsx')).toContain('costEvidenceRows(w.state,evidenceVisibility)');
    expect(readPage('modules/CostPage.tsx')).toContain('costOrderEvidence(w.state,evidenceVisibility)');
  });

  it('CB1-10: fulfillmentKit, marketShared, and OrderTermination upgrade all 10 shared revision lock merges to maxValidRevision', () => {
    const kitSrc = readPage('modules/fulfillmentKit.tsx');
    const marketSrc = readPage('modules/marketShared.tsx');
    const termSrc = readPage('OrderTermination.tsx');

    expect(kitSrc).toContain('const maxValidRevision =');
    expect(kitSrc).not.toContain('workspace.getLiveRevision?.() ?? workspace.workspace?.revision');
    expect(kitSrc).not.toContain('getLiveRevision?.() ?? workspace?.revision');

    expect(marketSrc).toContain('const maxValidRevision =');
    expect(marketSrc).not.toContain('rawWs.getLiveRevision?.() ?? rawWs.workspace?.revision');
    expect(marketSrc).not.toContain('w.getLiveRevision?.() ?? w.workspace?.revision');

    expect(termSrc).toContain('const maxValidRevision =');
    expect(termSrc).not.toContain('getLiveRevision?.() ?? workspace?.revision');
  });
});
