// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { createMistState, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { Nav } from '../../nav';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { clearComposeIntent, takeComposeIntent } from '../../runtime/composeIntent';
import { ReportSchedules, reportSheet } from './ReportSchedules';

const seam = vi.hoisted(() => ({
  workspace: { id: 'ws-rs', revision: 1 } as { id: string; revision?: number } | null,
  userId: 'u-1',
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(async () => ({ result: { id: 'ok' } })),
  uploadFile: vi.fn(async () => ({ id: 'f-1' })),
  go: vi.fn(),
  deny: new Set<string>(),
}));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => seam }));
vi.mock('../../runtime/auth', () => ({
  useMistSession: () => ({
    user: { id: seam.userId, displayName: 'Tester' },
    sessionKey: 'sess-rs',
    hasPermission: (p: string) => !seam.deny.has(p),
  }),
}));

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  seam.workspace = { id: 'ws-rs', revision: 1 };
  seam.userId = 'u-1';
  seam.saving = false;
  seam.pending = null;
  seam.pendingCreate = null;
  seam.run.mockClear();
  seam.uploadFile.mockClear();
  seam.go.mockClear();
  seam.deny.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  clearComposeIntent();
  act(() => setInterfaceLanguage('zh-CN'));
  localStorage.removeItem('bambook.device.locale');
});

function buildFixture(): MistState {
  const state = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: '财务' }, 'empty');
  state.orders = [
    { id: 'o-1', code: 'SO-RS-1', customerId: 'c-1', customer: 'Nordic', type: 'garment', qty: 10, amount: 1000, currency: 'USD', createdAt: '2026-11-10T04:00:00Z', due: '2026-11-10', progress: 60, state: '生产中', tone: 'neutral', governance: { status: 'approved' } },
  ];
  state.invoices = [
    { id: 'i-1', code: 'INV-RS-1', orderId: 'o-1', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 1000, open: 400, due: '2026-11-01' },
  ];
  return state;
}

