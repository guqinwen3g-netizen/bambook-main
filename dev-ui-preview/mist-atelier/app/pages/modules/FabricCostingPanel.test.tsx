// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByRole, queryByRole, within } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { buildQuotationDocumentSnapshot } from '../../../../../server/src/shared/mistQuotationDocument';
import { renderQuotationDocumentHtml } from '../../../../../server/src/templates/quotationDocument';
import { Nav } from '../../nav';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import * as mistFabricCosting from '../../../../../server/src/shared/mistFabricCosting';
import { calculateFabricCost } from '../../../../../server/src/shared/mistFabricCosting';
import { FabricCostCalculatorPanel, FabricCostSnapshotDetailCard, FabricCostStandardsPanel, parseKeyValMap } from './FabricCostingPanel';

const store = vi.hoisted(() => ({
  value: null as any,
  permissions: null as string[] | null,
  csv: vi.fn(),
}));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => store.value }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'actor-1', displayName: '合成测试员' },
    hasPermission: (scope: string) => store.permissions === null || store.permissions.includes(scope),
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});
vi.mock('./ModuleWorkbench', async () => {
  const actual = await vi.importActual<any>('./ModuleWorkbench');
  return { ...actual, downloadModuleCsv: store.csv };
});

import { PricingPage } from './PricingPage';
import { QuotationWorkbench } from './QuotationsPage';

let host: HTMLDivElement;
let root: Root;
let route: any;
let ctx: MistContext;
const go = vi.fn();
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function seedSyntheticPricingSetup(state: MistState) {
  let r = applyMistCommand(
    state,
    {
      type: 'platform.fabricCost.material.save',
      payload: { name: '主纤维 A', spec: '合成规格', fiberKey: 'fiber_a', pricePerKg: 100 },
    },
    ctx,
  );
  r = applyMistCommand(
    r.state,
    {
      type: 'platform.fabricCost.material.save',
      payload: { name: '特种纤维 S', spec: '合成特种', fiberKey: 'fiber_s', isSpecialFiber: true, pricePerKg: 500 },
    },
    ctx,
  );
  r = applyMistCommand(
    r.state,
    {
      type: 'platform.fabricCost.standard.save',
      payload: {
        supplierName: '合成测试染织厂 A',
        active: true,
        effectiveFrom: '2026-10-01',
        orderTiers: [
          {
            id: 'tier-std',
            label: '≤2色 · 标准单',
            colorCondition: { maxColors: 2 },
            minMeters: 500,
            processingAdjustment: 0,
            normalYieldFactor: 1.15,
            specialFiberYieldFactors: { fiber_s: 1.25 },
          },
        ],
        baseFeeMatrix: {
          primaryFiberThreshold: 60,
          primaryFiberKeys: ['fiber_a'],
          yarnCountTiers: [
            { yarnCount: 10, highTierFee: 20, blendTierFee: 15 },
            { yarnCount: 20, highTierFee: 30, blendTierFee: 25 },
          ],
        },
        weightRules: {
          baseMinGsm: 400,
          baseMaxGsm: 500,
          heavyTiers: [{ minGsm: 501, maxGsm: 900, feeDelta: 10 }],
          manualReviewAboveGsm: 800,
        },
        selvedgeTextFee: 2,
        seriesAddons: [{ id: 'ser-1', name: '合成系列 Alpha', feePerMeter: 5 }],
        specialBlendAddons: [
          {
            id: 'blend-1',
            name: '主纤维A+特种纤维S',
            primaryFiberKey: 'fiber_a',
            secondaryFiberKey: 'fiber_s',
            tiers: [{ ratioPercent: 20, feeDelta: 10 }],
          },
        ],
        finishAddons: [{ id: 'fin-1', name: '固定整理 I', kind: 'fixed', feePerMeter: 4 }],
      },
    },
    ctx,
  );
  return r.state;
}

function renderPricing() {
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <PricingPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ),
  );
}

function renderQuotation(id: string) {
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'quotations', id, detail: 'full' as const }, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <QuotationWorkbench
              onCreate={vi.fn()}
              onEdit={vi.fn()}
              onRevise={vi.fn()}
              attachments={() => null}
              history={() => null}
            />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ),
  );
}

