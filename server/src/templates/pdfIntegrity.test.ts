import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
const { page, context, launchMock, newContextMock, listeners } = vi.hoisted(() => ({
  page: { setContent: vi.fn(), addStyleTag: vi.fn(), evaluate: vi.fn(), pdf: vi.fn(), close: vi.fn(async () => {}) },
  context: { route: vi.fn(async () => {}), close: vi.fn(async () => {}) },
  launchMock: vi.fn(),
  newContextMock: vi.fn(),
  listeners: new Map<string, Array<() => void>>(),
}));
vi.mock('playwright', () => ({
  chromium: {
    launch: (...args: any[]) => launchMock(...args),
  },
}));
import {
  closePdfBrowser,
  isAllowedPdfRequestUrl,
  MAX_PDF_HTML_BYTES,
  renderHtmlToPdf,
  resetPdfBrowserForTest,
  Semaphore,
} from './pdf';
import { documentFontStyles, isAllowedDocumentFontUrl } from './documentFont';

function createMockBrowser() {
  let connected = true;
  const localListeners = new Map<string, Array<() => void>>();
  return {
    newContext: async (...args: any[]) => {
      newContextMock(...args);
      return { ...context, newPage: async () => page };
    },
    close: vi.fn(async () => { connected = false; }),
    isConnected: () => connected,
    on: vi.fn((event: string, cb: () => void) => {
      const list = localListeners.get(event) ?? [];
      list.push(cb);
      localListeners.set(event, list);
      listeners.set(event, list);
    }),
    emitDisconnect: () => {
      connected = false;
      for (const cb of localListeners.get('disconnected') ?? []) cb();
    },
  };
}

let currentBrowser: ReturnType<typeof createMockBrowser>;

beforeEach(() => {
  vi.clearAllMocks();
  listeners.clear();
  resetPdfBrowserForTest();
  currentBrowser = createMockBrowser();
  launchMock.mockImplementation(async () => {
    currentBrowser = createMockBrowser();
    return currentBrowser;
  });
  page.setContent.mockResolvedValue(undefined);
  page.evaluate.mockResolvedValue(true);
  page.pdf.mockResolvedValue(Buffer.from('%PDF-native-renderer-integrity'));
});

it('returns full original byte integrity after bundled fonts are ready', async () => {
  const rendered = await renderHtmlToPdf('<p>native PDF engine boundary</p>');
  expect(rendered.sha).toMatch(/^[a-f0-9]{64}$/);
  expect(rendered.sha).toBe(createHash('sha256').update(rendered.pdf).digest('hex'));
  expect(rendered.bytes).toBe(rendered.pdf.length);
  // 离线禁脚本沙箱：不调用在 javaScriptEnabled: false 下会挂起的 page.addStyleTag，改为经 page.evaluate 注入字体样式
  expect(page.addStyleTag).not.toHaveBeenCalled();
  expect(page.evaluate).toHaveBeenCalledOnce();
  const injectedCss = page.evaluate.mock.calls[0][1] as string;
  expect(injectedCss).toContain('Bambook Document CJK');
  expect(injectedCss).toContain('https://bambook-font.invalid/assets/BambookDocumentSans-Regular.woff2');
  expect(injectedCss).toContain('https://bambook-font.invalid/assets/BambookDocumentSans-Bold.woff2');
  expect(injectedCss).not.toContain('data:font/woff2;base64,');
  expect(injectedCss.length).toBeLessThan(2_048);
  expect(page.evaluate.mock.invocationCallOrder[0]).toBeLessThan(page.pdf.mock.invocationCallOrder[0]);
});

