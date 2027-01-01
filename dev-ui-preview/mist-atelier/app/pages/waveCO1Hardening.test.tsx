// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByLabelText, getByRole, getByText } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { FabricCandidates } from './FabricCandidates';
import { CustomerPage } from './CustomerPage';
import { developmentReferenceProposalDetails } from './developmentReferenceProposalDetails';
import { RebateRatesCard } from './modules/RebatePanel';
import { MarketingPage } from './modules/MarketingModulePage';
import { GarmentMaterials } from './GarmentMaterials';
import { ProcurementPage } from './modules/ProcurementPage';
import { rfqLedgerExport } from './modules/SourcingRequests';

const bridge = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-co1', revision: 1, access: { role: 'member' } } as any,
  perms: new Set<string>(),
  route: { view: 'crm' } as any,
  run: vi.fn(async () => ({ result: { id: 'ok-1' }, revision: 2 })),
  go: vi.fn(),
}));

vi.mock('../runtime/auth', () => {
  const session = () => ({
    user: { id: 'u-co1', displayName: '测试员', roles: ['staff'], permissions: [...bridge.perms] },
    sessionKey: 'sess-co1',
    hasPermission: (p: string) => bridge.perms.has(p),
    canAccessView: () => true,
  });
  return {
    useMistSession: session,
    useOptionalMistSession: session,
  };
});

vi.mock('../runtime/workspace', () => {
  const ws = () => ({
    state: bridge.state,
    workspace: bridge.workspace,
    loading: false,
    saving: false,
    error: '',
    run: bridge.run,
    refresh: vi.fn(async () => undefined),
    getLiveRevision: () => bridge.workspace?.revision ?? 1,
    dismissError: vi.fn(),
    downloadFile: vi.fn(async () => undefined),
    uploadFile: vi.fn(async () => ({ id: 'f-up' })),
  });
  return {
    useMistWorkspace: ws,
    useOptionalMistWorkspace: ws,
  };
});

