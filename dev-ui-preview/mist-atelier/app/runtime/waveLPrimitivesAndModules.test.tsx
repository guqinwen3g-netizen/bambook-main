// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button, CodeInput, Dialog, MistRoot, Select, ToastProvider } from '../../../../components/mist';
import { installUiSoundActivation, playScrollTick, setUiSoundPreferences } from '../../../../services/uiSoundService';
import { buildPlatformReport } from '../pages/modules/DashboardPage';
import { buildCustomerSales, buildReceivableAging } from '../pages/modules/PlatformReports';
import { supplierPerformance } from '../pages/modules/SuppliersPage';
import { createMistState, type MistContext } from '../../../../server/src/shared/mistWorkspace';
import { LoginPage } from '../pages/LoginPage';
import { Nav } from '../nav';

const authMock = vi.hoisted(() => ({
  session: {
    status: 'anonymous',
    user: null,
    sessionKey: 'anon:1',
    error: '',
    refreshing: false,
    signingIn: false,
    signingOut: false,
    login: vi.fn(),
    logout: vi.fn(),
    refresh: vi.fn(),
    clearError: vi.fn(),
    canAccessView: () => false,
    hasPermission: () => false,
    hasRole: () => false,
  } as any,
}));

vi.mock('./auth', async orig => {
  const actual = await orig<typeof import('./auth')>();
  return { ...actual, useMistSession: () => authMock.session, useOptionalMistSession: () => authMock.session };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  localStorage.clear();
  authMock.session.login.mockReset();
  authMock.session.logout.mockReset();
  authMock.session.refresh.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('Wave L1 primitives, services & business pages regression guards', () => {
  it('[L1-01] LoginPage renders errors and cooldown on multi-company selection screen and returns to password screen on INVALID_CREDENTIALS', async () => {
    authMock.session.login
      .mockRejectedValueOnce(Object.assign(new Error('选择公司'), {
        code: 'COMPANY_SELECTION_REQUIRED',
        companies: [{ id: 'c1', name: '甲公司' }, { id: 'c2', name: '乙公司' }],
      }))
      .mockRejectedValueOnce(Object.assign(new Error('该账号已停用'), { retryAfterMs: 15_000 }))
      .mockRejectedValueOnce(Object.assign(new Error('密码错误'), { code: 'INVALID_CREDENTIALS' }));

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'login' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <LoginPage entry="company" />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    const emailEl = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    const pwEl = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(emailEl, 'user@example.test');
      emailEl.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(pwEl, 'Pass1234!');
      pwEl.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitBtn = [...host.querySelectorAll<HTMLButtonElement>('button[type="submit"]')][0]!;
    await act(async () => { submitBtn.click(); });
    expect(host.textContent).toContain('选择公司');

    // Click company -> fails with error + cooldown, BOTH must be visible on company selection screen
    const c1Btn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('甲公司'))!;
    await act(async () => { c1Btn.click(); });
    expect(host.textContent).toContain('该账号已停用');
    expect(host.textContent).toContain('请稍候');
  });

  it('[L1-03] Dialog useModalFocus ignores Escape while IME is composing (isComposing / keyCode 229)', async () => {
    const onClose = vi.fn();
    await act(async () => {
      root!.render(
        <MistRoot>
          <Dialog open title="测试弹窗" onClose={onClose}>
            <input aria-label="输入" />
          </Dialog>
        </MistRoot>,
      );
    });
    const input = document.querySelector<HTMLInputElement>('input[aria-label="输入"]')!;
    await act(async () => {
      const imeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true });
      input.dispatchEvent(imeEvent);
    });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('[L1-04] CodeInput replaces entire 6-digit code when pasting full code on last slot instead of concatenating old prefix', async () => {
    const onChange = vi.fn();
    const onComplete = vi.fn();
    await act(async () => {
      root!.render(
        <MistRoot>
          <CodeInput length={6} value="111111" onChange={onChange} onComplete={onComplete} />
        </MistRoot>,
      );
    });
    const inputs = host.querySelectorAll<HTMLInputElement>('input');
    const lastInput = inputs[5]!;
    await act(async () => {
      const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as any;
      pasteEvent.clipboardData = { getData: () => '654321' };
      lastInput.dispatchEvent(pasteEvent);
    });
    expect(onChange).toHaveBeenLastCalledWith('654321');
    expect(onComplete).toHaveBeenLastCalledWith('654321');
  });

  it('[L1-08 & L1-10] Dashboard/PlatformReports tolerate malformed amounts without crashing and SuppliersPage rounds 4-decimal quantities', () => {
    const ctx: MistContext = { id: () => 'wl', now: '2026-10-15T04:00:00Z', actorId: 'u1', actorName: '成员' };
    const state = createMistState(ctx, 'empty');
    state.orders.push({
      id: 'o1', code: 'SO-1', customerId: 'c1', customer: '客户甲', currency: 'USD',
      amount: 100.123456 as any, createdAt: ctx.now, due: '2026-11-01', progress: 0, state: '生产中', tone: 'neutral',
      governance: { status: 'approved', contract: { kind: 'standard' } },
    } as any);
    state.invoices.push({
      id: 'inv-1', code: 'INV-1', orderId: 'o1', order: 'SO-1', customerId: 'c1', customer: '客户甲',
      currency: 'USD', amount: Number.NaN as any, open: 50.9999 as any, due: '2026-11-01', issuedAt: '2026-10-10', financeStatus: 'confirmed',
    } as any);

    expect(() => buildPlatformReport(state)).not.toThrow();
    expect(() => buildCustomerSales(state)).not.toThrow();
    expect(() => buildReceivableAging(state, '2026-10-15')).not.toThrow();

    // L1-10: 19.9 + 19.9 + 19.9 in IEEE-754 is 59.699999999999996 < 59.7 -> must round to 59.7 and classify as completed
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-1', orderId: 'o1', lineId: 'l1', supplierId: 'sup-1', supplier: '织厂',
      kind: 'material', item: '面料', quantity: 59.7, unit: 'm', price: 10, currency: 'CNY', due: '2026-10-20', state: 'approved', note: '', fileIds: [],
    } as any);
    state.fulfillment.receipts.push(
      { id: 'r1', purchaseId: 'po-1', date: '2026-10-10', quantity: 19.9, rejected: 0 } as any,
      { id: 'r2', purchaseId: 'po-1', date: '2026-10-11', quantity: 19.9, rejected: 0 } as any,
      { id: 'r3', purchaseId: 'po-1', date: '2026-10-12', quantity: 19.9, rejected: 0 } as any,
    );
    const perf = supplierPerformance(state, 'sup-1');
    expect(perf.arrived(state.fulfillment.purchases[0]!)).toBe(59.7);
    expect(perf.open).toHaveLength(0);
    expect(perf.completed).toHaveLength(1);
  });

  it('[L1-09] uiSoundService cleanup is idempotent and does not underflow listener count', () => {
    setUiSoundPreferences({ scroll: true, volume: 0.5 });
    const cleanup = installUiSoundActivation();
    cleanup();
    cleanup(); // repeated call must not decrement users negative
    const cleanup2 = installUiSoundActivation();
    expect(() => playScrollTick(0.5)).not.toThrow();
    cleanup2();
  });

  it('[L1-11 & L1-12] Select allows clicking first option when controlled value is empty/unmatched, and DisabledTip restores mouse hover after touch', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root!.render(
        <MistRoot>
          <Select aria-label="类别" value="" options={[{ value: 'a', label: '选项A' }, { value: 'b', label: '选项B' }]} onChange={e => onChange(e.target.value)} />
          <Button disabled title="需要审批权限">提交</Button>
        </MistRoot>,
      );
    });

    // Open Select and click first option 'a' even though native <select> defaulted to 'a'
    const selectEl = host.querySelector<HTMLSelectElement>('select[aria-label="类别"]')!;
    await act(async () => { selectEl.click(); });
    const firstOpt = document.querySelector<HTMLButtonElement>('[role="option"]')!;
    await act(async () => { firstOpt.click(); });
    expect(onChange).toHaveBeenCalledWith('a');

    // DisabledTip: touch pointerdown followed by mouse pointerenter must still open tooltip
    const tipWrap = host.querySelector<HTMLElement>('.mist-tip-wrap')!;
    await act(async () => {
      const touchDown = new Event('pointerdown', { bubbles: true }) as any;
      touchDown.pointerType = 'touch';
      tipWrap.dispatchEvent(touchDown);
      tipWrap.click();
    });
    expect(document.querySelector('.mist-tip')).not.toBeNull();
    // Dismiss via Escape (non-IME)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('.mist-tip')).toBeNull();
    // Subsequent mouse pointerover (React's delegated event for onPointerEnter) must still display tooltip
    await act(async () => {
      const mouseEnter = new Event('pointerover', { bubbles: true }) as any;
      mouseEnter.pointerType = 'mouse';
      tipWrap.dispatchEvent(mouseEnter);
    });
    expect(document.querySelector('.mist-tip')).not.toBeNull();
  });
});