it('serves only exact allowlisted font URLs from memory and keeps documentFontStyles backwards compatible', async () => {
  const inlineStyles = documentFontStyles();
  expect(inlineStyles).toContain('Bambook Document CJK');
  expect(inlineStyles).toContain('data:font/woff2;base64,');

  await renderHtmlToPdf('<p>font route check</p>');
  const routeHandler = context.route.mock.calls[0][1] as (route: {
    request: () => { url: () => string; method?: () => string; resourceType?: () => string };
    continue: () => Promise<void>;
    abort: (code?: string) => Promise<void>;
    fulfill?: (response: { status: number; contentType: string; headers?: Record<string, string>; body: Buffer }) => Promise<void>;
  }) => Promise<void>;

  for (const fontUrl of [
    'https://bambook-font.invalid/assets/BambookDocumentSans-Regular.woff2',
    'https://bambook-font.invalid/assets/BambookDocumentSans-Bold.woff2',
  ]) {
    expect(isAllowedDocumentFontUrl(fontUrl)).toBe(true);
    expect(isAllowedPdfRequestUrl(fontUrl)).toBe(false);
    const cont = vi.fn(async () => {});
    const abort = vi.fn(async () => {});
    const fulfill = vi.fn(async () => {});
    await routeHandler({
      request: () => ({ url: () => fontUrl, method: () => 'GET', resourceType: () => 'font' }),
      continue: cont,
      abort,
      fulfill,
    });
    expect(fulfill).toHaveBeenCalledOnce();
    const res = fulfill.mock.calls[0][0];
    expect(res.status).toBe(200);
    expect(res.contentType).toBe('font/woff2');
    expect(Buffer.isBuffer(res.body) && res.body.length > 0).toBe(true);
    expect(cont).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
  }

  for (const badReq of [
    { url: 'https://bambook-font.invalid/assets/BambookDocumentSans-Regular.woff2', method: 'POST', resourceType: 'font' },
    { url: 'https://bambook-font.invalid/assets/BambookDocumentSans-Regular.woff2', method: 'GET', resourceType: 'image' },
    { url: 'https://bambook-font.invalid/assets/BambookDocumentSans-Regular.woff2?v=1', method: 'GET', resourceType: 'font' },
    { url: 'https://bambook-font.invalid/assets/../secret.woff2', method: 'GET', resourceType: 'font' },
    { url: 'https://bambook-font.invalid/assets/other.woff2', method: 'GET', resourceType: 'font' },
    { url: 'http://bambook-font.invalid/assets/BambookDocumentSans-Regular.woff2', method: 'GET', resourceType: 'font' },
    { url: 'bambook-font://assets/BambookDocumentSans-Regular.woff2', method: 'GET', resourceType: 'font' },
  ]) {
    const cont = vi.fn(async () => {});
    const abort = vi.fn(async () => {});
    const fulfill = vi.fn(async () => {});
    await routeHandler({
      request: () => ({ url: () => badReq.url, method: () => badReq.method, resourceType: () => badReq.resourceType }),
      continue: cont,
      abort,
      fulfill,
    });
    expect(fulfill, `${badReq.method} ${badReq.resourceType} ${badReq.url}`).not.toHaveBeenCalled();
    expect(cont, `${badReq.method} ${badReq.resourceType} ${badReq.url}`).not.toHaveBeenCalled();
    expect(abort, `${badReq.method} ${badReq.resourceType} ${badReq.url}`).toHaveBeenCalledWith('blockedbyclient');
  }

  // 缺失 req.method / req.resourceType 时必须 fail-closed（不得默认 GET / font）
  const fontUrl = 'https://bambook-font.invalid/assets/BambookDocumentSans-Regular.woff2';
  for (const [label, req] of [
    ['missing method', { url: () => fontUrl, resourceType: () => 'font' }],
    ['missing resourceType', { url: () => fontUrl, method: () => 'GET' }],
    ['missing both', { url: () => fontUrl }],
  ] as const) {
    const cont = vi.fn(async () => {});
    const abort = vi.fn(async () => {});
    const fulfill = vi.fn(async () => {});
    await routeHandler({ request: () => req, continue: cont, abort, fulfill });
    expect(fulfill, label).not.toHaveBeenCalled();
    expect(cont, label).not.toHaveBeenCalled();
    expect(abort, label).toHaveBeenCalledWith('blockedbyclient');
  }
});

it('rejects oversized HTML payloads before launching Chromium or taking a render slot', async () => {
  const oversized = 'a'.repeat(MAX_PDF_HTML_BYTES + 1);
  await expect(renderHtmlToPdf(oversized)).rejects.toMatchObject({
    code: 'PDF_HTML_TOO_LARGE',
    statusCode: 413,
  });
  expect(launchMock).not.toHaveBeenCalled();
});

