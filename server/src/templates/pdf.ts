/**
 * HTML → PDF 渲染（Phase 6 — Compiled Templates）
 *
 * 设计：
 *   - 复用项目根已有的 playwright（^1.60.0），不引入新依赖
 *   - 单例 Browser，进程退出时自动关
 *   - 输入 html，输出 PDF Buffer + 元数据
 *   - channel='chrome' 复用系统已装 Google Chrome，不需额外下载 Chromium；
 *     也可用 BAMBOOK_PDF_BROWSER_PATH 指定浏览器可执行文件
 */

import crypto from 'crypto';
import { documentFontRouteStyles, getDocumentFontBuffer, isAllowedDocumentFontUrl } from './documentFont';

const MAX_CONCURRENT_PDF_RENDERS = 3;
export const MAX_PDF_QUEUE = 16;
export const PDF_QUEUE_TIMEOUT_MS = 15_000;
export const MAX_PDF_HTML_BYTES = 16 * 1024 * 1024;
const PDF_OPERATION_TIMEOUT_MS = 25_000;
const PDF_CLOSE_TIMEOUT_MS = 5_000;
export const PDF_BROWSER_IDLE_MS = 2 * 60 * 1000;

export type PdfRenderError = Error & { code: string; statusCode: number };

function createPdfError(message: string, code: string, statusCode: number): PdfRenderError {
  const err = new Error(message) as PdfRenderError;
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

interface SemaphoreWaiter {
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
}

export class Semaphore {
  private active = 0;
  private readonly queue: SemaphoreWaiter[] = [];
  constructor(
    private readonly max: number,
    private readonly maxQueue: number = MAX_PDF_QUEUE,
    private readonly queueTimeoutMs: number = PDF_QUEUE_TIMEOUT_MS,
  ) {}

  get activeCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.max) {
      this.active++;
    } else {
      if (this.queue.length >= this.maxQueue) {
        throw createPdfError(
          `PDF render queue full (max ${this.maxQueue})`,
          'PDF_QUEUE_FULL',
          503,
        );
      }
      await new Promise<void>((resolve, reject) => {
        const waiter: SemaphoreWaiter = {
          resolve,
          timer: setTimeout(() => {
            const idx = this.queue.indexOf(waiter);
            if (idx < 0) return;
            this.queue.splice(idx, 1);
            reject(createPdfError(
              `PDF render queue timed out (${this.queueTimeoutMs}ms)`,
              'PDF_QUEUE_TIMEOUT',
              503,
            ));
          }, this.queueTimeoutMs),
        };
        if (typeof waiter.timer.unref === 'function') waiter.timer.unref();
        this.queue.push(waiter);
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) {
        clearTimeout(next.timer);
        next.resolve();
      } else {
        this.active = Math.max(0, this.active - 1);
      }
    };
  }
}

const renderSemaphore = new Semaphore(MAX_CONCURRENT_PDF_RENDERS, MAX_PDF_QUEUE, PDF_QUEUE_TIMEOUT_MS);
/** 预览通道独立并发闸门：最多占 1 路渲染 + 4 排队，防止大量 preview.pdf 预览请求饿死写侧正式单据签发。 */
const previewRenderSemaphore = new Semaphore(1, 4, 10_000);

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(createPdfError(`PDF render timed out (${label}, ${timeoutMs}ms)`, 'PDF_RENDER_TIMEOUT', 504)), timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

let browserPromise: Promise<any> | null = null;
let activeBrowserInstance: any = null;
let closingPromise: Promise<void> | null = null;
let beforeExitRegistered = false;
let idleCloseTimer: ReturnType<typeof setTimeout> | null = null;
let idleCloseMsOverride: number | null = null;
const browserActiveRenders = new WeakMap<object, number>();
const retiredBrowsers = new WeakSet<object>();
const retiredBrowserSet = new Set<any>();

function retireBrowserInstance(browser: any) {
  if (!browser || typeof browser !== 'object') return;
  retiredBrowsers.add(browser);
  retiredBrowserSet.add(browser);
  if (activeBrowserInstance === browser) {
    activeBrowserInstance = null;
    browserPromise = null;
  }
}

