/** 平台任务实时输出流（内存中转，不落库）：用于在模型生成 finish.result 时向前端逐字推送。 */
import { containsCredential, credentialTailHoldLength, redactCredentials } from './redactCredentials';

export const MAX_STREAM_BUFFER_CHARS = 64 * 1024;
export const MAX_STREAM_SCAN_BUFFER_CHARS = 1024 * 1024;
export const STREAM_BUFFER_TTL_MS = 30 * 60 * 1000;
export const MAX_STREAM_KEYS = 1024;
export const STREAM_TOMBSTONE_TTL_MS = 60 * 1000;

const STREAM_PRUNE_INTERVAL_MS = 10 * 1000;
const PLAIN_SCAN_OVERLAP_CHARS = 128;

// 兼容常量：待 W88-Fix-A 合入 redactCredentials.ts 导出 DISPLAY_TOKEN_RE 后统一复用。
const AFT_CURSOR_SOURCE = '(?<![A-Za-z0-9])[Aa][Ff][Tt]1[._][A-Za-z0-9_-]+';
const BMS_TOKEN_SOURCE = '(?<![A-Za-z0-9])[Bb][Mm][Ss]1_[A-Za-z0-9_-]+';
const STREAM_EXTRA_SENSITIVE_SOURCE = `${AFT_CURSOR_SOURCE}|${BMS_TOKEN_SOURCE}`;
const STREAM_EXTRA_SENSITIVE_TEST_RE = new RegExp(STREAM_EXTRA_SENSITIVE_SOURCE);
const STREAM_EXTRA_SENSITIVE_REPLACE_RE = new RegExp(STREAM_EXTRA_SENSITIVE_SOURCE, 'g');
const AFT_CURSOR_TAIL_RE = /(?<![A-Za-z0-9])[Aa](?:[Ff](?:[Tt](?:1(?:[._][A-Za-z0-9_-]*)?)?)?)?$/;
const BMS_TOKEN_TAIL_RE = /(?<![A-Za-z0-9])[Bb](?:[Mm](?:[Ss](?:1(?:_[A-Za-z0-9_-]*)?)?)?)?$/;
const BEARER_ALPHA_ONLY_TAIL_RE = /(?<![A-Za-z0-9])[Bb][Ee][Aa][Rr][Ee][Rr]\s+[A-Za-z]{12,}$/;
const OTHER_SENSITIVE_PREFIX_RE = /[Bb][Mm][AaCcSsTt]1_|[Ss][Kk]-|[Aa][Ff][Tt]1[._]/;
const ALPHA_ONLY_CHUNK_RE = /^[A-Za-z]+$/;

function boundaryPrefix(prevChar: string): string {
  return prevChar && /[A-Za-z0-9]/.test(prevChar) ? '0' : ' ';
}

function containsStreamSensitive(text: string): boolean {
  if (!text) return false;
  return containsCredential(text) || STREAM_EXTRA_SENSITIVE_TEST_RE.test(text);
}

function redactStreamSensitive(text: string): string {
  if (!text) return text;
  return redactCredentials(text).replace(STREAM_EXTRA_SENSITIVE_REPLACE_RE, '<redacted>');
}

function redactStreamSensitiveWithPrev(prevChar: string, text: string): string {
  if (!text) return text;
  const boundary = boundaryPrefix(prevChar);
  return redactStreamSensitive(boundary + text).slice(1);
}

function streamTailHoldLength(text: string): number {
  if (!text) return 0;
  let hold = credentialTailHoldLength(text);
  const aftMatch = AFT_CURSOR_TAIL_RE.exec(text);
  if (aftMatch) hold = Math.max(hold, aftMatch[0].length);
  const bmsMatch = BMS_TOKEN_TAIL_RE.exec(text);
  if (bmsMatch) hold = Math.max(hold, bmsMatch[0].length);
  return hold;
}

export type PlatformTaskAbortReason = 'paused' | 'cancelled' | 'superseded';

export type PlatformTaskStreamEvent =
  | { type: 'delta'; chunk: string }
  | { type: 'status'; label: string }
  | { type: 'reset' }
  | { type: 'done'; state?: string }
  | { type: 'close' };

type Listener = (event: PlatformTaskStreamEvent) => void;
type AbortListener = (reason: PlatformTaskAbortReason) => void;

type BufferEntry = {
  text: string;
  truncated: boolean;
  updatedAt: number;
};

type StatusEntry = {
  label: string;
  updatedAt: number;
};

class PlatformTaskStreamHub {
  private buffers = new Map<string, BufferEntry>();
  private statuses = new Map<string, StatusEntry>();
  private tombstones = new Map<string, number>();
  private listeners = new Map<string, Set<Listener>>();
  private abortListeners = new Map<string, Set<AbortListener>>();
  private lastPruneAt = 0;

