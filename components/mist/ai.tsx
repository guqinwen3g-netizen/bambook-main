import { uiText, ui, interfaceLocale } from '../../services/interfaceLanguage';
import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { ArrowUpRight, BookOpen, Check, Copy, Link2, Maximize2, Mic, Minus, Paperclip, Sparkles, Square, Trash2, X } from 'lucide-react';
import { Portal } from './overlays';
import { AIBadge, Button, Icon, IconButton } from './primitives';
import { useMistPortalTarget } from './shell';
import { AssistantEyes } from './AssistantEyes';
import {
  FLOATING_DROPDOWN_SELECTOR,
  hasVisibleFloatingDropdown,
  hasVisibleTooltip,
  isFloatingRoleOverlay,
  isOverlayNodeVisible,
  type AiGuideStep,
} from './AiGuideOverlay';

export type AssistantChatGuideStep = AiGuideStep & {
  action?: 'highlight' | 'navigate' | 'click' | 'fill' | 'select' | 'confirm_gate';
  value?: string;
  requiresConfirm?: boolean;
  continueAfterMount?: boolean;
};

function hasExecutableUiActions(steps?: readonly AssistantChatGuideStep[]): boolean {
  return Boolean(steps?.some(step => Boolean(step.action && step.action !== 'highlight')));
}

export type ChatMessage =
  | { role: 'user'; text: string }
  | {
      role: 'assistant';
      content?: React.ReactNode;
      copyText?: string;
      sources?: string[];
      preserveSources?: boolean;
      actions?: React.ReactNode;
      guideSteps?: readonly AssistantChatGuideStep[];
    }
  | { role: 'typing' };

export type AiContextSummary = {
  pageLabel?: string;
  recordLabel?: string;
  statusSummary?: string;
  roleLabel?: string;
};

export type AssistantDrawerProps = {
  open: boolean;
  onClose: () => void;
  messages: ChatMessage[];
  onSend: (text: string) => void;
  suggestions?: string[];
  title?: string;
  sub?: string;
  icon?: LucideIcon;
  /** 点击标题栏「完整版」时触发（附带未发送草稿，便于完整版无缝承接）。 */
  onExpand?: (draftText?: string) => void;
  /** 是否暂时禁用「完整版」按钮（如回复生成中，保持按钮占位稳定不跳动）。 */
  expandDisabled?: boolean;
  /** 点击标题栏「使用手册」时触发（按当前岗位一键打开图文与动画实战手册）。 */
  onOpenManual?: () => void;
  /** 拖拽或点击添加附件时交接给完整版小竹办理（附带已输入的草稿；返回 false 时校验未通过，保留草稿）。 */
  onAttachFiles?: (files: File[], draftText?: string) => boolean | void;
  attachmentAccept?: string;
  /** 实时上下文感知摘要（当前页面、业务单据、账号角色）。 */
  contextSummary?: AiContextSummary;
  /** 点击「在当前页引导我」时触发（浮窗会自动折收为右下角微光胶囊；返回 false 时保持展开）。 */
  onGuideCurrentPage?: () => boolean | void;
  guideBusy?: boolean;
  /** 原地光晕引导是否正在进行，用于折收胶囊状态提示。 */
  guideActive?: boolean;
  /** 点击某条回复的「开启原地光晕引导」或「让小竹在界面上帮我操作」时触发（浮窗自动折收为右下角胶囊；返回 false 时保持展开）。 */
  onStartGuide?: (steps: readonly AssistantChatGuideStep[]) => boolean | void;
  /** 受控最小化状态（折收为右下角悬浮微光胶囊）。 */
  minimized?: boolean;
  onMinimizedChange?: (minimized: boolean) => void;
  /** 浮窗关闭时是否在右下角展示常驻小竹微光悬浮唤出胶囊。 */
  floatingTrigger?: boolean;
  /** 点击常驻悬浮唤出胶囊时触发。 */
  onOpen?: () => void;
  /** 常驻悬浮胶囊快捷键提示（例如 ⌘J）。 */
  shortcutHint?: string;
  /** 是否正在生成回复（切换发送按钮为停止生成，并阻止回车重复提交/清空草稿）。 */
  busy?: boolean;
  /** 生成中点击「停止生成」触发。 */
  onStop?: () => void;
  /** 点击标题栏「清空对话」触发（仅在存在用户消息且非生成中展示）。 */
  onClear?: () => void;
  /** 点击回复底部「复制」时触发。 */
  onCopy?: (text: string) => void;
  /** 人工接管后点击「交回小竹继续」时触发（返回 false 时保持展开）。 */
  onResumeTakeover?: () => boolean | void;
  /** 关闭「交回小竹继续」快捷提示。 */
  onDismissTakeover?: () => void;
  /** 全局实时语音通话是否处于活跃状态；通话中禁用浮窗独立语音识别，避免争夺音频通道杀断通话。 */
  voiceCallActive?: boolean;
};

/** 将浏览器原始网络/限流/超时异常统一映射为清晰中文文案，并经 uiText 包装。 */
export function formatAssistantErrorMessage(error: unknown, fallback = '模型服务暂不可用，请重试'): string {
  const raw = error instanceof Error ? error.message.trim() : typeof error === 'string' ? error.trim() : '';
  if (!raw) return uiText(fallback);
  if (/failed to fetch|load failed|networkerror|network request failed|fetch failed/i.test(raw)) {
    return uiText('网络连接异常，请稍后重试');
  }
  if (/timeout|timed\s*out|etimedout|gateway\s*timeout|\b504\b/i.test(raw)) {
    return uiText('请求响应超时，请稍后重试');
  }
  if (/\b429\b|too many requests|rate\s*limit/i.test(raw)) {
    return uiText('请求过于频繁，请稍后重试');
  }
  return uiText(raw);
}

const CLIPBOARD_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-excel': 'xls',
  'text/csv': 'csv',
};

function formatClipboardTimestamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** 从剪贴板提取文件（优先 files，回退 file items），并为无名/无后缀截图按 MIME 补全时间戳文件名。 */
let lastClipboardStamp = '';
let clipboardStampSeq = 0;

