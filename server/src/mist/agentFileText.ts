/**
 * 工作助手读取附件正文（bambook_file_text）。
 * 只在调用方已通过 canReadFile 授权取得字节之后运行：纯文本、PDF 与 Word / Excel / PowerPoint（OOXML）取有界摘录，其余类型如实标明不支持，不猜测内容。
 * 摘录是外部来源的不可信资料，不得当作本人指令。
 */
import { Worker } from 'node:worker_threads';
import { Semaphore } from '../ai/runtime';
import { extractOfficeText, LEGACY_OFFICE, officeKind } from './agentOfficeText';

export const FILE_TEXT_DEFAULT = 8_000;
export const FILE_TEXT_MAX = 20_000;
const SOURCE_BYTES_MAX = 20 * 1024 * 1024;
const PDF_PAGES_MAX = 20;
const PDF_WORKER_TIMEOUT_MS = 5_000;
const PDF_WORKER_MAX_OLD_GEN_MB = 128;
const PDF_WORKER_MAX_YOUNG_GEN_MB = 32;
const PDF_WORKER_CONCURRENCY = 2;
const pdfWorkerSemaphore = new Semaphore('pdf-parse', PDF_WORKER_CONCURRENCY);
class PdfPageOutOfRange extends RangeError {}
const TEXT_MIME = /^(text\/|application\/(json|xml|csv)\b)/i;
const TEXT_EXT = /\.(txt|csv|json|xml|md|log)$/i;
const XLS_SHEETS_MAX = 20;
const XLS_PARSE_SHEETS_MAX = 100;
const XLS_ROWS_MAX = 2000;
const XLS_WORKER_TIMEOUT_MS = 5_000;
const XLS_WORKER_MAX_OLD_GEN_MB = 128;
const XLS_WORKER_MAX_YOUNG_GEN_MB = 32;
const XLS_WORKER_CONCURRENCY = 2;
const xlsWorkerSemaphore = new Semaphore('xls-parse', XLS_WORKER_CONCURRENCY);

// Run untrusted BIFF .xls parsing (xlsx@0.18.5) in an isolated V8 worker with empty env,
// bounded heap, and hard timeout so ReDoS/OOM/prototype pollution cannot reach the main process.
const XLS_PARSE_WORKER_SCRIPT = `
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { xlsxPath, bytes, limit, sheetsMax, parseSheetsMax, rowsMax } = workerData;
try {
  const XLSX = require(xlsxPath);
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const meta = XLSX.read(buf, { type: 'buffer', bookSheets: true });
  const rawMetaSheets = Array.isArray(meta && meta.SheetNames) ? meta.SheetNames : [];
  if (rawMetaSheets.length > parseSheetsMax) {
    parentPort.postMessage({ status: 'too_many_sheets' });
  } else {
    const workbook = XLSX.read(buf, {
      type: 'buffer',
      dense: true,
      sheetRows: rowsMax,
      cellFormula: false,
      cellHTML: false,
      cellStyles: false,
    });
    const allNames = Array.isArray(workbook && workbook.SheetNames) ? workbook.SheetNames : [];
    const sheetNames = allNames.slice(0, sheetsMax).map(String);
    const chunks = [];
    let totalChars = 0;
    let truncated = allNames.length > sheetNames.length;
    for (const sheetName of sheetNames) {
      const sheet = workbook.Sheets && Object.prototype.hasOwnProperty.call(workbook.Sheets, sheetName)
        ? workbook.Sheets[sheetName]
        : undefined;
      if (!sheet) continue;
      if (typeof sheet['!fullref'] === 'string') {
        try {
          if (XLSX.utils.decode_range(sheet['!fullref']).e.r >= rowsMax) truncated = true;
        } catch {}
      }
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
      const lines = ['[' + sheetName + ']'];
      const maxRows = Math.min(rows.length, rowsMax);
      if (rows.length > maxRows) truncated = true;
      for (let r = 0; r < maxRows; r++) {
        const row = Array.isArray(rows[r]) ? rows[r].slice(0, 64) : [];
        const textRow = row.map((cell) => (cell == null ? '' : String(cell).trim())).join('\\t').trim();
        if (!textRow) continue;
        lines.push(textRow);
        totalChars += textRow.length + 1;
        if (totalChars > limit + 500) { truncated = true; break; }
      }
      if (lines.length > 1) chunks.push(lines.join('\\n'));
      if (totalChars > limit + 500) break;
    }
    parentPort.postMessage(JSON.parse(JSON.stringify({
      status: 'ok',
      text: chunks.join('\\n\\n'),
      truncated: Boolean(truncated),
      sheets: sheetNames,
    })));
  }
} catch {
  parentPort.postMessage({ status: 'unreadable' });
}
`;

