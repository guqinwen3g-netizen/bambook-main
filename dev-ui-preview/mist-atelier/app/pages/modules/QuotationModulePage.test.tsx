// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { developmentDomain } from '../../../../../server/src/shared/mistDevelopmentDomain';
import { Nav, type MistRoute } from '../../nav';
import { QuotationPage } from './QuotationModulePage';

const bridge = vi.hoisted(() => ({
  current: null as any,
}));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'demo-sales', displayName: '顾言' },
    sessionKey: 'quote-mod-session',
    hasPermission: () => true,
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
});