export function extractClipboardFiles(clipboardData: DataTransfer | null | undefined, now = new Date()): File[] {
  if (!clipboardData) return [];
  let raw: File[] = Array.from(clipboardData.files ?? []);
  if (!raw.length && clipboardData.items) {
    const fromItems: File[] = [];
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) fromItems.push(f);
      }
    }
    raw = fromItems;
  }
  if (!raw.length) return [];
  const plainText = typeof clipboardData.getData === 'function' ? clipboardData.getData('text/plain').trim() : '';
  if (plainText) {
    const allSyntheticImages = raw.every(file => {
      const mime = (file.type || '').toLowerCase();
      const name = (file.name || '').trim().toLowerCase();
      return mime.startsWith('image/') && (!name || name === 'image.png' || name === 'blob' || !/\.[a-z0-9]{1,8}$/i.test(name));
    });
    if (allSyntheticImages) return [];
  }
  const stamp = formatClipboardTimestamp(now);
  if (stamp !== lastClipboardStamp) {
    lastClipboardStamp = stamp;
    clipboardStampSeq = 0;
  }
  return raw.map(file => {
    const name = (file.name || '').trim();
    const hasExtension = Boolean(name && /\.[a-z0-9]{1,8}$/i.test(name) && !/^blob$/i.test(name));
    if (hasExtension) return file;
    const mime = (file.type || '').toLowerCase();
    const ext = CLIPBOARD_MIME_EXT[mime] ?? (mime.startsWith('image/') || !mime ? 'png' : 'bin');
    clipboardStampSeq += 1;
    const suffix = clipboardStampSeq > 1 ? `-${clipboardStampSeq}` : '';
    const nextName = `screenshot-${stamp}${suffix}.${ext}`;
    return new File([file], nextName, {
      type: file.type || (ext === 'png' ? 'image/png' : ''),
      lastModified: file.lastModified || now.getTime(),
    });
  });
}

function extractCopyText(message: Extract<ChatMessage, { role: 'assistant' }>): string {
  if (typeof message.copyText === 'string') return message.copyText.trim();
  if (typeof message.content === 'string') return message.content.trim();
  return '';
}

type BrowserSpeechRecognitionAlternative = { transcript?: string };
type BrowserSpeechRecognitionResult = {
  isFinal?: boolean;
  length: number;
  [index: number]: BrowserSpeechRecognitionAlternative | undefined;
};
type BrowserSpeechRecognitionEvent = {
  resultIndex?: number;
  results?: {
    length: number;
    [index: number]: BrowserSpeechRecognitionResult | undefined;
  };
};
type BrowserSpeechRecognitionErrorEvent = { error?: string };
type BrowserSpeechRecognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives?: number;
  onstart: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
};
type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): BrowserSpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionCtor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function isSafariOrWebKitBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (!ua) return false;
  const isIosDevice = /iP(?:hone|ad|od)/i.test(ua)
    || (/Macintosh/i.test(ua) && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1);
  if (isIosDevice) return true;
  return /Safari/i.test(ua) && !/(?:Chrome|Chromium|CriOS|Edg|EdgiOS|OPR|FxiOS|Firefox|Android)/i.test(ua);
}

/** 判断语音错误是否属于麦克风权限被拒类错误（用于持久展示 alert 提示，不自动消失）。 */
export function isPermissionDeniedVoiceError(error: unknown): boolean {
  if (typeof error === 'string') {
    const code = error.trim();
    return (
      code === 'not-allowed'
      || code === 'service-not-allowed'
      || code === 'NotAllowedError'
      || code === 'PermissionDeniedError'
    );
  }
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  return name === 'NotAllowedError' || name === 'PermissionDeniedError';
}

/**
 * 统一映射浏览器麦克风 / SpeechRecognition / 网络原始报错为清晰中文提示。
 * - `mode: 'realtime'`（默认）：用于实时语音通话（`personalAgentVoice.ts`），保留详细设备排查指引；
 * - `mode: 'speech'`：用于悬浮小竹抽屉的 `SpeechRecognition` 快捷语音输入，保持既有短文案契约。
 */
export function formatVoiceErrorMessage(error: unknown, mode: 'speech' | 'realtime' = 'realtime'): string {
  const code = typeof error === 'string' ? error.trim() : '';
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  const raw = error instanceof Error ? error.message.trim() : code;

  if (mode === 'speech') {
    const key = name || code;
    switch (key) {
      case 'not-allowed':
      case 'service-not-allowed':
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return uiText('请允许麦克风权限后重试');
      case 'audio-capture':
        return uiText('未检测到可用麦克风');
      case 'no-speech':
        return uiText('未听到语音，请重试');
      case 'network':
        return uiText('语音识别网络异常，请重试');
      case 'aborted':
        return '';
      default:
        return uiText('语音识别失败，请重试');
    }
  }

  if (
    name === 'NotAllowedError'
    || name === 'PermissionDeniedError'
    || code === 'not-allowed'
    || code === 'service-not-allowed'
  ) {
    return uiText('请允许使用麦克风后重试（若浏览器未弹窗，请在网站设置中将麦克风改为允许）');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || code === 'audio-capture') {
    return uiText('未检测到可用麦克风设备，请检查设备连接后重试');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return uiText('麦克风正被其他应用占用或无法启动，请关闭占用程序后重试');
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return uiText('当前麦克风不支持所需的音频参数，请更换录音设备后重试');
  }
  if (name === 'AbortError') {
    return uiText('麦克风启动已中断，请重试');
  }
  if (name === 'SecurityError') {
    return uiText('当前页面环境不支持麦克风权限，请确认使用安全连接访问');
  }
  if (code === 'no-speech') {
    return uiText('未听到语音，请重试');
  }
  if (code === 'network') {
    return uiText('语音识别网络异常，请重试');
  }
  if (code === 'aborted') {
    return '';
  }
  if (/failed to fetch|load failed|networkerror|network request failed|fetch failed/i.test(raw)) {
    return uiText('网络连接异常，请稍后重试');
  }
  if (raw) return uiText(raw);
  return uiText('语音连接失败，请重试');
}

type FloatPosition = { left: number; top: number };

const FLOAT_MARGIN = 12;
const MOBILE_BREAKPOINT = 768;

function clampFloatPosition(
  left: number,
  top: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
): FloatPosition {
  const maxLeft = Math.max(FLOAT_MARGIN, viewportWidth - width - FLOAT_MARGIN);
  const maxTop = Math.max(FLOAT_MARGIN, viewportHeight - height - FLOAT_MARGIN);
  return {
    left: Math.min(Math.max(left, FLOAT_MARGIN), maxLeft),
    top: Math.min(Math.max(top, FLOAT_MARGIN), maxTop),
  };
}