function closeSingleBrowserSafely(browser: any): Promise<void> {
  retiredBrowserSet.delete(browser);
  if (!browser || typeof browser.close !== 'function') return Promise.resolve();
  return withTimeout(
    Promise.resolve().then(() => browser.close()),
    PDF_CLOSE_TIMEOUT_MS,
    'close',
  ).catch(() => {});
}

function clearIdleCloseTimer() {
  if (idleCloseTimer !== null) {
    clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
}

function scheduleIdleClose() {
  clearIdleCloseTimer();
  if (!browserPromise || renderSemaphore.activeCount > 0 || renderSemaphore.queuedCount > 0) return;
  const delayMs = idleCloseMsOverride ?? PDF_BROWSER_IDLE_MS;
  if (delayMs <= 0) return;
  idleCloseTimer = setTimeout(() => {
    idleCloseTimer = null;
    if (browserPromise && renderSemaphore.activeCount === 0 && renderSemaphore.queuedCount === 0) {
      void closePdfBrowser();
    }
  }, delayMs);
  if (typeof idleCloseTimer.unref === 'function') idleCloseTimer.unref();
}

function ensureBeforeExitHook() {
  if (beforeExitRegistered) return;
  beforeExitRegistered = true;
  process.once('beforeExit', () => {
    beforeExitRegistered = false;
    void closePdfBrowser();
  });
}

async function getBrowser(): Promise<any> {
  clearIdleCloseTimer();
  if (browserPromise) {
    const current = browserPromise;
    try {
      const existing = await current;
      if (typeof existing?.isConnected !== 'function' || existing.isConnected()) return existing;
    } catch {
      // Previous launch failed or crashed; fall through to relaunch cleanly.
    }
    if (browserPromise === current) browserPromise = null;
  }
  // 动态加载，避免主进程在不渲染 PDF 时也启动浏览器
  const pending = (async () => {
    let chromium: any;
    try {
      // playwright 在仓库根（apps/Bambook/node_modules/playwright）
      // server tsconfig 默认 NodeNext —— Node 自身的解析能找到顶层 node_modules
      chromium = (await import('playwright')).chromium;
    } catch (err) {
      throw new Error(`Playwright not available: ${err instanceof Error ? err.message : err}`);
    }
    // 默认用本机 Google Chrome；未装 Chrome 的机器可用 BAMBOOK_PDF_BROWSER_PATH 指向已安装的 Chromium / Chrome 可执行文件。
    const executablePath = process.env.BAMBOOK_PDF_BROWSER_PATH?.trim();
    const browser = await chromium.launch(executablePath
      ? { executablePath, headless: true }
      : { channel: 'chrome', headless: true });
    if (typeof browser?.on === 'function') {
      browser.on('disconnected', () => {
        if (browserPromise === pending) browserPromise = null;
        if (activeBrowserInstance === browser) activeBrowserInstance = null;
        retiredBrowserSet.delete(browser);
      });
    }
    ensureBeforeExitHook();
    activeBrowserInstance = browser;
    return browser;
  })();
  browserPromise = pending;
  try {
    return await pending;
  } catch (err) {
    if (browserPromise === pending) browserPromise = null;
    throw err;
  }
}

/**
 * 优雅关闭单例 Chromium 浏览器，防止进程退出后遗留僵尸进程。
 * - 幂等：未启动或已关闭时直接返回；并发调用共享同一次关闭过程
 * - 竞态安全：若 Chromium 仍在启动中，等待启动落定后再关闭并清理引用
 * - 容错：launch/close 异常或超时均不向外抛错，避免阻塞停机流程
 */
export async function closePdfBrowser(): Promise<void> {
  clearIdleCloseTimer();
  if (closingPromise) return closingPromise;
  const pending = browserPromise;
  const retired = [...retiredBrowserSet];
  retiredBrowserSet.clear();
  if (!pending && retired.length === 0) return;
  browserPromise = null;
  activeBrowserInstance = null;

  let task!: Promise<void>;
  task = (async () => {
    const closePrimary = pending
      ? pending.then(
          async (browser) => {
            if (browser && typeof browser.close === 'function') {
              await Promise.resolve(browser.close());
            }
          },
          () => {
            // Launch failed; nothing to close.
          },
        ).catch(() => {
          // Ignore close failures during graceful shutdown.
        })
      : Promise.resolve();
    const closeRetired = Promise.all(retired.map(b => closeSingleBrowserSafely(b)));
    try {
      await withTimeout(Promise.all([closePrimary, closeRetired]).then(() => undefined), PDF_CLOSE_TIMEOUT_MS, 'close');
    } catch {
      // Timed out waiting for Chromium launch/close; do not block process shutdown.
    } finally {
      if (browserPromise === pending) browserPromise = null;
      if (closingPromise === task) closingPromise = null;
    }
  })();

  closingPromise = task;
  return task;
}

/** 仅供测试重置单例浏览器句柄与空闲回收时长。 */
export function resetPdfBrowserForTest(options?: { idleCloseMs?: number | null }) {
  clearIdleCloseTimer();
  browserPromise = null;
  activeBrowserInstance = null;
  retiredBrowserSet.clear();
  closingPromise = null;
  idleCloseMsOverride = options?.idleCloseMs ?? null;
}

export interface PdfRenderOptions {
  /** A4 / A5 / Letter，默认 A4。Fabric 模板内嵌 @page A5 landscape，给 A4 也兼容 */
  format?: 'A4' | 'A5' | 'Letter';
  landscape?: boolean;
  /** 上下左右页边，默认 12mm */
  margin?: { top?: string; bottom?: string; left?: string; right?: string };
  /** 打印背景色（模板内嵌的 @media print 已用 -webkit-print-color-adjust:exact） */
  printBackground?: boolean;
  /** 单步渲染超时（毫秒），默认 25000ms */
  timeoutMs?: number;
  /** 渲染通道：'preview' 受限于独立 1 并发预览闸门，防止读预览请求饿死写侧正式单据生成。 */
  lane?: 'write' | 'preview';
}

export interface PdfRenderResult {
  pdf: Buffer;
  /** Complete SHA-256 of the returned bytes, used for protected archive proof. */
  sha: string;
  bytes: number;
  generatedAt: string;
  format: string;
}

const PDF_ALLOWED_REQUEST_URL_RE = /^(?:data:|about:)/i;

/** 仅允许离线 data:/about: 资源，拦截一切外链/内网地址以封堵 Headless Chrome SSRF。 */
export function isAllowedPdfRequestUrl(url: string): boolean {
  return PDF_ALLOWED_REQUEST_URL_RE.test(url);
}

export async function renderHtmlToPdf(
  html: string,
  options: PdfRenderOptions = {},
): Promise<PdfRenderResult> {
  const htmlBytes = Buffer.byteLength(html, 'utf8');
  if (htmlBytes > MAX_PDF_HTML_BYTES) {
    throw createPdfError(
      `PDF HTML payload too large (${htmlBytes} bytes > ${MAX_PDF_HTML_BYTES} bytes)`,
      'PDF_HTML_TOO_LARGE',
      413,
    );
  }
  const releasePreview = options.lane === 'preview' ? await previewRenderSemaphore.acquire() : undefined;
  let release: (() => void) | undefined;
  try {
    release = await renderSemaphore.acquire();
  } catch (err) {
    releasePreview?.();
    throw err;
  }
  const timeoutMs = options.timeoutMs ?? PDF_OPERATION_TIMEOUT_MS;
  let browser: any = null;
  let trackedBrowser: object | null = null;
  let context: any = null;
  let page: any = null;
  try {
    browser = await withTimeout(getBrowser(), timeoutMs, 'browser.launch');
    if (browser && typeof browser === 'object') {
      const ref: object = browser;
      trackedBrowser = ref;
      browserActiveRenders.set(ref, (browserActiveRenders.get(ref) ?? 0) + 1);
    }
    context = await withTimeout(
      Promise.resolve(browser.newContext({ javaScriptEnabled: false, offline: true })),
      timeoutMs,
      'browser.newContext',
    );
    await withTimeout(
      Promise.resolve(context.route('**/*', (route: any) => {
        const req = typeof route?.request === 'function' ? route.request() : null;
        const url = req && typeof req.url === 'function' ? String(req.url() || '') : '';
        if (isAllowedDocumentFontUrl(url)) {
          const method = req && typeof req.method === 'function' ? String(req.method() || '').toUpperCase() : '';
          const resourceType = req && typeof req.resourceType === 'function' ? String(req.resourceType() || '') : '';
          const fontBytes = method === 'GET' && resourceType === 'font' ? getDocumentFontBuffer(url) : null;
          if (fontBytes && typeof route?.fulfill === 'function') {
            return Promise.resolve(route.fulfill({
              status: 200,
              contentType: 'font/woff2',
              headers: { 'access-control-allow-origin': '*' },
              body: fontBytes,
            })).catch(() => {});
          }
          return Promise.resolve(route.abort('blockedbyclient')).catch(() => {});
        }
        const action = isAllowedPdfRequestUrl(url) ? route.continue() : route.abort('blockedbyclient');
        return Promise.resolve(action).catch(() => {});
      })),
      timeoutMs,
      'context.route',
    );
    page = await withTimeout(Promise.resolve(context.newPage()), timeoutMs, 'context.newPage');
    await withTimeout(
      Promise.resolve(page.setContent(html, { waitUntil: 'load', timeout: timeoutMs })),
      timeoutMs,
      'setContent',
    );
    const fontStyles = documentFontRouteStyles();
    const loaded = await withTimeout(
      Promise.resolve(page.evaluate(async (css: string) => {
        // javaScriptEnabled: false 下 Playwright page.addStyleTag 会等待 DOM style.onload 导致永久挂起；
        // 改为在 CDP page.evaluate 内挂载轻量 @font-face <style>，字体字节经 context.route 精确白名单从内存返回。
        const style = document.createElement('style');
        style.setAttribute('data-bambook-document-fonts', '1');
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
        const faces = await Promise.all([400, 700].map(weight =>
          document.fonts.load(`${weight} 12px "Bambook Document CJK"`, '样本单据')));
        await document.fonts.ready;
        return faces.every(group => group.length > 0 && group.every(face => face.status === 'loaded'));
      }, fontStyles)),
      timeoutMs,
      'fonts',
    );
    if (!loaded) throw new Error('Document CJK font did not load');
    const pdfBuffer: Buffer = await withTimeout(
      Promise.resolve(page.pdf({
        format: options.format ?? 'A4',
        landscape: options.landscape ?? false,
        printBackground: options.printBackground ?? true,
        margin: {
          top: options.margin?.top ?? '12mm',
          bottom: options.margin?.bottom ?? '12mm',
          left: options.margin?.left ?? '12mm',
          right: options.margin?.right ?? '12mm',
        },
      })),
      timeoutMs,
      'pdf',
    );
    const sha = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
    return {
      pdf: pdfBuffer,
      sha,
      bytes: pdfBuffer.length,
      generatedAt: new Date().toISOString(),
      format: options.format ?? 'A4',
    };
  } catch (err) {
    const timedOut = Boolean((err as { code?: unknown })?.code === 'PDF_RENDER_TIMEOUT');
    if (timedOut) {
      if (trackedBrowser) {
        // 仅退休当前浏览器实例供后续新请求重建；若仍有并发正式单据在渲染，待其自然结束后再关闭，避免误杀并发渲染
        retireBrowserInstance(trackedBrowser);
      } else {
        // Chromium 启动阶段本身超时时直接重置单例句柄，防止后续请求继续卡死
        void closePdfBrowser().catch(() => {});
      }
    } else if (browser && typeof browser.isConnected === 'function' && !browser.isConnected()) {
      if (activeBrowserInstance === browser) {
        activeBrowserInstance = null;
        browserPromise = null;
      }
    }
    throw err;
  } finally {
    try {
      if (page) await withTimeout(Promise.resolve().then(() => page.close?.()), PDF_CLOSE_TIMEOUT_MS, 'page.close').catch(() => {});
      if (context) await withTimeout(Promise.resolve().then(() => context.close?.()), PDF_CLOSE_TIMEOUT_MS, 'context.close').catch(() => {});
    } finally {
      if (trackedBrowser) {
        const remaining = Math.max(0, (browserActiveRenders.get(trackedBrowser) ?? 1) - 1);
        if (remaining === 0) {
          browserActiveRenders.delete(trackedBrowser);
          if (retiredBrowsers.has(trackedBrowser)) {
            void closeSingleBrowserSafely(trackedBrowser);
          }
        } else {
          browserActiveRenders.set(trackedBrowser, remaining);
        }
      }
      release();
      releasePreview?.();
      scheduleIdleClose();
    }
  }
}
