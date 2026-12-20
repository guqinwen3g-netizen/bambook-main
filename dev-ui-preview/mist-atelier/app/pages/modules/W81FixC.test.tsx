// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { createMistState, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { Nav } from '../../nav';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { ConfirmationEmailPicker } from '../ConfirmationEmailPicker';
import { ReportSchedules } from './ReportSchedules';

const seam = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-1', revision: 1 } as { id: string; revision: number } | null,
  userId: 'u-1',
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(async () => ({ result: { id: 'ok' } })),
  uploadFile: vi.fn(async () => ({ id: 'f-1' })),
  go: vi.fn(),
  deny: new Set<string>(),
}));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => seam }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: seam.userId, displayName: 'Tester' },
    sessionKey: 'sess-1',
    hasPermission: (p: string) => !seam.deny.has(p),
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

let host: HTMLDivElement, root: Root | undefined;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  seam.state = createMistState({ id: () => 'id-1', now: '2026-11-18T04:00:00Z', actorName: 'Tester' }, 'empty');
  seam.workspace = { id: 'ws-1', revision: 1 };
  seam.userId = 'u-1';
  seam.run.mockReset().mockResolvedValue({ result: { id: 'ok' } });
  seam.uploadFile.mockReset().mockResolvedValue({ id: 'f-1' });
  seam.go.mockReset();
  seam.deny.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

