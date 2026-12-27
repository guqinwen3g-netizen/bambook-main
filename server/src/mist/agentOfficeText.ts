/**
 * 工作助手读取 Office 附件正文（.docx / .xlsx / .pptx）。
 * 只解 OOXML 压缩包里的 XML 文本，不执行宏、不读嵌入对象；解压前按条目登记的原始大小限额，防压缩炸弹。
 * 不用 xlsx(SheetJS 0.18) 解析外部文件：该版本对构造文件有原型污染与正则回溯问题。
 */
import JSZip from 'jszip';
import { posix } from 'node:path';

const ENTRY_MAX = 30 * 1024 * 1024;
const TOTAL_MAX = 60 * 1024 * 1024;
const ZIP_ENTRIES_MAX = 5_000;
const SHARED_STRINGS_MAX = 100_000;
const SHARED_STRING_ITEM_CHARS_MAX = 100_000;
const SHARED_STRINGS_TOTAL_CHARS_MAX = 10 * 1024 * 1024;
const SHEETS_MAX = 20;
const COLUMNS_MAX = 60;
const SLIDES_MAX = 200;

export type OfficeKind = 'docx' | 'xlsx' | 'pptx';
export type OfficeText = { text: string; truncated: boolean; sheets?: string[]; pages?: number; reason?: string };

const OFFICE_MIME: Record<OfficeKind, RegExp> = {
  docx: /wordprocessingml\.document/i,
  xlsx: /spreadsheetml\.sheet/i,
  pptx: /presentationml\.presentation/i,
};
export function officeKind(file: { name: string; mimeType: string }): OfficeKind | undefined {
  const ext = /\.(docx|xlsx|pptx)$/i.exec(file.name)?.[1]?.toLowerCase() as OfficeKind | undefined;
  return ext ?? (Object.keys(OFFICE_MIME) as OfficeKind[]).find(k => OFFICE_MIME[k].test(file.mimeType));
}
export function isSpreadsheetFile(file: { name: string; mimeType?: string }): boolean {
  return /\.(xlsx|xls)$/i.test(file.name)
    || /spreadsheetml\.sheet|application\/vnd\.ms-excel/i.test(file.mimeType ?? '');
}
export const LEGACY_OFFICE = /\.(doc|ppt)$/i;

class OfficeLimit extends Error {
  constructor(message = '文档解压后过大，不提取正文') {
    super(message);
  }
}

/** O(n) XML tag boundary check: whitespace, '>', or '/'. */
function isTagBoundary(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 62 || ch === 47;
}

/** O(n) scan to locate the closing '>' of an opening tag starting at `<`, respecting quotes. */
function findTagEnd(xml: string, tagStart: number): { end: number; selfClosing: boolean } | undefined {
  let quote = 0;
  for (let i = tagStart + 1; i < xml.length; i++) {
    const ch = xml.charCodeAt(i);
    if (quote) {
      if (ch === quote) quote = 0;
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
      continue;
    }
    if (ch === 62) {
      return { end: i, selfClosing: xml.charCodeAt(i - 1) === 47 };
    }
  }
  return undefined;
}

/** Locate the next opening tag `<name ...>` starting at or after `from` in linear time. */
function findOpenTag(xml: string, name: string, from: number): { start: number; end: number; attrs: string; selfClosing: boolean } | undefined {
  const needle = '<' + name;
  let pos = from;
  while (pos < xml.length) {
    const start = xml.indexOf(needle, pos);
    if (start === -1) return undefined;
    const after = start + needle.length;
    if (after >= xml.length) return undefined;
    if (!isTagBoundary(xml.charCodeAt(after))) {
      pos = after;
      continue;
    }
    const tagEnd = findTagEnd(xml, start);
    if (!tagEnd) return undefined;
    const attrEnd = tagEnd.selfClosing ? tagEnd.end - 1 : tagEnd.end;
    return {
      start,
      end: tagEnd.end,
      attrs: xml.slice(after, attrEnd),
      selfClosing: tagEnd.selfClosing,
    };
  }
  return undefined;
}

