// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot } from '../../../../../components/mist';
import { createMistState, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { Nav } from '../../nav';
import { takeComposeIntent } from '../../runtime/composeIntent';
import { writeDevice } from '../../../../../services/devicePreferences';

const perms = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => ({ workspace: { id: 'ws-le' } }) }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({ user: { id: 'sales', displayName: '顾言' }, sessionKey: 's', hasPermission: (p: string) => !perms.denied.has(p) });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

import { LinkedEmailsBlock } from './LinkedEmailsBlock';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const go = vi.fn();
let seq = 0;
const ctx = { id: () => `le-${++seq}`, now: '2026-10-14T02:00:00Z', actorName: '顾言', actorId: 'sales' } as any;

function paint(node: React.ReactNode) {
  act(() => root.render(
    <MistRoot>
      <Nav.Provider value={{ route: { view: 'orders/detail' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        {node}
      </Nav.Provider>
    </MistRoot>,
  ));
}

beforeEach(() => {
  perms.denied = new Set();
  go.mockReset();
  takeComposeIntent('sales:ws-le:s');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('LinkedEmailsBlock', () => {
  it('renders linked non-trash emails, opens message on click and starts a linked compose intent', async () => {
    const state = createMistState(ctx, 'demo') as MistState;
    const order = state.orders.find(o => state.email.messages.some(m => m.links.some(l => l.kind === 'order' && l.id === o.id)))!;
    const linked = state.email.messages.find(m => m.links.some(l => l.kind === 'order' && l.id === order.id))!;
    // Add a trashed message with same link to ensure trash is excluded
    state.email.messages.push({ ...linked, id: 'trashed-1', subject: '已删邮件不显示', folder: 'trash' });

    paint(<LinkedEmailsBlock state={state} variant="card" link={{ kind: 'order', id: order.id }} defaultTo="buyer@example.com" defaultSubject={`${order.code} · ${order.customer}`} extraLinks={[{ kind: 'customer', id: order.customerId }]} />);
    expect(host.textContent).toContain('关联邮件 · 1');
    expect(host.textContent).toContain(linked.subject);
    expect(host.textContent).not.toContain('已删邮件不显示');

    const msgLink = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(linked.subject))!;
    await act(async () => msgLink.click());
    expect(go).toHaveBeenCalledWith('emails', linked.id);

    const composeBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '写邮件')!;
    await act(async () => composeBtn.click());
    expect(go).toHaveBeenLastCalledWith('emails');
    expect(takeComposeIntent('sales:ws-le:s')).toEqual({
      to: 'buyer@example.com',
      subject: `${order.code} · ${order.customer}`,
      fileIds: [],
      links: [{ kind: 'order', id: order.id }, { kind: 'customer', id: order.customerId }],
    });
  });

  it('shows concise empty state when no emails are linked and hides block without emails:read permission', () => {
    const state = createMistState(ctx, 'empty') as MistState;
    paint(<LinkedEmailsBlock state={state} link={{ kind: 'quotation', id: 'q-none' }} />);
    expect(host.textContent).toContain('关联邮件 · 0');
    expect(host.textContent).toContain('暂无关联邮件');
    expect([...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '写邮件')).toBeUndefined();

    perms.denied = new Set(['emails:read']);
    paint(<LinkedEmailsBlock state={state} link={{ kind: 'quotation', id: 'q-none' }} />);
    expect(host.textContent?.trim()).toBe('');
  });

  it('shows total linked count beyond 20, guards empty date, filters invisible extraLinks and localizes cleanly in English', async () => {
    const state = createMistState(ctx, 'demo') as MistState;
    const order = state.orders[0];
    const baseMsg = state.email.messages[0];
    state.email.messages = Array.from({ length: 24 }, (_, idx) => ({
      ...baseMsg,
      id: `bulk-mail-${idx}`,
      folder: idx === 23 ? 'sent' : 'inbox',
      subject: `Thread #${idx + 1}`,
      at: idx === 0 ? '' : `2026-10-${String((idx % 28) + 1).padStart(2, '0')}T08:00:00Z`,
      to: [{ name: 'Alice', address: 'a@example.test' }, { name: 'Bob', address: 'b@example.test' }],
      links: [{ kind: 'order', id: order.id }],
    }));

    paint(
      <LinkedEmailsBlock
        state={state}
        variant="card"
        link={{ kind: 'order', id: order.id }}
        extraLinks={[{ kind: 'customer', id: 'hidden-customer-no-read-perm' }]}
      />,
    );
    expect(host.textContent).toContain('关联邮件 · 24');
    expect(host.querySelectorAll('[data-linked-emails] > div')).toHaveLength(20);
    expect(host.querySelector('[data-linked-emails-truncated]')?.textContent).toContain('仅显示最近 20 封');

    const composeBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '写邮件')!;
    await act(async () => composeBtn.click());
    expect(takeComposeIntent('sales:ws-le:s')?.links).toEqual([{ kind: 'order', id: order.id }]);

    try {
      writeDevice('locale', 'en-US');
      paint(<LinkedEmailsBlock state={state} variant="card" link={{ kind: 'order', id: order.id }} />);
      expect(host.textContent).toContain('Linked emails · 24');
      expect(host.textContent).toContain('Sent');
      expect(host.textContent).toContain('Alice, Bob');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });
});
