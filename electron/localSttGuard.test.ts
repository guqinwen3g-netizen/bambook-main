import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    bindWebContentsSttCleanup,
    LOCAL_STT_DEFAULT_SAMPLE_RATE,
    LOCAL_STT_IDLE_TIMEOUT_MS,
    LOCAL_STT_MAX_PCM_BYTE_LENGTH,
    LocalSttSessionManager,
    shouldCleanupSttOnNavigation,
    validateLocalSttPcmInput,
    validateLocalSttSampleRate,
    type LocalSttRecognizerConfig,
    type SherpaOnlineRecognizer,
    type SherpaOnlineStream,
} from './localSttGuard';

type MockStream = SherpaOnlineStream & {
    id: number;
    acceptWaveform: ReturnType<typeof vi.fn<SherpaOnlineStream['acceptWaveform']>>;
    inputFinished: ReturnType<typeof vi.fn<SherpaOnlineStream['inputFinished']>>;
    free: ReturnType<typeof vi.fn<SherpaOnlineStream['free']>>;
};

type MockRecognizer = SherpaOnlineRecognizer & {
    id: number;
    streams: MockStream[];
    createStream: ReturnType<typeof vi.fn<() => MockStream>>;
    isReady: ReturnType<typeof vi.fn<SherpaOnlineRecognizer['isReady']>>;
    decode: ReturnType<typeof vi.fn<SherpaOnlineRecognizer['decode']>>;
    isEndpoint: ReturnType<typeof vi.fn<SherpaOnlineRecognizer['isEndpoint']>>;
    reset: ReturnType<typeof vi.fn<SherpaOnlineRecognizer['reset']>>;
    getResult: ReturnType<typeof vi.fn<SherpaOnlineRecognizer['getResult']>>;
    free: ReturnType<typeof vi.fn<SherpaOnlineRecognizer['free']>>;
};

function createRecognizerHarness(callLog: string[] = []) {
    let nextRecognizerId = 1;
    let nextStreamId = 1;
    const recognizers: MockRecognizer[] = [];

    const createRecognizer = vi.fn((_config: LocalSttRecognizerConfig): MockRecognizer => {
        const recId = nextRecognizerId++;
        const streams: MockStream[] = [];
        const recognizer: MockRecognizer = {
            id: recId,
            streams,
            createStream: vi.fn((): MockStream => {
                const streamId = nextStreamId++;
                callLog.push(`rec#${recId}.createStream->stream#${streamId}`);
                const stream: MockStream = {
                    id: streamId,
                    acceptWaveform: vi.fn<SherpaOnlineStream['acceptWaveform']>(),
                    inputFinished: vi.fn<SherpaOnlineStream['inputFinished']>(),
                    free: vi.fn<SherpaOnlineStream['free']>(() => {
                        callLog.push(`stream#${streamId}.free`);
                    }),
                };
                streams.push(stream);
                return stream;
            }),
            isReady: vi.fn<SherpaOnlineRecognizer['isReady']>(() => false),
            decode: vi.fn<SherpaOnlineRecognizer['decode']>(),
            isEndpoint: vi.fn<SherpaOnlineRecognizer['isEndpoint']>(() => false),
            reset: vi.fn<SherpaOnlineRecognizer['reset']>(),
            getResult: vi.fn<SherpaOnlineRecognizer['getResult']>(() => ({ text: '你好世界', is_final: false })),
            free: vi.fn<SherpaOnlineRecognizer['free']>(() => {
                callLog.push(`rec#${recId}.free`);
            }),
        };
        callLog.push(`createRecognizer->rec#${recId}`);
        recognizers.push(recognizer);
        return recognizer;
    });

    return { createRecognizer, recognizers, callLog };
}

function makeConfig(overrides: Partial<LocalSttRecognizerConfig> = {}): LocalSttRecognizerConfig {
    return {
        modelDir: '/opt/bambook/models/stt/paraformer-zh-en-int8',
        encoder: '/opt/bambook/models/stt/paraformer-zh-en-int8/encoder.int8.onnx',
        decoder: '/opt/bambook/models/stt/paraformer-zh-en-int8/decoder.int8.onnx',
        tokens: '/opt/bambook/models/stt/paraformer-zh-en-int8/tokens.txt',
        sampleRate: LOCAL_STT_DEFAULT_SAMPLE_RATE,
        ...overrides,
    };
}

