// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByPlaceholderText, getByRole, getByText } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { InventoryPage } from './modules/InventoryPage';
import { repairDispatchSpec, repairRecordSpec, repairReturnSpec } from './modules/ClaimRepairWork';
import { developmentFactoryOptions } from './DevCreatePage';
import { NewRoundDialog } from './DevRounds';
import { SamplesPage } from './modules/SamplesPage';
import { quotationFlags } from './modules/QuotationsPage';

const bridge = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-cn1', revision: 1, access: { role: 'member' } } as any,
  perms: new Set<string>(),
  route: { view: 'inventory' } as any,
  run: vi.fn(async () => ({ result: { id: 'ok-1' }, revision: 2 })),
  go: vi.fn(),
}));

vi.mock('../runtime/auth', () => {
  const session = () => ({
    user: { id: 'u-cn1', displayName: '测试员', roles: ['staff'], permissions: [...bridge.perms] },
    sessionKey: 'sess-cn1',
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
  });
  return {
    useMistWorkspace: ws,
    useOptionalMistWorkspace: ws,
  };
});

function makeBaseState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `cn1-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-cn1' };
  const s = createMistState(ctx, 'empty');
  s.customers = [
    { id: 'c-1', code: 'C-1', name: 'NordicSilk AB', country: 'Sweden', city: 'Stockholm', currency: 'USD', creditLimit: 0, status: 'active' } as any,
    { id: 'c-held', code: 'C-H', name: 'FrozenBuyer Co', country: 'USA', city: 'NY', currency: 'USD', creditLimit: 0, status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's-ok', code: 'S-OK', name: '盛泽精纺厂', type: '面料厂', capabilities: '面料', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-3pl', code: 'S-3PL', name: '华东三方仓储', type: '服务商', capabilities: '仓储', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-paused', code: 'S-PAU', name: '暂停染整厂', type: '印染厂', capabilities: '面料', country: '中国', defaultCurrency: 'CNY', status: 'paused', statusFrom: '2026-05-01', blockReason: '整改', contacts: [] } as any,
    { id: 's-arch', code: 'S-ARC', name: '归档面料厂', type: '面料厂', capabilities: '面料', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-held', code: 'S-HLD', name: '冻结织造厂', type: '面料厂', capabilities: '面料', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c1', name: 'NordicSilk AB', category: 'Customer', customerId: 'c-1', supplierId: '', status: 'active', aliases: [] } as any,
    { id: 'rel-ch', name: 'FrozenBuyer Co', category: 'Customer', customerId: 'c-held', supplierId: '', status: 'active', hold: { reason: '信用冻结', at: '2026-06-01T00:00:00Z', actor: '财务' }, aliases: [] } as any,
    { id: 'rel-s-ok', name: '盛泽精纺厂', category: 'Supplier', customerId: '', supplierId: 's-ok', status: 'active', aliases: [] } as any,
    { id: 'rel-s-3pl', name: '华东三方仓储', category: 'Supplier', customerId: '', supplierId: 's-3pl', status: 'active', aliases: [] } as any,
    { id: 'rel-s-arch', name: '归档面料厂', category: 'Supplier', customerId: '', supplierId: 's-arch', status: 'archived', aliases: [] } as any,
    { id: 'rel-s-held', name: '冻结织造厂', category: 'Supplier', customerId: '', supplierId: 's-held', status: 'active', hold: { reason: '合规冻结', at: '2026-06-01T00:00:00Z', actor: '主管' }, aliases: [] } as any,
  ];
  return s;
}

describe('Wave CN1 Frontend Hardening (CN1-01..CN1-10)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    bridge.state = makeBaseState();
    bridge.workspace = { id: 'ws-cn1', revision: 1, state: bridge.state, access: { role: 'member' } };
    bridge.perms = new Set();
    bridge.route = { view: 'inventory' };
    bridge.run.mockReset();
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

  it('CN1-01: InventoryPage masks supplier-hosted warehouse name & closes search oracle when !suppliers:read', () => {
    const state = bridge.state!;
    state.orders = [{ id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'NordicSilk AB', type: 'fabric', status: 'In Production', currency: 'USD' } as any];
    state.orderLines = [{ id: 'l-1', orderId: 'o-1', style: 'ST-1', name: '斜纹布', qty: 100, unit: 'm', price: 10, state: 'open' } as any];
    state.fulfillment.warehouses = [
      { id: 'wh-co', code: 'WH-CO', name: '上海中心仓', address: '浦东1号', custodian: 'company', active: true } as any,
      { id: 'wh-sup', code: 'WH-SUP', name: '盛泽精纺外协仓', address: '盛泽工业园88号', custodian: 'supplier', supplierId: 's-ok', active: true } as any,
    ];
    state.fulfillment.stock = [
      {
        id: 'st-1', orderId: 'o-1', lineId: 'l-1', name: '斜纹布批次', unit: 'm', quantity: 50, available: 50,
        warehouseId: 'wh-sup', location: 'A-01', positions: [{ location: 'A-01', available: 50 }],
        owner: '公司', createdAt: '2026-06-10T00:00:00Z',
      } as any,
    ];
    bridge.perms = new Set(['inventory:read']);
    renderNode(<InventoryPage />);
    expect(document.body.textContent).not.toContain('盛泽精纺外协仓');
    expect(document.body.textContent).not.toContain('盛泽工业园88号');
    expect(document.body.textContent).toContain('已隐藏');

    const searchInput = getByPlaceholderText(host, /搜索名称/);
    act(() => {
      fireEvent.change(searchInput, { target: { value: '盛泽精纺外协仓' } });
    });
    expect(host.textContent).toContain('没有符合条件的库存');
  });

  it('CN1-02: ClaimRepairWork blocks archived supplier relations on record/dispatch and masks supplier-hosted warehouse on repairReturnSpec', async () => {
    const state = bridge.state!;
    state.fulfillment.warehouses = [
      { id: 'wh-sup-ok', code: 'WH-1', name: '盛泽精纺仓', address: '苏州', custodian: 'supplier', supplierId: 's-ok', active: true } as any,
      { id: 'wh-sup-arch', code: 'WH-2', name: '归档面料仓', address: '湖州', custodian: 'supplier', supplierId: 's-arch', active: true } as any,
    ];
    const goods: any = { id: 'g-1', claimId: 'cl-1', dispositionId: 'd-1', source: { productionId: 'p-1' } };
    const record: any = { id: 'rec-1', batchNumber: 'B-1', quantity: 10, unit: '件', warehouseId: 'wh-sup-ok', location: 'R1' };
    const cmd = vi.fn(async () => ({}));

    const recSpec = repairRecordSpec(state, goods, record, cmd, 1, true);
    const supField = recSpec.fields.find(f => f.key === 'supplierId');
    expect(supField?.options?.some(o => o.value === 's-arch')).toBe(false);
    expect(supField?.options?.some(o => o.value === 's-ok')).toBe(true);
    await expect(async () => recSpec.submit({ supplierId: 's-arch', technician: '张工', completedAt: '2026-06-15', basis: '返修' })).rejects.toThrow(/归档/);

    const dispSpec = repairDispatchSpec(state, goods, record, cmd, 1, true);
    const siteField = dispSpec.fields.find(f => f.key === 'warehouseId');
    expect(siteField?.options?.some(o => o.value === 'wh-sup-arch')).toBe(false);
    await expect(async () => dispSpec.submit({ warehouseId: 'wh-sup-arch', location: 'L1', date: '2026-06-15', recipient: '李', reference: 'REF', basis: '送修' })).rejects.toThrow(/不可用|归档/);

    const retSpec = repairReturnSpec(state, goods, record, { id: 'trip-1', supplierName: '盛泽精纺厂' } as any, cmd, 1, false);
    expect(String(retSpec.initialValues.place)).not.toContain('盛泽精纺仓');
    expect(String(retSpec.initialValues.place)).toContain('已隐藏');
  });

  it('CN1-03: developmentFactoryOptions and NewRoundDialog mark archived supplier relations unavailable', () => {
    const state = bridge.state!;
    const activeOnly = developmentFactoryOptions(state, [], 'fabric', '2026-06-15');
    expect(activeOnly.some(o => o.id === 's-ok' && !o.unavailable)).toBe(true);
    expect(activeOnly.some(o => o.id === 's-arch' || o.id === 's-held' || o.id === 's-paused')).toBe(false);

    const opts = developmentFactoryOptions(state, ['s-arch', 's-held', 's-paused'], 'fabric', '2026-06-15');
    expect(opts.find(o => o.id === 's-ok')?.unavailable).toBe(false);
    expect(opts.find(o => o.id === 's-arch')?.unavailable).toBe(true);
    expect(opts.find(o => o.id === 's-held')?.unavailable).toBe(true);
    expect(opts.find(o => o.id === 's-paused')?.unavailable).toBe(true);

    const dev: any = {
      id: 'dev-1', code: 'DEV-1', name: '面料开发', due: '2026-07-01', versionIds: [],
      values: { domain: 'fabric', factories: ['s-arch'] },
    };
    bridge.perms = new Set(['products:read', 'products:write', 'suppliers:read']);
    renderNode(
      <NewRoundDialog
        open
        state={state}
        dev={dev}
        busy={false}
        failure=""
        factoryOptions={[{ id: 's-arch', name: '归档面料厂', historical: false, unavailable: false }]}
        initial={{ factories: ['s-arch'] }}
        onClose={vi.fn()}
        onAddFactory={vi.fn()}
        onSubmit={vi.fn()}
        onUpload={vi.fn(async () => [])}
      />,
    );
    act(() => {
      fireEvent.click(getByRole(document.body, 'button', { name: /下一步：参与工厂/ }));
    });
    expect(document.body.textContent).toContain('归档');
  });

  it('CN1-04: SamplesPage masks hidden counterparty names in list, manual source, search oracle, and drawerTitle', () => {
    const state = bridge.state!;
    state.fulfillment.samples = [
      {
        id: 'smp-1', code: 'SMP-001', category: '面料', name: 'NordicSilk AB 专属盛泽精纺厂样卡',
        form: '色卡', quantity: 2, available: 2, unit: '份', location: 'S-1',
        source: { kind: 'manual', description: 'NordicSilk AB 来电索要盛泽精纺厂打样' },
        note: '盛泽精纺厂备忘', fileIds: [], createdAt: '2026-06-01T00:00:00Z',
      } as any,
    ];
    bridge.perms = new Set(['products:read']);
    bridge.route = { view: 'samples' };
    renderNode(<SamplesPage />);
    expect(host.textContent).not.toContain('NordicSilk AB');
    expect(host.textContent).not.toContain('盛泽精纺厂');
    expect(host.textContent).toContain('已隐藏');

    const searchInput = getByPlaceholderText(host, /搜索档案号/);
    act(() => {
      fireEvent.change(searchInput, { target: { value: 'NordicSilk AB' } });
    });
    expect(host.textContent).toContain('没有符合条件的样品');
  });

  it('CN1-08: quotationFlags emits neutral approvalRequired without belowCost oracle when !canSeeMarginSignal or costMasked', () => {
    const quote: any = {
      id: 'q-1', code: 'QT-001', customerId: 'c-1', currency: 'USD', status: 'Draft', validUntil: '2099-12-31',
      lines: [{ id: 'l-1', style: 'ST-1', name: '面料', qty: 100, unit: 'm', price: '10', cost: '12' }],
    };
    const withPerm = quotationFlags([quote], quote, '2026-06-15', true);
    expect(withPerm.some(f => f.key === 'belowCost' && f.label === '低于成本或成本待核')).toBe(true);

    const withoutPerm = quotationFlags([quote], quote, '2026-06-15', false);
    expect(withoutPerm.some(f => f.key === 'belowCost')).toBe(false);
    expect(withoutPerm.some(f => f.label.includes('低于成本'))).toBe(false);
    expect(withoutPerm.some(f => f.label === '待业务审批')).toBe(true);

    const costMaskedQuote = { ...quote, costMasked: true, requiresApproval: true };
    const maskedFlags = quotationFlags([costMaskedQuote], costMaskedQuote, '2026-06-15', true);
    expect(maskedFlags.some(f => f.key === 'belowCost')).toBe(false);
    expect(maskedFlags.some(f => f.label === '待业务审批')).toBe(true);
  });

  it('CN1-05/06/07/09/10: source invariants verify exact 2dp money validation, relationHoldReason, tax < billTotal, allocation masking, and strict fee/qty guards', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const readMod = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages', rel), 'utf8');

    const costSrc = readMod('modules/OrderActualCostPanel.tsx');
    expect(costSrc).toContain('手工分摊各单金额合计须与费用总额一致');
    expect(costSrc).toContain('const targetMinor = mistMoneyMinor(numericAmount)');

    const coordSrc = readMod('modules/ClaimCoordination.tsx');
    expect(coordSrc).toContain('parseMoneyMinor2');
    expect(coordSrc).toContain('本次对应金额超过所选到账可用额度');
    const claimsSrc = readMod('modules/ClaimsPage.tsx');
    expect(claimsSrc).toContain('抵扣金额不能超过发票未收余额');
    expect(claimsSrc).toContain('退款金额不能超过贷项未结清余额');

    const mktSrc = readMod('modules/MarketingModulePage.tsx');
    expect(mktSrc).toContain('relationHoldReason');
    expect(mktSrc).toContain('validateMarketMoney2');
    const seasonSrc = readMod('modules/SeasonsPage.tsx');
    expect(seasonSrc).toContain('relationHoldReason');
    expect(seasonSrc).toContain('validateSeasonsMoney2');

    const qcSrc = readMod('modules/QuotationCostingPage.tsx');
    expect(qcSrc).toContain('maskCostText(JSON.stringify(r.result.allocation))');

    const apSrc = readMod('FinancePayables.tsx');
    expect(apSrc).toContain("if (tax >= billTotal) return setFailure('税额须小于价税合计。')");
    const invSrc = readMod('modules/InventoryPage.tsx');
    expect(invSrc).toContain('追偿金额须为大于 0 的有效数字（最多两位小数）');

    const srSrc = readMod('modules/SampleRequests.tsx');
    expect(srSrc).toContain("step: '0.01'");
    expect(srSrc).toContain('样品费须为非负有效数字（最多两位小数）');
    expect(srSrc).toContain('按件计量的索样数量须为正整数');
    expect(srSrc).toContain('按件计量的寄出数量须为正整数');

    // Part A polish invariants (A-1..A-8)
    const invFullSrc = readMod('modules/InventoryPage.tsx');
    expect(invFullSrc).toContain('detailDescription={row => <span>{maskWarehouseName(row)}</span>}');
    expect(invFullSrc).toContain('editorBlockedBySuppliers');
    expect(invFullSrc).toContain('disabled: row => isSupplierHostedWarehouse(row) && !canReadSuppliers');
    expect(claimsSrc).toContain("(row.supplierId || row.custodian === 'supplier') && !canReadSuppliers ? uiText('已隐藏') : row.name");
    const repairSrc = readMod('modules/ClaimRepairWork.tsx');
    expect(repairSrc).toContain("Boolean(w.supplierId)||w.custodian==='supplier'");
    expect(repairSrc).toContain("jobWarehouse&&(jobWarehouse.supplierId||jobWarehouse.custodian==='supplier')");
    expect(mktSrc).toContain('relationHoldReason(liveState, { customerId: picked }, !liveCanRead)');
    expect(mktSrc).toContain("label: uiText('已隐藏')");
    expect(seasonSrc).toContain('const liveArchivedIds = new Set(');
    expect(coordSrc).toContain("if (typeof liveRec.agreed !== 'number' || !Number.isFinite(liveRec.agreed))");
    expect(coordSrc).not.toContain('liveRec.agreed ?? 0');
    const samplesSrc = readMod('modules/SamplesPage.tsx');
    expect(samplesSrc).toContain('sortValue: row => maskSampleText(row.name)');
    const incomingSrc = readMod('DevIncomingSamples.tsx');
    expect(incomingSrc).toContain('本次寄送数量不能超过所选位置当前可用数量');
    expect(incomingSrc).toContain('/^(?:\\d{1,9}(?:\\.\\d{1,4})?|0?\\.\\d{1,4})$/');
  });

  it('CN1-PartA: warehouse catalog fullDetail header masks supplier warehouse name and disables edit without 1-frame flash when !suppliers:read', () => {
    const state = bridge.state!;
    state.fulfillment.warehouses = [
      { id: 'wh-co', code: 'WH-CO', name: '上海中心仓', address: '浦东1号', custodian: 'company', active: true } as any,
      { id: 'wh-sup', code: 'WH-SUP', name: '盛泽秘密外协仓', address: '盛泽秘密工业园', custodian: 'supplier', supplierId: 's-ok', active: true } as any,
    ];
    bridge.perms = new Set(['inventory:read', 'inventory:write']);
    bridge.route = { view: 'inventory' };
    renderNode(<InventoryPage />);
    act(() => {
      fireEvent.click(getByRole(host, 'button', { name: /仓库目录/ }));
    });
    expect(host.textContent).not.toContain('盛泽秘密外协仓');
    expect(host.textContent).not.toContain('盛泽秘密工业园');
    // Click supplier warehouse row to enter fullDetail
    const supCell = getByText(host, 'WH-SUP');
    act(() => {
      fireEvent.click(supCell);
    });
    expect(host.textContent).not.toContain('盛泽秘密外协仓');
    expect(host.textContent).not.toContain('盛泽秘密工业园');
    const editBtn = getByRole(host, 'button', { name: /编辑/ }) as HTMLButtonElement;
    expect(editBtn.disabled).toBe(true);
  });
});