/** Strictly O(n) scanner for opening/self-closing `<name ...>` tags; stops on unclosed tags. */
function forEachOpenTag(xml: string, name: string, visit: (attrs: string) => boolean | void): void {
  let cursor = 0;
  while (cursor < xml.length) {
    const open = findOpenTag(xml, name, cursor);
    if (!open) break;
    cursor = open.end + 1;
    if (visit(open.attrs) === false) break;
  }
}

/** Strictly O(n) element scanner; breaks immediately on unclosed tags to prevent quadratic rescans. */
function forEachElement(
  xml: string,
  name: string,
  visit: (attrs: string, body: string, selfClosing: boolean) => boolean | void,
  includeSelfClosing = true,
): void {
  const closeTag = `</${name}>`;
  let cursor = 0;
  while (cursor < xml.length) {
    const open = findOpenTag(xml, name, cursor);
    if (!open) break;
    if (open.selfClosing) {
      cursor = open.end + 1;
      if (includeSelfClosing && visit(open.attrs, '', true) === false) break;
      continue;
    }
    const closeIdx = xml.indexOf(closeTag, open.end + 1);
    if (closeIdx === -1) break;
    const body = xml.slice(open.end + 1, closeIdx);
    cursor = closeIdx + closeTag.length;
    if (visit(open.attrs, body, false) === false) break;
  }
}

/** Strictly O(n) removal of `<name>...</name>` blocks (used for `<rPh>` phonetic runs). */
export function stripTagBlocks(xml: string, name: string): string {
  const closeTag = `</${name}>`;
  let out = '';
  let cursor = 0;
  while (cursor < xml.length) {
    const open = findOpenTag(xml, name, cursor);
    if (!open) {
      out += xml.slice(cursor);
      break;
    }
    out += xml.slice(cursor, open.start);
    if (open.selfClosing) {
      cursor = open.end + 1;
      continue;
    }
    const closeIdx = xml.indexOf(closeTag, open.end + 1);
    if (closeIdx === -1) {
      break;
    }
    cursor = closeIdx + closeTag.length;
  }
  return out;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, code: string) => {
    if (code[0] !== '#') return ENTITY[code.toLowerCase()] ?? whole;
    const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    if (!Number.isInteger(n) || n <= 0 || n > 0x10ffff) return '';
    if (n >= 0xd800 && n <= 0xdfff) return '';
    if ((n < 0x20 && n !== 0x09 && n !== 0x0a && n !== 0x0d) || n === 0x7f) return '';
    return String.fromCodePoint(n);
  });
}
function attr(tag: string, name: string): string | undefined {
  let pos = 0;
  const len = tag.length;
  const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;
  while (pos < len) {
    while (pos < len && isWs(tag.charCodeAt(pos))) pos++;
    if (pos >= len) return undefined;
    const ch = tag.charCodeAt(pos);
    if (ch === 47 || ch === 62) return undefined;
    const nameStart = pos;
    while (pos < len) {
      const c = tag.charCodeAt(pos);
      if (isWs(c) || c === 61 || c === 47 || c === 62) break;
      pos++;
    }
    if (pos === nameStart) return undefined;
    const attrName = tag.slice(nameStart, pos);
    while (pos < len && isWs(tag.charCodeAt(pos))) pos++;
    if (pos >= len || tag.charCodeAt(pos) !== 61) continue;
    pos++;
    while (pos < len && isWs(tag.charCodeAt(pos))) pos++;
    if (pos >= len) return undefined;
    const quote = tag[pos];
    if (quote !== '"' && quote !== "'") return undefined;
    const valStart = pos + 1;
    const valEnd = tag.indexOf(quote, valStart);
    if (valEnd === -1) return undefined;
    if (attrName === name) return decodeXml(tag.slice(valStart, valEnd));
    pos = valEnd + 1;
  }
  return undefined;
}

