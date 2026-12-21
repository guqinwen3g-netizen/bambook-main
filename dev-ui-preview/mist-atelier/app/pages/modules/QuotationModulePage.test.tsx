// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole, within } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { developmentDomain } from '../../../../../server/src/shared/mistDevelopmentDomain';
import { Nav, type MistRoute } from '../../nav';
import { QuotationPage } from './QuotationModulePage';

const bridge = vi.hoisted(() => ({
  current: null as any,
  canCreateCustomer: true,
  denied: new Set<string>(),
}));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'demo-sales', displayName: '顾言' },
    sessionKey: 'quote-mod-session',
    hasPermission: (scope: string) => (scope === 'relations:write' ? bridge.canCreateCustomer : true) && !bridge.denied.has(scope),
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let loadedState: MistState;
const go = vi.fn();

beforeEach(() => {
  go.mockReset();
  bridge.canCreateCustomer = true;
  bridge.denied = new Set();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
  let n = 0;
  const ctx: MistContext = { id: () => `qm-test-${++n}`, actorName: '演示', now: '2026-10-14T02:00:00.000Z' };
  loadedState = createMistState(ctx, 'demo');
  for (const relation of loadedState.market.relations) delete relation.hold;
  bridge.current = {
    state: null,
    workspace: { id: 'space-1', revision: 0 },
    loading: true,
    saving: false,
    error: '',
    pending: null,
    run: vi.fn(async () => ({ result: { id: 'saved' } })),
    refresh: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  vi.useRealTimers();
});

async function renderRoute(route: MistRoute) {
  await act(async () =>
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider
            value={{
              route,
              go,
              theme: 'light',
              toggleTheme: vi.fn(),
              openPalette: vi.fn(),
              openAI: vi.fn(),
            }}
          >
            <QuotationPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ),
  );
}

