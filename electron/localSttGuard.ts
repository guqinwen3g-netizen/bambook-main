import crypto from 'node:crypto';
import path from 'node:path';
import { types as utilTypes } from 'node:util';

export const LOCAL_STT_DEFAULT_SAMPLE_RATE = 16000;
export const LOCAL_STT_MIN_SAMPLE_RATE = 8000;
export const LOCAL_STT_MAX_SAMPLE_RATE = 48000;
export const LOCAL_STT_MAX_PCM_BYTE_LENGTH = 4 * 1024 * 1024; // 4 MiB per push frame
export const LOCAL_STT_MAX_SESSIONS_PER_WEBCONTENTS = 2;
export const LOCAL_STT_MAX_TOTAL_SESSIONS = 8;
export const LOCAL_STT_IDLE_TIMEOUT_MS = 2 * 60 * 1000; // 2 minutes without PCM push

const MAX_SESSION_ID_LENGTH = 128;

export type SherpaOnlineStream = {
    acceptWaveform: (sampleRate: number, samples: Float32Array) => void;
    inputFinished: () => void;
    free: () => void;
};

export type SherpaOnlineRecognizer = {
    createStream: () => SherpaOnlineStream;
    isReady: (stream: SherpaOnlineStream) => boolean;
    decode: (stream: SherpaOnlineStream) => void;
    isEndpoint: (stream: SherpaOnlineStream) => boolean;
    reset: (stream: SherpaOnlineStream) => void;
    getResult: (stream: SherpaOnlineStream) => { text?: string; is_final?: boolean; is_eof?: boolean };
    free: () => void;
};

export type LocalSttRecognizerConfig = {
    modelDir: string;
    encoder: string;
    decoder: string;
    tokens: string;
    sampleRate: number;
};

export type LocalSttStartOutcome = {
    ok: boolean;
    sessionId?: string;
    sampleRate?: number;
    error?: string;
};

export type LocalSttPushOutcome = {
    ok: boolean;
    text?: string;
    isEndpoint?: boolean;
    isFinal?: boolean;
    error?: string;
};

export type LocalSttFinishOutcome = {
    ok: boolean;
    text?: string;
    isFinal?: boolean;
    error?: string;
};

export type ValidatedLocalSttPcmInput =
    | {
        ok: true;
        sessionId: string;
        samples: Float32Array;
        sampleRate: number;
        byteLength: number;
    }
    | {
        ok: false;
        error: string;
    };

const UNSAFE_LOCAL_ERROR_PATH = /(?:\/(?:Users|Applications|home|var|tmp|private|etc|usr|opt)\/|[A-Za-z]:\\|\\\\|\r|\n|\bat\s+\S+\s*\()/;

/**
 * Strips absolute filesystem paths, multiline native stack traces, and raw sherpa-onnx
 * internals before any STT error string crosses back to the renderer process.
 */
export function sanitizeLocalSttError(err: unknown, fallback: string): string {
    const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 160) return fallback;
    if (UNSAFE_LOCAL_ERROR_PATH.test(trimmed)) return fallback;
    if (/sherpa|onnx|c\+\+|std::|runtime_error|exception|errno|enoent|eacces|sigsegv|abort/i.test(trimmed)) return fallback;
    if (/^[\u4e00-\u9fffA-Za-z0-9\s：:，,。！？、（）()\-_/.]+$/.test(trimmed)) {
        return trimmed;
    }
    return fallback;
}

export function validateLocalSttSampleRate(
    sampleRate: unknown,
): { ok: true; sampleRate: number } | { ok: false; error: string } {
    if (
        typeof sampleRate !== 'number'
        || !Number.isFinite(sampleRate)
        || !Number.isInteger(sampleRate)
        || sampleRate < LOCAL_STT_MIN_SAMPLE_RATE
        || sampleRate > LOCAL_STT_MAX_SAMPLE_RATE
    ) {
        return {
            ok: false,
            error: `非法的采样率：需为 ${LOCAL_STT_MIN_SAMPLE_RATE}-${LOCAL_STT_MAX_SAMPLE_RATE} 之间的正整数`,
        };
    }
    return { ok: true, sampleRate };
}

/**
 * Strictly validates `stt:local-push-pcm` payload before constructing a Float32Array
 * or invoking native C++ `acceptWaveform`:
 * - Non-empty string `sessionId`
 * - Finite positive integer `sampleRate` in [8000, 48000]
 * - Non-empty `ArrayBuffer` (or `ArrayBuffer`-backed view, rejecting `SharedArrayBuffer`)
 * - 4-byte aligned (`byteLength > 0 && byteLength % 4 === 0`)
 * - Bounded frame size (`byteLength <= maxByteLength`, default 4 MiB)
 */
