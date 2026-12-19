/** 平台任务实时输出流（内存中转，不落库）：用于在模型生成 finish.result 时向前端逐字推送。 */
import { containsCredential, credentialTailHoldLength, redactCredentials } from './redactCredentials';

export const MAX_STREAM_BUFFER_CHARS = 64 * 1024;
export const MAX_STREAM_SCAN_BUFFER_CHARS = 1024 * 1024;

export type PlatformTaskAbortReason = 'paused' | 'cancelled';

export type PlatformTaskStreamEvent =
  | { type: 'delta'; chunk: string }
  | { type: 'status'; label: string }
  | { type: 'reset' }
  | { type: 'done'; state?: string }
  | { type: 'close' };

type Listener = (event: PlatformTaskStreamEvent) => void;
type AbortListener = (reason: PlatformTaskAbortReason) => void;

class PlatformTaskStreamHub {
  private buffers = new Map<string, string>();
  private statuses = new Map<string, string>();
  private listeners = new Map<string, Set<Listener>>();
  private abortListeners = new Map<string, Set<AbortListener>>();

  private emit(key: string, event: Parameters<Listener>[0]) {
    const subs = this.listeners.get(key);
    if (!subs) return;
    for (const fn of Array.from(subs)) {
      try { fn(event); } catch { /* 单个连接异常不影响其他订阅 */ }
    }
  }

  reset(key: string) {
    this.buffers.delete(key);
    this.emit(key, { type: 'reset' });
  }

  setStatus(key: string, label: string) {
    const clean = redactCredentials(label).replace(/[\u0000-\u001f\u007f\s]+/gu, ' ').trim().slice(0, 120);
    if (!clean || this.statuses.get(key) === clean) return;
    this.statuses.set(key, clean);
    this.emit(key, { type: 'status', label: clean });
  }

  append(key: string, chunk: string) {
    if (!chunk) return;
    this.statuses.delete(key);
    const safeChunk = redactCredentials(chunk);
    const prev = this.buffers.get(key) ?? '';
    if (prev.length < MAX_STREAM_BUFFER_CHARS) {
      const remaining = MAX_STREAM_BUFFER_CHARS - prev.length;
      const sliceEnd = safeChunk.length > remaining && remaining > 0 && /[\uD800-\uDBFF]/.test(safeChunk[remaining - 1])
        ? remaining - 1
        : remaining;
      this.buffers.set(key, prev + safeChunk.slice(0, Math.max(0, sliceEnd)));
    }
    this.emit(key, { type: 'delta', chunk: safeChunk });
  }

  clear(key: string) {
    this.buffers.delete(key);
    this.emit(key, { type: 'reset' });
  }