  private pruneExpired(now: number, force = false) {
    if (!force && now - this.lastPruneAt < STREAM_PRUNE_INTERVAL_MS
      && this.buffers.size < MAX_STREAM_KEYS
      && this.statuses.size < MAX_STREAM_KEYS
      && this.tombstones.size < MAX_STREAM_KEYS) {
      return;
    }
    this.lastPruneAt = now;
    for (const [key, entry] of this.buffers) {
      if (now - entry.updatedAt >= STREAM_BUFFER_TTL_MS) this.buffers.delete(key);
    }
    for (const [key, entry] of this.statuses) {
      if (now - entry.updatedAt >= STREAM_BUFFER_TTL_MS) this.statuses.delete(key);
    }
    for (const [key, expiresAt] of this.tombstones) {
      if (now >= expiresAt) this.tombstones.delete(key);
    }
  }

  private hasAbortListener(key: string): boolean {
    return (this.abortListeners.get(key)?.size ?? 0) > 0;
  }

  private isActiveKey(key: string): boolean {
    return (this.listeners.get(key)?.size ?? 0) > 0 || this.hasAbortListener(key);
  }

  /**
   * 仅在达到 MAX_STREAM_KEYS 硬上限时驱逐旧条目：
   * 1) 优先驱逐无订阅且无中止钩子的空闲 key；
   * 2) 若全部均处于活跃态，优先驱逐无在途 worker 中止钩子的 key，最大限度保护正在生成的任务流与中止墓碑；
   * 3) 极端情况下（全部 key 均为在途 worker）才按 FIFO 驱逐最旧条目以守住内存上限。
   */
  private evictOldestIfFull<T>(map: Map<string, T>, maxKeys: number) {
    while (map.size >= maxKeys) {
      let victim: string | undefined;
      for (const key of map.keys()) {
        if (!this.isActiveKey(key)) {
          victim = key;
          break;
        }
      }
      if (victim === undefined) {
        for (const key of map.keys()) {
          if (!this.hasAbortListener(key)) {
            victim = key;
            break;
          }
        }
      }
      if (victim === undefined) {
        victim = map.keys().next().value;
      }
      if (victim === undefined) break;
      map.delete(victim);
    }
  }

  /**
   * 墓碑驱逐与活跃流缓冲分离：真实中止后 worker 在 finally 立即 unregisterAbort()，
   * 而 SSE 订阅可能短时残留。因此优先驱逐无在途 abortListener 且过期最早（FIFO）的旧墓碑，
   * 避免老旧残留订阅占坑挤掉刚写入的新中止墓碑。
   */
  private evictOldestTombstoneIfFull(maxKeys: number) {
    while (this.tombstones.size >= maxKeys) {
      let victim: string | undefined;
      let victimExpires = Infinity;
      for (const [key, expiresAt] of this.tombstones) {
        if (!this.hasAbortListener(key) && expiresAt < victimExpires) {
          victim = key;
          victimExpires = expiresAt;
        }
      }
      if (victim === undefined) {
        for (const [key, expiresAt] of this.tombstones) {
          if (expiresAt < victimExpires) {
            victim = key;
            victimExpires = expiresAt;
          }
        }
      }
      if (victim === undefined) break;
      this.tombstones.delete(victim);
    }
  }

  isTombstoned(key: string, now = Date.now()): boolean {
    const expiresAt = this.tombstones.get(key);
    if (expiresAt === undefined) return false;
    if (now >= expiresAt) {
      this.tombstones.delete(key);
      return false;
    }
    return true;
  }

  private markTombstone(key: string, now: number) {
    this.pruneExpired(now, this.tombstones.size >= MAX_STREAM_KEYS);
    if (!this.tombstones.has(key)) this.evictOldestTombstoneIfFull(MAX_STREAM_KEYS);
    this.tombstones.delete(key);
    this.tombstones.set(key, now + STREAM_TOMBSTONE_TTL_MS);
  }

  private getFreshBuffer(key: string, now: number): BufferEntry | undefined {
    const entry = this.buffers.get(key);
    if (!entry) return undefined;
    if (now - entry.updatedAt >= STREAM_BUFFER_TTL_MS) {
      this.buffers.delete(key);
      return undefined;
    }
    return entry;
  }

  private getFreshStatus(key: string, now: number): StatusEntry | undefined {
    const entry = this.statuses.get(key);
    if (!entry) return undefined;
    if (now - entry.updatedAt >= STREAM_BUFFER_TTL_MS) {
      this.statuses.delete(key);
      return undefined;
    }
    return entry;
  }

  private emit(key: string, event: Parameters<Listener>[0]) {
    const subs = this.listeners.get(key);
    if (!subs) return;
    for (const fn of Array.from(subs)) {
      try { fn(event); } catch { /* 单个连接异常不影响其他订阅 */ }
    }
  }

