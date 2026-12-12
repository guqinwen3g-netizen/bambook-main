// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { buildQuotationDocumentSnapshot } from '../../../../../server/src/shared/mistQuotationDocument';
import { renderQuotationDocumentHtml } from '../../../../../server/src/templates/quotationDocument';
import { Nav } from '../../nav';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { FabricCostSnapshotDetailCard } from './FabricCostingPanel';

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
    store.permissions = ['pricing:read', 'pricing:write'];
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
    // 仍正常展示只读数据
    expect(host.textContent).toContain('主纤维 A');
    expect(host.textContent).toContain('合成测试染织厂 A');

    // 切换到 pricing:admin
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
    renderPricing();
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

    // 1. 有 pricing:read 权限：可见内部核价折叠卡，展开后可见内部工费与原料单价
    store.permissions = ['quotations:read', 'pricing:read'];
    renderQuotation('quote-1');
    const basisBlock = host.querySelector('[data-quotation-fabric-cost-basis]');
    expect(basisBlock).toBeTruthy();
    expect(basisBlock!.textContent).toContain('87.50 CNY/米');
    await clickButton('展开核价拆解');
    expect(host.querySelector(`[data-fabric-cost-snapshot-detail="${snapId}"]`)?.textContent).toContain('合成测试染织厂 A');
    expect(host.querySelector(`[data-fabric-cost-snapshot-detail="${snapId}"]`)?.textContent).toContain('1.15');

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
    store.permissions = ['pricing:read', 'pricing:write', 'pricing:admin'];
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
});
