// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole } from '@testing-library/dom';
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
