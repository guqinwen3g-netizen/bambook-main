// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { createMarketState, type MarketCampaign, type MarketLookbook, type MarketProduct } from '../../../../../server/src/shared/mistMarket';
import { setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Nav } from '../../nav';

const bridge = vi.hoisted(() => ({
  current: null as any,
}));
vi.mock('../../runtime/workspace', () => ({
  useMistWorkspace: () => bridge.current,
}));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'sales', displayName: '业务员' },
    sessionKey: 'w39-test',
    hasPermission: () => true,
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

import { ProductProfile } from './ProductParts';
import { MarketingPage } from './MarketingModulePage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
const go = vi.fn();

function makeState(): { state: MistState; activeProduct: MarketProduct; archivedSelected: MarketProduct; archivedOther: MarketProduct } {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w39-ui-${++seq}`,
    now: '2026-11-10T04:00:00.000Z',
    actorName: '业务员',
    actorId: 'sales',
  };
  const state = createMistState(ctx, 'empty');
  state.market = createMarketState(ctx, state);
  state.customers = [
    { id: 'c1', code: 'C01', name: 'Nordic Wear AB', country: 'SE', city: 'Stockholm', industry: 'Apparel', owner: '业务员', ownerId: 'sales', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: 'Garment', creditLimit: 0, since: '2025-01-01' },
    { id: 'c2', code: 'C02', name: 'Maison Lune', country: 'FR', city: 'Paris', industry: 'Apparel', owner: '业务员', ownerId: 'sales', grade: 'A', currency: 'EUR', terms: 'T/T', incoterm: 'FOB', categories: 'Garment', creditLimit: 0, since: '2025-01-01' },
  ];
  const activeProduct: MarketProduct = {
    id: 'prod-active',
    sku: 'SKU-ACT-01',
    name: '羊毛大衣',
    category: 'garment',
    status: 'active',
    season: 'AW26',
    supplierId: '',
    supplierCode: '',
    composition: '100% Wool',
    specification: 'S-XL',
    color: 'Camel',
    unit: '件',
    cost: '50.00',
    currency: 'USD',
    sourceDevId: '',
    sourceVersionId: '',
    customerCodes: [{ customerId: 'c1', code: 'NW-100' }],
    fileIds: [],
    note: '',
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  const archivedSelected: MarketProduct = {
    ...activeProduct,
    id: 'prod-arch-sel',
    sku: 'SKU-ARC-01',
    name: '归档旧大衣',
    status: 'archived',
    customerCodes: [],
  };
  const archivedOther: MarketProduct = {
    ...activeProduct,
    id: 'prod-arch-other',
    sku: 'SKU-ARC-99',
    name: '其他归档款',
    status: 'archived',
    customerCodes: [],
  };
  const pausedCampaign: MarketCampaign = {
    id: 'camp-paused',
    code: 'MKT-26-001',
    name: '秋冬暂停活动',
    type: '产品画册',
    seasonId: '',
    showId: '',
    startDate: '2026-10-01',
    endDate: '2026-12-31',
    target: '北欧客户',
    budget: '1000',
    actualCost: '200',
    currency: 'USD',
    status: 'Paused',
    owner: '业务员',
    productIds: [archivedSelected.id],
    fileIds: [],
    note: '原暂停活动说明',
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  const draftLookbook: MarketLookbook = {
    id: 'lb-draft',
    name: 'AW26 草稿画册',
    customerId: 'c1',
    productIds: [archivedSelected.id],
    status: 'Draft',
    preparedAt: null,
    snapshots: [],
    fileIds: [],
    note: '草稿说明',
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  state.market.products = [activeProduct, archivedSelected, archivedOther];
  state.market.campaigns = [pausedCampaign];
  state.market.lookbooks = [draftLookbook];
  return { state, activeProduct, archivedSelected, archivedOther };
}

beforeEach(() => {
  setInterfaceLanguage('zh-CN');
  go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  setInterfaceLanguage('zh-CN');
});

describe('W39-1.3 CustomerCodeDialog 同步防重锁与 useUnsavedGuard 守卫', () => {
  function Harness({ product, onNavigate }: { product: MarketProduct; onNavigate: () => void }) {
    const nav = usePageNavigationController();
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider value={{ route: { view: 'products', id: product.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <button type="button" onClick={() => nav.attempt(onNavigate)}>模拟站内跳转</button>
              <ProductProfile product={product} />
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }

  it('未修改直接关闭；修改后拦截取消/Esc/遮罩/站内导航/beforeunload，还原后放行，放弃离开关闭', async () => {
    const { state, activeProduct } = makeState();
    const onNavigate = vi.fn();
    bridge.current = {
      state,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      run: vi.fn(async () => ({ result: { id: activeProduct.id } })),
      fileUrl: vi.fn(() => ''),
    };

    await act(async () => root!.render(<Harness product={activeProduct} onNavigate={onNavigate} />));

    // 1. 打开后未修改直接点取消 -> 立即关闭且无确认框
    await act(async () => getByRole(host, 'button', { name: '编辑' }).click());
    expect(getByRole(document.body, 'dialog', { name: '客户编码表' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '客户编码表' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 2. 打开并修改客户编码 -> dirty
    await act(async () => getByRole(host, 'button', { name: '编辑' }).click());
    const input = getByRole(document.body, 'textbox', { name: '客户编码' }) as HTMLInputElement;
    await act(async () => fireEvent.change(input, { target: { value: 'NW-200' } }));

    // beforeunload 拦截
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    // 点取消拦截 -> 点继续编辑留存修改
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());
    expect((getByRole(document.body, 'textbox', { name: '客户编码' }) as HTMLInputElement).value).toBe('NW-200');

    // 按 Escape 拦截
    const codeInput = getByRole(document.body, 'textbox', { name: '客户编码' }) as HTMLInputElement;
    codeInput.focus();
    await act(async () => {
      codeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());

    // 点遮罩层拦截
    const scrim = document.body.querySelector('.mist-scrim') as HTMLElement | null;
    expect(scrim).not.toBeNull();
    await act(async () => scrim!.click());
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());

    // 站内导航拦截
    await act(async () => getByRole(host, 'button', { name: '模拟站内跳转' }).click());
    expect(onNavigate).not.toHaveBeenCalled();
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());

    // 还原原值 -> 不再 dirty，点取消直接关闭
    await act(async () => fireEvent.change(getByRole(document.body, 'textbox', { name: '客户编码' }), { target: { value: 'NW-100' } }));
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '客户编码表' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 再次打开、修改并确认「放弃更改离开」-> 正常关闭
    await act(async () => getByRole(host, 'button', { name: '编辑' }).click());
    await act(async () => fireEvent.change(getByRole(document.body, 'textbox', { name: '客户编码' }), { target: { value: 'NW-300' } }));
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '放弃更改离开' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '客户编码表' })).toBeNull();
  });

  it('同步归属 token 锁拦截同帧双击双发，失败恢复守卫并释放锁，重试保存成功后无弹窗关闭', async () => {
    const { state, activeProduct } = makeState();
    let resolveFirst!: (v: any) => void;
    let rejectFirst!: (err: Error) => void;
    const run = vi.fn()
      .mockImplementationOnce(() => new Promise((res, rej) => { resolveFirst = res; rejectFirst = rej; }))
      .mockResolvedValueOnce({ result: { id: activeProduct.id } });
    bridge.current = {
      state,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      run,
      fileUrl: vi.fn(() => ''),
    };

    await act(async () => root!.render(<Harness product={activeProduct} onNavigate={vi.fn()} />));
    await act(async () => getByRole(host, 'button', { name: '编辑' }).click());
    await act(async () => fireEvent.change(getByRole(document.body, 'textbox', { name: '客户编码' }), { target: { value: 'NW-999' } }));

    // 在同一 act 中连续两次触发点击（尚未重渲染 disabled），验证同步 lockRef 防重发
    const saveBtn = getByRole(document.body, 'button', { name: '保存' });
    await act(async () => {
      saveBtn.click();
      saveBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(resolveFirst).toBeTypeOf('function');

    // 首次保存失败 -> 显示错误、释放锁并恢复 useUnsavedGuard
    await act(async () => {
      rejectFirst(new Error('客户编码已存在'));
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('客户编码已存在');

    // 失败后误点取消仍受未保存守卫保护
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());

    // 重试保存成功 -> 放行关闭，不弹出未保存拦截框
    await act(async () => getByRole(document.body, 'button', { name: '保存' }).click());
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith({
      type: 'market.product.save',
      payload: expect.objectContaining({
        id: activeProduct.id,
        input: expect.objectContaining({
          customerCodes: [{ customerId: 'c1', code: 'NW-999' }],
        }),
      }),
    }, { expectedRevision: 1 });
    expect(queryByRole(document.body, 'dialog', { name: '客户编码表' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  });
});

describe('W39-1.3 MarketingModulePage 编辑暂停活动与草稿画册保留历史归档产品选项', () => {
  async function mountMarketing(section?: string, id?: string) {
    await act(async () =>
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'marketing', section, id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <MarketingPage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      ),
    );
  }

  async function clickButton(label: string) {
    const btn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
    expect(btn, label).toBeTruthy();
    await act(async () => btn!.click());
  }

  it('编辑暂停活动保留已选归档产品并经真实命令保存费用与说明；严拦启动或新换入其他归档产品；新建活动不含归档产品', async () => {
    const { state: initialState, activeProduct, archivedSelected, archivedOther } = makeState();
    let seq = 0;
    const cmdCtx: MistContext = { id: () => `w39-camp-${++seq}`, now: '2026-11-10T05:00:00.000Z', actorName: '业务员', actorId: 'sales' };
    const run = vi.fn(async (command: MistCommand) => {
      const applied = applyMistCommand(bridge.current.state, command, cmdCtx);
      bridge.current.state = applied.state;
      return { result: applied.result };
    });
    bridge.current = {
      state: initialState,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      run,
      refresh: vi.fn(),
      downloadFile: vi.fn(),
    };

    await mountMarketing('campaigns', 'camp-paused');
    await clickButton('编辑活动');
    // 第 2 步修改实际费用
    await clickButton('下一步');
    await act(async () => {
      fireEvent.change(getByRole(host, 'textbox', { name: '实际费用' }), { target: { value: '360' } });
    });
    // 第 3 步检查主推产品并修改说明
    await clickButton('下一步');

    const select = getByRole(host, 'combobox', { name: '主推产品' }) as HTMLSelectElement;
    const optionValues = [...select.options].map(o => o.value);
    const selectedOpt = [...select.options].find(o => o.value === archivedSelected.id);

    expect(select.value).toBe(archivedSelected.id);
    expect(optionValues).toContain(activeProduct.id);
    expect(optionValues).toContain(archivedSelected.id);
    expect(optionValues).not.toContain(archivedOther.id);
    expect(selectedOpt?.textContent).toBe(`${archivedSelected.sku} ${archivedSelected.name}（已归档）`);

    // 切换英文时归档后缀无中文残余
    await act(async () => setInterfaceLanguage('en-US'));
    const enOpt = [...(getByRole(host, 'combobox') as HTMLSelectElement).options].find(o => o.value === archivedSelected.id);
    expect(enOpt?.textContent).toContain('(Archived)');
    expect(enOpt?.textContent).not.toContain('（已归档）');
    await act(async () => setInterfaceLanguage('zh-CN'));

    await act(async () => {
      fireEvent.change(getByRole(host, 'textbox', { name: '活动说明' }), { target: { value: '结算前补录实际费用' } });
    });
    // 进入确认提交步并真实保存 -> 必须落库成功且保留原归档产品关联
    await clickButton('下一步');
    await clickButton('确认保存');
    expect(run).toHaveBeenCalledTimes(1);
    const savedCamp = bridge.current.state.market.campaigns.find((c: MarketCampaign) => c.id === 'camp-paused')!;
    expect(savedCamp).toMatchObject({ actualCost: '360', note: '结算前补录实际费用', productIds: [archivedSelected.id] });

    // 试图切换为 Active 或换入其他未关联归档产品仍被服务端 422 严拒
    expect(() =>
      applyMistCommand(bridge.current.state, { type: 'market.campaign.status', payload: { id: 'camp-paused', status: 'Active' } }, cmdCtx),
    ).toThrow('已归档产品不可用于新活动');
    expect(() =>
      applyMistCommand(
        bridge.current.state,
        {
          type: 'market.campaign.save',
          payload: {
            id: 'camp-paused',
            input: {
              name: savedCamp.name, type: savedCamp.type, seasonId: savedCamp.seasonId, showId: savedCamp.showId,
              startDate: savedCamp.startDate, endDate: savedCamp.endDate, target: savedCamp.target,
              budget: savedCamp.budget, actualCost: savedCamp.actualCost, currency: savedCamp.currency,
              owner: savedCamp.owner, productIds: [archivedOther.id], note: savedCamp.note, fileIds: [],
            },
          },
        },
        cmdCtx,
      ),
    ).toThrow('已归档产品不可用于新活动');

    // 保存后已自动返回列表 -> 点击创建活动不含任何归档产品
    await clickButton('创建活动');
    // 填完必填项进入第 3 步检查选项
    await act(async () => {
      fireEvent.change(getByRole(host, 'textbox', { name: '活动名称' }), { target: { value: '新品活动' } });
      fireEvent.change(getByRole(host, 'textbox', { name: '目标客户群' }), { target: { value: '欧洲' } });
      fireEvent.change(getByRole(host, 'textbox', { name: '负责人' }), { target: { value: '业务员' } });
    });
    await clickButton('下一步');
    const dateInputs = [...host.querySelectorAll<HTMLInputElement>('input[type="date"]')];
    await act(async () => {
      fireEvent.change(dateInputs[0], { target: { value: '2026-11-01' } });
      fireEvent.change(dateInputs[1], { target: { value: '2026-12-01' } });
    });
    await clickButton('下一步');
    const newSelect = getByRole(host, 'combobox', { name: '主推产品' }) as HTMLSelectElement;
    const newValues = [...newSelect.options].map(o => o.value);
    expect(newValues).toContain(activeProduct.id);
    expect(newValues).not.toContain(archivedSelected.id);
    expect(newValues).not.toContain(archivedOther.id);
  });

  it('编辑草稿画册保留已选归档产品并经真实命令保存说明；严拦准备或新换入其他归档产品；新建画册不含归档产品', async () => {
    const { state: initialState, activeProduct, archivedSelected, archivedOther } = makeState();
    let seq = 0;
    const cmdCtx: MistContext = { id: () => `w39-lb-${++seq}`, now: '2026-11-10T05:00:00.000Z', actorName: '业务员', actorId: 'sales' };
    const run = vi.fn(async (command: MistCommand) => {
      const applied = applyMistCommand(bridge.current.state, command, cmdCtx);
      bridge.current.state = applied.state;
      return { result: applied.result };
    });
    bridge.current = {
      state: initialState,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      run,
      refresh: vi.fn(),
      downloadFile: vi.fn(),
    };

    await mountMarketing('lookbooks', 'lb-draft');
    await clickButton('编辑');

    const select = getByRole(host, 'combobox', { name: '产品' }) as HTMLSelectElement;
    const optionValues = [...select.options].map(o => o.value);
    const selectedOpt = [...select.options].find(o => o.value === archivedSelected.id);

    expect(select.value).toBe(archivedSelected.id);
    expect(optionValues).toContain(activeProduct.id);
    expect(optionValues).toContain(archivedSelected.id);
    expect(optionValues).not.toContain(archivedOther.id);
    expect(selectedOpt?.textContent).toBe(`${archivedSelected.sku} ${archivedSelected.name}（已归档）`);

    // 修改说明并真实提交保存 -> 保留原归档产品且保存成功
    await act(async () => {
      fireEvent.change(getByRole(host, 'textbox', { name: '介绍与说明' }), { target: { value: '补充草稿说明' } });
    });
    await clickButton('下一步');
    await clickButton('确认保存');
    expect(run).toHaveBeenCalledTimes(1);
    const savedLb = bridge.current.state.market.lookbooks.find((b: MarketLookbook) => b.id === 'lb-draft')!;
    expect(savedLb).toMatchObject({ note: '补充草稿说明', productIds: [archivedSelected.id] });

    // 试图准备画册或新换入其他未关联归档产品仍被服务端 422 严拒
    expect(() =>
      applyMistCommand(bridge.current.state, { type: 'market.lookbook.status', payload: { id: 'lb-draft', status: 'Prepared' } }, cmdCtx),
    ).toThrow('已归档产品不可用于新活动');
    expect(() =>
      applyMistCommand(
        bridge.current.state,
        { type: 'market.lookbook.save', payload: { id: 'lb-draft', input: { name: savedLb.name, customerId: savedLb.customerId, productIds: [archivedOther.id], note: savedLb.note, fileIds: [] } } },
        cmdCtx,
      ),
    ).toThrow('已归档产品不可用于新活动');

    // 保存后已自动返回列表 -> 新建画册不含归档产品
    await clickButton('新建');
    const createSelect = getByRole(host, 'combobox', { name: '产品' }) as HTMLSelectElement;
    const createValues = [...createSelect.options].map(o => o.value);
    expect(createValues).toContain(activeProduct.id);
    expect(createValues).not.toContain(archivedSelected.id);
    expect(createValues).not.toContain(archivedOther.id);
  });
});
