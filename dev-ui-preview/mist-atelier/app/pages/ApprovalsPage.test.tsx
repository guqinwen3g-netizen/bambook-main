// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav, type Route } from '../nav';
import { ApprovalsPage, openApprovalOrigin } from './ApprovalsPage';
import { reviewedEnglish } from '../../../../services/locales/en-US-reviewed';

const bridge = vi.hoisted(() => ({
  reviews: {
    rows: [] as any[],
    loaded: true,
    busy: false,
    error: '',
    readError: '',
    intent: null as any,
    refresh: vi.fn(),
    clearError: vi.fn(),
    recover: vi.fn(),
    download: vi.fn(),
    decide: vi.fn(async () => true),
    escalate: vi.fn(async () => true),
  },
  workspace: { workspace: { id: 'ws-1', name: '测试公司', revision: 1, ownerId: 'owner' }, state: null as any },
  session: { user: { id: 'approver-1', displayName: '主管' }, hasPermission: () => true, canAccessView: () => true },
}));

vi.mock('../runtime/reviews', () => ({ useMistReviews: () => bridge.reviews, reviewSignatureImage: vi.fn(async () => null) }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../runtime/auth', () => ({ useMistSession: () => bridge.session }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const go = vi.fn();

const pendingRow = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: 'order',
  entityId: id,
  title,
  requesterId: 'sales-1',
  reviewerIds: ['approver-1', 'approver-2'],
  status: 'pending',
  submittedAt: '2026-11-10T02:00:00Z',
  requiredPermission: 'orders:write',
  target: { view: 'orders/detail', id },
  details: [{ label: '金额', value: '100 USD' }],
  workspaceId: 'ws-1',
  workspaceName: '测试公司',
  revision: 1,
  canDecide: true,
  canEscalate: true,
  ...extra,
});

function mount(route: Route) {
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <ApprovalsPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ),
  );
}

function typeNote(value: string) {
  const input = getByLabelText(document.body, '审批意见') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  go.mockReset();
  bridge.workspace.state = createMistState({ id: () => 'x', now: '2026-11-10T02:00:00Z', actorName: '测试' }, 'empty');
  bridge.reviews.decide.mockReset().mockResolvedValue(true);
  bridge.reviews.escalate.mockReset().mockResolvedValue(true);
  bridge.reviews.rows = [pendingRow('r-1', 'SO-1 主单审批'), pendingRow('r-2', 'SO-2 主单审批')];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('ApprovalsPage continuous review & origin deep-link', () => {
  it('auto-selects the next pending review after approving or escalating, and clears when queue empties', async () => {
    mount({ view: 'approvals', id: 'ws-1|r-1', section: 'mine' });
    typeNote('核对通过');
    await act(async () => getByRole(document.body, 'button', { name: '批准' }).click());
    expect(bridge.reviews.decide).toHaveBeenCalledOnce();
    expect(go).toHaveBeenLastCalledWith('approvals', 'ws-1|r-2', { section: 'mine' }, { keepScroll: true });

    // Escalate when only one item remains -> clears selection
    bridge.reviews.rows = [pendingRow('r-2', 'SO-2 主单审批')];
    mount({ view: 'approvals', id: 'ws-1|r-2', section: 'mine' });
    typeNote('金额超限请上级处理');
    await act(async () => getByRole(document.body, 'button', { name: '提级上报' }).click());
    expect(bridge.reviews.escalate).toHaveBeenCalledOnce();
    expect(go).toHaveBeenLastCalledWith('approvals', undefined, { section: 'mine' }, { keepScroll: true });
  });

  it('closes the detail drawer on compact (<=900px) viewports after deciding', async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('900px'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      mount({ view: 'approvals', id: 'ws-1|r-1', section: 'mine' });
      typeNote('退回重核');
      await act(async () => getByRole(document.body, 'button', { name: '退回' }).click());
      expect(go).toHaveBeenLastCalledWith('approvals', undefined, { section: 'mine' }, { keepScroll: true });
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it('passes kind-specific positioning params in openApprovalOrigin', () => {
    openApprovalOrigin(go, { kind: 'payment', target: { view: 'payment-vouchers', id: 'pr-1' } });
    expect(go).toHaveBeenLastCalledWith('payment-vouchers', 'pr-1', { section: 'payables' });

    openApprovalOrigin(go, { kind: 'productionIntake', target: { view: 'production-board', id: 'prod-9' } });
    expect(go).toHaveBeenLastCalledWith('production-board', undefined, { productionId: 'prod-9' });

    openApprovalOrigin(go, { kind: 'risk', target: { view: 'risks', id: 'risk-7' } });
    expect(go).toHaveBeenLastCalledWith('risks', 'risk-7', { section: 'ledger' });

    openApprovalOrigin(go, { kind: 'order', target: { view: 'orders/detail', id: 'ord-5' } });
    expect(go).toHaveBeenLastCalledWith('orders/detail', 'ord-5');
  });

  it('includes Track H high-frequency reviewed English translations', () => {
    for (const key of [
      '自动规则',
      '下级待审',
      '可主动审批',
      '超 24h 提级',
      '我及另外 {0} 人',
      '公司级',
      '共享职能',
      '生效数据视野',
      '填入中行结汇价',
      '去维护汇率 / 结汇',
      '待采购',
      '内销不适用',
      '含税估算',
      '前往出运办理',
      '打开出运单',
    ]) {
      expect(reviewedEnglish[key], `missing translation for ${key}`).toBeTruthy();
    }
  });
});