  reset(key: string) {
    this.tombstones.delete(key);
    this.buffers.delete(key);
    this.emit(key, { type: 'reset' });
  }

  setStatus(key: string, label: string) {
    const now = Date.now();
    this.pruneExpired(now);
    if (this.isTombstoned(key, now)) return;
    const clean = redactStreamSensitive(label).replace(/[\u0000-\u001f\u007f\s]+/gu, ' ').trim().slice(0, 120);
    if (!clean) return;
    const existing = this.getFreshStatus(key, now);
    if (existing?.label === clean) return;
    if (!existing) {
      this.pruneExpired(now, this.statuses.size >= MAX_STREAM_KEYS);
      this.evictOldestIfFull(this.statuses, MAX_STREAM_KEYS);
    }
    this.statuses.delete(key);
    this.statuses.set(key, { label: clean, updatedAt: now });
    this.emit(key, { type: 'status', label: clean });
  }

  append(key: string, chunk: string) {
    if (!chunk) return;
    const now = Date.now();
    this.pruneExpired(now);
    if (this.isTombstoned(key, now)) return;
    this.statuses.delete(key);
    const safeChunk = redactStreamSensitive(chunk);
    const existing = this.getFreshBuffer(key, now);
    if (!existing) {
      this.pruneExpired(now, this.buffers.size >= MAX_STREAM_KEYS);
      this.evictOldestIfFull(this.buffers, MAX_STREAM_KEYS);
    }
    if (existing?.truncated) {
      this.buffers.delete(key);
      this.buffers.set(key, { text: existing.text, truncated: true, updatedAt: now });
    } else {
      const prev = existing?.text ?? '';
      const remaining = MAX_STREAM_BUFFER_CHARS - prev.length;
      if (safeChunk.length > remaining) {
        const sliceEnd = remaining > 0 && /[\uD800-\uDBFF]/.test(safeChunk[remaining - 1])
          ? remaining - 1
          : remaining;
        this.buffers.delete(key);
        this.buffers.set(key, {
          text: prev + safeChunk.slice(0, Math.max(0, sliceEnd)),
          truncated: true,
          updatedAt: now,
        });
      } else {
        this.buffers.delete(key);
        this.buffers.set(key, { text: prev + safeChunk, truncated: false, updatedAt: now });
      }
    }
    this.emit(key, { type: 'delta', chunk: safeChunk });
  }

  clear(key: string) {
    this.buffers.delete(key);
    this.emit(key, { type: 'reset' });
  }

  complete(key: string, state?: string) {
    const now = Date.now();
    this.buffers.delete(key);
    this.statuses.delete(key);
    this.markTombstone(key, now);
    this.emit(key, state ? { type: 'done', state } : { type: 'done' });
  }

  /** 注册本进程在途任务的中止钩子（由 worker 在启动任务时注册、finally 中严格反注册）。 */
  registerAbort(key: string, fn: AbortListener): () => void {
    let set = this.abortListeners.get(key);
    if (!set) {
      set = new Set();
      this.abortListeners.set(key, set);
    }
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (!set!.size) this.abortListeners.delete(key);
    };
  }

  /**
   * 暂停或取消任务成功后立即调用：
   * 1) 清空内存缓冲并同步触发本进程在途 worker 的 AbortController.abort()，阻止继续吐字计费；
   * 2) 写入短窗口墓碑防止残留增量复活旧 key，并向等待中的 SSE 订阅者推送 done 事件收束连接。
   */
  abort(key: string, reason: PlatformTaskAbortReason): number {
    const now = Date.now();
    this.buffers.delete(key);
    this.statuses.delete(key);
    this.markTombstone(key, now);
    const handlers = this.abortListeners.get(key);
    const snapshot = handlers ? Array.from(handlers) : [];
    for (const fn of snapshot) {
      try { fn(reason); } catch { /* 单个中止回调异常不影响其余回调与 SSE 收束 */ }
    }
    this.buffers.delete(key);
    this.statuses.delete(key);
    this.markTombstone(key, Date.now());
    this.emit(key, { type: 'done', state: reason });
    return snapshot.length;
  }

  /**
   * 人类中途确认/拒绝提议替代正在跑的旧轮次时调用：
   * 清空残留增量并中止本进程旧 worker 的 AbortController，但**不写墓碑、不关闭 SSE 订阅**，
   * 让新唤醒的续跑轮次在同一条实时流上无缝续推。
   */
  supersede(key: string): number {
    this.buffers.delete(key);
    this.statuses.delete(key);
    const handlers = this.abortListeners.get(key);
    const snapshot = handlers ? Array.from(handlers) : [];
    for (const fn of snapshot) {
      try { fn('superseded'); } catch { /* 单个中止回调异常不影响其余回调 */ }
    }
    this.buffers.delete(key);
    this.statuses.delete(key);
    return snapshot.length;
  }

  activeAbortListenerCount(): number {
    let total = 0;
    for (const set of this.abortListeners.values()) total += set.size;
    return total;
  }

  activeSubscriberCount(key?: string): number {
    if (key !== undefined) return this.listeners.get(key)?.size ?? 0;
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  isTruncated(key: string): boolean {
    return this.getFreshBuffer(key, Date.now())?.truncated === true;
  }

  snapshotEntry(key: string): { text: string; truncated: boolean } {
    const entry = this.getFreshBuffer(key, Date.now());
    return entry ? { text: entry.text, truncated: entry.truncated } : { text: '', truncated: false };
  }

  snapshot(key: string): string {
    return this.getFreshBuffer(key, Date.now())?.text ?? '';
  }

  statusSnapshot(key: string): string {
    return this.getFreshStatus(key, Date.now())?.label ?? '';
  }

  subscribe(key: string, fn: Listener): () => void {
    this.pruneExpired(Date.now());
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (!set!.size) this.listeners.delete(key);
    };
  }

  /**
   * 优雅停机阶段调用：清空订阅与内存缓冲，并向所有活跃订阅者发出 close 信号，
   * 让 SSE 连接立即清理心跳定时器并调用 res.end()（不伪造 done 事件，便于客户端无缝重连）。
   */
  closeAll(): number {
    const allSubs: Listener[] = [];
    for (const subs of this.listeners.values()) {
      for (const fn of subs) allSubs.push(fn);
    }
    this.listeners.clear();
    this.buffers.clear();
    this.statuses.clear();
    this.tombstones.clear();
    for (const fn of allSubs) {
      try { fn({ type: 'close' }); } catch { /* 单个连接关闭异常不影响其他订阅 */ }
    }
    return allSubs.length;
  }
}