export function parseLegacyXlsInWorker(bytes: Uint8Array, limit: number, timeoutMs = XLS_WORKER_TIMEOUT_MS): Promise<FileTextResult> {
  return xlsWorkerSemaphore.run(() => new Promise((resolve) => {
    let settled = false;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: FileTextResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (worker) {
        worker.removeAllListeners();
        worker.on('error', () => {});
        void worker.terminate().catch(() => {}).finally(() => resolve(result));
        return;
      }
      resolve(result);
    };
    const unreadable = (): FileTextResult => ({
      kind: 'unreadable',
      text: '',
      truncated: false,
      reason: 'Excel (.xls) 无法解析（可能已加密、损坏或超出资源限制）',
    });
    try {
      const copied = Uint8Array.from(bytes);
      const xlsxPath = require.resolve('xlsx');
      worker = new Worker(XLS_PARSE_WORKER_SCRIPT, {
        eval: true,
        execArgv: [],
        env: {},
        resourceLimits: {
          maxOldGenerationSizeMb: XLS_WORKER_MAX_OLD_GEN_MB,
          maxYoungGenerationSizeMb: XLS_WORKER_MAX_YOUNG_GEN_MB,
        },
        workerData: {
          xlsxPath,
          bytes: copied,
          limit,
          sheetsMax: XLS_SHEETS_MAX,
          parseSheetsMax: XLS_PARSE_SHEETS_MAX,
          rowsMax: XLS_ROWS_MAX,
        },
        transferList: [copied.buffer],
      });
      timer = setTimeout(() => {
        finish({
          kind: 'unreadable',
          text: '',
          truncated: false,
          reason: 'Excel (.xls) 解析超时，请另存为 .xlsx 或 .csv 后上传',
        });
      }, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      worker.once('message', (msg: unknown) => {
        if (!msg || typeof msg !== 'object') {
          finish(unreadable());
          return;
        }
        const record = msg as Record<string, unknown>;
        if (record.status === 'too_many_sheets') {
          finish({ kind: 'unsupported', text: '', truncated: false, reason: `Excel (.xls) 工作表数量超过 ${XLS_PARSE_SHEETS_MAX} 个，请另存为 .xlsx 或拆分后上传` });
          return;
        }
        if (
          record.status !== 'ok'
          || typeof record.text !== 'string'
          || typeof record.truncated !== 'boolean'
          || !Array.isArray(record.sheets)
          || !record.sheets.every((s) => typeof s === 'string')
        ) {
          finish(unreadable());
          return;
        }
        const sheetNames = record.sheets.slice(0, XLS_SHEETS_MAX) as string[];
        const out = cut(clean(record.text), limit);
        if (!out.text) {
          finish({ kind: 'xlsx', text: '', truncated: false, sheets: sheetNames, reason: '文档里没有可提取的文字' });
          return;
        }
        finish({ kind: 'xlsx', ...out, truncated: out.truncated || record.truncated, sheets: sheetNames });
      });
      worker.once('error', () => finish(unreadable()));
      worker.once('exit', () => finish(unreadable()));
    } catch {
      finish(unreadable());
    }
  }));
}

export type FileTextResult = { kind: 'text' | 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'unsupported' | 'unreadable'; text: string; truncated: boolean; encoding?: 'utf-8' | 'gb18030'; pages?: number; window?: {start:number;end:number}; pagesWithoutText?:number[]; sheets?: string[]; reason?: string };

export const fileTextLimit = (value: unknown): number => {
  if (value === undefined) return FILE_TEXT_DEFAULT;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 200 || value > FILE_TEXT_MAX) throw new RangeError(`maxChars 需为 200–${FILE_TEXT_MAX} 的整数`);
  return value;
};

const clean = (text: string) => text.replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const cut = (text: string, limit: number) => ({ text: text.slice(0, limit), truncated: text.length > limit });
const isZipBytes = (bytes: Uint8Array) =>
  bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

async function runOfficeExtract(office: 'docx' | 'xlsx' | 'pptx', bytes: Uint8Array, limit: number): Promise<FileTextResult> {
  const result = await extractOfficeText(office, bytes, limit);
  if (result.unreadable) return { kind: 'unreadable', text: '', truncated: false, reason: result.reason };
  const out = cut(clean(result.text), limit);
  if (!out.text) return { kind: office, text: '', truncated: false, ...(result.sheets ? { sheets: result.sheets } : {}), ...(result.pages !== undefined ? { pages: result.pages } : {}), reason: '文档里没有可提取的文字' };
  return { kind: office, ...out, truncated: out.truncated || result.truncated, ...(result.sheets ? { sheets: result.sheets } : {}), ...(result.pages !== undefined ? { pages: result.pages } : {}) };
}