/** Resolve package-local relationships only; never fetch an external document. */
function partTargets(xml: string, directory: string) {
  const targets = new Map<string, string>();
  forEachOpenTag(xml, 'Relationship', (attrs) => {
    const id = attr(attrs, 'Id'), target = attr(attrs, 'Target');
    if (!id || !target || attr(attrs, 'TargetMode') === 'External' || /^[a-z][a-z0-9+.-]*:|^\/\/|\\/i.test(target)) return;
    const path = posix.normalize(target.startsWith('/') ? target.slice(1) : directory + '/' + target);
    if (path.startsWith(directory + '/') && !path.includes('\0')) targets.set(id, path);
  });
  return targets;
}

/** 按实际流式解压字节数限额后读取文本（不信任可伪造的 ZIP 头 uncompressedSize）；条目不存在返回 undefined。 */
function readEntryBounded(entry: JSZip.JSZipObject, remainingTotal: number): Promise<{ text: string; bytes: number }> {
  const limit = Math.min(ENTRY_MAX, remainingTotal);
  if (limit < 0) return Promise.reject(new OfficeLimit());
  return new Promise((resolve, reject) => {
    const stream = entry.nodeStream('nodebuffer');
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const abort = (err: unknown) => {
      if (settled) return;
      settled = true;
      stream.removeAllListeners();
      stream.on('error', () => {});
      stream.pause();
      if (typeof (stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy === 'function') {
        (stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy!();
      }
      reject(err);
    };
    stream.on('data', (chunk: Buffer | Uint8Array) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      if (bytes > limit) {
        abort(new OfficeLimit());
        return;
      }
      chunks.push(buf);
    });
    stream.on('error', err => abort(err));
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve({ text: Buffer.concat(chunks, bytes).toString('utf8'), bytes });
    });
  });
}

function reader(zip: JSZip) {
  let total = 0;
  return async (path: string): Promise<string | undefined> => {
    const entry = zip.file(path);
    if (!entry) return undefined;
    const { text, bytes } = await readEntryBounded(entry, TOTAL_MAX - total);
    total += bytes;
    if (total > TOTAL_MAX) throw new OfficeLimit();
    return text;
  };
}

const DOCX_TAGS = new Set(['w:p', 'w:tc', 'w:tr', 'w:t', 'w:tab', 'w:br', 'w:cr']);

/** Word 正文：段落换行，表格单元格以制表符分隔、行尾换行。严格 O(n) 扫描，杜绝未闭合标签回溯。 */
export function docxText(xml: string): string {
  let out = '', inText = false, cell = 0, cursor = 0;
  while (cursor < xml.length) {
    const lt = xml.indexOf('<', cursor);
    if (lt === -1) {
      if (inText) out += decodeXml(xml.slice(cursor));
      break;
    }
    if (lt > cursor && inText) out += decodeXml(xml.slice(cursor, lt));
    const tagEnd = findTagEnd(xml, lt);
    if (!tagEnd) break;
    let nameStart = lt + 1;
    let close = false;
    if (nameStart < tagEnd.end && xml.charCodeAt(nameStart) === 47) {
      close = true;
      nameStart++;
    }
    let nameEnd = nameStart;
    while (nameEnd < tagEnd.end && !isTagBoundary(xml.charCodeAt(nameEnd))) nameEnd++;
    const name = xml.slice(nameStart, nameEnd);
    const self = tagEnd.selfClosing;
    cursor = tagEnd.end + 1;
    if (!DOCX_TAGS.has(name)) continue;
    if (name === 'w:t') { inText = !close && !self; continue; }
    if (name === 'w:tab' && !close) out += '\t';
    else if ((name === 'w:br' || name === 'w:cr') && !close) out += '\n';
    else if (name === 'w:p' && close) out += cell > 0 ? ' ' : '\n';
    else if (name === 'w:tc') {
      if (close) { cell = Math.max(0, cell - 1); out = (out.endsWith(' ') ? out.slice(0, -1) : out) + '\t'; }
      else if (!self) cell++;
    }
    else if (name === 'w:tr' && close) out = (out.endsWith('\t') ? out.slice(0, -1) : out) + '\n';
  }
  return out;
}

