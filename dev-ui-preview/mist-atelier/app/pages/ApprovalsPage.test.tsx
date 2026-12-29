// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav, type Route } from '../nav';
import { reviewSignatureImage } from '../runtime/reviews';
import { ApprovalsPage, approvalQuickNotes, openApprovalOrigin } from './ApprovalsPage';
import { XiaozhuProposalList } from './modules/XiaozhuNav';
import { BATCH_CONFIRMABLE_DRAFT_COMMANDS, isBatchConfirmableDraftProposal } from './AgentProposalDialog';
import { reviewedEnglish } from '../../../../services/locales/en-US-reviewed';
import { getEnglishBundle } from '../../../../services/locales/en-US-bundle';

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
  workspace: {
    workspace: { id: 'ws-1', name: '测试公司', revision: 1, ownerId: 'owner' },
    state: null as any,
    saving: false,
    pending: null as any,
    run: vi.fn(async () => ({ revision: 2, result: {} })),
    dismissError: vi.fn(),
  },
  session: { user: { id: 'approver-1', displayName: '主管' }, hasPermission: () => true, canAccessView: () => true },
}));

vi.mock('../runtime/reviews', () => ({ useMistReviews: () => bridge.reviews, reviewSignatureImage: vi.fn(async () => null) }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace, useOptionalMistWorkspace: () => bridge.workspace ?? undefined, mistApiRequest: vi.fn() }));
vi.mock('../runtime/auth', () => ({ useMistSession: () => bridge.session, useOptionalMistSession: () => bridge.session }));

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
  bridge.workspace.workspace = { id: 'ws-1', name: '测试公司', revision: 1, ownerId: 'owner' };
  bridge.workspace.saving = false;
  bridge.workspace.pending = null;
  bridge.workspace.run.mockReset().mockResolvedValue({ revision: 2, result: {} });
  bridge.workspace.dismissError.mockReset();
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

  it('closes the detail drawer on compact (<=1180px) viewports after deciding', async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('1180px'),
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

describe('Batch draft proposal confirmation (ApprovalsPage & XiaozhuProposalList)', () => {
  const makeProposal = (id: string, type: string, summary: string, extra: Record<string, unknown> = {}) => ({
    id,
    ownerId: 'approver-1',
    owner: '主管',
    command: { type, payload: {} },
    summary: [summary],
    createdAt: '2026-12-10T08:00:00Z',
    state: 'pending' as const,
    ...extra,
  });

  it('strictly restricts batch confirm whitelist to safe draft commands', () => {
    expect([...BATCH_CONFIRMABLE_DRAFT_COMMANDS]).toEqual([
      'order.create',
      'fulfillment.procurement.save',
      'fulfillment.procurement.saveBatch',
      'market.supplier.save',
      'fulfillment.shippingPlans.save',
      'market.quotation.save',
      'development.saveDraft',
    ]);
    expect(isBatchConfirmableDraftProposal(makeProposal('p1', 'fulfillment.procurement.save', '采购草稿'), 'approver-1')).toBe(true);
    expect(isBatchConfirmableDraftProposal(makeProposal('p2', 'finance.payment.save', '登记付款'), 'approver-1')).toBe(false);
    expect(isBatchConfirmableDraftProposal(makeProposal('p3', 'market.supplier.bank.save', '修改供应商银行'), 'approver-1')).toBe(false);
    expect(isBatchConfirmableDraftProposal(makeProposal('p4', 'fulfillment.procurement.save', '他人提议', { ownerId: 'other-user' }), 'approver-1')).toBe(false);
  });

  it('allows selecting eligible draft proposals in ApprovalsPage, blocks high-risk items, and confirms sequentially with live revisions', async () => {
    let rev = 10;
    bridge.workspace.workspace.revision = rev;
    bridge.workspace.state.agentProposals = [
      makeProposal('p1', 'fulfillment.procurement.save', '保存采购草稿 PO-01'),
      makeProposal('p2', 'fulfillment.shippingPlans.save', '保存出运计划 SP-01'),
      makeProposal('p3', 'finance.payment.save', '登记付款 5000 USD'),
      makeProposal('p4', 'market.supplier.save', '他人新建供应商', { ownerId: 'someone-else' }),
    ];
    const revisionsSeen: Array<number | undefined> = [];
    bridge.workspace.run.mockImplementation(async (_cmd: any, opts?: { expectedRevision?: number }) => {
      revisionsSeen.push(opts?.expectedRevision);
      rev += 1;
      bridge.workspace.workspace.revision = rev;
      return { revision: rev, result: {} };
    });

    mount({ view: 'approvals', section: 'mine' });
    expect(host.textContent).toContain('待我确认的 Agent 提议');
    expect(host.textContent).not.toContain('他人新建供应商');

    // 高风险提议不可勾选
    const highRiskBox = getByRole(host, 'checkbox', { name: '不可批量确认 登记付款 5000 USD' }) as HTMLInputElement;
    expect(highRiskBox.disabled).toBe(true);

    // 全选草稿只勾选 2 条合规草稿
    await act(async () => getByRole(host, 'checkbox', { name: '全选草稿' }).click());
    const batchBtn = getByRole(host, 'button', { name: '批量确认所选草稿 (2)' });
    await act(async () => batchBtn.click());

    // 弹出汇总核对确认弹窗
    expect(document.body.textContent).toContain('批量确认草稿提议');
    expect(document.body.textContent).toContain('1. 保存采购草稿 PO-01');
    expect(document.body.textContent).toContain('2. 保存出运计划 SP-01');

    await act(async () => getByRole(document.body, 'button', { name: '确认执行' }).click());
    expect(bridge.workspace.run).toHaveBeenCalledTimes(2);
    expect(bridge.workspace.run).toHaveBeenNthCalledWith(1, { type: 'agent.proposal.confirm', payload: { id: 'p1' } }, { expectedRevision: 10 });
    expect(bridge.workspace.run).toHaveBeenNthCalledWith(2, { type: 'agent.proposal.confirm', payload: { id: 'p2' } }, { expectedRevision: 11 });
    expect(revisionsSeen).toEqual([10, 11]);
    expect(document.body.textContent).toContain('已批量确认 2 条草稿提议');
  });

  it('stops immediately on partial failure and reports exact progress in XiaozhuProposalList', async () => {
    let rev = 5;
    const run = vi.fn(async (cmd: any) => {
      if (cmd.payload.id === 'p2') throw new Error('供应商状态已变更');
      rev += 1;
      return { revision: rev, result: {} };
    });
    const proposals = [
      makeProposal('p1', 'market.supplier.save', '新建供应商 A'),
      makeProposal('p2', 'market.supplier.save', '新建供应商 B'),
      makeProposal('p3', 'development.saveDraft', '保存开发草稿 C'),
      makeProposal('p4', 'market.supplier.bank.save', '修改收款账号'),
    ];
    act(() =>
      root.render(
        <MistRoot>
          <ToastProvider>
            <XiaozhuProposalList proposals={proposals as any} onOpen={vi.fn()} run={run} currentUserId="approver-1" getRevision={() => rev} />
          </ToastProvider>
        </MistRoot>,
      ),
    );

    const bankBox = getByRole(host, 'checkbox', { name: '不可批量确认 修改收款账号' }) as HTMLInputElement;
    expect(bankBox.disabled).toBe(true);

    await act(async () => getByRole(host, 'checkbox', { name: '全选草稿' }).click());
    await act(async () => getByRole(host, 'button', { name: '批量确认所选草稿 (3)' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '确认执行' }).click());

    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenNthCalledWith(1, { type: 'agent.proposal.confirm', payload: { id: 'p1' } }, { expectedRevision: 5 });
    expect(run).toHaveBeenNthCalledWith(2, { type: 'agent.proposal.confirm', payload: { id: 'p2' } }, { expectedRevision: 6 });
    expect(document.body.textContent).toContain('已确认 1 条，第 2 条失败：供应商状态已变更');
  });

  it('does not show batch bar when fewer than 2 whitelisted drafts exist', () => {
    bridge.workspace.state.agentProposals = [
      makeProposal('p1', 'fulfillment.procurement.save', '唯一采购草稿'),
      makeProposal('p2', 'finance.payment.save', '高风险付款'),
    ];
    mount({ view: 'approvals', section: 'mine' });
    expect(host.textContent).toContain('待我确认的 Agent 提议');
    expect(queryByRole(host, 'checkbox', { name: '全选草稿' })).toBeNull();
  });

  it('distinguishes same-summary order and procurement drafts in list and batch confirmation dialog', async () => {
    bridge.workspace.state.customers = [{ id: 'c-nordic', name: 'Nordic' }];
    bridge.workspace.state.market = { suppliers: [{ id: 's-hl', name: '华鹿' }] };
    bridge.workspace.state.agentProposals = [
      {
        ...makeProposal('o1', 'order.create', '创建订单 SO-F-26-008'),
        command: { type: 'order.create', payload: { customerId: 'c-nordic', currency: 'USD', governance: { poNumber: '4500160585' }, lines: [{ qty: 1000, price: 44.5 }] } },
      },
      {
        ...makeProposal('o2', 'order.create', '创建订单 SO-F-26-008'),
        command: { type: 'order.create', payload: { customerId: 'c-nordic', currency: 'USD', governance: { poNumber: '4500160586' }, lines: [{ qty: 500, price: 20 }] } },
      },
      {
        ...makeProposal('b1', 'fulfillment.procurement.saveBatch', '创建合并采购草稿 CG-F-26-001（共 2 项）'),
        summary: ['创建合并采购草稿 CG-F-26-001（共 2 项）', '创建合并采购草稿 CG-F-26-001（共 2 项）'],
        command: { type: 'fulfillment.procurement.saveBatch', payload: { supplierId: 's-hl', currency: 'CNY', items: [{ quantity: 1000, price: 10 }, { quantity: 1000, price: 10 }] } },
      },
    ];
    mount({ view: 'approvals', section: 'mine' });
    const pageText = host.textContent || '';
    expect(pageText).toContain('PO#4500160585');
    expect(pageText).toContain('44,500 USD（1 项）');
    expect(pageText).toContain('PO#4500160586');
    expect(pageText).toContain('10,000 USD（1 项）');
    expect(pageText).toContain('创建合并采购草稿 CG-F-26-001 · 华鹿 · 共 2 项 · 20,000 CNY');

    await act(async () => getByRole(host, 'checkbox', { name: '全选草稿' }).click());
    await act(async () => getByRole(host, 'button', { name: '批量确认所选草稿 (3)' }).click());
    const dialogText = getByRole(document.body, 'dialog', { name: '批量确认草稿提议' }).textContent || '';
    expect(dialogText).toContain('1. 创建订单草稿 · Nordic · PO#4500160585 · 44,500 USD（1 项）');
    expect(dialogText).toContain('2. 创建订单草稿 · Nordic · PO#4500160586 · 10,000 USD（1 项）');
    expect(dialogText).toContain('3. 创建合并采购草稿 CG-F-26-001 · 华鹿 · 共 2 项 · 20,000 CNY');
    expect((dialogText.match(/创建合并采购草稿/g) || []).length).toBe(1);
  });

  it('uses standby empty copy, deduplicates approval failure notices, marks danger/primary actions, and exposes all 5 AI guide anchors', () => {
    bridge.reviews.rows = [];
    mount({ view: 'approvals', section: 'standby' });
    expect(host.textContent).toContain('没有下级待审事项');
    expect(host.textContent).not.toContain('没有其他待审事项');
    expect(host.querySelector('[data-ai-guide="approvals.tab.mine"]')).not.toBeNull();
    expect(host.querySelector('[data-ai-guide="approvals.tab.standby"]')).not.toBeNull();

    // 未选中审批时页顶显示 FailureNotice
    bridge.reviews.error = '审批冲突';
    mount({ view: 'approvals', section: 'mine' });
    expect(host.querySelectorAll('[data-approval-error]').length).toBe(0);
    expect((host.textContent || '').split('审批冲突').length - 1).toBe(1);

    // 选中待审批且需签字项时：仅详情内报错（去重），退回为 danger，挂载 signature/approve/agent-batch 锚点
    bridge.workspace.state.agentProposals = [
      makeProposal('p1', 'fulfillment.procurement.save', '采购草稿 A'),
      makeProposal('p2', 'fulfillment.shippingPlans.save', '出运计划 B'),
    ];
    bridge.reviews.rows = [pendingRow('r-sig', 'PO-1 付款审批', { signatureRequired: true })];
    mount({ view: 'approvals', id: 'ws-1|r-sig', section: 'mine' });
    expect(host.querySelectorAll('[data-approval-error]').length).toBe(1);
    expect((host.textContent || '').split('审批冲突').length - 1).toBe(1);

    const batchBtn = host.querySelector<HTMLButtonElement>('[data-ai-guide="approvals.agent-batch"]');
    expect(batchBtn).not.toBeNull();
    expect(batchBtn?.getAttribute('data-variant')).toBe('primary');
    expect((batchBtn?.parentElement as HTMLElement | null)?.style.flexWrap).toBe('wrap');

    expect(host.querySelector('[data-ai-guide="approvals.signature"]')).not.toBeNull();
    const approveBtn = host.querySelector<HTMLButtonElement>('[data-ai-guide="approvals.approve"]');
    expect(approveBtn?.getAttribute('data-variant')).toBe('primary');
    const rejectBtn = getByRole(host, 'button', { name: '退回' });
    expect(rejectBtn.getAttribute('data-variant')).toBe('danger');
    bridge.reviews.error = '';
  });

  it('provides quick opinion chips, clears stale local errors on note/signature edit, enforces gates on Cmd/Ctrl+Enter, and shows toolbar clear-filter button', async () => {
    bridge.reviews.rows = [
      pendingRow('r-sig', 'PO-1 付款审批', { kind: 'payment', signatureRequired: true }),
      pendingRow('r-ord', 'SO-2 主单审批', { kind: 'order', signatureRequired: false }),
    ];
    mount({ view: 'approvals', id: 'ws-1|r-sig', section: 'mine' });

    // Toolbar clear-filter button appears whenever search query or kind filter is active (even with non-empty results)
    expect(queryByRole(host, 'button', { name: '清除筛选' })).toBeNull();
    const search = host.querySelector<HTMLInputElement>('input[type="search"], input[placeholder*="搜索"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'PO-1');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.textContent).toContain('PO-1 付款审批');
    const clearBtn = getByRole(host, 'button', { name: '清除筛选' });
    await act(async () => clearBtn.click());
    expect(search.value).toBe('');
    expect(queryByRole(host, 'button', { name: '清除筛选' })).toBeNull();

    // Kind filter also reveals toolbar clear-filter button
    await act(async () => getByRole(host, 'button', { name: '订单审批' }).click());
    expect(getByRole(host, 'button', { name: '清除筛选' })).toBeTruthy();
    await act(async () => getByRole(host, 'button', { name: '清除筛选' }).click());
    expect(queryByRole(host, 'button', { name: '清除筛选' })).toBeNull();

    // Quick opinion chips appear under note field
    const quickBar = host.querySelector('[data-approval-quick-notes]') as HTMLElement;
    expect(quickBar).not.toBeNull();
    for (const phrase of ['同意', '核对无误，批准', '按条款放行', '请补充依据附件', '单价/数量需复核']) {
      expect(getByRole(quickBar, 'button', { name: phrase })).toBeTruthy();
      expect(getEnglishBundle().catalogue[phrase]).toBeTruthy();
    }

    // Empty note + Cmd+Enter shows validation error and does not call decide
    const textarea = getByLabelText(document.body, '审批意见') as HTMLTextAreaElement;
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    });
    expect(host.textContent).toContain('请填写批准依据');
    expect(bridge.reviews.decide).not.toHaveBeenCalled();

    // Clicking a quick opinion chip fills note and clears stale local error
    await act(async () => getByRole(quickBar, 'button', { name: '核对无误，批准' }).click());
    expect(textarea.value).toBe('核对无误，批准');
    expect(host.textContent).not.toContain('请填写批准依据');

    // Still editable after clicking chip
    typeNote('核对无误，批准，按期付款');
    expect(textarea.value).toBe('核对无误，批准，按期付款');

    // Signature-required item: Ctrl+Enter MUST NOT bypass signature gate
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(host.textContent).toContain('请先手写签字');
    expect(bridge.reviews.decide).not.toHaveBeenCalled();

    // Drawing a signature automatically clears stale local signature error
    const pad = host.querySelector('.mist-signature-pad') as HTMLDivElement;
    vi.spyOn(pad, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 300, height: 120, right: 300, bottom: 120, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    act(() => {
      pad.dispatchEvent(new MouseEvent('pointerdown', { clientX: 20, clientY: 50, button: 0, bubbles: true }));
      pad.dispatchEvent(new MouseEvent('pointermove', { clientX: 120, clientY: 60, button: 0, bubbles: true }));
      pad.dispatchEvent(new MouseEvent('pointerup', { clientX: 120, clientY: 60, button: 0, bubbles: true }));
    });
    expect(host.textContent).not.toContain('请先手写签字');

    // IME composing Cmd+Enter must not fire
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, isComposing: true, bubbles: true, cancelable: true }));
    });
    expect(bridge.reviews.decide).not.toHaveBeenCalled();

    // Busy gate must block Cmd+Enter
    bridge.reviews.busy = true;
    mount({ view: 'approvals', id: 'ws-1|r-sig', section: 'mine' });
    await act(async () => {
      (getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    });
    expect(bridge.reviews.decide).not.toHaveBeenCalled();
    bridge.reviews.busy = false;
    mount({ view: 'approvals', id: 'ws-1|r-sig', section: 'mine' });

    // Valid note + signature + Cmd+Enter approves with signature SVG
    await act(async () => {
      (getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    });
    expect(bridge.reviews.decide).toHaveBeenCalledOnce();
    expect(bridge.reviews.decide.mock.calls[0][1]).toBe('approved');
    expect(bridge.reviews.decide.mock.calls[0][2]).toBe('核对无误，批准，按期付款');
    expect(bridge.reviews.decide.mock.calls[0][3]).toEqual(expect.objectContaining({ svg: expect.stringContaining('<svg') }));
  });

  it('does not clear note or jump away when user switches rows before decide or escalate resolves', async () => {
    let resolveDecide!: (ok: boolean) => void;
    bridge.reviews.decide.mockImplementationOnce(() => new Promise<boolean>(resolve => { resolveDecide = resolve; }));
    mount({ view: 'approvals', id: 'ws-1|r-1', section: 'mine' });
    typeNote('第一单批准意见');
    await act(async () => {
      getByRole(document.body, 'button', { name: '批准' }).click();
    });
    expect(bridge.reviews.decide).toHaveBeenCalledOnce();

    // User switches to row r-2 while r-1 decide is still in flight and starts typing a new note
    mount({ view: 'approvals', id: 'ws-1|r-2', section: 'mine' });
    typeNote('第二单正在填写的意见');
    expect((getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).value).toBe('第二单正在填写的意见');
    go.mockClear();

    // Resolve r-1 decide -> must not clear r-2 note or call advanceAfterAction
    await act(async () => {
      resolveDecide(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(go).not.toHaveBeenCalled();
    expect((getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).value).toBe('第二单正在填写的意见');

    // Same guard for escalate
    let resolveEscalate!: (ok: boolean) => void;
    bridge.reviews.escalate.mockImplementationOnce(() => new Promise<boolean>(resolve => { resolveEscalate = resolve; }));
    await act(async () => {
      getByRole(document.body, 'button', { name: '提级上报' }).click();
    });
    expect(bridge.reviews.escalate).toHaveBeenCalledOnce();

    mount({ view: 'approvals', id: 'ws-1|r-1', section: 'mine' });
    typeNote('回到第一单刚打的字');
    expect((getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).value).toBe('回到第一单刚打的字');
    go.mockClear();

    await act(async () => {
      resolveEscalate(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(go).not.toHaveBeenCalled();
    expect((getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).value).toBe('回到第一单刚打的字');
  });

  it('P0-2 selects and acts on a review opened via bare reviewId from escalation notifications, preferring current workspace on collision', async () => {
    bridge.reviews.rows = [
      pendingRow('order:o-1', 'SO-1 提级审批', { workspaceId: 'ws-other', workspaceName: '其他公司' }),
      pendingRow('order:o-1', 'SO-1 本公司提级审批', { workspaceId: 'ws-1', workspaceName: '测试公司' }),
      pendingRow('order:o-2', 'SO-2 后续审批', { workspaceId: 'ws-1', workspaceName: '测试公司' }),
    ];

    // 模拟点击审批提级通知：route.id 为裸 reviewId（不带 workspaceId| 前缀）
    mount({ view: 'approvals', id: 'order:o-1', section: 'mine' });
    const detail = document.body.querySelector('[data-approval="order:o-1"]');
    expect(detail).toBeTruthy();
    expect(detail?.textContent).toContain('SO-1 本公司提级审批');

    // 在裸 reviewId 路由下直接批准，应正常清空意见并推进至下一项
    typeNote('总经理复核同意');
    await act(async () => getByRole(document.body, 'button', { name: '批准' }).click());
    expect(bridge.reviews.decide).toHaveBeenCalledOnce();
    expect(bridge.reviews.decide.mock.calls[0][0].workspaceId).toBe('ws-1');
    expect(go).toHaveBeenLastCalledWith('approvals', 'ws-1|order:o-2', { section: 'mine' }, { keepScroll: true });

    // 裸 reviewId 路由下提级同样正常推进
    go.mockClear();
    bridge.reviews.rows = [pendingRow('order:o-2', 'SO-2 后续审批', { workspaceId: 'ws-1', workspaceName: '测试公司' })];
    mount({ view: 'approvals', id: 'order:o-2', section: 'mine' });
    typeNote('请上级终批');
    await act(async () => getByRole(document.body, 'button', { name: '提级上报' }).click());
    expect(bridge.reviews.escalate).toHaveBeenCalledOnce();
    expect(go).toHaveBeenLastCalledWith('approvals', undefined, { section: 'mine' }, { keepScroll: true });
  });

  it('W81-Fix-B red-team: wires onRecoverOriginal on ApprovalsPage batch confirm dialog with strict pending command binding', async () => {
    const uncertainErr = Object.assign(new Error('回执未收到'), { mistPendingCommand: { requestId: 'req-p1' } });
    const recover = vi.fn(async () => ({ requestId: 'req-p1', revision: 2, result: {} }));
    (bridge.workspace as any).recover = recover;
    bridge.workspace.pending = null;
    bridge.workspace.run = vi.fn(async () => {
      bridge.workspace.pending = { kind: 'command', requestId: 'req-other', command: { type: 'agent.proposal.confirm', payload: { id: 'p-other' } } };
      throw uncertainErr;
    });
    bridge.workspace.state.agentProposals = [
      makeProposal('p1', 'fulfillment.procurement.save', '采购草稿 A'),
      makeProposal('p2', 'fulfillment.shippingPlans.save', '出运计划 B'),
    ];
    mount({ view: 'approvals', section: 'mine' });
    await act(async () => getByRole(host, 'checkbox', { name: '全选草稿' }).click());
    await act(async () => getByRole(host, 'button', { name: '批量确认所选草稿 (2)' }).click());
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!.click());

    // Mismatched pending command must NOT call workspace.recover()
    const recoverBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('核对原请求'))!;
    await act(async () => recoverBtn.click());
    expect(recover).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('暂未查到原回执，请刷新核对当前提议状态后再处理');

    // Re-trigger uncertain failure with matching pending command and confirm recovery binds requestId + proposalId
    bridge.workspace.pending = null;
    bridge.workspace.run = vi.fn(async () => {
      bridge.workspace.pending = { kind: 'command', requestId: 'req-p1', command: { type: 'agent.proposal.confirm', payload: { id: 'p1' } } };
      throw uncertainErr;
    });
    mount({ view: 'approvals', section: 'mine' });
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!.click());
    mount({ view: 'approvals', section: 'mine' });
    const recoverBtn2 = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('核对原请求'))!;
    await act(async () => recoverBtn2.click());
    expect(recover).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledWith({ requestId: 'req-p1', receiptOnly: true });
    expect(document.body.querySelector('[data-batch-proposal-row="p1"]')?.getAttribute('data-batch-proposal-status')).toBe('confirmed');
    delete (bridge.workspace as any).recover;
    bridge.workspace.pending = null;
  });

  it('W90: preserves kind/query filters when opening a review row without remounting, resets approval note on switch, and marks sticky list container', async () => {
    bridge.reviews.rows = [
      pendingRow('r-o1', 'SO-1 订单审批', { kind: 'order' }),
      pendingRow('r-q1', 'QT-1 报价偏差审批', { kind: 'quotation', target: { view: 'quotations', id: 'q-1' } }),
      pendingRow('r-q2', 'QT-2 报价偏差审批', { kind: 'quotation', target: { view: 'quotations', id: 'q-2' } }),
    ];

    mount({ view: 'approvals', section: 'mine' });

    // Sticky list & safe-area anchor class exists inside desktop list-detail split
    const listCard = host.querySelector('.mist-approvals-list');
    expect(listCard).not.toBeNull();

    // Filter by 报价偏差 and type search keyword
    const kindBtn = getByRole(host, 'button', { name: '报价偏差' });
    await act(async () => kindBtn.click());
    expect(kindBtn.getAttribute('aria-pressed')).toBe('true');

    const search = getByRole(host, 'textbox', { name: '搜索单号、供应商、客户或公司' }) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'QT-');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(queryByRole(host, 'button', { name: '清除筛选' })).not.toBeNull();
    expect(host.textContent).not.toContain('SO-1 订单审批');
    expect(host.textContent).toContain('QT-1 报价偏差审批');

    // Click QT-1 -> navigates with id while stablePageRoute keeps ApprovalsPage mounted
    await act(async () => getByRole(host, 'row', { name: /QT-1 报价偏差审批/ }).click());
    expect(go).toHaveBeenLastCalledWith('approvals', 'ws-1|r-q1', { section: 'mine' });

    mount({ view: 'approvals', id: 'ws-1|r-q1', section: 'mine' });
    expect(getByRole(host, 'button', { name: '报价偏差' }).getAttribute('aria-pressed')).toBe('true');
    expect((getByRole(host, 'textbox', { name: '搜索单号、供应商、客户或公司' }) as HTMLInputElement).value).toBe('QT-');
    expect(queryByRole(host, 'button', { name: '清除筛选' })).not.toBeNull();
    expect(host.textContent).not.toContain('SO-1 订单审批');

    // Typing a note on QT-1 and switching to QT-2 clears the note while keeping filters
    typeNote('QT-1 意见');
    expect((getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).value).toBe('QT-1 意见');
    mount({ view: 'approvals', id: 'ws-1|r-q2', section: 'mine' });
    expect((getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).value).toBe('');
    expect(getByRole(host, 'button', { name: '报价偏差' }).getAttribute('aria-pressed')).toBe('true');
    expect(queryByRole(host, 'button', { name: '清除筛选' })).not.toBeNull();

    // Unmount and remount (simulating leaving approvals or switching workspace/account) resets filters cleanly
    act(() => root.unmount());
    root = createRoot(host);
    mount({ view: 'approvals', section: 'mine' });
    expect(getByRole(host, 'button', { name: '全部' }).getAttribute('aria-pressed')).toBe('true');
    expect((getByRole(host, 'textbox', { name: '搜索单号、供应商、客户或公司' }) as HTMLInputElement).value).toBe('');
    expect(queryByRole(host, 'button', { name: '清除筛选' })).toBeNull();
  });

  it('W90 R2: synchronously resets SignaturePad, note, local/reviews errors, and roundNumber changes without remounting', async () => {
    const drawPad = () => {
      const pad = host.querySelector('.mist-signature-pad') as HTMLDivElement;
      vi.spyOn(pad, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 300, height: 120, right: 300, bottom: 120, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
      act(() => {
        pad.dispatchEvent(new MouseEvent('pointerdown', { clientX: 20, clientY: 50, button: 0, bubbles: true }));
        pad.dispatchEvent(new MouseEvent('pointermove', { clientX: 120, clientY: 60, button: 0, bubbles: true }));
        pad.dispatchEvent(new MouseEvent('pointerup', { clientX: 120, clientY: 60, button: 0, bubbles: true }));
      });
      return pad;
    };

    bridge.reviews.rows = [
      pendingRow('r-sig-a', 'PO-A 付款审批', { kind: 'payment', signatureRequired: true, roundNumber: 1 }),
      pendingRow('r-sig-b', 'PO-B 付款审批', { kind: 'payment', signatureRequired: true, roundNumber: 1 }),
    ];
    bridge.reviews.error = '';
    bridge.reviews.intent = null;
    bridge.reviews.clearError.mockReset();
    bridge.reviews.loaded = true;

    // 1) Sign and type note on A, then switch to B -> pad DOM rebuilt, note cleared, approve blocked until re-signed
    mount({ view: 'approvals', id: 'ws-1|r-sig-a', section: 'mine' });
    typeNote('A 审批意见');
    const padA = drawPad();
    expect(padA.querySelector('path')).not.toBeNull();

    // Trigger local error on A (empty note? no, trigger via missing something or clear note first after switching test below)
    mount({ view: 'approvals', id: 'ws-1|r-sig-b', section: 'mine' });
    const padB = host.querySelector('.mist-signature-pad') as HTMLDivElement;
    expect(padB).not.toBe(padA);
    expect(padB.querySelector('path')).toBeNull();
    expect((getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).value).toBe('');

    typeNote('B 审批意见');
    await act(async () => getByRole(document.body, 'button', { name: '批准' }).click());
    expect(bridge.reviews.decide).not.toHaveBeenCalled();
    expect(host.textContent).toContain('请先手写签字');

    // 2) Local error on B clears immediately when switching back to A
    mount({ view: 'approvals', id: 'ws-1|r-sig-a', section: 'mine' });
    expect(host.textContent).not.toContain('请先手写签字');

    // 3) reviews.error without intent clears on switch and does not leak to B
    bridge.reviews.error = 'A 提交失败错误';
    mount({ view: 'approvals', id: 'ws-1|r-sig-a', section: 'mine' });
    expect(host.textContent).toContain('A 提交失败错误');

    bridge.reviews.clearError.mockClear();
    mount({ view: 'approvals', id: 'ws-1|r-sig-b', section: 'mine' });
    expect(host.textContent).not.toContain('A 提交失败错误');
    expect(bridge.reviews.clearError).toHaveBeenCalledTimes(1);

    // 4) reviews.error WITH pending intent must NOT call clearError on switch, and keeps pending-intent banner
    bridge.reviews.error = '待核对异常';
    bridge.reviews.intent = { requestId: 'req-1', workspaceId: 'ws-1', id: 'r-sig-a' };
    bridge.reviews.clearError.mockClear();
    mount({ view: 'approvals', id: 'ws-1|r-sig-a', section: 'mine' });
    expect(host.textContent).toContain('有审批结果待核对');
    mount({ view: 'approvals', id: 'ws-1|r-sig-b', section: 'mine' });
    expect(bridge.reviews.clearError).not.toHaveBeenCalled();
    expect(host.textContent).toContain('有审批结果待核对');
    bridge.reviews.intent = null;
    bridge.reviews.error = '';

    // 5) roundNumber change on same route.id resets note and rebuilds SignaturePad
    mount({ view: 'approvals', id: 'ws-1|r-sig-b', section: 'mine' });
    typeNote('第 1 轮意见');
    const padRound1 = drawPad();
    expect(padRound1.querySelector('path')).not.toBeNull();

    bridge.reviews.rows = [
      pendingRow('r-sig-a', 'PO-A 付款审批', { kind: 'payment', signatureRequired: true, roundNumber: 1 }),
      pendingRow('r-sig-b', 'PO-B 付款审批', { kind: 'payment', signatureRequired: true, roundNumber: 2 }),
    ];
    mount({ view: 'approvals', id: 'ws-1|r-sig-b', section: 'mine' });
    const padRound2 = host.querySelector('.mist-signature-pad') as HTMLDivElement;
    expect(padRound2).not.toBe(padRound1);
    expect(padRound2.querySelector('path')).toBeNull();
    expect((getByLabelText(document.body, '审批意见') as HTMLTextAreaElement).value).toBe('');
  });

  it('W90 R2: handles mine <-> done kind fallback (preserving kind during ready=false refresh) and compact route.id drawer sync', async () => {
    bridge.reviews.rows = [
      pendingRow('r-q1', 'QT-1 报价偏差', { kind: 'quotation' }),
      pendingRow('r-o1', 'SO-1 订单审批', { kind: 'order' }),
      { ...pendingRow('r-d1', 'SO-Done 已完成订单', { kind: 'order' }), status: 'approved', canDecide: false, decision: { actor: '主管', at: '2026-11-11T02:00:00Z', note: '已批' } },
    ];
    bridge.reviews.loaded = true;
    mount({ view: 'approvals', section: 'mine' });

    await act(async () => getByRole(host, 'button', { name: '报价偏差' }).click());
    expect(getByRole(host, 'button', { name: '报价偏差' }).getAttribute('aria-pressed')).toBe('true');

    // Transient loading (ready = false) must NOT reset kind
    bridge.reviews.loaded = false;
    mount({ view: 'approvals', section: 'mine' });
    bridge.reviews.loaded = true;
    mount({ view: 'approvals', section: 'mine' });
    expect(getByRole(host, 'button', { name: '报价偏差' }).getAttribute('aria-pressed')).toBe('true');

    // Switch to done tab (only has 'order') -> kind falls back cleanly
    mount({ view: 'approvals', section: 'done' });
    expect(queryByRole(host, 'button', { name: '报价偏差' })).toBeNull();
    expect(host.textContent).toContain('SO-Done 已完成订单');

    // Compact viewport (<=1180px): route.id drives drawer open/close without remounting
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('1180px'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      act(() => root.unmount());
      root = createRoot(host);
      mount({ view: 'approvals', section: 'mine' });
      expect(queryByRole(document.body, 'dialog', { name: 'QT-1 报价偏差' })).toBeNull();
      mount({ view: 'approvals', id: 'ws-1|r-q1', section: 'mine' });
      expect(queryByRole(document.body, 'dialog', { name: 'QT-1 报价偏差' })).not.toBeNull();
      mount({ view: 'approvals', section: 'mine' });
      expect(queryByRole(document.body, 'dialog', { name: 'QT-1 报价偏差' })).toBeNull();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it('W90 R2 NOTE: does not flash archived signature image from previous approved item when switching rows', async () => {
    const sigMock = vi.mocked(reviewSignatureImage);
    let resolveB!: (url: string | null) => void;
    sigMock.mockImplementation((row: any) => {
      if (row.id === 'r-app-a') return Promise.resolve('blob:sig-a');
      return new Promise<string | null>(resolve => { resolveB = resolve; });
    });

    bridge.reviews.rows = [
      { ...pendingRow('r-app-a', 'SO-A 已批准', { signatureFileId: 'sig-a' }), status: 'approved', canDecide: false, decision: { actor: '主管', at: '2026-11-10T03:00:00Z', note: 'OK A' } },
      { ...pendingRow('r-app-b', 'SO-B 已批准', { signatureFileId: 'sig-b' }), status: 'approved', canDecide: false, decision: { actor: '主管', at: '2026-11-11T03:00:00Z', note: 'OK B' } },
    ];
    bridge.reviews.loaded = true;

    mount({ view: 'approvals', id: 'ws-1|r-app-a', section: 'done' });
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector<HTMLImageElement>('[data-approval-signature]')?.getAttribute('src')).toBe('blob:sig-a');
    expect([...host.querySelectorAll('[data-approval="r-app-a"] h3, [data-approval="r-app-a"] .mist-detail-block-title')].map(el => el.textContent?.trim())).toContain('已批准');

    // Switch to B while sig-b is still pending -> MUST NOT show blob:sig-a
    mount({ view: 'approvals', id: 'ws-1|r-app-b', section: 'done' });
    expect(host.querySelector('[data-approval-signature]')).toBeNull();

    await act(async () => { resolveB('blob:sig-b'); await Promise.resolve(); });
    expect(host.querySelector<HTMLImageElement>('[data-approval-signature]')?.getAttribute('src')).toBe('blob:sig-b');
  });

  it('W91: formats quotation deviation amount detail with thousands separators without altering expressions or invalid strings', () => {
    bridge.reviews.rows = [
      pendingRow('r-q-fmt', 'QT-91 报价审批', {
        kind: 'quotation',
        details: [
          { label: '金额', value: 'USD 73000.00' },
          { label: '备注', value: 'USD NaN' },
        ],
      }),
      pendingRow('r-q-fmt-2', 'QT-91B 报价审批', {
        kind: 'quotation',
        details: [
          { label: '金额', value: 'USD 70300.00' },
        ],
      }),
      pendingRow('r-po-fmt', 'PO-91 采购审批', {
        kind: 'procurement',
        details: [
          { label: '金额', value: '10 × 2 = 20.00 USD' },
        ],
      }),
    ];
    bridge.reviews.loaded = true;

    mount({ view: 'approvals', id: 'ws-1|r-q-fmt', section: 'mine' });
    expect(host.textContent).toContain('USD 73,000.00');
    expect(host.textContent).not.toContain('USD 73000.00');
    expect(host.textContent).toContain('USD NaN');

    mount({ view: 'approvals', id: 'ws-1|r-q-fmt-2', section: 'mine' });
    expect(host.textContent).toContain('USD 70,300.00');
    expect(host.textContent).not.toContain('USD 70300.00');

    mount({ view: 'approvals', id: 'ws-1|r-po-fmt', section: 'mine' });
    expect(host.textContent).toContain('10 × 2 = 20.00 USD');
  });

  it('W104: paginates approvals at 20 rows per page, keeps page when opening detail on page 3, and resets to page 1 without clamp override', () => {
    const grp = Array.from({ length: 22 }, (_, i) => {
      const n = String(i + 1).padStart(2, '0');
      const day = String(Math.min(i + 1, 28)).padStart(2, '0');
      return pendingRow(`r-grp-${n}`, `GRP-${n} 主单审批`, { submittedAt: `2026-11-${day}T02:${n}:00Z` });
    });
    const oth = Array.from({ length: 20 }, (_, i) => {
      const n = String(i + 1).padStart(2, '0');
      const day = String(Math.min(i + 1, 28)).padStart(2, '0');
      return pendingRow(`r-oth-${n}`, `OTH-${n} 主单审批`, { submittedAt: `2026-10-${day}T02:${n}:00Z` });
    });
    bridge.reviews.rows = [...grp, ...oth];
    bridge.reviews.loaded = true;
    mount({ view: 'approvals', section: 'mine' });
    const table = () => getByRole(host, 'table', { name: '审批事项' });
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
    expect(table().textContent).toContain('1 / 3');

    act(() => { getByRole(table(), 'button', { name: '下一页' }).click(); });
    act(() => { getByRole(table(), 'button', { name: '下一页' }).click(); });
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(2);
    expect(table().textContent).toContain('3 / 3');

    // Clicking a row on page 3 updates route.id and must NOT jump back to page 1.
    const rowOnPage3 = table().querySelectorAll<HTMLElement>('.mist-tr[role="row"]')[0];
    const rowTitle = rowOnPage3.textContent!;
    expect(rowTitle).toContain('OTH-02');
    act(() => { rowOnPage3.click(); });
    expect(go).toHaveBeenCalledWith('approvals', 'ws-1|r-oth-02', { section: 'mine' });
    mount({ view: 'approvals', id: 'ws-1|r-oth-02', section: 'mine' });
    expect(table().textContent).toContain('3 / 3');
    expect(host.querySelector('[data-approval="r-oth-02"]')).not.toBeNull();

    // Scenario 2 (BLOCKER-1): page=3 -> filter down to 22 rows (pages=2) must land on 1 / 2, NOT 2 / 2!
    const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索单号、供应商、客户或公司"]')!;
    const setSearch = (val: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, val);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    setSearch('GRP-');
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
    expect(table().textContent).toContain('1 / 2');

    // Scenario 1: page=2 -> search matching >=21 rows (pages stays 2, clamp won't fire) must reset to 1 / 2!
    act(() => { getByRole(table(), 'button', { name: '下一页' }).click(); });
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(2);
    expect(table().textContent).toContain('2 / 2');
    setSearch('GRP');
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
    expect(table().textContent).toContain('1 / 2');
  });

  it('W112: wraps long approval titles up to 2 lines locally without breaking row selection', async () => {
    const longTitle = 'CC-AW27-COAT-014-DOUBLE-FACE-WOOL-CITY-COAT 超量出运审批';
    bridge.reviews.rows = [pendingRow('r-long', longTitle)];
    mount({ view: 'approvals', section: 'mine' });

    const wrapper = host.querySelector('.mist-approvals-list [data-approval-title]');
    expect(wrapper).not.toBeNull();
    const nameEl = wrapper!.querySelector('.mist-obj-name') as HTMLElement;
    expect(nameEl).not.toBeNull();
    expect(nameEl.textContent).toBe(longTitle);
    expect(nameEl.getAttribute('title')).toBe(longTitle);

    const styleText = [...host.querySelectorAll('style')].map(el => el.textContent || '').join('\n');
    expect(styleText).toContain('.mist-approvals-list [data-approval-title] .mist-obj-name');
    expect(styleText).toContain('-webkit-line-clamp: 2');
    expect(styleText).toContain('white-space: normal');
    expect(styleText).toContain('overflow-wrap: anywhere');

    await act(async () => getByRole(host, 'row', { name: new RegExp('CC-AW27-COAT-014') }).click());
    expect(go).toHaveBeenLastCalledWith('approvals', 'ws-1|r-long', { section: 'mine' });
  });

  it('filters quick opinion chips by approval kind and keeps all phrases covered by merged English catalogue', () => {
    const catalogue = getEnglishBundle().catalogue;
    const commercial = ['order', 'quotation', 'procurement', 'procurementAmendment', 'payment'] as const;
    for (const kind of commercial) {
      const notes = approvalQuickNotes({ kind, details: [] });
      expect(notes).toEqual(['同意', '核对无误，批准', '按条款放行', '请补充依据附件', '单价/数量需复核']);
      for (const phrase of notes) expect(catalogue[phrase]).toBeTruthy();
    }

    for (const action of ['关闭', '豁免'] as const) {
      const notes = approvalQuickNotes({ kind: 'risk', details: [{ label: '申请事项', value: action }] });
      expect(notes).toEqual(['同意', '核对无误，批准', '请补充依据附件', '需人工复核']);
      expect(notes).not.toContain('单价/数量需复核');
      expect(notes).not.toContain('按条款放行');
      for (const phrase of notes) expect(catalogue[phrase]).toBeTruthy();
    }

    for (const details of [[{ label: '申请事项', value: '带风险放行' }], [{ label: '申请事项', value: '其他受控授权' }], []]) {
      const notes = approvalQuickNotes({ kind: 'risk', details });
      expect(notes).toEqual(['同意', '核对无误，批准', '按条款放行', '请补充依据附件', '需人工复核']);
      expect(notes).not.toContain('单价/数量需复核');
      for (const phrase of notes) expect(catalogue[phrase]).toBeTruthy();
    }

    const concessionNotes = approvalQuickNotes({ kind: 'qcConcession', details: [] });
    expect(concessionNotes).toEqual(['同意', '核对无误，批准', '按条款放行', '请补充依据附件', '需人工复核']);
    for (const phrase of concessionNotes) expect(catalogue[phrase]).toBeTruthy();

    for (const kind of ['claim', 'productionIntake', 'stockCount'] as const) {
      const notes = approvalQuickNotes({ kind, details: [] });
      expect(notes).toEqual(['同意', '核对无误，批准', '请补充依据附件', '需人工复核']);
      expect(notes).not.toContain('单价/数量需复核');
      for (const phrase of notes) expect(catalogue[phrase]).toBeTruthy();
    }

    bridge.reviews.rows = [pendingRow('r-risk-close', '风险关闭审批 · 交期延误', { kind: 'risk', details: [{ label: '申请事项', value: '关闭' }] })];
    mount({ view: 'approvals', id: 'ws-1|r-risk-close', section: 'mine' });
    const quickBar = host.querySelector('[data-approval-quick-notes]') as HTMLElement;
    expect(quickBar).not.toBeNull();
    expect(queryByRole(quickBar, 'button', { name: '单价/数量需复核' })).toBeNull();
    expect(queryByRole(quickBar, 'button', { name: '按条款放行' })).toBeNull();
    const manualReviewBtn = getByRole(quickBar, 'button', { name: '需人工复核' });
    expect(manualReviewBtn).toBeTruthy();
    act(() => { manualReviewBtn.click(); });
    const textarea = getByLabelText(document.body, '审批意见') as HTMLTextAreaElement;
    expect(textarea.value).toBe('需人工复核');
  });
});
