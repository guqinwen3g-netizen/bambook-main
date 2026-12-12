import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
const { page, context, launchMock, listeners } = vi.hoisted(() => ({
  page: { setContent: vi.fn(), addStyleTag: vi.fn(), evaluate: vi.fn(), pdf: vi.fn(), close: vi.fn(async () => {}) },
  context: { close: vi.fn(async () => {}) },
  launchMock: vi.fn(),
  listeners: new Map<string, Array<() => void>>(),
}));
vi.mock('playwright', () => ({
  chromium: {
    launch: (...args: any[]) => launchMock(...args),
  },
}));
import { closePdfBrowser, renderHtmlToPdf, resetPdfBrowserForTest } from './pdf';

function createMockBrowser() {
  let connected = true;
  const localListeners = new Map<string, Array<() => void>>();
  return {
    newContext: async () => ({ ...context, newPage: async () => page }),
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
  expect(page.addStyleTag).toHaveBeenCalledOnce();
  expect(page.evaluate.mock.invocationCallOrder[0]).toBeLessThan(page.pdf.mock.invocationCallOrder[0]);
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
