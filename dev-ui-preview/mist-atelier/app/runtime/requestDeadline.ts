export function taskUploadTimeoutMs(bytes: number) {
  return 45_000 + Math.ceil(bytes / (64 * 1024)) * 1000;
}

export async function withRequestDeadline<T>(controller: AbortController, timeout: number, message: string, request: (signal: AbortSignal, markProgress: () => void) => Promise<T>): Promise<T> {
  const { signal } = controller;
  signal.throwIfAborted();
  let timer: number | undefined;
  const markProgress = () => {
    window.clearTimeout(timer);
    if (!signal.aborted) timer = window.setTimeout(() => controller.abort(new Error(message)), timeout);
  };
  markProgress();
  let onAbort: () => void = () => {};
  // Release the request slot even if the request or response processing does not settle after abort.
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([request(signal, markProgress), interrupted]);
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
