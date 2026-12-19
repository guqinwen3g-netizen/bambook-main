// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { Nav } from '../nav';
const seam = vi.hoisted(() => ({ session: { signingIn: false,signingOut:false,logoutUnconfirmed:false, status: 'anonymous', error: '', login: vi.fn(),logout:vi.fn().mockResolvedValue(undefined), clearError: vi.fn() } }));
vi.mock('../runtime/auth', () => { const useMistSession = () => seam.session; return { useMistSession, useOptionalMistSession: useMistSession }; });
import { LoginPage } from './LoginPage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, host: HTMLElement | undefined;
const go = vi.fn();
function render(view = 'login', entry: 'company' | 'platform' = 'company') { host = document.createElement('div'); document.body.append(host); root = createRoot(host); act(() => root!.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><LoginPage entry={entry} /></Nav.Provider></ToastProvider></MistRoot>)); return host; }
function input(type: string, value: string) { const element = host!.querySelector<HTMLInputElement>(`input[type="${type}"]`)!; act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); }); }
async function submit() { await act(async () => { host!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); }
beforeEach(() => { vi.clearAllMocks(); seam.session.signingIn = false;seam.session.signingOut=false;seam.session.logoutUnconfirmed=false; seam.session.status = 'anonymous'; seam.session.error = ''; });
afterEach(() => { if (root) act(() => root!.unmount()); host?.remove(); root = undefined; host = undefined; vi.useRealTimers(); });
describe('original Mist login with real-session binding', () => {
  it('keeps pending logout recovery visible when a later password login fails',()=>{
    seam.session.logoutUnconfirmed=true;seam.session.error='账号或密码错误';const h=render();expect([...h.querySelectorAll('button')].some(b=>b.textContent==='重试退出')).toBe(true);expect(h.querySelector('[role="alert"]')?.textContent).toContain('账号或密码错误');
  });
  it('holds a new login while the previous logout can still clear the browser cookie',()=>{
    seam.session.signingOut=true;const h=render();expect([...h.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.type==='submit')?.disabled).toBe(true);expect(h.querySelector<HTMLInputElement>('input[type="email"]')?.disabled).toBe(true);
  });
  it('lets a locally signed-out user retry server logout without marking the password invalid',async()=>{
    seam.session.error='服务器退出未确认，请重试。';const h=render();const retry=[...h.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='重试退出')!;expect(retry).toBeTruthy();expect(h.querySelector('input[type="password"]')?.getAttribute('aria-invalid')).toBe('false');await act(async()=>retry.click());expect(seam.session.logout).toHaveBeenCalledOnce();expect(seam.session.login).not.toHaveBeenCalled();
  });
  it('retains the reference brand/form composition and never pretends password reset succeeded', () => {
    const host = render();
    expect([...host.querySelector('.mist-auth')!.children].map(element => element.className)).toEqual(['mist-auth-brand', 'mist-auth-panel']);
    expect(host.querySelector('.mist-auth-brand')?.textContent).toContain('从开发到大货，');
    expect(host.querySelectorAll('.mist-auth-form .mist-field')).toHaveLength(2);
    expect(host.querySelector<HTMLInputElement>('input[type="email"]')?.value).toBe('');
    const reset = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '找回密码')!;
    expect(reset.disabled).toBe(false); expect(reset.title).toContain('找回');
    act(() => reset.click()); expect(host.textContent).not.toContain('已发送重置邮件');
    expect(host.textContent).not.toContain('任意密码'); expect(go).toHaveBeenCalledWith('account-recovery');
  });
  it('navigates only after real login resolves and forwards the keep-login choice', async () => {
    let resolve!: (value: unknown) => void;
    seam.session.login.mockReturnValue(new Promise(r => { resolve = r; }));
    const host = render(); input('email', 'real@example.com'); input('password', 'password');
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!; act(() => checkbox.click());
    await submit(); await submit();
    expect(seam.session.login).toHaveBeenCalledTimes(1); expect(seam.session.login).toHaveBeenCalledWith('real@example.com', 'password', { remember: false, entry: 'company' }); expect(go).not.toHaveBeenCalled();
    await act(async () => resolve({ id: 'real', displayName: '真实用户', email: 'real@example.com' }));
    expect(go).toHaveBeenCalledWith('cockpit');
    expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('');
  });
  it('maps network errors, preserves the password and stays on the login page', async () => {
    seam.session.login.mockRejectedValue(new TypeError('Failed to fetch'));
    const host = render(); input('email', 'real@example.com'); input('password', 'secret'); await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('服务器不可达或超时，请检查网络'); expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('secret'); expect(go).not.toHaveBeenCalled();
  });
  it('clears the password only on INVALID_CREDENTIALS and preserves it on 5xx or rate limit', async () => {
    vi.useFakeTimers();
    seam.session.login
      .mockRejectedValueOnce(Object.assign(new Error('服务暂时异常（HTTP 502）'), { code: 'AUTHORIZATION_LOAD_FAILED' }))
      .mockRejectedValueOnce(Object.assign(new Error('登录过频'), { code: 'RATE_LIMITED', retryAfterMs: 3000 }))
      .mockRejectedValueOnce(Object.assign(new Error('姓名/邮箱或密码不正确。'), { code: 'INVALID_CREDENTIALS' }));
    const host = render();
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    expect(emailInput.getAttribute('autocapitalize')).toBe('none');
    expect(emailInput.getAttribute('autocorrect')).toBe('off');
    expect(emailInput.getAttribute('spellcheck')).toBe('false');
    input('email', 'real@example.com');
    input('password', 'keep-on-5xx');
    await submit();
    expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('keep-on-5xx');
    await submit();
    expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('keep-on-5xx');
    await act(async () => vi.advanceTimersByTime(3000));
    await submit();
    expect(seam.session.login).toHaveBeenCalledTimes(3);
    expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('');
  });
  it('honours server cooldown and removes its timer on unmount', async () => {
    vi.useFakeTimers(); seam.session.login.mockRejectedValue(Object.assign(new Error('登录过频'), { retryAfterMs: 2000 }));
    const host = render(); input('email', 'real@example.com'); input('password', 'secret'); await submit();
    expect(host.textContent).toContain('请稍候 2s'); expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('secret'); await submit(); expect(seam.session.login).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(2000)); await submit(); expect(seam.session.login).toHaveBeenCalledTimes(2);
    act(() => root!.unmount()); root = undefined; expect(vi.getTimerCount()).toBe(0);
  });

});