describe('W81-Fix-C targeted checks', () => {
  it('ReportSchedules renders compact empty state without table headers when there are no subscriptions', async () => {
    const state = seam.state!;
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('还没有订阅');
    expect(host.querySelector('[role="table"]')).toBeNull();
    expect(host.querySelector('[role="columnheader"]')).toBeNull();
    expect(host.textContent).not.toContain('收件人');
    expect(host.textContent).not.toContain('频率');
    expect(host.textContent).not.toContain('本期');
  });

  it('ReportSchedules gates send on emails:write and confirms before stopping a schedule', async () => {
    const state = seam.state!;
    (state as any).reportSchedules = [
      { id: 'rs-1', ownerId: 'u-1', kind: 'sales', every: 'week', day: 1, to: 'test@example.com', note: '', active: true, createdAt: '2026-11-01T00:00:00Z' },
    ];
    seam.deny.add('emails:write');

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    const sendBtn = getByRole(host, 'button', { name: '生成并发送' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);
    expect(sendBtn.title).toContain('邮件写权限');
    expect(seam.uploadFile).not.toHaveBeenCalled();

    const stopBtn = getByRole(host, 'button', { name: '停用' }) as HTMLButtonElement;
    await act(async () => stopBtn.click());
    expect(seam.run).not.toHaveBeenCalled();
    const dlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg).toBeTruthy();
    const confirmStop = [...dlg.querySelectorAll('button')].find(b => b.textContent?.trim() === '停用') as HTMLButtonElement;
    await act(async () => confirmStop.click());
    expect(seam.run).toHaveBeenCalledWith({ type: 'report.schedule.stop', payload: { id: 'rs-1' } }, { expectedRevision: 1 });

    // pendingCreate must lock actions on ReportSchedules
    seam.pendingCreate = { id: 'pc-1' };
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect((getByRole(host, 'button', { name: '生成并发送' }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole(host, 'button', { name: '修改' }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole(host, 'button', { name: '停用' }) as HTMLButtonElement).disabled).toBe(true);
    seam.pendingCreate = null;
  });

  it('W95 S4/S6/S10: filters cash/margin when demoted, resets dialog on workspace/user switch without clearing on cold start, and localizes cadence in en-US', async () => {
    const state = seam.state!;
    (state as any).reportSchedules = [
      { id: 'rs-cash', ownerId: 'u-1', kind: 'cash', every: 'week', day: 1, to: 'cfo@example.com', note: '', active: true, createdAt: '2026-11-01T00:00:00Z' },
      { id: 'rs-margin', ownerId: 'u-1', kind: 'margin', every: 'month', day: 15, to: 'cfo@example.com', note: '', active: true, createdAt: '2026-11-01T00:00:00Z' },
      { id: 'rs-sales', ownerId: 'u-1', kind: 'sales', every: 'week', day: 1, to: 'sales@example.com', note: '', active: true, createdAt: '2026-11-01T00:00:00Z' },
    ];
    const renderSched = (canAdmin: boolean) => act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin={canAdmin} asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    // 降级后 cash / margin 不再显示，仅保留 sales
    seam.workspace = null;
    await renderSched(false);
    expect(host.textContent).toContain('客户销售额');
    expect(host.textContent).not.toContain('资金月报');
    expect(host.textContent).not.toContain('订单毛利');

    // 打开弹窗后冷启动 undefined -> ws-1 不误清弹窗
    await act(async () => (getByRole(host, 'button', { name: '订阅报表' }) as HTMLButtonElement).click());
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    seam.workspace = { id: 'ws-1', revision: 1 };
    await renderSched(false);
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();

    // 切换 workspace ws-1 -> ws-2 时重置弹窗
    seam.workspace = { id: 'ws-2', revision: 1 };
    await renderSched(false);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // en-US 翻译报表名与周期（每{0}、每月 {0} 号）
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    try {
      await renderSched(true);
      expect(host.textContent).toContain('Monthly cash report');
      expect(host.textContent).toContain('Every Monday');
      expect(host.textContent).toContain('Day 15 monthly');
      expect(host.textContent).not.toContain('每周一');
      expect(host.textContent).not.toContain('每月 15 号');
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
    }
  });

  it('W95 R2: ignores stale send() completion after unmount or ABA workspace switch', async () => {
    const state = seam.state!;
    (state as any).reportSchedules = [
      { id: 'rs-aba', ownerId: 'u-1', kind: 'sales', every: 'week', day: 1, to: 'sales@example.com', note: '', active: true, createdAt: '2026-11-01T00:00:00Z' },
    ];
    let resolveUpload!: (v: { id: string }) => void;
    seam.uploadFile.mockImplementationOnce(() => new Promise(resolve => { resolveUpload = resolve; }));
    const renderSched = () => act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'reports' }, go: seam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <ReportSchedules state={state} canAdmin asOf="2026-11-18" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    // 1. ABA workspace switch: ws-1 -> ws-2 -> ws-1 while uploadFile is in-flight
    seam.workspace = { id: 'ws-1', revision: 1 };
    await renderSched();
    await act(async () => (getByRole(host, 'button', { name: '生成并发送' }) as HTMLButtonElement).click());
    await vi.waitFor(() => expect(seam.uploadFile).toHaveBeenCalledTimes(1), { timeout: 5000 });
    seam.workspace = { id: 'ws-2', revision: 1 };
    await renderSched();
    seam.workspace = { id: 'ws-1', revision: 1 };
    await renderSched();
    await act(async () => { resolveUpload({ id: 'late-file' }); await new Promise(r => setTimeout(r, 0)); });
    expect(seam.go).not.toHaveBeenCalled();

    // 2. Unmount while uploadFile is in-flight
    let resolveUnmount!: (v: { id: string }) => void;
    seam.uploadFile.mockImplementationOnce(() => new Promise(resolve => { resolveUnmount = resolve; }));
    await act(async () => (getByRole(host, 'button', { name: '生成并发送' }) as HTMLButtonElement).click());
    await vi.waitFor(() => expect(seam.uploadFile).toHaveBeenCalledTimes(2), { timeout: 5000 });
    await act(async () => root!.unmount());
    root = undefined;
    await act(async () => { resolveUnmount({ id: 'unmount-file' }); await new Promise(r => setTimeout(r, 0)); });
    expect(seam.go).not.toHaveBeenCalled();
  });

  it('ConfirmationEmailPicker shows title and hint when 20-email limit is reached', async () => {
    const state = seam.state!;
    const messages = Array.from({ length: 21 }, (_, i) => ({
      id: `m-${i}`,
      accountId: 'acc-1',
      folder: 'inbox',
      subject: `Confirm ${i}`,
      from: { name: 'Buyer', address: 'buyer@example.com' },
      to: [{ name: 'Us', address: 'us@example.com' }],
      cc: [],
      at: `2026-11-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`,
      source: 'imap',
      synced: true,
      links: [],
    }));
    (state as any).email = { accounts: [{ id: 'acc-1', connection: 'imap', example: false }], messages };
    const selected = Array.from({ length: 20 }, (_, i) => `m-${i}`);

    const onChange = vi.fn();
    await act(async () => {
      root!.render(
        <MistRoot>
          <ConfirmationEmailPicker state={state} value={selected} onChange={onChange} />
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('已达 20 封上限');
    const toggle = getByRole(host, 'button', { name: '关联已同步确认邮件' });
    await act(async () => toggle.click());
    const extra = host.querySelector('[data-confirmation-email-option="m-20"]') as HTMLElement;
    expect(extra).toBeTruthy();
    expect(extra.title).toContain('最多关联 20 封');
    expect((extra.querySelector('input[type="checkbox"]') as HTMLInputElement).disabled).toBe(true);
    // Already-selected items must remain uncheckable even at 20-email limit
    const existing = host.querySelector('[data-confirmation-email-option="m-0"]') as HTMLElement;
    expect(existing).toBeTruthy();
    const existingInput = existing.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(existingInput.disabled).toBe(false);
    await act(async () => existingInput.click());
    expect(onChange).toHaveBeenCalledWith(selected.filter(id => id !== 'm-0'));
  });
});
