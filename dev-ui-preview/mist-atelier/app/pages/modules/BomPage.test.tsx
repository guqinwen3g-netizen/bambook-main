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
import { BomPage, parseBomLines } from './BomPage';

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

let setHarnessRoute: ((next: { view: string; id?: string; section?: string }) => void) | null = null;
function BomHarness({ initialId }: { initialId?: string }) {
  const [route, setRoute] = React.useState<{ view: string; id?: string; section?: string }>({ view: 'bom', id: initialId, section: 'reference' });
  setHarnessRoute = setRoute;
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
async function renderBom(id?: string) {
  await act(async () => {
    root.render(<BomHarness initialId={id} />);
  });
  if (id && setHarnessRoute) {
    await act(async () => {
      setHarnessRoute!({ view: 'bom', id, section: 'reference' });
    });
  }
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

it('W92-N1: rejects BOM numbers exceeding 9 integer digits and accepts 9 integer digits with 4 decimals', () => {
  expect(() => parseBomLines('羊毛面料 | 1000000000 | 米 | 0 | 10')).toThrow('整数最多九位');
  expect(() => parseBomLines('羊毛面料 | 1 | 米 | 0 | 1234567890')).toThrow('整数最多九位');
  expect(parseBomLines('羊毛面料 | 999999999.9999 | 米 | 0 | 1.25')).toEqual([
    { description: '羊毛面料', quantity: 999999999.9999, unit: '米', wastagePercent: 0, unitCost: 1.25 },
  ]);
});

it('W92-N2: preserves order and line IDs containing colons in BOM anchor selection', async () => {
  state.orders.push({ id: 'ord:colon:1', code: 'SO-COLON', type: 'garment', customerId: 'c-1', customer: '冒号客户', currency: 'USD', state: '生产中' } as any);
  state.orderLines.push({ id: 'line:colon:2', orderId: 'ord:colon:1', style: 'ST-COLON', name: '冒号款' } as any);
  await renderBom();
  await act(async () => getByRole(host, 'button', { name: '新建' }).click());
  const anchorSelect = getByRole(host, 'combobox', { name: '适用于' }) as HTMLSelectElement;
  const lineOption = [...anchorSelect.options].find(o => o.textContent?.includes('ST-COLON'))!;
  expect(lineOption).toBeTruthy();
  await act(async () => {
    anchorSelect.value = lineOption.value;
    anchorSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const desc = getByRole(host, 'textbox', { name: '参考成本依据' }) as HTMLTextAreaElement;
  const lines = getByRole(host, 'textbox', { name: '物料明细' }) as HTMLTextAreaElement;
  const labor = getByRole(host, 'textbox', { name: '单位人工成本' }) as HTMLInputElement;
  const overhead = getByRole(host, 'textbox', { name: '单位其他费用' }) as HTMLInputElement;
  const setVal = (el: HTMLInputElement | HTMLTextAreaElement, val: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await act(async () => {
    setVal(desc, '冒号 ID 校验');
    setVal(lines, '面料 | 1 | 米 | 0 | 10');
    setVal(labor, '0');
    setVal(overhead, '0');
  });
  const currencySelect = getByRole(host, 'combobox', { name: '成本币种' }) as HTMLSelectElement;
  await act(async () => {
    currencySelect.value = 'USD';
    currencySelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => { getByRole(host, 'button', { name: '下一步' }).click(); });
  await act(async () => { getByRole(host, 'button', { name: '确认保存' }).click(); });
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({
    type: 'platform.bom.save',
    payload: expect.objectContaining({
      orderId: 'ord:colon:1',
      lineId: 'line:colon:2',
    }),
  }), { expectedRevision: 1 });
});

it('W147: locks expectedRevision at open time on save & confirm (incl. 0), retains on retry, enforces monotonicity & consumed, closes confirm on scope switch, and supports legacy mocks without revision', async () => {
  const setVal = (el: HTMLInputElement | HTMLTextAreaElement, val: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  // 1) Revision 0 boundary + open-time lock on create wizard + failure retry retains 0
  bridge.current.workspace = { id: 'ws-bom', name: '示例公司', revision: 0 };
  bridge.current.run
    .mockRejectedValueOnce(new Error('409 conflict'))
    .mockResolvedValueOnce({ requestId: 'r1', revision: 3, result: { id: 'bom-2' } })
    .mockResolvedValueOnce({ requestId: 'r2', result: { id: 'bom-1' } })
    .mockResolvedValueOnce({ requestId: 'r3', revision: 3, result: { id: 'bom-1' } })
    .mockResolvedValueOnce({ requestId: 'r4', revision: 5, result: { id: 'bom-1' } });
  await renderBom();
  await act(async () => getByRole(host, 'button', { name: '新建' }).click());
  // Background advances revision to 5 while create wizard is open
  bridge.current.workspace = { id: 'ws-bom', name: '示例公司', revision: 5 };
  await renderBom();
  await act(async () => {
    const anchorSelect = getByRole(host, 'combobox', { name: '适用于' }) as HTMLSelectElement;
    anchorSelect.value = anchorSelect.options[1].value;
    anchorSelect.dispatchEvent(new Event('change', { bubbles: true }));
    const currencySelect = getByRole(host, 'combobox', { name: '成本币种' }) as HTMLSelectElement;
    currencySelect.value = 'USD';
    currencySelect.dispatchEvent(new Event('change', { bubbles: true }));
    setVal(getByRole(host, 'textbox', { name: '参考成本依据' }) as HTMLTextAreaElement, 'W147 create');
    setVal(getByRole(host, 'textbox', { name: '物料明细' }) as HTMLTextAreaElement, '面料 | 1 | 米 | 0 | 10');
    setVal(getByRole(host, 'textbox', { name: '单位人工成本' }) as HTMLInputElement, '0');
    setVal(getByRole(host, 'textbox', { name: '单位其他费用' }) as HTMLInputElement, '0');
  });
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  await act(async () => getByRole(host, 'button', { name: '确认保存' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'platform.bom.save' }),
    { expectedRevision: 0 },
  );
  // Failure keeps wizard open; retry still sends 0
  await act(async () => getByRole(host, 'button', { name: '确认保存' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'platform.bom.save' }),
    { expectedRevision: 0 },
  );

  // 2) Receipt returned revision 3 while workspace prop regresses to 1 -> confirm dialog locks monotonic 3
  bridge.current.workspace = { id: 'ws-bom', name: '示例公司', revision: 1 };
  await renderBom();
  await act(async () => {
    const row = [...host.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(el => el.textContent?.includes('大衣参考成本'));
    row!.click();
  });
  await act(async () => getByRole(document.body, 'button', { name: '确认成本版本' }).click());
  // Background moves to 9 before clicking confirm -> must still send 3 (open-time monotonic lock)
  bridge.current.workspace = { id: 'ws-bom', name: '示例公司', revision: 9 };
  await renderBom('bom-1');
  const d1 = getByRole(document.body, 'dialog', { name: '确认单位参考成本' });
  await act(async () => getByRole(d1, 'button', { name: '确认处理' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    { type: 'platform.bom.transition', payload: { id: 'bom-1', state: 'Confirmed' } },
    { expectedRevision: 3 },
  );

  // 3) Previous call returned {} (no revision) -> consumed 3 suppresses stale <= 3 until strictly > 3
  bridge.current.workspace = { id: 'ws-bom', name: '示例公司', revision: 3 };
  await renderBom('bom-1');
  await act(async () => getByRole(document.body, 'button', { name: '归档' }).click());
  const d2 = getByRole(document.body, 'dialog', { name: '归档参考成本' });
  await act(async () => getByRole(d2, 'button', { name: '确认处理' }).click());
  expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

  // Advance strictly to 4 -> clears consumed 3 and sends 4
  bridge.current.workspace = { id: 'ws-bom', name: '示例公司', revision: 4 };
  await renderBom('bom-1');
  await act(async () => getByRole(document.body, 'button', { name: '归档' }).click());
  const d3 = getByRole(document.body, 'dialog', { name: '归档参考成本' });
  await act(async () => getByRole(d3, 'button', { name: '确认处理' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    { type: 'platform.bom.transition', payload: { id: 'bom-1', state: 'Archived' } },
    { expectedRevision: 4 },
  );

  // 4) Scope switch closes open confirm dialog
  await act(async () => getByRole(document.body, 'button', { name: '归档' }).click());
  expect(getByRole(document.body, 'dialog', { name: '归档参考成本' })).toBeTruthy();
  bridge.current.workspace = { id: 'ws-bom-2', name: '另一公司', revision: 2 };
  await renderBom('bom-1');
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  // 5) Legacy mock without revision sends single-arg call
  bridge.current.workspace = { id: 'ws-legacy', name: '旧公司' };
  bridge.current.run.mockResolvedValueOnce({ requestId: 'r5', result: { id: 'bom-1' } });
  await renderBom('bom-1');
  await act(async () => getByRole(document.body, 'button', { name: '归档' }).click());
  const d4 = getByRole(document.body, 'dialog', { name: '归档参考成本' });
  await act(async () => getByRole(d4, 'button', { name: '确认处理' }).click());
  expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);
});

it('W147-R2: closes Create/Edit wizard on same-route A->B switch, locks Edit draft & retries transition failure, supports StrictMode & A->B->A isolation', async () => {
  const renderStrict = async (id?: string) => {
    await act(async () => {
      root.render(
        <React.StrictMode>
          <BomHarness initialId={id} />
        </React.StrictMode>,
      );
    });
    if (id && setHarnessRoute) {
      await act(async () => {
        setHarnessRoute!({ view: 'bom', id, section: 'reference' });
      });
    }
  };
  const setVal = (el: HTMLInputElement | HTMLTextAreaElement, val: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  // 1) Same-route A->B closes open Create wizard
  bridge.current.workspace = { id: 'ws-a', name: '公司A', revision: 2 };
  await renderStrict();
  await act(async () => getByRole(host, 'button', { name: '新建' }).click());
  expect(host.querySelector('.mist-wizard')).toBeTruthy();
  bridge.current.workspace = { id: 'ws-b', name: '公司B', revision: 7 };
  await renderStrict();
  expect(host.querySelector('.mist-wizard')).toBeNull();

  // 2) Edit draft wizard locks open-time revision (7) across background advance (11) & closes on A->B switch
  await act(async () => {
    const row = [...host.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(el => el.textContent?.includes('大衣参考成本'));
    row!.click();
  });
  await act(async () => getByRole(document.body, 'button', { name: '编辑' }).click());
  expect(host.querySelector('.mist-wizard')).toBeTruthy();
  bridge.current.workspace = { id: 'ws-b', name: '公司B', revision: 11 };
  await renderStrict('bom-1');
  bridge.current.run
    .mockRejectedValueOnce(new Error('edit 409'))
    .mockResolvedValueOnce({ requestId: 'e1', revision: 12, result: { id: 'bom-1' } });
  await act(async () => {
    setVal(getByRole(host, 'textbox', { name: '单位人工成本' }) as HTMLInputElement, '20');
  });
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  await act(async () => getByRole(host, 'button', { name: '确认保存' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'platform.bom.save', payload: expect.objectContaining({ id: 'bom-1', labor: 20 }) }),
    { expectedRevision: 7 },
  );
  // Failure retains wizard; retry still sends 7
  await act(async () => getByRole(host, 'button', { name: '确认保存' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'platform.bom.save', payload: expect.objectContaining({ id: 'bom-1', labor: 20 }) }),
    { expectedRevision: 7 },
  );

  // Open Edit again and switch company B->C on same route -> wizard closes
  await act(async () => getByRole(document.body, 'button', { name: '编辑' }).click());
  expect(host.querySelector('.mist-wizard')).toBeTruthy();
  bridge.current.workspace = { id: 'ws-c', name: '公司C', revision: 4 };
  await renderStrict('bom-1');
  expect(host.querySelector('.mist-wizard')).toBeNull();

  // 3) transition() failure retains confirm dialog & retries with original expectedRevision (4)
  bridge.current.run
    .mockRejectedValueOnce(new Error('confirm 409'))
    .mockResolvedValueOnce({ requestId: 't1', revision: 5, result: { id: 'bom-1' } });
  await act(async () => getByRole(document.body, 'button', { name: '确认成本版本' }).click());
  bridge.current.workspace = { id: 'ws-c', name: '公司C', revision: 9 };
  await renderStrict('bom-1');
  const cd = getByRole(document.body, 'dialog', { name: '确认单位参考成本' });
  await act(async () => getByRole(cd, 'button', { name: '确认处理' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    { type: 'platform.bom.transition', payload: { id: 'bom-1', state: 'Confirmed' } },
    { expectedRevision: 4 },
  );
  expect(getByRole(document.body, 'dialog', { name: '确认单位参考成本' }).textContent).toContain('confirm 409');
  await act(async () => getByRole(cd, 'button', { name: '确认处理' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    { type: 'platform.bom.transition', payload: { id: 'bom-1', state: 'Confirmed' } },
    { expectedRevision: 4 },
  );

  // 4) A->B->A stale promise race isolation: late reject from A must not show error or disturb B/returned A
  let rejectLate!: (e: Error) => void;
  bridge.current.workspace = { id: 'ws-race-a', name: 'A', revision: 1 };
  bridge.current.run.mockImplementationOnce(() => new Promise((_, rej) => { rejectLate = rej; }));
  await renderStrict('bom-1');
  await act(async () => getByRole(document.body, 'button', { name: '归档' }).click());
  const dRace = getByRole(document.body, 'dialog', { name: '归档参考成本' });
  await act(async () => getByRole(dRace, 'button', { name: '确认处理' }).click());
  bridge.current.workspace = { id: 'ws-race-b', name: 'B', revision: 8 };
  await renderStrict('bom-1');
  bridge.current.workspace = { id: 'ws-race-a', name: 'A', revision: 2 };
  await renderStrict('bom-1');
  await act(async () => { rejectLate(new Error('公司A迟到错误')); });
  expect(document.body.textContent).not.toContain('公司A迟到错误');
});

it('W4-C P1-1: renders server errors raw without uiText mangling, localizes empty/fallback errors, and sets preserveLabel on anchor options', async () => {
  state.orders[0].customer = '订单管理';
  bridge.current = {
    state,
    workspace: { id: 'ws-bom-en', name: 'Test', revision: 1 },
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    run: vi.fn(),
    refresh: vi.fn(),
    recover: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
  };
  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    await act(async () => root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'bom', section: 'reference', id: 'bom-1' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><BomPage /></Nav.Provider></ToastProvider></MistRoot>,
    ));

    // Anchor options preserve dynamic customer name '订单管理'
    await act(async () => getByRole(host, 'button', { name: 'Edit' }).click());
    const anchorSel = host.querySelector('select') as HTMLSelectElement;
    expect(anchorSel).toBeTruthy();
    expect([...anchorSel.options].some(o => o.textContent?.includes('订单管理'))).toBe(true);
    await act(async () => getByRole(host, 'button', { name: /Back|Cancel/i }).click());

    // Server error with catalogue substring stays verbatim; whitespace-only error falls back to localized uiText('操作失败')
    bridge.current.run
      .mockRejectedValueOnce(new Error('订单管理'))
      .mockRejectedValueOnce(new Error('   '));
    await act(async () => getByRole(document.body, 'button', { name: /Confirm cost version/i }).click());
    const dlg = getByRole(document.body, 'dialog', { name: /Confirm unit reference cost/i });
    await act(async () => getByRole(dlg, 'button', { name: /Confirm/i }).click());
    expect(dlg.textContent).toContain('订单管理');

    await act(async () => getByRole(dlg, 'button', { name: /Confirm/i }).click());
    expect(dlg.textContent).toContain('Action failed');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});