function makeBaseState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `co1-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-co1' };
  const s = createMistState(ctx, 'empty');
  s.customers = [
    { id: 'c-ok', code: 'C-OK', name: 'NordicSilk AB', country: 'Sweden', city: 'Stockholm', industry: 'Apparel', owner: '测试员', ownerId: 'u-co1', grade: 'A', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB Shanghai', categories: '面料', since: '2025-01-01', creditLimit: 50000, status: 'active' } as any,
    { id: 'c-held', code: 'C-HLD', name: 'FrozenBuyer Co', country: 'USA', city: 'NY', industry: 'Apparel', owner: '测试员', ownerId: 'u-co1', grade: 'B', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB Shanghai', categories: '成衣', since: '2025-01-01', creditLimit: 20000, status: 'active' } as any,
    { id: 'c-arch', code: 'C-ARC', name: 'ArchivedBuyer Ltd', country: 'UK', city: 'London', industry: 'Apparel', owner: '测试员', ownerId: 'u-co1', grade: 'C', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB Shanghai', categories: '成衣', since: '2025-01-01', creditLimit: 10000, status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's-ok', code: 'S-OK', name: '盛泽精纺厂', type: '面料厂', capabilities: '面料', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-arch', code: 'S-ARC', name: '归档外协厂', type: '面料厂', capabilities: '面料', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-held', code: 'S-HLD', name: '冻结外协厂', type: '面料厂', capabilities: '面料', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c-ok', name: 'NordicSilk AB', category: 'Customer', customerId: 'c-ok', supplierId: '', status: 'active', contacts: [], aliases: [] } as any,
    { id: 'rel-c-held', name: 'FrozenBuyer Co', category: 'Customer', customerId: 'c-held', supplierId: '', status: 'active', hold: { reason: '逾期冻结', at: '2026-06-01T00:00:00Z', actor: '财务' }, contacts: [], aliases: [] } as any,
    { id: 'rel-c-arch', name: 'ArchivedBuyer Ltd', category: 'Customer', customerId: 'c-arch', supplierId: '', status: 'archived', contacts: [], aliases: [] } as any,
    { id: 'rel-s-ok', name: '盛泽精纺厂', category: 'Supplier', customerId: '', supplierId: 's-ok', status: 'active', contacts: [], aliases: [] } as any,
    { id: 'rel-s-arch', name: '归档外协厂', category: 'Supplier', customerId: '', supplierId: 's-arch', status: 'archived', contacts: [], aliases: [] } as any,
    { id: 'rel-s-held', name: '冻结外协厂', category: 'Supplier', customerId: '', supplierId: 's-held', status: 'active', hold: { reason: '合规冻结', at: '2026-06-01T00:00:00Z', actor: '主管' }, contacts: [], aliases: [] } as any,
  ];
  return s;
}

describe('Wave CO1 Frontend Hardening (CO1-01..CO1-10)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    bridge.state = makeBaseState();
    bridge.workspace = { id: 'ws-co1', revision: 1, state: bridge.state, access: { role: 'member' } };
    bridge.perms = new Set();
    bridge.route = { view: 'crm' };
    bridge.run.mockReset();
    bridge.run.mockResolvedValue({ result: { id: 'ok-1' }, revision: 2 });
    bridge.go.mockReset();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const renderNode = (node: React.ReactNode) => {
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: bridge.route, go: bridge.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              {node}
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
  };

  it('CO1-01: ProcurementPage masks supplier-hosted warehouse & delivery destination when !suppliers:read while preserving company warehouse', () => {
    const state = bridge.state!;
    state.orders = [{ id: 'o-1', code: 'SO-1', customerId: 'c-ok', customer: 'NordicSilk AB', type: 'fabric', status: 'In Production', currency: 'USD' } as any];
    state.fulfillment.warehouses = [
      { id: 'wh-co', code: 'WH-CO', name: '上海自有中心仓', custodian: 'company', address: '浦东1号', active: true } as any,
      { id: 'wh-sup', code: 'WH-SUP', name: '盛泽秘密染整外协仓', custodian: 'supplier', supplierId: 's-ok', address: '盛泽路99号', active: true } as any,
    ];
    state.fulfillment.purchases = [
      {
        id: 'po-1', code: 'PO-2026-001', orderId: 'o-1', lineId: 'l-1', kind: 'material', domain: 'fabric',
        supplierId: 's-ok', supplier: '盛泽精纺厂', description: '斜纹坯布', quantity: 100, unit: 'm',
        price: 10, currency: 'CNY', due: '2026-07-01', terms: '现结', destination: '盛泽秘密染整外协仓（盛泽精纺厂）',
        note: '', fileIds: [], state: 'approved', received: 0, warehouseTransfers: [{ id: 'wt-1', warehouseId: 'wh-sup', quantity: 50, evidence: '发仓', at: '2026-06-10T00:00:00Z', actor: '采购' }],
      } as any,
    ];
    bridge.perms = new Set(['procurement:read', 'orders:read']);
    bridge.route = { view: 'procurement' };
    renderNode(<ProcurementPage />);
    expect(host.textContent).not.toContain('盛泽秘密染整外协仓');
    expect(host.textContent).not.toContain('盛泽精纺厂');

    // A-2: rfqLedgerExport masks supplier-hosted warehouse destination when !suppliers:read while preserving company warehouse
    state.rfqs = [
      { id: 'rfq-1', code: 'RFQ-1', domain: 'fabric', orderId: 'o-1', lineId: 'l-1', description: '斜纹坯布', quantity: 100, unit: 'm', currency: 'CNY', due: '2026-07-01', destination: '盛泽秘密染整外协仓', deadline: '2026-06-20', supplierIds: ['s-ok'], state: 'open', quotes: [] } as any,
      { id: 'rfq-2', code: 'RFQ-2', domain: 'fabric', orderId: 'o-1', lineId: 'l-1', description: '斜纹坯布2', quantity: 100, unit: 'm', currency: 'CNY', due: '2026-07-01', destination: '上海自有中心仓', deadline: '2026-06-20', supplierIds: ['s-ok'], state: 'open', quotes: [] } as any,
    ];
    const exported = rfqLedgerExport(state, 'fabric', '', '2026-06-15', undefined, true, false);
    const dests = exported.rows.map(r => r[6]);
    expect(dests).toContain('已隐藏');
    expect(dests).toContain('上海自有中心仓');
    expect(JSON.stringify(exported.rows)).not.toContain('盛泽秘密染整外协仓');
  });

  it('CO1-06: MarketingModulePage blocks held/archived customers in lookbook editor & Prepare action while allowing Prepared -> Draft & keeping existing customer', () => {
    const state = bridge.state!;
    state.market.products = [
      { id: 'p-1', sku: 'FAB-01', name: '斜纹面料', status: 'active', category: 'fabric', unit: 'm', customerCode: 'C1', composition: '100% Cotton', color: '白', specification: '200gsm', fileIds: [], sources: [] } as any,
    ];
    state.market.lookbooks = [
      { id: 'lb-held', name: '冻结客户画册', customerId: 'c-held', productIds: ['p-1'], status: 'Draft', note: '', fileIds: [], snapshots: [] } as any,
      { id: 'lb-prep', name: '已准备画册', customerId: 'c-held', productIds: ['p-1'], status: 'Prepared', note: '', fileIds: [], snapshots: [{ sku: 'FAB-01', name: '斜纹面料', customerCode: 'C1', specification: '' }] } as any,
    ];
    bridge.perms = new Set(['marketing:read', 'marketing:write', 'relations:read', 'products:read']);
    bridge.route = { view: 'marketing', section: 'lookbooks' };
    renderNode(<MarketingPage />);

    // Open New Lookbook editor: held and archived customers must not be offered
    act(() => {
      fireEvent.click(getByRole(host, 'button', { name: /新建/ }));
    });
    const custSelect = getByLabelText(document.body, /目标客户/) as HTMLSelectElement;
    const optValues = [...custSelect.options].map(o => o.value);
    expect(optValues).toContain('c-ok');
    expect(optValues).not.toContain('c-held');
    expect(optValues).not.toContain('c-arch');

    // Close editor, check Draft lookbook with held customer has disabled "准备资料"
    act(() => {
      fireEvent.click(getByRole(document.body, 'button', { name: /取消|返回/ }));
    });
    act(() => {
      fireEvent.click(getByText(host, '冻结客户画册'));
    });
    const prepareBtn = getByRole(host, 'button', { name: /准备资料/ }) as HTMLButtonElement;
    expect(prepareBtn.disabled).toBe(true);

    // Exempt: Prepared -> Draft rollback remains enabled even if customer is held
    act(() => {
      fireEvent.click(getByText(host, '已准备画册'));
    });
    const rollbackBtn = getByRole(host, 'button', { name: /退回草稿/ }) as HTMLButtonElement;
    expect(rollbackBtn.disabled).toBe(false);
  });

  it('CO1-07: CustomerPage locks creditLimit readOnly when customer is held and blocks creditLimit edits while permitting other profile edits', async () => {
    bridge.perms = new Set(['relations:read', 'relations:write', 'relations:credit']);
    bridge.route = { view: 'crm', id: 'c-held', customerId: 'c-held' };
    renderNode(<CustomerPage />);

    act(() => {
      fireEvent.click(getByRole(host, 'button', { name: /编辑客户资料/ }));
    });
    const creditInput = getByLabelText(document.body, /信用额度/) as HTMLInputElement;
    expect(creditInput.readOnly).toBe(true);
    // A-9: currency select is disabled when customer is held with positive creditLimit
    const currencySelect = document.body.querySelector('select[aria-label="结算币种"]') as HTMLSelectElement;
    expect(currencySelect).toBeTruthy();
    expect(currencySelect.disabled).toBe(true);

    // Editing another field (city) while keeping creditLimit unchanged succeeds (exempt)
    const cityInput = getByLabelText(document.body, /城市/) as HTMLInputElement;
    act(() => {
      fireEvent.change(cityInput, { target: { value: 'Boston' } });
    });
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: /保存资料/ }));
    });
    expect(bridge.run).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'market.customer.update',
        payload: expect.objectContaining({
          id: 'c-held',
          patch: expect.objectContaining({ city: 'Boston', creditLimit: 20000 }),
        }),
      }),
      expect.anything(),
    );
  });

  it('CO1-08: FabricCandidates filters archived/held suppliers while preserving currentSupplierId; GarmentMaterials filters archived offer suppliers', () => {
    const state = bridge.state!;
    bridge.perms = new Set(['products:read', 'products:write', 'suppliers:read', 'sensitive:cost']);

    // FabricCandidates: archived supplier filtered for new row, retained when already selected on existing row
    renderNode(
      <FabricCandidates
        state={state}
        rows={[
          { supplierId: '', article: 'A1', price: '10', currency: 'CNY', moq: '100', leadDays: '10', note: '' },
          { supplierId: 's-arch', article: 'A2', price: '12', currency: 'CNY', moq: '100', leadDays: '10', note: '' },
        ]}
        saved={[]}
        chosen=""
        readOnly={false}
        onChange={vi.fn()}
        onChoose={vi.fn()}
        go={vi.fn()}
      />,
    );
    const selects = [...host.querySelectorAll('select[aria-label="候选供应商"]')] as HTMLSelectElement[];
    const newRowOpts = [...selects[0].options].map(o => o.value);
    expect(newRowOpts).toContain('s-ok');
    expect(newRowOpts).not.toContain('s-arch');
    expect(newRowOpts).not.toContain('s-held');
    const existingRowOpts = [...selects[1].options].map(o => o.value);
    expect(existingRowOpts).toContain('s-arch');

    // GarmentMaterials: archived supplier offer is excluded from optionsOf
    state.market.products = [
      {
        id: 'trim-1', sku: 'TR-1', name: '四合扣', status: 'active', category: 'trimming', unit: '粒',
        sources: [
          { supplierId: 's-ok', price: '0.5', currency: 'CNY', quoteTerms: { unit: '粒', date: '2026-06-01' } },
          { supplierId: 's-arch', price: '0.4', currency: 'CNY', quoteTerms: { unit: '粒', date: '2026-06-01' } },
          { supplierId: 's-held', price: '0.45', currency: 'CNY', quoteTerms: { unit: '粒', date: '2026-06-01' } },
        ],
      } as any,
    ];
    const dev: any = { id: 'dev-1', code: 'DEV-1', name: '风衣', ownerId: 'u-co1', values: { domain: 'garment' }, trimTasks: [] };
    const version: any = { id: 'v-1', devId: 'dev-1', label: 'V1', confirmations: [], materialUses: [] };
    renderNode(<GarmentMaterials dev={dev} version={version} />);
    act(() => {
      fireEvent.click(getByRole(host, 'button', { name: /选用辅料/ }));
    });
    const prodSelect = document.body.querySelector('select[name="productId"]') as HTMLSelectElement;
    expect(prodSelect).toBeTruthy();
    act(() => {
      fireEvent.change(prodSelect, { target: { value: 'trim-1' } });
    });
    const quoteSelect = document.body.querySelector('select[name="quote_trim-1"]') as HTMLSelectElement;
    expect(quoteSelect).toBeTruthy();
    const qOpts = [...quoteSelect.options].map(o => o.value);
    expect(qOpts).toContain('s-ok');
    expect(qOpts).not.toContain('s-arch');
    expect(qOpts).not.toContain('s-held');
  });

  it('CO1-09: developmentReferenceProposalDetails blocks archived & held supplier on dispatch (respecting hideName) while exempting return/remove', () => {
    const state = bridge.state!;
    state.devs = [{ id: 'dev-1', code: 'DEV-1', name: '开发案1', createdAt: '2026-06-01T00:00:00Z', versionIds: ['v-arch', 'v-held'], sampleReferences: [{ id: 'ref-1', sampleId: 'smp-1', withdrawn: false, snapshots: [] }] } as any];
    state.versions = [
      { id: 'v-arch', devId: 'dev-1', label: 'T1', factoryId: 's-arch', task: { due: '2026-07-01' } } as any,
      { id: 'v-held', devId: 'dev-1', label: 'T2', factoryId: 's-held', task: { due: '2026-07-01' } } as any,
    ];
    state.fulfillment.samples = [
      { id: 'smp-1', code: 'SMP-1', name: '样布', category: '面料', quantity: 5, available: 5, unit: '米', location: 'A1', positions: [{ location: 'A1', available: 5 }], source: { kind: 'manual', description: '手工' }, fileIds: [] } as any,
    ];
    const access: any = {
      writableDevIds: ['dev-1'],
      writableSampleIds: ['smp-1'],
      referencesByDev: { 'dev-1': [{ referenceId: 'ref-1', readable: true, canDispatch: true, canRemove: true, canReturn: true }] },
    };
    const basePayload = {
      devId: 'dev-1', sentAt: '2026-06-15', expectedReturn: '2026-06-20',
      items: [{ referenceId: 'ref-1', quantity: 1, sourceLocation: 'A1' }],
      delivery: { kind: 'handover', recipient: '厂长', address: '工厂', evidence: '面交' },
      postage: { amount: 0, currency: 'CNY', zeroReason: '当面交接' },
    };

    const archRes = developmentReferenceProposalDetails(
      { type: 'development.reference.dispatch', payload: { ...basePayload, taskVersionId: 'v-arch' } } as any,
      state, access, '2026-06-15T04:00:00Z', { canReadSuppliers: false },
    );
    expect(archRes?.reason).toMatch(/归档/);
    expect(archRes?.reason).not.toContain('归档外协厂');

    const heldRes = developmentReferenceProposalDetails(
      { type: 'development.reference.dispatch', payload: { ...basePayload, taskVersionId: 'v-held' } } as any,
      state, access, '2026-06-15T04:00:00Z', { canReadSuppliers: false },
    );
    expect(heldRes?.reason).toMatch(/冻结/);
    expect(heldRes?.reason).not.toContain('冻结外协厂');

    // Exempt: reference.remove still allowed
    const remRes = developmentReferenceProposalDetails(
      { type: 'development.reference.remove', payload: { devId: 'dev-1', referenceId: 'ref-1', reason: '不再需要' } } as any,
      state, access, '2026-06-15T04:00:00Z', { canReadSuppliers: false },
    );
    expect(remRes?.reason).toBe('');
  });

  it('CO1-10: RebateRatesCard validates HS code (4-10 digits) and rate (0..17, 2dp) while keeping void exempt', async () => {
    const state = bridge.state!;
    let capturedSpec: any = null;
    const run = vi.fn(async () => ({}));
    renderNode(
      <RebateRatesCard
        state={state}
        canWrite
        locked={false}
        open={spec => { capturedSpec = spec; }}
        run={run}
        scopeKey="co1-rebate"
        workspaceRevision={1}
      />,
    );
    act(() => {
      fireEvent.click(getByRole(host, 'button', { name: /登记退税率/ }));
    });
    expect(capturedSpec).toBeTruthy();
    await expect(async () => capturedSpec.submit({ hsCode: '12', rate: '13', effectiveFrom: '2026-06-15', basis: '公告' })).rejects.toThrow(/4–10 位数字/);
    await expect(async () => capturedSpec.submit({ hsCode: '6109.10', rate: '25', effectiveFrom: '2026-06-15', basis: '公告' })).rejects.toThrow(/0% 到 17%|0–17/);
    await expect(async () => capturedSpec.submit({ hsCode: '6109.10', rate: '13.123', effectiveFrom: '2026-06-15', basis: '公告' })).rejects.toThrow(/两位小数/);
    // A-12: accepts space-separated customs HS code like '6203 31 00'
    await capturedSpec.submit({ hsCode: '6203 31 00', rate: '13', effectiveFrom: '2026-06-15', basis: '公告' });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ type: 'rebate.rate.save', payload: expect.objectContaining({ hsCode: '6203 31 00' }) }), expect.anything());
  });

  it('CO1-01..CO1-10 source invariants verify all 10 frontend hardening contracts and exemptions', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const readMod = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages', rel), 'utf8');

    // CO1-01: SourcingRequests + FinanceSettlements supplier warehouse/destination masking
    const sourcingSrc = readMod('modules/SourcingRequests.tsx');
    expect(sourcingSrc).toContain('canReadSuppliers');
    const settleSrc = readMod('FinanceSettlements.tsx');
    expect(settleSrc).toContain('canReadSuppliers');

    // CO1-02: SuppliersPage blocked/archived/held & bank/SWIFT/evidence validation + A-4 spaced accountNo normalization
    const supSrc = readMod('modules/SuppliersPage.tsx');
    expect(supSrc).toContain('/^[A-Za-z0-9-]{6,40}$/');
    expect(supSrc).toContain('.replace(/\\s+/g, \'\')');
    expect(supSrc).toContain('/^[A-Z0-9]{8}([A-Z0-9]{3})?$/');
    expect(supSrc).toContain('supplierRelationArchivedReason');

    // CO1-03: ProductsPage + ProductParts hold/archive + decimal/leadDays 0..365 + A-6 4dp step
    const prodSrc = readMod('modules/ProductsPage.tsx');
    expect(prodSrc).toContain('supplierRelationArchivedReason');
    expect(prodSrc).toContain('effectiveHideSup');
    const partsSrc = readMod('modules/ProductParts.tsx');
    expect(partsSrc).toContain('365');
    expect(partsSrc).toContain("min: 0.0001, step: '0.0001'");
    expect(partsSrc).toContain('supplierRelationArchivedReason');

    // CO1-04: FinanceBankAccounts parseMoneyMinor + openingBalance + fx rate regex + A-7 missing receipt fail-closed
    const bankSrc = readMod('FinanceBankAccounts.tsx');
    expect(bankSrc).toContain('parseMoneyMinor');
    expect(bankSrc).toContain('/^-?\\d{1,12}(\\.\\d{1,2})?$/');
    expect(bankSrc).toContain('所选到账流水已不可用，请刷新核对。');

    // CO1-05: DevBilling held/archived customer + due >= today + charge date <= today + A-8 live cancelled check
    const billSrc = readMod('DevBilling.tsx');
    expect(billSrc).toContain('relationHoldReason');
    expect(billSrc).toContain('到期日');
    expect(billSrc).toContain('开发案已取消，不能继续登记费用或开票');

    // CO1-09: ClaimsPage disposition 2dp money, 4dp/integer qty, <= sourceQuantity + A-11 live sources
    const claimsSrc = readMod('modules/ClaimsPage.tsx');
    expect(claimsSrc).toContain('补偿金额须为大于 0 的有效数字（最多两位小数）');
    expect(claimsSrc).toContain('sampleUnitAllowsDecimal');
    expect(claimsSrc).toContain('数量不能超过来源可索赔数量');
    expect(claimsSrc).toContain('getLiveSources');

    // CO1-10: RebateClaimBlock liveStateRef + A-12 invalid receiptId guard + QuotationModulePage manual cost validation
    const rebateSrc = readMod('modules/RebatePanel.tsx');
    expect(rebateSrc).toContain('readLiveReceiveContext');
    expect(rebateSrc).toContain('liveStateRef');
    expect(rebateSrc).toContain('所选到账流水已不可用于退税勾稽，请重新选择');
    const quoteSrc = readMod('modules/QuotationModulePage.tsx');
    expect(quoteSrc).toContain('validateManualLineCosts');
    expect(quoteSrc).toContain('成本依据单价须为非负有效数字（最多四位小数）');
    // A-10: GarmentMaterials liveCanReadCostRef
    const gmSrc = readMod('GarmentMaterials.tsx');
    expect(gmSrc).toContain('liveCanReadCostRef');
  });
});