// Run untrusted PDF parsing (pdf-parse / pdf.js) in an isolated V8 worker with empty env,
// bounded heap, concurrency semaphore, and hard timeout so malformed PDFs cannot stall/OOM the main loop.
const PDF_PARSE_WORKER_SCRIPT = `
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const clean = (s) => String(s || '').replace(/\\u0000/g, '').replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
(async () => {
  const { pdfParsePath, bytes, limit, startPage, pagesMax } = workerData;
  let parser;
  try {
    const { PDFParse } = require(pdfParsePath);
    const data = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    parser = new PDFParse({ data });
    const lastPage = startPage + pagesMax - 1;
    const result = await parser.getText({ first: startPage, last: lastPage, pageJoiner: '' });
    if (startPage > result.total) {
      parentPort.postMessage({ status: 'page_out_of_range' });
      return;
    }
    const windowEnd = Math.min(result.total, lastPage);
    const text = clean(result.text ?? '');
    const pageText = new Map((Array.isArray(result.pages) ? result.pages : []).map((page) => [page.num, page.text]));
    const pagesWithoutText = [];
    for (let p = startPage; p <= windowEnd; p++) {
      if (!clean(pageText.get(p) ?? '')) pagesWithoutText.push(p);
    }
    parentPort.postMessage(JSON.parse(JSON.stringify({
      status: 'ok',
      total: result.total,
      windowStart: startPage,
      windowEnd,
      text: text.slice(0, limit),
      textTruncated: text.length > limit,
      pagesWithoutText,
    })));
  } catch {
    parentPort.postMessage({ status: 'unreadable' });
  } finally {
    try { await parser?.destroy(); } catch {}
  }
})();
`;

export function parsePdfInWorker(bytes: Uint8Array, limit: number, startPage = 1, timeoutMs = PDF_WORKER_TIMEOUT_MS): Promise<FileTextResult> {
  return pdfWorkerSemaphore.run(() => new Promise((resolve, reject) => {
    let settled = false;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: { ok: true; value: FileTextResult } | { ok: false; error: Error }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const done = () => (outcome.ok ? resolve(outcome.value) : reject(outcome.error));
      if (worker) {
        worker.removeAllListeners();
        worker.on('error', () => {});
        void worker.terminate().catch(() => {}).finally(done);
        return;
      }
      done();
    };
    const unreadable = (): FileTextResult => ({
      kind: 'unreadable',
      text: '',
      truncated: false,
      reason: 'PDF 无法解析（可能已加密或损坏）',
    });
    try {
      const copied = Uint8Array.from(bytes);
      const pdfParsePath = require.resolve('pdf-parse');
      worker = new Worker(PDF_PARSE_WORKER_SCRIPT, {
        eval: true,
        execArgv: [],
        env: {},
        resourceLimits: {
          maxOldGenerationSizeMb: PDF_WORKER_MAX_OLD_GEN_MB,
          maxYoungGenerationSizeMb: PDF_WORKER_MAX_YOUNG_GEN_MB,
        },
        workerData: {
          pdfParsePath,
          bytes: copied,
          limit,
          startPage,
          pagesMax: PDF_PAGES_MAX,
        },
        transferList: [copied.buffer],
      });
      timer = setTimeout(() => {
        finish({
          ok: true,
          value: {
            kind: 'unreadable',
            text: '',
            truncated: false,
            reason: 'PDF 解析超时，请拆分或压缩后重试',
          },
        });
      }, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      worker.once('message', (msg: unknown) => {
        if (!msg || typeof msg !== 'object') {
          finish({ ok: true, value: unreadable() });
          return;
        }
        const record = msg as Record<string, unknown>;
        if (record.status === 'page_out_of_range') {
          finish({ ok: false, error: new PdfPageOutOfRange('附件续读页码超出原件') });
          return;
        }
        if (
          record.status !== 'ok'
          || typeof record.total !== 'number'
          || !Number.isInteger(record.total)
          || record.total < 0
          || typeof record.windowStart !== 'number'
          || typeof record.windowEnd !== 'number'
          || typeof record.text !== 'string'
          || typeof record.textTruncated !== 'boolean'
          || !Array.isArray(record.pagesWithoutText)
          || !record.pagesWithoutText.every((p) => typeof p === 'number' && Number.isInteger(p))
        ) {
          finish({ ok: true, value: unreadable() });
          return;
        }
        const window = { start: record.windowStart, end: record.windowEnd };
        const morePages = window.end < record.total;
        const pagesWithoutText = record.pagesWithoutText as number[];
        const text = record.text.slice(0, limit);
        const textTruncated = record.textTruncated || record.text.length > limit;
        if (!text) {
          finish({
            ok: true,
            value: {
              kind: 'pdf',
              text: '',
              truncated: morePages,
              pages: record.total,
              window,
              pagesWithoutText,
              reason: morePages ? `第 ${window.start}–${window.end} 页未提取到文字，后续页尚未读取` : '未提取到文字，可能是扫描件或图片',
            },
          });
          return;
        }
        finish({
          ok: true,
          value: {
            kind: 'pdf',
            text,
            truncated: textTruncated || morePages,
            pages: record.total,
            window,
            ...(pagesWithoutText.length
              ? { pagesWithoutText, reason: `第 ${pagesWithoutText.join('、')} 页没有可提取文字，请核对原页是否为空白或扫描件` }
              : {}),
          },
        });
      });
      worker.once('error', () => finish({ ok: true, value: unreadable() }));
      worker.once('exit', () => finish({ ok: true, value: unreadable() }));
    } catch {
      finish({ ok: true, value: unreadable() });
    }
  }));
}