/** 监听页面吸底表单栏（.mist-form-dock）实时高度，同步到 .mist-root 的 --mist-form-footer-height，供胶囊、浮窗与 Toast 精准上抬避让。 */
function useFormDockHeight(enabled = true): number {
  const portalTarget = useMistPortalTarget();
  const [height, setHeight] = React.useState(0);

  React.useLayoutEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    const scope: ParentNode = portalTarget ?? document;
    const observeRoot = portalTarget ?? document.body;
    const syncRootVar = (px: number) => {
      if (!portalTarget) return;
      if (px > 0) portalTarget.style.setProperty('--mist-form-footer-height', `${px}px`);
      else portalTarget.style.removeProperty('--mist-form-footer-height');
    };
    let currentDock: HTMLElement | null = null;
    let disposed = false;
    let rafId: number | null = null;
    let timerId: number | null = null;
    const measure = () => {
      if (disposed) return;
      if (!currentDock || !currentDock.isConnected) {
        syncRootVar(0);
        setHeight(prev => (prev === 0 ? prev : 0));
        return;
      }
      const next = currentDock.childElementCount > 0 ? Math.ceil(currentDock.getBoundingClientRect().height) : 0;
      syncRootVar(next);
      setHeight(prev => (prev === next ? prev : next));
    };
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    const dockMutationObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(measure) : null;
    const attachDock = (nextDock: HTMLElement | null) => {
      if (nextDock === currentDock) return;
      resizeObserver?.disconnect();
      dockMutationObserver?.disconnect();
      currentDock = nextDock;
      if (!currentDock) {
        measure();
        return;
      }
      measure();
      resizeObserver?.observe(currentDock);
      dockMutationObserver?.observe(currentDock, { childList: true });
    };
    const syncDock = () => {
      rafId = null;
      timerId = null;
      if (disposed) return;
      attachDock(scope.querySelector<HTMLElement>('.mist-form-dock'));
    };
    const scheduleSync = () => {
      if (disposed || rafId !== null || timerId !== null) return;
      if (typeof requestAnimationFrame === 'function') rafId = requestAnimationFrame(syncDock);
      else timerId = window.setTimeout(syncDock, 16);
    };
    syncDock();
    const scopeObserver = typeof MutationObserver !== 'undefined' && observeRoot
      ? new MutationObserver(() => {
          if (currentDock?.isConnected) return;
          scheduleSync();
        })
      : null;
    scopeObserver?.observe(observeRoot, { childList: true, subtree: true });
    const onResize = () => {
      if (currentDock?.isConnected) measure();
      else syncDock();
    };
    window.addEventListener('resize', onResize);
    return () => {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      if (timerId !== null) window.clearTimeout(timerId);
      scopeObserver?.disconnect();
      resizeObserver?.disconnect();
      dockMutationObserver?.disconnect();
      window.removeEventListener('resize', onResize);
      syncRootVar(0);
    };
  }, [enabled, portalTarget]);

  return enabled ? height : 0;
}

/** 右下角精致 AI 微光悬浮胶囊，供关闭态常驻唤出或最小化折收态复用。 */
export function AiFloatingTrigger({
  label = '小竹',
  preserveLabel = false,
  icon = AssistantEyes,
  shortcutHint,
  onClick,
  ariaLabel,
  guideActive,
  dockHeight: providedDockHeight,
}: {
  label?: string;
  preserveLabel?: boolean;
  icon?: LucideIcon;
  shortcutHint?: string;
  onClick: () => void;
  ariaLabel?: string;
  guideActive?: boolean;
  dockHeight?: number;
}) {
  const measuredDockHeight = useFormDockHeight(providedDockHeight === undefined);
  const dockHeight = providedDockHeight ?? measuredDockHeight;
  const triggerStyle = dockHeight > 0
    ? ({ '--mist-form-footer-height': `${dockHeight}px` } as React.CSSProperties)
    : undefined;
  return (
    <Portal>
      <button
        type="button"
        className="mist-ai-capsule"
        data-guide-active={guideActive ? 'true' : undefined}
        aria-label={ariaLabel ? uiText(ariaLabel) : (preserveLabel ? label : uiText(label))}
        style={triggerStyle}
        onClick={onClick}
      >
        <AIBadge icon={icon} />
        <span className="mist-ai-capsule-label">{preserveLabel ? label : uiText(label)}</span>
        {shortcutHint && <span className="mist-ai-capsule-kbd" aria-hidden="true">{shortcutHint}</span>}
      </button>
    </Portal>
  );
}

/**
 * 原地悬浮 AI 伴侣浮窗（Floating AI Copilot，保持 AssistantDrawer 导出名向后兼容）。
 * 不铺设全屏暗色遮罩，打开时底层业务页面仍可直接点击、滚动、录入，实现真正的人机同屏协同。
 * 支持拖动标题栏自由移动、双击标题栏复位右下角、一键最小化折收为右下角微光胶囊。
 */