export const platformTaskStream = new PlatformTaskStreamHub();

export function closeAll(): number {
  return platformTaskStream.closeAll();
}

export type FinishResultStreamerOptions = {
  /** 允许纯文本兜底时，在前导空白/可选 <think>...</think> 后确认非 JSON 开头即直接流式推送文本。 */
  allowPlainTextFinish?: boolean;
};

/**
 * 增量扫描平台任务工具计划 JSON（完整 {"name":"bambook_task","arguments":{"action":"finish","result":"..."}}
 * 或简写 {"action":"finish","result":"..."}），以及可选的纯文本问路快路径，
 * 一旦进入可安全展示的正文即逐字解码并回调 onDelta。
 * 严禁泄露工具调用 JSON、<think> 内部推理或连接凭据；若最终确认不是 bambook_task + finish 或命中凭据，调用 onDiscard 撤销已推送的预览。
 */
type JsonStringScan = {
  valueStart: number;
  end: number;
  closed: boolean;
  decoded?: string;
};

type TaskJsonHeaderScan = {
  rootArray: boolean;
  sawCallsArray: boolean;
  name?: string;
  action?: string;
  argsAction?: string;
  argsOutcome?: string;
  argsResultStart?: number;
  shorthandValueStart?: number;
};

function skipJsonWs(src: string, pos: number): number {
  let i = pos;
  while (i < src.length) {
    const code = src.charCodeAt(i);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) i++;
    else break;
  }
  return i;
}

function readJsonString(src: string, quoteIdx: number): JsonStringScan {
  let i = quoteIdx + 1;
  let hasEscape = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      hasEscape = true;
      i += 2;
      continue;
    }
    if (ch === '"') {
      const slice = src.slice(quoteIdx + 1, i);
      let decoded: string | undefined = slice;
      if (hasEscape) {
        try { decoded = JSON.parse(src.slice(quoteIdx, i + 1)) as string; } catch { decoded = undefined; }
      }
      return { valueStart: quoteIdx + 1, end: i + 1, closed: true, decoded };
    }
    i++;
  }
  return { valueStart: quoteIdx + 1, end: src.length, closed: false };
}

function skipJsonValue(src: string, pos: number): number {
  const i = skipJsonWs(src, pos);
  if (i >= src.length) return -1;
  const ch = src[i];
  if (ch === '"') {
    const str = readJsonString(src, i);
    return str.closed ? str.end : -1;
  }
  if (ch === '{' || ch === '[') {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let j = i; j < src.length; j++) {
      const c = src[j];
      if (inString) {
        if (escape) { escape = false; continue; }
        if (c === '\\') { escape = true; continue; }
        if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        depth--;
        if (depth === 0) return j + 1;
      }
    }
    return -1;
  }
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === ',' || c === '}' || c === ']' || c === ' ' || c === '\t' || c === '\n' || c === '\r') return j;
    j++;
  }
  return -1;
}