async function fillControl(label: string, value: string) {
  const node = host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLSelectElement;
  expect(node, label).toBeTruthy();
  await act(async () => {
    const proto = node.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('W27 QuotationModulePage cold deep-link hydration (state=null -> loaded)', () => {
  it('hydrates section=product:<id> with customer, currency, terms and product line after cold load', async () => {
    const product = loadedState.market.products.find(p => p.status === 'active')!;
    const customer = loadedState.customers[0];
    customer.incoterm = 'FOB 上海';
    customer.terms = 'T/T 30% 定金，70% 发货前付清';
    const route: MistRoute = { view: 'quotations', section: `product:${product.id}`, customerId: customer.id };

    // First frame: state === null (cold refresh)
    await renderRoute(route);
    expect(host.textContent).toContain('正在读取报价资料');
    expect(host.querySelector('[aria-label="客户"]')).toBeNull();

    // Second frame: state arrives
    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    await renderRoute(route);

    expect((host.querySelector('[aria-label="客户"]') as HTMLSelectElement).value).toBe(customer.id);
    expect((host.querySelector('[aria-label="币种"]') as HTMLSelectElement).value).toBe(product.currency);
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    expect((host.querySelector('[aria-label="条目1来源"]') as HTMLSelectElement).value).toBe('p:' + product.id);
    expect((host.querySelector('[aria-label="条目1品名"]') as HTMLInputElement).value).toBe(product.name);
  });

  it('hydrates section=version:<id> with dev customer, version source and legal unit after cold load', async () => {
    const fabricDev = loadedState.devs.find(d => developmentDomain(d.values) === 'fabric')!;
    const customer = loadedState.customers[0];
    fabricDev.customerId = customer.id;
    fabricDev.customer = customer.name;
    const version = loadedState.versions.find(v => v.devId === fabricDev.id)!;
    const route: MistRoute = { view: 'quotations', section: `version:${version.id}` };

    await renderRoute(route);
    expect(host.textContent).toContain('正在读取报价资料');
    expect(host.querySelector('[aria-label="客户"]')).toBeNull();

    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    await renderRoute(route);

    expect((host.querySelector('[aria-label="客户"]') as HTMLSelectElement).value).toBe(customer.id);
    await fillControl('贸易术语', 'FOB');
    await fillControl('贸易术语指定地点', '上海');
    await fillControl('付款条件', 'T/T 30% 定金，70% 发货前付清');
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    expect((host.querySelector('[aria-label="条目1来源"]') as HTMLSelectElement).value).toBe('v:' + version.id);
    expect((host.querySelector('[aria-label="条目1品名"]') as HTMLInputElement).value).toBe(fabricDev.name);
    expect((host.querySelector('[aria-label="条目1单位"]') as HTMLSelectElement).value).toBe('米');
  });

  it('hydrates section=new-for-customer with customer currency and commercial terms after cold load', async () => {
    const customer = loadedState.customers[0];
    customer.currency = 'EUR';
    customer.incoterm = 'CIF 汉堡';
    customer.terms = 'L/C 60 天';
    // Remove existing quotes for this customer so profile defaults are unambiguously observed
    loadedState.market.quotations = loadedState.market.quotations.filter(q => q.customerId !== customer.id);
    const route: MistRoute = { view: 'quotations', section: 'new-for-customer', customerId: customer.id };

    await renderRoute(route);
    expect(host.textContent).toContain('正在读取报价资料');

    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    await renderRoute(route);

    expect((host.querySelector('[aria-label="客户"]') as HTMLSelectElement).value).toBe(customer.id);
    expect((host.querySelector('[aria-label="币种"]') as HTMLSelectElement).value).toBe('EUR');
    expect((host.querySelector('[aria-label="贸易术语"]') as HTMLSelectElement).value).toBe('CIF');
    expect((host.querySelector('[aria-label="贸易术语指定地点"]') as HTMLInputElement).value).toBe('汉堡');
    expect((host.querySelector('[aria-label="付款条件（手动填写）"]') as HTMLInputElement).value).toBe('L/C 60 天');
  });

  it('W31: guides full-company accounts with 0 customers and restricted accounts with 0 manageable customers', async () => {
    // 1. Full-company scope (manageableCustomerIds === undefined) on a blank 0-customer tenant
    loadedState.customers = [];
    bridge.current = {
      ...bridge.current,
      state: loadedState,
      workspace: { id: 'space-blank', revision: 0, access: { role: 'owner', canManageMembers: true, hidden: [] } },
      loading: false,
    };
    await renderRoute({ view: 'quotations', section: 'new-for-customer' });

    expect(host.textContent).toContain('当前暂无可报价的客户');
    expect((getByRole(host, 'button', { name: '下一步' }) as HTMLButtonElement).disabled).toBe(true);
    const goCustomer = getByRole(host, 'button', { name: '去建立客户' });
    await act(async () => goCustomer.click());
    expect(go).toHaveBeenCalledWith('crm');

    // 2. Without relations:write permission, no jump button is shown
    bridge.canCreateCustomer = false;
    await renderRoute({ view: 'quotations', section: 'new-for-customer' });
    expect(host.textContent).toContain('请业务负责人先建立客户档案');
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.trim() === '去建立客户')).toBe(false);

    // 3. Restricted account (manageableCustomerIds = []) when company has other customers
    bridge.canCreateCustomer = true;
    loadedState.customers = [{ id: 'cust-other', name: '其他业务员客户' } as any];
    bridge.current = {
      ...bridge.current,
      workspace: { id: 'space-scoped', revision: 0, access: { role: 'member', canManageMembers: false, manageableCustomerIds: [], hidden: [] } },
    };
    await renderRoute({ view: 'quotations', section: 'new-for-customer' });
    expect(host.textContent).toContain('当前账号暂无可报价的管辖客户');
    expect(getByRole(host, 'button', { name: '去建立客户' })).toBeTruthy();
  });

  it('W37: returns to exact origin from version/product/customer deep links and avoids spurious back-nav on save', async () => {
    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    const product = loadedState.market.products.find(p => p.status === 'active')!;
    const customer = loadedState.customers[0];
    const fabricDev = loadedState.devs.find(d => developmentDomain(d.values) === 'fabric')!;
    fabricDev.customerId = customer.id;
    fabricDev.customer = customer.name;
    const version = loadedState.versions.find(v => v.devId === fabricDev.id)!;

    // 1) From development version -> returns to exact development/detail + versionId
    await renderRoute({ view: 'quotations', section: `version:${version.id}`, customerId: customer.id });
    const devBack = getByRole(host, 'button', { name: '返回开发案' });
    await act(async () => devBack.click());
    expect(go).toHaveBeenCalledWith('development/detail', fabricDev.id, { versionId: version.id, customerId: customer.id });

    // 2) From product archive -> returns to exact products full detail
    go.mockClear();
    await renderRoute({ view: 'quotations', section: `product:${product.id}` });
    const prodBack = getByRole(host, 'button', { name: '返回产品档案' });
    await act(async () => prodBack.click());
    expect(go).toHaveBeenCalledWith('products', product.id, { detail: 'full' });

    // 3) From customer detail -> returns to exact crm customer detail
    go.mockClear();
    await renderRoute({ view: 'quotations', section: 'new-for-customer', customerId: customer.id });
    const crmBack = getByRole(host, 'button', { name: '返回客户档案' });
    await act(async () => crmBack.click());
    expect(go).toHaveBeenCalledWith('crm', customer.id, { customerId: customer.id });

    // 4) new-for-customer without customerId -> falls back to quotations list
    go.mockClear();
    await renderRoute({ view: 'quotations', section: 'new-for-customer' });
    const quoteBack = getByRole(host, 'button', { name: '返回报价' });
    await act(async () => quoteBack.click());
    expect(go).toHaveBeenCalledWith('quotations', undefined, {});

    // 5) Saving from deep-link navigates directly to saved quotation without pushing origin route first
    go.mockClear();
    await renderRoute({ view: 'quotations', section: `product:${product.id}`, customerId: customer.id });
    await fillControl('贸易术语', 'FOB');
    await fillControl('贸易术语指定地点', '上海');
    await fillControl('付款条件', 'T/T 30% 定金，70% 发货前付清');
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    await fillControl('条目1单价', '18.5');
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    await act(async () => getByRole(host, 'button', { name: '保存报价草稿' }).click());
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith('quotations', 'saved');
  });

  it('W37: guards step-2 empty-source jump buttons with unsaved confirmation so step-1 terms are not silently lost', async () => {
    loadedState.market.products = [];
    loadedState.versions = [];
    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    const customer = loadedState.customers[0];

    await renderRoute({ view: 'quotations', section: 'new-for-customer', customerId: customer.id });
    await fillControl('贸易术语', 'CIF');
    await fillControl('贸易术语指定地点', '汉堡');
    await fillControl('付款条件', 'T/T 30% 定金，70% 发货前付清');
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());

    expect(host.textContent).toContain('还没有可报价的产品或开发版本');

    // Click 建立产品档案 -> blocked by unsaved guard; continuing editing keeps us in wizard
    await act(async () => getByRole(host, 'button', { name: '建立产品档案' }).click());
    let confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(go).not.toHaveBeenCalled();
    await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(go).not.toHaveBeenCalled();

    // Click 新建开发 -> blocked by unsaved guard; discarding proceeds to development
    await act(async () => getByRole(host, 'button', { name: '新建开发' }).click());
    confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => within(confirm).getByRole('button', { name: '放弃更改离开' }).click());
    expect(go).toHaveBeenCalledWith('development');
  });

  it('W46 Track C: switching customer keeps recent quotation terms instead of overwriting with customer profile defaults', async () => {
    const custA = loadedState.customers[0];
    const custB = loadedState.customers[1];
    expect(custA && custB).toBeTruthy();

    custA.incoterm = 'FOB 上海';
    custA.terms = 'T/T 30% 定金，70% 发货前付清';
    custB.incoterm = 'EXW 苏州';
    custB.terms = '全额预付';

    // Give custA a recent quotation with different terms than custA's profile defaults
    const baseQuote = loadedState.market.quotations[0];
    loadedState.market.quotations = [
      {
        ...baseQuote,
        id: 'qt-recent-a',
        customerId: custA.id,
        createdAt: '2026-10-13T10:00:00.000Z',
        deliveryTerms: 'CIF 鹿特丹',
        paymentTerms: 'L/C 60天',
      },
    ];
    bridge.current = { ...bridge.current, state: loadedState, loading: false };

    // Start new quotation from workbench with no pre-selected customer (both terms empty)
    await renderRoute({ view: 'quotations' });
    await act(async () => getByRole(host, 'button', { name: '新建报价' }).click());
    expect((host.querySelector('[aria-label="客户"]') as HTMLSelectElement).value).toBe('');

    // Select custA -> should populate recent quotation terms (CIF / 鹿特丹 & L/C 60天), NOT custA profile defaults
    await fillControl('客户', custA.id);
    expect((host.querySelector('[aria-label="贸易术语"]') as HTMLSelectElement).value).toBe('CIF');
    expect((host.querySelector('[aria-label="贸易术语指定地点"]') as HTMLInputElement).value).toBe('鹿特丹');
    expect((host.querySelector('[aria-label="付款条件（手动填写）"]') as HTMLInputElement).value).toBe('L/C 60天');

    // Switch to custB (no recent quotations) -> should fall back to custB profile defaults
    await fillControl('客户', custB.id);
    expect((host.querySelector('[aria-label="贸易术语"]') as HTMLSelectElement).value).toBe('EXW');
    expect((host.querySelector('[aria-label="贸易术语指定地点"]') as HTMLInputElement).value).toBe('苏州');
    expect((host.querySelector('[aria-label="付款条件（手动填写）"]') as HTMLInputElement).value).toBe('全额预付');
  });

  it('W91: formats line/total amounts with thousands separators and scopes safe bottom clearance class on the quote wizard', async () => {
    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    const customer = loadedState.customers[0];
    const product = loadedState.market.products.find(p => p.status === 'active')!;
    expect(customer && product).toBeTruthy();

    await renderRoute({ view: 'quotations', section: 'new-for-customer', customerId: customer.id });
    expect(host.querySelector('.mist-wizard.mist-quote-wizard')).not.toBeNull();
    await fillControl('贸易术语', 'FOB');
    await fillControl('贸易术语指定地点', '上海');
    await fillControl('付款条件', 'T/T 30% 定金，70% 发货前付清');
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());

    await fillControl('条目1来源', 'p:' + product.id);
    await fillControl('条目1数量', '1000');
    await fillControl('条目1单价', '12.30');
    expect(host.textContent).toContain('条目金额 ');
    expect(host.textContent).toContain('12,300.00');
    expect(host.textContent).not.toContain('12300.00');
    const removeBtn = getByRole(host, 'button', { name: '移除此条目' });
    expect(removeBtn.closest('.mist-card-foot')?.querySelector('.mist-spacer')).toBeNull();

    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    expect(host.textContent).toContain('12,300.00');
    expect(host.textContent).not.toContain('12300.00');
  });

  it('W178: renders raw quotation line name verbatim in step 2 DataTable under en-US', async () => {
    const { setInterfaceLanguage, ensureEnglishCatalogue, uiText } = await import('../../../../../services/interfaceLanguage');
    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    const customer = loadedState.customers[0];
    customer.name = '客户';
    const product = loadedState.market.products.find(p => p.status === 'active')!;
    product.name = '权限';
    const dev = loadedState.devs[0];
    const version = dev ? loadedState.versions.find(v => v.devId === dev.id) : undefined;
    if (dev && version) version.factory = '待放行';
    try {
      await renderRoute({ view: 'quotations', section: 'new-for-customer', customerId: customer.id });
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      await renderRoute({ view: 'quotations', section: 'new-for-customer', customerId: customer.id });
      expect(uiText('客户')).not.toBe('客户');
      expect(uiText(`${product.sku} · 权限`)).not.toBe(`${product.sku} · 权限`);
      const custOption = [...host.querySelectorAll('option')].find(o => o.value === customer.id)!;
      expect(custOption.textContent).toBe('客户');

      await act(async () => { setInterfaceLanguage('zh-CN'); });
      await renderRoute({ view: 'quotations', section: 'new-for-customer', customerId: customer.id });
      await fillControl('贸易术语', 'FOB');
      await fillControl('贸易术语指定地点', '上海');
      await fillControl('付款条件', 'T/T 30% 定金，70% 发货前付清');
      await act(async () => getByRole(host, 'button', { name: '下一步' }).click());

      await fillControl('条目1来源', 'p:' + product.id);
      await fillControl('条目1数量', '100');
      await fillControl('条目1单价', '12.30');
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      await renderRoute({ view: 'quotations', section: 'new-for-customer', customerId: customer.id });
      const placeholderOption = [...host.querySelectorAll('option')].find(o => o.value === '')!;
      expect(placeholderOption.textContent).not.toBe('选择产品或准确开发版本');
      const prodOption = [...host.querySelectorAll('option')].find(o => o.value === 'p:' + product.id)!;
      expect(prodOption.textContent).toBe(`${product.sku} · 权限`);
      if (dev && version) {
        const verOption = [...host.querySelectorAll('option')].find(o => o.value === 'v:' + version.id);
        if (verOption) expect(verOption.textContent).toBe(`${dev.code} / ${version.label} / 待放行`);
      }

      await act(async () => getByRole(host, 'button', { name: 'Next' }).click());

      const table = getByRole(host, 'table', { name: 'Quote items to be saved' });
      expect(table.textContent).toContain('权限');
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W4-C P1: hides cost input and sends empty cost on save when lacking quotation cost permissions', async () => {
    const product = loadedState.market.products.find(p => p.status === 'active')!;
    product.cost = '18.00';
    product.refPrice = '30.00';
    const customer = loadedState.customers[0];
    for (const perm of ['pricing:read', 'reports:admin', 'quotations:approve', 'sensitive:cost']) bridge.denied.add(perm);
    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    await renderRoute({ view: 'quotations', section: `product:${product.id}`, customerId: customer.id });
    await fillControl('有效期', '2026-12-01');
    await fillControl('贸易术语', 'FOB');
    await fillControl('贸易术语指定地点', '上海');
    await fillControl('付款条件', 'T/T 30% 定金，70% 发货前付清');
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());

    expect(host.querySelector('[aria-label="条目1成本"]')).toBeNull();
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    await act(async () => getByRole(host, 'button', { name: '保存报价草稿' }).click());
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({
      type: 'market.quotation.save',
      payload: expect.objectContaining({
        input: expect.objectContaining({
          lines: [expect.objectContaining({ productId: product.id, cost: '' })],
        }),
      }),
    }));
  });
});