  complete(key: string, state?: string) {
    this.buffers.delete(key);
    this.statuses.delete(key);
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
   * 2) 向所有等待中的 SSE 订阅者推送带终态/暂停态的 done 事件，促使其优雅断流并释放配额。
   */
  abort(key: string, reason: PlatformTaskAbortReason): number {
    this.buffers.delete(key);
    this.statuses.delete(key);
    const handlers = this.abortListeners.get(key);
    const snapshot = handlers ? Array.from(handlers) : [];
    for (const fn of snapshot) {
      try { fn(reason); } catch { /* 单个中止回调异常不影响其余回调与 SSE 收束 */ }
    }
    this.buffers.delete(key);
    this.statuses.delete(key);
    this.emit(key, { type: 'done', state: reason });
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

  snapshot(key: string): string {
    return this.buffers.get(key) ?? '';
  }

  statusSnapshot(key: string): string {
    return this.statuses.get(key) ?? '';
  }

  subscribe(key: string, fn: Listener): () => void {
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
  let decodedResult = '';
  let jsonPending = '';
  let insideResult = false;
  let finishedResult = false;
  let discarded = false;
  let escapeMode = false;
  let unicodeBuf: string | null = null;
  let pendingHighSurrogate = '';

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

    const fullPlain = raw.slice(leadingPos);
    if (
      /<\s*\/?\s*think\b/i.test(buf)
      || /\bbambook_[a-z_]+\b/i.test(fullPlain)
      || /"(?:calls|arguments)"\s*:/.test(fullPlain)
      || containsCredential(fullPlain)
    ) {
      plainPending = '';
      discarded = true;
      onDiscard();
      return;
    }

    if (inMarkdownFence) {
      const closeIdx = buf.search(/\r?\n```/);
      if (closeIdx >= 0) {
        const before = buf.slice(0, closeIdx);
        if (before) onDelta(redactCredentials(before));
        finishedResult = true;
        return;
      }
    }

    let hold = credentialTailHoldLength(buf);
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
    if (safe) onDelta(redactCredentials(safe));
  };

  const flushJsonDecoded = (added: string, force = false) => {
    if (discarded || (!added && !jsonPending)) return;
    if (added) {
      if (decodedResult.length + added.length > MAX_STREAM_SCAN_BUFFER_CHARS) {
        jsonPending = '';
        raw = '';
        decodedResult = '';
        discarded = true;
        onDiscard();
        return;
      }
      decodedResult += added;
    }
    if (containsCredential(decodedResult)) {
      jsonPending = '';
      discarded = true;
      onDiscard();
      return;
    }
    const buf = jsonPending + added;
    jsonPending = '';
    if (force) {
      if (buf) onDelta(redactCredentials(buf));
      return;
    }
    const hold = credentialTailHoldLength(buf);
    const safe = hold > 0 ? buf.slice(0, buf.length - hold) : buf;
    jsonPending = hold > 0 ? buf.slice(buf.length - hold) : '';
    if (safe) onDelta(safe);
  };

  const tryLocateResultStart = () => {
    if (advanceLeading() === 'wait') return false;
    const jsonSlice = raw.slice(leadingPos);
    if (/"calls"\s*:\s*\[/.test(jsonSlice)) {
      discarded = true;
      onDiscard();
      return false;
    }
    const nameMatch = /"name"\s*:\s*"([^"]*)"/.exec(jsonSlice);
    if (nameMatch && nameMatch[1] !== 'bambook_task') {
      discarded = true;
      onDiscard();
      return false;
    }
    const actionMatch = /"action"\s*:\s*"([^"]*)"/.exec(jsonSlice);
    if (nameMatch) {
      // 须先确认 action === 'finish' 后再进入正文预览流，避免 {"result":"...","action":"question"} 提前外泄草稿。
      if (!actionMatch) return false;
      if (actionMatch[1] !== 'finish') {
        discarded = true;
        onDiscard();
        return false;
      }
      const resultMatch = /"result"\s*:\s*"/.exec(jsonSlice);
      if (!resultMatch) return false;
      scanPos = leadingPos + resultMatch.index + resultMatch[0].length;
      insideResult = true;
      return true;
    }
    // 简写 JSON：{"action":"finish","result":"..."} 或 {"action":"answer","text":"..."}
    if (actionMatch && actionMatch[1] !== 'finish' && actionMatch[1] !== 'answer') {
      discarded = true;
      onDiscard();
      return false;
    }
    if (!actionMatch) return false;
    const shorthandMatch = /"(?:result|text|answer)"\s*:\s*"/.exec(jsonSlice);
    if (!shorthandMatch) return false;
    scanPos = leadingPos + shorthandMatch.index + shorthandMatch[0].length;
    insideResult = true;
    return true;
  };

  return {
    push(chunk: string) {
      if (!chunk || discarded || finishedResult) return;
      if (raw.length + chunk.length > MAX_STREAM_SCAN_BUFFER_CHARS) {
        plainPending = '';
        jsonPending = '';
        raw = '';
        decodedResult = '';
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
        if (containsCredential(raw.slice(leadingPos))) {
          plainPending = '';
          discarded = true;
          onDiscard();
          return;
        }
        const tail = inMarkdownFence ? plainPending.replace(/\r?\n?```[ \t]*$/, '') : plainPending;
        plainPending = '';
        if (tail) onDelta(redactCredentials(tail));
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
      decodedResult = '';
      jsonPending = '';
      insideResult = false;
      finishedResult = false;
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
