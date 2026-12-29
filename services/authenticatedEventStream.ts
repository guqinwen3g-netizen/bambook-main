const MAX_SSE_BUFFER_CHARS = 1024 * 1024;
const SSE_CONNECT_TIMEOUT_MS = 15_000;
const SSE_IDLE_TIMEOUT_MS = 90_000;

/** Fetch SSE keeps session credentials in headers, never in an event URL. */
export function authenticatedEventStream(options: {
  snapshot: () => { url: string; headers: Record<string, string>; identity: string };
  observe: (changed: () => void) => () => void;
  onEvent: (event: string, data: string) => void;
  onOpen?: () => void;
}): () => void {
  let disposed = false, generation = 0, identity = '', controller: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined, delay = 1000;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const clearTimers = () => {
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = undefined; }
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
  };
  const cancel = () => { clearTimers(); controller?.abort(); if (retry) clearTimeout(retry); retry = undefined; };
  const safeSnapshot = () => {
    try { return options.snapshot(); } catch { return null; }
  };
  const scheduleRetry = () => {
    if (disposed || retry) return;
    retry = setTimeout(() => { retry = undefined; void connect(); }, delay);
    delay = Math.min(delay * 2, 30000);
  };
  const connect = async () => {
    if (disposed) return;
    const currentGeneration = ++generation;
    const snapshot = safeSnapshot();
    if (!snapshot) { scheduleRetry(); return; }
    identity = snapshot.identity;
    controller = new AbortController();
    const activeController = controller;
    const signal = activeController.signal;
    let timedOut = false;
    const current = () => !disposed && !signal.aborted && generation === currentGeneration && safeSnapshot()?.identity === identity;
    let terminal = false;
    try {
      connectTimer = setTimeout(() => { timedOut = true; activeController.abort(); }, SSE_CONNECT_TIMEOUT_MS);
      const response = await fetch(snapshot.url, { headers: { ...snapshot.headers, Accept: 'text/event-stream' },
        credentials: snapshot.headers.Authorization ? 'omit' : 'include', signal });
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = undefined; }
      if (!current()) { void response.body?.cancel().catch(() => {}); return; }
      if (response.status === 401 || response.status === 403) { terminal = true; void response.body?.cancel().catch(() => {}); return; }
      if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        void response.body?.cancel().catch(() => {});
        throw new Error('Event stream unavailable');
      }
      delay = 1000;
      options.onOpen?.();
      const reader = response.body.getReader(), decoder = new TextDecoder();
      const readWithIdleTimeout = () => new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
        if (idleTimer) clearTimeout(idleTimer);
        const onAbort = () => {
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
          reject(new Error('Event stream idle timeout'));
        };
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
        idleTimer = setTimeout(() => {
          timedOut = true;
          activeController.abort();
          onAbort();
        }, SSE_IDLE_TIMEOUT_MS);
        reader.read().then(
          value => {
            if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
            signal.removeEventListener('abort', onAbort);
            resolve(value);
          },
          err => {
            if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
            signal.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });
      let buffer = '', event = 'message', data: string[] = [], dataChars = 0;
      const line = (value: string) => {
        if (!value) {
          if (data.length && current()) options.onEvent(event, data.join('\n'));
          event = 'message'; data = []; dataChars = 0; return;
        }
        if (value.startsWith(':')) return;
        const separator = value.indexOf(':');
        const field = separator < 0 ? value : value.slice(0, separator);
        const content = separator < 0 ? '' : value.slice(separator + 1).replace(/^ /, '');
        if (field === 'event') event = content;
        if (field === 'data') {
          dataChars += content.length + 1;
          if (dataChars > MAX_SSE_BUFFER_CHARS) throw new Error('Event stream buffer limit exceeded');
          data.push(content);
        }
        // Server has no replay cursor contract; do not invent Last-Event-ID replay.
      };
      try {
        while (current()) {
          const chunk = await readWithIdleTimeout();
          if (!current() || chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          if (buffer.length > MAX_SSE_BUFFER_CHARS) throw new Error('Event stream buffer limit exceeded');
          let newline: number;
          while ((newline = buffer.indexOf('\n')) >= 0) {
            line(buffer.slice(0, newline).replace(/\r$/, '')); buffer = buffer.slice(newline + 1);
          }
          if (buffer.length > MAX_SSE_BUFFER_CHARS) throw new Error('Event stream buffer limit exceeded');
        }
      } finally {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
        await reader.cancel().catch(() => {});
        try { reader.releaseLock(); } catch { /* reader may still have a pending read after idle abort */ }
      }
    } catch { /* Transient stream failures reconnect without logging credentials. */ }
    finally {
      if (generation === currentGeneration) clearTimers();
      if (!disposed && !terminal && generation === currentGeneration && (timedOut || !signal.aborted) && safeSnapshot()?.identity === identity) {
        scheduleRetry();
      }
    }
  };
  const changed = () => {
    if (disposed) return;
    const next = safeSnapshot();
    if (!next) {
      cancel();
      ++generation;
      identity = '';
      return;
    }
    if (next.identity === identity) return;
    cancel(); ++generation; delay = 1000; void connect();
  };
  void connect();
  const stopObserving = options.observe(changed);
  return () => { disposed = true; ++generation; cancel(); stopObserving(); };
}
