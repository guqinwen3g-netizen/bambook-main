// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getByRole, getByLabelText, queryByRole, within } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, applyMistCommand, type MistCommand } from '../../../../server/src/shared/mistWorkspace';
import { Nav, type Route } from '../nav';
import { reviewedEnglish } from '../../../../services/locales/en-US-reviewed';

const bridge = vi.hoisted(() => ({
  session: {
    sessionKey: 'session-w1',
    status: 'authenticated' as const,
    user: { id: 'actor-a', name: '业务主管' } as any,
    platformCompany: null as any,
    canAccessView: () => true,
    hasPermission: () => true,
    refresh: vi.fn(),
  } as any,
  workspace: {
    workspace: { id: 'ws-w1', name: '测试公司', revision: 1, ownerId: 'owner-1' },
    state: null as any,
    loading: false,
    saving: false,
    pending: null as any,
    refresh: vi.fn(),
    run: vi.fn(),
    recover: vi.fn(),
    dismissError: vi.fn(),
  } as any,
  fetchMock: vi.fn(),
}));

vi.mock('./auth', () => ({
  useMistSession: () => bridge.session,
  useOptionalMistSession: () => bridge.session,
}));
vi.mock('./workspace', () => ({
  useMistWorkspace: () => bridge.workspace,
  useOptionalMistWorkspace: () => bridge.workspace,
}));
vi.mock('../../../../services/authHeaders', () => ({
  getAuthHeaders: () => ({ 'Content-Type': 'application/json' }),
}));

import { DomesticInvoiceDialog } from '../pages/modules/DomesticInvoiceDialog';
import { OrderActualCostPanel } from '../pages/modules/OrderActualCostPanel';
import { MistReviewProvider } from './reviews';
import { ApprovalsPage } from '../pages/ApprovalsPage';

let host: HTMLDivElement;
let root: Root;

function baseState() {
  return createMistState({ actorName: '测试', actorId: 'actor-a', now: '2026-10-18T00:00:00.000Z', id: () => crypto.randomUUID() }, 'empty');
}

function domesticState() {
  let st = baseState();
  const ctx = {
    actorName: '业务主管',
    actorId: 'actor-a',
    now: '2026-10-18T00:00:00.000Z',
    id: () => crypto.randomUUID(),
    members: [{ id: 'actor-a', name: '业务主管', active: true }],
  };
  st.customers.push({
    id: 'cust-dom-1',
    code: 'C-DOM-001',
    name: '华东内销客户',
    country: '中国',
    currency: 'CNY',
    tradeScope: 'domestic',
    ownerId: 'actor-a',
    owner: '业务主管',
    tier: 'A',
    status: 'active',
    contacts: [],
    createdAt: ctx.now,
    updatedAt: ctx.now,
  } as any);
  st = applyMistCommand(st, {
    type: 'order.create',
    payload: {
      customerId: 'cust-dom-1',
      ownerId: 'actor-a',
      type: 'fabric',
      tradeScope: 'domestic',
      currency: 'CNY',
      season: '2026 AW',
      due: '2026-11-20',
      lines: [{ style: 'FAB-DOM-1', name: '全棉斜纹', qty: 100, unit: '米', price: 20 }],
    },
  } as MistCommand, ctx).state;
  st.orders[0].governance = {
    ...(st.orders[0].governance as any),
    status: 'approved',
  };
  return st;
}

