/**
 * 小竹文字回复朗读引擎（类似豆包的「小喇叭 + 自动朗读」体验）：
 * - 主通道：复用已接入的豆包实时语音合成（POST /api/mist/workspaces/:id/voice/read-aloud，流式 24kHz PCM16）
 * - 兜底通道：当平台语音暂未配置（503）或流式连接失败时，无感降级为浏览器 speechSynthesis
 * - 全局同步：悬浮小竹与完整版小竹共享「自动朗读」开关（localStorage），且同一时刻仅允许一路朗读，实时语音通话期间自动静音让路
 */
import React from 'react';
import { getAuthHeaders } from '../../../../services/authHeaders';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { RealtimePcmPlayer } from './voiceAudio';

export const AI_AUTO_READ_STORAGE_KEY = 'bambook.ai.autoRead';
const AUTO_READ_SYNC_EVENT = 'bambook:ai-auto-read-change';
const READ_ALOUD_CLAIM_EVENT = 'bambook:ai-read-aloud-claim';

let instanceSeq = 0;

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: typeof AudioContext };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

/** 检测当前运行环境是否具备音频输出能力（在无头 jsdom 单测中默认返回 false，避免触发额外网络请求）。 */
export function canUseReadAloudAudio(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(getAudioContextCtor() || window.speechSynthesis);
}

