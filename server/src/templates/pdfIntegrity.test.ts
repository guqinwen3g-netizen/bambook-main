import { createHash } from 'node:crypto';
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
import { renderHtmlToPdf, resetPdfBrowserForTest } from './pdf';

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
