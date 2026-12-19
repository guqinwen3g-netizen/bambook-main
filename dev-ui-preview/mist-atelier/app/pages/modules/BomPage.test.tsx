// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { createMistState, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { Nav } from '../../nav';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from '../../runtime/exportRequests';
import { BomPage } from './BomPage';

const bridge = vi.hoisted(() => ({ current: null as any }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'admin', displayName: '管理员' },
    sessionKey: 'bom-s',
    hasPermission: () => true,
    hasRole: () => true,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let state: MistState;

beforeEach(() => {
  state = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T08:00:00Z', actorName: '管理员' }, 'empty');
  state.orders.push({ id: 'o-1', code: 'SO-1', type: 'garment', customerId: 'c-1', customer: '示例客户', currency: 'USD', state: '生产中' } as any);
  state.platform = {
    ...(state.platform || {}),
    boms: [
      {
        id: 'bom-1',
        code: 'BOM-1',
        orderId: 'o-1',
        description: '大衣参考成本',
        currency: 'EUR',
        lines: [{ description: '羊毛面料', quantity: 2, unit: '米', wastagePercent: 3, unitCost: 40 }],
        labor: 15,
        overhead: 5,
        total: 102.4,
        state: 'Draft',
        createdAt: '2026-10-13T08:00:00Z',
      },
    ],
  } as any;
  bridge.current = {
    state,
    workspace: { id: 'ws-bom', name: '示例公司', revision: 1 },
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    run: vi.fn(async () => ({ requestId: 'req', revision: 2, result: { id: 'bom-1' } })),
    refresh: vi.fn(),
    downloadFile: vi.fn(),
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  act(() => setInterfaceLanguage('zh-CN'));
  localStorage.removeItem('bambook.device.locale');
});

async function renderBom(id?: string) {
  function Harness() {
    const [route, setRoute] = React.useState<{ view: string; id?: string; section?: string }>({ view: 'bom', id, section: 'reference' });
    return (
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route, go: (view, nextId, target) => setRoute({ view, id: nextId, ...target }), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <BomPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  await act(async () => {
    root.render(<Harness />);
  });
}

it('W72: uses company defaultCurrency in a select dropdown, sets loading on confirm button, labels detail table, and localizes CSV export', async () => {
  state.settings.companyProfile = { defaultCurrency: 'EUR' } as any;
  await renderBom();

  // Create wizard uses select dropdown defaulting to companyProfile.defaultCurrency
  await act(async () => getByRole(host, 'button', { name: '新建' }).click());
  const currencySelect = getByRole(host, 'combobox', { name: '成本币种' }) as HTMLSelectElement;
  expect(currencySelect.value).toBe('EUR');
  expect(currencySelect.tagName).toBe('SELECT');
  await act(async () => getByRole(host, 'button', { name: '返回列表' }).click());

  // Detail subtable carries accessible ariaLabel
  await act(async () => {
    const row = [...host.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(el => el.textContent?.includes('大衣参考成本'));
    expect(row).toBeTruthy();
    row!.click();
  });
  expect(getByRole(document.body, 'table', { name: '物料明细' })).toBeTruthy();

  // Confirm button shows loading state while transition command is pending
  let resolveRun!: (v: unknown) => void;
  bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveRun = res; }));
  await act(async () => getByRole(document.body, 'button', { name: '确认成本版本' }).click());
  const confirmDialog = getByRole(document.body, 'dialog', { name: '确认单位参考成本' });
  const confirmBtn = getByRole(confirmDialog, 'button', { name: '确认处理' }) as HTMLButtonElement;
  await act(async () => confirmBtn.click());
  expect(confirmBtn.getAttribute('aria-busy') === 'true' || confirmBtn.disabled).toBe(true);
  await act(async () => { resolveRun({ requestId: 'ok', revision: 2, result: { id: 'bom-1' } }); });

  // Export CSV headers/state localized in en-US
  await act(async () => getByRole(host, 'button', { name: /返回参考成本/ }).click());
  await ensureEnglishCatalogue();
  act(() => setInterfaceLanguage('en-US'));
  await renderBom();
  const captured: Blob[] = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn((b: Blob | MediaSource) => { if (b instanceof Blob) captured.push(b); return 'blob:bom'; }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn();
  let req: GeneratedExportRequest | undefined;
  const listener = (e: Event) => { e.preventDefault(); req = (e as CustomEvent<GeneratedExportRequest>).detail; };
  document.addEventListener(GENERATED_EXPORT_EVENT, listener);
  try {
    const exportBtn = [...host.querySelectorAll('button')].find(b => /Export/i.test(b.textContent || ''))!;
    await act(async () => exportBtn.click());
    expect(req).toBeTruthy();
    await req!.run();
    const csv = await captured[0].text();
    expect(csv).not.toContain('"参考记录"');
    expect(csv).toContain('BOM-1');
  } finally {
    document.removeEventListener(GENERATED_EXPORT_EVENT, listener);
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});
