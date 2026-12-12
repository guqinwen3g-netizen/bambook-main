// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import { View } from '../../../../types';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { Nav } from '../nav';
import { ManualPage } from './ManualPage';

const sessionMock = vi.hoisted(() => ({
  user: { id: 'u1', displayName: '林青', isDepartmentHead: false },
  hasRole: (..._roles: string[]) => false,
  hasPermission: (scope: string) =>
    ['ai:chat', 'orders:write', 'pricing:write', 'procurement:write', 'production:write', 'products:write', 'crm:write', 'finance:read', 'vouchers:read', 'invoices:read'].includes(scope),
  canAccessView: (view: View) =>
    [View.Orders, View.Procurement, View.ProductionBoard, View.Shipments, View.Pricing, View.CRM, View.PaymentVouchers].includes(view),
}));

vi.mock('../runtime/auth', () => ({ useMistSession: () => sessionMock }));
vi.mock('../../../../services/authService', () => ({ getAuthApiBase: () => 'https://bambook.sylway.cloud' }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let go: ReturnType<typeof vi.fn>;
let openAI: ReturnType<typeof vi.fn>;

function render() {
  act(() => {
    root.render(
      <Nav.Provider
        value={{
          route: { view: 'manual' },
          go,
          theme: 'light',
          toggleTheme: vi.fn(),
          openPalette: vi.fn(),
          openAI,
        }}
      >
        <ManualPage />
      </Nav.Provider>,
    );
  });
}

beforeEach(() => {
  setInterfaceLanguage('zh-CN');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  go = vi.fn();
  openAI = vi.fn();
  sessionMock.user = { id: 'u1', displayName: '林青', isDepartmentHead: false };
  sessionMock.hasRole = () => false;
  sessionMock.hasPermission = (scope: string) =>
    ['ai:chat', 'orders:write', 'pricing:write', 'procurement:write', 'production:write', 'products:write', 'crm:write', 'finance:read', 'vouchers:read', 'invoices:read'].includes(scope);
  sessionMock.canAccessView = (view: View) =>
    [View.Orders, View.Procurement, View.ProductionBoard, View.Shipments, View.Pricing, View.CRM, View.PaymentVouchers].includes(view);
});

afterEach(() => {
  setInterfaceLanguage('zh-CN');
  act(() => root.unmount());
  host.remove();
});

describe('ManualPage', () => {
  it('renders a two-column reader that switches chapters in place without navigating away until explicit practice CTA is clicked', async () => {
    render();

    // No top fulfillment-chain navigation strip; prominent link to interactive full manual exists
    expect(host.querySelector('[data-manual-chain]')).toBeNull();
    const externalLink = host.querySelector<HTMLAnchorElement>('a[target="_blank"]');
    expect(externalLink?.textContent).toContain('在新窗口打开交互式完整手册');

    // Read-only finance access does not expose Finance or Company Admin chapters
    expect(host.querySelector('[data-manual-group="sales"]')).not.toBeNull();
    expect(host.querySelector('[data-manual-group="finance"]')).toBeNull();
    expect(host.querySelector('[data-manual-group="admin"]')).toBeNull();
    expect(host.querySelector('[data-manual-group="qc"]')).toBeNull();

    // Clicking a chapter in the left TOC switches the right reading pane and NEVER calls go()
    const planChapterBtn = host.querySelector<HTMLButtonElement>('[data-manual-chapter="sales-shipping-plan"]')!;
    await act(async () => {
      planChapterBtn.click();
    });
    expect(go).not.toHaveBeenCalled();

    const article = host.querySelector('[data-manual-article]')!;
    expect(article.textContent).toContain('出运计划排船与分批出运');
    expect(article.textContent).toContain('详细分步操作');
    expect(article.textContent).toContain('在待发余量池筛选并勾选条目');
    expect(article.textContent).toContain('交接对象与关键门禁');
    expect(article.textContent).toContain('异常与恢复');
    expect(article.textContent).not.toMatch(/orders:write|pricing:admin|vouchers:write|hr:write/);

    // Only clicking the explicit bottom practice CTA navigates with exact module params
    await act(async () => {
      getByRole(host, 'button', { name: '前往「出运计划」实操' }).click();
    });
    expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans' });

    // Bottom Ask Xiaozhu triggers chapter-specific prompt
    await act(async () => {
      getByRole(host, 'button', { name: '问小竹' }).click();
    });
    expect(openAI).toHaveBeenCalledWith('请简述如何从待发余量池编排出运计划并转正式出运。');
  });

  it('hides company-admin HR chapters for finance staff who only have hr:read', () => {
    sessionMock.hasPermission = (scope: string) =>
      ['vouchers:write', 'invoices:reconcile', 'invoices:write', 'fx:lock', 'hr:read', 'orders:read'].includes(scope);
    sessionMock.canAccessView = (view: View) =>
      [View.PaymentVouchers, View.HR, View.Orders, View.Reports].includes(view);
    render();

    expect(host.querySelector('[data-manual-group="finance"]')).not.toBeNull();
    expect(host.querySelector('[data-manual-group="admin"]')).toBeNull();
    expect(host.querySelector('[data-manual-group="sales"]')).toBeNull();
    expect(host.querySelector('[data-manual-article]')!.textContent).toContain('收款登记、流水导入与核销');
  });

  it('defaults to QC chapter for QC specialists and hides AI button when ai:chat is absent', () => {
    sessionMock.hasPermission = (scope: string) => scope === 'qc:write';
    sessionMock.canAccessView = (view: View) => [View.QcWorkbench, View.Samples].includes(view);
    render();

    const activeBtn = host.querySelector<HTMLButtonElement>('[data-manual-chapter="qc-workbench"]');
    expect(activeBtn?.getAttribute('aria-current')).toBe('page');
    expect(host.querySelector('[data-manual-article]')!.textContent).toContain('样品评审、AQL 尾检与四分制验布');
    expect(queryByRole(host, 'button', { name: '问小竹' })).toBeNull();
  });

  it('filters chapters across titles and step details via keyword search and resets cleanly', async () => {
    sessionMock.canAccessView = () => true;
    sessionMock.hasPermission = () => true;
    render();

    const search = host.querySelector<HTMLInputElement>('input')!;
    await act(async () => {
      fireEvent.change(search, { target: { value: '退税' } });
    });

    expect(host.querySelector('[data-manual-chapter="logistics-customs"]')).not.toBeNull();
    expect(host.querySelector('[data-manual-chapter="sales-order-entry"]')).toBeNull();

    await act(async () => {
      getByRole(host, 'button', { name: '清除' }).click();
    });
    expect(host.querySelector('[data-manual-chapter="sales-order-entry"]')).not.toBeNull();
  });

  it('renders full English chapter titles and step bodies in en-US locale without Chinese leaks', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    render();

    const article = host.querySelector('[data-manual-article]')!;
    expect(article.textContent).toContain('Export & Domestic Order Entry and Batch Import');
    expect(article.textContent).toContain('Start a single order or batch Excel import');
    expect(article.textContent).not.toContain('手工建单或 Excel 批量导入');
  });
});
