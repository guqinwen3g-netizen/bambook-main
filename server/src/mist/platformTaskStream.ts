/** 平台任务实时输出流（内存中转，不落库）：用于在模型生成 finish.result 时向前端逐字推送。 */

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
    const clean = label.replace(/[\u0000-\u001f\u007f\s]+/gu, ' ').trim().slice(0, 120);
    if (!clean || this.statuses.get(key) === clean) return;
    this.statuses.set(key, clean);
    this.emit(key, { type: 'status', label: clean });
  }

  append(key: string, chunk: string) {
    if (!chunk) return;
    this.statuses.delete(key);
    this.buffers.set(key, (this.buffers.get(key) ?? '') + chunk);
    this.emit(key, { type: 'delta', chunk });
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

const STREAM_CREDENTIAL_RE = /\b(?:bma1|bmc1|bmt1)_[A-Za-z0-9_-]+|\b(?:Bearer\s+|sk-)[A-Za-z0-9_-]{8,}/i;
/** 凭据前缀尚未满足判定长度时整段扣住，避免先露出部分字符。 */
const CREDENTIAL_TAIL_RE = /\b(?:s(?:k(?:-[A-Za-z0-9_-]{0,7})?)?|B(?:e(?:a(?:r(?:e(?:r(?:\s+[A-Za-z0-9_-]{0,7})?)?)?)?)?)?|bm(?:[act](?:1_?)?)?)$/i;
const THINK_TAG_RE = /<\s*\/?\s*think(?:ing)?\b/i;
const CLOSE_THINK_RE = /<\/\s*think(?:ing)?\s*>/i;
/** 纯文本首段缓存上限：未见换行且未满该长度时不放行，防止服务端预填 <think> 的模型把推理正文先推给前端。 */
const PLAIN_GATE_CHARS = 120;

/**
 * 在（可能未完整的）JSON 文本中定位 path 指向的字符串值，返回开引号之后的下标；尚未出现返回 -1。
 * 只匹配自首个 `{` 起的直接对象嵌套路径，数组内（如 citations[].text）的同名键不会命中。
 */
function locateJsonStringValue(text: string, path: readonly string[]): number {
  const start = text.indexOf('{');
  if (start < 0) return -1;
  const stack: Array<{ obj: boolean; key: string | null; expectKey: boolean }> = [];
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      let s = '';
      let closed = false;
      while (j < text.length) {
        const c = text[j];
        if (c === '\\') {
          if (j + 1 >= text.length) break;
          s += text[j + 1];
          j += 2;
          continue;
        }
        if (c === '"') { closed = true; break; }
        s += c;
        j++;
      }
      const top = stack[stack.length - 1];
      if (top?.obj && top.expectKey) {
        if (!closed) return -1;
        top.key = s;
        top.expectKey = false;
      } else if (
        top?.obj && top.key !== null
        && stack.length === path.length
        && stack.every((frame, k) => frame.obj && frame.key === path[k])
      ) {
        return i + 1;
      } else if (!closed) {
        return -1;
      }
      i = j + 1;
      continue;
    }
    if (ch === '{') stack.push({ obj: true, key: null, expectKey: true });
    else if (ch === '[') stack.push({ obj: false, key: null, expectKey: false });
    else if (ch === '}' || ch === ']') {
      stack.pop();
      if (!stack.length) return -1;
    } else if (ch === ',') {
      const top = stack[stack.length - 1];
      if (top?.obj) { top.key = null; top.expectKey = true; }
    }
    i++;
  }
  return -1;
}

/** 读取 path 指向的已闭合字符串值；尚未出现或未闭合返回 undefined。 */
function readJsonStringValue(text: string, path: readonly string[]): string | undefined {
  const from = locateJsonStringValue(text, path);
  if (from < 0) return undefined;
  let j = from;
  while (j < text.length) {
    if (text[j] === '\\') { j += 2; continue; }
    if (text[j] === '"') {
      try { return JSON.parse(`"${text.slice(from, j)}"`) as string; } catch { return text.slice(from, j); }
    }
    j++;
  }
  return undefined;
}