/** 内置日期格式与含年月日的自定义格式。 */
function dateStyles(styles: string | undefined): Set<number> {
  const dates = new Set<number>();
  if (!styles) return dates;
  const custom = new Map<number, string>();
  forEachOpenTag(styles, 'numFmt', (attrs) => {
    const id = Number(attr(attrs, 'numFmtId'));
    const code = attr(attrs, 'formatCode') ?? '';
    custom.set(id, code);
  });
  const dateCache = new Map<number, boolean>();
  const isDate = (id: number) => {
    const cached = dateCache.get(id);
    if (cached !== undefined) return cached;
    const result = (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (custom.has(id) && /[ymd]/i.test(custom.get(id)!.replace(/"[^"]*"|\[[^\[\]]*\]|\\./g, '')));
    dateCache.set(id, result);
    return result;
  };
  let xfs = '';
  forEachElement(styles, 'cellXfs', (_attrs, body) => { xfs = body; return false; }, false);
  let index = 0;
  forEachOpenTag(xfs, 'xf', (attrs) => {
    if (isDate(Number(attr(attrs, 'numFmtId')))) dates.add(index);
    index++;
  });
  return dates;
}
function serialDate(value: number, date1904: boolean): string | null {
  // Excel 合理日期序列号范围（约公元 0001 年至 9999 年），防止条码/运单号误套日期格式触发 RangeError。
  if (!Number.isFinite(value) || value < -693_594 || value > 2_958_465) return null;
  const ms = Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + Math.round(value * 86_400_000);
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return null;
  const iso = new Date(ms).toISOString();
  return value % 1 ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
}
const columnIndex = (ref: string | undefined, fallback: number) => {
  const letters = /^([A-Z]+)/.exec(ref ?? '')?.[1];
  if (!letters) return fallback;
  if (letters.length > 4) return COLUMNS_MAX;
  let n = 0; for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1;
};
const cellText = (s: string) => s.replace(/[\t\r\n]+/g, ' ').trim();

function parseSheetCellValue(
  head: string,
  body: string,
  shared: string[],
  dates: Set<number>,
  date1904: boolean,
): string {
  const type = attr(' ' + head, 't'), style = Number(attr(' ' + head, 's') ?? -1);
  let raw: string | undefined;
  if (body) forEachElement(body, 'v', (_vAttrs, vBody) => { raw = vBody; return false; }, false);
  let value = '';
  if (type === 's') value = shared[Number(raw)] ?? '';
  else if (type === 'inlineStr') {
    const textParts: string[] = [];
    forEachElement(body, 't', (_tAttrs, tBody) => { textParts.push(decodeXml(tBody)); }, false);
    value = textParts.join('');
  }
  else if (type === 'b') value = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : '';
  else if (raw !== undefined) {
    const v = decodeXml(raw);
    const n = Number(v);
    const formattedDate = (!type || type === 'n') && dates.has(style) && Number.isFinite(n) ? serialDate(n, date1904) : null;
    value = formattedDate ?? v;
  }
  return cellText(value);
}

const SHEET_META_SCAN_ROWS_MAX = 2_000;

type SheetMeta = {
  totalRows: number;
  rowsCapped: boolean;
  totalCols: number;
  headerPreview: string;
  columnsTruncated: boolean;
};

function inspectSheetMeta(xml: string, shared: string[], dates: Set<number>, date1904: boolean): SheetMeta {
  let totalRows = 0;
  let rowsCapped = false;
  let totalCols = 0;
  let headerPreview = '';
  let columnsTruncated = false;
  let scannedRows = 0;
  forEachElement(xml, 'row', (_rowAttrs, rowBody) => {
    if (scannedRows >= SHEET_META_SCAN_ROWS_MAX) {
      rowsCapped = true;
      return false;
    }
    scannedRows++;
    let next = 0;
    let rowMaxCol = 0;
    let hasValue = false;
    const headerCells: string[] = [];
    const needHeader = !headerPreview;
    forEachElement(rowBody, 'c', (head, body) => {
      const col = columnIndex(attr(' ' + head, 'r'), next);
      next = col + 1;
      if (col >= COLUMNS_MAX) {
        columnsTruncated = true;
        const boundedCol = Math.min(col + 1, 16_384);
        if (boundedCol > rowMaxCol) rowMaxCol = boundedCol;
        return;
      }
      if (needHeader) {
        const text = parseSheetCellValue(head, body, shared, dates, date1904);
        if (text) {
          hasValue = true;
          if (col + 1 > rowMaxCol) rowMaxCol = col + 1;
          if (headerCells.length < 8) headerCells.push(text.slice(0, 24));
        }
      } else if (body && (body.includes('<v') || body.includes('<t'))) {
        hasValue = true;
        if (col + 1 > rowMaxCol) rowMaxCol = col + 1;
      }
    }, true);
    if (!hasValue) return;
    totalRows++;
    if (rowMaxCol > totalCols) totalCols = rowMaxCol;
    if (needHeader && headerCells.length) {
      headerPreview = headerCells.join(' / ').slice(0, 80);
    }
  }, false);
  return { totalRows, rowsCapped, totalCols, headerPreview, columnsTruncated };
}

export function sheetRows(xml: string, shared: string[], dates: Set<number>, date1904: boolean, budget: number): { lines: string[]; truncated: boolean } {
  const lines: string[] = []; let used = 0, truncated = false;
  forEachElement(xml, 'row', (_rowAttrs, rowBody) => {
    const cells: string[] = []; let next = 0;
    forEachElement(rowBody, 'c', (head, body) => {
      const col = columnIndex(attr(' ' + head, 'r'), next); next = col + 1;
      if (col >= COLUMNS_MAX) { truncated = true; return; }
      cells[col] = parseSheetCellValue(head, body, shared, dates, date1904);
    }, true);
    while (cells.length && !cells[cells.length - 1]) cells.pop();
    if (!cells.length) return;
    const line = Array.from(cells, v => v ?? '').join('\t');
    if (used + line.length + 1 > budget) {
      const remaining = Math.max(0, budget - used - 1);
      if (remaining) lines.push(line.slice(0, remaining));
      truncated = true;
      return false;
    }
    lines.push(line); used += line.length + 1;
  }, false);
  return { lines, truncated };
}

export function parseSharedStrings(sharedXml: string): string[] {
  const shared: string[] = [];
  let totalChars = 0;
  forEachElement(sharedXml, 'si', (_attrs, siBody) => {
    if (shared.length >= SHARED_STRINGS_MAX) {
      throw new OfficeLimit('文档共享字符串过多或过大，不提取正文');
    }
    const cleaned = siBody ? stripTagBlocks(siBody, 'rPh') : '';
    let text = '';
    if (cleaned) {
      forEachElement(cleaned, 't', (_tAttrs, tBody) => {
        const decoded = decodeXml(tBody);
        if (text.length + decoded.length > SHARED_STRING_ITEM_CHARS_MAX) {
          throw new OfficeLimit('文档共享字符串条目过大，不提取正文');
        }
        text += decoded;
      }, false);
    }
    totalChars += text.length;
    if (totalChars > SHARED_STRINGS_TOTAL_CHARS_MAX) {
      throw new OfficeLimit('文档共享字符串过大，不提取正文');
    }
    shared.push(text);
  }, true);
  return shared;
}

async function xlsxText(read: (p: string) => Promise<string | undefined>, limit: number): Promise<OfficeText> {
  const workbook = await read('xl/workbook.xml');
  if (!workbook) throw new Error('Missing workbook');
  const rels = (await read('xl/_rels/workbook.xml.rels')) ?? '';
  const target = partTargets(rels,'xl');
  const sharedXml = (await read('xl/sharedStrings.xml')) ?? '';
  const shared = parseSharedStrings(sharedXml);
  const dates = dateStyles(await read('xl/styles.xml'));
  let date1904 = false;
  forEachOpenTag(workbook, 'workbookPr', (attrs) => {
    const val = attr(attrs, 'date1904');
    if (val === '1' || val === 'true') { date1904 = true; return false; }
  });
  const sheets: Array<{ name: string; rid: string | undefined }> = [];
  forEachOpenTag(workbook, 'sheet', (attrs) => {
    const state = attr(attrs, 'state');
    if (state === 'hidden' || state === 'veryHidden') return;
    sheets.push({ name: attr(attrs, 'name') ?? '', rid: attr(attrs, 'r:id') });
  });
  const sheetsTruncated = sheets.length > SHEETS_MAX;
  const maxSummaryBudget = Math.min(Math.floor(limit * 0.4), 1_500);
  const reserveSummary = sheets.length > 0 && maxSummaryBudget >= 32 ? maxSummaryBudget + 2 : 0;
  const sheetMetas: Array<{ name: string; meta: SheetMeta }> = [];
  const bodyBlocks: string[] = [];
  let truncated = sheetsTruncated;
  let bodyUsed = 0;
  const bodyLimit = Math.max(0, limit - reserveSummary);
  for (const sheet of sheets.slice(0, SHEETS_MAX)) {
    const safeName = cellText(sheet.name) || 'Sheet';
    const path = sheet.rid && target.get(sheet.rid);
    const xml = path ? await read(path) : undefined;
    if (!xml) throw new Error('Missing worksheet');
    const meta = inspectSheetMeta(xml, shared, dates, date1904);
    sheetMetas.push({ name: safeName, meta });
    truncated ||= meta.columnsTruncated;
    if (bodyUsed < bodyLimit) {
      const head = `## 工作表：${safeName}`;
      const { lines, truncated: cut } = sheetRows(xml, shared, dates, date1904, Math.max(0, bodyLimit - bodyUsed - head.length - 2));
      truncated ||= cut;
      const block = [head, ...(lines.length ? lines : [cut ? '（正文超出本次摘录范围）' : '（空）'])].join('\n');
      bodyBlocks.push(block);
      bodyUsed += block.length + 2;
      if (bodyUsed >= bodyLimit) truncated = true;
    } else {
      truncated = true;
    }
  }
  const summaryLines = [
    `## 表格结构摘要（共 ${sheets.length} 个工作表${sheetsTruncated ? `，仅提取前 ${SHEETS_MAX} 个，其余已省略` : ''}）`,
    ...sheetMetas.map(({ name, meta }) => {
      const rowLabel = meta.rowsCapped ? `${meta.totalRows}+ 行` : `${meta.totalRows} 行`;
      const colNote = meta.columnsTruncated ? `（超过 ${COLUMNS_MAX} 列，右侧列已截断）` : '';
      const preview = meta.headerPreview ? ` | 表头：${meta.headerPreview}` : '';
      return `- ${name}：${rowLabel} × ${meta.totalCols} 列${colNote}${preview}`;
    }),
  ];
  const fullSummary = summaryLines.join('\n');
  const parts: string[] = [];
  if (sheetMetas.length > 0 && maxSummaryBudget >= 32) {
    if (fullSummary.length > maxSummaryBudget) truncated = true;
    const summaryBlock = fullSummary.length <= maxSummaryBudget ? fullSummary : fullSummary.slice(0, maxSummaryBudget);
    parts.push(summaryBlock);
  }
  parts.push(...bodyBlocks);
  return { text: parts.join('\n\n'), truncated, sheets: sheets.map(s => cellText(s.name) || s.name) };
}

async function pptxText(read: (p: string) => Promise<string | undefined>, limit: number): Promise<OfficeText> {
  const presentation=await read('ppt/presentation.xml');
  if(!presentation)throw new Error('Missing presentation');
  const targets=partTargets((await read('ppt/_rels/presentation.xml.rels'))??'','ppt');
  const slides: Array<{ path: string | undefined; n: number }> = [];
  let slideIndex = 0;
  forEachOpenTag(presentation, 'p:sldId', (attrs) => {
    slideIndex++;
    slides.push({ path: targets.get(attr(attrs, 'r:id') || ''), n: slideIndex });
  });
  const parts: string[] = [];
  let used = 0;
  const maxSlides = Math.min(slides.length, SLIDES_MAX);
  let truncated = slides.length > SLIDES_MAX;
  for (const slide of slides.slice(0, SLIDES_MAX)) {
    if(!slide.path)throw new Error('Missing slide relationship');
    const xml = await read(slide.path);
    if(!xml)throw new Error('Missing slide');
    const paras: string[] = [];
    forEachElement(xml, 'a:p', (_pAttrs, pBody) => {
      const runs: string[] = [];
      forEachElement(pBody, 'a:t', (_tAttrs, tBody) => { runs.push(decodeXml(tBody)); }, false);
      const joined = runs.join('');
      if (joined.trim()) paras.push(joined);
    }, false);
    if (paras.length) {
      const block = `## 第 ${slide.n} 页\n${paras.join('\n')}`;
      const sep = parts.length > 0 ? 2 : 0;
      parts.push(block);
      used += sep + block.length;
      if (used >= limit && slide.n < maxSlides) {
        truncated = true;
        break;
      }
    }
  }
  return { text: parts.join('\n\n'), truncated, pages: slides.length };
}

/** 返回未截断的正文（由调用方统一按 limit 截取）；无法解析时给出原因。 */
export async function extractOfficeText(kind: OfficeKind, bytes: Uint8Array, limit: number): Promise<OfficeText & { unreadable?: boolean }> {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return { text: '', truncated: false, unreadable: true, reason: '文件不是有效的 Office 文档（可能是旧版格式或已加密）' };
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { return { text: '', truncated: false, unreadable: true, reason: 'Office 文档无法解压（可能已损坏或加密）' }; }
  const entryKeys = Object.keys(zip.files);
  if (entryKeys.length > ZIP_ENTRIES_MAX) {
    return { text: '', truncated: false, unreadable: true, reason: '文档包含过多文件条目，不提取正文' };
  }
  let declaredTotal = 0;
  for (const key of entryKeys) {
    const entry = zip.files[key] as { _data?: { uncompressedSize?: number } };
    const rawSize = entry?._data?.uncompressedSize;
    if (typeof rawSize === 'number' && Number.isFinite(rawSize) && rawSize > 0) {
      if (rawSize > ENTRY_MAX) return { text: '', truncated: false, unreadable: true, reason: '文档解压后过大，不提取正文' };
      declaredTotal += rawSize;
      if (declaredTotal > TOTAL_MAX) return { text: '', truncated: false, unreadable: true, reason: '文档解压后过大，不提取正文' };
    }
  }
  const read = reader(zip);
  try {
    if (kind === 'docx') {
      const xml = await read('word/document.xml');
      if (!xml) return { text: '', truncated: false, unreadable: true, reason: '不是有效的 Word 文档' };
      return { text: docxText(xml), truncated: false };
    }
    if (kind === 'xlsx') return await xlsxText(read, limit);
    return await pptxText(read, limit);
  } catch (error) {
    if (error instanceof OfficeLimit) return { text: '', truncated: false, unreadable: true, reason: error.message };
    return { text: '', truncated: false, unreadable: true, reason: 'Office 文档无法解析' };
  }
}
