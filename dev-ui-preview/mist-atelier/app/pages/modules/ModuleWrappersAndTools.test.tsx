// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusinessToolsPage } from './BusinessToolsPage';
import { RelationPage } from './RelationModulePage';
import { SeasonPage } from './SeasonModulePage';
import { SupplierPage } from './SupplierModulePage';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Nav } from '../../nav';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  allowedViews: new Set<string>(['pricing', 'bom', 'invoices', 'payment-vouchers', 'reports']),
}));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    sessionKey: 'sess-wrap',
    user: { id: 'demo-user', displayName: '测试员' },
    hasPermission: () => true,
    hasRole: () => false,
    canAccessView: (view: string) => bridge.allowedViews.has(view),
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

let host: HTMLDivElement;
let root: Root | undefined;
let state: MistState;
const go = vi.fn();

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  setInterfaceLanguage('zh-CN');
  go.mockReset();
  bridge.allowedViews = new Set(['pricing', 'bom', 'invoices', 'payment-vouchers', 'reports']);
  let n = 0;
  const ctx: MistContext = { id: () => `wt-${++n}`, actorName: '测试员', now: '2026-10-14T02:00:00.000Z' };
  state = createMistState(ctx, 'demo');
  bridge.workspace = {
    state,
    loading: false,
    saving: false,
    error: '',
    pending: null,
    pendingCreate: null,
    workspace: { id: 'ws-wrap', revision: 4 },
    refresh: vi.fn(async () => {}),
    run: vi.fn(async () => ({ revision: 5, result: { id: 'ok' } })),
    upload: vi.fn(),
    downloadFile: vi.fn(),
  };
});

afterEach(async () => {
  setInterfaceLanguage('zh-CN');
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

async function renderView(view: string, element: React.ReactElement) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <Nav.Provider value={{ route: { view }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        {element}
      </Nav.Provider>,
    );
  });
}

describe('BusinessToolsPage & Top-Level Module Wrappers', () => {
  it('converts fabric lengths accurately, rejects negative numbers, and filters shortcuts by view permission', async () => {
    bridge.allowedViews = new Set(['pricing', 'reports']);
    await renderView('business-tools', <BusinessToolsPage />);

    expect(host.textContent).toContain('输入非负长度');
    expect(host.textContent).toContain('退税美元定价');
    expect(host.textContent).toContain('业务报表');
    expect(host.textContent).not.toContain('商业发票');
    expect(host.textContent).not.toContain('收款核销');

    const input = host.querySelector('[aria-label="原始长度"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '91.44');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.textContent).toContain('100.0000 yd');

    // Negative length falls back to prompt instead of bogus negative conversion
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '-5');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.textContent).toContain('输入非负长度');

    // Clicking permitted shortcut navigates
    const pricingBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('退税美元定价'))!;
    await act(async () => pricingBtn.click());
    expect(go).toHaveBeenCalledWith('pricing');
  });

  it('renders BusinessToolsPage cleanly in en-US', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    await renderView('business-tools', <BusinessToolsPage />);
    expect(host.textContent).not.toContain('长度换算');
  });

  it.each([
    ['relations', <RelationPage />],
    ['seasons', <SeasonPage />],
    ['suppliers', <SupplierPage />],
  ])('mounts top-level module wrapper %s with live demo workspace without errors', async (view, el) => {
    await renderView(view, el);
    expect(host.textContent?.trim().length).toBeGreaterThan(20);
  });
});