/**
 * 增量扫描平台任务工具计划 JSON（完整 {"name":"bambook_task","arguments":{"action":"finish","result":"..."}}
 * 或简写 {"action":"finish","result":"..."}），以及可选的纯文本问路快路径，
 * 一旦进入可安全展示的正文即逐字解码并回调 onDelta。
 * 严禁泄露工具调用 JSON 或 <think> 内部推理；若最终确认不是 bambook_task + finish，调用 onDiscard 撤销已推送的预览。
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
  let plainStart = 0;
  let plainReleased = false;
  let plainPending = '';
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
        const openMatch = /^<\s*think(?:ing)?\b[^>]*>/i.exec(rest);
        if (openMatch) {
          const afterOpen = rest.slice(openMatch[0].length);
          const closeMatch = CLOSE_THINK_RE.exec(afterOpen);
          if (!closeMatch) return 'wait';
          leadingPos += openMatch[0].length + closeMatch.index + closeMatch[0].length;
          continue;
        }
        if (/^<\s*(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?(?:\b[^>]*)?)?)?)?)?)?$/i.test(rest)) {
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
          plainStart = afterFence;
          scanPos = afterFence;
          return true;
        }
        mode = 'json';
        return true;
      }
    }
    mode = 'plain';
    plainStart = leadingPos;
    scanPos = leadingPos;
    return true;
  };

  const plainLeaks = (fullPlain: string, buf: string) =>
    THINK_TAG_RE.test(buf)
    || /\bbambook_[a-z_]+\b/i.test(fullPlain)
    || /"(?:calls|arguments|action)"\s*:/.test(fullPlain)
    || STREAM_CREDENTIAL_RE.test(fullPlain);

  /**
   * 纯文本模式：首段先缓存（见 PLAIN_GATE_CHARS）；遇到孤立 </think>/</thinking> 视为此前全是推理，
   * 已推送过则撤回预览，并从标签之后重新判定、继续流式推送。
   */
  const pushPlain = (): 'reroute' | 'done' => {
    const body = raw.slice(plainStart);
    const close = CLOSE_THINK_RE.exec(body);
    if (close) {
      if (plainReleased) onDiscard();
      leadingPos = plainStart + close.index + close[0].length;
      plainStart = leadingPos;
      scanPos = leadingPos;
      mode = 'undecided';
      inMarkdownFence = false;
      plainPending = '';
      plainReleased = false;
      return 'reroute';
    }
    if (!plainReleased) {
      if (plainLeaks(body, body)) {
        discarded = true;
        onDiscard();
        return 'done';
      }
      if (!body.includes('\n') && body.length < PLAIN_GATE_CHARS) return 'done';
      plainReleased = true;
      scanPos = plainStart;
    }
    emitPlain();
    return 'done';
  };

  const emitPlain = () => {
    const added = raw.slice(scanPos);
    scanPos = raw.length;
    if (!added && !plainPending) return;
    const buf = plainPending + added;
    plainPending = '';

    if (plainLeaks(raw.slice(plainStart), buf)) {
      discarded = true;
      onDiscard();
      return;
    }

    if (inMarkdownFence) {
      const closeIdx = buf.search(/\r?\n```/);
      if (closeIdx >= 0) {
        const before = buf.slice(0, closeIdx);
        if (before) onDelta(before);
        finishedResult = true;
        return;
      }
    }

    let hold = 0;
    const thinkTail = buf.match(/<\s*(?:\/?\s*(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?\s*)?)?)?)?)?)?$/i);
    if (thinkTail) hold = Math.max(hold, thinkTail[0].length);
    const toolTail = buf.match(/\bb(?:a(?:m(?:b(?:o(?:o(?:k(?:_)?)?)?)?)?)?)?$/i);
    if (toolTail) hold = Math.max(hold, toolTail[0].length);
    const credentialTail = buf.match(CREDENTIAL_TAIL_RE);
    if (credentialTail) hold = Math.max(hold, credentialTail[0].length);
    // 疑似工具 JSON 起点（`{"` 或末尾孤立 `{`）起全部扣住，直到确认或收尾。
    const jsonStart = buf.search(/\{\s*(?:"|$)/);
    if (jsonStart >= 0) hold = Math.max(hold, buf.length - jsonStart);
    if (inMarkdownFence) {
      const fenceTail = buf.match(/(?:\r?\n`{0,2}|`{1,2})$/);
      if (fenceTail) hold = Math.max(hold, fenceTail[0].length);
    }

    const safe = hold > 0 ? buf.slice(0, buf.length - hold) : buf;
    plainPending = hold > 0 ? buf.slice(buf.length - hold) : '';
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
    const name = readJsonStringValue(jsonSlice, ['name']);
    if (name !== undefined && name !== 'bambook_task') {
      discarded = true;
      onDiscard();
      return false;
    }
    if (name !== undefined) {
      const action = readJsonStringValue(jsonSlice, ['arguments', 'action']);
      if (action !== undefined && action !== 'finish') {
        discarded = true;
        onDiscard();
        return false;
      }
      const resultAt = locateJsonStringValue(jsonSlice, ['arguments', 'result']);
      if (resultAt < 0) return false;
      scanPos = leadingPos + resultAt;
      insideResult = true;
      return true;
    }
    // 简写 JSON：只认顶层 {"action":"finish","result":"..."} 或 {"action":"answer","text":"..."}
    const action = readJsonStringValue(jsonSlice, ['action']);
    if (action === undefined) return false;
    if (action !== 'finish' && action !== 'answer') {
      discarded = true;
      onDiscard();
      return false;
    }
    const valueAt = locateJsonStringValue(jsonSlice, [action === 'finish' ? 'result' : 'text']);
    if (valueAt < 0) return false;
    scanPos = leadingPos + valueAt;
    insideResult = true;
    return true;
  };

  return {
    push(chunk: string) {
      if (!chunk || discarded || finishedResult) return;
      raw += chunk;
      for (;;) {
        if (mode === 'undecided' && !resolveMode()) return;
        if (mode !== 'plain') break;
        if (pushPlain() === 'done') return;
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
      if (out) onDelta(out);
    },
    verifyFinal(planOrBatch: { name: string; arguments: Record<string, unknown> } | ReadonlyArray<{ name: string; arguments: Record<string, unknown> }>) {
      if (discarded) return;
      const single = Array.isArray(planOrBatch) ? (planOrBatch.length === 1 ? planOrBatch[0] : undefined) : planOrBatch;
      if (!single || single.name !== 'bambook_task' || single.arguments.action !== 'finish') {
        discarded = true;
        onDiscard();
        return;
      }
      if (mode === 'plain' && !finishedResult && !plainReleased) {
        plainReleased = true;
        scanPos = plainStart;
        emitPlain();
        if (discarded) return;
      }
      if (mode === 'plain' && !finishedResult && plainPending) {
        const tail = inMarkdownFence ? plainPending.replace(/\r?\n?```[ \t]*$/, '') : plainPending;
        plainPending = '';
        if (tail) onDelta(tail);
      }
    },
    reset() {
      raw = '';
      scanPos = 0;
      leadingPos = 0;
      mode = allowPlainTextFinish ? 'undecided' : 'json';
      inMarkdownFence = false;
      plainStart = 0;
      plainReleased = false;
      plainPending = '';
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
