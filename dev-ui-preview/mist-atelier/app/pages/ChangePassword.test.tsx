// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../../../components/mist';
import { ChangeEmailRow, ChangePasswordRow, ForcedPasswordChangePage, LogoutAllRow } from './ChangePassword';
import { usePageFailureHost } from '../runtime/errorPresentation';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';

const change = vi.hoisted(() => vi.fn());
const changeMail = vi.hoisted(() => vi.fn());
const sendCode = vi.hoisted(() => vi.fn());
const logoutAll = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ user: { email: 'a@x.test', mustChangePassword: false } as any, refresh: vi.fn(), logout: vi.fn() }));
vi.mock('../../../../services/authService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../services/authService')>();
  return {
    ...actual,
    changePassword: change,
    changeEmail: changeMail,
    sendVerificationCode: sendCode,
    logoutAllSessions: logoutAll,
  };
});
vi.mock('../runtime/auth', () => { const useMistSession = () => session; return { useMistSession, useOptionalMistSession: useMistSession }; });
let root: Root, host: HTMLDivElement;
beforeEach(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; change.mockReset(); session.refresh.mockReset(); session.logout.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); await act(async () => root.render(<ToastProvider><ChangePasswordRow /></ToastProvider>)); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''; });
const button = (t: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === t)!;
async function fill(values: string[]) {
  const inputs = [...document.querySelectorAll('input[type=password]')] as HTMLInputElement[];
  for (const [i, v] of values.entries()) await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[i], v); inputs[i].dispatchEvent(new Event('input', { bubbles: true })); });
}
it('validates locally, then sends current and new password once', async () => {
  await act(async () => button('修改密码').click());
  await fill(['old-pass-1', 'new-pass-22', 'new-pass-2X']);
  await act(async () => button('确认修改').click());
  expect(document.body.textContent).toContain('两次输入的新密码不一致'); expect(change).not.toHaveBeenCalled();
  await fill(['old-pass-1', 'short', 'short']);
  await act(async () => button('确认修改').click());
  expect(document.body.textContent).toContain('至少 8 位');
  change.mockResolvedValueOnce(undefined);
  await fill(['old-pass-1', 'new-pass-22', 'new-pass-22']);
  await act(async () => button('确认修改').click());
  expect(change).toHaveBeenCalledWith('old-pass-1', 'new-pass-22');
  expect(document.querySelector('input[type=password]')).toBeNull();
});
it('explains a wrong current password in Chinese', async () => {
  change.mockRejectedValueOnce(new Error('Current password is incorrect.'));
  await act(async () => button('修改密码').click());
  await fill(['bad', 'new-pass-22', 'new-pass-22']);
  await act(async () => button('确认修改').click());
  expect(document.body.textContent).toContain('当前密码不正确');
});
it('forces a password change after an admin reset and reloads the session once changed', async () => {
  await act(async () => root.render(<ToastProvider><ForcedPasswordChangePage /></ToastProvider>));
  expect(document.body.textContent).toContain('请先修改登录密码');
  await fill(['temp-pass-1', 'temp-pass-1', 'temp-pass-1']);
  await act(async () => button('修改并继续').click());
  expect(document.body.textContent).toContain('新密码不能与临时密码相同'); expect(change).not.toHaveBeenCalled();
  change.mockResolvedValueOnce(undefined);
  await fill(['temp-pass-1', 'my-new-pass1', 'my-new-pass1']);
  await act(async () => button('修改并继续').click());
  expect(change).toHaveBeenCalledWith('temp-pass-1', 'my-new-pass1');
  expect(session.refresh).toHaveBeenCalledTimes(1);
  await act(async () => button('退出登录').click());
  expect(session.logout).toHaveBeenCalled();
});
it('explains a first-login password change differently from an administrator reset', async () => {
  session.user = { email: 'a@x.test', mustChangePassword: true, passwordChangeReason: 'initial' };
  await act(async () => root.render(<ToastProvider><ForcedPasswordChangePage /></ToastProvider>));
  expect(document.body.textContent).toContain('首次登录');
  expect(document.body.textContent).toContain('初始密码');
  expect(document.body.textContent).not.toContain('密码已重置');
  session.user = { email: 'a@x.test', mustChangePassword: true, passwordChangeReason: 'reset' };
  await act(async () => root.render(<ToastProvider><ForcedPasswordChangePage key="reset" /></ToastProvider>));
  expect(document.body.textContent).toContain('密码已重置');
  expect(document.body.textContent).toContain('临时密码');
  session.user = { email: 'a@x.test', mustChangePassword: false };
});
it.each(['initial', 'reset'])('keeps %s password failures visible before the workbench shell is rendered', async reason => {
  session.user = { email: 'a@x.test', mustChangePassword: true, passwordChangeReason: reason };
  // AppInner registers the error host before its forced-password early return;
  // the workbench status card has not been rendered in this state.
  function BeforeWorkbench() { usePageFailureHost(); return <ForcedPasswordChangePage />; }
  await act(async () => root.render(<ToastProvider><BeforeWorkbench /></ToastProvider>));
  await fill(['temp-pass-1', 'new-pass-22', 'different-pass-33']);
  await act(async () => button('修改并继续').click());
  expect(document.body.textContent).toContain('两次输入的新密码不一致');
  expect(change).not.toHaveBeenCalled();
  change.mockRejectedValueOnce(new Error('Current password is incorrect.'));
  await fill(['wrong-pass-1', 'new-pass-22', 'new-pass-22']);
  await act(async () => button('修改并继续').click());
  expect(document.body.textContent).toContain('当前密码不正确');
  change.mockResolvedValueOnce(undefined);
  await fill(['temp-pass-1', 'new-pass-22', 'new-pass-22']);
  await act(async () => button('修改并继续').click());
  expect(session.refresh).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain('当前密码不正确');
  session.user = { email: 'a@x.test', mustChangePassword: false };
});
it('logs out every device only after confirmation, then ends the local session', async () => {
  logoutAll.mockReset();
  await act(async () => root.render(<ToastProvider><LogoutAllRow /></ToastProvider>));
  await act(async () => button('退出所有设备').click());
  expect(logoutAll).not.toHaveBeenCalled();
  expect(button('确认退出').getAttribute('data-variant')).toBe('danger');
  logoutAll.mockRejectedValueOnce(new Error('HTTP 500'));
  await act(async () => button('确认退出').click());
  expect(document.body.textContent).toContain('未能退出所有设备'); expect(session.logout).not.toHaveBeenCalled();
  logoutAll.mockResolvedValueOnce(undefined);
  await act(async () => button('确认退出').click());
  expect(logoutAll).toHaveBeenCalledTimes(2); expect(session.logout).not.toHaveBeenCalled();
});

