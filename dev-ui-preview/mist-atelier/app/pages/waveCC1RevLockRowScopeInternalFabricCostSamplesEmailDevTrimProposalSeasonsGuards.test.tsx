import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { maxValidRevision } from './modules/useRevisionLock';
import { documentLinkSuggestions } from './modules/EmailsPage';
import { developmentTaskProposalDetails } from './developmentTaskProposalDetails';
import { proposalAccountRows, proposalFieldChanges } from './AgentProposalDialog';
import { trendCustomers } from './modules/SeasonsPage';
import { groupTasks } from './modules/QcWorkbenchPage';

const readPage = (rel: string) =>
  readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages', rel), 'utf-8');

const makeState = () => {
  let seq = 0;
  return createMistState({ id: () => `cc1-${++seq}`, now: '2026-12-31T08:00:00.000Z', actorId: 'u-1', actorName: '林澈' } as any, 'empty');
};

describe('Wave CC1 — maxValidRevision across 14 pages, row-scope fail-closed without teamViews, InternalFabric/Cost/Samples/Emails/Dev-QC/Trim/Proposals/Seasons guards', () => {
  it('CC1-01: maxValidRevision returns monotonic max of valid non-negative safe integers and useRevisionLock + 14 pages upgrade to maxValidRevision with scope isolation', () => {
    expect(maxValidRevision(undefined, null, -1, 1.5, Number.NaN, '5')).toBeUndefined();
    expect(maxValidRevision(0)).toBe(0);
    expect(maxValidRevision(3, 7, 5)).toBe(7);
    expect(maxValidRevision(undefined, 10, 4)).toBe(10);
    expect(maxValidRevision(9, undefined, 2)).toBe(9);

    const revLockSrc = readPage('modules/useRevisionLock.ts');
    expect(revLockSrc).toContain('export const maxValidRevision =');
    expect(revLockSrc).toContain('activeScopeRef.current === latestScopeRef.current');
    expect(revLockSrc).toContain('maxValidRevision(getLiveRevisionRef.current?.(), renderedRevisionRef.current, latestRenderedRef.current)');
    expect(revLockSrc).toContain('maxValidRevision(liveOverride, getLiveRevisionRef.current?.(), renderedRevisionRef.current, latestRenderedRef.current)');

    const upgradedPages = [
      'ProductionPage.tsx',
      'FinancePayables.tsx',
      'modules/QuotationsPage.tsx',
      'modules/SamplesPage.tsx',
      'modules/RelationsPage.tsx',
      'modules/ProductsPage.tsx',
      'modules/MailReviewPanel.tsx',
      'modules/ClaimReplacementWork.tsx',
      'modules/DocumentCenterPage.tsx',
      'OrderExcelImportDialog.tsx',
      'CompanyProfileSection.tsx',
      'MemberHandover.tsx',
      'modules/SourcingRequests.tsx',
      'modules/SampleRequests.tsx',
    ];
    for (const rel of upgradedPages) {
      expect(readPage(rel)).toContain('maxValidRevision(');
    }
  });

  it('CC1-02: removes teamViews === undefined / !hasTeamViewsMeta row-scope bypasses across all 6 pages (fail-closed)', () => {
    expect(readPage('modules/QcWorkbenchPage.tsx')).not.toContain('qcAccess?.teamViews === undefined');
    expect(readPage('DevListPage.tsx')).not.toContain('devAccess?.teamViews === undefined');
    const sampleReqSrc = readPage('modules/SampleRequests.tsx');
    expect(sampleReqSrc).not.toContain('hasTeamViewsMeta');
    expect(sampleReqSrc).not.toContain('access?.teamViews === undefined');
    expect(readPage('modules/SamplesPage.tsx')).not.toContain('hasSampleTeamViewsMeta');
    expect(readPage('modules/RisksPage.tsx')).not.toContain('hasTeamViewsMeta');
    expect(readPage('FinancePage.tsx')).not.toContain('hasTeamViewsMeta');
  });

  it('CC1-03: InternalFabricPanel gates canWrite on isOrderWritableInScope and wires useRevisionLock expectedRevision + 409 refresh on allocate/cancel/shortClose', () => {
    const src = readPage('InternalFabricPanel.tsx');
    expect(src).toContain('isOrderWritableInScope(order, state, workspace.workspace?.access, session?.user?.id || \'\')');
    expect(src).toContain('useRevisionLock(');
    expect(src).toContain('{ expectedRevision: snap.expectedRevision }');
    expect(src).toContain('revLock.refreshOnConflict(snap, error)');
    expect(src).toContain('revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch)');
  });

  it('CC1-04: OrderActualCostPanel fails closed on hiddenCount/empty shares/empty orderId and re-syncs & masks customer names in RegisterExpense', () => {
    const src = readPage('modules/OrderActualCostPanel.tsx');
    expect(src).toContain('if ((e as OrderExpense & { hiddenCount?: number }).hiddenCount) return false;');
    expect(src).toContain('if (isRowScoped && !e.shipmentId) return false;');
    expect(src).toContain('return shares.length > 0 && shares.every(sh => Boolean(sh.orderId) && isExpenseOrderWritable(sh.orderId));');
    expect(src).toContain('validShipmentIds.has(cur.shipmentId)');
    expect(src).toContain('validOrderIds.has(id)');
    expect(src).toContain('canReadCustomers');
    expect(src).toContain("canReadCustomers ? s.customer : uiText('已隐藏')");
    expect(src).toContain("canReadCustomers ? o.customer : uiText('已隐藏')");
  });

  it('CC1-05: SamplesPage filters shipmentOptions under row scope and masks factory in PageHeader, SampleDetail, and openSampleQc without suppliers:read', () => {
    const src = readPage('modules/SamplesPage.tsx');
    expect(src).toContain('const isSampleRowScoped = Array.isArray(sampleAccess?.manageableCustomerIds);');
    expect(src).toContain('const isSampleShipmentWritable =');
    expect(src).toContain('!sh.hiddenCount');
    expect(src).toContain('isSampleShipmentWritable(shipment)');
    expect(src).toContain("canLinkSuppliers && contextProduction.factory !== '已隐藏' ? contextProduction.factory : uiText('已隐藏')");
    expect(src).toContain("canReadSuppliers && prod.factory !== '已隐藏' ? prod.factory : uiText('已隐藏')");
    expect(src).toContain("canReadSuppliers && rawFactory && rawFactory !== '已隐藏' ? rawFactory : ''");
  });

  it('CC1-06: documentLinkSuggestions and MessageDetail manual link options mask supplier and customer names when unauthorized', () => {
    const state = makeState();
    state.customers.push({ id: 'cust-1', code: 'C01', name: '星河示例客户', country: 'US', currency: 'USD', creditLimit: 0, owner: '林澈', ownerId: 'u-1', status: 'active' } as any);
    state.orders.push({ id: 'ord-1', code: 'SO-2026-001', customerId: 'cust-1', customer: '星河示例客户', type: 'garment', state: '生产中', currency: 'USD', amount: 1000, due: '2026-12-31', season: 'AW26', owner: '林澈', ownerId: 'u-1' } as any);
    state.market.quotations.push({ id: 'qt-1', code: 'QT-2026-001', customerId: 'cust-1', lines: [] } as any);
    state.fulfillment.purchases.push({ id: 'po-1', code: 'CG-2026-001', supplierId: 'sup-1', supplier: '青岚示范织厂' } as any);
    state.invoices.push({ id: 'inv-1', code: 'INV-2026-001', customerId: 'cust-1', customer: '星河示例客户', amount: 1000, open: 1000, currency: 'USD', due: '2026-12-31' } as any);
    const msg = {
      id: 'm-1',
      subject: '关于 SO-2026-001 / QT-2026-001 / CG-2026-001 / INV-2026-001',
      body: '请核对单据',
      links: [],
    } as any;

    const masked = documentLinkSuggestions(state, msg, { canReadSuppliers: false, canReadCustomers: false });
    expect(masked).toHaveLength(4);
    for (const s of masked) {
      expect(s.label).not.toContain('星河示例客户');
      expect(s.label).not.toContain('青岚示范织厂');
      expect(s.label).toContain('已隐藏');
    }

    const full = documentLinkSuggestions(state, msg, { canReadSuppliers: true, canReadCustomers: true });
    expect(full.find(s => s.kind === 'order')?.label).toContain('星河示例客户');
    expect(full.find(s => s.kind === 'purchase')?.label).toContain('青岚示范织厂');

    const src = readPage('modules/EmailsPage.tsx');
    expect(src).toContain('documentLinkSuggestions(state, m, { canReadSuppliers, canReadCustomers })');
    expect(src).toContain("canReadSuppliers ? row.supplier : uiText('已隐藏')");
    expect(src).toContain("canReadCustomers ? row.customer : uiText('已隐藏')");
  });

  it('CC1-07: masks supplier/factory/contact/delivery recipient & address across all 5 dev & QC subpanels when !suppliers:read', () => {
    expect(readPage('DevReferenceSamples.tsx')).toContain("canReadSuppliers?g.movements[0].referenceTransfer!.supplierName:uiText('已隐藏')");
    const incomingSrc = readPage('DevIncomingSamples.tsx');
    expect(incomingSrc).toContain("canReadSuppliers?group.transfer.supplierName:uiText('已隐藏')");
    expect(incomingSrc).toContain("canReadSuppliers?(group.transfer.delivery.recipient+' · '+group.transfer.delivery.address):uiText('已隐藏')");
    const trimSrc = readPage('GarmentTrimTasks.tsx');
    expect(trimSrc).toContain("canReadSuppliers ? task.supplierName : uiText('已隐藏')");
    expect(trimSrc).toContain('...(canReadSuppliers && task.contact ?');
    expect(readPage('DevRounds.tsx')).toContain("canReadSuppliers ? version!.factory : uiText('已隐藏')");
    const qcSrc = readPage('modules/QcWorkbenchPage.tsx');
    expect(qcSrc).toContain("canReadSuppliers ? (maskReportText(task.factory) || uiText('未记录')) : uiText('已隐藏')");
    expect(qcSrc).toContain("canReadSuppliers ? (maskReportText(task.contact) || uiText('未记录')) : uiText('已隐藏')");
  });

  it('CC1-08: TrimCatalogDetails masks supplier maker & supplierInformation without suppliers:read and ProductParts shows 已隐藏 without relations:read', () => {
    const trimSrc = readPage('modules/TrimCatalogDetails.tsx');
    expect(trimSrc).toContain('makerHiddenBySupplier');
    expect(trimSrc).toContain("label:r.id===liveMaker?.id&&liveMakerHidden?uiText('已隐藏'):r.name");
    expect(trimSrc).toContain("value:(!canSeeMaker||makerHiddenBySupplier)?uiText('已隐藏'):maker.name");
    expect(trimSrc).toContain("f.key==='supplierInformation'&&!canSeeSuppliers?uiText('已隐藏'):maskTrimText(profile.parameters[f.key])");

    const partsSrc = readPage('modules/ProductParts.tsx');
    expect(partsSrc).toContain("const canReadCustomers = session.hasPermission('relations:read');");
    expect(partsSrc).toContain("!canReadCustomers ? uiText('已隐藏') : (w.state?.customers.find(x => x.id === c.customerId)?.name || uiText('客户已不存在'))");
  });

  it('CC1-09: developmentTaskProposalDetails, proposalFieldChanges, and proposalAccountRows mask factory/supplier/customer/RFQ prices when unauthorized', () => {
    const state = makeState();
    state.customers.push({ id: 'cust-1', code: 'C01', name: '北辰示例客户', country: 'US', currency: 'USD', creditLimit: 10000, owner: '林澈', ownerId: 'u-1', status: 'active' } as any);
    state.market.suppliers.push({ id: 'sup-1', code: 'S01', name: '远山示范印染厂', country: 'CN', status: 'active', contacts: [], bankAccounts: [] } as any);
    state.devs.push({ id: 'dev-1', code: 'DEV-01', name: '示例夹克', versionIds: ['ver-1'], values: { domain: 'garment' } } as any);
    state.versions.push({ id: 'ver-1', devId: 'dev-1', label: 'R1-A', factoryId: 'sup-1', factory: '远山示范印染厂', minor: false } as any);
    (state as any).rfqs = [{
      id: 'rfq-1',
      code: 'RFQ-01',
      unit: '米',
      state: 'open',
      supplierIds: ['sup-1'],
      quotes: [{ id: 'rq-1', supplierId: 'sup-1', supplier: '远山示范印染厂', price: 28.5, currency: 'CNY', fileIds: [] }],
    }];

    const plans = {
      'dev-1': {
        tasks: [{ versionId: 'ver-1', label: 'R1-A', factory: '远山示范印染厂', canComplete: true, qcCount: 0, originalLoanCount: 0 }],
        followups: { qcCount: 0, originalLoanCount: 0, financialPending: false },
      },
    };
    const taskReview = developmentTaskProposalDetails(
      { type: 'development.task.end', payload: { devId: 'dev-1', versionId: 'ver-1', kind: 'completed', reason: '已完成打样' } } as any,
      state,
      plans,
      { canReadSuppliers: false },
    );
    expect(taskReview?.reason).toBe('');
    expect(taskReview?.rows.map(r => r.value).join(' ')).not.toContain('远山示范印染厂');
    expect(taskReview?.rows.map(r => r.value).join(' ')).toContain('已隐藏');

    const rfqChanges = proposalFieldChanges(
      { type: 'rfq.award', payload: { id: 'rfq-1', quoteId: 'rq-1', supplierId: 'sup-1', price: 28.5 } } as any,
      true,
      state,
      { canReadSuppliers: false, canReadCustomers: false, canReadProcurementPrice: false },
    );
    const rfqText = rfqChanges.rows.map(r => r.value).join(' ');
    expect(rfqText).not.toContain('远山示范印染厂');
    expect(rfqText).not.toContain('28.5');
    expect(rfqText).toContain('已隐藏');

    const orderChanges = proposalFieldChanges(
      { type: 'order.create', payload: { customerId: 'cust-1', currency: 'USD', lines: [{ qty: 10, price: 20 }] } } as any,
      true,
      state,
      { canReadSuppliers: false, canReadCustomers: false, canReadProcurementPrice: false },
    );
    expect(orderChanges.rows.map(r => r.value).join(' ')).not.toContain('北辰示例客户');

    const genericChanges = proposalFieldChanges(
      { type: 'fulfillment.procurement.save', payload: { customerId: 'cust-1', supplierId: 'sup-1', deliverToSupplierId: 'sup-1' } } as any,
      true,
      state,
      { canReadSuppliers: false, canReadCustomers: false, canReadProcurementPrice: false },
    );
    const genericText = genericChanges.rows.map(r => r.value).join(' ');
    expect(genericText).not.toContain('北辰示例客户');
    expect(genericText).not.toContain('远山示范印染厂');

    const acctRows = proposalAccountRows(
      { type: 'market.supplier.bank.save', payload: { supplierId: 'sup-1', currency: 'CNY', accountName: '对公户', bankName: '示例银行', accountNo: '62220001', verification: '已核对' } } as any,
      state,
      { canReadSuppliers: false },
    );
    expect(acctRows?.find(r => r.label === '供应商')?.after).toBe('已隐藏');
  });

  it('CC1-10: SeasonsPage gates trendCustomers, 趋势.csv, SeasonDetail order customer, and TrendDetail customer name/link on relations:read', () => {
    const state = makeState();
    state.customers.push({ id: 'cust-1', code: 'C01', name: '云川示例买手', country: 'UK', currency: 'GBP', creditLimit: 0, owner: '林澈', ownerId: 'u-1', status: 'active' } as any);
    state.market.quotations.push({ id: 'qt-1', code: 'QT-100', customerId: 'cust-1', lines: [{ id: 'ql-1', productId: 'prod-1' }] } as any);
    const trend = { id: 'tr-1', name: '示范趋势', type: 'color', seasonId: 's-1', source: '展讯', productIds: ['prod-1'], fileIds: [] } as any;

    expect(trendCustomers(state, trend, { canReadCustomers: false })).toEqual([{ id: 'cust-1', name: '已隐藏', codes: ['QT-100'] }]);
    expect(trendCustomers(state, trend, { canReadCustomers: true })).toEqual([{ id: 'cust-1', name: '云川示例买手', codes: ['QT-100'] }]);

    const src = readPage('modules/SeasonsPage.tsx');
    expect(src).toContain("canReadCustomers = session.hasPermission('relations:read')");
    expect(src).toContain('trendCustomers(state, t, { canReadCustomers })');
    expect(src).toContain("canReadCustomers ? o.customer : uiText('已隐藏')");
    expect(src).toContain('canReadCustomers && canOpenCrm');
    expect(src).toContain('const convertCustomerOptions = canReadCustomers');
  });

  it('CC1-Polish: masks procurement prices/vendor/factory/customer in proposalFieldChanges, QC group contacts, OrderActualCostPanel table/export/drawer, TrimCatalogDetails maker without relations:read, and ProductParts CustomerCodeDialog', () => {
    const state = makeState();
    const procMasked = proposalFieldChanges(
      { type: 'fulfillment.procurement.amend', payload: { id: 'po-1', price: 88.5, supplier: '示例印染厂', contact: '李主管' } } as any,
      true,
      state,
      { canReadSuppliers: false, canReadCustomers: false, canReadProcurementPrice: false, canReadCost: false },
    );
    expect(procMasked.rows.some(r => r.value.includes('88.5') || r.value.includes('示例印染厂'))).toBe(false);

    const qcMasked = proposalFieldChanges(
      { type: 'fulfillment.qc.request', payload: { factory: '示例成衣厂', contact: '周厂长' } } as any,
      true,
      state,
      { canReadSuppliers: false, canReadCustomers: false, canReadProcurementPrice: false },
    );
    expect(qcMasked.rows.some(r => r.value.includes('示例成衣厂') || r.value.includes('周厂长'))).toBe(false);

    const groupsMasked = groupTasks(
      [{ id: 'qc-1', code: 'QC-1', factory: '示例厂', location: '一车间', contact: '张联络', due: '2026-12-31', state: 'pending', createdAt: '2026-12-31T00:00:00Z', domain: 'fabric', kind: 'sample', reportIds: [], source: { kind: 'version', devId: 'd1', versionId: 'v1' }, requestedBy: '林澈', assignee: '' } as any],
      state,
      false,
    );
    expect(groupsMasked[0].factory).toBe('已隐藏');
    expect(groupsMasked[0].contacts).toEqual([]);

    const costSrc = readPage('modules/OrderActualCostPanel.tsx');
    expect(costSrc).toContain("canReadCustomers ? r.customer : uiText('已隐藏')");
    expect(costSrc).toContain("canReadSuppliers ? e.vendor : (e.vendor ? uiText('已隐藏') : '')");
    expect(costSrc).toContain('!payingWritable && paying');
    expect(costSrc).toContain('!voidingWritable && voiding');

    const trimSrc = readPage('modules/TrimCatalogDetails.tsx');
    expect(trimSrc).toContain("(!canSeeMaker||makerHiddenBySupplier)?uiText('已隐藏'):maker.name");

    const partsSrc = readPage('modules/ProductParts.tsx');
    expect(partsSrc).toContain("disabled={writeLocked || !canReadCustomers}");
    expect(partsSrc).toContain("const canWrite = session.hasPermission('products:write') && canReadCustomers;");
  });
});
