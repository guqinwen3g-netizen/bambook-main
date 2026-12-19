// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
vi.mock('../../../../../services/apiService', () => ({ apiService: { getAuthHeaders: () => ({}) } }));
import { PlatformAiProvidersPanel } from './PlatformAiProviders';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const baseView = (order = ['chatgpt-subscription', 'p1']) => ({
  chatgpt: { provider: 'chatgpt', enabled: false, connected: false, email: null, plan: null, model: 'gpt-5', connectedAt: null },
  api: {
    providers: [{ id: 'p1', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', enabled: true, keyHint: '••••ABCD' }],
    order,
  },
  env: [],
});
const ok = (data: unknown) => ({ ok: true, json: async () => data }) as unknown as Response;
const flush = async () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PlatformAiProvidersPanel hardening (S7)', () => {
  it('deduplicates rapid move clicks and disables delete dialog cancel while busy', async () => {
    let resolveOrder!: (res: Response) => void;
    let resolveDelete!: (res: Response) => void;
    const fetchSpy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/mist/ai/platform-model' && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(ok(baseView()));
      }
      if (url === '/api/mist/ai/platform-model/order' && init?.method === 'PUT') {
        return new Promise<Response>(resolve => { resolveOrder = resolve; });
      }
      if (url === '/api/mist/ai/platform-model/providers/p1' && init?.method === 'DELETE') {
        return new Promise<Response>(resolve => { resolveDelete = resolve; });
      }
      if (url === '/api/mist/ai/platform-model/voice') {
        return Promise.resolve(ok({ revision: 1, enabled: false, hasKey: false, configured: false, voice: 'v1', speed: 0, loudness: 0 }));
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchSpy);

    act(() => {
      root.render(
        <MistRoot><ToastProvider><PlatformAiProvidersPanel sessionKey="s-1" /></ToastProvider></MistRoot>,
      );
    });
    await flush();

    // Double-click move up on p1 -> only one PUT /order
    const upButtons = getAllByRole(host, 'button', { name: '上移' });
    act(() => {
      upButtons[1].click();
      upButtons[1].click();
    });
    expect(fetchSpy.mock.calls.filter(([u, init]) => String(u).endsWith('/order') && init?.method === 'PUT')).toHaveLength(1);
    resolveOrder(ok(baseView(['p1', 'chatgpt-subscription'])));
    await flush();

    // Open delete dialog, confirm delete, verify Cancel button is disabled while busy
    act(() => getByRole(host, 'button', { name: '删除 DeepSeek' }).click());
    await flush();
    const dialog = getByRole(document.body, 'dialog', { name: '删除「DeepSeek」？' });
    const cancelBtn = getByRole(dialog, 'button', { name: '取消' }) as HTMLButtonElement;
    const confirmBtn = getByRole(dialog, 'button', { name: '删除' }) as HTMLButtonElement;
    act(() => { confirmBtn.click(); });
    expect(cancelBtn.disabled).toBe(true);
    expect(confirmBtn.disabled).toBe(true);

    resolveDelete(ok({ ...baseView(['chatgpt-subscription']), api: { providers: [], order: ['chatgpt-subscription'] } }));
    await flush();
  });

  it('ignores stale GET responses after a session change or newer state', async () => {
    const staleResolvers: Array<(res: Response) => void> = [];
    let phase: 's1' | 's2' = 's1';
    const fetchSpy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/mist/ai/platform-model' && (!init?.method || init.method === 'GET')) {
        if (phase === 's1') return new Promise<Response>(resolve => { staleResolvers.push(resolve); });
        return Promise.resolve(ok({
          ...baseView(['chatgpt-subscription', 'p2']),
          api: {
            providers: [{ id: 'p2', name: 'Current-Provider', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', enabled: true, keyHint: '••••WXYZ' }],
            order: ['chatgpt-subscription', 'p2'],
          },
        }));
      }
      if (url === '/api/mist/ai/platform-model/voice') {
        return Promise.resolve(ok({ revision: 1, enabled: false, hasKey: false, configured: false, voice: 'v1', speed: 0, loudness: 0 }));
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchSpy);

    act(() => {
      root.render(
        <MistRoot><ToastProvider><PlatformAiProvidersPanel sessionKey="s-1" /></ToastProvider></MistRoot>,
      );
    });
    phase = 's2';
    act(() => {
      root.render(
        <MistRoot><ToastProvider><PlatformAiProvidersPanel sessionKey="s-2" /></ToastProvider></MistRoot>,
      );
    });
    await flush();
    expect(host.textContent).toContain('Current-Provider');

    for (const resolve of staleResolvers) {
      resolve(ok({
        ...baseView(['chatgpt-subscription', 'p-stale']),
        api: {
          providers: [{ id: 'p-stale', name: 'Stale-Provider', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', enabled: true, keyHint: '••••OLD1' }],
          order: ['chatgpt-subscription', 'p-stale'],
        },
      }));
    }
    await flush();
    expect(host.textContent).toContain('Current-Provider');
    expect(host.textContent).not.toContain('Stale-Provider');
  });
});