it('bounds Semaphore wait queue length and timeout without leaking active slots', async () => {
  const sem = new Semaphore(1, 2, 40);
  const r1 = await sem.acquire();
  expect(sem.activeCount).toBe(1);

  const w1 = sem.acquire();
  const w2 = sem.acquire();
  expect(sem.queuedCount).toBe(2);

  // 队列满时快速拒绝
  await expect(sem.acquire()).rejects.toMatchObject({
    code: 'PDF_QUEUE_FULL',
    statusCode: 503,
  });
  expect(sem.queuedCount).toBe(2);

  // 等待超时后自动从队列移除，不泄漏槽位
  await expect(w1).rejects.toMatchObject({
    code: 'PDF_QUEUE_TIMEOUT',
    statusCode: 503,
  });
  await expect(w2).rejects.toMatchObject({
    code: 'PDF_QUEUE_TIMEOUT',
    statusCode: 503,
  });
  expect(sem.queuedCount).toBe(0);

  // 释放原槽位后幂等且归零，可重新获取
  r1();
  r1();
  expect(sem.activeCount).toBe(0);
  const rNext = await sem.acquire();
  expect(sem.activeCount).toBe(1);
  rNext();
  expect(sem.activeCount).toBe(0);

  // 正常排队移交：释放时唤醒队首并清除超时定时器
  const hold = await sem.acquire();
  const queued = sem.acquire();
  hold();
  const handedOff = await queued;
  expect(sem.activeCount).toBe(1);
  expect(sem.queuedCount).toBe(0);
  handedOff();
  expect(sem.activeCount).toBe(0);
});

it('runs PDF rendering in an offline, script-disabled sandbox with waitUntil=load and blocks SSRF/external routes', async () => {
  await renderHtmlToPdf('<p>sandbox check</p>', { timeoutMs: 12_000 });

  expect(newContextMock).toHaveBeenCalledWith({ javaScriptEnabled: false, offline: true });
  expect(page.setContent).toHaveBeenCalledWith('<p>sandbox check</p>', { waitUntil: 'load', timeout: 12_000 });
  expect(context.route).toHaveBeenCalledWith('**/*', expect.any(Function));
  expect(context.route.mock.invocationCallOrder[0]).toBeLessThan(page.setContent.mock.invocationCallOrder[0]);

  const routeHandler = context.route.mock.calls[0][1] as (route: {
    request: () => { url: () => string };
    continue: () => Promise<void>;
    abort: (code?: string) => Promise<void>;
  }) => Promise<void>;

  for (const allowedUrl of [
    'about:blank',
    'ABOUT:blank',
    'data:image/png;base64,iVBORw0KGgo=',
    'data:font/woff2;base64,d09GMgAB',
    'DATA:text/css;base64,Ym9keXt9',
  ]) {
    expect(isAllowedPdfRequestUrl(allowedUrl), allowedUrl).toBe(true);
    const cont = vi.fn(async () => {});
    const abort = vi.fn(async () => {});
    await routeHandler({ request: () => ({ url: () => allowedUrl }), continue: cont, abort });
    expect(cont, `应放行 ${allowedUrl}`).toHaveBeenCalledOnce();
    expect(abort, `不应拦截 ${allowedUrl}`).not.toHaveBeenCalled();
  }

  for (const blockedUrl of [
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:8081/api/health',
    'http://localhost:8081/internal',
    'http://[::1]:8081/',
    'https://evil.example/track.png',
    'file:///etc/passwd',
    'ws://127.0.0.1:8081/socket',
    'blob:https://bambook.sylway.cloud/1234',
    ' https://evil.example/leading-space',
  ]) {
    expect(isAllowedPdfRequestUrl(blockedUrl), blockedUrl).toBe(false);
    const cont = vi.fn(async () => {});
    const abort = vi.fn(async () => {});
    await routeHandler({ request: () => ({ url: () => blockedUrl }), continue: cont, abort });
    expect(cont, `不应放行 ${blockedUrl}`).not.toHaveBeenCalled();
    expect(abort, `必须拦截 ${blockedUrl}`).toHaveBeenCalledWith('blockedbyclient');
  }
});

