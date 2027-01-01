// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { FinanceLedgers, supplierStatementFilename } from './FinanceLedgers';

const bridge = vi.hoisted(() => ({
  state: null as MistState | null,
  xlsx: vi.fn(),
  allowVouchers: true,
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => ({ state: bridge.state }),
}));
vi.mock('../runtime/auth', () => ({
  useMistSession: () => ({ hasPermission: () => bridge.allowVouchers }),
}));
vi.mock('./modules/ModuleWorkbench', () => ({
  downloadModuleXlsx: (...args: unknown[]) => bridge.xlsx(...args),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  bridge.allowVouchers = true;
  bridge.xlsx.mockReset();
  const state = createMistState({ actorName: '财务', now: '2026-10-13T00:00:00.000Z', id: () => 'id-1' }, 'empty');
  state.payables = {
    ...(state.payables || {}),
    bills: [
      {
        id: 'bill-1',
        code: 'AP-001',
        supplierId: 'sup-as',
        supplier: 'Nordic Wool A/S',
        invoiceNo: 'INV-001',
        invoiceDate: '2026-06-10',
        due: '2026-07-10',
        currency: 'USD',
        amount: 1200,
        taxAmount: 0,
        lines: [],
        fileIds: [],
        note: '',
        createdAt: '2026-06-10T00:00:00.000Z',
        actor: '财务',
      } as any,
      {
        id: 'bill-2',
        code: 'AP-002',
        supplierId: 'sup-empty',
        supplier: '',
        invoiceNo: 'INV-002',
        invoiceDate: '2026-06-12',
        due: '2026-07-12',
        currency: 'EUR',
        amount: 500,
        taxAmount: 0,
        lines: [],
        fileIds: [],
        note: '',
        createdAt: '2026-06-12T00:00:00.000Z',
        actor: '财务',
      } as any,
    ],
    payments: [],
    settlements: [],
    requests: [],
    plans: [],
    deductions: [],
  } as any;
  bridge.state = state;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function renderLedgers() {
  act(() => {
    root.render(
      <MistRoot>
        <Nav.Provider
          value={{
            route: { view: 'payment-vouchers', section: 'accounts' },
            go: vi.fn(),
            theme: 'light',
            toggleTheme: vi.fn(),
            openPalette: vi.fn(),
            openAI: vi.fn(),
          }}
        >
          <FinanceLedgers />
        </Nav.Provider>
      </MistRoot>,
    );
  });
}

describe('supplierStatementFilename', () => {
  it('sanitizes illegal characters in supplier names and appends business date', () => {
    const name = supplierStatementFilename('Nordic A/S:Mill*1?"<>|\\', 'USD', '2026-01-01', '2026-12-12', '2026-12-12');
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
    expect(name).toBe('供应商对账单-Nordic A_S_Mill_1_-USD-2026-01-01_2026-12-12-2026-12-12.xlsx');
  });

  it('never produces -undefined- when supplier name is missing or punctuation-only', () => {
    const missing = supplierStatementFilename(undefined, 'USD', '2026-01-01', '2026-12-12', '2026-12-12');
    expect(missing).not.toContain('undefined');
    expect(missing).toBe('供应商对账单-供应商-USD-2026-01-01_2026-12-12-2026-12-12.xlsx');

    const slashesOnly = supplierStatementFilename('///', 'EUR', '2026-01-01', '2026-12-12', '2026-12-12');
    expect(slashesOnly).not.toContain('undefined');
    expect(slashesOnly).toBe('供应商对账单-供应商-EUR-2026-01-01_2026-12-12-2026-12-12.xlsx');
  });
});

describe('FinanceLedgers export filenames', () => {
  it('exports supplier statement with sanitized supplier name and business date', () => {
    renderLedgers();
    act(() => {
      getByRole(host, 'tab', { name: '供应商对账单' }).click();
    });
    const supplierSelect = getByLabelText(host, '对账供应商') as HTMLSelectElement;
    act(() => {
      supplierSelect.value = 'sup-as';
      supplierSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    act(() => {
      getByRole(host, 'button', { name: '导出 Excel' }).click();
    });
    expect(bridge.xlsx).toHaveBeenCalledTimes(1);
    const filename = bridge.xlsx.mock.calls[0][0] as string;
    expect(filename).toContain('Nordic Wool A_S');
    expect(filename).not.toContain('/');
    expect(filename).not.toContain('undefined');
    expect(filename).toMatch(/^供应商对账单-Nordic Wool A_S-USD-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.xlsx$/);
  });

  it('falls back cleanly when a supplier record has an empty name', () => {
    renderLedgers();
    act(() => {
      getByRole(host, 'tab', { name: '供应商对账单' }).click();
    });
    const supplierSelect = getByLabelText(host, '对账供应商') as HTMLSelectElement;
    act(() => {
      supplierSelect.value = 'sup-empty';
      supplierSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    act(() => {
      getByRole(host, 'button', { name: '导出 Excel' }).click();
    });
    expect(bridge.xlsx).toHaveBeenCalledTimes(1);
    const filename = bridge.xlsx.mock.calls[0][0] as string;
    expect(filename).not.toContain('undefined');
    expect(filename).toMatch(/^供应商对账单-供应商-EUR-/);
  });

  it('W67-Fix-C: includes payment-only suppliers in statement filter and renders no-permission empty state without permission code', () => {
    bridge.state!.payables!.payments.push({
      id: 'pay-only', code: 'SP-1', supplierId: 'sup-pay-only', supplier: '仅付款供应商', currency: 'USD',
      date: '2026-06-15', amount: 300, reference: 'REF-1', actor: '财务', createdAt: '2026-06-15T00:00:00.000Z', fileIds: [],
    } as any);
    renderLedgers();
    act(() => {
      getByRole(host, 'tab', { name: '供应商对账单' }).click();
    });
    const supplierSelect = getByLabelText(host, '对账供应商') as HTMLSelectElement;
    expect(Array.from(supplierSelect.options).some(o => o.value === 'sup-pay-only' && o.textContent === '仅付款供应商')).toBe(true);

    bridge.allowVouchers = false;
    renderLedgers();
    expect(host.textContent).toContain('当前账号无权查看应付与账务');
    expect(host.textContent).not.toContain('vouchers:read');
  });
});

describe('W105 FinanceLedgers pagination', () => {
  it('paginates supplier statement and voucher preview at 20 rows, resets on filter change, and clamps 22->20->21 to 1/2', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-15T12:00:00Z'));
    try {
    const makeBill = (i: number, supplierId: string, supplier: string, date: string) => ({
      id: `b-${supplierId}-${i}`,
      code: `AP-${supplierId}-${String(i).padStart(3, '0')}`,
      supplierId,
      supplier,
      invoiceNo: `INV-${supplierId}-${i}`,
      invoiceDate: date,
      due: date,
      currency: 'USD',
      amount: 100,
      taxAmount: 0,
      lines: [],
      fileIds: [],
      note: '',
      createdAt: `${date}T00:00:00.000Z`,
      actor: '财务',
    } as any);
    const yr = 2026;
    const billsA = Array.from({ length: 42 }, (_, i) => makeBill(i + 1, 'sup-a', '供应商甲', i < 22 ? `${yr}-06-15` : `${yr}-05-15`));
    const billsB = Array.from({ length: 22 }, (_, i) => makeBill(i + 1, 'sup-b', '供应商乙', `${yr}-06-15`));
    const baseState = bridge.state!;
    bridge.state = { ...baseState, payables: { ...baseState.payables!, bills: [...billsA, ...billsB] } };

    renderLedgers();
    act(() => { getByRole(host, 'tab', { name: '供应商对账单' }).click(); });
    const supplierSelect = getByLabelText(host, '对账供应商') as HTMLSelectElement;
    act(() => {
      supplierSelect.value = 'sup-a';
      supplierSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const stmtTable = () => getByRole(host, 'table', { name: '供应商对账 USD' });
    expect(getAllByRole(stmtTable(), 'row').slice(1)).toHaveLength(20);
    expect(stmtTable().textContent).toContain('1 / 3');

    // Go to 3/3 (2 rows)
    act(() => { getByRole(stmtTable(), 'button', { name: '下一页' }).click(); });
    act(() => { getByRole(stmtTable(), 'button', { name: '下一页' }).click(); });
    expect(getAllByRole(stmtTable(), 'row').slice(1)).toHaveLength(2);
    expect(stmtTable().textContent).toContain('3 / 3');

    // Change date filter from -> ${yr}-06-01 (42 -> 22): must reset to 1/2
    const fromInput = getByLabelText(host, '对账起始日') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(fromInput, `${yr}-06-01`);
      fromInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(getAllByRole(stmtTable(), 'row').slice(1)).toHaveLength(20);
    expect(stmtTable().textContent).toContain('1 / 2');

    // Without changing filter: go to 2/2, shrink 22 -> 20 (clamps to 1), grow back to 21 (stays on 1/2)
    act(() => { getByRole(stmtTable(), 'button', { name: '下一页' }).click(); });
    expect(stmtTable().textContent).toContain('2 / 2');
    bridge.state = { ...baseState, payables: { ...baseState.payables!, bills: [...billsA.slice(0, 20), ...billsB] } };
    renderLedgers();
    expect(queryByRole(stmtTable(), 'button', { name: '下一页' })).toBeNull();
    bridge.state = { ...baseState, payables: { ...baseState.payables!, bills: [...billsA.slice(0, 21), ...billsB] } };
    renderLedgers();
    expect(getAllByRole(stmtTable(), 'row').slice(1)).toHaveLength(20);
    expect(stmtTable().textContent).toContain('1 / 2');

    // Voucher preview tab: 21 bills (sup-a in ${yr}-06) + 22 bills (sup-b in ${yr}-06) = 43 bills * 2 lines = 86 rows -> 5 pages (20*4 + 6)
    act(() => { getByRole(host, 'tab', { name: '凭证导出' }).click(); });
    const monthInput = getByLabelText(host, '凭证月份') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(monthInput, `${yr}-06`);
      monthInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const voucherTable = () => getByRole(host, 'table', { name: '凭证分录预览' });
    expect(getAllByRole(voucherTable(), 'row').slice(1)).toHaveLength(20);
    expect(voucherTable().textContent).toContain('1 / 5');
    // Go to page 5/5 (6 rows remaining)
    for (let k = 0; k < 4; k++) act(() => { getByRole(voucherTable(), 'button', { name: '下一页' }).click(); });
    expect(getAllByRole(voucherTable(), 'row').slice(1)).toHaveLength(6);
    expect(voucherTable().textContent).toContain('5 / 5');
    // Switch month to ${yr}-07 (0 rows) then back to ${yr}-06 (86 rows -> resets to 1/5)
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(monthInput, `${yr}-07`);
      monthInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(queryByRole(host, 'table', { name: '凭证分录预览' })).toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(monthInput, `${yr}-06`);
      monthInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(getAllByRole(voucherTable(), 'row').slice(1)).toHaveLength(20);
    expect(voucherTable().textContent).toContain('1 / 5');
    // Summary still reflects full voucher line count (86)
    expect(host.querySelector('[data-voucher-summary]')?.textContent).toContain('共 86 条分录');
    // Export Excel still exports all 86 rows (not just 20 on page 1)
    act(() => { getByRole(host, 'button', { name: '导出凭证 Excel' }).click(); });
    expect(bridge.xlsx).toHaveBeenCalledTimes(1);
    expect(bridge.xlsx.mock.calls[0][1][0].rows).toHaveLength(86);
    } finally {
      vi.useRealTimers();
    }
  });

  it('W107: paginates payables aging tab at 20 rows and clamps 22->20->21 to 1/2', () => {
    const makeAgingBill = (i: number) => ({
      id: `aging-b-${i}`,
      code: `AP-AG-${String(i).padStart(3, '0')}`,
      supplierId: `sup-ag-${String(i).padStart(3, '0')}`,
      supplier: `账龄供应商-${String(i).padStart(3, '0')}`,
      invoiceNo: `INV-AG-${i}`,
      invoiceDate: '2026-06-01',
      due: '2026-07-01',
      currency: 'USD',
      amount: 100 + i,
      taxAmount: 0,
      state: 'open',
      lines: [],
      fileIds: [],
      note: '',
      createdAt: '2026-06-01T00:00:00.000Z',
      actor: '财务',
    } as any);
    const bills42 = Array.from({ length: 42 }, (_, i) => makeAgingBill(i + 1));
    const baseState = bridge.state!;
    bridge.state = { ...baseState, payables: { ...baseState.payables!, bills: bills42, payments: [], settlements: [], deductions: [] } };

    renderLedgers();
    act(() => { getByRole(host, 'tab', { name: '应付账龄' }).click(); });
    const agingTable = () => getByRole(host, 'table', { name: '应付账龄' });
    expect(getAllByRole(agingTable(), 'row').slice(1)).toHaveLength(20);
    expect(agingTable().textContent).toContain('1 / 3');

    // Go to 3/3 (2 rows)
    act(() => { getByRole(agingTable(), 'button', { name: '下一页' }).click(); });
    act(() => { getByRole(agingTable(), 'button', { name: '下一页' }).click(); });
    expect(getAllByRole(agingTable(), 'row').slice(1)).toHaveLength(2);
    expect(agingTable().textContent).toContain('3 / 3');

    // Shrink 42 -> 22: clamps to 2/2 (2 rows)
    bridge.state = { ...baseState, payables: { ...baseState.payables!, bills: bills42.slice(0, 22), payments: [], settlements: [], deductions: [] } };
    renderLedgers();
    expect(getAllByRole(agingTable(), 'row').slice(1)).toHaveLength(2);
    expect(agingTable().textContent).toContain('2 / 2');

    // Shrink 22 -> 20: clamps to 1 and hides pagination
    bridge.state = { ...baseState, payables: { ...baseState.payables!, bills: bills42.slice(0, 20), payments: [], settlements: [], deductions: [] } };
    renderLedgers();
    expect(getAllByRole(agingTable(), 'row').slice(1)).toHaveLength(20);
    expect(queryByRole(agingTable(), 'button', { name: '下一页' })).toBeNull();

    // Grow back 20 -> 21: stays on 1/2 (20 rows)
    bridge.state = { ...baseState, payables: { ...baseState.payables!, bills: bills42.slice(0, 21), payments: [], settlements: [], deductions: [] } };
    renderLedgers();
    expect(getAllByRole(agingTable(), 'row').slice(1)).toHaveLength(20);
    expect(agingTable().textContent).toContain('1 / 2');
    act(() => { getByRole(agingTable(), 'button', { name: '下一页' }).click(); });
    expect(getAllByRole(agingTable(), 'row').slice(1)).toHaveLength(1);
    expect(agingTable().textContent).toContain('2 / 2');
  });
});