export function validateLocalSttPcmInput(
    payload: unknown,
    options: { maxByteLength?: number } = {},
): ValidatedLocalSttPcmInput {
    const maxByteLength = options.maxByteLength ?? LOCAL_STT_MAX_PCM_BYTE_LENGTH;
    try {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return { ok: false, error: '非法的 STT 音频负载' };
        }
        const record = payload as Record<string, unknown>;
        const rawSessionId = record.sessionId;
        if (
            typeof rawSessionId !== 'string'
            || rawSessionId.trim().length === 0
            || rawSessionId.length > MAX_SESSION_ID_LENGTH
        ) {
            return { ok: false, error: '缺少或非法的 STT sessionId' };
        }

        const rateCheck = validateLocalSttSampleRate(record.sampleRate);
        if (!rateCheck.ok) {
            return rateCheck;
        }

        const rawPcm = record.pcm;
        let samples: Float32Array;
        let byteLength: number;

        if (utilTypes.isArrayBuffer(rawPcm)) {
            byteLength = rawPcm.byteLength;
            if (byteLength <= 0) {
                return { ok: false, error: '非法的 PCM 音频数据：字节长度必须大于 0' };
            }
            if (byteLength > maxByteLength) {
                return { ok: false, error: `PCM 音频帧超过最大字节上限（${maxByteLength} 字节）` };
            }
            if (byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
                return { ok: false, error: '非法的 PCM 音频长度：字节长度必须为 4 的正整数倍' };
            }
            samples = new Float32Array(rawPcm);
        } else if (ArrayBuffer.isView(rawPcm)) {
            if (!utilTypes.isArrayBuffer(rawPcm.buffer)) {
                return { ok: false, error: '非法的 PCM 音频数据：不支持 SharedArrayBuffer' };
            }
            byteLength = rawPcm.byteLength;
            if (byteLength <= 0) {
                return { ok: false, error: '非法的 PCM 音频数据：字节长度必须大于 0' };
            }
            if (byteLength > maxByteLength) {
                return { ok: false, error: `PCM 音频帧超过最大字节上限（${maxByteLength} 字节）` };
            }
            if (byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
                return { ok: false, error: '非法的 PCM 音频长度：字节长度必须为 4 的正整数倍' };
            }
            if (rawPcm instanceof Float32Array) {
                samples = rawPcm;
            } else if (rawPcm.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0) {
                samples = new Float32Array(
                    rawPcm.buffer,
                    rawPcm.byteOffset,
                    byteLength / Float32Array.BYTES_PER_ELEMENT,
                );
            } else {
                const aligned = new Uint8Array(byteLength);
                aligned.set(new Uint8Array(rawPcm.buffer, rawPcm.byteOffset, byteLength));
                samples = new Float32Array(aligned.buffer);
            }
        } else {
            return { ok: false, error: '非法的 PCM 音频数据：需为 ArrayBuffer 或二进制视图' };
        }

        return {
            ok: true,
            sessionId: rawSessionId,
            samples,
            sampleRate: rateCheck.sampleRate,
            byteLength,
        };
    } catch {
        return { ok: false, error: '非法的 STT 音频负载' };
    }
}

export function buildLocalSttRecognizerKey(config: LocalSttRecognizerConfig): string {
    return JSON.stringify({
        modelDir: path.resolve(config.modelDir),
        encoder: path.resolve(config.encoder),
        decoder: path.resolve(config.decoder),
        tokens: path.resolve(config.tokens),
        sampleRate: config.sampleRate,
    });
}

/**
 * True when a `did-start-navigation` event tears down the main-frame renderer document
 * (hard reload or cross-document navigation), meaning any local STT sessions started by
 * that webContents are orphaned and must be reclaimed immediately.
 * In-page SPA navigations (`isSameDocument`/`isInPlace`) and subframe navigations keep
 * the main renderer alive and must not interrupt active dictation.
 */
export function shouldCleanupSttOnNavigation(
    details: { isMainFrame?: boolean; isSameDocument?: boolean; isInPlace?: boolean } | null | undefined,
): boolean {
    if (!details) return true;
    const isMainFrame = details.isMainFrame !== false;
    const isSameDocument = Boolean(details.isSameDocument ?? details.isInPlace);
    return isMainFrame && !isSameDocument;
}

