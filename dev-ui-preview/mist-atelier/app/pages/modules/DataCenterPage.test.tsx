// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { Nav, type MistRoute } from '../../nav';
import { readNoOpeningBalanceConfirmed, setupItems } from '../SetupChecklist';
import { DataCenterPage } from './DataCenterPage';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  permissions: null as Set<string> | null,
}));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'admin-1', displayName: '张岚' },
    sessionKey: 'dc-session',
    hasPermission: (scope: string) => bridge.permissions === null || bridge.permissions.has(scope),
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let state: MistState;
const go = vi.fn();

beforeEach(() => {
  localStorage.clear();
  go.mockReset();
  let n = 0;
  const ctx: MistContext = { id: () => `dc-${++n}`, actorName: '张岚', now: '2026-12-12T04:00:00.000Z' };
  state = createMistState(ctx, 'empty');
  bridge.permissions = null;
  bridge.workspace = {
    state,
    workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1 },
    loading: false,
    saving: false,
    error: '',
    pending: null,
    run: vi.fn(async () => ({ result: { imported: 0 } })),
    refresh: vi.fn(),
    recover: vi.fn(),
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  localStorage.clear();
});

async function renderPage(route: MistRoute) {
  await act(async () => {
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
            <DataCenterPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

describe('W31 DataCenterPage one-stop onboarding import and no-opening-balance confirmation', () => {
  it('opens the one-stop import panel directly on route.section === "import" with ordered import entries and AI guide anchors', async () => {
    await renderPage({ view: 'data-center', section: 'import' });

    expect(host.textContent).toContain('基础资料与期初账款一站式迁入');
    expect(host.querySelector('[data-ai-guide="data-center.import"]')).not.toBeNull();
    expect(host.querySelector('[data-ai-guide="data-center.no-opening"]')).not.toBeNull();

    const orderedButtons = [...host.querySelectorAll('button')].map(b => b.textContent?.trim() || '');
    const customerIdx = orderedButtons.indexOf('导入客户');
    const supplierIdx = orderedButtons.indexOf('导入供应商');
    const productIdx = orderedButtons.indexOf('导入产品档案');
    const arIdx = orderedButtons.indexOf('导入期初应收');
    const apIdx = orderedButtons.indexOf('导入期初应付');
    expect(customerIdx).toBeGreaterThan(-1);
    expect(supplierIdx).toBeGreaterThan(customerIdx);
    expect(productIdx).toBeGreaterThan(supplierIdx);
    expect(arIdx).toBeGreaterThan(productIdx);
    expect(apIdx).toBeGreaterThan(arIdx);
  });

  it('respects module write permissions for each import step', async () => {
    // Finance-only writer: only opening receivable/payable buttons are rendered
    bridge.permissions = new Set(['invoices:write']);
    await renderPage({ view: 'data-center', section: 'import' });

    const labels = [...host.querySelectorAll('button')].map(b => b.textContent?.trim() || '');
    expect(labels).not.toContain('导入客户');
    expect(labels).not.toContain('导入供应商');
    expect(labels).not.toContain('导入产品档案');
    expect(labels).toContain('导入期初应收');
    expect(labels).toContain('导入期初应付');
    expect(host.textContent).toContain('无写入权限');
  });

  it('persists no-historical-opening-balance toggle and clears SetupChecklist opening item', async () => {
    await renderPage({ view: 'data-center', section: 'import' });

    const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(toggle).toBeTruthy();
    expect(toggle.checked).toBe(false);
    expect(setupItems(state, bridge.workspace.workspace, () => true).find(i => i.id === 'opening')?.done).toBe(false);

    await act(async () => {
      toggle.click();
    });

    expect(toggle.checked).toBe(true);
    expect(readNoOpeningBalanceConfirmed('ws-day1')).toBe(true);
    expect(setupItems(state, bridge.workspace.workspace, () => true).find(i => i.id === 'opening')?.done).toBe(true);
    expect(host.textContent).toContain('已确认无旧账');
  });

  it('disables the no-opening toggle when user lacks admin/invoice permissions or ledger records already exist', async () => {
    bridge.permissions = new Set(['orders:read']);
    await renderPage({ view: 'data-center', section: 'import' });
    const deniedToggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(deniedToggle.disabled).toBe(true);

    bridge.permissions = null;
    state.invoices.push({
      id: 'inv-1', code: 'INV-1', orderId: 'ord-1', customer: '客户甲', currency: 'USD',
      amount: 1000, open: 1000, due: '2026-12-31', issuedAt: '2026-12-01',
    } as any);
    await renderPage({ view: 'data-center', section: 'import' });
    const ledgerToggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(ledgerToggle.disabled).toBe(true);
    expect(host.textContent).toContain('已有账款记录');
  });

  it('exposes data-center.import CTA on overview tab and switches to import tab on click', async () => {
    await renderPage({ view: 'data-center' });

    const cta = host.querySelector<HTMLButtonElement>('[data-ai-guide="data-center.import"]')!;
    expect(cta).toBeTruthy();
    await act(async () => {
      cta.click();
    });

    expect(go).toHaveBeenCalledWith('data-center', undefined, { section: 'import' });
    expect(host.textContent).toContain('基础资料与期初账款一站式迁入');
  });

  it('W32 W31-NEW-4 & 5: translates all 13 overview integrity checks in en-US and keeps step numbers nowrap', async () => {
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    try {
      await renderPage({ view: 'data-center' });
      const emptyTexts = [...host.querySelectorAll('.mist-empty')].map(el => el.textContent ?? '');
      const integrityEmpty = emptyTexts.find(t => t.includes('Checked 13 link categories')) ?? '';
      expect(integrityEmpty).toContain('Order line → Order, Invoice → Order, Reconciliation → Invoice / Receipt');
      expect(integrityEmpty).toContain('QC task → Source record');
      expect(/[\u4e00-\u9fff]/.test(integrityEmpty)).toBe(false);

      await renderPage({ view: 'data-center', section: 'import' });
      const stepMonos = [...host.querySelectorAll('.mist-mono')].filter(el => /^0[1-5]$/.test(el.textContent?.trim() ?? ''));
      expect(stepMonos).toHaveLength(5);
      for (const mono of stepMonos) {
        expect((mono.parentElement as HTMLElement | null)?.style.whiteSpace).toBe('nowrap');
      }
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
    }
  });
});
