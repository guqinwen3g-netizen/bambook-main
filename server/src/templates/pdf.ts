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
import { documentFontStyles } from './documentFont';

const MAX_CONCURRENT_PDF_RENDERS = 3;
const PDF_OPERATION_TIMEOUT_MS = 25_000;

class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  constructor(private readonly max: number) {}
  async acquire(): Promise<() => void> {
    if (this.active < this.max) {
      this.active++;
    } else {
      await new Promise<void>(resolve => this.queue.push(resolve));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) next();
      else this.active = Math.max(0, this.active - 1);
    };
  }
}

const renderSemaphore = new Semaphore(MAX_CONCURRENT_PDF_RENDERS);

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`PDF render timed out (${label}, ${timeoutMs}ms)`)), timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

let browserPromise: Promise<any> | null = null;

async function getBrowser(): Promise<any> {
  if (browserPromise) {
    try {
      const existing = await browserPromise;
      if (typeof existing?.isConnected !== 'function' || existing.isConnected()) return existing;
    } catch {
      // Previous launch failed or crashed; fall through to relaunch cleanly.
    }
    browserPromise = null;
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
      });
    }
    process.once('beforeExit', () => browser.close().catch(() => {}));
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

/** 仅供测试重置单例浏览器句柄。 */
export function resetPdfBrowserForTest() {
  browserPromise = null;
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
}

export interface PdfRenderResult {
  pdf: Buffer;
  /** Complete SHA-256 of the returned bytes, used for protected archive proof. */
  sha: string;
  bytes: number;
  generatedAt: string;
  format: string;
}

export async function renderHtmlToPdf(
  html: string,
  options: PdfRenderOptions = {},
): Promise<PdfRenderResult> {
  const release = await renderSemaphore.acquire();
  const timeoutMs = options.timeoutMs ?? PDF_OPERATION_TIMEOUT_MS;
  let browser: any = null;
  let context: any = null;
  let page: any = null;
  try {
    browser = await getBrowser();
    context = await browser.newContext();
    page = await context.newPage();
    await withTimeout(
      Promise.resolve(page.setContent(html, { waitUntil: 'networkidle', timeout: timeoutMs })),
      timeoutMs,
      'setContent',
    );
    await page.addStyleTag({ content: documentFontStyles() });
    const loaded = await withTimeout(
      Promise.resolve(page.evaluate(async () => {
        const faces = await Promise.all([400, 700].map(weight =>
          document.fonts.load(`${weight} 12px "Bambook Document CJK"`, '长至禾辰')));
        await document.fonts.ready;
        return faces.every(group => group.length > 0 && group.every(face => face.status === 'loaded'));
      })),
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
    if (browser && typeof browser.isConnected === 'function' && !browser.isConnected()) {
      browserPromise = null;
    }
    throw err;
  } finally {
    if (page) await Promise.resolve(page.close?.()).catch(() => {});
    if (context) await Promise.resolve(context.close?.()).catch(() => {});
    release();
  }
}