it('refuses to issue a PDF if the CJK faces fail to load and closes the context', async () => {
  page.evaluate.mockResolvedValueOnce(false);
  await expect(renderHtmlToPdf('<p>长至禾辰</p>')).rejects.toThrow('Document CJK font did not load');
  expect(page.pdf).not.toHaveBeenCalled();
  expect(page.close).toHaveBeenCalledOnce();
  expect(context.close).toHaveBeenCalledOnce();
});

it('self-heals by relaunching Chromium after a disconnected event (P1-3)', async () => {
  await renderHtmlToPdf('<p>first</p>');
  expect(launchMock).toHaveBeenCalledTimes(1);
  // 模拟底层 Chromium 崩溃断开连接
  currentBrowser.emitDisconnect();
  await renderHtmlToPdf('<p>after-crash</p>');
  expect(launchMock).toHaveBeenCalledTimes(2);
});

it('enforces concurrency limit Semaphore(3) across simultaneous renders (P1-3)', async () => {
  let active = 0;
  let maxActive = 0;
  const resolvers: Array<() => void> = [];
  page.pdf.mockImplementation(() => {
    active++;
    maxActive = Math.max(maxActive, active);
    return new Promise<Buffer>(resolve => {
      resolvers.push(() => {
        active--;
        resolve(Buffer.from('%PDF-concurrent'));
      });
    });
  });

  const pending = Array.from({ length: 6 }, (_, i) => renderHtmlToPdf(`<p>${i}</p>`));
  // 等前 3 个进入 pdf 阶段
  await vi.waitFor(() => expect(resolvers.length).toBe(3));
  expect(maxActive).toBe(3);
  expect(active).toBe(3);

  // 逐批放行，验证始终不超过 3 并发且全部 6 个都能成功完成
  while (resolvers.length) {
    const next = resolvers.shift()!;
    next();
    await new Promise(r => setTimeout(r, 5));
  }
  const results = await Promise.all(pending);
  expect(results).toHaveLength(6);
  expect(maxActive).toBe(3);
  expect(active).toBe(0);
});