function scanObjectHeader(src: string, openBraceIdx: number, inArgs: boolean, out: TaskJsonHeaderScan): number {
  let i = openBraceIdx + 1;
  while (i < src.length) {
    i = skipJsonWs(src, i);
    if (i >= src.length) return -1;
    if (src[i] === '}') return i + 1;
    if (src[i] === ',') { i++; continue; }
    if (src[i] !== '"') return -1;
    const key = readJsonString(src, i);
    if (!key.closed || key.decoded === undefined) return -1;
    i = skipJsonWs(src, key.end);
    if (i >= src.length || src[i] !== ':') return -1;
    i = skipJsonWs(src, i + 1);
    if (i >= src.length) return -1;

    const k = key.decoded;
    const valCh = src[i];
    if (!inArgs) {
      if (k === 'calls' && valCh === '[') {
        out.sawCallsArray = true;
        return i;
      }
      if (k === 'name' && valCh === '"') {
        const val = readJsonString(src, i);
        if (!val.closed) return -1;
        out.name = val.decoded;
        i = val.end;
        continue;
      }
      if (k === 'action' && valCh === '"') {
        const val = readJsonString(src, i);
        if (!val.closed) return -1;
        out.action = val.decoded;
        i = val.end;
        continue;
      }
      if (k === 'arguments' && valCh === '{') {
        const next = scanObjectHeader(src, i, true, out);
        if (next === -1) return -1;
        i = next;
        continue;
      }
      if ((k === 'result' || k === 'text' || k === 'answer') && valCh === '"') {
        const val = readJsonString(src, i);
        if (out.shorthandValueStart === undefined) out.shorthandValueStart = val.valueStart;
        if (!val.closed) return -1;
        i = val.end;
        continue;
      }
    } else {
      if (k === 'action' && valCh === '"') {
        const val = readJsonString(src, i);
        if (!val.closed) return -1;
        out.argsAction = val.decoded;
        i = val.end;
        continue;
      }
      if (k === 'outcome' && valCh === '"') {
        const val = readJsonString(src, i);
        if (!val.closed) return -1;
        out.argsOutcome = val.decoded;
        i = val.end;
        continue;
      }
      if (k === 'result' && valCh === '"') {
        const val = readJsonString(src, i);
        if (out.argsResultStart === undefined) out.argsResultStart = val.valueStart;
        if (!val.closed) return -1;
        i = val.end;
        continue;
      }
    }

    const next = skipJsonValue(src, i);
    if (next === -1) return -1;
    i = next;
  }
  return -1;
}

function scanTaskJsonHeader(src: string, startPos: number): TaskJsonHeaderScan | null {
  let i = skipJsonWs(src, startPos);
  if (i >= src.length) return null;
  if (src.startsWith('```', i)) {
    const nl = src.indexOf('\n', i);
    if (nl === -1) return null;
    i = skipJsonWs(src, nl + 1);
    if (i >= src.length) return null;
  }
  const out: TaskJsonHeaderScan = { rootArray: false, sawCallsArray: false };
  if (src[i] === '[') {
    out.rootArray = true;
    return out;
  }
  if (src[i] !== '{') return null;
  scanObjectHeader(src, i, false, out);
  return out;
}