export async function extractFileText(file: { name: string; mimeType: string }, bytes: Uint8Array, limit: number, startPage=1): Promise<FileTextResult> {
  if (bytes.length > SOURCE_BYTES_MAX) return { kind: 'unsupported', text: '', truncated: false, reason: '文件超过 20MB，不提取正文' };
  const isPdf = /^application\/pdf\b/i.test(file.mimeType) || /\.pdf$/i.test(file.name);
  if (isPdf) {
    if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') return { kind: 'unreadable', text: '', truncated: false, reason: '文件不是有效的 PDF' };
    return parsePdfInWorker(bytes, limit, startPage);
  }
  const office = officeKind(file);
  const isLegacyXls = /\.xls$/i.test(file.name) || /^application\/vnd\.ms-excel\b/i.test(file.mimeType);
  // 误标为 text/plain 等文本 MIME 的 OOXML / 伪装 .xls（PK 头）优先走有界流式 OOXML 解析器，不回退 SheetJS。
  if (isZipBytes(bytes) && (office || isLegacyXls)) {
    return runOfficeExtract(office ?? 'xlsx', bytes, limit);
  }
  if (TEXT_MIME.test(file.mimeType) || TEXT_EXT.test(file.name)) {
    const utf8 = new TextDecoder('utf-8').decode(bytes);
    const utf8Bad = (utf8.match(/\uFFFD/g) ?? []).length;
    if (utf8Bad > 0) {
      try {
        const gb = new TextDecoder('gb18030').decode(bytes);
        const gbBad = (gb.match(/\uFFFD/g) ?? []).length;
        const gbCtrl = (gb.match(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g) ?? []).length;
        if (gbBad < utf8Bad && gbBad <= gb.length * 0.05 && gbCtrl <= gb.length * 0.02) {
          return { kind: 'text', encoding: 'gb18030', ...cut(clean(gb), limit) };
        }
      } catch { /* fallback to utf-8 check */ }
    }
    if (utf8Bad > utf8.length * 0.05) return { kind: 'unreadable', text: '', truncated: false, reason: '文本编码无法识别' };
    return { kind: 'text', encoding: 'utf-8', ...cut(clean(utf8), limit) };
  }
  if (office) {
    return runOfficeExtract(office, bytes, limit);
  }
  if (isLegacyXls) {
    const isOle2 = bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
    const isZip = isZipBytes(bytes);
    const isBiff = bytes.length >= 4 && bytes[0] === 0x09 && (bytes[1] === 0x00 || bytes[1] === 0x02 || bytes[1] === 0x04 || bytes[1] === 0x08);
    const trimmedHead = Buffer.from(bytes.subarray(0, 128)).toString('utf8').replace(/^\uFEFF/, '').trimStart();
    const isMarkupExcel = /^<(?:html|\?xml|table|workbook)\b/i.test(trimmedHead);
    if (isZip) {
      return runOfficeExtract('xlsx', bytes, limit);
    }
    if (isMarkupExcel) {
      return { kind: 'unsupported', text: '', truncated: false, reason: 'HTML/XML 格式的 .xls 暂不支持解析，请另存为 .xlsx 或 .csv 后上传' };
    }
    if (!isOle2 && !isBiff) {
      return { kind: 'unreadable', text: '', truncated: false, reason: '文件不是有效的 Excel (.xls)' };
    }
    return parseLegacyXlsInWorker(bytes, limit);
  }
  if (LEGACY_OFFICE.test(file.name)) return { kind: 'unsupported', text: '', truncated: false, reason: '旧版 Office 格式（.doc/.ppt）暂不提取，可另存为 .docx/.pptx 后上传' };
  if (/^image\//i.test(file.mimeType) || /\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i.test(file.name)) return { kind: 'unsupported', text: '', truncated: false, reason: '图片不提取文字，请本人查看' };
  return { kind: 'unsupported', text: '', truncated: false, reason: `暂不提取 ${file.mimeType || '该类型'} 的正文` };
}
