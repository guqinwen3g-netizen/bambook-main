// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import { View } from '../../../../types';
import { Nav } from '../nav';
import { ManualPage } from './ManualPage';

const sessionMock = vi.hoisted(() => ({
  user: { id: 'u1', displayName: '林青', isDepartmentHead: false },
  hasRole: (..._roles: string[]) => false,
  hasPermission: (scope: string) => scope === 'ai:chat' || scope === 'orders:write',
  canAccessView: (view: View) =>
    [View.Orders, View.Procurement, View.ProductionBoard, View.Shipments, View.Pricing, View.CRM].includes(view),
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
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  go = vi.fn();
  openAI = vi.fn();
  sessionMock.user = { id: 'u1', displayName: '林青', isDepartmentHead: false };
  sessionMock.hasRole = () => false;
  sessionMock.hasPermission = (scope: string) => scope === 'ai:chat' || scope === 'orders:write';
  sessionMock.canAccessView = (view: View) =>
    [View.Orders, View.Procurement, View.ProductionBoard, View.Shipments, View.Pricing, View.CRM].includes(view);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('ManualPage', () => {
  it('filters role tabs, workflow chain, and task cards strictly by module permissions and navigates with exact context', async () => {
    render();

    // Sales role tab is visible and active; finance/admin/qc/manager tabs are hidden without permissions
    expect(getByRole(host, 'tab', { name: /业务跟单/ })).toBeTruthy();
    expect(queryByRole(host, 'tab', { name: /财务会计/ })).toBeNull();
    expect(queryByRole(host, 'tab', { name: /公司管理/ })).toBeNull();
    expect(queryByRole(host, 'tab', { name: /主管审批/ })).toBeNull();
    expect(queryByRole(host, 'tab', { name: /QC 质检/ })).toBeNull();

    // Workflow chain omits inaccessible modules like Customs & Finance
    const chain = host.querySelector('[data-manual-chain]')!;
    expect(chain.textContent).toContain('订单与审批');
    expect(chain.textContent).toContain('出运计划');
    expect(chain.textContent).not.toContain('报关与退税');
    expect(chain.textContent).not.toContain('收款与应付');

    // Direct jump from Shipping Plan role card carries section:'plans'
    await act(async () => {
      getByRole(host, 'button', { name: '进入出运计划' }).click();
    });
    expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans' });

    // Clicking Ask Xiaozhu triggers contextual prompt
    await act(async () => {
      getByRole(host, 'button', { name: '问小竹寻路' }).click();
    });
    expect(openAI).toHaveBeenCalledWith('我是新入职员工，请按我当前的岗位权限，告诉我第一步应该做什么。');
  });

  it('defaults to QC role for QC specialists and hides AI buttons when ai:chat is absent', () => {
    sessionMock.hasPermission = (scope: string) => scope === 'qc:write';
    sessionMock.canAccessView = (view: View) => [View.QcWorkbench, View.Samples].includes(view);
    render();

    expect(getByRole(host, 'tab', { name: /QC 质检/ }).getAttribute('aria-selected')).toBe('true');
    expect(queryByRole(host, 'button', { name: '打开 QC 工作台' })).toBeTruthy();
    expect(queryByRole(host, 'button', { name: '打开订单管理' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '问小竹寻路' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '问小竹' })).toBeNull();
  });

  it('filters accessible cards across roles via keyword search and resets cleanly', async () => {
    sessionMock.canAccessView = () => true;
    sessionMock.hasPermission = () => true;
    render();

    const search = host.querySelector<HTMLInputElement>('input')!;
    await act(async () => {
      fireEvent.change(search, { target: { value: '退税' } });
    });

    expect(host.querySelector('[data-manual-card="logistics-customs"]')).not.toBeNull();
    expect(host.querySelector('[data-manual-card="sales-order-entry"]')).toBeNull();

    await act(async () => {
      getByRole(host, 'button', { name: '清除筛选' }).click();
    });
    expect(host.querySelector('[data-manual-card="sales-order-entry"]')).not.toBeNull();
  });
});