it('sanitizes network and non-JSON errors in ChangeEmailRow through mapAuthErrorMessage/explain', async () => {
  sendCode.mockReset();
  changeMail.mockReset();
  await act(async () => root.render(<ToastProvider><ChangeEmailRow /></ToastProvider>));
  await act(async () => button('换绑邮箱').click());
  const emailInput = document.querySelector('input[type=email]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(emailInput, 'new@x.test');
    emailInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  sendCode.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () => button('发送验证码').click());
  expect(document.body.textContent).toContain('服务器不可达或超时，请检查网络');
  expect(document.body.textContent).not.toContain('Failed to fetch');

  const pwdInput = document.querySelector('input[type=password]') as HTMLInputElement;
  const codeInput = document.querySelector('input[placeholder*="验证码"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(pwdInput, 'OldPass123');
    pwdInput.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(codeInput, '123456');
    codeInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  changeMail.mockRejectedValueOnce(new Error('HTTP 502 returned non-JSON response: <html>bad gateway</html>'));
  await act(async () => button('确认换绑').click());
  expect(document.body.textContent).toContain('服务异常（HTTP 502）');
  expect(document.body.textContent).not.toContain('<html>');
});

it('uses group field markup, wraps email row, sets input hardening, handles retryAfterMs and preserves non-protocol HTTP/failed messages', async () => {
  vi.useFakeTimers();
  sendCode.mockReset();
  changeMail.mockReset();
  await act(async () => root.render(<ToastProvider><ChangeEmailRow /></ToastProvider>));
  await act(async () => button('换绑邮箱').click());
  const emailInput = document.querySelector('input[type=email]') as HTMLInputElement;
  const emailField = emailInput.closest('.mist-field')!;
  const row = emailInput.closest('.mist-row') as HTMLElement;
  const flexWrap = emailInput.closest('.mist-input')!.parentElement as HTMLElement;
  const codeInput = document.querySelector('input[placeholder*="验证码"]') as HTMLInputElement;
  expect(emailField.getAttribute('role')).toBe('group');
  expect(row.style.flexWrap).toBe('wrap');
  expect(flexWrap.style.flex).toBe('1 1 180px');
  expect(emailInput.getAttribute('autocapitalize')).toBe('none');
  expect(emailInput.getAttribute('autocorrect')).toBe('off');
  expect(emailInput.getAttribute('spellcheck')).toBe('false');
  expect(codeInput.maxLength).toBe(6);

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(emailInput, 'new@x.test');
    emailInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  sendCode.mockRejectedValueOnce(Object.assign(new Error('请通过 HTTPS 校验，错误标记 check_failed'), { retryAfterMs: 5000 }));
  await act(async () => {
    const btn = button('发送验证码');
    btn.click();
    btn.click();
  });
  expect(sendCode).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('请通过 HTTPS 校验，错误标记 check_failed');
  expect(document.body.textContent).toContain('5s');
  for (let i = 0; i < 5; i += 1) {
    await act(async () => vi.advanceTimersByTime(1000));
  }
  expect(button('发送验证码').disabled).toBe(false);
  vi.useRealTimers();
});

it('translates empty current password validation in en-US without CJK remnants', async () => {
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    await act(async () => root.render(<ToastProvider><ChangePasswordRow /></ToastProvider>));
    await act(async () => button('Change password').click());
    await act(async () => button('Confirm change').click());
    const text = document.body.textContent || '';
    expect(text).toContain('Please fill in Current password');
    expect(/[\u4e00-\u9fff]/.test(text)).toBe(false);
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});