export function AssistantDrawer({
  open,
  onClose,
  messages,
  onSend,
  suggestions = [],
  title = '小竹',
  sub,
  icon = AssistantEyes,
  onExpand,
  expandDisabled = false,
  onOpenManual,
  contextSummary,
  onGuideCurrentPage,
  guideBusy,
  guideActive,
  onStartGuide,
  minimized: controlledMinimized,
  onMinimizedChange,
  floatingTrigger,
  onOpen,
  shortcutHint,
  busy = false,
  onStop,
  onClear,
  onCopy,
  onAttachFiles,
  attachmentAccept,
  onResumeTakeover,
  onDismissTakeover,
  voiceCallActive = false,
}: AssistantDrawerProps) {
  const [draft, setDraft] = React.useState('');
  const [internalMinimized, setInternalMinimized] = React.useState(false);
  const [pos, setPos] = React.useState<FloatPosition | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const [fileDragOver, setFileDragOver] = React.useState(false);
  const [copiedIndex, setCopiedIndex] = React.useState<number | null>(null);
  const [voiceListening, setVoiceListening] = React.useState(false);
  const [voiceNotice, setVoiceNotice] = React.useState('');
  const [voiceNoticePersistent, setVoiceNoticePersistent] = React.useState(false);

  const id = React.useId();
  const panelRef = React.useRef<HTMLElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const filePickerRef = React.useRef<HTMLInputElement>(null);
  const fileDragDepthRef = React.useRef(0);
  const composingRef = React.useRef(false);
  const compositionEndAtRef = React.useRef(0);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragCleanupRef = React.useRef<((resetState?: boolean) => void) | null>(null);
  const recognitionRef = React.useRef<BrowserSpeechRecognition | null>(null);
  const voiceStartTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceRetryTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceStartedRef = React.useRef(false);
  const voiceRetryCountRef = React.useRef(0);
  const voiceNoticeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceBaseDraftRef = React.useRef('');
  const voiceFinalTranscriptRef = React.useRef('');
  const voiceInterimTranscriptRef = React.useRef('');
  const voiceCanceledRef = React.useRef(false);
  const voiceUserEditedRef = React.useRef(false);
  const voiceHadErrorRef = React.useRef(false);
  const voiceCooldownUntilRef = React.useRef(0);
  const dockHeight = useFormDockHeight();
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;
  const onSendRef = React.useRef(onSend);
  onSendRef.current = onSend;
  const busyRef = React.useRef(busy);
  busyRef.current = busy;
  const voiceCallActiveRef = React.useRef(voiceCallActive);
  voiceCallActiveRef.current = voiceCallActive;
  const openRef = React.useRef(open);
  openRef.current = open;
  const isMinimizedRef = React.useRef(false);

  const clearVoiceTimers = React.useCallback(() => {
    if (voiceStartTimerRef.current) {
      clearTimeout(voiceStartTimerRef.current);
      voiceStartTimerRef.current = null;
    }
    if (voiceRetryTimerRef.current) {
      clearTimeout(voiceRetryTimerRef.current);
      voiceRetryTimerRef.current = null;
    }
  }, []);

  const detachRecognition = React.useCallback((recognition: BrowserSpeechRecognition | null) => {
    if (!recognition) return;
    recognition.onstart = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
  }, []);

  const stopVoiceSession = React.useCallback((abort = false, markCanceled = true) => {
    if (markCanceled) voiceCanceledRef.current = true;
    clearVoiceTimers();
    voiceStartedRef.current = false;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      if (isSafariOrWebKitBrowser()) {
        voiceCooldownUntilRef.current = Date.now() + 350;
      }
      detachRecognition(recognition);
      try {
        // Detaching handlers discards any pending finalization; abort() immediately releases
        // iOS Safari's SFSpeechRecognitionTask / AVAudioSession instead of leaving it wedged.
        if (typeof recognition.abort === 'function') recognition.abort();
        else recognition.stop();
      } catch {
        // Ignore browser stop/abort errors when recognition has already ended.
      }
    }
    setVoiceListening(false);
  }, [clearVoiceTimers, detachRecognition]);

  const showVoiceNotice = React.useCallback((message: string, options?: { persistent?: boolean }) => {
    if (voiceNoticeTimerRef.current) clearTimeout(voiceNoticeTimerRef.current);
    const persistent = Boolean(message && options?.persistent);
    setVoiceNotice(message);
    setVoiceNoticePersistent(persistent);
    if (!message || persistent) {
      voiceNoticeTimerRef.current = null;
      return;
    }
    voiceNoticeTimerRef.current = setTimeout(() => {
      setVoiceNotice('');
      setVoiceNoticePersistent(false);
      voiceNoticeTimerRef.current = null;
    }, 4500);
  }, []);

  React.useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    if (voiceNoticeTimerRef.current) clearTimeout(voiceNoticeTimerRef.current);
    dragCleanupRef.current?.(false);
    stopVoiceSession(true);
  }, [stopVoiceSession]);

  React.useEffect(() => {
    setCopiedIndex(null);
  }, [messages.length]);

  const markCopied = React.useCallback((index: number) => {
    setCopiedIndex(index);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedIndex(null);
      copyTimerRef.current = null;
    }, 1800);
  }, []);

  const handleCopy = React.useCallback((text: string, index: number) => {
    if (!text) return;
    if (onCopy) {
      onCopy(text);
      markCopied(index);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(
        () => markCopied(index),
        () => showVoiceNotice(uiText('复制失败，请手动选中复制')),
      );
    } else {
      showVoiceNotice(uiText('复制失败，请手动选中复制'));
    }
  }, [onCopy, markCopied, showVoiceNotice]);

  const isMinimized = controlledMinimized ?? internalMinimized;
  isMinimizedRef.current = isMinimized;
  const setMinimized = React.useCallback((next: boolean) => {
    if (controlledMinimized === undefined) setInternalMinimized(next);
    onMinimizedChange?.(next);
  }, [controlledMinimized, onMinimizedChange]);

  // 每次重新打开时默认展开
  const prevOpenRef = React.useRef(open);
  React.useEffect(() => {
    if (open && !prevOpenRef.current) {
      if (controlledMinimized === undefined) setInternalMinimized(false);
    }
    prevOpenRef.current = open;
  }, [open, controlledMinimized]);

  const pinnedToBottomRef = React.useRef(true);
  const scrollListToBottom = React.useCallback((force = false) => {
    const el = listRef.current;
    if (!el) return;
    if (!force && !pinnedToBottomRef.current) return;
    const nextTop = el.scrollHeight;
    el.scrollTop = nextTop;
  }, []);

  React.useEffect(() => {
    if (!open || isMinimized) return;
    pinnedToBottomRef.current = true;
    scrollListToBottom(true);
    let rafId = 0;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(() => scrollListToBottom(true));
    }
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [open, isMinimized, scrollListToBottom]);

  const messagesScrollSignature = React.useMemo(() => {
    const last = messages[messages.length - 1];
    const lastTail = !last
      ? ''
      : last.role === 'user'
        ? last.text.length
        : last.role === 'typing'
          ? 'typing'
          : (last.copyText?.length ?? 0);
    return `${messages.length}:${lastTail}`;
  }, [messages]);

  React.useEffect(() => {
    if (!open || isMinimized || !pinnedToBottomRef.current) return;
    scrollListToBottom(false);
    let rafId = 0;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(() => scrollListToBottom(false));
    }
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [messagesScrollSignature, open, isMinimized, scrollListToBottom]);

  React.useEffect(() => {
    if (!open || isMinimized) return;
    const el = listRef.current;
    if (!el || typeof MutationObserver === 'undefined') return;
    let rafId = 0;
    const scheduleScroll = () => {
      if (!pinnedToBottomRef.current || rafId) return;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          scrollListToBottom(false);
        });
      } else {
        scrollListToBottom(false);
      }
    };
    const observer = new MutationObserver(scheduleScroll);
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [open, isMinimized, scrollListToBottom]);

  // 浮窗呼出或从胶囊展开时记住原焦点并聚焦输入框；关闭或最小化时安全回归焦点（若原元素仍在 DOM 中）
  const restoreFocusRef = React.useRef<HTMLElement | null>(null);
  const wasExpandedRef = React.useRef(false);
  React.useLayoutEffect(() => {
    const expanded = open && !isMinimized;
    if (expanded && !wasExpandedRef.current) {
      const current = typeof document !== 'undefined' ? document.activeElement : null;
      if (
        current instanceof HTMLElement
        && current !== document.body
        && current !== document.documentElement
        && !panelRef.current?.contains(current)
      ) {
        restoreFocusRef.current = current;
      }
    }
    if (!expanded) {
      dragCleanupRef.current?.(true);
      stopVoiceSession(true);
      showVoiceNotice('');
      if (wasExpandedRef.current) {
        const previous = restoreFocusRef.current;
        restoreFocusRef.current = null;
        if (
          previous
          && previous.isConnected
          && !(previous as HTMLButtonElement).disabled
          && !previous.closest('[hidden], [inert]')
        ) {
          const active = typeof document !== 'undefined' ? document.activeElement : null;
          const focusLostOrInside = !active || active === document.body || active === document.documentElement || Boolean(panelRef.current?.contains(active));
          if (focusLostOrInside) {
            previous.focus?.({ preventScroll: true });
          }
        }
      }
      wasExpandedRef.current = false;
      return;
    }
    wasExpandedRef.current = true;
    inputRef.current?.focus?.({ preventScroll: true });
  }, [open, isMinimized, stopVoiceSession, showVoiceNotice]);

  React.useEffect(() => {
    if (busy || voiceCallActive) stopVoiceSession(true);
  }, [busy, voiceCallActive, stopVoiceSession]);

  React.useEffect(() => {
    if (!open || isMinimized || busy || !onAttachFiles) {
      fileDragDepthRef.current = 0;
      setFileDragOver(false);
    }
  }, [open, isMinimized, busy, onAttachFiles]);

  React.useEffect(() => {
    if (!fileDragOver) return;
    const resetDrop = () => {
      fileDragDepthRef.current = 0;
      setFileDragOver(false);
    };
    window.addEventListener('dragend', resetDrop);
    window.addEventListener('drop', resetDrop);
    return () => {
      window.removeEventListener('dragend', resetDrop);
      window.removeEventListener('drop', resetDrop);
    };
  }, [fileDragOver]);

  // Escape 在 capture 阶段收起悬浮小竹；若存在顶层模态弹窗、可见 tooltip / 下拉/菜单，或焦点在抽屉外的弹层中，必须放行避免越层抢占
  React.useEffect(() => {
    if (!open || isMinimized) return;
    const hasOpenModal = (): boolean => {
      const modals = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
      for (const node of modals) {
        if (isOverlayNodeVisible(node)) return true;
      }
      return false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.mist-guide-card')) return;
      if (hasVisibleTooltip() || hasVisibleFloatingDropdown()) return;
      const panel = panelRef.current;
      const targetInsidePanel = Boolean(panel && target && panel.contains(target));
      if (!targetInsidePanel && hasOpenModal()) return;
      const active = document.activeElement instanceof Element ? document.activeElement : null;
      const outsideOverlaySelector = `[role="dialog"], ${FLOATING_DROPDOWN_SELECTOR}, .mist-guide-card`;
      const isInsideOutsideOverlay = (el: Element | null): boolean => {
        if (!el || !panel || panel.contains(el)) return false;
        if (el.closest(outsideOverlaySelector)) return true;
        let cur = el.closest<HTMLElement>('[role="listbox"], [role="menu"]');
        while (cur && !panel.contains(cur)) {
          if (isFloatingRoleOverlay(cur)) return true;
          cur = cur.parentElement?.closest<HTMLElement>('[role="listbox"], [role="menu"]') ?? null;
        }
        return false;
      };
      if (isInsideOutsideOverlay(target)) return;
      if (isInsideOutsideOverlay(active)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, isMinimized]);

  // 视口缩放时自动钳制已拖动坐标，避免浮窗跑出屏幕
  React.useEffect(() => {
    if (!pos) return;
    const clampOnResize = () => {
      if (window.innerWidth <= MOBILE_BREAKPOINT) {
        setPos(null);
        return;
      }
      const rect = panelRef.current?.getBoundingClientRect();
      const width = rect && rect.width > 0 ? rect.width : 400;
      const height = rect && rect.height > 0 ? rect.height : 560;
      setPos(prev => (prev ? clampFloatPosition(prev.left, prev.top, width, height, window.innerWidth, window.innerHeight) : null));
    };
    window.addEventListener('resize', clampOnResize);
    return () => window.removeEventListener('resize', clampOnResize);
  }, [pos]);

  const handleHeaderPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (typeof window !== 'undefined' && window.innerWidth <= MOBILE_BREAKPOINT) return;
    if ((event.target as HTMLElement | null)?.closest('button, a, input, textarea')) return;
    const panel = panelRef.current;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const originLeft = rect.left;
    const originTop = rect.top;
    const panelWidth = rect.width || 400;
    const panelHeight = rect.height || 560;
    let moved = false;

    dragCleanupRef.current?.(true);

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      moved = true;
      setDragging(true);
      setPos(clampFloatPosition(
        originLeft + dx,
        originTop + dy,
        panelWidth,
        panelHeight,
        window.innerWidth || 1280,
        window.innerHeight || 800,
      ));
    };

    const cleanupDrag = (resetState = true) => {
      if (resetState) setDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (dragCleanupRef.current === cleanupDrag) dragCleanupRef.current = null;
    };

    const onUp = () => cleanupDrag(true);

    dragCleanupRef.current = cleanupDrag;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleHeaderDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement | null)?.closest('button, a')) return;
    setPos(null);
  };

  const send = (t: string) => {
    if (busy) return;
    const v = t.trim();
    if (!v) return;
    stopVoiceSession(true);
    showVoiceNotice('');
    onSend(v);
    setDraft('');
  };

  // 在点击事件同步回调内直接启动 SpeechRecognition，满足 iOS / macOS Safari 用户手势策略。
  const startSpeechRecognition = (Ctor: BrowserSpeechRecognitionCtor, isRetry: boolean) => {
    clearVoiceTimers();
    if (recognitionRef.current) {
      const stale = recognitionRef.current;
      recognitionRef.current = null;
      detachRecognition(stale);
      try {
        if (typeof stale.abort === 'function') stale.abort();
        else stale.stop();
      } catch {
        // Ignore cleanup errors on previous recognition instance.
      }
    }

    const composeVoiceDraft = (base: string, spoken: string) => {
      const cleanBase = base.trimEnd();
      const cleanSpoken = spoken.trim();
      if (!cleanBase) return cleanSpoken;
      if (!cleanSpoken) return cleanBase;
      return `${cleanBase} ${cleanSpoken}`;
    };

    const scheduleRecoveryRetry = (): boolean => {
      // WebKit / Safari 严禁在 setTimeout 无用户手势回调中暗自重启 SpeechRecognition，避免卡死 AVAudioSession。
      if (isSafariOrWebKitBrowser()) {
        return false;
      }
      if (
        voiceCanceledRef.current
        || voiceRetryCountRef.current >= 1
        || busyRef.current
        || voiceCallActiveRef.current
        || !openRef.current
        || isMinimizedRef.current
      ) {
        return false;
      }
      voiceRetryCountRef.current += 1;
      voiceHadErrorRef.current = false;
      voiceRetryTimerRef.current = setTimeout(() => {
        voiceRetryTimerRef.current = null;
        if (voiceCanceledRef.current || busyRef.current || voiceCallActiveRef.current || !openRef.current || isMinimizedRef.current) {
          setVoiceListening(false);
          return;
        }
        const RetryCtor = getSpeechRecognitionCtor();
        if (!RetryCtor) {
          setVoiceListening(false);
          showVoiceNotice(uiText('当前浏览器不支持语音输入'));
          return;
        }
        startSpeechRecognition(RetryCtor, true);
      }, 180);
      return true;
    };

    try {
      const recognition = new Ctor();
      if (!isRetry) {
        const baseDraft = draft.trimEnd();
        voiceBaseDraftRef.current = baseDraft;
        voiceFinalTranscriptRef.current = '';
        voiceInterimTranscriptRef.current = '';
        voiceCanceledRef.current = false;
        voiceUserEditedRef.current = false;
        voiceHadErrorRef.current = false;
      }
      voiceStartedRef.current = false;

      recognition.lang = interfaceLocale() === 'en-US' ? 'en-US' : 'zh-CN';
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.onstart = () => {
        if (recognitionRef.current !== recognition) return;
        voiceStartedRef.current = true;
        if (voiceStartTimerRef.current) {
          clearTimeout(voiceStartTimerRef.current);
          voiceStartTimerRef.current = null;
        }
        setVoiceListening(true);
      };
      recognition.onresult = (event: BrowserSpeechRecognitionEvent) => {
        if (recognitionRef.current !== recognition) return;
        voiceStartedRef.current = true;
        if (voiceStartTimerRef.current) {
          clearTimeout(voiceStartTimerRef.current);
          voiceStartTimerRef.current = null;
        }
        const results = event.results;
        if (!results || results.length <= 0) return;
        const finalParts: string[] = [];
        const interimParts: string[] = [];
        for (let i = 0; i < results.length; i++) {
          const item = results[i];
          const text = typeof item?.[0]?.transcript === 'string' ? item[0].transcript.trim() : '';
          if (!text) continue;
          if (item?.isFinal === false) interimParts.push(text);
          else finalParts.push(text);
        }
        const finalText = finalParts.join(' ').trim();
        const interimText = interimParts.join(' ').trim();
        voiceFinalTranscriptRef.current = finalText;
        voiceInterimTranscriptRef.current = interimText;
        const spoken = [finalText, interimText].filter(Boolean).join(' ').trim();
        if (!spoken) return;
        showVoiceNotice('');
        if (!voiceUserEditedRef.current) {
          setDraft(composeVoiceDraft(voiceBaseDraftRef.current, spoken));
        }
      };
      recognition.onerror = (event: BrowserSpeechRecognitionErrorEvent) => {
        if (recognitionRef.current !== recognition) return;
        clearVoiceTimers();
        recognitionRef.current = null;
        detachRecognition(recognition);
        const errCode = event?.error;
        // iOS Safari frequently aborts the 2nd SpeechRecognition start while tearing down the
        // previous audio session. Retry once cleanly instead of silently doing nothing.
        if (errCode === 'aborted' && !voiceCanceledRef.current && !voiceStartedRef.current) {
          if (scheduleRecoveryRetry()) return;
          voiceHadErrorRef.current = true;
          setVoiceListening(false);
          showVoiceNotice(uiText(isSafariOrWebKitBrowser() ? '语音识别已中断，请轻触麦克风重试' : '语音识别启动失败，请重试'));
          return;
        }
        voiceHadErrorRef.current = true;
        setVoiceListening(false);
        const msg = formatVoiceErrorMessage(errCode, 'speech');
        if (msg) showVoiceNotice(msg, { persistent: isPermissionDeniedVoiceError(errCode) });
      };
      recognition.onend = () => {
        if (recognitionRef.current !== recognition) return;
        clearVoiceTimers();
        recognitionRef.current = null;
        detachRecognition(recognition);
        const hadStarted = voiceStartedRef.current;
        voiceStartedRef.current = false;
        const finalText = voiceFinalTranscriptRef.current.trim();
        const interimText = voiceInterimTranscriptRef.current.trim();
        // iOS Safari may fire onend immediately without onstart/onerror on a 2nd attempt.
        if (!hadStarted && !voiceCanceledRef.current && !voiceHadErrorRef.current && !finalText && !interimText) {
          if (scheduleRecoveryRetry()) return;
          setVoiceListening(false);
          showVoiceNotice(uiText(isSafariOrWebKitBrowser() ? '语音识别已中断，请轻触麦克风重试' : '语音识别启动失败，请重试'));
          return;
        }
        setVoiceListening(false);
        const spokenText = finalText || interimText;
        const canAutoSend = Boolean(
          finalText
          && !voiceBaseDraftRef.current
          && !voiceCanceledRef.current
          && !voiceHadErrorRef.current
          && !voiceUserEditedRef.current
          && !composingRef.current
          && !busyRef.current
          && !voiceCallActiveRef.current
          && openRef.current
          && !isMinimizedRef.current,
        );
        if (canAutoSend) {
          showVoiceNotice('');
          setDraft('');
          onSendRef.current(finalText);
        } else if (spokenText && !voiceUserEditedRef.current) {
          if (!finalText && interimText) {
            setDraft(composeVoiceDraft(voiceBaseDraftRef.current, interimText));
          }
          inputRef.current?.focus?.({ preventScroll: true });
        }
      };
      recognitionRef.current = recognition;
      showVoiceNotice('');
      setVoiceListening(true);
      voiceStartTimerRef.current = setTimeout(() => {
        voiceStartTimerRef.current = null;
        if (recognitionRef.current !== recognition || voiceStartedRef.current) return;
        recognitionRef.current = null;
        detachRecognition(recognition);
        try {
          if (typeof recognition.abort === 'function') recognition.abort();
          else recognition.stop();
        } catch {
          // Ignore abort errors on hung recognition instance.
        }
        if (scheduleRecoveryRetry()) return;
        setVoiceListening(false);
        showVoiceNotice(uiText(isSafariOrWebKitBrowser() ? '语音识别已中断，请轻触麦克风重试' : '语音识别启动失败，请重试'));
      }, 2500);
      recognition.start();
    } catch (error) {
      clearVoiceTimers();
      recognitionRef.current = null;
      voiceStartedRef.current = false;
      setVoiceListening(false);
      const permissionDenied = isPermissionDeniedVoiceError(error);
      const msg = permissionDenied
        ? formatVoiceErrorMessage(error, 'speech')
        : uiText('语音识别启动失败，请重试');
      showVoiceNotice(msg, { persistent: permissionDenied });
    }
  };

  const handleVoiceToggle = () => {
    if (busy || voiceCallActive) return;
    if (voiceListening || recognitionRef.current || voiceRetryTimerRef.current) {
      stopVoiceSession(true, true);
      return;
    }
    if (Date.now() < voiceCooldownUntilRef.current) {
      showVoiceNotice(uiText('语音通道正在释放，请轻触麦克风重试'));
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      showVoiceNotice(uiText('当前浏览器不支持语音输入'));
      return;
    }
    voiceRetryCountRef.current = 0;
    startSpeechRecognition(Ctor, false);
  };

  const triggerGuideCurrentPage = () => {
    if (!onGuideCurrentPage || busy || guideBusy) return;
    if (onGuideCurrentPage() !== false) setMinimized(true);
  };

  const triggerMessageGuide = (steps: readonly AssistantChatGuideStep[]) => {
    if (!onStartGuide || busy || guideBusy) return;
    if (onStartGuide(steps) !== false) setMinimized(true);
  };

  const contextParts = [contextSummary?.pageLabel, contextSummary?.recordLabel, contextSummary?.statusSummary]
    .map(part => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean);
  const roleLabel = typeof contextSummary?.roleLabel === 'string' ? contextSummary.roleLabel.trim() : '';
  const hasContext = contextParts.length > 0 || Boolean(roleLabel);

  const triggerResumeTakeover = () => {
    if (!onResumeTakeover || busy || guideBusy) return;
    if (onResumeTakeover() !== false) setMinimized(true);
  };

  const takeoverStyle = dockHeight > 0
    ? ({ '--mist-form-footer-height': `${dockHeight}px` } as React.CSSProperties)
    : undefined;

  const takeoverResumePill = onResumeTakeover && !guideActive ? (
    <Portal>
      <div
        className="mist-ai-takeover-dock"
        role="region"
        aria-label={uiText('交回小竹继续')}
        style={takeoverStyle}
      >
        <button
          type="button"
          className="mist-ai-guide-trigger"
          disabled={busy || guideBusy}
          onClick={triggerResumeTakeover}
        >
          <Icon icon={Sparkles} size="xs" />
          <span>{uiText('交回小竹继续')}</span>
        </button>
        {onDismissTakeover && (
          <IconButton icon={X} label="关闭" size="sm" onClick={onDismissTakeover} />
        )}
      </div>
    </Portal>
  ) : null;

  // 关闭状态：如启用 floatingTrigger，则在右下角展示克制微光唤出胶囊
  if (!open) {
    if (floatingTrigger && onOpen) {
      return (
        <>
          {takeoverResumePill}
          <AiFloatingTrigger
            label={title}
            icon={icon}
            shortcutHint={shortcutHint}
            guideActive={guideActive}
            dockHeight={dockHeight}
            ariaLabel="唤出小竹"
            onClick={onOpen}
          />
        </>
      );
    }
    return takeoverResumePill;
  }

  // 最小化/引导折收态：折收为右下角微光悬浮胶囊，点此随时展开继续对话
  if (isMinimized) {
    const capsuleLabel = guideActive
      ? '引导中 · 展开小竹'
      : contextParts.length > 0
        ? `${uiText(title)} · ${contextParts[0]}`
        : '展开小竹';
    return (
      <>
        {takeoverResumePill}
        <AiFloatingTrigger
          label={capsuleLabel}
          preserveLabel={!guideActive && contextParts.length > 0}
          icon={icon}
          guideActive={guideActive}
          dockHeight={dockHeight}
          ariaLabel="展开小竹"
          onClick={() => setMinimized(false)}
        />
      </>
    );
  }

  const panelStyle: React.CSSProperties | undefined = pos
    ? { left: pos.left, top: pos.top, right: 'auto', bottom: 'auto' }
    : dockHeight > 0
      ? ({ '--mist-form-footer-height': `${dockHeight}px` } as React.CSSProperties)
      : undefined;

  const hasDroppedFiles = (event: React.DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  const deliverFiles = (incoming: File[]) => {
    if (!incoming.length || !onAttachFiles || busy) return;
    const currentDraft = draft.trim();
    const accepted = onAttachFiles(incoming, currentDraft || undefined);
    if (accepted !== false) setDraft('');
  };

  return (
    <Portal>
      <aside
        ref={panelRef}
        id={id}
        className="mist-ai-float"
        role="dialog"
        aria-modal="false"
        aria-labelledby={`${id}-title`}
        aria-describedby={sub ? `${id}-description` : undefined}
        data-dragging={dragging ? 'true' : undefined}
        data-file-drop={fileDragOver ? 'true' : undefined}
        data-positioned={pos ? 'custom' : undefined}
        style={panelStyle}
        onDragEnter={event => {
          if (!onAttachFiles || busy || !hasDroppedFiles(event)) return;
          event.preventDefault();
          fileDragDepthRef.current++;
          setFileDragOver(true);
        }}
        onDragOver={event => {
          if (!hasDroppedFiles(event)) return;
          event.preventDefault();
          if (!onAttachFiles || busy) {
            event.dataTransfer.dropEffect = 'none';
            return;
          }
          event.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={event => {
          if (!onAttachFiles || busy) {
            fileDragDepthRef.current = 0;
            setFileDragOver(false);
            return;
          }
          if (!hasDroppedFiles(event)) return;
          const related = event.relatedTarget as Node | null;
          const leftPanel = !related || !panelRef.current?.contains(related);
          if (leftPanel || --fileDragDepthRef.current <= 0) {
            fileDragDepthRef.current = 0;
            setFileDragOver(false);
          }
        }}
        onDrop={event => {
          if (!hasDroppedFiles(event)) return;
          event.preventDefault();
          fileDragDepthRef.current = 0;
          setFileDragOver(false);
          deliverFiles(Array.from(event.dataTransfer.files ?? []));
        }}
      >
        <div
          className="mist-ai-float-h"
          title={uiText('拖动移动位置，双击复位右下角')}
          onPointerDown={handleHeaderPointerDown}
          onDoubleClick={handleHeaderDoubleClick}
        >
          <AIBadge icon={icon} size="lg" />
          <div className="mist-ai-float-title">
            <b id={`${id}-title`}>{uiText(title)}</b>
            {sub && <small id={`${id}-description`}>{uiText(sub)}</small>}
          </div>
          <div className="mist-ai-float-tools">
            {onClear && !busy && messages.some(m => m.role === 'user') && (
              <IconButton icon={Trash2} label="清空对话" size="sm" onClick={() => { showVoiceNotice(''); onClear(); }} />
            )}
            {onOpenManual && (
              <IconButton icon={BookOpen} label="使用手册" size="sm" onClick={onOpenManual} />
            )}
            <IconButton icon={Minus} label="收起为胶囊" size="sm" onClick={() => setMinimized(true)} />
            {onExpand && (
              <IconButton
                icon={Maximize2}
                label="完整版"
                size="sm"
                disabled={expandDisabled}
                onClick={() => {
                  if (expandDisabled) return;
                  const currentDraft = draft.trim();
                  if (currentDraft) setDraft('');
                  onExpand(currentDraft || undefined);
                }}
              />
            )}
            <IconButton icon={X} label="关闭" size="sm" onClick={onClose} />
          </div>
        </div>

        {hasContext && (
          <div className="mist-ai-context" data-ai-context="true">
            <span className="mist-guide-dot" aria-hidden="true" />
            <span className="mist-ai-context-text" title={contextParts.length > 0 ? contextParts.join(' · ') : undefined}>
              {contextParts.length > 0 ? contextParts.join(' · ') : uiText('当前页面')}
            </span>
            {roleLabel && <span className="mist-ai-context-role">{uiText(roleLabel)}</span>}
          </div>
        )}

        <div
          className="mist-ai-float-body"
          ref={listRef}
          onScroll={e => {
            const el = e.currentTarget;
            pinnedToBottomRef.current = (el.scrollHeight - el.scrollTop - el.clientHeight) <= 48;
          }}
        >
          <div className="mist-msgs">
            {messages.map((m, i) => m.role === 'user'
              ? <div key={i} className="mist-msg" data-role="user">{m.text}</div>
              : m.role === 'typing'
                ? <div key={i} className="mist-msg" data-role="assistant"><div className="mist-msg-bubble mist-typing"><i /><i /><i /></div></div>
                : (() => {
                  const copyableText = extractCopyText(m);
                  const hasFooter = Boolean(m.actions || (m.guideSteps?.length && onStartGuide) || copyableText);
                  return (
                    <div key={i} className="mist-msg" data-role="assistant">
                      <div className="mist-msg-bubble">{m.content}</div>
                      {m.sources && <div className="mist-msg-src">{m.sources.map(s => <span key={s}><Icon icon={Link2} size="xs" />{m.preserveSources ? s : uiText(s)}</span>)}</div>}
                      {hasFooter && (
                        <div className="mist-msg-acts">
                          {m.guideSteps?.length && onStartGuide && (
                            <Button size="sm" variant="ai" icon={Sparkles} disabled={busy || guideBusy} onClick={() => triggerMessageGuide(m.guideSteps!)}>
                              {hasExecutableUiActions(m.guideSteps)
                                ? ui`让小竹在界面上帮我操作（${m.guideSteps.length} 步）`
                                : ui`开启原地光晕引导（${m.guideSteps.length} 步）`}
                            </Button>
                          )}
                          {m.actions}
                          {copyableText && (
                            <Button
                              size="sm"
                              variant="quiet"
                              icon={copiedIndex === i ? Check : Copy}
                              onClick={() => handleCopy(copyableText, i)}
                            >
                              {uiText(copiedIndex === i ? '已复制' : '复制')}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })())}
          </div>
        </div>

        {(onGuideCurrentPage || (onResumeTakeover && !guideActive)) && (
          <div className="mist-ai-float-bar">
            {onResumeTakeover && !guideActive && (
              <>
                <button
                  type="button"
                  className="mist-ai-guide-trigger"
                  disabled={busy || guideBusy}
                  onClick={triggerResumeTakeover}
                >
                  <Icon icon={Sparkles} size="xs" />
                  <span>{uiText('交回小竹继续')}</span>
                </button>
                {onDismissTakeover && (
                  <IconButton icon={X} label="关闭" size="sm" onClick={onDismissTakeover} />
                )}
              </>
            )}
            {onGuideCurrentPage && (
              <button
                type="button"
                className="mist-ai-guide-trigger"
                disabled={busy || guideBusy}
                onClick={triggerGuideCurrentPage}
              >
                <Icon icon={Sparkles} size="xs" />
                <span>{uiText('在当前页引导我')}</span>
              </button>
            )}
          </div>
        )}

        {suggestions.length > 0 && (
          <div className="mist-sugg">
            {suggestions.map(s => (
              <button key={s} type="button" disabled={busy} onClick={() => send(uiText(s))}>
                {uiText(s)}
              </button>
            ))}
          </div>
        )}

        {voiceNotice && (
          <div
            className="mist-ai-voice-notice"
            role={voiceNoticePersistent ? 'alert' : 'status'}
            aria-live={voiceNoticePersistent ? 'assertive' : 'polite'}
          >
            {voiceNotice}
          </div>
        )}

        <div className="mist-composer" data-voice-listening={voiceListening ? 'true' : undefined}>
          {onAttachFiles && (
            <>
              <input
                ref={filePickerRef}
                type="file"
                hidden
                multiple
                accept={attachmentAccept}
                onChange={event => {
                  deliverFiles(Array.from(event.currentTarget.files ?? []));
                  event.currentTarget.value = '';
                }}
              />
              <IconButton
                icon={Paperclip}
                label={uiText('添加附件')}
                size="sm"
                disabled={busy}
                onClick={() => filePickerRef.current?.click()}
              />
            </>
          )}
          <textarea
            ref={inputRef}
            value={draft}
            placeholder={voiceListening ? uiText('正在聆听，请直接说出需求…') : uiText('问小竹，或让它帮你做事…')}
            aria-label={uiText('输入问题')}
            onChange={e => {
              if (voiceListening || recognitionRef.current) voiceUserEditedRef.current = true;
              if (voiceNotice) showVoiceNotice('');
              setDraft(e.target.value);
            }}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; compositionEndAtRef.current = performance.now(); }}
            onBlur={() => { composingRef.current = false; }}
            onPaste={e => {
              if (!onAttachFiles || busy) return;
              const pasted = extractClipboardFiles(e.clipboardData);
              if (!pasted.length) return;
              e.preventDefault();
              deliverFiles(pasted);
            }}
            onKeyDown={e => {
              const isIme = e.nativeEvent.isComposing || e.keyCode === 229 || e.key === 'Process' || composingRef.current || (compositionEndAtRef.current > 0 && performance.now() - compositionEndAtRef.current < 120);
              if (isIme) return;
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (busy) return;
                send(draft);
              }
            }}
          />
          {voiceListening && (
            <span className="mist-ai-voice-wave" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
          <IconButton
            icon={Mic}
            label={voiceCallActive ? uiText('语音通话进行中，请直接说话') : voiceListening ? uiText('停止语音输入') : uiText('语音输入')}
            size="sm"
            disabled={busy || voiceCallActive}
            aria-pressed={voiceListening}
            className="mist-ai-voice-btn"
            data-voice-listening={voiceListening ? 'true' : undefined}
            onClick={handleVoiceToggle}
          />
          {busy ? (
            <button
              type="button"
              className="mist-send"
              data-kind="stop"
              aria-label={uiText('停止生成')}
              disabled={!onStop}
              onClick={() => onStop?.()}
            >
              <Icon icon={Square} size="sm" />
            </button>
          ) : (
            <button type="button" className="mist-send" aria-label={uiText('发送')} onClick={() => send(draft)}>
              <Icon icon={ArrowUpRight} size="sm" />
            </button>
          )}
        </div>

        {fileDragOver && onAttachFiles && !busy && (
          <div className="mist-ai-drop-overlay" role="status" aria-live="polite">
            <div className="mist-ai-drop-card">
              <span className="mist-ai-drop-icon" aria-hidden="true">
                <Icon icon={Paperclip} size="md" />
              </span>
              <span className="mist-ai-drop-title">{uiText('松开将文件带入小竹分析')}</span>
              <span className="mist-ai-drop-sub">{uiText('支持表格、PDF、单据图片')}</span>
            </div>
          </div>
        )}
      </aside>
    </Portal>
  );
}

export const AiDrawer = AssistantDrawer;
export const AiFloatingCopilot = AssistantDrawer;