type CachedRecognizerEntry = {
    key: string;
    recognizer: SherpaOnlineRecognizer;
    activeStreamCount: number;
    retired: boolean;
    freed: boolean;
};

type ManagedLocalSttSession = {
    sessionId: string;
    ownerId: number;
    recognizerEntry: CachedRecognizerEntry;
    stream: SherpaOnlineStream;
    createdAt: number;
    lastActivityAt: number;
    lastText: string;
    idleTimer: ReturnType<typeof setTimeout> | null;
};

export type LocalSttSessionManagerOptions = {
    createRecognizer: (config: LocalSttRecognizerConfig) => SherpaOnlineRecognizer;
    maxSessionsPerWebContents?: number;
    maxTotalSessions?: number;
    idleTimeoutMs?: number;
    maxPcmByteLength?: number;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
    generateSessionId?: () => string;
};

/**
 * Manages a singleton SherpaOnlineRecognizer (reused across sessions with identical
 * model path & sample rate), per-webContents bounded streams, idle-timeout reclamation,
 * and safe C++ stream/recognizer teardown without use-after-free or double-free.
 */
export class LocalSttSessionManager {
    private readonly createRecognizer: (config: LocalSttRecognizerConfig) => SherpaOnlineRecognizer;
    private readonly maxSessionsPerWebContents: number;
    private readonly maxTotalSessions: number;
    private readonly idleTimeoutMs: number;
    private readonly maxPcmByteLength: number;
    private readonly now: () => number;
    private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
    private readonly generateSessionId: () => string;

    private readonly sessions = new Map<string, ManagedLocalSttSession>();
    private recognizerEntry: CachedRecognizerEntry | null = null;
    private readonly retiredEntries = new Set<CachedRecognizerEntry>();

    constructor(options: LocalSttSessionManagerOptions) {
        this.createRecognizer = options.createRecognizer;
        this.maxSessionsPerWebContents = options.maxSessionsPerWebContents ?? LOCAL_STT_MAX_SESSIONS_PER_WEBCONTENTS;
        this.maxTotalSessions = options.maxTotalSessions ?? LOCAL_STT_MAX_TOTAL_SESSIONS;
        this.idleTimeoutMs = options.idleTimeoutMs ?? LOCAL_STT_IDLE_TIMEOUT_MS;
        this.maxPcmByteLength = options.maxPcmByteLength ?? LOCAL_STT_MAX_PCM_BYTE_LENGTH;
        this.now = options.now ?? (() => Date.now());
        this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
        this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
        this.generateSessionId = options.generateSessionId ?? (() => `stt-${crypto.randomUUID()}`);
    }

    private freeRecognizerEntry(entry: CachedRecognizerEntry): void {
        if (entry.freed) return;
        entry.freed = true;
        this.retiredEntries.delete(entry);
        if (this.recognizerEntry === entry) {
            this.recognizerEntry = null;
        }
        try {
            entry.recognizer.free();
        } catch {
            // Best-effort native cleanup.
        }
    }

    private getOrCreateRecognizerEntry(config: LocalSttRecognizerConfig): CachedRecognizerEntry {
        const key = buildLocalSttRecognizerKey(config);
        if (this.recognizerEntry && !this.recognizerEntry.freed && this.recognizerEntry.key === key) {
            return this.recognizerEntry;
        }

        const nextRecognizer = this.createRecognizer(config);
        const previous = this.recognizerEntry;
        if (previous && !previous.freed) {
            previous.retired = true;
            if (previous.activeStreamCount <= 0) {
                this.freeRecognizerEntry(previous);
            } else {
                this.retiredEntries.add(previous);
            }
        }

        const nextEntry: CachedRecognizerEntry = {
            key,
            recognizer: nextRecognizer,
            activeStreamCount: 0,
            retired: false,
            freed: false,
        };
        this.recognizerEntry = nextEntry;
        return nextEntry;
    }

    private armIdleTimer(session: ManagedLocalSttSession): void {
        if (session.idleTimer !== null) {
            this.clearTimer(session.idleTimer);
            session.idleTimer = null;
        }
        const scheduleFor = (delayMs: number) => {
            const timer = this.setTimer(() => {
                session.idleTimer = null;
                if (!this.sessions.has(session.sessionId)) return;
                const elapsed = this.now() - session.lastActivityAt;
                if (elapsed >= this.idleTimeoutMs) {
                    this.cleanupSession(session.sessionId);
                } else {
                    scheduleFor(Math.max(1, this.idleTimeoutMs - elapsed));
                }
            }, delayMs);
            (timer as NodeJS.Timeout | undefined)?.unref?.();
            session.idleTimer = timer;
        };
        scheduleFor(this.idleTimeoutMs);
    }