it('times out hung setContent/pdf operations, closes page/context and releases semaphore slot (P1-3)', async () => {
  page.pdf.mockImplementationOnce(() => new Promise(() => {}));
  await expect(renderHtmlToPdf('<p>hang</p>', { timeoutMs: 30 })).rejects.toThrow(/timed out \(pdf/);
  expect(page.close).toHaveBeenCalledTimes(1);
  expect(context.close).toHaveBeenCalledTimes(1);

  page.setContent.mockImplementationOnce(() => new Promise(() => {}));
  await expect(renderHtmlToPdf('<p>hang-content</p>', { timeoutMs: 30 })).rejects.toThrow(/timed out \(setContent/);
  expect(page.close).toHaveBeenCalledTimes(2);
  expect(context.close).toHaveBeenCalledTimes(2);

  // 槽位未泄漏：后续正常渲染仍可执行
  const ok = await renderHtmlToPdf('<p>recovered</p>', { timeoutMs: 500 });
  expect(ok.bytes).toBeGreaterThan(0);
});

it('ignores Semaphore timeout callback if waiter was already dequeued', async () => {
  vi.useFakeTimers();
  try {
    const sem = new Semaphore(1, 1, 50);
    const hold = await sem.acquire();
    const queued = sem.acquire();
    const rejected = vi.fn();
    queued.catch(rejected);

    // 模拟 waiter 已出队后定时器才触发的竞态
    const waiter = (sem as any).queue.shift() as { resolve: () => void };
    expect(waiter).toBeDefined();
    expect(sem.queuedCount).toBe(0);

    await vi.advanceTimersByTimeAsync(100);
    expect(rejected).not.toHaveBeenCalled();

    waiter.resolve();
    const acquired = await queued;
    acquired();
    hold();
    expect(sem.activeCount).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

async function assertAllThreeSlotsAvailable() {
  const resolvers: Array<() => void> = [];
  const origImpl = page.pdf.getMockImplementation();
  page.pdf.mockImplementation(() => new Promise<Buffer>((resolve) => {
    resolvers.push(() => resolve(Buffer.from('%PDF-slot-check')));
  }));
  try {
    const followUps = [
      renderHtmlToPdf('<p>slot-1</p>'),
      renderHtmlToPdf('<p>slot-2</p>'),
      renderHtmlToPdf('<p>slot-3</p>'),
    ];
    // 只有 3 个信号量槽位全部归还，才能同时有 3 个请求进入 page.pdf 屏障
    await vi.waitFor(() => expect(resolvers).toHaveLength(3));
    while (resolvers.length) resolvers.shift()!();
    const results = await Promise.all(followUps);
    expect(results).toHaveLength(3);
  } finally {
    if (origImpl) {
      page.pdf.mockImplementation(origImpl);
    } else {
      page.pdf.mockResolvedValue(Buffer.from('%PDF-native-renderer-integrity'));
    }
  }
}

it('times out hung page.close and context.close and still releases the semaphore slot', async () => {
  vi.useFakeTimers();
  try {
    let markPageClose!: () => void;
    let markContextClose!: () => void;
    const pageCloseStarted = new Promise<void>((resolve) => { markPageClose = resolve; });
    const contextCloseStarted = new Promise<void>((resolve) => { markContextClose = resolve; });

    page.close.mockImplementationOnce(() => {
      markPageClose();
      return new Promise(() => {});
    });
    context.close.mockImplementationOnce(() => {
      markContextClose();
      return new Promise(() => {});
    });

    const renderPromise = renderHtmlToPdf('<p>hang-close</p>');
    await pageCloseStarted;
    // 推进 PDF_CLOSE_TIMEOUT_MS（5_000ms）：page.close 超时后继续关闭 context
    await vi.advanceTimersByTimeAsync(5_000);
    await contextCloseStarted;
    // 再推进 PDF_CLOSE_TIMEOUT_MS（5_000ms）：context.close 超时后释放信号量槽位
    await vi.advanceTimersByTimeAsync(5_000);

    const rendered = await renderPromise;
    expect(rendered.bytes).toBeGreaterThan(0);
    expect(page.close).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }

  // 切回真实计时器，用 page.pdf barrier 真实证明 3 个槽位均已可用
  await assertAllThreeSlotsAvailable();
});

it('handles synchronous throws from page.close/context.close without masking outcomes or leaking slots', async () => {
  page.close.mockImplementationOnce(() => {
    throw new Error('sync close fail');
  });
  const ok = await renderHtmlToPdf('<p>sync-close-ok</p>');
  expect(ok.bytes).toBeGreaterThan(0);
  expect(page.close).toHaveBeenCalledTimes(1);
  expect(context.close).toHaveBeenCalledTimes(1);
  await assertAllThreeSlotsAvailable();

  page.close.mockClear();
  context.close.mockClear();
  page.pdf.mockRejectedValueOnce(new Error('render boom'));
  page.close.mockImplementationOnce(() => {
    throw new Error('sync page close fail');
  });
  context.close.mockImplementationOnce(() => {
    throw new Error('sync context close fail');
  });
  await expect(renderHtmlToPdf('<p>sync-close-err</p>')).rejects.toThrow('render boom');
  expect(page.close).toHaveBeenCalledTimes(1);
  expect(context.close).toHaveBeenCalledTimes(1);
  await assertAllThreeSlotsAvailable();
});

it('closePdfBrowser is idempotent when idle and cleanly closes a launched browser once', async () => {
  // 未启动浏览器时调用安全无副作用且不触发启动
  await expect(closePdfBrowser()).resolves.toBeUndefined();
  expect(launchMock).not.toHaveBeenCalled();

  await renderHtmlToPdf('<p>running</p>');
  const firstBrowser = currentBrowser;
  expect(launchMock).toHaveBeenCalledTimes(1);

  await closePdfBrowser();
  await closePdfBrowser();
  expect(firstBrowser.close).toHaveBeenCalledTimes(1);

  // 关闭后再次渲染会重新启动新浏览器实例
  await renderHtmlToPdf('<p>restarted</p>');
  expect(launchMock).toHaveBeenCalledTimes(2);
});

it('closePdfBrowser shares a single close across concurrent calls and handles in-flight launch races', async () => {
  let resolveLaunch!: (browser: ReturnType<typeof createMockBrowser>) => void;
  const inFlightBrowser = createMockBrowser();
  let resolveClose!: () => void;
  inFlightBrowser.close.mockImplementation(() => new Promise<void>(resolve => { resolveClose = resolve; }));
  launchMock.mockImplementationOnce(() => new Promise(resolve => { resolveLaunch = resolve; }));

  // 渲染触发启动但尚未完成 launch
  const renderPending = renderHtmlToPdf('<p>during-launch</p>').catch(() => null);
  await vi.waitFor(() => expect(launchMock).toHaveBeenCalledTimes(1));

  // 在 launch 进行中并发调用两次 closePdfBrowser
  const closeA = closePdfBrowser();
  const closeB = closePdfBrowser();

  // launch 落定后，closePdfBrowser 必须立即关闭该实例防止僵尸进程
  resolveLaunch(inFlightBrowser);
  await vi.waitFor(() => expect(inFlightBrowser.close).toHaveBeenCalledTimes(1));

  resolveClose();
  await Promise.all([closeA, closeB, renderPending]);
  expect(inFlightBrowser.close).toHaveBeenCalledTimes(1);
});

it('closePdfBrowser swallows launch and close errors without rejecting shutdown', async () => {
  // launch 失败分支
  let rejectLaunch!: (err: Error) => void;
  launchMock.mockImplementationOnce(() => new Promise((_, reject) => { rejectLaunch = reject; }));
  const failedRender = renderHtmlToPdf('<p>launch-fail</p>').catch(() => null);
  await vi.waitFor(() => expect(launchMock).toHaveBeenCalledTimes(1));
  const closeDuringFail = closePdfBrowser();
  rejectLaunch(new Error('launch exploded'));
  await expect(closeDuringFail).resolves.toBeUndefined();
  await failedRender;

  // browser.close() 抛错分支
  await renderHtmlToPdf('<p>close-fail</p>');
  currentBrowser.close.mockRejectedValueOnce(new Error('already dead'));
  await expect(closePdfBrowser()).resolves.toBeUndefined();
  expect(currentBrowser.close).toHaveBeenCalledTimes(1);
});

it('wires closePdfBrowser into mist standalone graceful shutdown stopWorkers', () => {
  const standaloneSrc = fs.readFileSync(path.resolve(__dirname, '../mist/standalone.ts'), 'utf8');
  expect(standaloneSrc).toContain("import { closePdfBrowser } from '../templates/pdf'");
  expect(standaloneSrc).toMatch(/export function createStandaloneStopWorkers\([\s\S]*?await deps\.closePdfBrowser\(\);/);
  expect(standaloneSrc).toMatch(/createGracefulShutdown\(\{[\s\S]*?stopWorkers:\s*createStandaloneStopWorkers\(\{[\s\S]*?\bclosePdfBrowser\b/);
});

it('Wave N2 P2-9: times out hung browser launch or newPage, resets wedged browser and frees semaphore slots', async () => {
  // 1) 模拟 Chromium 启动永久挂死 → 超时后释放信号量并重置单例，下一次渲染自动拉起健康浏览器
  launchMock.mockImplementationOnce(() => new Promise(() => {}));
  await expect(renderHtmlToPdf('<p>wedged-launch</p>', { timeoutMs: 40 })).rejects.toMatchObject({
    code: 'PDF_RENDER_TIMEOUT',
  });
  const afterLaunchTimeout = await renderHtmlToPdf('<p>recovered-after-launch</p>');
  expect(afterLaunchTimeout.bytes).toBeGreaterThan(0);

  // 2) 模拟已启动浏览器 newPage 永久挂死 → 超时后同样释放信号量并自愈
  resetPdfBrowserForTest();
  launchMock.mockImplementationOnce(async () => ({
    newContext: async () => ({
      ...context,
      newPage: () => new Promise(() => {}),
    }),
    close: vi.fn(async () => {}),
    isConnected: () => true,
    on: vi.fn(),
  }));
  await expect(renderHtmlToPdf('<p>wedged-newpage</p>', { timeoutMs: 40 })).rejects.toMatchObject({
    code: 'PDF_RENDER_TIMEOUT',
  });
  const afterPageTimeout = await renderHtmlToPdf('<p>recovered-after-newpage</p>');
  expect(afterPageTimeout.bytes).toBeGreaterThan(0);
});
