// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import type { MistReview, MistReviewQueue } from '../runtime/reviews';

const bridge = vi.hoisted(() => ({
  reviews: null as MistReviewQueue | null,
  workspace: null as { workspace: { id: string; ownerId?: string }; state: MistState } | null,
  session: { user: { id: 'leader', displayName: '王总监' } } as { user: { id: string; displayName: string } },
}));

vi.mock('../runtime/reviews', () => ({ useOptionalMistReviews: () => bridge.reviews }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../runtime/auth', () => ({ useOptionalMistSession: () => bridge.session }));

import { InlineReviewBar, matchingPendingReviews } from './InlineReviewBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement, root: Root;

function baseTask(patch: Partial<MistReview> = {}): MistReview {
  return {
    id: 'order:round-1',
    kind: 'order',
    entityId: 'ord-1',
    title: 'SO-G-2026-001 订单主单审批',
    requesterId: 'sales-1',
    reviewerIds: ['leader'],
    status: 'pending',
    submittedAt: '2026-10-13T08:00:00Z',
    requiredPermission: 'orders:write',
    target: { view: 'orders/detail', id: 'ord-1' },
    details: [{ label: '客户', value: '客户甲' }, { label: '合同金额', value: 'USD 10,000.00' }],
    signatureRequired: true,
    workspaceId: 'ws-1',
    workspaceName: '测试公司',
    revision: 5,
    canDecide: true,
    ...patch,
  };
}

async function drawSignature(dialog: HTMLElement) {
  const pad = dialog.querySelector<HTMLDivElement>('.mist-signature-pad');
  expect(pad).toBeTruthy();
  pad!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 480, height: 168, right: 480, bottom: 168, x: 0, y: 0, toJSON: () => ({}) });
  const pointer = (type: string, x: number, y: number) => Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }), { pointerId: 1 });
  await act(async () => { pad!.dispatchEvent(pointer('pointerdown', 60, 100)); });
  await act(async () => { pad!.dispatchEvent(pointer('pointermove', 130, 80)); });
  await act(async () => { pad!.dispatchEvent(pointer('pointermove', 210, 110)); });
  await act(async () => { pad!.dispatchEvent(pointer('pointerup', 210, 110)); });
}

function renderBar(props: React.ComponentProps<typeof InlineReviewBar>) {
  act(() => root.render(<MistRoot><ToastProvider><InlineReviewBar {...props} /></ToastProvider></MistRoot>));
}