    private decodeSession(session: ManagedLocalSttSession): LocalSttPushOutcome {
        const recognizer = session.recognizerEntry.recognizer;
        while (recognizer.isReady(session.stream)) {
            recognizer.decode(session.stream);
        }
        const result = recognizer.getResult(session.stream);
        const text = String(result?.text || '').trim();
        if (text) session.lastText = text;
        const isEndpoint = recognizer.isEndpoint(session.stream);
        return {
            ok: true,
            text: session.lastText,
            isEndpoint,
            isFinal: Boolean(result?.is_final || result?.is_eof),
        };
    }

    private countOwnerSessions(ownerId: number): number {
        let count = 0;
        for (const session of this.sessions.values()) {
            if (session.ownerId === ownerId) count += 1;
        }
        return count;
    }

    reapIdleSessions(): number {
        const current = this.now();
        const expiredIds: string[] = [];
        for (const [id, session] of this.sessions.entries()) {
            if (current - session.lastActivityAt >= this.idleTimeoutMs) {
                expiredIds.push(id);
            }
        }
        let cleaned = 0;
        for (const id of expiredIds) {
            if (this.cleanupSession(id)) cleaned += 1;
        }
        return cleaned;
    }

    getActiveSessionCount(ownerId?: number): number {
        this.reapIdleSessions();
        if (ownerId === undefined) return this.sessions.size;
        return this.countOwnerSessions(ownerId);
    }

    startSession(ownerId: number, config: LocalSttRecognizerConfig): LocalSttStartOutcome {
        if (!Number.isSafeInteger(ownerId) || ownerId < 0) {
            return { ok: false, error: '非法的窗口上下文' };
        }
        const rateCheck = validateLocalSttSampleRate(config.sampleRate);
        if (!rateCheck.ok) {
            return { ok: false, error: rateCheck.error };
        }

        this.reapIdleSessions();

        if (this.countOwnerSessions(ownerId) >= this.maxSessionsPerWebContents) {
            return {
                ok: false,
                error: `当前窗口本地 STT 并发会话数已达上限（最多 ${this.maxSessionsPerWebContents} 个），请先结束当前会话`,
            };
        }
        if (this.sessions.size >= this.maxTotalSessions) {
            return {
                ok: false,
                error: `本地 STT 并发会话总数已达上限（最多 ${this.maxTotalSessions} 个），请稍后重试`,
            };
        }

        try {
            const entry = this.getOrCreateRecognizerEntry(config);
            const stream = entry.recognizer.createStream();
            entry.activeStreamCount += 1;

            const current = this.now();
            const sessionId = this.generateSessionId();
            const session: ManagedLocalSttSession = {
                sessionId,
                ownerId,
                recognizerEntry: entry,
                stream,
                createdAt: current,
                lastActivityAt: current,
                lastText: '',
                idleTimer: null,
            };
            this.sessions.set(sessionId, session);
            this.armIdleTimer(session);
            return { ok: true, sessionId, sampleRate: config.sampleRate };
        } catch (err: unknown) {
            return { ok: false, error: sanitizeLocalSttError(err, '本地 STT 启动失败') };
        }
    }

    pushPcm(ownerId: number, payload: unknown): LocalSttPushOutcome {
        const validated = validateLocalSttPcmInput(payload, { maxByteLength: this.maxPcmByteLength });
        if (!validated.ok) {
            return { ok: false, error: validated.error };
        }

        this.reapIdleSessions();

        const session = this.sessions.get(validated.sessionId);
        if (!session || session.ownerId !== ownerId || session.recognizerEntry.freed) {
            return { ok: false, error: '本地 STT 会话不存在或已结束' };
        }

        session.lastActivityAt = this.now();
        this.armIdleTimer(session);

        try {
            session.stream.acceptWaveform(validated.sampleRate, validated.samples);
            return this.decodeSession(session);
        } catch (err: unknown) {
            return { ok: false, error: sanitizeLocalSttError(err, '本地 STT 识别失败') };
        }
    }

    finishSession(ownerId: number, sessionId: unknown): LocalSttFinishOutcome {
        if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
            return { ok: false, error: '缺少 STT sessionId' };
        }