it('opens recovery from the same login form even on a legacy platform link',()=>{const host=render('platform-admin');const reset=[...host.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='找回密码')!;expect(reset.disabled).toBe(false);act(()=>reset.click());expect(go).toHaveBeenCalledWith('account-recovery');});

it.each(['login', 'platform-admin'])('uses the same form at %s and sends company accounts to their workbench', async (view) => {
  seam.session.login.mockResolvedValue({ id: 'employee', displayName: '同事', roleIds: ['sales'], platformRole: null });
  const host = render(view); expect(host.querySelector('h2')?.textContent).toBe('登录'); expect(host.textContent).not.toContain('公司账号登录');
  input('email', 'employee@example.com'); input('password', 'password'); await submit(); expect(go).toHaveBeenCalledWith('cockpit');
});
it('signs platform staff in from the separate platform entry', async () => {
  seam.session.login.mockResolvedValue({ id: 'operator', displayName: '平台人员', roleIds: [], platformRole: 'platform_admin' });
  const host = render('platform-login', 'platform'); expect(host.querySelector('h2')?.textContent).toBe('平台管理'); expect(host.textContent).not.toContain('账户开通');
  input('email', 'operator@example.com'); input('password', 'password'); await submit();
  expect(seam.session.login).toHaveBeenCalledWith('operator@example.com', 'password', { remember: true, entry: 'platform' }); expect(go).toHaveBeenCalledWith('platform-admin');
});
it('asks for company selection only after account authentication requires it', async () => {
  seam.session.login.mockRejectedValueOnce(Object.assign(new Error('选择公司'), { code: 'COMPANY_SELECTION_REQUIRED', companies: [{ id: 'company-b', name: '另一家公司', slug: 'company-b' }] }));
  seam.session.login.mockResolvedValueOnce({ id: 'employee', roleIds: ['sales'] });
  render(); expect(host!.textContent).not.toContain('另一家公司'); input('email', 'employee@example.com'); input('password', 'password'); await submit();
  expect(go).not.toHaveBeenCalled(); const button = [...host!.querySelectorAll('button')].find(value => value.textContent === '另一家公司')!;
  await act(async () => button.click()); expect(seam.session.login).toHaveBeenLastCalledWith('employee@example.com', 'password', { remember: true, companyId: 'company-b', entry: 'company' }); expect(go).toHaveBeenCalledWith('cockpit');
});
it('shows loading on the clicked company button and guards company login during cooldown or session loading', async () => {
  vi.useFakeTimers();
  let resolveCompany!: (v: unknown) => void;
  seam.session.login
    .mockRejectedValueOnce(Object.assign(new Error('选择公司'), { code: 'COMPANY_SELECTION_REQUIRED', companies: [{ id: 'company-a', name: '公司甲', slug: 'company-a' }, { id: 'company-b', name: '公司乙', slug: 'company-b' }] }))
    .mockReturnValueOnce(new Promise(r => { resolveCompany = r; }))
    .mockRejectedValueOnce(Object.assign(new Error('登录过频'), { code: 'RATE_LIMITED', retryAfterMs: 2000 }));
  render(); input('email', 'employee@example.com'); input('password', 'password'); await submit();
  const btnA = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '公司甲')!;
  const btnB = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '公司乙')!;
  await act(async () => btnA.click());
  expect(btnA.getAttribute('aria-busy')).toBe('true');
  expect(btnB.getAttribute('aria-busy')).toBeNull();
  await act(async () => resolveCompany({ id: 'employee', roleIds: ['sales'] }));
  expect(go).toHaveBeenCalledWith('cockpit');

  act(() => root!.unmount());
  go.mockClear();
  seam.session.login.mockReset();
  seam.session.login
    .mockRejectedValueOnce(Object.assign(new Error('选择公司'), { code: 'COMPANY_SELECTION_REQUIRED', companies: [{ id: 'company-a', name: '公司甲', slug: 'company-a' }] }))
    .mockRejectedValueOnce(Object.assign(new Error('登录过频'), { code: 'RATE_LIMITED', retryAfterMs: 2000 }));
  render(); input('email', 'employee@example.com'); input('password', 'password'); await submit();
  const retryBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '公司甲')!;
  await act(async () => retryBtn.click());
  expect(retryBtn.disabled).toBe(true);
  expect(seam.session.login).toHaveBeenCalledTimes(2);
  await act(async () => retryBtn.click());
  expect(seam.session.login).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTime(2000));
  expect(retryBtn.disabled).toBe(false);
});