beforeEach(() => {
  const state = createMistState({ id: () => 'id', now: '2026-10-13T08:00:00Z', actorName: '王总监' }, 'empty');
  state.members = [{ userId: 'sales-1', name: '李业务', addedBy: 'leader', addedByName: '王总监', addedAt: '2026-10-01T00:00:00Z' }];
  bridge.workspace = { workspace: { id: 'ws-1', ownerId: 'leader' }, state };
  bridge.reviews = {
    rows: [],
    loaded: true,
    readError: '',
    error: '',
    busy: false,
    intent: null,
    refresh: vi.fn(),
    clearError: vi.fn(),
    decide: vi.fn().mockResolvedValue(true),
    escalate: vi.fn().mockResolvedValue(true),
    recover: vi.fn(),
    download: vi.fn(),
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('InlineReviewBar', () => {
  it('renders nothing when no matching pending task is decidable by current user', () => {
    bridge.reviews!.rows = [
      baseTask({ canDecide: false }),
      baseTask({ id: 'order:done', status: 'approved' }),
      baseTask({ id: 'order:other-ws', workspaceId: 'ws-other' }),
      baseTask({ id: 'order:local', local: true }),
    ];
    renderBar({ entityId: 'ord-1', kinds: ['order'] });
    expect(host.querySelector('[data-inline-review-bar]')).toBeNull();
    expect(host.textContent).toBe('');
  });

  it('requires handwritten signature when task.signatureRequired is true and calls reviews.decide with svg', async () => {
    const task = baseTask({ signatureRequired: true });
    bridge.reviews!.rows = [task];
    renderBar({ entityId: 'ord-1', kinds: ['order'] });
    expect(host.textContent).toContain('SO-G-2026-001 订单主单审批');
    expect(host.textContent).toContain('李业务');

    await act(async () => getByRole(host, 'button', { name: '批准' }).click());
    const dialog = getByRole(document.body, 'dialog', { name: '批准审批' });
    await act(async () => getByRole(dialog, 'button', { name: '确认批准' }).click());
    expect(dialog.textContent).toContain('请先手写签字');
    expect(bridge.reviews!.decide).not.toHaveBeenCalled();

    await drawSignature(dialog);
    await act(async () => getByRole(dialog, 'button', { name: '确认批准' }).click());
    expect(bridge.reviews!.decide).toHaveBeenCalledWith(
      task,
      'approved',
      '同意',
      expect.objectContaining({ svg: expect.stringContaining('<svg') }),
    );
  });

  it('requires rejection reason and submits without signature', async () => {
    const task = baseTask({ id: 'payment:req-1', kind: 'payment', entityId: 'req-1', title: 'PAY-001 付款申请', signatureRequired: true, target: { view: 'payment-vouchers', id: 'req-1' } });
    bridge.reviews!.rows = [task];
    renderBar({ entityId: 'req-1', kinds: ['payment'], compact: true });

    await act(async () => getByRole(host, 'button', { name: '退回' }).click());
    const dialog = getByRole(document.body, 'dialog', { name: '退回审批' });
    expect(dialog.querySelector('.mist-signature-pad')).toBeNull();

    await act(async () => getByRole(dialog, 'button', { name: '确认退回' }).click());
    expect(dialog.textContent).toContain('请填写退回理由');
    expect(bridge.reviews!.decide).not.toHaveBeenCalled();

    const textarea = getByRole(dialog, 'textbox', { name: '退回理由' }) as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '收款账户需复核');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => getByRole(dialog, 'button', { name: '确认退回' }).click());
    expect(bridge.reviews!.decide).toHaveBeenCalledWith(task, 'rejected', '收款账户需复核', undefined);
  });

  it('matches order sub-reviews (cancel/close/overship) and stock count entityIds', () => {
    const rows = [
      baseTask({ id: 'order-cancel:c1', entityId: 'ord-1#cancel:c1' }),
      baseTask({ id: 'order-close:cl1', entityId: 'ord-1#close:line-1' }),
      baseTask({ id: 'order-overship:o1', entityId: 'ord-1#overship:req-1' }),
      baseTask({ id: 'stock-count:sc1', kind: 'stockCount', entityId: 'sc1', target: { view: 'inventory', id: 'stk-1' } }),
    ];
    expect(matchingPendingReviews(rows, { workspaceId: 'ws-1', entityId: 'ord-1', kinds: ['order'] }).map(r => r.id)).toEqual([
      'order-cancel:c1',
      'order-close:cl1',
      'order-overship:o1',
    ]);
    expect(matchingPendingReviews(rows, { workspaceId: 'ws-1', entityIds: ['sc1'], kinds: ['stockCount'] }).map(r => r.id)).toEqual(['stock-count:sc1']);
  });

  it('allows approving non-signature tasks without SignaturePad', async () => {
    const task = baseTask({ id: 'quotation:q1', kind: 'quotation', entityId: 'q1', title: '报价偏差审批', signatureRequired: false });
    bridge.reviews!.rows = [task];
    renderBar({ taskId: 'quotation:q1' });
    await act(async () => getByRole(host, 'button', { name: '批准' }).click());
    const dialog = getByRole(document.body, 'dialog', { name: '批准审批' });
    expect(queryByRole(dialog, 'img')).toBeNull();
    expect(dialog.querySelector('.mist-signature-pad')).toBeNull();
    await act(async () => getByRole(dialog, 'button', { name: '确认批准' }).click());
    expect(bridge.reviews!.decide).toHaveBeenCalledWith(task, 'approved', '同意', undefined);
  });
});