export function createFinishResultStreamer(
  onDelta: (chunk: string) => void,
  onDiscard: () => void,
  options?: FinishResultStreamerOptions,
) {
  const allowPlainTextFinish = options?.allowPlainTextFinish === true;
  let raw = '';
  let scanPos = 0;
  let leadingPos = 0;
  let mode: 'undecided' | 'json' | 'plain' = allowPlainTextFinish ? 'undecided' : 'json';
  let inMarkdownFence = false;
  let plainPending = '';
  let plainPrevChar = '';
  let plainScanTail = '';
  let plainAlphaBearerPending = false;
  let decodedLength = 0;
  let jsonPending = '';
  let jsonPrevChar = '';
  let jsonAlphaBearerPending = false;
  let insideResult = false;
  let finishedResult = false;
  let nameConfirmed = false;
  let discarded = false;
  let escapeMode = false;
  let unicodeBuf: string | null = null;
  let pendingHighSurrogate = '';

  const checkSensitiveDelta = (
    windowText: string,
    added: string,
    wasAlphaBearerPending: boolean,
  ): { hit: boolean; nextAlphaBearerPending: boolean } => {
    if (
      wasAlphaBearerPending
      && added.length > 0
      && ALPHA_ONLY_CHUNK_RE.test(added)
      && !OTHER_SENSITIVE_PREFIX_RE.test(windowText.slice(-Math.max(added.length + 12, 16)))
    ) {
      return { hit: false, nextAlphaBearerPending: true };
    }
    if (containsStreamSensitive(windowText)) return { hit: true, nextAlphaBearerPending: false };
    return { hit: false, nextAlphaBearerPending: BEARER_ALPHA_ONLY_TAIL_RE.test(windowText) };
  };

  const advanceLeading = (): 'wait' | 'ready' => {
    while (leadingPos < raw.length) {
      while (leadingPos < raw.length && /\s/.test(raw[leadingPos])) leadingPos++;
      if (leadingPos >= raw.length) return 'wait';
      const rest = raw.slice(leadingPos);
      if (rest[0] === '<') {
        const openMatch = /^<\s*think\b[^>]*>/i.exec(rest);
        if (openMatch) {
          const afterOpen = rest.slice(openMatch[0].length);
          const closeMatch = /<\/\s*think\s*>/i.exec(afterOpen);
          if (!closeMatch) return 'wait';
          leadingPos += openMatch[0].length + closeMatch.index + closeMatch[0].length;
          continue;
        }
        if (/^<\s*(?:t(?:h(?:i(?:n(?:k(?:\b[^>]*)?)?)?)?)?)?$/i.test(rest)) {
          return 'wait';
        }
      }
      return 'ready';
    }
    return 'wait';
  };

  const resolveMode = (): boolean => {
    if (mode !== 'undecided') return true;
    if (advanceLeading() === 'wait') return false;
    const rest = raw.slice(leadingPos);
    if (rest[0] === '{' || rest[0] === '[') {
      mode = 'json';
      return true;
    }
    if (rest[0] === '`') {
      if (/^`{1,2}$/.test(rest)) return false;
      if (rest.startsWith('```')) {
        const nl = rest.indexOf('\n');
        if (nl === -1) {
          if (rest.length < 32) return false;
          mode = 'json';
          return true;
        }
        const header = rest.slice(0, nl).trim();
        if (/^```[ \t]*json\b/i.test(header)) {
          mode = 'json';
          return true;
        }
        if (/^```[ \t]*(?:markdown|md|text)?$/i.test(header)) {
          let afterFence = leadingPos + nl + 1;
          while (afterFence < raw.length && /\s/.test(raw[afterFence])) afterFence++;
          if (afterFence >= raw.length) return false;
          if (raw[afterFence] === '{' || raw[afterFence] === '[') {
            mode = 'json';
            return true;
          }
          mode = 'plain';
          inMarkdownFence = true;
          scanPos = afterFence;
          return true;
        }
        mode = 'json';
        return true;
      }
    }
    mode = 'plain';
    scanPos = leadingPos;
    return true;
  };

  const pushPlain = () => {
    const added = raw.slice(scanPos);
    scanPos = raw.length;
    if (!added && !plainPending) return;
    const buf = plainPending + added;
    plainPending = '';

    const sensitiveWindow = boundaryPrefix(plainPrevChar) + buf;
    const scanWindow = plainScanTail + buf;
    const sensitive = checkSensitiveDelta(sensitiveWindow, added, plainAlphaBearerPending);
    plainAlphaBearerPending = sensitive.nextAlphaBearerPending;
    if (
      /<\s*\/?\s*think\b/i.test(buf)
      || /\bbambook_[a-z_]+\b/i.test(scanWindow)
      || /"(?:calls|arguments)"\s*:/.test(scanWindow)
      || sensitive.hit
    ) {
      plainPending = '';
      plainAlphaBearerPending = false;
      discarded = true;
      onDiscard();
      return;
    }

    if (inMarkdownFence) {
      const closeIdx = buf.search(/\r?\n```/);
      if (closeIdx >= 0) {
        const before = buf.slice(0, closeIdx);
        if (before) {
          const safeBefore = redactStreamSensitiveWithPrev(plainPrevChar, before);
          plainPrevChar = safeBefore[safeBefore.length - 1] ?? plainPrevChar;
          plainScanTail = (plainScanTail + safeBefore).slice(-PLAIN_SCAN_OVERLAP_CHARS);
          onDelta(safeBefore);
        }
        finishedResult = true;
        return;
      }
    }

    let hold = streamTailHoldLength(buf);
    const thinkTail = buf.match(/<\s*(?:\/?\s*(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?)?$/i);
    if (thinkTail) hold = Math.max(hold, thinkTail[0].length);
    const toolTail = buf.match(/\bb(?:a(?:m(?:b(?:o(?:o(?:k(?:_)?)?)?)?)?)?)?$/i);
    if (toolTail) hold = Math.max(hold, toolTail[0].length);
    if (inMarkdownFence) {
      const fenceTail = buf.match(/(?:\r?\n`{0,2}|`{1,2})$/);
      if (fenceTail) hold = Math.max(hold, fenceTail[0].length);
    }

    const safe = hold > 0 ? buf.slice(0, buf.length - hold) : buf;
    plainPending = hold > 0 ? buf.slice(buf.length - hold) : '';
    if (safe) {
      const safeOut = redactStreamSensitiveWithPrev(plainPrevChar, safe);
      plainPrevChar = safeOut[safeOut.length - 1] ?? plainPrevChar;
      plainScanTail = (plainScanTail + safeOut).slice(-PLAIN_SCAN_OVERLAP_CHARS);
      onDelta(safeOut);
    }
  };

  const flushJsonDecoded = (added: string, force = false) => {
    if (discarded || (!added && !jsonPending)) return;
    if (added) {
      if (decodedLength + added.length > MAX_STREAM_SCAN_BUFFER_CHARS) {
        jsonPending = '';
        raw = '';
        decodedLength = 0;
        discarded = true;
        onDiscard();
        return;
      }
      decodedLength += added.length;
    }
    const buf = jsonPending + added;
    jsonPending = '';
    const scanWindow = boundaryPrefix(jsonPrevChar) + buf;
    const sensitive = checkSensitiveDelta(scanWindow, added, jsonAlphaBearerPending);
    jsonAlphaBearerPending = sensitive.nextAlphaBearerPending;
    if (sensitive.hit) {
      jsonPending = '';
      jsonAlphaBearerPending = false;
      discarded = true;
      onDiscard();
      return;
    }
    if (force) {
      if (buf) {
        const safeOut = redactStreamSensitiveWithPrev(jsonPrevChar, buf);
        jsonPrevChar = safeOut[safeOut.length - 1] ?? jsonPrevChar;
        onDelta(safeOut);
      }
      return;
    }
    const hold = streamTailHoldLength(buf);
    const safe = hold > 0 ? buf.slice(0, buf.length - hold) : buf;
    jsonPending = hold > 0 ? buf.slice(buf.length - hold) : '';
    if (safe) {
      jsonPrevChar = safe[safe.length - 1];
      onDelta(safe);
    }
  };

  const MAX_LEADING_HEADER_SCAN_CHARS = 8_192;
  const discardOnLeadingOverflow = (): false => {
    if (raw.length - leadingPos > MAX_LEADING_HEADER_SCAN_CHARS) {
      raw = '';
      discarded = true;
      onDiscard();
    }
    return false;
  };
  const tryLocateResultStart = () => {
    if (advanceLeading() === 'wait') return discardOnLeadingOverflow();
    const header = scanTaskJsonHeader(raw, leadingPos);
    if (!header) return discardOnLeadingOverflow();
    if (header.rootArray || header.sawCallsArray) {
      discarded = true;
      onDiscard();
      return false;
    }
    if (header.name !== undefined && header.name !== 'bambook_task') {
      discarded = true;
      onDiscard();
      return false;
    }
    if (header.name === 'bambook_task') {
      // 须先确认 arguments.action === 'finish' 后再进入正文预览流，避免 {"result":"...","action":"question"} 提前外泄草稿。
      if (header.argsAction === undefined) return discardOnLeadingOverflow();
      if (header.argsAction !== 'finish') {
        discarded = true;
        onDiscard();
        return false;
      }
      if (header.argsResultStart === undefined) return discardOnLeadingOverflow();
      scanPos = header.argsResultStart;
      insideResult = true;
      nameConfirmed = true;
      return true;
    }
    // 兼容 "arguments" 先于 "name" 到达的键序：仅在明确命中 bambook_task 专属签名（action === 'finish' 且 outcome 为 succeeded|stopped|failed）时先行流式推送，随后核对末尾 "name" 与 verifyFinal，不符即 onDiscard()。
    if (header.name === undefined && header.argsAction !== undefined) {
      if (header.argsAction !== 'finish') {
        discarded = true;
        onDiscard();
        return false;
      }
      if (
        header.argsOutcome !== 'succeeded'
        && header.argsOutcome !== 'stopped'
        && header.argsOutcome !== 'failed'
      ) {
        return discardOnLeadingOverflow();
      }
      if (header.argsResultStart === undefined) return discardOnLeadingOverflow();
      scanPos = header.argsResultStart;
      insideResult = true;
      nameConfirmed = false;
      return true;
    }
    // 简写 JSON：{"action":"finish","result":"..."} 或 {"action":"answer","text":"..."}
    if (header.action !== undefined && header.action !== 'finish' && header.action !== 'answer') {
      discarded = true;
      onDiscard();
      return false;
    }
    if (header.action === undefined || header.shorthandValueStart === undefined) return discardOnLeadingOverflow();
    scanPos = header.shorthandValueStart;
    insideResult = true;
    nameConfirmed = true;
    return true;
  };

  const checkDeferredNameHeader = () => {
    if (discarded || nameConfirmed || mode !== 'json') return;
    const header = scanTaskJsonHeader(raw, leadingPos);
    if (!header) return;
    if (header.rootArray || header.sawCallsArray || (header.name !== undefined && header.name !== 'bambook_task')) {
      jsonPending = '';
      discarded = true;
      onDiscard();
      return;
    }
    if (header.name === 'bambook_task') {
      nameConfirmed = true;
    }
  };

  return {
    push(chunk: string) {
      if (!chunk || discarded) return;
      if (finishedResult) {
        if (nameConfirmed || mode !== 'json') return;
        if (raw.length + chunk.length > MAX_STREAM_SCAN_BUFFER_CHARS) {
          raw = '';
          discarded = true;
          onDiscard();
          return;
        }
        raw += chunk;
        checkDeferredNameHeader();
        return;
      }
      if (raw.length + chunk.length > MAX_STREAM_SCAN_BUFFER_CHARS) {
        plainPending = '';
        plainPrevChar = '';
        plainScanTail = '';
        plainAlphaBearerPending = false;
        jsonPending = '';
        jsonPrevChar = '';
        jsonAlphaBearerPending = false;
        raw = '';
        decodedLength = 0;
        discarded = true;
        onDiscard();
        return;
      }
      raw += chunk;
      if (mode === 'undecided' && !resolveMode()) return;
      if (mode === 'plain') {
        pushPlain();
        return;
      }
      if (!insideResult && !tryLocateResultStart()) return;

      let out = '';
      while (scanPos < raw.length) {
        const ch = raw[scanPos++];
        if (unicodeBuf !== null) {
          unicodeBuf += ch;
          if (unicodeBuf.length === 4) {
            const code = parseInt(unicodeBuf, 16);
            unicodeBuf = null;
            if (!Number.isNaN(code)) {
              const decoded = String.fromCharCode(code);
              if (code >= 0xd800 && code <= 0xdbff) {
                pendingHighSurrogate = decoded;
              } else if (pendingHighSurrogate) {
                out += pendingHighSurrogate + decoded;
                pendingHighSurrogate = '';
              } else {
                out += decoded;
              }
            }
          }
          continue;
        }
        if (escapeMode) {
          escapeMode = false;
          if (ch === 'u') { unicodeBuf = ''; continue; }
          const mapped = ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch === 'b' ? '\b' : ch === 'f' ? '\f' : ch;
          if (pendingHighSurrogate) { out += pendingHighSurrogate; pendingHighSurrogate = ''; }
          out += mapped;
          continue;
        }
        if (ch === '\\') {
          escapeMode = true;
          continue;
        }
        if (ch === '"') {
          finishedResult = true;
          break;
        }
        if (pendingHighSurrogate) {
          out += pendingHighSurrogate;
          pendingHighSurrogate = '';
        }
        out += ch;
      }
      if (finishedResult && !nameConfirmed) {
        checkDeferredNameHeader();
        if (discarded) return;
      }
      flushJsonDecoded(out, finishedResult);
    },
    verifyFinal(planOrBatch: { name: string; arguments: Record<string, unknown> } | ReadonlyArray<{ name: string; arguments: Record<string, unknown> }>) {
      if (discarded) return;
      const single = Array.isArray(planOrBatch) ? (planOrBatch.length === 1 ? planOrBatch[0] : undefined) : planOrBatch;
      if (!single || single.name !== 'bambook_task' || single.arguments.action !== 'finish') {
        discarded = true;
        onDiscard();
        return;
      }
      if (mode === 'plain' && !finishedResult && plainPending) {
        if (containsStreamSensitive(boundaryPrefix(plainPrevChar) + plainPending)) {
          plainPending = '';
          discarded = true;
          onDiscard();
          return;
        }
        const tail = inMarkdownFence ? plainPending.replace(/\r?\n?```[ \t]*$/, '') : plainPending;
        plainPending = '';
        if (tail) {
          const safeTail = redactStreamSensitiveWithPrev(plainPrevChar, tail);
          plainPrevChar = safeTail[safeTail.length - 1] ?? plainPrevChar;
          onDelta(safeTail);
        }
      } else if (mode === 'json' && jsonPending) {
        flushJsonDecoded('', true);
      }
    },
    reset() {
      raw = '';
      scanPos = 0;
      leadingPos = 0;
      mode = allowPlainTextFinish ? 'undecided' : 'json';
      inMarkdownFence = false;
      plainPending = '';
      plainPrevChar = '';
      plainScanTail = '';
      plainAlphaBearerPending = false;
      decodedLength = 0;
      jsonPending = '';
      jsonPrevChar = '';
      jsonAlphaBearerPending = false;
      insideResult = false;
      finishedResult = false;
      nameConfirmed = false;
      discarded = false;
      escapeMode = false;
      unicodeBuf = null;
      pendingHighSurrogate = '';
    },
    discard() {
      if (!discarded) {
        discarded = true;
        onDiscard();
      }
    },
  };
}
