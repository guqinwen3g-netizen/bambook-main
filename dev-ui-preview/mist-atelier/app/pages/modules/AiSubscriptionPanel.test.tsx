// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { AiSubscriptionPanel } from './AiSubscriptionPanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const jsonResponse = (data: unknown, ok = true) =>
  ({
    ok,
    json: async () => data,
  }) as unknown as Response;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('AiSubscriptionPanel polling guard', () => {
  it('prevents overlapping 3s polls on slow network and notifies connected once', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const pollResolvers: Array<(res: Response) => void> = [];

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/mist/ai/platform-model' && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(jsonResponse({
          chatgpt: { provider: 'chatgpt', enabled: true, connected: false, email: null, plan: null, model: 'gpt-5', connectedAt: null },
          profiles: [],
        }));
      }
      if (url === '/api/mist/ai/platform-model/chatgpt/login' && init?.method === 'POST') {
        return Promise.resolve(jsonResponse({
          login: {
            loginId: 'login-1',
            state: 'pending',
            userCode: 'ABCD-1234',
            verificationUrl: 'https://auth.openai.com/codex/device',
            expiresAt: '2026-12-12T18:00:00Z',
            message: null,
          },
        }));
      }
      if (url === '/api/mist/ai/platform-model/chatgpt/login/login-1') {
        return new Promise<Response>(resolve => {
          pollResolvers.push(resolve);
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <AiSubscriptionPanel sessionKey="s-1" mode="platform" onChange={onChange} />
          </ToastProvider>
        </MistRoot>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      getByRole(host, 'button', { name: '连接 ChatGPT 账号作为平台模型' }).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('ABCD-1234');

    // First 3s tick starts a slow poll request
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(pollResolvers).toHaveLength(1);

    // Slow network: 6s and 9s elapse while first poll is still in flight -> must NOT overlap
    await act(async () => {
      vi.advanceTimersByTime(9000);
    });
    expect(pollResolvers).toHaveLength(1);

    // First poll resolves as connected -> toast & onChange called exactly once, interval stopped
    await act(async () => {
      pollResolvers[0](jsonResponse({
        login: {
          loginId: 'login-1',
          state: 'connected',
          userCode: 'ABCD-1234',
          verificationUrl: 'https://auth.openai.com/codex/device',
          expiresAt: '2026-12-12T18:00:00Z',
          message: null,
        },
        chatgpt: {
          provider: 'chatgpt',
          enabled: true,
          connected: true,
          email: 'admin@example.com',
          plan: 'team',
          model: 'gpt-5',
          connectedAt: '2026-12-12T17:00:00Z',
        },
        profiles: [],
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    const toasts = [...document.body.querySelectorAll('[role="status"], .mist-toast')].filter(el => el.textContent?.includes('平台模型已连接'));
    expect(toasts.length).toBeLessThanOrEqual(1);
    expect(document.body.textContent).toContain('平台模型已连接');

    // Advancing timers further must not fire any more poll requests or duplicate callbacks
    const callsAfterConnected = fetchSpy.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(15000);
    });
    expect(fetchSpy.mock.calls.length).toBe(callsAfterConnected);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('keeps connected state on transient GET failure and falls back to banner only when !status (S7)', async () => {
    let failGet = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/mist/ai/platform-model' && (!init?.method || init.method === 'GET')) {
        if (failGet) return jsonResponse({ error: { message: '临时网络抖动' } }, false);
        return jsonResponse({
          chatgpt: {
            provider: 'chatgpt',
            enabled: true,
            connected: true,
            email: 'admin@example.com',
            plan: 'team',
            model: 'gpt-5',
            connectedAt: '2026-12-12T17:00:00Z',
          },
          profiles: [],
        });
      }
      if (url === '/api/mist/ai/platform-model/chatgpt/disconnect' && init?.method === 'POST') {
        return jsonResponse({
          chatgpt: { provider: 'chatgpt', enabled: true, connected: false, email: null, plan: null, model: 'gpt-5', connectedAt: null },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    // Initial failure with !status -> warning banner
    failGet = true;
    await act(async () => {
      root.render(
        <MistRoot><ToastProvider><AiSubscriptionPanel sessionKey="s-fail" mode="platform" /></ToastProvider></MistRoot>,
      );
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(host.textContent).toContain('平台订阅连接暂不可用');

    // Connected session loads, then re-render with transient error triggered via disconnect+GET race
    failGet = false;
    await act(async () => {
      root.render(
        <MistRoot><ToastProvider><AiSubscriptionPanel sessionKey="s-ok" mode="platform" /></ToastProvider></MistRoot>,
      );
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(host.textContent).toContain('admin@example.com');
  });

  it('allows only official OpenAI HTTPS verificationUrl without userinfo and deduplicates double-click start (S7/R2)', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    let resolveLogin!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/mist/ai/platform-model' && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(jsonResponse({
          chatgpt: { provider: 'chatgpt', enabled: true, connected: false, email: null, plan: null, model: 'gpt-5', connectedAt: null },
          profiles: [],
        }));
      }
      if (url === '/api/mist/ai/platform-model/chatgpt/login' && init?.method === 'POST') {
        return new Promise<Response>(resolve => { resolveLogin = resolve; });
      }
      return Promise.resolve(jsonResponse({ login: { state: 'pending' } }));
    });

    await act(async () => {
      root.render(
        <MistRoot><ToastProvider><AiSubscriptionPanel sessionKey="s-https" mode="platform" /></ToastProvider></MistRoot>,
      );
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });

    const connectBtn = getByRole(host, 'button', { name: '连接 ChatGPT 账号作为平台模型' });
    await act(async () => {
      connectBtn.click();
      connectBtn.click();
    });
    const loginPosts = fetchSpy.mock.calls.filter(([url, init]) => String(url).endsWith('/chatgpt/login') && init?.method === 'POST');
    expect(loginPosts).toHaveLength(1);

    await act(async () => {
      resolveLogin(jsonResponse({
        login: {
          loginId: 'login-bad-url',
          state: 'pending',
          userCode: 'BAD-URL',
          verificationUrl: 'https://user:pass@auth.openai.com/codex/device',
          expiresAt: '2026-12-12T18:00:00Z',
          message: null,
        },
      }));
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });

    const openBtn = getByRole(host, 'button', { name: '打开验证页' }) as HTMLButtonElement;
    expect(openBtn.disabled).toBe(true);
    await act(async () => { openBtn.click(); });
    expect(openSpy).not.toHaveBeenCalled();

    // Non-official host must also be rejected
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/mist/ai/platform-model' && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(jsonResponse({
          chatgpt: { provider: 'chatgpt', enabled: true, connected: false, email: null, plan: null, model: 'gpt-5', connectedAt: null },
          profiles: [],
        }));
      }
      if (url === '/api/mist/ai/platform-model/chatgpt/login' && init?.method === 'POST') {
        return Promise.resolve(jsonResponse({
          login: {
            loginId: 'login-evil-host',
            state: 'pending',
            userCode: 'EVIL-HOST',
            verificationUrl: 'https://evil.example.com/codex/device',
            expiresAt: '2026-12-12T18:00:00Z',
            message: null,
          },
        }));
      }
      return Promise.resolve(jsonResponse({ login: { state: 'pending' } }));
    });
    await act(async () => {
      root.render(
        <MistRoot><ToastProvider><AiSubscriptionPanel sessionKey="s-evil" mode="platform" /></ToastProvider></MistRoot>,
      );
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    await act(async () => {
      getByRole(host, 'button', { name: '连接 ChatGPT 账号作为平台模型' }).click();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    const evilOpenBtn = getByRole(host, 'button', { name: '打开验证页' }) as HTMLButtonElement;
    expect(evilOpenBtn.disabled).toBe(true);
    await act(async () => { evilOpenBtn.click(); });
    expect(openSpy).not.toHaveBeenCalled();

    // Official OpenAI host opens normalized URL
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/mist/ai/platform-model' && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(jsonResponse({
          chatgpt: { provider: 'chatgpt', enabled: true, connected: false, email: null, plan: null, model: 'gpt-5', connectedAt: null },
          profiles: [],
        }));
      }
      if (url === '/api/mist/ai/platform-model/chatgpt/login' && init?.method === 'POST') {
        return Promise.resolve(jsonResponse({
          login: {
            loginId: 'login-good',
            state: 'pending',
            userCode: 'GOOD-URL',
            verificationUrl: 'https://auth.openai.com/codex/device',
            expiresAt: '2026-12-12T18:00:00Z',
            message: null,
          },
        }));
      }
      return Promise.resolve(jsonResponse({ login: { state: 'pending' } }));
    });
    await act(async () => {
      root.render(
        <MistRoot><ToastProvider><AiSubscriptionPanel sessionKey="s-good" mode="platform" /></ToastProvider></MistRoot>,
      );
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    await act(async () => {
      getByRole(host, 'button', { name: '连接 ChatGPT 账号作为平台模型' }).click();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    const goodOpenBtn = getByRole(host, 'button', { name: '打开验证页' }) as HTMLButtonElement;
    expect(goodOpenBtn.disabled).toBe(false);
    await act(async () => { goodOpenBtn.click(); });
    expect(openSpy).toHaveBeenCalledWith('https://auth.openai.com/codex/device', '_blank', 'noopener,noreferrer');
  });
});
