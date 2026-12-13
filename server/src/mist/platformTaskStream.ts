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

/**
 * 增量扫描平台任务工具计划 JSON（{"name":"bambook_task","arguments":{"action":"finish","result":"..."}}），
 * 一旦进入 result 字符串值即逐字解码并回调 onDelta。
 * 若最终确认不是 bambook_task + finish，调用 onDiscard 撤销已推送的预览。
 */
export function createFinishResultStreamer(onDelta: (chunk: string) => void, onDiscard: () => void) {
  let raw = '';
  let scanPos = 0;
  let insideResult = false;
  let finishedResult = false;
  let discarded = false;
  let escapeMode = false;
  let unicodeBuf: string | null = null;
  let pendingHighSurrogate = '';

  const flushChar = (ch: string) => {
    if (!ch || discarded) return;
    const code = ch.charCodeAt(0);
    if (code >= 0xd800 && code <= 0xdbff) {
      pendingHighSurrogate = ch;
      return;
    }
    if (pendingHighSurrogate) {
      const out = pendingHighSurrogate + ch;
      pendingHighSurrogate = '';
      onDelta(out);
      return;
    }
    onDelta(ch);
  };

  const tryLocateResultStart = () => {
    if (/"calls"\s*:\s*\[/.test(raw)) {
      discarded = true;
      onDiscard();
      return false;
    }
    // 确认模型正在输出 bambook_task 且尚未出现非 finish 的 action
    if (!/"name"\s*:\s*"bambook_task"/.test(raw)) return false;
    const actionMatch = /"action"\s*:\s*"([^"]*)"/.exec(raw);
    if (actionMatch && actionMatch[1] !== 'finish') {
      discarded = true;
      onDiscard();
      return false;
    }
    const resultMatch = /"result"\s*:\s*"/.exec(raw);
    if (!resultMatch) return false;
    scanPos = resultMatch.index + resultMatch[0].length;
    insideResult = true;
    return true;
  };

  return {
    push(chunk: string) {
      if (!chunk || discarded || finishedResult) return;
      raw += chunk;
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
      }
    },
    reset() {
      raw = '';
      scanPos = 0;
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