export function readStoredAutoRead(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(AI_AUTO_READ_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function writeStoredAutoRead(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AI_AUTO_READ_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // 隐私模式或禁用存储时仅在当前内存态生效。
  }
  try {
    window.dispatchEvent(new CustomEvent<boolean>(AUTO_READ_SYNC_EVENT, { detail: enabled }));
  } catch {
    // Ignore dispatch failures in restricted environments.
  }
}

/** 清理 Markdown、代码块与链接，生成适合浏览器兜底朗读的口语化纯文本。 */
export function formatReadAloudText(raw: string, maxChars = 900): string {
  const locale = interfaceLocale();
  let text = String(raw || '').replace(/\r\n?/g, '\n');
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/https?:\/\/\S+/gi, ' ');
  text = text.replace(/^\s*\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)*\s*\|?\s*$/gm, ' ');
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s?/gm, '');
  text = text.replace(/^\s*(?:[-*+]|\d+[.)、])\s+/gm, '');
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/\*([^*\n]+)\*/g, '$1');
  text = text.replace(/~~([^~]+)~~/g, '$1');
  text = text.replace(/\|/g, '，');
  text = text.replace(/[ \t]+/g, ' ').replace(/\n+/g, '。').replace(/[。]{2,}/g, '。').trim();
  if (!text || !/[\p{L}\p{N}]/u.test(text)) return '';
  if (text.length <= maxChars) return text;
  const sliced = text.slice(0, maxChars).trim();
  const boundary = Math.max(
    sliced.lastIndexOf('。'),
    sliced.lastIndexOf('！'),
    sliced.lastIndexOf('？'),
    sliced.lastIndexOf('. '),
    sliced.lastIndexOf('! '),
    sliced.lastIndexOf('? '),
  );
  const head = boundary >= Math.floor(maxChars * 0.5) ? sliced.slice(0, boundary + 1).trim() : sliced;
  const suffix = locale === 'en-US' ? ' See the screen for the remaining details.' : '其余详情请看页面文字。';
  return `${head}${suffix}`;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function pickPreferredVoice(voices: SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | null {
  if (!voices.length) return null;
  const normalizedLang = lang.toLowerCase();
  const prefix = normalizedLang.split('-')[0];
  const matching = voices.filter(v => (v.lang || '').toLowerCase().startsWith(prefix));
  if (!matching.length) return null;
  const preferredKeywords = prefix === 'zh'
    ? ['xiaoxiao', 'tingting', 'ting-ting', 'meijia', 'sinji', 'natural', 'google', 'siri']
    : ['samantha', 'aria', 'natural', 'google', 'siri'];
  for (const kw of preferredKeywords) {
    const hit = matching.find(v => v.name.toLowerCase().includes(kw));
    if (hit) return hit;
  }
  return matching.find(v => (v.lang || '').toLowerCase() === normalizedLang) ?? matching[0];
}

function speakWithBrowserSynthesis(
  text: string,
  signal: AbortSignal,
  onStarted: () => void,
): Promise<boolean> {
  return new Promise(resolve => {
    if (signal.aborted || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      resolve(false);
      return;
    }
    const synth = window.speechSynthesis;
    const lang = interfaceLocale() === 'en-US' ? 'en-US' : 'zh-CN';
    let settled = false;
    let safetyTimer: number | null = null;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (safetyTimer !== null) {
        window.clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      signal.removeEventListener('abort', onAbort);
      resolve(ok);
    };

    const onAbort = () => {
      try {
        synth.cancel();
      } catch {
        // Ignore browser synthesis cancel errors.
      }
      finish(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      utterance.rate = 1.04;
      const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
      const chosen = pickPreferredVoice(voices, lang);
      if (chosen) utterance.voice = chosen;
      utterance.onstart = () => {
        if (!settled && !signal.aborted) onStarted();
      };
      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);
      // 部分移动端/桌面 Safari 不会可靠触发 onend，设置基于字数的安全兜底超时。
      const maxDurationMs = Math.min(90_000, Math.max(8_000, text.length * 320));
      safetyTimer = window.setTimeout(() => finish(true), maxDurationMs);
      synth.speak(utterance);
      onStarted();
    } catch {
      finish(false);
    }
  });
}

export type UseAiReadAloudOptions = {
  workspaceId?: string;
  scope?: string;
  /** 实时双向语音通话进行中时抑制文字自动朗读，避免双路抢麦。 */
  suppressed?: boolean;
};

export type AiReadAloudController = {
  autoRead: boolean;
  toggleAutoRead: () => void;
  activeId: string | null;
  loadingId: string | null;
  primeFromUserGesture: () => void;
  speak: (id: string, text: string, options?: { auto?: boolean }) => Promise<void>;
  toggle: (id: string, text: string) => void;
  stop: () => void;
};

export function useAiReadAloud({ workspaceId, scope, suppressed = false }: UseAiReadAloudOptions): AiReadAloudController {
  const [autoRead, setAutoRead] = React.useState<boolean>(() => readStoredAutoRead());
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [loadingId, setLoadingId] = React.useState<string | null>(null);

  const instanceIdRef = React.useRef<string>('');
  if (!instanceIdRef.current) {
    instanceSeq += 1;
    instanceIdRef.current = `read-aloud-${instanceSeq}`;
  }

  const mountedRef = React.useRef(true);
  const workspaceIdRef = React.useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  const suppressedRef = React.useRef(suppressed);
  suppressedRef.current = suppressed;
  const autoReadRef = React.useRef(autoRead);
  autoReadRef.current = autoRead;
  const activeIdRef = React.useRef<string | null>(null);
  const runTokenRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);
  const playerRef = React.useRef<RealtimePcmPlayer | null>(null);

  const stop = React.useCallback(() => {
    runTokenRef.current += 1;
    const ctrl = abortRef.current;
    abortRef.current = null;
    try {
      ctrl?.abort();
    } catch {
      // Ignore abort errors.
    }
    try {
      playerRef.current?.stop();
    } catch {
      // Ignore player stop errors.
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synthesis cancel errors.
      }
    }
    activeIdRef.current = null;
    if (mountedRef.current) {
      setActiveId(null);
      setLoadingId(null);
    }
  }, []);

  const primeFromUserGesture = React.useCallback(() => {
    if (!getAudioContextCtor()) return;
    try {
      const existing = playerRef.current;
      if (!existing || existing.getAudioContext().state === 'closed') {
        playerRef.current = RealtimePcmPlayer.create(24000);
      } else {
        existing.primeFromUserGesture();
      }
    } catch {
      // 忽略浏览器音频上下文初始化失败，播放时自动降级到 speechSynthesis。
    }
  }, []);

  const speak = React.useCallback(async (id: string, rawText: string, options?: { auto?: boolean }) => {
    if (suppressedRef.current) {
      stop();
      return;
    }
    const cleaned = formatReadAloudText(rawText);
    if (!cleaned) return;
    if (options?.auto && !canUseReadAloudAudio()) return;

    const token = runTokenRef.current + 1;
    runTokenRef.current = token;

    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent<string>(READ_ALOUD_CLAIM_EVENT, { detail: instanceIdRef.current }));
      } catch {
        // Ignore event errors.
      }
    }

    const prevCtrl = abortRef.current;
    abortRef.current = null;
    try {
      prevCtrl?.abort();
    } catch {
      // Ignore abort errors.
    }
    try {
      playerRef.current?.stop();
    } catch {
      // Ignore player stop errors.
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synthesis cancel errors.
      }
    }

    const controller = new AbortController();
    abortRef.current = controller;
    activeIdRef.current = id;
    if (mountedRef.current) {
      setActiveId(id);
      setLoadingId(id);
    }

    const isCurrent = () =>
      mountedRef.current
      && runTokenRef.current === token
      && !controller.signal.aborted
      && !suppressedRef.current;

    const finishIfCurrent = () => {
      if (abortRef.current === controller) abortRef.current = null;
      if (runTokenRef.current === token) {
        activeIdRef.current = null;
        if (mountedRef.current) {
          setActiveId(null);
          setLoadingId(null);
        }
      }
    };

    try {
      const wsId = workspaceIdRef.current;
      const canStreamPcm = Boolean(wsId && getAudioContextCtor() && typeof fetch === 'function');
      let streamedOk = false;

      if (canStreamPcm && wsId) {
        try {
          if (!playerRef.current || playerRef.current.getAudioContext().state === 'closed') {
            playerRef.current = RealtimePcmPlayer.create(24000);
          }
          const player = playerRef.current;
          const res = await fetch(
            `/api/mist/workspaces/${encodeURIComponent(wsId)}/voice/read-aloud`,
            {
              method: 'POST',
              credentials: 'include',
              signal: controller.signal,
              headers: {
                ...getAuthHeaders(),
                'Content-Type': 'application/json',
                Accept: 'application/x-ndjson',
              },
              body: JSON.stringify({
                text: rawText.slice(0, 4000),
                locale: interfaceLocale(),
              }),
            },
          );
          if (!res.ok || !res.body?.getReader) {
            throw new Error(`read-aloud HTTP ${res.status}`);
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          const cancelReader = () => { void reader.cancel?.().catch(() => undefined); };
          controller.signal.addEventListener('abort', cancelReader, { once: true });
          let buffer = '';
          let receivedAudio = false;
          let streamError = '';
          let reachedDone = false;

          const handleLine = async (rawLine: string) => {
            const line = rawLine.trim();
            if (!line || !isCurrent()) return;
            let parsed: { type?: string; sampleRate?: number; audio?: string; message?: string };
            try {
              parsed = JSON.parse(line) as typeof parsed;
            } catch {
              return;
            }
            if (parsed.type === 'meta' && typeof parsed.sampleRate === 'number' && parsed.sampleRate > 0) {
              player.setSourceSampleRate(parsed.sampleRate);
            } else if (parsed.type === 'audio' && typeof parsed.audio === 'string' && parsed.audio) {
              if (!receivedAudio && isCurrent()) {
                setLoadingId(null);
              }
              await player.enqueue(parsed.audio);
              receivedAudio = true;
            } else if (parsed.type === 'error') {
              streamError = parsed.message || '语音朗读服务暂不可用';
            } else if (parsed.type === 'done') {
              reachedDone = true;
            }
          };

          try {
            while (isCurrent() && !reachedDone && !streamError) {
              const { done, value } = await reader.read();
              if (value) {
                buffer += decoder.decode(value, { stream: !done });
              } else if (done) {
                buffer += decoder.decode();
              }
              let nl = buffer.indexOf('\n');
              while (nl >= 0) {
                const line = buffer.slice(0, nl);
                buffer = buffer.slice(nl + 1);
                await handleLine(line);
                if (!isCurrent() || reachedDone || streamError) break;
                nl = buffer.indexOf('\n');
              }
              if (done) {
                if (buffer.trim() && isCurrent() && !reachedDone && !streamError) {
                  await handleLine(buffer);
                }
                break;
              }
            }
          } finally {
            controller.signal.removeEventListener('abort', cancelReader);
          }

          if (!isCurrent()) return;
          if (streamError) throw new Error(streamError);
          if (!receivedAudio) throw new Error('empty read-aloud audio');

          const maxWaitMs = Math.max(2000, Math.ceil(player.remainingDurationSec() * 1000) + 4000);
          const waitStart = Date.now();
          while (isCurrent() && player.hasQueuedAudio() && Date.now() - waitStart < maxWaitMs) {
            await sleepAbortable(120, controller.signal);
          }
          streamedOk = true;
        } catch {
          if (!isCurrent()) return;
          try {
            playerRef.current?.stop();
          } catch {
            // Ignore cleanup errors before browser fallback.
          }
        }
      }

      if (!streamedOk && isCurrent()) {
        await speakWithBrowserSynthesis(cleaned, controller.signal, () => {
          if (isCurrent()) setLoadingId(null);
        });
      }
    } finally {
      finishIfCurrent();
    }
  }, [stop]);

  const toggle = React.useCallback((id: string, text: string) => {
    if (activeIdRef.current === id) {
      stop();
      return;
    }
    primeFromUserGesture();
    void speak(id, text, { auto: false });
  }, [primeFromUserGesture, speak, stop]);

  const toggleAutoRead = React.useCallback(() => {
    const next = !autoReadRef.current;
    if (next) primeFromUserGesture();
    else stop();
    autoReadRef.current = next;
    setAutoRead(next);
    writeStoredAutoRead(next);
  }, [primeFromUserGesture, stop]);

  React.useEffect(() => {
    if (suppressed) stop();
  }, [suppressed, stop]);

  React.useEffect(() => {
    stop();
  }, [scope, stop]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onAutoReadSync = (event: Event) => {
      const detail = (event as CustomEvent<boolean>).detail;
      if (typeof detail !== 'boolean') return;
      autoReadRef.current = detail;
      setAutoRead(detail);
      if (!detail) stop();
    };
    const onClaim = (event: Event) => {
      const owner = (event as CustomEvent<string>).detail;
      if (owner && owner !== instanceIdRef.current) stop();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== AI_AUTO_READ_STORAGE_KEY) return;
      const next = event.newValue !== '0' && event.newValue !== 'false';
      autoReadRef.current = next;
      setAutoRead(next);
      if (!next) stop();
    };
    window.addEventListener(AUTO_READ_SYNC_EVENT, onAutoReadSync);
    window.addEventListener(READ_ALOUD_CLAIM_EVENT, onClaim);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(AUTO_READ_SYNC_EVENT, onAutoReadSync);
      window.removeEventListener(READ_ALOUD_CLAIM_EVENT, onClaim);
      window.removeEventListener('storage', onStorage);
    };
  }, [stop]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stop();
      const player = playerRef.current;
      playerRef.current = null;
      if (player) void player.close().catch(() => undefined);
    };
  }, [stop]);

  return {
    autoRead,
    toggleAutoRead,
    activeId,
    loadingId,
    primeFromUserGesture,
    speak,
    toggle,
    stop,
  };
}
