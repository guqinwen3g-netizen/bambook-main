// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { setInterfaceLanguage, ensureEnglishCatalogue } from '../../../../services/interfaceLanguage';
import { greeting } from './modules/XiaozhuShell';
import { localSttService } from '../../../../services/localSttService';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequestMock = vi.fn();

vi.mock('../runtime/auth', () => ({
  requestMistAuthRecheck: vi.fn(),
  useMistSession: () => ({
    sessionKey: 'sess-ad1',
    user: { id: 'u1', displayName: '状态' },
    hasPermission: () => true,
  }),
}));

vi.mock('../runtime/workspace', () => ({
  mistApiRequest: (...args: unknown[]) => apiRequestMock(...args),
  useMistWorkspace: () => ({
    workspace: { id: 'ws-ad1', revision: 1 },
  }),
}));

import { useMailReceiving } from './modules/MailReceiving';

describe('Wave AD1 Frontend Mail Receiving Race, Local STT Cancel-During-Stop & i18n Fidelity', () => {
  beforeEach(() => {
    apiRequestMock.mockReset();
  });

  afterEach(() => {
    setInterfaceLanguage('zh-CN');
    vi.restoreAllMocks();
  });

  it('AD1-01: useMailReceiving.ensureEnabled survives concurrent load() triggered by account signature change', async () => {
    let resolveEnsureGet!: (value: unknown) => void;
    let putCalled = false;
    let getCount = 0;

    apiRequestMock.mockImplementation((url: string, init?: { method?: string; signal?: AbortSignal }) => {
      if (init?.method === 'PUT') {
        putCalled = true;
        const body = JSON.parse(String((init as any).body || '{}'));
        return Promise.resolve({
          item: { accountId: 'acc-1', enabled: true, state: 'waiting', version: 2, canEnable: true, canDisable: true, lastChangeId: body.requestId },
        });
      }
      getCount += 1;
      // 1st GET: initial mount load
      if (getCount === 1) {
        return Promise.resolve({ serviceAvailable: true, items: [] });
      }
      // 2nd GET: ensureEnabled dedicated fetch (hold open until signature change triggers 3rd GET!)
      if (getCount === 2) {
        return new Promise((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
          resolveEnsureGet = resolve;
        });
      }
      // 3rd GET: signature-change load()
      return Promise.resolve({
        serviceAvailable: true,
        items: [{ accountId: 'acc-1', enabled: false, state: 'off', version: 1, canEnable: true, canDisable: false }],
      });
    });

    let api!: ReturnType<typeof useMailReceiving>;
    function Harness({ credentialSet }: { credentialSet: boolean }) {
      api = useMailReceiving([{ id: 'acc-1', ownerId: 'u1', displayName: 'Sales', address: 's@ex.com', sourceGeneration: 1, credentialSet } as any]);
      return null;
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<Harness credentialSet={false} />);
      await Promise.resolve();
    });

    let ensurePromise!: Promise<boolean>;
    await act(async () => {
      ensurePromise = api.ensureEnabled({ id: 'acc-1', displayName: 'Sales', sourceGeneration: 1 });
      await Promise.resolve();
    });

    // Re-render with credentialSet=true (triggers signature-change load() that aborts shared readAbort)
    await act(async () => {
      root.render(<Harness credentialSet={true} />);
      await Promise.resolve();
    });

    // Now resolve ensureEnabled's dedicated fetch — it must NOT have been aborted
    await act(async () => {
      resolveEnsureGet({
        serviceAvailable: true,
        items: [{ accountId: 'acc-1', enabled: false, state: 'off', version: 1, canEnable: true, canDisable: false }],
      });
      await Promise.resolve();
    });

    const enabled = await ensurePromise;
    expect(enabled).toBe(true);
    expect(putCalled).toBe(true);
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('AD1-03: localSttService.cancel() during stopActive() suppresses stale onFinal/onStatus and stops native session', async () => {
    let resolveFinish!: (value: { ok: boolean; text: string }) => void;
    const stopNative = vi.fn().mockResolvedValue({ ok: true });
    (window as any).bambookLocalSTT = {
      prepare: vi.fn().mockResolvedValue({ ok: true }),
      start: vi.fn().mockResolvedValue({ ok: true, sessionId: 'stt-s1' }),
      pushPcm: vi.fn().mockResolvedValue({ ok: true, text: '' }),
      finish: vi.fn().mockImplementation(() => new Promise(res => { resolveFinish = res; })),
      stop: stopNative,
    };
    const fakeTrack = { stop: vi.fn() };
    const fakeProcessor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null as any };
    const fakeSource = { connect: vi.fn(), disconnect: vi.fn() };
    const fakeCtx = {
      sampleRate: 16000,
      destination: {},
      createMediaStreamSource: () => fakeSource,
      createScriptProcessor: () => fakeProcessor,
      close: vi.fn().mockResolvedValue(undefined),
    };
    (window as any).AudioContext = vi.fn().mockImplementation(function () { return fakeCtx; });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [fakeTrack] }) },
    });

    const onPartial = vi.fn();
    const onFinal = vi.fn();
    const onStatus = vi.fn();
    await localSttService.start({ onPartial, onFinal, onStatus });

    const stopPromise = localSttService.stop({ onFinal, onStatus });
    // Wait a microtask so stopActive enters finish()
    await Promise.resolve();
    await Promise.resolve();

    // Cancel while stopActive is awaiting finish()
    await localSttService.cancel();
    expect(stopNative).toHaveBeenCalledWith('stt-s1');

    // Now finish resolves late
    resolveFinish({ ok: true, text: '过期的识别文本' });
    const result = await stopPromise;

    expect(result).toBe('');
    expect(onFinal).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalledWith('idle');
    delete (window as any).bambookLocalSTT;
  });

  it('AD1-11: XiaozhuShell greeting preserves dynamic user names under en-US locale', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    const morning = new Date('2026-12-28T01:30:00.000Z'); // 09:30 Asia/Shanghai
    expect(greeting('状态', morning)).toBe('Good morning, 状态');
  });
});
