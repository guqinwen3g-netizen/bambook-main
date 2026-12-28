// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot } from '../../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { View } from '../../../../../types';
import { Nav } from '../../nav';
import { DashboardPage } from './DashboardPage';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  session: null as any,
  teamRun: null as ((c: any, options?: { expectedRevision?: number }) => Promise<unknown>) | null,
}));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../../runtime/auth', () => ({
  useMistSession: () => bridge.session,
  useOptionalMistSession: () => bridge.session,
}));
vi.mock('./TeamBoard', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./TeamBoard')>();
  return {
    ...mod,
    TeamBoard: (props: any) => {
      bridge.teamRun = props.run;
      return <mod.TeamBoard {...props} />;
    },
  };
});

describe('DashboardPage overview ACL and hidden section gating', () => {
  let host: HTMLDivElement | undefined;
  let root: Root | undefined;
  let state: MistState;
  const go = vi.fn();

  const makeSession = (permissions: string[], views?: Set<string>) => {
    const permSet = new Set(permissions);
    const hasPermission = (scope: string) => permSet.has('*') || permSet.has(scope);
    const canAccessView = (view: View) => {
      if (views) return views.has(view);
      if (permSet.has('*')) return true;
      const map: Partial<Record<View, string>> = {
        [View.Orders]: 'orders:read',
        [View.Reports]: 'reports:read',
        [View.Risks]: 'risk:read',
        [View.Claims]: 'aftersales:read',
        [View.Procurement]: 'procurement:read',
        [View.Shipments]: 'shipments:read',
        [View.Inventory]: 'inventory:read',
        [View.QcWorkbench]: 'qc:read',
      };
      const required = map[view];
      return required ? hasPermission(required) : true;
    };
    return {
      status: 'authenticated',
      sessionKey: 'dashboard-acl-test',
      user: { id: 'user-1', displayName: '测试成员' },
      hasPermission,
      hasRole: () => false,
      canAccessView,
    };
  };

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    go.mockReset();
    let n = 0;
    const ctx: MistContext = { id: () => `dash-${++n}`, actorName: '测试', now: '2026-10-14T02:00:00.000Z' };
    state = createMistState(ctx, 'demo');
    bridge.workspace = {
      state,
      workspace: { id: 'ws-1', access: { role: 'owner', canManageCompany: true, hidden: [] } },
      run: vi.fn(),
      isCurrent: () => true,
      error: '',
      refresh: vi.fn(),
      loading: false,
      saving: false,
      pending: null,
    };
    bridge.session = makeSession(['*']);
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    host?.remove();
    host = undefined;
  });

  async function mount() {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MistRoot>
          <Nav.Provider value={{ route: { view: 'dashboard' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <DashboardPage />
          </Nav.Provider>
        </MistRoot>,
      );
    });
  }

  it('retains all 8 KPI cards and both detail tables for full-permission roles', async () => {
    await mount();
    const text = host!.textContent || '';
    for (const label of [
      '履行中订单',
      '逾期未完成订单',
      '逾期未收发票',
      '待处理风险',
      '进行中客诉',
      '在手采购',
      '待出运',
      '可用库存批次',
      '订单履行',
      '应收账龄',
      '查看明细',
    ]) {
      expect(text).toContain(label);
    }

    const ordersCard = host!.querySelector('[data-ai-guide="dashboard.orders"] button') as HTMLButtonElement | null;
    expect(ordersCard).toBeTruthy();
    await act(async () => { ordersCard!.click(); });
    expect(go).toHaveBeenCalledWith('orders');
  });

  it('hides unauthorized KPI cards and tables for dashboard:read + qc:read role without dead links', async () => {
    bridge.workspace.workspace = {
      id: 'ws-1',
      access: {
        role: 'member',
        canManageCompany: false,
        hidden: [
          { key: 'orders', label: '订单' },
          { key: 'receivables', label: '应收票据' },
          { key: 'risks', label: '风险台账' },
          { key: 'claims', label: '售后案件与贷项' },
          { key: 'procurement', label: '采购合同与收货' },
          { key: 'shipments', label: '出运与装箱' },
          { key: 'inventory', label: '库存' },
        ],
      },
    };
    bridge.session = makeSession(['dashboard:read', 'qc:read']);

    await mount();
    const text = host!.textContent || '';
    for (const forbidden of [
      '履行中订单',
      '逾期未完成订单',
      '逾期未收发票',
      '待处理风险',
      '进行中客诉',
      '在手采购',
      '待出运',
      '可用库存批次',
      '订单履行',
      '应收账龄',
      '查看明细',
    ]) {
      expect(text).not.toContain(forbidden);
    }
    expect(text).toContain('当前范围没有记录');
    expect(host!.querySelector('.mist-stats')).toBeNull();
  });

  it('shows only authorized modules and suppresses dead report navigation when reports:read is absent', async () => {
    bridge.workspace.workspace = {
      id: 'ws-1',
      access: { role: 'member', canManageCompany: false, hidden: [] },
    };
    bridge.session = makeSession(['dashboard:read', 'orders:read', 'shipments:read']);

    await mount();
    const text = host!.textContent || '';
    expect(text).toContain('履行中订单');
    expect(text).toContain('逾期未完成订单');
    expect(text).toContain('待出运');
    expect(text).toContain('订单履行');

    expect(text).not.toContain('逾期未收发票');
    expect(text).not.toContain('待处理风险');
    expect(text).not.toContain('进行中客诉');
    expect(text).not.toContain('在手采购');
    expect(text).not.toContain('可用库存批次');
    expect(text).not.toContain('应收账龄');

    // Overdue orders card must not render an interactive button or trigger a dead link when reports:read is missing
    const overdueOrderCard = host!.querySelector('[data-ai-guide="dashboard.overdue-orders"] .mist-stat') as HTMLElement | null;
    expect(overdueOrderCard).toBeTruthy();
    expect(host!.querySelector('[data-ai-guide="dashboard.overdue-orders"] button')).toBeNull();
    await act(async () => { overdueOrderCard!.click(); });
    expect(go).not.toHaveBeenCalled();

    // Orders card remains clickable
    const ordersBtn = host!.querySelector('[data-ai-guide="dashboard.orders"] button') as HTMLButtonElement | null;
    expect(ordersBtn).toBeTruthy();
    await act(async () => { ordersBtn!.click(); });
    expect(go).toHaveBeenCalledWith('orders');
  });

  it('respects workspace.access.hidden even if session permissions are present', async () => {
    bridge.workspace.workspace = {
      id: 'ws-1',
      access: {
        role: 'member',
        canManageCompany: false,
        hidden: [
          { key: 'receivables', label: '应收票据' },
          { key: 'risks', label: '风险台账' },
          { key: 'inventory', label: '库存' },
        ],
      },
    };
    bridge.session = makeSession(['*']);

    await mount();
    const text = host!.textContent || '';
    expect(text).toContain('履行中订单');
    expect(text).toContain('订单履行');
    expect(text).not.toContain('逾期未收发票');
    expect(text).not.toContain('待处理风险');
    expect(text).not.toContain('可用库存批次');
    expect(text).not.toContain('应收账龄');
  });

  it('W149: forwards valid expectedRevision (including 0) from TeamBoard run, omits invalid/missing revisions, and respects isCurrent()', async () => {
    bridge.teamRun = null;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MistRoot>
          <Nav.Provider value={{ route: { view: 'dashboard', section: 'team' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <DashboardPage />
          </Nav.Provider>
        </MistRoot>,
      );
    });
    expect(bridge.teamRun).toBeTypeOf('function');
    const cmd = { type: 'team.weekly.archive', payload: { weekStart: '2026-10-05' } };

    await bridge.teamRun!(cmd, { expectedRevision: 0 });
    expect(bridge.workspace.run).toHaveBeenLastCalledWith(cmd, { expectedRevision: 0 });

    await bridge.teamRun!(cmd, { expectedRevision: 9 });
    expect(bridge.workspace.run).toHaveBeenLastCalledWith(cmd, { expectedRevision: 9 });

    await bridge.teamRun!(cmd, { expectedRevision: -1 });
    expect(bridge.workspace.run).toHaveBeenLastCalledWith(cmd);
    expect(bridge.workspace.run.mock.calls.at(-1)?.length).toBe(1);

    await bridge.teamRun!(cmd);
    expect(bridge.workspace.run.mock.calls.at(-1)?.length).toBe(1);

    const callsBeforeStale = bridge.workspace.run.mock.calls.length;
    const staleTeamRun = bridge.teamRun!;
    await act(async () => {
      root!.render(
        <MistRoot>
          <Nav.Provider value={{ route: { view: 'dashboard', section: 'overview' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <DashboardPage />
          </Nav.Provider>
        </MistRoot>,
      );
    });
    const staleResult = await staleTeamRun(cmd, { expectedRevision: 5 });
    expect(staleResult).toBeUndefined();
    expect(bridge.workspace.run).toHaveBeenCalledTimes(callsBeforeStale);
  });
});