        this.reapIdleSessions();

        const session = this.sessions.get(sessionId);
        if (!session || session.ownerId !== ownerId || session.recognizerEntry.freed) {
            return { ok: false, error: '本地 STT 会话不存在或已结束' };
        }

        try {
            session.stream.inputFinished();
            const decoded = this.decodeSession(session);
            const text = decoded.text || session.lastText;
            return { ok: true, text, isFinal: true };
        } catch (err: unknown) {
            return { ok: false, error: sanitizeLocalSttError(err, '本地 STT 收尾失败') };
        } finally {
            this.cleanupSession(sessionId);
        }
    }

    stopSession(ownerId: number, sessionId: unknown): { ok: boolean } {
        if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
            return { ok: true };
        }
        const session = this.sessions.get(sessionId);
        if (session && session.ownerId === ownerId) {
            this.cleanupSession(sessionId);
        }
        return { ok: true };
    }

    cleanupSession(sessionId: string): boolean {
        const session = this.sessions.get(sessionId);
        if (!session) return false;
        this.sessions.delete(sessionId);

        if (session.idleTimer !== null) {
            this.clearTimer(session.idleTimer);
            session.idleTimer = null;
        }

        try {
            session.stream.free();
        } catch {
            // Best-effort native stream teardown.
        }

        const entry = session.recognizerEntry;
        entry.activeStreamCount = Math.max(0, entry.activeStreamCount - 1);
        if (entry.retired && entry.activeStreamCount === 0) {
            this.freeRecognizerEntry(entry);
        }
        return true;
    }

    cleanupOwnerSessions(ownerId: number): number {
        const ids: string[] = [];
        for (const [id, session] of this.sessions.entries()) {
            if (session.ownerId === ownerId) ids.push(id);
        }
        let cleaned = 0;
        for (const id of ids) {
            if (this.cleanupSession(id)) cleaned += 1;
        }
        return cleaned;
    }

    dispose(): void {
        for (const id of Array.from(this.sessions.keys())) {
            this.cleanupSession(id);
        }
        for (const retired of Array.from(this.retiredEntries)) {
            this.freeRecognizerEntry(retired);
        }
        if (this.recognizerEntry) {
            this.recognizerEntry.retired = true;
            this.freeRecognizerEntry(this.recognizerEntry);
        }
    }
}

export type SttLifecycleWebContents = {
    id: number;
    on(
        event: 'did-start-navigation',
        listener: (
            details: { isMainFrame?: boolean; isSameDocument?: boolean; isInPlace?: boolean },
            url?: string,
            isInPlace?: boolean,
            isMainFrame?: boolean,
        ) => void,
    ): unknown;
    on(event: 'destroyed', listener: () => void): unknown;
    on(event: 'render-process-gone', listener: (...args: unknown[]) => void): unknown;
};

export type SttLifecycleWindow = {
    on(event: 'closed', listener: () => void): unknown;
};

/**
 * Binds `did-start-navigation` (full reload / cross-document), `destroyed`,
 * `render-process-gone`, and window `closed` to synchronously reclaim all
 * native STT streams owned by `webContents.id`.
 */
export function bindWebContentsSttCleanup(
    webContents: SttLifecycleWebContents,
    browserWindow: SttLifecycleWindow | null,
    manager: Pick<LocalSttSessionManager, 'cleanupOwnerSessions'>,
): void {
    // Capture ownerId eagerly: reading browserWindow.webContents.id after closed/destroyed throws.
    const ownerId = webContents.id;
    const cleanup = () => {
        manager.cleanupOwnerSessions(ownerId);
    };

    webContents.on('did-start-navigation', (details, _url, legacyIsInPlace, legacyIsMainFrame) => {
        const normalized = details && typeof details === 'object'
            ? {
                isMainFrame: typeof details.isMainFrame === 'boolean' ? details.isMainFrame : legacyIsMainFrame,
                isSameDocument: typeof details.isSameDocument === 'boolean'
                    ? details.isSameDocument
                    : (details.isInPlace ?? legacyIsInPlace),
            }
            : {
                isMainFrame: legacyIsMainFrame,
                isSameDocument: legacyIsInPlace,
            };
        if (shouldCleanupSttOnNavigation(normalized)) {
            cleanup();
        }
    });
    webContents.on('destroyed', cleanup);
    webContents.on('render-process-gone', cleanup);
    browserWindow?.on('closed', cleanup);
}
