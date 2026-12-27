// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuotationHistoryPage } from './QuotationHistoryPage';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Nav } from '../../nav';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { View } from '../../../../../types';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  canViewQuotations: true,
  csvCalls: [] as Array<{ filename: string; headers: string[]; rows: unknown[][] }>,
}));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'demo-sales', displayName: '林测试' },
    hasPermission: () => true,
    hasRole: () => false,
    canAccessView: (view: string) => (view === View.Quotations ? bridge.canViewQuotations : true),
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});
vi.mock('./ModuleWorkbench', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./ModuleWorkbench')>();
  return {
    ...mod,
    downloadModuleCsv: (filename: string, headers: string[], rows: unknown[][]) => {
      bridge.csvCalls.push({ filename, headers, rows });
    },
  };
});

let host: HTMLDivElement;
let root: Root | undefined;
let state: MistState;
const go = vi.fn();

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  setInterfaceLanguage('zh-CN');
  go.mockReset();
  bridge.canViewQuotations = true;
  bridge.csvCalls = [];
  let n = 0;
  const ctx: MistContext = { id: () => `qh-${++n}`, actorName: '演示', now: '2026-10-14T02:00:00.000Z' };
  state = createMistState(ctx, 'demo');
  // Seed two comparable quotations for the same customer and product style
  const customerId = state.customers[0]?.id || 'cus-1';
  const baseLine = {
    id: 'line-cur',
    name: '双面羊绒大衣',
    style: 'ST-QH-100',
    specification: '100% 羊绒 520gsm',
    qty: '300',
    unit: '件',
    price: '128.00',
    cost: '92.00',
    moq: '200',
    leadTime: '45天',
    productId: state.market.products[0]?.id || 'prod-1',
    devId: '',
  };
  const histLine = {
    ...baseLine,
    id: 'line-hist',
    price: '120.00',
    cost: '88.00',
  };
  state.market.quotations.unshift(
    {
      id: 'qt-current',
      code: 'QT-26-CUR',
      revision: 2,
      previousId: 'qt-history',
      customerId,
      currency: 'USD',
      incoterm: 'FOB',
      paymentTerms: 'T/T 30/70',
      validUntil: '2026-11-30',
      status: 'Draft',
      lines: [baseLine as any],
      createdAt: '2026-10-14T01:00:00.000Z',
      updatedAt: '2026-10-14T01:00:00.000Z',
      fileIds: [],
    } as any,
    {
      id: 'qt-history',
      code: 'QT-26-HIST',
      revision: 1,
      customerId,
      currency: 'USD',
      incoterm: 'FOB',
      paymentTerms: 'T/T 30/70',
      validUntil: '2026-10-30',
      status: 'Sent',
      deliveryEvidence: '2026-10-01 邮件发送给采购总监',
      convertedOrderId: 'ord-hidden-999',
      lines: [histLine as any],
      createdAt: '2026-10-01T01:00:00.000Z',
      updatedAt: '2026-10-01T01:00:00.000Z',
      fileIds: [],
    } as any,
  );
  bridge.workspace = {
    state,
    loading: false,
    error: '',
    refresh: vi.fn(async () => {}),
    workspace: { id: 'ws-qh', revision: 5 },
  };
});

afterEach(async () => {
  setInterfaceLanguage('zh-CN');
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

async function mount(id = 'qt-current', section = 'compare:line-cur') {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <Nav.Provider value={{ route: { view: 'quotations', id, section }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <QuotationHistoryPage />
      </Nav.Provider>,
    );
  });
}

describe('QuotationHistoryPage', () => {
  it('blocks unauthorized users without quotations read permission', async () => {
    bridge.canViewQuotations = false;
    await mount();
    expect(host.textContent).toContain('没有报价读取权限');
    expect(host.textContent).not.toContain('QT-26-HIST');
  });

  it('shows loading state when workspace is loading and target quote is not ready', async () => {
    bridge.workspace = { ...bridge.workspace, state: null, loading: true };
    await mount();
    expect(host.textContent).toContain('正在读取准确报价');
  });

  it('shows missing-line empty state, surfaces refresh errors on retry, and navigates back', async () => {
    bridge.workspace = {
      ...bridge.workspace,
      error: '网络暂时不可用',
      refresh: vi.fn(async () => { throw new Error('重连失败'); }),
    };
    await mount('qt-current', 'compare:missing-line');
    expect(host.textContent).toContain('未找到指定报价条目');
    expect(host.textContent).toContain('网络暂时不可用');

    const retryBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('重试读取'))!;
    expect(retryBtn).toBeTruthy();
    await act(async () => retryBtn.click());
    expect(bridge.workspace.refresh).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('重连失败');

    const backBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('返回报价'))!;
    await act(async () => backBtn.click());
    expect(go).toHaveBeenCalledWith('quotations', 'qt-current', { detail: 'full' });
  });

  it('renders historical rows, selects a row for comparison + evidence + hidden converted order, and exports CSV', async () => {
    await mount();
    expect(host.textContent).toContain('QT-26-HIST');
    expect(host.textContent).toContain('选择一条历史进行对照');

    const exportBtn = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('导出当前对照')) as HTMLButtonElement;
    expect(exportBtn().disabled).toBe(true);

    const row = [...host.querySelectorAll('[role="row"][tabindex]')].find(r => r.textContent?.includes('QT-26-HIST')) as HTMLElement;
    expect(row).toBeTruthy();
    await act(async () => row.click());

    expect(host.textContent).toContain('条件逐项对照');
    expect(host.textContent).toContain('本次依据');
    expect(host.textContent).toContain('历史依据');
    expect(host.textContent).toContain('来源订单不可见');
    expect(host.textContent).toContain('2026-10-01 邮件发送给采购总监');
    expect(exportBtn().disabled).toBe(false);

    await act(async () => exportBtn().click());
    expect(bridge.csvCalls).toHaveLength(1);
    expect(bridge.csvCalls[0].filename).toBe('历史报价条件对照.csv');
    expect(bridge.csvCalls[0].headers).toEqual(['字段', '本次', '历史', '核对结果 / 边界']);
  });

  it('localizes UI chrome and CSV headers cleanly in en-US without leaking untranslated Phase 3 keys', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    // Force unknown customerId on history quote to exercise "客户身份不可见" translation
    const hist = state.market.quotations.find(q => q.id === 'qt-history')!;
    hist.customerId = 'unknown-cus';
    await mount();

    // Switch customer scope to "all" so unknown-cus quote appears
    const selects = [...host.querySelectorAll('select')];
    const customerSelect = selects.find(s => s.getAttribute('aria-label')?.toLowerCase().includes('customer')) || selects[1];
    await act(async () => {
      customerSelect.value = 'all';
      customerSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.textContent).toContain('Customer identity hidden');
    expect(host.textContent).not.toContain('客户身份不可见');

    const row = [...host.querySelectorAll('[role="row"][tabindex]')].find(r => r.textContent?.includes('QT-26-HIST')) as HTMLElement;
    await act(async () => row.click());
    expect(host.textContent).not.toContain('仅保留报价条目原成本字段');

    const exportBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Export')) as HTMLButtonElement;
    await act(async () => exportBtn.click());
    expect(bridge.csvCalls[0].filename).toBe('quotation-history-comparison.csv');
    expect(bridge.csvCalls[0].headers[0]).toBe('Field');
  });
});
