// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_AUTO_READ_STORAGE_KEY,
  formatReadAloudText,
  useAiReadAloud,
  type AiReadAloudController,
} from './aiReadAloud';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createNdjsonStream(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${line}\n`));
      }
      controller.close();
    },
  });
}

class FakeAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  sampleRate = 24000;
  destination = {};
  startedBuffers: Float32Array[] = [];

  createAnalyser() {
    return {
      fftSize: 256,
      frequencyBinCount: 128,
      connect: vi.fn(),
      disconnect: vi.fn(),
      getByteFrequencyData: vi.fn(),
    };
  }

  createBuffer(_channels: number, length: number, sampleRate: number) {
    const channelData = new Float32Array(length);
    return {
      duration: length / sampleRate,
      copyToChannel: (src: Float32Array) => {
        channelData.set(src);
      },
      _data: channelData,
    };
  }

  createBufferSource() {
    const listeners = new Set<() => void>();
    const node = {
      buffer: null as { _data?: Float32Array } | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      addEventListener: (_type: string, cb: () => void) => listeners.add(cb),
      start: () => {
        if (node.buffer?._data && node.buffer._data.length > 1) {
          this.startedBuffers.push(node.buffer._data);
        }
        window.setTimeout(() => {
          listeners.forEach(cb => cb());
        }, 15);
      },
      stop: () => {
        listeners.forEach(cb => cb());
      },
    };
    return node;
  }

  resume = vi.fn(async () => {
    this.state = 'running';
  });

  close = vi.fn(async () => {
    this.state = 'closed';
  });
}

describe('aiReadAloud', () => {
  let container: HTMLDivElement;
  let root: Root;
  let origAudioContext: typeof window.AudioContext | undefined;
  let origFetch: typeof globalThis.fetch;
  let origSpeechSynthesis: SpeechSynthesis | undefined;
  let origUtterance: typeof SpeechSynthesisUtterance | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.localStorage.removeItem(AI_AUTO_READ_STORAGE_KEY);
    origAudioContext = window.AudioContext;
    origFetch = globalThis.fetch;
    origSpeechSynthesis = window.speechSynthesis;
    origUtterance = (globalThis as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance }).SpeechSynthesisUtterance;
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    (window as { AudioContext?: typeof AudioContext }).AudioContext = origAudioContext;
    globalThis.fetch = origFetch;
    Object.defineProperty(window, 'speechSynthesis', { value: origSpeechSynthesis, configurable: true, writable: true });
    (globalThis as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance }).SpeechSynthesisUtterance = origUtterance;
    vi.restoreAllMocks();
  });

  it('cleans markdown, code blocks and URLs before read-aloud', () => {
    const cleaned = formatReadAloudText('### 概览\n**订单 SO-100** 已完成。\n```ts\nconst secret = 1;\n```\n详见 [报告](https://example.com/a)');
    expect(cleaned).toContain('概览');
    expect(cleaned).toContain('订单 SO-100 已完成');
    expect(cleaned).toContain('报告');
    expect(cleaned).not.toContain('const secret');
    expect(cleaned).not.toContain('https://');
  });

  it('streams Doubao NDJSON PCM16 chunks and clears activeId when playback drains', async () => {
    const fakeCtx = new FakeAudioContext();
    (window as unknown as { AudioContext: unknown }).AudioContext = function MockAudioContext() {
      return fakeCtx;
    };

    // 4 samples of PCM16 little-endian (8 bytes)
    const pcmBase64 = window.btoa('\x00\x10\x00\x20\x00\x10\x00\x00');
    const fetchMock = vi.fn(async () => new Response(createNdjsonStream([
      JSON.stringify({ type: 'meta', sampleRate: 24000, chunks: 1 }),
      JSON.stringify({ type: 'audio', audio: pcmBase64 }),
      JSON.stringify({ type: 'done' }),
    ]), { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    let ctrl!: AiReadAloudController;
    function Harness() {
      ctrl = useAiReadAloud({ workspaceId: 'ws-1', scope: 's-1' });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    expect(ctrl.autoRead).toBe(true);

    await act(async () => {
      ctrl.primeFromUserGesture();
      await ctrl.speak('msg-1', '今天共有 3 张订单待审批。', { auto: true });
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/mist/workspaces/ws-1/voice/read-aloud');
    expect(fakeCtx.startedBuffers.length).toBe(1);
    expect(ctrl.activeId).toBeNull();
    expect(ctrl.loadingId).toBeNull();
  });

  it('falls back to browser speechSynthesis when server returns 503', async () => {
    const fakeCtx = new FakeAudioContext();
    (window as unknown as { AudioContext: unknown }).AudioContext = function MockAudioContext() {
      return fakeCtx;
    };

    const spoken: string[] = [];
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: SpeechSynthesisVoice | null = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) { this.text = text; }
    }
    (globalThis as unknown as { SpeechSynthesisUtterance: unknown }).SpeechSynthesisUtterance = FakeUtterance;
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        cancel: vi.fn(),
        getVoices: () => [],
        speak: vi.fn((u: FakeUtterance) => {
          spoken.push(u.text);
          u.onstart?.();
          u.onend?.();
        }),
      },
    });

    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'VOICE_NOT_CONFIGURED' } }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch;

    let ctrl!: AiReadAloudController;
    function Harness() {
      ctrl = useAiReadAloud({ workspaceId: 'ws-1', scope: 's-1' });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    await act(async () => {
      await ctrl.speak('msg-fallback', '**已为你核对完毕**。');
    });

    expect(spoken).toEqual(['已为你核对完毕。']);
    expect(ctrl.activeId).toBeNull();
  });

  it('syncs autoRead toggle across instances and suppresses playback during live voice call', async () => {
    let left!: AiReadAloudController;
    let right!: AiReadAloudController;
    let setSuppressed!: React.Dispatch<React.SetStateAction<boolean>>;

    function Harness() {
      const [suppressed, setSup] = React.useState(false);
      setSuppressed = setSup;
      left = useAiReadAloud({ workspaceId: 'ws-1', scope: 'left', suppressed });
      right = useAiReadAloud({ workspaceId: 'ws-1', scope: 'right' });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    expect(left.autoRead).toBe(true);
    expect(right.autoRead).toBe(true);

    await act(async () => {
      left.toggleAutoRead();
    });

    expect(left.autoRead).toBe(false);
    expect(right.autoRead).toBe(false);
    expect(window.localStorage.getItem(AI_AUTO_READ_STORAGE_KEY)).toBe('0');

    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await act(async () => {
      setSuppressed(true);
    });
    await act(async () => {
      await left.speak('msg-suppressed', '正在通话时不朗读', { auto: true });
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no-ops auto read cleanly in headless jsdom without AudioContext or speechSynthesis', async () => {
    (window as { AudioContext?: typeof AudioContext }).AudioContext = undefined;
    Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true, writable: true });
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    let ctrl!: AiReadAloudController;
    function Harness() {
      ctrl = useAiReadAloud({ workspaceId: 'ws-1', scope: 's-headless' });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });
    await act(async () => {
      await ctrl.speak('msg-auto', '单测环境不发多余网络请求', { auto: true });
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