describe('W118 ReportSchedules', () => {
  it('localizes reportSheet names, headers, and order status fields in en-US while keeping zh-CN unchanged', async () => {
    const state = buildFixture();
    setInterfaceLanguage('zh-CN');
    expect(reportSheet(state, 'sales', '2026-11-18')).toMatchObject({
      name: '客户销售额',
      headers: ['客户', '币种', '订单数', '订单金额', '已开票', '已收', '非现金冲减', '未收'],
    });
    expect(reportSheet(state, 'aging', '2026-11-18')).toMatchObject({
      name: '应收账龄',
      headers: ['客户', '币种', '未到期', '逾期 1–30 天', '31–60 天', '61–90 天', '90 天以上', '待核对账期', '未收合计'],
    });
    const zhOrders = reportSheet(state, 'orders', '2026-11-18');
    expect(zhOrders.name).toBe('订单进度');
    expect(zhOrders.headers).toEqual(['订单', '客户', '交期', '进度%', '交期状态', '逾期天数', '当前环节']);
    expect(zhOrders.rows[0][4]).toBe('已逾期');
    expect(zhOrders.rows[0][6]).toBe('生产中');
    expect(reportSheet(state, 'cash', '2026-11-18')).toMatchObject({
      name: '资金月报',
      headers: ['月份', '币种', '收款', '付款', '净流入', '结汇转入', '结汇转出', '退税到账', '汇兑损益', '费用'],
    });
    expect(reportSheet(state, 'margin', '2026-11-18')).toMatchObject({
      name: '订单毛利',
      headers: ['订单', '客户', '币种', '销售收入', '采购成本', '毛利', '毛利率%'],
    });

    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    const enSales = reportSheet(state, 'sales', '2026-11-18');
    expect(enSales.name).toBe('Customer sales');
    expect(enSales.headers).toHaveLength(8);
    expect(enSales.headers.slice(0, 6)).toEqual(['Customer', 'Currency', 'Number of orders', 'Order Amount', 'Invoiced', 'Received']);
    expect(enSales.headers[7]).toBe('Not Received');
    const enAging = reportSheet(state, 'aging', '2026-11-18');
    expect(enAging.name).toBe('Accounts Receivable Aging');
    expect(enAging.headers[0]).toBe('Customer');
    expect(enAging.headers).toContain('Terms to verify');
    expect(enAging.headers).toContain('Total Uncollected');
    const enOrders = reportSheet(state, 'orders', '2026-11-18');
    expect(enOrders.name).toBe('Order Progress');
    expect(enOrders.headers).toContain('Progress %');
    expect(enOrders.headers).toContain('Days overdue');
    expect(enOrders.rows[0][4]).toBe('Overdue');
    expect(enOrders.rows[0][6]).toBe('In production');
    const enCash = reportSheet(state, 'cash', '2026-11-18');
    expect(enCash.name).toBe('Monthly cash report');
    expect(enCash.headers).toHaveLength(10);
    expect(enCash.headers.slice(0, 5)).toEqual(['Month', 'Currency', 'Receipts', 'Payments', 'Net cash flow']);
    expect(enCash.headers.slice(7)).toEqual(['Tax refund received', 'Exchange Gain/Loss', 'Cost']);
    const enMargin = reportSheet(state, 'margin', '2026-11-18');
    expect(enMargin).toMatchObject({
      name: 'Order gross profit',
      headers: ['Orders', 'Customer', 'Currency', 'Sales revenue', 'Purchase cost', 'Gross profit', 'Margin %'],
    });
    for (const sheet of [enSales, enAging, enOrders, enCash, enMargin]) {
      expect(sheet.name).not.toMatch(/[\u4e00-\u9fff]/);
      for (const h of sheet.headers) expect(h).not.toMatch(/[\u4e00-\u9fff]/);
    }
    expect(enOrders.rows[0][4]).not.toMatch(/[\u4e00-\u9fff]/);
    expect(enOrders.rows[0][6]).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('localizes send() compose intent subject and body with zero CJK in en-US', async () => {
    const state = buildFixture();
    (state as any).reportSchedules = [
      { id: 'rs-due', ownerId: 'u-1', kind: 'sales', every: 'week', day: 1, to: 'ops@example.com', note: '', active: true, createdAt: '2026-11-01T00:00:00Z' },
    ];
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    await act(async () => {
      getByRole(host, 'button', { name: 'Generate & send' }).click();
    });
    await vi.waitFor(() => {
      expect(seam.go).toHaveBeenCalledWith('emails');
    }, { timeout: 5000 });
    expect(seam.uploadFile).toHaveBeenCalledOnce();
    const intent = takeComposeIntent('u-1:ws-rs:sess-rs');
    expect(intent).toBeTruthy();
    expect(intent!.subject).toBe('Customer sales · 2026-11-16');
    expect(intent!.body).toBe('Attached is the Customer sales as of 2026-11-18.\n');
    expect(intent!.subject).not.toMatch(/[\u4e00-\u9fff]/);
    expect(intent!.body).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('re-renders reactively on language switch via useInterfaceLanguage()', async () => {
    const state = buildFixture();
    (state as any).reportSchedules = [
      { id: 'rs-live', ownerId: 'u-1', kind: 'sales', every: 'week', day: 1, to: 'live@example.com', note: '', active: true, createdAt: '2026-11-01T00:00:00Z' },
    ];
    setInterfaceLanguage('zh-CN');
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('定时发送');
    expect(host.textContent).toContain('客户销售额');

    // Switch language without re-calling root.render
    await act(async () => {
      await ensureEnglishCatalogue();
      setInterfaceLanguage('en-US');
    });
    expect(host.textContent).toContain('Scheduled send');
    expect(host.textContent).toContain('Customer sales');
    expect(host.textContent).not.toContain('定时发送');

    await act(async () => {
      setInterfaceLanguage('zh-CN');
    });
    expect(host.textContent).toContain('定时发送');
    expect(host.textContent).toContain('客户销售额');
  });

  it('paginates active schedules at 20 rows per page', async () => {
    const state = buildFixture();
    (state as any).reportSchedules = Array.from({ length: 23 }, (_, i) => ({
      id: `rs-${i + 1}`,
      ownerId: 'u-1',
      kind: 'sales',
      every: 'week',
      day: 1,
      to: `r${String(i + 1).padStart(2, '0')}@example.com`,
      note: '',
      active: true,
      createdAt: '2026-11-01T00:00:00Z',
    }));
    setInterfaceLanguage('zh-CN');
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    const table = getByRole(host, 'table', { name: '报表订阅', exact: true });
    expect(getAllByRole(table, 'row').slice(1)).toHaveLength(20);
    expect(table.textContent).toContain('1 / 2');
    expect(table.textContent).toContain('r01@example.com');
    expect(table.textContent).not.toContain('r23@example.com');

    await act(async () => getByRole(table, 'button', { name: '下一页' }).click());
    expect(getAllByRole(table, 'row').slice(1)).toHaveLength(3);
    expect(table.textContent).toContain('2 / 2');
    expect(table.textContent).toContain('r23@example.com');
    expect(table.textContent).not.toContain('r01@example.com');

    await act(async () => getByRole(table, 'button', { name: '上一页' }).click());
    expect(getAllByRole(table, 'row').slice(1)).toHaveLength(20);
    expect(table.textContent).toContain('1 / 2');

    const renderWith = (nextState: MistState, nextCanAdmin: boolean) => act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={nextState} canAdmin={nextCanAdmin} asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    // From page 2/2, shrinking from 23 -> 20 rows clamps back to page 1 and hides Pagination
    await act(async () => getByRole(table, 'button', { name: '下一页' }).click());
    expect(table.textContent).toContain('2 / 2');
    const shrunk = buildFixture();
    (shrunk as any).reportSchedules = (state as any).reportSchedules.slice(0, 20);
    await renderWith(shrunk, true);
    expect(getAllByRole(table, 'row').slice(1)).toHaveLength(20);
    expect(queryByRole(table, 'button', { name: '下一页' })).toBeNull();
    expect(table.textContent).not.toContain('1 / 2');

    // Grow back to 23, navigate to page 2/2, then toggle canAdmin -> resets to page 1/2
    await renderWith(state, true);
    await act(async () => getByRole(table, 'button', { name: '下一页' }).click());
    expect(table.textContent).toContain('2 / 2');
    await renderWith(state, false);
    expect(getAllByRole(table, 'row').slice(1)).toHaveLength(20);
    expect(table.textContent).toContain('1 / 2');

    // Navigate to page 2/2 again, then switch workspace/tenant -> resets to page 1/2
    await act(async () => getByRole(table, 'button', { name: '下一页' }).click());
    expect(table.textContent).toContain('2 / 2');
    seam.workspace = { id: 'ws-rs-2', revision: 1 };
    await renderWith(state, false);
    expect(getAllByRole(table, 'row').slice(1)).toHaveLength(20);
    expect(table.textContent).toContain('1 / 2');
  });

  it('W148: locks expectedRevision on open for save and stop across background bumps, failure retry, 0 boundary, consumed/anti-regression, and scope switch', async () => {
    const state = buildFixture();
    (state as any).reportSchedules = [{ id: 'rs-1', ownerId: 'u-1', active: true, kind: 'sales', every: 'week', day: 1, to: 'a@example.com', note: '', lastPeriod: '', createdAt: '2026-11-01T00:00:00Z' }];
    const renderView = () => act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin={false} asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    seam.workspace = { id: 'ws-rs', revision: 5 };
    await renderView();
    // Open edit at rev 5, background bumps to 6, submit still sends 5
    await act(async () => getByRole(host, 'button', { name: '修改' }).click());
    seam.workspace = { id: 'ws-rs', revision: 6 };
    await renderView();
    let dialog = getByRole(document.body, 'dialog', { name: '修改报表订阅' });
    seam.run.mockRejectedValueOnce(new Error('临时故障'));
    await act(async () => getByRole(dialog, 'button', { name: '保存' }).click());
    expect(seam.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'report.schedule.save' }), { expectedRevision: 5 });
    // Failure retains dialog; retry sends same rev 5
    dialog = getByRole(document.body, 'dialog', { name: '修改报表订阅' });
    seam.run.mockResolvedValueOnce({ result: {} });
    await act(async () => getByRole(dialog, 'button', { name: '保存' }).click());
    expect(seam.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'report.schedule.save' }), { expectedRevision: 5 });

    // Consumed 5 -> prop still 5 omits expectedRevision
    seam.workspace = { id: 'ws-rs', revision: 5 };
    await renderView();
    await act(async () => getByRole(host, 'button', { name: '停用' }).click());
    dialog = getByRole(document.body, 'dialog', { name: /停用/ });
    seam.run.mockResolvedValueOnce({ revision: 9 });
    await act(async () => getByRole(dialog, 'button', { name: '停用' }).click());
    expect(seam.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'report.schedule.stop' }));
    expect(seam.run.mock.calls.at(-1)).toHaveLength(1);

    // Monotonic anti-regression: receipt 9 holds against prop 7
    seam.workspace = { id: 'ws-rs', revision: 7 };
    await renderView();
    await act(async () => getByRole(host, 'button', { name: '停用' }).click());
    dialog = getByRole(document.body, 'dialog', { name: /停用/ });
    seam.run.mockResolvedValueOnce({ result: {} });
    await act(async () => getByRole(dialog, 'button', { name: '停用' }).click());
    expect(seam.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'report.schedule.stop' }), { expectedRevision: 9 });

    // Scope switch closes dialog and resets revision state; 0 boundary & undefined legacy mock
    await act(async () => getByRole(host, 'button', { name: '修改' }).click());
    expect(getByRole(document.body, 'dialog', { name: '修改报表订阅' })).toBeTruthy();
    seam.workspace = { id: 'ws-rs-2', revision: 0 };
    await renderView();
    expect(queryByRole(document.body, 'dialog', { name: '修改报表订阅' })).toBeNull();
    await act(async () => getByRole(host, 'button', { name: '修改' }).click());
    dialog = getByRole(document.body, 'dialog', { name: '修改报表订阅' });
    seam.run.mockResolvedValueOnce({ result: {} });
    await act(async () => getByRole(dialog, 'button', { name: '保存' }).click());
    expect(seam.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'report.schedule.save' }), { expectedRevision: 0 });

    seam.workspace = { id: 'ws-rs-3' };
    await renderView();
    await act(async () => getByRole(host, 'button', { name: '修改' }).click());
    dialog = getByRole(document.body, 'dialog', { name: '修改报表订阅' });
    seam.run.mockResolvedValueOnce({ result: {} });
    await act(async () => getByRole(dialog, 'button', { name: '保存' }).click());
    expect(seam.run.mock.calls.at(-1)).toHaveLength(1);
  });

  it('W163: caps monthly schedule day input at max=28 (matching server 1–28 rule) and widens action column to 260px', async () => {
    const state = buildFixture();
    (state as any).reportSchedules = [
      { id: 'rs-m1', ownerId: 'u-1', kind: 'sales', every: 'month', day: 15, to: 'ops@example.com', note: '', active: true, createdAt: '2026-11-01T00:00:00Z' },
    ];
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    const table = getByRole(host, 'table', { name: '报表订阅' });
    expect(table.style.getPropertyValue('--mist-cols')).toContain('260px');

    await act(async () => getByRole(host, 'button', { name: '修改' }).click());
    const dialog = getByRole(document.body, 'dialog', { name: '修改报表订阅' });
    const monthDayInput = dialog.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(monthDayInput.min).toBe('1');
    expect(monthDayInput.max).toBe('28');

    for (const bad of ['29', '31', '1.5']) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(monthDayInput, bad);
        monthDayInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => getByRole(dialog, 'button', { name: '保存' }).click());
      expect(seam.run).not.toHaveBeenCalled();
      expect(dialog.textContent).toContain('每月日期须为 1–28 号');
    }

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(monthDayInput, '28');
      monthDayInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => getByRole(dialog, 'button', { name: '保存' }).click());
    expect(seam.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'report.schedule.save', payload: expect.objectContaining({ every: 'month', day: 28 }) }),
      { expectedRevision: 1 },
    );
  });

  it('W5-C: guards REPORT_SCHEDULE_KINDS against prototype keys, falls back out-of-bounds weekday, and wraps row actions', async () => {
    const state = buildFixture();
    (state as any).reportSchedules = [
      { id: 'rs-proto', ownerId: 'u-1', kind: 'toString', every: 'week', day: 9, to: 'ops@example.com', note: '', active: true, createdAt: '2026-11-01T00:00:00Z' },
    ];
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    const table = getByRole(host, 'table', { name: '报表订阅' });
    expect(table.textContent).toContain('toString');
    expect(table.textContent).not.toContain('function toString');
    expect(table.textContent).toContain('每周第 9 天');
    const actionWrap = [...table.querySelectorAll<HTMLElement>('.mist-row')].find(el => el.textContent?.includes('修改'));
    expect(actionWrap?.style.flexWrap).toBe('wrap');
    await act(async () => getByRole(table, 'button', { name: '停用' }).click());
    const stopDlg = getByRole(document.body, 'dialog');
    expect(stopDlg.textContent).toContain('停用 toString');
    expect(stopDlg.textContent).not.toContain('function toString');
  });
});