function setField(label: string | RegExp, value: string, container: HTMLElement = document.body) {
  const el = getByLabelText(container, label) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  act(() => {
    const proto =
      el.tagName === 'TEXTAREA'
        ? HTMLTextAreaElement.prototype
        : el.tagName === 'SELECT'
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
}

async function clickButton(name: string) {
  await act(async () => {
    getAllByRole(document.body, 'button', { name, exact: true })[0].click();
  });
}

beforeEach(() => {
  let seq = 0;
  ctx = { id: () => `fc-${++seq}`, actorName: '合成测试员', actorId: 'actor-1', now: '2026-10-14T00:00:00Z' };
  const state = createMistState(ctx, 'empty');
  state.customers = [{ id: 'cust-1', name: '合成测试客户', country: 'US', city: 'New York' } as any];
  state.market.quotations = [
    {
      id: 'quote-1',
      code: 'QT-SYNTH-001',
      revision: 1,
      customerId: 'cust-1',
      currency: 'USD',
      deliveryTerms: 'FOB',
      paymentTerms: 'T/T',
      validUntil: '2026-11-30',
      status: 'Draft',
      total: '1000.00',
      createdAt: '2026-10-14T00:00:00Z',
      updatedAt: '2026-10-14T00:00:00Z',
      lines: [
        {
          id: 'qline-1',
          name: '合成羊毛呢面料',
          style: 'FAB-001',
          specification: '500g/m',
          family: 'fabric',
          qty: '100',
          unit: '米',
          price: '10.00',
          amount: '1000.00',
          cost: '8.00',
        },
      ],
    } as any,
  ];
  store.permissions = null;
  store.csv.mockReset();
  store.value = {
    state,
    workspace: { id: 'ws-synth' },
    loading: false,
    saving: false,
    pending: null,
    error: '',
    refresh: vi.fn(),
    recover: vi.fn(),
    run: vi.fn(async (cmd: any) => {
      const res = applyMistCommand(store.value.state, cmd, ctx);
      store.value.state = res.state;
      if (route?.view === 'pricing') renderPricing();
      return { result: res.result, requestId: `req-${seq}`, revision: seq };
    }),
  };
  go.mockReset().mockImplementation((view, id, target) => {
    route = { view, id, ...target };
    if (view === 'pricing') renderPricing();
  });
  route = { view: 'pricing', section: 'fabric-cost' };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('面料工艺核价 · 定价联动 · 报价只读依据与 PDF 零泄露', () => {
  it('enforces pricing:admin on standards config and supports material CRUD, version cloning, and status toggle', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'sensitive:cost'];
    route = { view: 'pricing', section: 'fabric-standards' };
    renderPricing();

    expect(host.textContent).toContain('仅拥有定价管理权限的账号可维护');
    // 只读态直接隐藏全部管理写按钮与操作列，不再堆叠灰显按钮
    expect(queryByRole(host, 'button', { name: '新增原料单价' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '批量导入原料参考价' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '新建核价标准' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '编辑' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '删除' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '复制新版' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '停用' })).toBeNull();
    // 仍正常展示只读数据；缺 suppliers:read 时供应商核价标准名脱敏为「标准 V1」
    expect(host.textContent).toContain('主纤维 A');
    expect(host.textContent).toContain('标准 V1');
    expect(host.textContent).not.toContain('合成测试染织厂 A');

    // 切换到 pricing:admin + suppliers:read 后可见供应商核价标准名
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin', 'suppliers:read'];
    renderPricing();
    expect(host.textContent).toContain('合成测试染织厂 A');
    await clickButton('新增原料单价');
    setField('原料名称', '常规纤维 B');
    setField('纤维归类键', 'fiber_b');
    setField('含税单价（CNY/kg）', '50');
    await clickButton('保存原料单价');
    expect(store.value.state.platform.fabricCostMaterials.some((m: any) => m.fiberKey === 'fiber_b' && m.pricePerKg === 50)).toBe(true);

    // 复制新版标准 -> 自动生成 V2
    await clickButton('复制新版');
    await clickButton('保存核价标准');
    const versions = store.value.state.platform.fabricCostStandards.map((s: any) => s.version).sort();
    expect(versions).toEqual([1, 2]);

    // 停用标准
    await clickButton('停用');
    expect(store.value.state.platform.fabricCostStandards.some((s: any) => !s.active)).toBe(true);
  });

  it('calculates fabric cost with supplier deviation, saves snapshot, hands off to FX pricing, and binds fabricCostSnapshotId', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    route = { view: 'pricing', section: 'fabric-cost' };
    renderPricing();

    setField('面料品名 / 布号', '合成样布 X1');
    setField('米克重（g/m）', '500');
    setField('纱支', '20');
    setField('颜色数', '1');
    setField('起订米数（米）', '1000');
    setField('供应商实报价（CNY/米）', '100');
    setField('成分 1 纤维键', 'fiber_a');
    setField('成分 1 占比', '100');

    // raw = 0.5 * 100 * 1.15 = 57.5, baseFee = 30 -> final = 87.50 CNY/米
    // supplier quote 100 -> deviation +12.50 (+14.29%)
    expect(host.querySelector('[data-fabric-cost-result]')?.textContent).toContain('偏高 +14.29%');
    expect(host.textContent).toContain('87.50 CNY/米');

    await clickButton('带入退税外币定价试算');

    // 自动保存核价快照并跳回定价试算页签，填入 87.5 和依据
    expect(store.value.state.platform.fabricCostSnapshots).toHaveLength(1);
    const snap = store.value.state.platform.fabricCostSnapshots[0];
    expect(snap.result.finalExFactoryPriceCny).toBe(87.5);
    expect(route.section).toBe('calculator');
    expect((getByLabelText(host, /^采购成本 CNY/) as HTMLInputElement).value).toBe('87.5');
    expect(host.textContent).toContain(`已关联面料核价 ${snap.code}`);

    // 完善退税与汇率，保存到报价条目并校验透传 fabricCostSnapshotId
    setField(/^退税率 %/, '13');
    setField(/^汇率 CNY \/ USD/, '7.2');
    setField(/^成本加成率 %/, '20');
    setField(/^佣金率 %/, '0');
    setField(/^来源订单 \/ 报价/, 'q:quote-1:qline-1');
    await clickButton('保存定价记录');

    const savedPricing = store.value.state.platform.pricing[0];
    expect(savedPricing.fabricCostSnapshotId).toBe(snap.id);
    expect(savedPricing.quotationId).toBe('quote-1');
    expect(savedPricing.lineId).toBe('qline-1');
  });

  it('shows collapsible internal fabric costing basis on quotation detail only for pricing:read and leaks nothing into external quotation PDF', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    const stdId = store.value.state.platform.fabricCostStandards[0].id;
    let res = applyMistCommand(
      store.value.state,
      {
        type: 'platform.fabricCost.snapshot.save',
        payload: {
          standardId: stdId,
          fabricName: '合成样布 X1',
          input: {
            meterWeightGsm: 500,
            yarnCount: 20,
            colorCount: 1,
            orderMeters: 1000,
            compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
          },
        },
      },
      ctx,
    );
    const snapId = res.result.id as string;
    res = applyMistCommand(
      res.state,
      {
        type: 'platform.pricing.save',
        payload: {
          quotationId: 'quote-1',
          lineId: 'qline-1',
          currency: 'USD',
          purchaseCostCny: 87.5,
          refundRate: 13,
          exchangeRate: 7.2,
          profitMargin: 20,
          commissionRate: 0,
          basis: '合成核价依据',
          fabricCostSnapshotId: snapId,
        },
      },
      ctx,
    );
    res = applyMistCommand(
      res.state,
      { type: 'platform.pricing.apply', payload: { id: res.result.id as string, note: '带回报价' } },
      ctx,
    );
    store.value.state = res.state;

    // 1. 仅 pricing:read 但缺 sensitive:cost / sensitive:profit 时，同样不暴露内部面料核价依据（Wave BL1）
    store.permissions = ['quotations:read', 'pricing:read'];
    renderQuotation('quote-1');
    expect(host.querySelector('[data-quotation-fabric-cost-basis]')).toBeNull();

    // 2. 有 pricing:read + sensitive:cost + sensitive:profit 但缺 suppliers:read：可见核价拆解但隐藏供应商标准名
    store.permissions = ['quotations:read', 'pricing:read', 'sensitive:cost', 'sensitive:profit'];
    renderQuotation('quote-1');
    const basisBlock = host.querySelector('[data-quotation-fabric-cost-basis]');
    expect(basisBlock).toBeTruthy();
    expect(basisBlock!.textContent).toContain('87.50 CNY/米');
    await clickButton('展开核价拆解');
    expect(host.querySelector(`[data-fabric-cost-snapshot-detail="${snapId}"]`)?.textContent).toContain('标准 V1');
    expect(host.querySelector(`[data-fabric-cost-snapshot-detail="${snapId}"]`)?.textContent).not.toContain('合成测试染织厂 A');
    expect(host.querySelector(`[data-fabric-cost-snapshot-detail="${snapId}"]`)?.textContent).toContain('1.15');

    // 补充 suppliers:read 后可见完整供应商核价标准名
    store.permissions = ['quotations:read', 'pricing:read', 'sensitive:cost', 'sensitive:profit', 'suppliers:read'];
    renderQuotation('quote-1');
    expect(host.querySelector(`[data-fabric-cost-snapshot-detail="${snapId}"]`)?.textContent).toContain('合成测试染织厂 A');

    // 2. 无 pricing:read 权限：彻底隐藏内部核价拆解
    store.permissions = ['quotations:read'];
    renderQuotation('quote-1');
    expect(host.querySelector('[data-quotation-fabric-cost-basis]')).toBeNull();
    expect(host.textContent).not.toContain('合成测试染织厂 A');
    expect(host.textContent).not.toContain('内部面料核价依据');

    // 3. 对外报价单 PDF 快照与 HTML 绝对零泄露内部核价拆解/工费/用毛率/原料单价
    const q = store.value.state.market.quotations[0];
    const pdfSnapshot = buildQuotationDocumentSnapshot({
      q,
      issuer: { legalName: '合成外贸公司' } as any,
      customer: { id: 'cust-1', name: '合成测试客户', country: 'US', city: 'New York' },
      family: () => 'fabric',
      draft: false,
      date: '2026-10-14',
      now: '2026-10-14T00:00:00Z',
      actorName: '合成测试员',
      actorId: 'actor-1',
    });
    const pdfHtml = renderQuotationDocumentHtml(pdfSnapshot);
    for (const secret of ['合成测试染织厂 A', '用毛率', '核定总工费', '原料含税成本', 'fiber_a', '1.15', '87.50', snapId]) {
      expect(JSON.stringify(pdfSnapshot)).not.toContain(secret);
      expect(pdfHtml).not.toContain(secret);
    }
  });

  it('supports batch importing fabric material reference prices via CSV/XLSX under pricing:admin gate', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    route = { view: 'pricing', section: 'fabric-standards' };
    renderPricing();

    await clickButton('批量导入原料参考价');
    const dialog = getByRole(document.body, 'dialog', { name: '批量导入原料参考价' });
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    const csv = [
      '原料名称,规格,纤维归类键,特种纤维,含税单价(CNY/kg),备注',
      '主纤维 A,合成规格,fiber_a,否,115.5,调价更新',
      '合成新纤维 C,示例规格 40S,fiber_c,是,320,新增特种',
      '非法原料,,fiber_d,否,-10,负数拦截',
    ].join('\n');
    const file = new File([csv], 'materials.csv', { type: 'text/csv' });
    (file as any).text = async () => csv;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }

    expect(dialog.textContent).toContain('可导入 2 条');
    expect(dialog.textContent).toContain('待修正 1 条');
    expect(dialog.textContent).toContain('更新');
    expect(dialog.textContent).toContain('新增');
    // 非法行应展示与合法行「可导入」对称的 bad 语义红标「待修正」与错误文案
    const previewRoot = dialog.querySelector('[data-material-import-preview]');
    expect(previewRoot?.querySelector('.mist-pill[data-tone="bad"]')?.textContent).toContain('待修正');
    expect(previewRoot?.querySelector('.mist-pill[data-tone="ok"]')?.textContent).toContain('可导入');
    expect(previewRoot?.textContent).toContain('原料含税单价不能为负数');

    await clickButton('导入 2 条原料参考价');
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }

    expect(dialog.textContent).toContain('导入完成：成功 2 条，失败 0 条');
    const updatedA = store.value.state.platform.fabricCostMaterials.find((m: any) => m.fiberKey === 'fiber_a');
    const createdC = store.value.state.platform.fabricCostMaterials.find((m: any) => m.fiberKey === 'fiber_c');
    expect(updatedA?.pricePerKg).toBe(115.5);
    expect(createdC).toMatchObject({ name: '合成新纤维 C', isSpecialFiber: true, pricePerKg: 320 });
  });

  it('guards dirty fabric standard and material dialogs on cancel, Escape, scrim, navigation and beforeunload, and releases cleanly on save', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin', 'suppliers:read'];
    route = { view: 'pricing', section: 'fabric-standards' };

    let attemptNav: ((fn: () => void) => void) | undefined;
    function GuardedPricing() {
      const controller = usePageNavigationController();
      attemptNav = controller.attempt;
      return (
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={controller.register}>
              <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
                <PricingPage />
              </Nav.Provider>
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>
      );
    }
    const renderGuarded = () => act(() => root.render(<GuardedPricing />));
    store.value.run = vi.fn(async (cmd: any) => {
      const res = applyMistCommand(store.value.state, cmd, ctx);
      store.value.state = res.state;
      renderGuarded();
      return { result: res.result, requestId: 'req-guarded', revision: 99 };
    });
    renderGuarded();

    // 1. 原料弹窗干净态取消直接关闭
    await clickButton('新增原料单价');
    expect(queryByRole(document.body, 'dialog', { name: '新增原料参考单价' })).not.toBeNull();
    await clickButton('取消');
    expect(queryByRole(document.body, 'dialog', { name: '新增原料参考单价' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 2. 原料弹窗脏态拦截取消、beforeunload、站内导航；保存失败 restore 后仍拦截；保存成功 release 放行
    await clickButton('新增原料单价');
    setField('原料名称', '草稿纤维 Z');
    setField('纤维归类键', 'fiber_z');
    setField('含税单价（CNY/kg）', '88');

    const unloadMat = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadMat);
    expect(unloadMat.defaultPrevented).toBe(true);

    await clickButton('取消');
    const confirmMat = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(confirmMat, 'button', { name: '继续编辑' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '新增原料参考单价' })).not.toBeNull();

    store.value.run.mockRejectedValueOnce(new Error('原料保存失败'));
    await clickButton('保存原料单价');
    expect(queryByRole(document.body, 'dialog', { name: '新增原料参考单价' })).not.toBeNull();
    // 失败 restore 后按 Escape 仍触发守卫
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    const confirmMatAfterFail = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(confirmMatAfterFail, 'button', { name: '继续编辑' }).click());

    // 保存成功自动 release 并关闭
    await clickButton('保存原料单价');
    expect(queryByRole(document.body, 'dialog', { name: '新增原料参考单价' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 3. 核价标准编辑器弹窗（复制新版干净态直接关；脏态拦截关闭遮罩、切页、刷新，放弃后关闭）
    await clickButton('复制新版');
    expect(queryByRole(document.body, 'dialog', { name: '新建面料核价标准' })).not.toBeNull();
    await clickButton('取消');
    expect(queryByRole(document.body, 'dialog', { name: '新建面料核价标准' })).toBeNull();

    await clickButton('复制新版');
    setField('标准名称 / 工厂名', '合成测试染织厂 B');
    const navDone = vi.fn();
    await act(async () => {
      attemptNav?.(navDone);
    });
    expect(navDone).not.toHaveBeenCalled();
    const confirmNav = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(confirmNav, 'button', { name: '继续编辑' }).click());

    // 点击遮罩拦截并放弃离开
    const scrims = document.querySelectorAll<HTMLElement>('.mist-scrim');
    await act(async () => {
      scrims[scrims.length - 1].click();
    });
    const confirmScrim = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(confirmScrim, 'button', { name: '放弃更改离开' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '新建面料核价标准' })).toBeNull();
  });

  it('W29: translates base processing fee tier label (主纤维高档 / 混纺档) inside FabricCostSnapshotDetailCard in en-US', async () => {
    try {
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      const makeSnapshot = (tier: 'high' | 'blend') => ({
        id: `snap-${tier}`,
        code: `FC-${tier}`,
        standardId: 'std-1',
        standardName: 'Mill A',
        standardVersion: 1,
        createdAt: '2026-10-14T00:00:00Z',
        createdBy: 'Tester',
        input: { meterWeightGsm: 400, yarnCount: 40, colorCount: 1, orderMeters: 1000, compositions: [{ fiberKey: 'wool', ratioPercent: 100 }] },
        result: {
          rawMaterialLines: [],
          rawMaterialCostCny: 50,
          baseProcessingFee: 20,
          baseFeeTierKind: tier,
          matchedYarnTier: { maxYarnCount: 40, matchedYarnCount: 40, highTierFee: 20, blendTierFee: 18 },
          orderTierAdjustment: 0,
          matchedOrderTier: { label: '1000m+', minMeters: 1000, deltaCny: 0 },
          weightAdjustment: 0,
          selvedgeFee: 0,
          seriesFee: 0,
          specialBlendFee: 0,
          fixedFinishFees: [],
          fixedFinishTotal: 0,
          customSpecialFees: [],
          customSpecialTotal: 0,
          percentFinishFees: [],
          percentFinishTotal: 0,
          totalProcessingFeeCny: 20,
          finalExFactoryPriceCny: 70,
          needsManualReview: false,
          reviewReasons: [],
        },
      }) as any;

      await act(async () => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <FabricCostSnapshotDetailCard snapshot={makeSnapshot('high')} />
              <FabricCostSnapshotDetailCard snapshot={makeSnapshot('blend')} />
            </ToastProvider>
          </MistRoot>,
        );
      });
      const highText = host.querySelector('[data-fabric-cost-snapshot-detail="snap-high"]')?.textContent || '';
      const blendText = host.querySelector('[data-fabric-cost-snapshot-detail="snap-blend"]')?.textContent || '';
      expect(highText).toContain('20.0000 CNY/m (Primary-fiber tier · 40s)');
      expect(highText).not.toContain('主纤维高档');
      expect(blendText).toContain('20.0000 CNY/m (Blend tier · 40s)');
      expect(blendText).not.toContain('混纺档');
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W45: toggles requiresBackingMaterialPrice only for percent finish addons in standard editor and passes it through on save', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin', 'suppliers:read'];
    route = { view: 'pricing', section: 'fabric-standards' };
    renderPricing();

    await clickButton('复制新版');
    const dialog = getByRole(document.body, 'dialog', { name: '新建面料核价标准' });

    // 默认已有一行 fixed 后整理，此时不应渲染「要求填写复合材料价」勾选框
    expect(queryByRole(dialog, 'checkbox', { name: '要求填写复合材料价' })).toBeNull();

    // 新增一行后整理并切换为 percent
    await act(async () => {
      getByRole(dialog, 'button', { name: '新增后整理' }).click();
    });
    const finishAddonsSection = getByRole(dialog, 'button', { name: '新增后整理' }).closest('.mist-col') as HTMLElement;
    const rows = Array.from(finishAddonsSection.children).slice(1) as HTMLElement[];
    expect(rows).toHaveLength(2);
    const secondRow = rows[1];

    const nameInput = secondRow.querySelector('input[type="text"], input:not([type])') as HTMLInputElement;
    const kindSelect = secondRow.querySelector('select') as HTMLSelectElement;
    const valueInput = secondRow.querySelector('input[type="number"]') as HTMLInputElement;

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, '复合底布 A');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(kindSelect, 'percent');
      kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(valueInput, '10');
      valueInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const reqCheckbox = getByRole(secondRow, 'checkbox', { name: '要求填写复合材料价' }) as HTMLInputElement;
    expect(reqCheckbox.checked).toBe(false);
    await act(async () => {
      reqCheckbox.click();
    });
    expect(reqCheckbox.checked).toBe(true);

    // 切回 fixed 时开关消失，再切回 percent 时不保留旧勾选状态
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(kindSelect, 'fixed');
      kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(queryByRole(secondRow, 'checkbox', { name: '要求填写复合材料价' })).toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(kindSelect, 'percent');
      kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const reqCheckboxAfterReset = getByRole(secondRow, 'checkbox', { name: '要求填写复合材料价' }) as HTMLInputElement;
    expect(reqCheckboxAfterReset.checked).toBe(false);
    await act(async () => {
      reqCheckboxAfterReset.click();
    });
    expect(reqCheckboxAfterReset.checked).toBe(true);

    await clickButton('保存核价标准');
    const saveCall = store.value.run.mock.calls.find((c: any[]) => c[0]?.type === 'platform.fabricCost.standard.save');
    expect(saveCall).toBeTruthy();
    const savedFinish = saveCall![0].payload.finishAddons.find((f: any) => f.name === '复合底布 A');
    expect(savedFinish).toMatchObject({
      kind: 'percent',
      percent: 10,
      requiresBackingMaterialPrice: true,
    });
  });

  it('W45: enforces positive backing price for required percent finish and supports per-addon finishAddonBackingPrices for multiple composite finishes', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    // 为测试标准补充 3 个百分比后整理项：2 个必填复合项 + 1 个选填项
    const std = store.value.state.platform.fabricCostStandards[0];
    std.finishAddons = [
      ...std.finishAddons,
      { id: 'fin-bond-a', name: '复合底布 A', kind: 'percent', percent: 10, requiresBackingMaterialPrice: true },
      { id: 'fin-bond-b', name: '复合底布 B', kind: 'percent', percent: 15, requiresBackingMaterialPrice: true },
      { id: 'fin-opt', name: '普通加成整理', kind: 'percent', percent: 5, requiresBackingMaterialPrice: false },
    ];
    store.permissions = ['pricing:read', 'pricing:write', 'sensitive:cost'];
    route = { view: 'pricing', section: 'fabric-cost' };
    renderPricing();

    // 填写基础参数（450g/m, 10支, 1色, 1000米, 100% 主纤维 A）
    setField('米克重（g/m）', '450');
    setField('纱支', '10');
    setField('起订米数（米）', '1000');
    const matSelect = getByLabelText(host, '成分 1 常用原料') as HTMLSelectElement;
    const matA = store.value.state.platform.fabricCostMaterials.find((m: any) => m.fiberKey === 'fiber_a');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(matSelect, matA.id);
      matSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // 1. 单选非必填百分比后整理：保留「无复合底材填 0」提示，且不填时可直接试算成功
    const optCheckbox = getByRole(host, 'checkbox', { name: '普通加成整理（+5%）' }) as HTMLInputElement;
    await act(async () => optCheckbox.click());
    const optInput = getByLabelText(host, '复合材料价（CNY/米）') as HTMLInputElement;
    expect(optInput.placeholder).toBe('无复合底材填 0');
    expect((getByRole(host, 'button', { name: '保存核价快照' }) as HTMLButtonElement).disabled).toBe(false);

    // 2. 切换为单选必填复合项：移除「无复合底材填 0」误导提示，未填或填 0 时阻断并报错，填正数后透传 backingMaterialPrice
    await act(async () => optCheckbox.click());
    const bondACheckbox = getByRole(host, 'checkbox', { name: '复合底布 A（+10% · 必填复合材料价）' }) as HTMLInputElement;
    await act(async () => bondACheckbox.click());

    const singleInput = getByLabelText(host, '复合材料价（CNY/米）') as HTMLInputElement;
    expect(singleInput.placeholder).toBe('须填写大于 0 的复合材料价');
    expect(singleInput.placeholder).not.toContain('填 0');
    expect(host.textContent).toContain('后整理“复合底布 A”需填写大于零的复合材料价');
    expect((getByRole(host, 'button', { name: '保存核价快照' }) as HTMLButtonElement).disabled).toBe(true);

    setField('复合材料价（CNY/米）', '0', host);
    expect(host.textContent).toContain('后整理“复合底布 A”需填写大于零的复合材料价');
    expect((getByRole(host, 'button', { name: '保存核价快照' }) as HTMLButtonElement).disabled).toBe(true);

    setField('复合材料价（CNY/米）', '20', host);
    expect(host.textContent).not.toContain('需填写大于零的复合材料价');
    expect((getByRole(host, 'button', { name: '保存核价快照' }) as HTMLButtonElement).disabled).toBe(false);

    await clickButton('保存核价快照');
    const singleSaveCall = store.value.run.mock.calls.find((c: any[]) => c[0]?.type === 'platform.fabricCost.snapshot.save');
    expect(singleSaveCall![0].payload.input.backingMaterialPrice).toBe(20);
    expect(singleSaveCall![0].payload.input.finishAddonBackingPrices).toBeUndefined();

    // 2.5 取消勾选已填价的复合底布 A 后改选普通加成整理，不应残留 A 的复合材料价 20（防状态串味）
    await act(async () => bondACheckbox.click());
    await act(async () => optCheckbox.click());
    const optAfterSwitch = getByLabelText(host, '复合材料价（CNY/米）') as HTMLInputElement;
    expect(optAfterSwitch.value).toBe('');
    store.value.run.mockClear();
    await clickButton('保存核价快照');
    const optSaveCall = store.value.run.mock.calls.find((c: any[]) => c[0]?.type === 'platform.fabricCost.snapshot.save');
    expect(optSaveCall![0].payload.input.backingMaterialPrice).toBeUndefined();
    expect(store.value.state.platform.fabricCostSnapshots[0].result.percentFinishFees).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'fin-opt', backingMaterialPrice: 0 })]),
    );
    // 重新勾选复合底布 A 并填入 20，再进入多选场景
    await act(async () => optCheckbox.click());
    await act(async () => bondACheckbox.click());
    expect((getByLabelText(host, '复合材料价（CNY/米）') as HTMLInputElement).value).toBe('');
    setField('复合材料价（CNY/米）', '20', host);

    // 3. 多选复合类后整理 + 选填项：按 finishAddonId 分别录入并透传 finishAddonBackingPrices
    const bondBCheckbox = getByRole(host, 'checkbox', { name: '复合底布 B（+15% · 必填复合材料价）' }) as HTMLInputElement;
    await act(async () => bondBCheckbox.click());
    await act(async () => optCheckbox.click());

    const inputA = getByLabelText(host, '复合底布 A · 复合材料价（CNY/米）') as HTMLInputElement;
    const inputB = getByLabelText(host, '复合底布 B · 复合材料价（CNY/米）') as HTMLInputElement;
    const inputOpt = getByLabelText(host, '普通加成整理 · 复合材料价（CNY/米）') as HTMLInputElement;
    expect(inputA.value).toBe('20');
    expect(inputB.placeholder).toBe('须填写大于 0 的复合材料价');
    expect(inputOpt.placeholder).toBe('无复合底材填 0');
    // 复合 B 未填时阻断
    expect(host.textContent).toContain('后整理“复合底布 B”需填写大于零的复合材料价');

    setField('复合底布 B · 复合材料价（CNY/米）', '30', host);
    expect(host.textContent).not.toContain('需填写大于零的复合材料价');

    store.value.run.mockClear();
    await clickButton('保存核价快照');
    const multiSaveCall = store.value.run.mock.calls.find((c: any[]) => c[0]?.type === 'platform.fabricCost.snapshot.save');
    expect(multiSaveCall).toBeTruthy();
    expect(multiSaveCall![0].payload.input.finishAddonBackingPrices).toEqual({
      'fin-bond-a': 20,
      'fin-bond-b': 30,
    });
    expect(multiSaveCall![0].payload.input.backingMaterialPrice).toBeUndefined();

    const savedSnap = store.value.state.platform.fabricCostSnapshots[0];
    expect(savedSnap.result.percentFinishFees).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'fin-bond-a', backingMaterialPrice: 20 }),
        expect.objectContaining({ id: 'fin-bond-b', backingMaterialPrice: 30 }),
        expect.objectContaining({ id: 'fin-opt', backingMaterialPrice: 0 }),
      ]),
    );

    // 4. 核对快照拆解详情正常展示多复合项
    await clickButton('拆解');
    expect(host.textContent).toContain('复合底布 A 10%');
    expect(host.textContent).toContain('复合底布 B 15%');
    expect(host.textContent).toContain('普通加成整理 5%');
  });

  it('W58: enforces min="0.01" & positive validation on material pricePerKg and arms unsaved guard in fabric cost calculator', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    route = { view: 'pricing', section: 'fabric-standards' };
    renderPricing();

    // 1. 原料单价弹窗 min="0.01" 与负数/空值拦截
    await clickButton('新增原料单价');
    const dialog = getByRole(document.body, 'dialog');
    const priceInput = getByLabelText(dialog, '含税单价（CNY/kg）') as HTMLInputElement;
    expect(priceInput.getAttribute('min')).toBe('0.01');
    setField('原料名称', '测试纤维 Z', dialog);
    setField('纤维归类键', 'fiber_z', dialog);
    setField('含税单价（CNY/kg）', '-5', dialog);
    store.value.run.mockClear();
    await clickButton('保存原料单价');
    expect(store.value.run).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('含税单价须为大于 0 的数字');

    // 2. 主核价计算器数值下界 & 未保存保护：修改后触发 beforeunload，保存快照后立即释放
    route = { view: 'pricing', section: 'fabric-cost' };
    renderPricing();
    expect((getByLabelText(host, '米克重（g/m）') as HTMLInputElement).getAttribute('min')).toBe('0.01');
    expect((getByLabelText(host, '纱支') as HTMLInputElement).getAttribute('min')).toBe('0.1');
    expect((getByLabelText(host, '颜色数') as HTMLInputElement).getAttribute('min')).toBe('1');
    expect((getByLabelText(host, '起订米数（米）') as HTMLInputElement).getAttribute('min')).toBe('1');
    expect((getByLabelText(host, '供应商实报价（CNY/米）') as HTMLInputElement).getAttribute('min')).toBe('0.01');
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);

    setField('面料品名 / 布号', '合成样布 W58');
    setField('米克重（g/m）', '500');
    setField('纱支', '20');
    setField('颜色数', '1');
    setField('起订米数（米）', '1000');
    setField('成分 1 纤维键', 'fiber_a');
    setField('成分 1 占比', '100');

    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    await clickButton('保存核价快照');
    const savedUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(savedUnload);
    expect(savedUnload.defaultPrevented).toBe(false);
  });

  it('W68: confirms before deleting a material and enforces synchronous delete lock', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    route = { view: 'pricing', section: 'fabric-standards' };
    renderPricing();

    const matCount = store.value.state.platform.fabricCostMaterials.length;
    expect(matCount).toBeGreaterThan(0);
    store.value.run.mockClear();

    // 点击删除只打开确认弹窗，不直接发命令
    await clickButton('删除');
    const confirmDialog = getByRole(document.body, 'dialog');
    expect(confirmDialog.textContent).toContain('确认删除原料参考单价？');
    expect(store.value.run).not.toHaveBeenCalled();

    // 取消不删除
    await clickButton('取消');
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    expect(store.value.run).not.toHaveBeenCalled();

    // 再次打开并连续双击确认，只发送一次 delete 命令
    await clickButton('删除');
    let resolveDelete!: (v: any) => void;
    store.value.run.mockReturnValueOnce(new Promise(r => { resolveDelete = r; }));
    const confirmBtn = getByRole(document.body, 'button', { name: '确认删除' });
    await act(async () => {
      confirmBtn.click();
      confirmBtn.click();
    });
    expect(store.value.run).toHaveBeenCalledTimes(1);
    expect(store.value.run.mock.calls[0][0].type).toBe('platform.fabricCost.material.delete');
    await act(async () => {
      resolveDelete({ result: { ok: true } });
    });
    expect(queryByRole(document.body, 'dialog')).toBeNull();
  });

  it('W68: generates unique row IDs after deleting middle rows, adds aria-labels on secondary rows, and disables modal inputs while saving', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    route = { view: 'pricing', section: 'fabric-standards' };
    renderPricing();

    await clickButton('新建核价标准');
    const dialog = getByRole(document.body, 'dialog');
    setField('标准名称 / 工厂名', '合成测试厂 B', dialog);
    setField('主纤维归类键（逗号分隔）', 'fiber_a', dialog);
    setField('阶梯 1 名称', '基础档', dialog);
    setField('纱支档 1 纱支', '16', dialog);
    setField('纱支档 1 高档工费', '20', dialog);
    setField('纱支档 1 混纺档工费', '15', dialog);

    // 新增 3 条系列，删中间第 2 条，再新增 1 条 -> 3 个 id 必须两两唯一
    await clickButton('新增系列');
    await clickButton('新增系列');
    await clickButton('新增系列');
    expect(getByLabelText(dialog, '系列 2 名称')).toBeTruthy();
    expect(getByLabelText(dialog, '系列 3 加价 CNY/米')).toBeTruthy();
    setField('系列 1 名称', '系列一', dialog);
    setField('系列 1 加价 CNY/米', '1', dialog);
    setField('系列 2 名称', '系列二', dialog);
    setField('系列 2 加价 CNY/米', '2', dialog);
    setField('系列 3 名称', '系列三', dialog);
    setField('系列 3 加价 CNY/米', '3', dialog);

    const removeButtons = getAllByRole(dialog, 'button', { name: '移除', exact: true });
    await act(async () => {
      removeButtons[1].click();
    });
    await clickButton('新增系列');
    setField('系列 3 名称', '系列四', dialog);
    setField('系列 3 加价 CNY/米', '4', dialog);

    // 同时验证后整理次行也有 aria-label 且删除中间项后 ID 不重复
    await clickButton('新增后整理');
    await clickButton('新增后整理');
    expect(getByLabelText(dialog, '后整理 2 名称')).toBeTruthy();
    expect(getByLabelText(dialog, '后整理 2 计费方式')).toBeTruthy();
    expect(getByLabelText(dialog, '后整理 2 数值')).toBeTruthy();
    setField('后整理 1 名称', '整理一', dialog);
    setField('后整理 1 数值', '2', dialog);
    setField('后整理 2 名称', '整理二', dialog);
    setField('后整理 2 数值', '3', dialog);

    let resolveSave!: (v: any) => void;
    store.value.run.mockClear();
    store.value.run.mockReturnValueOnce(new Promise(r => { resolveSave = r; }));
    const saveBtn = getByRole(dialog, 'button', { name: '保存核价标准' });
    await act(async () => {
      saveBtn.click();
      saveBtn.click();
    });
    expect(store.value.run).toHaveBeenCalledTimes(1);
    // 保存期间弹窗输入必须禁用，避免改动在关闭时静默丢失
    expect((getByLabelText(dialog, '标准名称 / 工厂名') as HTMLInputElement).disabled).toBe(true);
    expect((getByLabelText(dialog, '系列 1 名称') as HTMLInputElement).disabled).toBe(true);
    expect((getByRole(dialog, 'button', { name: '新增系列' }) as HTMLButtonElement).disabled).toBe(true);

    const savedPayload = store.value.run.mock.calls[0][0].payload;
    const seriesIds = savedPayload.seriesAddons.map((s: any) => s.id);
    expect(seriesIds).toHaveLength(3);
    expect(new Set(seriesIds).size).toBe(3);
    const finishIds = savedPayload.finishAddons.map((f: any) => f.id);
    expect(finishIds).toHaveLength(2);
    expect(new Set(finishIds).size).toBe(2);

    await act(async () => {
      resolveSave({ result: { id: 'std-new' } });
    });
  });

  it('W68: validates positive gsm/yc/cc/meters, overridePricePerKg, supplierQuoteCny, and non-negative customSpecialAddons client-side', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    route = { view: 'pricing', section: 'fabric-cost' };
    renderPricing();

    setField('米克重（g/m）', '-100');
    setField('纱支', '20');
    setField('颜色数', '1');
    setField('起订米数（米）', '1000');
    setField('成分 1 纤维键', 'fiber_a');
    setField('成分 1 占比', '100');
    expect(host.textContent).toContain('米克重、纱支、颜色数与起订米数须为大于 0 的有效数字');
    expect((getByRole(host, 'button', { name: '保存核价快照' }) as HTMLButtonElement).disabled).toBe(true);

    setField('米克重（g/m）', '500');
    setField('成分 1 覆盖单价', '-10');
    expect(host.textContent).toContain('覆盖原料单价须为大于 0 的有效数字');

    setField('成分 1 覆盖单价', '120');
    await clickButton('添加特殊加工');
    setField('特殊加工 1 名称', '合成定制');
    setField('特殊加工 1 金额', '-5');
    expect(host.textContent).toContain('其它特殊加工金额须为不小于 0 的有效数字');

    setField('特殊加工 1 金额', '');
    expect(host.textContent).toContain('请完善其它特殊加工的名称与金额');

    setField('特殊加工 1 金额', '0');
    setField('供应商实报价（CNY/米）', '-20');
    expect(host.textContent).toContain('供应商实报价须为大于 0 的有效数字');

    setField('供应商实报价（CNY/米）', '200');
    expect((getByRole(host, 'button', { name: '保存核价快照' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('W87: aborts in-flight material batch import across workspace switches (including A->B->A) and resets import dialog', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    store.value.workspace = { id: 'space-a' };
    route = { view: 'pricing', section: 'fabric-standards' };

    let resolveFirst!: (v: any) => void;
    store.value.run.mockImplementation(() => new Promise(resolve => { resolveFirst = resolve; }));
    renderPricing();

    await clickButton('批量导入原料参考价');
    const dialog = getByRole(document.body, 'dialog', { name: '批量导入原料参考价' });
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    const csv = [
      '原料名称,规格,纤维归类键,特种纤维,含税单价(CNY/kg),备注',
      '公司A原料1,规格,fiber_a1,否,100,A1',
      '公司A原料2,规格,fiber_a2,否,200,A2',
    ].join('\n');
    const file = new File([csv], 'materials-a.csv', { type: 'text/csv' });
    (file as any).text = async () => csv;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }

    await clickButton('导入 2 条原料参考价');
    expect(store.value.run).toHaveBeenCalledTimes(1);

    // 切到 B 再切回 A，使 activeWorkspaceRef 再次等于 A，但 epoch 已推进
    store.value = { ...store.value, workspace: { id: 'space-b' } };
    renderPricing();
    expect(queryByRole(document.body, 'dialog', { name: '批量导入原料参考价' })).toBeNull();

    store.value = { ...store.value, workspace: { id: 'space-a' } };
    renderPricing();

    // 旧 A 的第 1 行完成：绝不能继续写入第 2 行，也不得重开/污染弹窗状态
    await act(async () => {
      resolveFirst({ result: { id: 'mat-a1' } });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(store.value.run).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog', { name: '批量导入原料参考价' })).toBeNull();
  });

  it('W87: clears all FabricCostCalculatorPanel draft fields when switching workspace', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.value.state.platform.fabricCostStandards[0].finishAddons.push({
      id: 'fin-opt',
      name: '普通加成整理',
      kind: 'percent',
      percent: 5,
      requiresBackingMaterialPrice: false,
    });
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    store.value.workspace = { id: 'space-a' };
    route = { view: 'pricing', section: 'fabric-cost' };
    renderPricing();

    setField('面料品名 / 布号', '公司A机密样布');
    setField('米克重（g/m）', '500');
    setField('纱支', '20');
    setField('颜色数', '3');
    setField('起订米数（米）', '1200');
    setField('供应商实报价（CNY/米）', '188');
    setField('核价备注', '公司A内部备注');
    setField('成分 1 纤维键', 'fiber_a');
    setField('成分 1 占比', '80');
    setField('成分 1 覆盖单价', '123');
    const selvedge = getByRole(host, 'checkbox', { name: /包含边字/ }) as HTMLInputElement;
    await act(async () => { selvedge.click(); });
    const seriesSelect = getByLabelText(host, '特定系列加价') as HTMLSelectElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(seriesSelect, 'ser-1');
      seriesSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const optFinish = getByRole(host, 'checkbox', { name: '普通加成整理（+5%）' }) as HTMLInputElement;
    await act(async () => { optFinish.click(); });
    setField('复合材料价（CNY/米）', '42');
    await clickButton('添加成分');
    await clickButton('添加特殊加工');
    setField('特殊加工 1 名称', '公司A特殊工艺');
    setField('特殊加工 1 金额', '9.5');

    store.value = { ...store.value, workspace: { id: 'space-b' } };
    renderPricing();

    expect((getByLabelText(host, '面料品名 / 布号') as HTMLInputElement).value).toBe('');
    expect((getByLabelText(host, '米克重（g/m）') as HTMLInputElement).value).toBe('');
    expect((getByLabelText(host, '纱支') as HTMLInputElement).value).toBe('');
    expect((getByLabelText(host, '颜色数') as HTMLInputElement).value).toBe('1');
    expect((getByLabelText(host, '起订米数（米）') as HTMLInputElement).value).toBe('');
    expect((getByLabelText(host, '供应商实报价（CNY/米）') as HTMLInputElement).value).toBe('');
    expect((getByLabelText(host, '核价备注') as HTMLTextAreaElement).value).toBe('');
    expect((getByLabelText(host, '成分 1 纤维键') as HTMLInputElement).value).toBe('');
    expect((getByLabelText(host, '成分 1 占比') as HTMLInputElement).value).toBe('100');
    expect((getByLabelText(host, '成分 1 覆盖单价') as HTMLInputElement).value).toBe('');
    expect((getByRole(host, 'checkbox', { name: /包含边字/ }) as HTMLInputElement).checked).toBe(false);
    expect((getByLabelText(host, '特定系列加价') as HTMLSelectElement).value).toBe('');
    expect((getByRole(host, 'checkbox', { name: '普通加成整理（+5%）' }) as HTMLInputElement).checked).toBe(false);
    expect(host.querySelector('[aria-label="复合材料价（CNY/米）"]')).toBeNull();
    expect(host.querySelector('[aria-label="成分 2 纤维键"]')).toBeNull();
    expect(host.querySelector('[aria-label="特殊加工 1 名称"]')).toBeNull();
  });

  it('W87: rejects negative optional backing material price in FabricCostCalculatorPanel', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.value.state.platform.fabricCostStandards[0].finishAddons.push({
      id: 'fin-opt',
      name: '普通加成整理',
      kind: 'percent',
      percent: 5,
      requiresBackingMaterialPrice: false,
    });
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    route = { view: 'pricing', section: 'fabric-cost' };
    renderPricing();

    setField('米克重（g/m）', '500');
    setField('纱支', '20');
    setField('颜色数', '1');
    setField('起订米数（米）', '1000');
    setField('成分 1 纤维键', 'fiber_a');
    setField('成分 1 占比', '100');

    const optFinish = getByRole(host, 'checkbox', { name: '普通加成整理（+5%）' }) as HTMLInputElement;
    await act(async () => { optFinish.click(); });
    setField('复合材料价（CNY/米）', '-5');
    expect(host.textContent).toContain('复合材料价须为不小于 0 的有效数字');
    expect((getByRole(host, 'button', { name: '保存核价快照' }) as HTMLButtonElement).disabled).toBe(true);
    setField('复合材料价（CNY/米）', '0');
    expect(host.textContent).not.toContain('复合材料价须为不小于 0 的有效数字');
    expect((getByRole(host, 'button', { name: '保存核价快照' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('W87: parseKeyValMap rejects prototype-polluting keys', () => {
    expect(parseKeyValMap('cashmere:1.05, wool:1.1')).toEqual({ cashmere: 1.05, wool: 1.1 });
    for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString']) {
      expect(() => parseKeyValMap(`${key}:1.2`)).toThrow();
    }
    expect(({} as any).polluted).toBeUndefined();
  });

  it('W87: blocks applyToPricing and applyFabricCost without pricing:write without navigating, clearing calcDirty, or writing fabricApplyRef', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read'];
    route = { view: 'pricing', section: 'fabric-cost' };
    renderPricing();

    setField('面料品名 / 布号', '只读样布');
    setField('米克重（g/m）', '500');
    setField('纱支', '20');
    setField('颜色数', '1');
    setField('起订米数（米）', '1000');
    setField('成分 1 纤维键', 'fiber_a');
    setField('成分 1 占比', '100');

    // 验证只读态按钮禁用，且即使绕过 disabled 直接触发 React onClick handler，函数体守卫仍拦截
    const applyBtn = getByRole(host, 'button', { name: '带入退税外币定价试算' }) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    const propsKey = Object.keys(applyBtn).find(k => k.startsWith('__reactProps$'))!;
    await act(async () => {
      await (applyBtn as any)[propsKey].onClick();
    });
    expect(store.value.run).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(route.section).toBe('fabric-cost');
    // calcDirty 未被清除
    const dirtyEvt = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyEvt);
    expect(dirtyEvt.defaultPrevented).toBe(true);

    // 直接验证独立挂载的 FabricCostCalculatorPanel 也不会触发 onApplyToPricing
    const onApply = vi.fn();
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
              <FabricCostCalculatorPanel onApplyToPricing={onApply} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    setField('米克重（g/m）', '500');
    setField('纱支', '20');
    setField('颜色数', '1');
    setField('起订米数（米）', '1000');
    setField('成分 1 纤维键', 'fiber_a');
    setField('成分 1 占比', '100');
    const standaloneBtn = getByRole(host, 'button', { name: '带入退税外币定价试算' }) as HTMLButtonElement;
    const standalonePropsKey = Object.keys(standaloneBtn).find(k => k.startsWith('__reactProps$'))!;
    await act(async () => {
      await (standaloneBtn as any)[standalonePropsKey].onClick();
    });
    expect(onApply).not.toHaveBeenCalled();
    expect(store.value.run).not.toHaveBeenCalled();

    // 验证 PricingPage 的 applyFabricCost 在无 pricing:write 时不写 fabricApplyRef（切到 calculator 后采购成本仍为空）
    route = { view: 'pricing', section: 'calculator' };
    renderPricing();
    expect((getByLabelText(host, /^采购成本 CNY/) as HTMLInputElement).value).toBe('');
  });

  it('W87 R2: ignores same-tick closeMatImport/resetMatImport while runMatImport is starting and releases lock cleanly on completion', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    store.value.workspace = { id: 'space-a' };
    route = { view: 'pricing', section: 'fabric-standards' };
    renderPricing();

    await clickButton('批量导入原料参考价');
    const dialog = getByRole(document.body, 'dialog', { name: '批量导入原料参考价' });
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    const csv = [
      '原料名称,规格,纤维归类键,特种纤维,含税单价(CNY/kg),备注',
      '同帧原料1,规格,fiber_st1,否,100,S1',
      '同帧原料2,规格,fiber_st2,否,200,S2',
    ].join('\n');
    const file = new File([csv], 'same-tick.csv', { type: 'text/csv' });
    (file as any).text = async () => csv;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }

    // 同一帧（未 flush React 前）连续点击「导入 2 条原料参考价」和「取消」，验证 closeMatImport 被 matImportRunning.current 拦截
    const importBtn = getByRole(dialog, 'button', { name: '导入 2 条原料参考价' }) as HTMLButtonElement;
    const cancelBtn = getByRole(dialog, 'button', { name: '取消' }) as HTMLButtonElement;
    await act(async () => {
      importBtn.click();
      cancelBtn.click();
    });
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }

    // 弹窗未被同帧取消关闭，且两行全部写入完成、锁正常释放
    const liveDialog = getByRole(document.body, 'dialog', { name: '批量导入原料参考价' });
    expect(liveDialog.textContent).toContain('导入完成：成功 2 条，失败 0 条');
    expect(store.value.run).toHaveBeenCalledTimes(2);

    // 完成后锁已释放，可正常关闭并再次打开
    await clickButton('完成');
    expect(queryByRole(document.body, 'dialog', { name: '批量导入原料参考价' })).toBeNull();
    await clickButton('批量导入原料参考价');
    expect(getByRole(document.body, 'dialog', { name: '批量导入原料参考价' })).toBeTruthy();
  });

  it('Wave 89: preserves and edits maxMetersExclusive for half-open adjacent meter tiers', async () => {
    const state = seedSyntheticPricingSetup(store.value.state);
    const std = state.platform.fabricCostStandards[0];
    const saved = applyMistCommand(
      state,
      {
        type: 'platform.fabricCost.standard.save',
        payload: {
          id: std.id,
          supplierName: std.supplierName,
          active: true,
          effectiveFrom: std.effectiveFrom,
          orderTiers: [
            {
              id: 'tier-a',
              label: '小单半开',
              colorCondition: { maxColors: 2 },
              minMeters: 100,
              maxMeters: 500,
              maxMetersExclusive: true,
              processingAdjustment: 2,
              normalYieldFactor: 1.2,
            },
            {
              id: 'tier-b',
              label: '中单半开',
              colorCondition: { maxColors: 2 },
              minMeters: 500,
              maxMeters: 2000,
              maxMetersExclusive: true,
              processingAdjustment: 0,
              normalYieldFactor: 1.15,
            },
          ],
          baseFeeMatrix: std.baseFeeMatrix,
          weightRules: std.weightRules,
          selvedgeTextFee: std.selvedgeTextFee,
          seriesAddons: std.seriesAddons,
          specialBlendAddons: std.specialBlendAddons,
          finishAddons: std.finishAddons,
        },
      },
      ctx,
    );
    store.value.state = saved.state;
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin', 'suppliers:read'];
    route = { view: 'pricing', section: 'fabric-standards' };
    renderPricing();

    // 打开核价标准表中的「编辑」弹窗，验证两个半开阶梯均保持「不含上限」勾选态
    const standardsTable = getByRole(host, 'table', { name: '供应商面料核价标准表' });
    await act(async () => {
      within(standardsTable).getByRole('button', { name: '编辑' }).click();
    });
    const dialog = getByRole(document.body, 'dialog', { name: '编辑面料核价标准' });
    const checks = getAllByRole(dialog, 'checkbox', { name: '不含上限' }) as HTMLInputElement[];
    expect(checks).toHaveLength(2);
    expect(checks[0].checked).toBe(true);
    expect(checks[1].checked).toBe(true);

    // 直接保存后 maxMetersExclusive 不得丢失
    await clickButton('保存核价标准');
    const afterKeep = store.value.state.platform.fabricCostStandards.find((s: any) => s.id === std.id)!;
    expect(afterKeep.orderTiers[0]).toMatchObject({ minMeters: 100, maxMeters: 500, maxMetersExclusive: true });
    expect(afterKeep.orderTiers[1]).toMatchObject({ minMeters: 500, maxMeters: 2000, maxMetersExclusive: true });

    // 清空第二个阶梯的 maxMeters 后自动取消勾选并省略 maxMetersExclusive
    const standardsTable2 = getByRole(host, 'table', { name: '供应商面料核价标准表' });
    await act(async () => {
      within(standardsTable2).getByRole('button', { name: '编辑' }).click();
    });
    const dialog2 = getByRole(document.body, 'dialog', { name: '编辑面料核价标准' });
    setField('阶梯 2 最大米数', '');
    const checks2 = getAllByRole(dialog2, 'checkbox', { name: '不含上限' }) as HTMLInputElement[];
    expect(checks2[0].checked).toBe(true);
    expect(checks2[1].checked).toBe(false);
    expect(checks2[1].disabled).toBe(true);
    await clickButton('保存核价标准');
    const afterClear = store.value.state.platform.fabricCostStandards.find((s: any) => s.id === std.id)!;
    expect(afterClear.orderTiers[0]).toMatchObject({ minMeters: 100, maxMeters: 500, maxMetersExclusive: true });
    expect(afterClear.orderTiers[1].maxMeters).toBeUndefined();
    expect(afterClear.orderTiers[1].maxMetersExclusive).toBeUndefined();

    // 将阶梯 2 恢复为 [500, 2000) 后点击「新增阶梯」，填入 [2000, 5000) 并切换勾选「不含上限」，保存后验证透传 maxMetersExclusive: true
    const standardsTable3 = getByRole(host, 'table', { name: '供应商面料核价标准表' });
    await act(async () => {
      within(standardsTable3).getByRole('button', { name: '编辑' }).click();
    });
    const dialog3 = getByRole(document.body, 'dialog', { name: '编辑面料核价标准' });
    setField('阶梯 2 最大米数', '2000');
    await act(async () => {
      (getAllByRole(dialog3, 'checkbox', { name: '不含上限' })[1] as HTMLInputElement).click();
    });
    await act(async () => {
      within(dialog3).getByRole('button', { name: '新增阶梯' }).click();
    });
    setField('阶梯 3 名称', '大单半开');
    setField('阶梯 3 最多颜色', '2');
    setField('阶梯 3 最小米数', '2000');
    setField('阶梯 3 最大米数', '5000');
    const checks3 = getAllByRole(dialog3, 'checkbox', { name: '不含上限' }) as HTMLInputElement[];
    expect(checks3).toHaveLength(3);
    expect(checks3[2].disabled).toBe(false);
    expect(checks3[2].checked).toBe(false);
    await act(async () => {
      checks3[2].click();
    });
    expect(checks3[2].checked).toBe(true);
    await clickButton('保存核价标准');
    const afterAdd = store.value.state.platform.fabricCostStandards.find((s: any) => s.id === std.id)!;
    expect(afterAdd.orderTiers[1]).toMatchObject({ minMeters: 500, maxMeters: 2000, maxMetersExclusive: true });
    expect(afterAdd.orderTiers[2]).toMatchObject({ label: '大单半开', minMeters: 2000, maxMeters: 5000, maxMetersExclusive: true });
  });

  it('W126: resets standardId safely across workspace switches and only restores backingMaterialPrice onto required percent addon from legacy snapshots', async () => {
    store.value.state = seedSyntheticPricingSetup(store.value.state);
    const stdA = store.value.state.platform.fabricCostStandards[0];
    stdA.finishAddons = [
      ...stdA.finishAddons,
      { id: 'fin-bond-a', name: '复合底布 A', kind: 'percent', percent: 10, requiresBackingMaterialPrice: true },
      { id: 'fin-bond-b', name: '复合底布 B', kind: 'percent', percent: 15, requiresBackingMaterialPrice: true },
      { id: 'fin-opt', name: '普通加成整理', kind: 'percent', percent: 5, requiresBackingMaterialPrice: false },
    ];
    const baseResult = {
      finalExFactoryPriceCny: 85.2,
      finalExFactoryPriceCnyExact: 85.2,
      baseExFactoryPriceCny: 71.75,
      rawMaterialCostCny: 51.75,
      rawMaterialLines: [],
      totalProcessingFeeCny: 20,
      baseProcessingFee: 20,
      orderTierAdjustment: 0,
      weightAdjustment: 0,
      selvedgeFee: 0,
      seriesFee: 0,
      specialBlendFee: 0,
      specialBlendDetails: [],
      fixedFinishFees: [],
      fixedFinishTotal: 0,
      customSpecialFees: [],
      customSpecialTotal: 0,
      percentFinishFees: [
        { id: 'fin-bond-a', name: '复合底布 A', percent: 10, backingMaterialPrice: 24, feePerMeter: 9.575 },
        { id: 'fin-opt', name: '普通加成整理', percent: 5, backingMaterialPrice: 0, feePerMeter: 3.5875 },
      ],
      percentFinishTotal: 13.1625,
      primaryFiberRatioPercent: 100,
      baseFeeTierKind: 'high' as const,
      matchedOrderTier: { id: 'tier-std', label: '≤2色 · 标准单', processingAdjustment: 0, normalYieldFactor: 1.15 },
      matchedYarnTier: { inputYarnCount: 10, matchedYarnCount: 10, exactMatch: true, cappedAtMax: false, tierKind: 'high' as const, fee: 20 },
      notices: [],
      needsManualReview: false,
      reviewReasons: [],
    };
    // 构造两个旧快照：1) 仅含顶层 backingMaterialPrice 且 finishAddonBackingPrices 为空对象 {}（1 必填 + 1 选填）；2) 2 个必填无分项价
    store.value.state.platform.fabricCostSnapshots = [
      {
        id: 'snap-legacy-mixed',
        code: 'FC-LEGACY-01',
        standardId: stdA.id,
        standardName: stdA.supplierName,
        standardVersion: stdA.version,
        fabricName: '历史复合布',
        input: {
          meterWeightGsm: 450,
          yarnCount: 10,
          colorCount: 1,
          orderMeters: 1000,
          compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
          finishAddonIds: ['fin-bond-a', 'fin-opt'],
          backingMaterialPrice: 24,
          finishAddonBackingPrices: {},
        },
        result: baseResult,
        createdAt: '2026-10-14T00:00:00Z',
        createdBy: '合成测试员',
        createdById: 'actor-1',
      },
      {
        id: 'snap-legacy-two-req',
        code: 'FC-LEGACY-02',
        standardId: stdA.id,
        standardName: stdA.supplierName,
        standardVersion: stdA.version,
        fabricName: '历史双复合布',
        input: {
          meterWeightGsm: 450,
          yarnCount: 10,
          colorCount: 1,
          orderMeters: 1000,
          compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
          finishAddonIds: ['fin-bond-a', 'fin-bond-b'],
          backingMaterialPrice: 24,
        },
        result: baseResult,
        createdAt: '2026-10-14T00:00:00Z',
        createdBy: '合成测试员',
        createdById: 'actor-1',
      },
    ];
    store.value.workspace = { id: 'ws-a' };
    route = { view: 'pricing', section: 'fabric-cost' };
    const onApply = vi.fn();
    const renderCalc = () => act(() => root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <FabricCostCalculatorPanel onApplyToPricing={onApply} />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ));
    renderCalc();

    // 载入历史快照 1（空 {} 不阻断回填）：仅回填唯一必填复合项 A，不污染普通加成整理
    await clickButton('带入试算');
    expect(onApply).toHaveBeenCalledTimes(1);
    expect((getByLabelText(host, '复合底布 A · 复合材料价（CNY/米）') as HTMLInputElement).value).toBe('24');
    expect((getByLabelText(host, '普通加成整理 · 复合材料价（CNY/米）') as HTMLInputElement).value).toBe('');

    // 载入历史快照 2（2 个必填均无分项价）：不得将顶层 24 广播给两项
    await act(async () => {
      getAllByRole(host, 'button', { name: '带入试算', exact: true })[1].click();
    });
    expect(onApply).toHaveBeenCalledTimes(2);
    expect((getByLabelText(host, '复合底布 A · 复合材料价（CNY/米）') as HTMLInputElement).value).toBe('');
    expect((getByLabelText(host, '复合底布 B · 复合材料价（CNY/米）') as HTMLInputElement).value).toBe('');

    // 切换到无标准的新工作区，标准选择应先清空不残留旧标准 ID
    const emptyState = createMistState(ctx, 'empty');
    store.value = { ...store.value, workspace: { id: 'ws-b' }, state: emptyState };
    renderCalc();
    expect(host.textContent).toContain('尚未配置启用的面料核价标准');

    // 再切回有相同标准列表的新工作区 ws-c：应由标准列表 effect 安全兜底重新选中第一个启用标准
    const stateC = seedSyntheticPricingSetup(createMistState(ctx, 'empty'));
    const stdC = stateC.platform.fabricCostStandards[0];
    store.value = { ...store.value, workspace: { id: 'ws-c' }, state: stateC };
    renderCalc();
    expect(host.textContent).not.toContain('尚未配置启用的面料核价标准');
    expect((getByLabelText(host, '核价标准') as HTMLSelectElement).value).toBe(stdC.id);
  });

  it('W135: captures expectedRevision on material edit/delete, standard save/toggle, and guards dirty loadSnapshotToForm', async () => {
    const ctx = { id: (() => { let n = 0; return () => `w135-${++n}`; })(), actorName: '管理员', actorId: 'admin', now: '2026-10-14T00:00:00Z' };
    const state = seedSyntheticPricingSetup(createMistState(ctx, 'empty'));
    const std = state.platform.fabricCostStandards[0];
    const mat = state.platform.fabricCostMaterials[0];
    const snap = calculateFabricCost(std, state.platform.fabricCostMaterials, {
      meterWeightGsm: 500, yarnCount: 20, colorCount: 1, orderMeters: 1000,
      compositions: [{ materialId: mat.id, fiberKey: mat.fiberKey, label: mat.name, ratioPercent: 100 }],
    });
    state.platform.fabricCostSnapshots = [{
      id: 'snap-w135-1', code: 'FC-W135-1', standardId: std.id, standardName: std.supplierName, standardVersion: std.version,
      fabricName: '快照样布',
      input: { meterWeightGsm: 500, yarnCount: 20, colorCount: 1, orderMeters: 1000, compositions: [{ materialId: mat.id, fiberKey: mat.fiberKey, label: mat.name, ratioPercent: 100 }] },
      result: snap, createdAt: '2026-10-14T00:00:00Z', createdBy: '管理员', createdById: 'admin',
    }];

    store.value = {
      ...store.value,
      workspace: { id: 'ws-w135', revision: 2 },
      state,
      run: vi.fn(async () => ({ result: { id: 'ok', code: 'FC-OK' }, requestId: 'req', revision: 3 })),
    };

    const onApply = vi.fn();
    const renderStandards = () => act(() => root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <FabricCostStandardsPanel />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ));
    renderStandards();

    // Open material edit at revision 2, bump to revision 8 before saving
    await clickButton('编辑');
    store.value = { ...store.value, workspace: { id: 'ws-w135', revision: 8 } };
    renderStandards();
    await clickButton('保存原料单价');
    expect(store.value.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'platform.fabricCost.material.save' }),
      { expectedRevision: 2 },
    );

    // Inline toggle standard status uses rendered revision 8
    store.value.run.mockClear();
    await clickButton('停用');
    expect(store.value.run).toHaveBeenCalledWith(
      { type: 'platform.fabricCost.standard.status', payload: { id: std.id, active: false } },
      { expectedRevision: 8 },
    );

    // Material delete captures revision 8 when dialog opens, ignores later bump to 15
    store.value.run.mockClear();
    await clickButton('删除');
    store.value = { ...store.value, workspace: { id: 'ws-w135', revision: 15 } };
    renderStandards();
    await clickButton('确认删除');
    expect(store.value.run).toHaveBeenCalledWith(
      { type: 'platform.fabricCost.material.delete', payload: { id: mat.id } },
      { expectedRevision: 8 },
    );

    // Dirty calculator form guards loadSnapshotToForm
    const renderCalc = () => act(() => root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <FabricCostCalculatorPanel onApplyToPricing={onApply} />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ));
    renderCalc();
    const gsmInput = getByLabelText(host, '米克重（g/m）') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(gsmInput, '666');
      gsmInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await clickButton('带入试算');
    expect(document.body.textContent).toContain('离开此页面？');
    expect(onApply).not.toHaveBeenCalled();
    expect(gsmInput.value).toBe('666');

    await clickButton('继续编辑');
    expect(onApply).not.toHaveBeenCalled();
    expect(gsmInput.value).toBe('666');

    await clickButton('带入试算');
    await clickButton('放弃更改离开');
    expect(onApply).toHaveBeenCalledTimes(1);
    expect((getByLabelText(host, '米克重（g/m）') as HTMLInputElement).value).toBe('500');
  });

  it('W135-fix: runMatImport starts from expectedRevision=0 and advances sequentially using receipt.revision', async () => {
    const ctx = { id: (() => { let n = 0; return () => `w135-imp-${++n}`; })(), actorName: '管理员', actorId: 'admin', now: '2026-10-14T00:00:00Z' };
    const state = seedSyntheticPricingSetup(createMistState(ctx, 'empty'));
    const revisions = [4, 7];
    let callIdx = 0;
    const runMock = vi.fn(async () => ({
      result: { id: `mat-${callIdx}` },
      requestId: `req-${callIdx}`,
      revision: revisions[callIdx++],
    }));
    store.value = {
      ...store.value,
      workspace: { id: 'ws-imp', revision: 0 },
      state,
      run: runMock,
    };
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    const renderStandards = () => act(() => root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <FabricCostStandardsPanel />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ));
    renderStandards();

    await clickButton('批量导入原料参考价');
    const dialog = getByRole(document.body, 'dialog', { name: '批量导入原料参考价' });
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    const csv = [
      '原料名称,规格,纤维归类键,特种纤维,含税单价(CNY/kg),备注',
      '新原料甲,40S,fiber_x,否,120,首批',
      '新原料乙,60S,fiber_y,是,260,二批',
    ].join('\n');
    const file = new File([csv], 'rev-import.csv', { type: 'text/csv' });
    (file as any).text = async () => csv;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    for (let i = 0; i < 6; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    }

    // Background revision bump while previewing must NOT overwrite previewed expectedRevision=0
    store.value = { ...store.value, workspace: { id: 'ws-imp', revision: 2 } };
    renderStandards();

    await clickButton('导入 2 条原料参考价');
    for (let i = 0; i < 6; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    }

    expect(runMock).toHaveBeenCalledTimes(2);
    expect(runMock.mock.calls[0][1]).toEqual({ expectedRevision: 0 });
    expect(runMock.mock.calls[1][1]).toEqual({ expectedRevision: 4 });
  });

  it('W178: preserves dynamic Select labels and stops wrapping dynamic error messages in uiText under en-US', async () => {
    const ctx = { id: (() => { let n = 0; return () => `w178-${++n}`; })(), actorName: 'Admin', actorId: 'admin', now: '2026-10-14T00:00:00Z' };
    const state = seedSyntheticPricingSetup(createMistState(ctx, 'empty'));
    state.platform.fabricCostMaterials = [
      { id: 'mat-dyn', name: '保存', fiberKey: 'wool', isSpecialFiber: false, pricePerKg: 100, updatedAt: '2026-10-14T00:00:00Z' } as any,
    ];
    state.platform.fabricCostStandards[0].seriesAddons = [
      { id: 'ser-dyn', name: '确认', feePerMeter: 2 },
    ];
    state.market.suppliers = [
      { id: 'sup-dyn', name: '取消' } as any,
    ];
    const runMock = vi.fn().mockRejectedValue(new Error('保存'));
    store.value = { ...store.value, workspace: { id: 'ws-w178', revision: 1 }, state, run: runMock };
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin', 'suppliers:read'];

    try {
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });

      const renderCalc = () => act(() => root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
              <FabricCostCalculatorPanel onApplyToPricing={vi.fn()} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      ));
      renderCalc();

      const calcOptions = [...host.querySelectorAll('option')].map(o => o.textContent || '');
      expect(calcOptions.some(t => t.includes('保存（wool · 100）'))).toBe(true);
      expect(calcOptions.some(t => t.includes('确认'))).toBe(true);
      expect(calcOptions.some(t => /confirm/i.test(t))).toBe(false);
      expect(calcOptions).not.toContain('手动填写');
      expect(calcOptions).not.toContain('无');

      // Fill required numeric fields to trigger saveSnapshot rejection with raw '保存'
      const numInputs = [...host.querySelectorAll('.mist-form input[type="number"]')] as HTMLInputElement[];
      expect(numInputs.length).toBeGreaterThanOrEqual(4);
      const setEl = (el: HTMLInputElement, value: string) => {
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        });
      };
      setEl(numInputs[0], '400');
      setEl(numInputs[1], '40');
      setEl(numInputs[2], '1');
      setEl(numInputs[3], '1000');
      const keyInput = host.querySelector('[data-composition-row="0"] input[type="text"], [data-composition-row="0"] input:not([type])') as HTMLInputElement;
      const ratioInput = host.querySelector('[data-composition-row="0"] input[type="number"]') as HTMLInputElement;
      setEl(keyInput, 'wool');
      setEl(ratioInput, '100');

      const saveBtn = [...host.querySelectorAll('button')].find(b => /save|保存核价/i.test(b.textContent || '') && /snapshot|核价|快照|record/i.test(b.textContent || '')) as HTMLButtonElement
        ?? [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Save') || b.textContent?.includes('保存核价')) as HTMLButtonElement;
      await act(async () => { saveBtn.click(); });
      expect(runMock).toHaveBeenCalledTimes(1);
      // Note: FailureNotice.tsx (out of scope) forwards string detail to Banner, which calls uiText(detail).
      // Verify the FailureNotice alert rendered for the rejected save.
      const failureBanner = [...host.querySelectorAll('.mist-banner')].find(b => b.getAttribute('role') === 'alert' || b.getAttribute('data-tone') === 'bad');
      expect(failureBanner).toBeTruthy();

      // Standards panel: supplier Select preserves '取消', static options translate,
      // and runMatImport renders rejected e.message verbatim without uiText wrapping.
      const renderStandards = () => act(() => root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
              <FabricCostStandardsPanel />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      ));
      renderStandards();
      const newStdBtn = [...host.querySelectorAll('button')].find(b => /new|add|新建/i.test(b.textContent || '') && /standard|标准/i.test(b.textContent || '')) as HTMLButtonElement;
      await act(async () => { newStdBtn.click(); });
      const stdOptions = [...document.body.querySelectorAll('option')].map(o => o.textContent || '');
      expect(stdOptions).toContain('取消');
      expect(stdOptions).not.toContain('Cancel');
      expect(stdOptions).not.toContain('不关联');
      expect(stdOptions).not.toContain('固定元/米');
      expect(stdOptions).not.toContain('百分比 %');

      // Close standard modal and verify matImport renders rejected e.message ('保存') verbatim
      const closeBtn = [...document.body.querySelectorAll('[role="dialog"] button')].find(b => /cancel|取消/i.test(b.textContent || '') || b.getAttribute('aria-label')?.match(/close|关闭/i)) as HTMLButtonElement;
      await act(async () => { closeBtn.click(); });
      const importBtn = [...host.querySelectorAll('button')].find(b => /import|导入/i.test(b.textContent || '')) as HTMLButtonElement;
      await act(async () => { importBtn.click(); });
      const impDialog = document.body.querySelector('[role="dialog"]')!;
      const fileInput = impDialog.querySelector('input[type="file"]') as HTMLInputElement;
      const csv = [
        '原料名称,规格,纤维归类键,特种纤维,含税单价(CNY/kg),备注',
        'TestMat,40S,fiber_t,否,120,note',
      ].join('\n');
      const file = new File([csv], 'err-import.csv', { type: 'text/csv' });
      (file as any).text = async () => csv;
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
      await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
      for (let i = 0; i < 6; i++) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      }
      const confirmImportBtn = [...impDialog.querySelectorAll('button')].find(b => /import 1|导入 1/i.test(b.textContent || '')) as HTMLButtonElement;
      await act(async () => { confirmImportBtn.click(); });
      for (let i = 0; i < 6; i++) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      }
      const errSpan = impDialog.querySelector('.mist-tone-bad');
      expect(errSpan?.textContent).toBe('保存');
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W178-R1: renders colliding reviewReasons and notices verbatim without uiText translation under en-US', async () => {
    const ctx = { id: (() => { let n = 0; return () => `w178r1-${++n}`; })(), actorName: 'Admin', actorId: 'admin', now: '2026-10-14T00:00:00Z' };
    const state = seedSyntheticPricingSetup(createMistState(ctx, 'empty'));
    store.value = { ...store.value, workspace: { id: 'ws-w178r1', revision: 1 }, state };
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];

    const fakeResult = {
      rawMaterialLines: [],
      rawMaterialCostCny: 50,
      baseProcessingFee: 20,
      baseFeeTierKind: 'high' as const,
      matchedYarnTier: { maxYarnCount: 40, matchedYarnCount: 40, highTierFee: 20, blendTierFee: 18 },
      orderTierAdjustment: 0,
      matchedOrderTier: { label: '1000m+', minMeters: 1000, deltaCny: 0 },
      weightAdjustment: 0,
      selvedgeFee: 0,
      seriesFee: 0,
      specialBlendFee: 0,
      fixedFinishFees: [],
      fixedFinishTotal: 0,
      customSpecialFees: [],
      customSpecialTotal: 0,
      percentFinishFees: [],
      percentFinishTotal: 0,
      totalProcessingFeeCny: 20,
      finalExFactoryPriceCny: 70,
      finalExFactoryPriceCnyExact: 70,
      needsManualReview: true,
      reviewReasons: ['保存'],
      notices: ['取消'],
    } as any;
    const calcSpy = vi.spyOn(mistFabricCosting, 'calculateFabricCost').mockReturnValue(fakeResult);
    try {
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });

      const snapshot = {
        id: 'snap-raw-1',
        code: 'FC-RAW-1',
        standardId: 'std-1',
        standardName: 'Mill A',
        standardVersion: 1,
        createdAt: '2026-10-14T00:00:00Z',
        createdBy: 'Tester',
        input: { meterWeightGsm: 400, yarnCount: 40, colorCount: 1, orderMeters: 1000, compositions: [{ fiberKey: 'wool', ratioPercent: 100 }] },
        result: fakeResult,
      } as any;

      await act(async () => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
                <FabricCostSnapshotDetailCard snapshot={snapshot} />
                <FabricCostCalculatorPanel onApplyToPricing={vi.fn()} />
              </Nav.Provider>
            </ToastProvider>
          </MistRoot>,
        );
      });

      // Detail card renders reviewReasons verbatim
      const detailEl = host.querySelector('[data-fabric-cost-snapshot-detail="snap-raw-1"]')!;
      const detailSpans = [...detailEl.querySelectorAll('.mist-banner p span')].map(s => s.textContent);
      expect(detailSpans).toContain('保存');
      expect(detailSpans).not.toContain('Save');

      // Trigger calculator preview and verify reviewReasons & notices render verbatim
      const numInputs = [...host.querySelectorAll('[data-fabric-cost-calculator] .mist-form input[type="number"]')] as HTMLInputElement[];
      const setEl = (el: HTMLInputElement, value: string) => {
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        });
      };
      setEl(numInputs[0], '400');
      setEl(numInputs[1], '40');
      setEl(numInputs[2], '1');
      setEl(numInputs[3], '1000');
      const keyInput = host.querySelector('[data-composition-row="0"] input[type="text"], [data-composition-row="0"] input:not([type])') as HTMLInputElement;
      const ratioInput = host.querySelector('[data-composition-row="0"] input[type="number"]') as HTMLInputElement;
      setEl(keyInput, 'wool');
      setEl(ratioInput, '100');

      const resultEl = host.querySelector('[data-fabric-cost-result]')!;
      const resultSpans = [...resultEl.querySelectorAll('.mist-banner p span')].map(s => s.textContent);
      expect(resultSpans).toContain('保存');
      expect(resultSpans).toContain('取消');
      expect(resultSpans).not.toContain('Save');
      expect(resultSpans).not.toContain('Cancel');
    } finally {
      calcSpy.mockRestore();
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });
});
