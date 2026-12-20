import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localSttService } from './localSttService';

describe('localSttService cleanup and resilience', () => {
  const stopBridge = vi.fn(async () => ({ ok: true }));
  const finishBridge = vi.fn(async () => ({ ok: true, text: 'final text' }));
  const pushPcmBridge = vi.fn(async () => ({ ok: true, text: 'partial' }));
  const prepareBridge = vi.fn(async () => ({ ok: true }));
  const startBridge = vi.fn(async () => ({ ok: true, sessionId: 'stt-1' }));

  beforeEach(() => {
    stopBridge.mockReset().mockResolvedValue({ ok: true });
    finishBridge.mockReset().mockResolvedValue({ ok: true, text: 'final text' });
    pushPcmBridge.mockReset().mockResolvedValue({ ok: true, text: 'partial' });
    prepareBridge.mockReset().mockResolvedValue({ ok: true });
    startBridge.mockReset().mockResolvedValue({ ok: true, sessionId: 'stt-1' });
    vi.stubGlobal('window', {
      bambookLocalSTT: {
        prepare: prepareBridge,
        start: startBridge,
        pushPcm: pushPcmBridge,
        finish: finishBridge,
        stop: stopBridge,
      },
    });
  });

  afterEach(async () => {
    await localSttService.cancel().catch(() => undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('stops native STT session when getUserMedia fails during start', async () => {
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockRejectedValue(new Error('Permission denied')),
      },
    });
    const onStatus = vi.fn();

    await expect(localSttService.start({ onPartial: vi.fn(), onFinal: vi.fn(), onStatus }))
      .rejects.toThrow('Permission denied');

    expect(stopBridge).toHaveBeenCalledWith('stt-1');
    expect(localSttService.isRecording).toBe(false);
    expect(onStatus).toHaveBeenCalledWith('error', 'Permission denied');
  });

  it('stops tracks and native STT session when AudioContext initialization throws', async () => {
    const trackStop = vi.fn();
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: trackStop }] }),
      },
    });
    vi.stubGlobal('window', {
      ...(window as any),
      AudioContext: class {
        constructor() {
          throw new Error('AudioContext failed');
        }
      },
    });

    await expect(localSttService.start({ onPartial: vi.fn(), onFinal: vi.fn() }))
      .rejects.toThrow('AudioContext failed');

    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(stopBridge).toHaveBeenCalledWith('stt-1');
  });

  it('catches tail pushPcm failure and still guarantees finish and audioContext.close', async () => {
    const close = vi.fn(async () => undefined);
    const disconnect = vi.fn();
    const trackStop = vi.fn();
    let audioHandler: ((event: any) => void) | null = null;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: trackStop }] }),
      },
    });
    vi.stubGlobal('window', {
      ...(window as any),
      AudioContext: class {
        sampleRate = 16000;
        destination = {};
        createMediaStreamSource = () => ({ connect: vi.fn(), disconnect });
        createScriptProcessor = () => ({
          connect: vi.fn(),
          disconnect,
          set onaudioprocess(fn: any) { audioHandler = fn; },
          get onaudioprocess() { return audioHandler; },
        });
        close = close;
      },
    });
    pushPcmBridge.mockRejectedValueOnce(new Error('tail push boom'));
    const onStatus = vi.fn();
    const onFinal = vi.fn();

    await localSttService.start({ onPartial: vi.fn(), onFinal, onStatus });
    audioHandler?.({ inputBuffer: { getChannelData: () => new Float32Array(128) } });

    const text = await localSttService.stop({ onFinal, onStatus });

    expect(text).toBe('final text');
    expect(finishBridge).toHaveBeenCalledWith('stt-1');
    expect(close).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledWith('error', 'tail push boom');
    expect(onFinal).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalledWith('idle');
  });

  it('closes audioContext even when finish rejects during stop', async () => {
    const close = vi.fn(async () => undefined);
    const disconnect = vi.fn();

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }),
      },
    });
    vi.stubGlobal('window', {
      ...(window as any),
      AudioContext: class {
        sampleRate = 16000;
        destination = {};
        createMediaStreamSource = () => ({ connect: vi.fn(), disconnect });
        createScriptProcessor = () => ({ connect: vi.fn(), disconnect, onaudioprocess: null });
        close = close;
      },
    });
    finishBridge.mockRejectedValueOnce(new Error('finish boom'));

    await localSttService.start({ onPartial: vi.fn(), onFinal: vi.fn() });
    await expect(localSttService.stop()).rejects.toThrow('finish boom');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite pushChunk error with onFinal or idle during stop', async () => {
    const close = vi.fn(async () => undefined);
    const disconnect = vi.fn();
    let audioHandler: ((event: any) => void) | null = null;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }),
      },
    });
    vi.stubGlobal('window', {
      ...(window as any),
      AudioContext: class {
        sampleRate = 16000;
        destination = {};
        createMediaStreamSource = () => ({ connect: vi.fn(), disconnect });
        createScriptProcessor = () => ({
          connect: vi.fn(),
          disconnect,
          set onaudioprocess(fn: any) { audioHandler = fn; },
          get onaudioprocess() { return audioHandler; },
        });
        close = close;
      },
    });

    pushPcmBridge.mockResolvedValueOnce({ ok: false, error: 'chunk boom' });
    const onStatus = vi.fn();
    const onFinal = vi.fn();

    await localSttService.start({ onPartial: vi.fn(), onFinal, onStatus });
    // Trigger one full chunk (>= 7680 samples at 16kHz) so pushChunk runs and settles with error BEFORE stop()
    audioHandler?.({ inputBuffer: { getChannelData: () => new Float32Array(8000) } });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    const text = await localSttService.stop({ onFinal, onStatus });
    expect(text).toBe('final text');
    expect(onStatus).toHaveBeenCalledWith('error', 'chunk boom');
    expect(onStatus).not.toHaveBeenCalledWith('stopping', expect.anything());
    expect(onStatus).not.toHaveBeenCalledWith('idle');
    expect(onStatus.mock.calls.at(-1)).toEqual(['error', 'chunk boom']);
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('treats tail pushPcm { ok: false } response as error and preserves error state during stop', async () => {
    const close = vi.fn(async () => undefined);
    const disconnect = vi.fn();
    let audioHandler: ((event: any) => void) | null = null;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }),
      },
    });
    vi.stubGlobal('window', {
      ...(window as any),
      AudioContext: class {
        sampleRate = 16000;
        destination = {};
        createMediaStreamSource = () => ({ connect: vi.fn(), disconnect });
        createScriptProcessor = () => ({
          connect: vi.fn(),
          disconnect,
          set onaudioprocess(fn: any) { audioHandler = fn; },
          get onaudioprocess() { return audioHandler; },
        });
        close = close;
      },
    });

    pushPcmBridge.mockResolvedValueOnce({ ok: false, error: 'tail not ok' });
    const onStatus = vi.fn();
    const onFinal = vi.fn();

    await localSttService.start({ onPartial: vi.fn(), onFinal, onStatus });
    audioHandler?.({ inputBuffer: { getChannelData: () => new Float32Array(128) } });

    const text = await localSttService.stop({ onFinal, onStatus });
    expect(text).toBe('final text');
    expect(finishBridge).toHaveBeenCalledWith('stt-1');
    expect(close).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledWith('error', 'tail not ok');
    expect(onFinal).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalledWith('idle');
  });

  it('tears down late stream and native session when cancelled while getUserMedia is pending', async () => {
    const trackStop = vi.fn();
    const close = vi.fn(async () => undefined);
    let resolveMedia!: (stream: unknown) => void;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(() => new Promise(resolve => { resolveMedia = resolve; })),
      },
    });
    vi.stubGlobal('window', {
      ...(window as any),
      AudioContext: class {
        sampleRate = 16000;
        destination = {};
        createMediaStreamSource = vi.fn();
        createScriptProcessor = vi.fn();
        close = close;
      },
    });

    const onStatus = vi.fn();
    const startPromise = localSttService.start({ onPartial: vi.fn(), onFinal: vi.fn(), onStatus });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    await localSttService.cancel();
    resolveMedia({ getTracks: () => [{ stop: trackStop }] });
    await startPromise;

    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(stopBridge).toHaveBeenCalledWith('stt-1');
    expect(localSttService.isRecording).toBe(false);
    expect(onStatus).not.toHaveBeenCalledWith('recording', expect.anything());
  });

  it('tears down a superseded start attempt when a newer start wins', async () => {
    const trackStop1 = vi.fn();
    const trackStop2 = vi.fn();
    const close = vi.fn(async () => undefined);
    const disconnect = vi.fn();
    const mediaResolvers: Array<(s: unknown) => void> = [];
    let startCalls = 0;

    startBridge.mockImplementation(async () => ({ ok: true, sessionId: `stt-${++startCalls}` }));
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(() => new Promise(resolve => { mediaResolvers.push(resolve); })),
      },
    });
    vi.stubGlobal('window', {
      ...(window as any),
      AudioContext: class {
        sampleRate = 16000;
        destination = {};
        createMediaStreamSource = () => ({ connect: vi.fn(), disconnect });
        createScriptProcessor = () => ({ connect: vi.fn(), disconnect, onaudioprocess: null });
        close = close;
      },
    });

    const p1 = localSttService.start({ onPartial: vi.fn(), onFinal: vi.fn() });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const p2 = localSttService.start({ onPartial: vi.fn(), onFinal: vi.fn() });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    mediaResolvers[1]({ getTracks: () => [{ stop: trackStop2 }] });
    await p2;
    expect(localSttService.isRecording).toBe(true);

    mediaResolvers[0]({ getTracks: () => [{ stop: trackStop1 }] });
    await p1;

    expect(trackStop1).toHaveBeenCalledTimes(1);
    expect(stopBridge).toHaveBeenCalledWith('stt-1');
    expect(trackStop2).not.toHaveBeenCalled();
    expect(localSttService.isRecording).toBe(true);
  });
});