describe('Wave W1 modal close freedom, review auth guard, approval unsaved guard, and en-US coverage', () => {
  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    bridge.session = {
      sessionKey: 'session-w1',
      status: 'authenticated',
      user: { id: 'actor-a', name: '业务主管' },
      platformCompany: null,
      canAccessView: () => true,
      hasPermission: () => true,
      refresh: vi.fn(),
    };
    bridge.workspace = {
      workspace: { id: 'ws-w1', name: '测试公司', revision: 1, ownerId: 'owner-1' },
      state: baseState(),
      loading: false,
      saving: false,
      pending: null,
      refresh: vi.fn(),
      run: vi.fn(),
      recover: vi.fn(),
      dismissError: vi.fn(),
    };
    bridge.fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ reviews: [] }),
    }));
    vi.stubGlobal('fetch', bridge.fetchMock);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('allows closing DomesticInvoiceDialog and OrderActualCostPanel dialogs when pending blocks submit (busy=true, inFlight=false)', async () => {
    const st = domesticState();
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <DomesticInvoiceDialog
              open
              state={st}
              busy={true}
              inFlight={false}
              initialOrderId={st.orders[0].id}
              onClose={onClose}
              onSubmit={vi.fn()}
            />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const dlg = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    const cancelBtn = within(dlg).getByRole('button', { name: '取消' }) as HTMLButtonElement;
    const submitBtn = within(dlg).getByRole('button', { name: '开具国内发票' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(cancelBtn.disabled).toBe(false);
    await act(async () => { cancelBtn.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);

    // OrderActualCostPanel: open register dialog while idle, then transition to busy=true & inFlight=false (pending state)
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <OrderActualCostPanel state={st} asOf="2026-10-18" canWrite busy={false} inFlight={false} run={vi.fn()} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    await act(async () => { getByRole(host, 'button', { name: '登记费用' }).click(); });
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <OrderActualCostPanel state={st} asOf="2026-10-18" canWrite busy={true} inFlight={false} run={vi.fn()} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const costDlg = getByRole(document.body, 'dialog', { name: '登记费用' });
    const costCancel = within(costDlg).getByRole('button', { name: '取消' }) as HTMLButtonElement;
    const costSubmit = within(costDlg).getByRole('button', { name: '登记并分摊' }) as HTMLButtonElement;
    expect(costSubmit.disabled).toBe(true);
    expect(costCancel.disabled).toBe(false);
    await act(async () => { costCancel.click(); });
    expect(queryByRole(document.body, 'dialog', { name: '登记费用' })).toBeNull();
  });

  it('skips /api/mist/reviews polling for platform_admin, platformCompany, and mustChangePassword sessions', async () => {
    for (const variant of [
      { user: { id: 'admin-1', platformRole: 'platform_admin' } },
      { user: { id: 'u-1', mustChangePassword: true } },
      { user: { id: 'u-2', platformCompany: { companyId: 'co-1', name: '被查看租户' } } },
    ]) {
      bridge.fetchMock.mockClear();
      bridge.session = {
        ...bridge.session,
        sessionKey: `session-${variant.user.id}`,
        user: variant.user,
      };
      await act(async () => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <MistReviewProvider>
                <div data-testid="child">ok</div>
              </MistReviewProvider>
            </ToastProvider>
          </MistRoot>,
        );
      });
      expect(bridge.fetchMock).not.toHaveBeenCalled();
    }
  });

  it('guards unsaved approval notes when switching rows in ApprovalsPage', async () => {
    const reviews = [
      {
        id: 'order:round-1',
        kind: 'order',
        entityId: 'o1',
        title: 'SO-001 主单审批',
        requesterId: 'sales-1',
        reviewerIds: ['actor-a'],
        status: 'pending',
        submittedAt: '2026-10-18',
        requiredPermission: 'orders:write',
        target: { view: 'orders/detail', id: 'o1' },
        details: [{ label: '金额', value: '100 USD' }],
        workspaceId: 'ws-w1',
        workspaceName: '测试公司',
        revision: 1,
        canDecide: true,
      },
      {
        id: 'order:round-2',
        kind: 'order',
        entityId: 'o2',
        title: 'SO-002 主单审批',
        requesterId: 'sales-1',
        reviewerIds: ['actor-a'],
        status: 'pending',
        submittedAt: '2026-10-17',
        requiredPermission: 'orders:write',
        target: { view: 'orders/detail', id: 'o2' },
        details: [{ label: '金额', value: '200 USD' }],
        workspaceId: 'ws-w1',
        workspaceName: '测试公司',
        revision: 1,
        canDecide: true,
      },
    ];
    bridge.fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ reviews }),
    }));
    vi.stubGlobal('fetch', bridge.fetchMock);

    function Harness() {
      const [current, setCurrent] = React.useState<Route>({ view: 'approvals', id: 'ws-w1|order:round-1' });
      const go = (view: string, id?: string, target: Record<string, string | undefined> = {}) =>
        setCurrent({ view, id, ...target });
      return (
        <Nav.Provider value={{ route: current, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() } as any}>
          <MistReviewProvider>
            <ApprovalsPage />
          </MistReviewProvider>
        </Nav.Provider>
      );
    }

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Harness />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const noteBox = getByLabelText(document.body, '审批意见') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(noteBox, '需要核对条款');
      noteBox.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const row2 = [...host.querySelectorAll<HTMLElement>('[aria-label="审批事项"] [role="row"][tabindex]')].find(r => r.textContent?.includes('SO-002'));
    expect(row2).toBeTruthy();
    await act(async () => { row2!.click(); });
    // Unsaved guard dialog opens instead of silently losing the typed note
    const guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(guardDlg).toBeTruthy();
    await act(async () => { within(guardDlg).getByRole('button', { name: '继续编辑' }).click(); });
    expect((getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).value).toBe('需要核对条款');
  });

  it('includes all Wave W1 en-US reviewed locale entries', () => {
    const requiredKeys = [
      '供应商已确认',
      '已发送待确认',
      '这项审批已处理',
      '你不在本次审批人名单中，或缺少该类审批权限',
      '上一次审批结果待核对，请先核对原请求',
      '当前账号没有原业务的查看权限',
      '该审批属于公司“{0}”，请先切换到该公司再打开原业务',
      '尚未离港',
      '溢装 +',
      '短装 ',
      '足量 ',
      '内部用途待填',
    ];
    for (const k of requiredKeys) {
      expect(typeof reviewedEnglish[k], `missing en-US key: ${k}`).toBe('string');
      expect(reviewedEnglish[k].trim().length, `empty en-US key: ${k}`).toBeGreaterThan(0);
    }
  });
});