function makePcmBuffer(samples: number[]): ArrayBuffer {
    const f32 = new Float32Array(samples);
    return f32.buffer.slice(0);
}

describe('Local STT guard — PCM validation, singleton reuse & native lifecycle cleanup', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    describe('PCM & sampleRate boundary validation', () => {
        it('accepts valid 4-byte aligned ArrayBuffer/views and legal sample rates [8000..48000]', () => {
            for (const rate of [8000, 16000, 24000, 44100, 48000]) {
                expect(validateLocalSttSampleRate(rate)).toEqual({ ok: true, sampleRate: rate });
            }

            const abResult = validateLocalSttPcmInput({
                sessionId: 'stt-1',
                pcm: makePcmBuffer([0.25, -0.5, 0.75, 1.0]),
                sampleRate: 16000,
            });
            expect(abResult.ok).toBe(true);
            if (abResult.ok) {
                expect(abResult.samples.length).toBe(4);
                expect(abResult.samples[0]).toBeCloseTo(0.25);
                expect(abResult.samples[1]).toBeCloseTo(-0.5);
                expect(abResult.byteLength).toBe(16);
            }

            // Uint8Array with non-4-byte byteOffset must NOT throw RangeError and must preserve float values
            const raw = new Uint8Array(1 + 8);
            const expectedBytes = new Uint8Array(new Float32Array([0.5, -0.25]).buffer);
            raw.set(expectedBytes, 1);
            const unalignedOffsetView = new Uint8Array(raw.buffer, 1, 8);
            const viewResult = validateLocalSttPcmInput({
                sessionId: 'stt-2',
                pcm: unalignedOffsetView,
                sampleRate: 16000,
            });
            expect(viewResult.ok).toBe(true);
            if (viewResult.ok) {
                expect(Array.from(viewResult.samples)).toEqual([0.5, -0.25]);
            }
        });

        it('rejects non-4-byte aligned buffers, empty buffers, oversized frames, and SharedArrayBuffer without throwing RangeError', () => {
            // Non-4-byte aligned lengths
            for (const len of [1, 2, 3, 5, 6, 7, 10, 15]) {
                const res = validateLocalSttPcmInput({
                    sessionId: 'stt-1',
                    pcm: new ArrayBuffer(len),
                    sampleRate: 16000,
                });
                expect(res.ok, `byteLength=${len}`).toBe(false);
            }

            // Empty ArrayBuffer & empty view
            expect(validateLocalSttPcmInput({ sessionId: 'stt-1', pcm: new ArrayBuffer(0), sampleRate: 16000 }).ok).toBe(false);
            expect(validateLocalSttPcmInput({ sessionId: 'stt-1', pcm: new Uint8Array(0), sampleRate: 16000 }).ok).toBe(false);

            // Detached ArrayBuffer (byteLength becomes 0)
            const detached = new ArrayBuffer(16);
            structuredClone(detached, { transfer: [detached] });
            expect(validateLocalSttPcmInput({ sessionId: 'stt-1', pcm: detached, sampleRate: 16000 }).ok).toBe(false);

            // Exceeds max frame byte limit (4 MiB + 4 bytes)
            const oversized = new ArrayBuffer(LOCAL_STT_MAX_PCM_BYTE_LENGTH + 4);
            expect(validateLocalSttPcmInput({ sessionId: 'stt-1', pcm: oversized, sampleRate: 16000 }).ok).toBe(false);
            // Exact max limit is accepted
            expect(
                validateLocalSttPcmInput(
                    { sessionId: 'stt-1', pcm: new ArrayBuffer(16), sampleRate: 16000 },
                    { maxByteLength: 16 },
                ).ok,
            ).toBe(true);
            expect(
                validateLocalSttPcmInput(
                    { sessionId: 'stt-1', pcm: new ArrayBuffer(20), sampleRate: 16000 },
                    { maxByteLength: 16 },
                ).ok,
            ).toBe(false);

            // SharedArrayBuffer rejected
            const sab = new SharedArrayBuffer(16);
            expect(validateLocalSttPcmInput({ sessionId: 'stt-1', pcm: sab, sampleRate: 16000 }).ok).toBe(false);
            expect(validateLocalSttPcmInput({ sessionId: 'stt-1', pcm: new Uint8Array(sab), sampleRate: 16000 }).ok).toBe(false);

            // Non-binary payloads rejected
            for (const badPcm of [null, undefined, 'abcd', [0, 0, 0, 0], { byteLength: 16 }, 1234]) {
                expect(validateLocalSttPcmInput({ sessionId: 'stt-1', pcm: badPcm, sampleRate: 16000 }).ok).toBe(false);
            }
        });

        it('rejects invalid sampleRate values and never invokes native acceptWaveform', () => {
            const { createRecognizer, recognizers } = createRecognizerHarness();
            const manager = new LocalSttSessionManager({ createRecognizer });
            const started = manager.startSession(1, makeConfig());
            expect(started.ok).toBe(true);
            const stream = recognizers[0].streams[0];

            const badRates: unknown[] = [
                0,
                -1,
                -16000,
                7999,
                48001,
                96000,
                16000.5,
                Number.NaN,
                Infinity,
                -Infinity,
                '16000',
                null,
                undefined,
                true,
            ];

            for (const sampleRate of badRates) {
                const res = manager.pushPcm(1, {
                    sessionId: started.sessionId,
                    pcm: makePcmBuffer([0.1, 0.2]),
                    sampleRate,
                });
                expect(res.ok, `sampleRate=${String(sampleRate)}`).toBe(false);
            }

            // Misaligned buffer also returns structured error and never touches C++ acceptWaveform
            const unalignedRes = manager.pushPcm(1, {
                sessionId: started.sessionId,
                pcm: new ArrayBuffer(6),
                sampleRate: 16000,
            });
            expect(unalignedRes.ok).toBe(false);
            expect(stream.acceptWaveform).not.toHaveBeenCalled();

            manager.dispose();
        });
    });

    describe('Singleton recognizer reuse & refcounted retirement', () => {
        it('reuses a single SherpaOnlineRecognizer across sessions and only frees streams per session', () => {
            const callLog: string[] = [];
            const { createRecognizer, recognizers } = createRecognizerHarness(callLog);
            const manager = new LocalSttSessionManager({ createRecognizer });

            const s1 = manager.startSession(1, makeConfig());
            expect(s1.ok).toBe(true);
            expect(createRecognizer).toHaveBeenCalledTimes(1);

            const pushRes = manager.pushPcm(1, {
                sessionId: s1.sessionId,
                pcm: makePcmBuffer([0.1, 0.2, 0.3, 0.4]),
                sampleRate: 16000,
            });
            expect(pushRes.ok).toBe(true);
            expect(pushRes.text).toBe('你好世界');

            const finRes = manager.finishSession(1, s1.sessionId);
            expect(finRes).toEqual({ ok: true, text: '你好世界', isFinal: true });
            expect(recognizers[0].streams[0].free).toHaveBeenCalledTimes(1);
            expect(recognizers[0].free).not.toHaveBeenCalled();

            // Second session with canonicalized identical model path reuses singleton recognizer
            const s2 = manager.startSession(1, makeConfig({
                modelDir: '/opt/bambook/models/stt/paraformer-zh-en-int8/',
                encoder: '/opt/bambook/models/stt/./paraformer-zh-en-int8/encoder.int8.onnx',
            }));
            expect(s2.ok).toBe(true);
            expect(createRecognizer).toHaveBeenCalledTimes(1);
            expect(recognizers[0].createStream).toHaveBeenCalledTimes(2);

            // Dispose frees active streams BEFORE freeing the singleton recognizer (no UAF)
            manager.dispose();
            expect(recognizers[0].streams[1].free).toHaveBeenCalledTimes(1);
            expect(recognizers[0].free).toHaveBeenCalledTimes(1);
            const streamFreeIdx = callLog.indexOf('stream#2.free');
            const recFreeIdx = callLog.indexOf('rec#1.free');
            expect(streamFreeIdx).toBeGreaterThan(-1);
            expect(recFreeIdx).toBeGreaterThan(streamFreeIdx);

            // Double dispose is idempotent (no native double-free)
            manager.dispose();
            expect(recognizers[0].free).toHaveBeenCalledTimes(1);
        });

        it('defers freeing a retired recognizer until its active streams finish (prevents C++ use-after-free)', () => {
            const { createRecognizer, recognizers } = createRecognizerHarness();
            const manager = new LocalSttSessionManager({ createRecognizer });

            const s1 = manager.startSession(1, makeConfig({ sampleRate: 16000 }));
            expect(s1.ok).toBe(true);
            expect(createRecognizer).toHaveBeenCalledTimes(1);

            // Start a second session with a different sample rate -> creates rec#2, retires rec#1
            const s2 = manager.startSession(2, makeConfig({ sampleRate: 8000 }));
            expect(s2.ok).toBe(true);
            expect(createRecognizer).toHaveBeenCalledTimes(2);

            // rec#1 MUST NOT be freed yet because s1 still holds a stream from rec#1
            expect(recognizers[0].free).not.toHaveBeenCalled();

            // Once s1 stops, stream#1 is freed and retired rec#1 is immediately freed
            manager.stopSession(1, s1.sessionId);
            expect(recognizers[0].streams[0].free).toHaveBeenCalledTimes(1);
            expect(recognizers[0].free).toHaveBeenCalledTimes(1);

            // rec#2 remains alive until dispose
            expect(recognizers[1].free).not.toHaveBeenCalled();
            manager.dispose();
            expect(recognizers[1].streams[0].free).toHaveBeenCalledTimes(1);
            expect(recognizers[1].free).toHaveBeenCalledTimes(1);
        });
    });

    describe('Concurrency cap, owner isolation, idle timeout & lifecycle cleanup', () => {
        it('enforces per-webContents concurrency limit and isolates sessions across owners', () => {
            const { createRecognizer, recognizers } = createRecognizerHarness();
            const manager = new LocalSttSessionManager({
                createRecognizer,
                maxSessionsPerWebContents: 2,
                maxTotalSessions: 3,
            });

            const a1 = manager.startSession(10, makeConfig());
            const a2 = manager.startSession(10, makeConfig());
            const a3 = manager.startSession(10, makeConfig());
            expect(a1.ok).toBe(true);
            expect(a2.ok).toBe(true);
            expect(a3.ok).toBe(false);
            expect(manager.getActiveSessionCount(10)).toBe(2);

            // Another webContents can still open up to global maxTotalSessions
            const b1 = manager.startSession(20, makeConfig());
            const b2 = manager.startSession(20, makeConfig());
            expect(b1.ok).toBe(true);
            expect(b2.ok).toBe(false); // hits global cap = 3

            // Owner 20 cannot push, finish, or stop owner 10's session
            expect(
                manager.pushPcm(20, { sessionId: a1.sessionId, pcm: makePcmBuffer([0.1]), sampleRate: 16000 }).ok,
            ).toBe(false);
            expect(manager.finishSession(20, a1.sessionId).ok).toBe(false);
            manager.stopSession(20, a1.sessionId);
            expect(manager.getActiveSessionCount(10)).toBe(2);

            // Even if inputFinished throws on finishSession, native stream is still freed in finally
            recognizers[0].streams[0].inputFinished.mockImplementationOnce(() => {
                throw new Error('native decode crash');
            });
            const crashedFinish = manager.finishSession(10, a1.sessionId);
            expect(crashedFinish.ok).toBe(false);
            expect(recognizers[0].streams[0].free).toHaveBeenCalledTimes(1);
            expect(manager.getActiveSessionCount(10)).toBe(1);

            manager.dispose();
        });

        it('reclaims idle sessions automatically after timeout and only refreshes timer on valid PCM push', () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-12-13T00:00:00Z'));

            const { createRecognizer, recognizers } = createRecognizerHarness();
            const manager = new LocalSttSessionManager({
                createRecognizer,
                idleTimeoutMs: LOCAL_STT_IDLE_TIMEOUT_MS,
            });

            const started = manager.startSession(7, makeConfig());
            expect(started.ok).toBe(true);
            const stream = recognizers[0].streams[0];

            // Advance 90s and push valid PCM -> resets 120s idle clock
            vi.advanceTimersByTime(90_000);
            expect(manager.getActiveSessionCount(7)).toBe(1);
            expect(
                manager.pushPcm(7, { sessionId: started.sessionId, pcm: makePcmBuffer([0.2, 0.3]), sampleRate: 16000 }).ok,
            ).toBe(true);

            // Advance another 90s (total 180s since start, 90s since last valid push) -> still alive
            vi.advanceTimersByTime(90_000);
            expect(manager.getActiveSessionCount(7)).toBe(1);
            expect(stream.free).not.toHaveBeenCalled();

            // Invalid PCM push must NOT extend the idle timeout
            expect(
                manager.pushPcm(7, { sessionId: started.sessionId, pcm: new ArrayBuffer(5), sampleRate: 16000 }).ok,
            ).toBe(false);

            // Advance remaining 30s -> 120s since last valid push -> auto-reclaimed!
            vi.advanceTimersByTime(30_000);
            expect(stream.free).toHaveBeenCalledTimes(1);
            expect(manager.getActiveSessionCount(7)).toBe(0);
            // Recognizer singleton remains reusable after idle stream cleanup
            expect(recognizers[0].free).not.toHaveBeenCalled();

            manager.dispose();
        });

        it('cleans up webContents sessions on cross-document did-start-navigation, destroyed, render-process-gone, and closed (preserving SPA in-page nav)', () => {
            expect(shouldCleanupSttOnNavigation({ isMainFrame: true, isSameDocument: false })).toBe(true);
            expect(shouldCleanupSttOnNavigation({ isMainFrame: true, isSameDocument: true })).toBe(false);
            expect(shouldCleanupSttOnNavigation({ isMainFrame: false, isSameDocument: false })).toBe(false);
            expect(shouldCleanupSttOnNavigation(undefined)).toBe(true);

            const { createRecognizer, recognizers } = createRecognizerHarness();
            const manager = new LocalSttSessionManager({ createRecognizer });

            const wc1 = Object.assign(new EventEmitter(), { id: 101 });
            const win1 = new EventEmitter();
            bindWebContentsSttCleanup(wc1, win1, manager);

            const s1 = manager.startSession(101, makeConfig());
            const otherOwner = manager.startSession(202, makeConfig());
            expect(s1.ok && otherOwner.ok).toBe(true);

            // In-page SPA navigation does NOT destroy active dictation
            wc1.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
            expect(manager.getActiveSessionCount(101)).toBe(1);

            // Subframe navigation does NOT destroy main-frame dictation
            wc1.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
            expect(manager.getActiveSessionCount(101)).toBe(1);

            // Full page reload / cross-document main-frame navigation DOES reclaim owner 101 streams
            wc1.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
            expect(manager.getActiveSessionCount(101)).toBe(0);
            expect(recognizers[0].streams[0].free).toHaveBeenCalledTimes(1);
            // Other webContents (202) unaffected
            expect(manager.getActiveSessionCount(202)).toBe(1);

            // Test destroyed cleanup even if accessing wc.id afterwards would throw
            const wc2 = new EventEmitter() as EventEmitter & { id: number };
            let destroyed = false;
            Object.defineProperty(wc2, 'id', {
                get() {
                    if (destroyed) throw new Error('Object has been destroyed');
                    return 303;
                },
            });
            const win2 = new EventEmitter();
            bindWebContentsSttCleanup(wc2, win2, manager);

            const s3 = manager.startSession(303, makeConfig());
            expect(s3.ok).toBe(true);
            destroyed = true;
            expect(() => wc2.emit('destroyed')).not.toThrow();
            expect(manager.getActiveSessionCount(303)).toBe(0);

            // Test window closed cleanup
            const s4 = manager.startSession(101, makeConfig());
            expect(s4.ok).toBe(true);
            win1.emit('closed');
            expect(manager.getActiveSessionCount(101)).toBe(0);

            // Test render-process-gone cleanup
            const s5 = manager.startSession(101, makeConfig());
            expect(s5.ok).toBe(true);
            wc1.emit('render-process-gone', {}, { reason: 'crashed' });
            expect(manager.getActiveSessionCount(101)).toBe(0);

            manager.dispose();
        });
    });
});
