/**
 * 工作助手读取附件正文（bambook_file_text）。
 * 只在调用方已通过 canReadFile 授权取得字节之后运行：纯文本、PDF 与 Word / Excel / PowerPoint（OOXML）取有界摘录，其余类型如实标明不支持，不猜测内容。
 * 摘录是外部来源的不可信资料，不得当作本人指令。
 */
import { Worker } from 'node:worker_threads';
import { Semaphore } from '../ai/runtime';
import { extractOfficeText, isSpreadsheetFile, LEGACY_OFFICE, officeKind } from './agentOfficeText';
export { isSpreadsheetFile };

export const FILE_TEXT_DEFAULT = 8_000;
export const FILE_TEXT_SPREADSHEET_DEFAULT = 16_000;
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
const MARKUP_XLS_BYTES_MAX = 4 * 1024 * 1024;
const MARKUP_XLS_COLS_MAX = 64;
const MARKUP_XLS_CELL_CHARS_MAX = 4_000;

const MARKUP_NAMED_ENTITIES: Record<string, string> = Object.assign(Object.create(null), {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
});

function decodeMarkupEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z]{2,8}));/g, (full, dec, hex, named) => {
    if (named) {
      const key = String(named).toLowerCase();
      return Object.prototype.hasOwnProperty.call(MARKUP_NAMED_ENTITIES, key) ? MARKUP_NAMED_ENTITIES[key] : full;
    }
    const code = dec ? Number.parseInt(String(dec), 10) : Number.parseInt(String(hex), 16);
    if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return '';
    if (code >= 0xd800 && code <= 0xdfff) return '';
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) return '';
    try {
      return String.fromCodePoint(code);
    } catch {
      return '';
    }
  });
}

function stripLeadingComments(head: string): string {
  let s = head.replace(/^\uFEFF/, '').trimStart();
  while (s.startsWith('<!--')) {
    const closeIdx = s.indexOf('-->', 4);
    if (closeIdx === -1) return '';
    s = s.slice(closeIdx + 3).trimStart();
  }
  return s;
}

function decodeBoundedMarkupBytes(bytes: Uint8Array): { text: string; byteTruncated: boolean } | null {
  const byteTruncated = bytes.length > MARKUP_XLS_BYTES_MAX;
  const slice = byteTruncated ? bytes.subarray(0, MARKUP_XLS_BYTES_MAX) : bytes;
  if (slice.length >= 2 && slice[0] === 0xff && slice[1] === 0xfe) {
    const evenLen = (slice.length - 2) & ~1;
    const text = new TextDecoder('utf-16le').decode(slice.subarray(2, 2 + evenLen));
    return { text, byteTruncated };
  }
  if (slice.length >= 2 && slice[0] === 0xfe && slice[1] === 0xff) {
    const evenLen = (slice.length - 2) & ~1;
    const swapped = new Uint8Array(evenLen);
    for (let i = 0; i < evenLen; i += 2) {
      swapped[i] = slice[2 + i + 1];
      swapped[i + 1] = slice[2 + i];
    }
    const text = new TextDecoder('utf-16le').decode(swapped);
    return { text, byteTruncated };
  }
  const utf8Raw = new TextDecoder('utf-8').decode(slice);
  const utf8 = byteTruncated ? utf8Raw.replace(/\uFFFD{1,3}$/, '') : utf8Raw;
  const utf8Bad = (utf8.match(/\uFFFD/g) ?? []).length;
  if (utf8Bad > 0) {
    try {
      const gbRaw = new TextDecoder('gb18030').decode(slice);
      const gb = byteTruncated ? gbRaw.replace(/\uFFFD{1,3}$/, '') : gbRaw;
      const gbBad = (gb.match(/\uFFFD/g) ?? []).length;
      const gbCtrl = (gb.match(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g) ?? []).length;
      if (gbBad < utf8Bad && gbBad <= gb.length * 0.05 && gbCtrl <= gb.length * 0.02) {
        return { text: gb, byteTruncated };
      }
    } catch { /* fallback to utf-8 check */ }
  }
  if (utf8Bad > utf8.length * 0.05) return null;
  return { text: utf8, byteTruncated };
}

function isMarkupExcelHead(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.length, 2048));
  let head = '';
  if (sample.length >= 2 && sample[0] === 0xff && sample[1] === 0xfe) {
    const evenLen = (sample.length - 2) & ~1;
    head = new TextDecoder('utf-16le').decode(sample.subarray(2, 2 + evenLen));
  } else if (sample.length >= 2 && sample[0] === 0xfe && sample[1] === 0xff) {
    const evenLen = (sample.length - 2) & ~1;
    const swapped = new Uint8Array(evenLen);
    for (let i = 0; i < evenLen; i += 2) {
      swapped[i] = sample[2 + i + 1];
      swapped[i + 1] = sample[2 + i];
    }
    head = new TextDecoder('utf-16le').decode(swapped);
  } else {
    head = Buffer.from(sample).toString('utf8');
  }
  const cleanHead = stripLeadingComments(head);
  return /^<(?:!doctype\b|\?xml\b|\?mso-application\b|html\b|head\b|meta\b|body\b|table\b|(?:[a-z0-9_-]+:)?(?:workbook|worksheet)\b)/i.test(cleanHead);
}

/** O(n) quote-aware scan for the closing `>` of a markup tag starting at `start` (only enters quote state immediately after `=`). */
function findMarkupTagEnd(src: string, start: number): { end: number; selfClosing: boolean } | null {
  let quote = 0;
  let lastNonSpace = 0;
  for (let i = start + 1; i < src.length; i++) {
    const ch = src.charCodeAt(i);
    if (quote) {
      if (ch === quote) {
        quote = 0;
        lastNonSpace = 0;
      }
      continue;
    }
    if ((ch === 34 || ch === 39) && lastNonSpace === 61) {
      quote = ch;
      continue;
    }
    if (ch === 62) {
      return { end: i, selfClosing: i > start + 1 && src.charCodeAt(i - 1) === 47 };
    }
    if (ch > 32) lastNonSpace = ch;
  }
  return null;
}

/** Parse tag name & raw attribute slice in linear time without regex backtracking. */
function parseMarkupTagHeader(src: string, ltPos: number, gtPos: number, selfClosing: boolean): { closing: boolean; localName: string; attrs: string } | null {
  let i = ltPos + 1;
  const end = selfClosing ? gtPos - 1 : gtPos;
  while (i < end && src.charCodeAt(i) <= 32) i++;
  let closing = false;
  if (i < end && src.charCodeAt(i) === 47) {
    closing = true;
    i++;
    while (i < end && src.charCodeAt(i) <= 32) i++;
  }
  const nameStart = i;
  while (i < end) {
    const ch = src.charCodeAt(i);
    if (ch <= 32 || ch === 47 || ch === 62) break;
    i++;
  }
  if (i === nameStart) return null;
  const rawName = src.slice(nameStart, i);
  const colon = rawName.indexOf(':');
  const localName = (colon >= 0 ? rawName.slice(colon + 1) : rawName).toLowerCase();
  const attrs = i < end ? src.slice(i, Math.min(end, i + 4096)) : '';
  return { closing, localName, attrs };
}

/** Linear O(n) attribute lookup matching `attrName` with optional XML namespace prefix (e.g. `ss:Name`). */
function readMarkupAttr(attrs: string, targetLocalName: string): string | undefined {
  const target = targetLocalName.toLowerCase();
  let i = 0;
  const n = attrs.length;
  while (i < n) {
    while (i < n && attrs.charCodeAt(i) <= 32) i++;
    if (i >= n) break;
    const nameStart = i;
    while (i < n) {
      const ch = attrs.charCodeAt(i);
      if (ch <= 32 || ch === 61) break;
      i++;
    }
    const rawName = attrs.slice(nameStart, i);
    while (i < n && attrs.charCodeAt(i) <= 32) i++;
    let value: string | undefined;
    if (i < n && attrs.charCodeAt(i) === 61) {
      i++;
      while (i < n && attrs.charCodeAt(i) <= 32) i++;
      if (i < n && (attrs.charCodeAt(i) === 34 || attrs.charCodeAt(i) === 39)) {
        const q = attrs.charCodeAt(i++);
        const vStart = i;
        while (i < n && attrs.charCodeAt(i) !== q) i++;
        value = attrs.slice(vStart, i);
        if (i < n) i++;
      } else {
        const vStart = i;
        while (i < n && attrs.charCodeAt(i) > 32) i++;
        value = attrs.slice(vStart, i);
      }
    }
    const colon = rawName.indexOf(':');
    const local = (colon >= 0 ? rawName.slice(colon + 1) : rawName).toLowerCase();
    if (local === target && value !== undefined) return value;
  }
  return undefined;
}

/** Pure-memory bounded O(n) SpreadsheetML 2003 XML (<Row>/<Cell>/<Data>) extractor (zero xlsx dependency). */
function extractSpreadsheetMlText(markup: string, limit: number, byteTruncated: boolean): FileTextResult {
  const sheets: string[] = [];
  const chunks: string[] = [];
  let totalChars = 0;
  let truncated = byteTruncated;

  let inWorksheet = false;
  let currentSheetName = '';
  let currentLines: string[] = [];
  let sheetRowCount = 0;
  let inRow = false;
  let currentRow: string[] = [];
  let colCursor = 0;
  let inCell = false;
  let inDataDepth = 0;
  let cellBuf = '';
  let cellMergeAcross = 0;
  let skipDepth = 0;

  const flushCell = () => {
    if (!inRow || !inCell) return;
    if (colCursor < MARKUP_XLS_COLS_MAX) {
      const normalized = cellBuf.replace(/[\r\n\t]+/g, ' ').trim();
      currentRow.push(normalized);
    }
    colCursor++;
    for (let m = 0; m < cellMergeAcross; m++) {
      if (colCursor < MARKUP_XLS_COLS_MAX) currentRow.push('');
      colCursor++;
    }
    inCell = false;
    inDataDepth = 0;
    cellBuf = '';
    cellMergeAcross = 0;
  };

  const flushRow = (): boolean => {
    if (!inRow) return false;
    flushCell();
    inRow = false;
    if (sheetRowCount >= XLS_ROWS_MAX) {
      truncated = true;
      currentRow = [];
      return false;
    }
    const textRow = currentRow.join('\t').trim();
    currentRow = [];
    if (!textRow) return false;
    currentLines.push(textRow);
    sheetRowCount++;
    totalChars += textRow.length + 1;
    if (totalChars > limit + 500) {
      truncated = true;
      return true;
    }
    return false;
  };

  const flushSheet = () => {
    if (!inWorksheet) return;
    flushRow();
    if (currentLines.length > 1) {
      chunks.push(currentLines.join('\n'));
    }
    inWorksheet = false;
    currentSheetName = '';
    currentLines = [];
    sheetRowCount = 0;
  };

  const openSheet = (nameHint?: string): boolean => {
    flushSheet();
    if (sheets.length >= XLS_SHEETS_MAX) {
      truncated = true;
      return false;
    }
    const name = decodeMarkupEntities(nameHint ?? '').replace(/[\r\n\t]+/g, ' ').trim() || `Sheet${sheets.length + 1}`;
    sheets.push(name);
    inWorksheet = true;
    currentSheetName = name;
    currentLines = [`[${currentSheetName}]`];
    sheetRowCount = 0;
    return true;
  };

  const SKIP_TAGS = new Set(['comment', 'styles', 'documentproperties', 'excelworkbook', 'script', 'style']);
  let pos = 0;
  const n = markup.length;
  while (pos < n) {
    const lt = markup.indexOf('<', pos);
    const textEnd = lt === -1 ? n : lt;
    if (textEnd > pos && inCell && inDataDepth > 0 && skipDepth === 0 && cellBuf.length < MARKUP_XLS_CELL_CHARS_MAX) {
      const remain = MARKUP_XLS_CELL_CHARS_MAX - cellBuf.length;
      const decoded = decodeMarkupEntities(markup.slice(pos, Math.min(textEnd, pos + remain * 2)));
      cellBuf += decoded.slice(0, remain);
    }
    if (lt === -1) break;

    if (markup.startsWith('<!--', lt)) {
      const close = markup.indexOf('-->', lt + 4);
      if (close === -1) break;
      pos = close + 3;
      continue;
    }
    if (markup.startsWith('<![CDATA[', lt)) {
      const close = markup.indexOf(']]>', lt + 9);
      if (close === -1) break;
      if (inCell && inDataDepth > 0 && skipDepth === 0 && cellBuf.length < MARKUP_XLS_CELL_CHARS_MAX) {
        const remain = MARKUP_XLS_CELL_CHARS_MAX - cellBuf.length;
        cellBuf += markup.slice(lt + 9, Math.min(close, lt + 9 + remain));
      }
      pos = close + 3;
      continue;
    }
    if (markup.startsWith('<?', lt)) {
      const close = markup.indexOf('?>', lt + 2);
      if (close === -1) break;
      pos = close + 2;
      continue;
    }
    const tagEnd = findMarkupTagEnd(markup, lt);
    if (!tagEnd) break;
    pos = tagEnd.end + 1;

    const header = parseMarkupTagHeader(markup, lt, tagEnd.end, tagEnd.selfClosing);
    if (!header) continue;
    const { closing, localName, attrs } = header;

    if (SKIP_TAGS.has(localName)) {
      if (closing) {
        if (skipDepth > 0) skipDepth--;
      } else if (!tagEnd.selfClosing) {
        skipDepth++;
      }
      continue;
    }
    if (skipDepth > 0) continue;

    if (localName === 'worksheet') {
      if (closing) {
        flushSheet();
      } else {
        if (!openSheet(readMarkupAttr(attrs, 'name'))) break;
        if (tagEnd.selfClosing) flushSheet();
      }
    } else if (localName === 'row') {
      if (closing) {
        if (flushRow()) break;
      } else {
        if (inRow && flushRow()) break;
        if (!inWorksheet && !openSheet()) break;
        if (sheetRowCount >= XLS_ROWS_MAX) {
          truncated = true;
        } else if (!tagEnd.selfClosing) {
          inRow = true;
          currentRow = [];
          colCursor = 0;
        }
      }
    } else if (localName === 'cell') {
      if (closing) {
        flushCell();
      } else if (inRow) {
        if (inCell) flushCell();
        const idxRaw = readMarkupAttr(attrs, 'index');
        if (idxRaw && /^\d{1,4}$/.test(idxRaw)) {
          const targetCol = Number.parseInt(idxRaw, 10) - 1;
          if (targetCol > colCursor) {
            const padUntil = Math.min(targetCol, MARKUP_XLS_COLS_MAX);
            while (currentRow.length < padUntil) currentRow.push('');
            colCursor = targetCol;
          }
        }
        const mergeRaw = readMarkupAttr(attrs, 'mergeacross');
        const parsedMerge = mergeRaw && /^\d{1,3}$/.test(mergeRaw)
          ? Math.min(MARKUP_XLS_COLS_MAX, Math.max(0, Number.parseInt(mergeRaw, 10)))
          : 0;
        if (tagEnd.selfClosing) {
          if (colCursor < MARKUP_XLS_COLS_MAX) currentRow.push('');
          colCursor++;
          for (let m = 0; m < parsedMerge; m++) {
            if (colCursor < MARKUP_XLS_COLS_MAX) currentRow.push('');
            colCursor++;
          }
        } else {
          inCell = true;
          inDataDepth = 0;
          cellBuf = '';
          cellMergeAcross = parsedMerge;
        }
      }
    } else if (localName === 'data') {
      if (closing) {
        if (inDataDepth > 0) inDataDepth--;
      } else if (inCell && !tagEnd.selfClosing) {
        inDataDepth++;
      }
    }
  }

  flushSheet();
  const out = cut(clean(chunks.join('\n\n')), limit);
  if (!out.text) {
    return {
      kind: 'xlsx',
      text: '',
      truncated: false,
      ...(sheets.length ? { sheets } : {}),
      reason: '文档里没有可提取的文字',
    };
  }
  return {
    kind: 'xlsx',
    ...out,
    truncated: out.truncated || truncated,
    sheets,
  };
}

/** Pure-memory bounded O(n) HTML <table> (<tr>/<td>/<th>) extractor (zero xlsx dependency). */
function extractHtmlTableText(markup: string, limit: number, byteTruncated: boolean): FileTextResult {
  const sheets: string[] = [];
  const chunks: string[] = [];
  let totalChars = 0;
  let truncated = byteTruncated;

  let tableDepth = 0;
  let hasTableChunk = false;
  let currentTableName = '';
  let currentLines: string[] = [];
  let tableRowCount = 0;
  let inCaption = false;
  let captionBuf = '';
  let inRow = false;
  let currentRow: string[] = [];
  let inCell = false;
  let cellBuf = '';
  let cellColSpan = 1;
  let cellRowSpan = 1;
  let pendingRowSpans: number[] = [];

  const fillRowSpanCarry = () => {
    while (currentRow.length < MARKUP_XLS_COLS_MAX && (pendingRowSpans[currentRow.length] ?? 0) > 0) {
      pendingRowSpans[currentRow.length]--;
      currentRow.push('');
    }
  };

  const commitCellSpans = (text: string, colSpan: number, rowSpan: number) => {
    fillRowSpanCarry();
    const startCol = currentRow.length;
    if (startCol < MARKUP_XLS_COLS_MAX) {
      currentRow.push(text);
      if (rowSpan > 1) pendingRowSpans[startCol] = Math.max(pendingRowSpans[startCol] ?? 0, rowSpan - 1);
    }
    for (let k = 1; k < colSpan; k++) {
      const col = startCol + k;
      if (col >= MARKUP_XLS_COLS_MAX) break;
      currentRow.push('');
      if (rowSpan > 1) pendingRowSpans[col] = Math.max(pendingRowSpans[col] ?? 0, rowSpan - 1);
    }
  };

  const flushCell = () => {
    if (!inCell) return;
    const normalized = decodeMarkupEntities(cellBuf).replace(/[\s\u00A0]+/g, ' ').trim();
    commitCellSpans(normalized, cellColSpan, cellRowSpan);
    inCell = false;
    cellBuf = '';
    cellColSpan = 1;
    cellRowSpan = 1;
  };

  const flushRow = (): boolean => {
    if (!inRow) return false;
    flushCell();
    fillRowSpanCarry();
    for (let c = currentRow.length; c < pendingRowSpans.length; c++) {
      if ((pendingRowSpans[c] ?? 0) > 0) pendingRowSpans[c]--;
    }
    inRow = false;
    if (tableRowCount >= XLS_ROWS_MAX) {
      truncated = true;
      currentRow = [];
      return false;
    }
    const textRow = currentRow.join('\t').trim();
    currentRow = [];
    if (!textRow) return false;
    currentLines.push(textRow);
    tableRowCount++;
    totalChars += textRow.length + 1;
    if (totalChars > limit + 500) {
      truncated = true;
      return true;
    }
    return false;
  };

  const flushTable = () => {
    if (!hasTableChunk) return;
    flushRow();
    if (currentLines.length > 0) {
      const name = currentTableName || `Sheet${sheets.length + 1}`;
      sheets.push(name);
      chunks.push(`[${name}]\n${currentLines.join('\n')}`);
    }
    hasTableChunk = false;
    currentTableName = '';
    currentLines = [];
    tableRowCount = 0;
    inCaption = false;
    captionBuf = '';
    pendingRowSpans = [];
  };

  const openTable = (): boolean => {
    if (hasTableChunk) return true;
    if (sheets.length >= XLS_SHEETS_MAX) {
      truncated = true;
      return false;
    }
    hasTableChunk = true;
    currentTableName = '';
    currentLines = [];
    tableRowCount = 0;
    pendingRowSpans = [];
    return true;
  };

  const SKIP_RAW_ELEMENTS = new Set(['script', 'style', 'head', 'noscript', 'title']);
  const SPACE_BREAK_TAGS = new Set(['br', 'p', 'div', 'li']);
  // ASCII-only 小写映射，保证与原 markup 逐字符等长（规避 \u0130 等 Unicode 大小写变长导致切片错位）。
  const lowerMarkup = markup.replace(/[A-Z]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 32));
  let pos = 0;
  const n = markup.length;
  while (pos < n) {
    const lt = markup.indexOf('<', pos);
    const textEnd = lt === -1 ? n : lt;
    if (textEnd > pos) {
      if (inCell && cellBuf.length < MARKUP_XLS_CELL_CHARS_MAX) {
        const remain = MARKUP_XLS_CELL_CHARS_MAX - cellBuf.length;
        cellBuf += markup.slice(pos, Math.min(textEnd, pos + remain));
      } else if (inCaption && captionBuf.length < 128) {
        captionBuf += markup.slice(pos, Math.min(textEnd, pos + (128 - captionBuf.length)));
      }
    }
    if (lt === -1) break;

    if (markup.startsWith('<!--', lt)) {
      const close = markup.indexOf('-->', lt + 4);
      if (close === -1) break;
      pos = close + 3;
      continue;
    }
    if (markup.startsWith('<!', lt) || markup.startsWith('<?', lt)) {
      const close = markup.indexOf('>', lt + 2);
      if (close === -1) break;
      pos = close + 1;
      continue;
    }

    const tagEnd = findMarkupTagEnd(markup, lt);
    if (!tagEnd) break;
    pos = tagEnd.end + 1;

    const header = parseMarkupTagHeader(markup, lt, tagEnd.end, tagEnd.selfClosing);
    if (!header) continue;
    const { closing, localName, attrs } = header;

    if (!closing && !tagEnd.selfClosing && SKIP_RAW_ELEMENTS.has(localName)) {
      const closeNeedle = `</${localName}`;
      let searchFrom = pos;
      let closeGt = -1;
      while (searchFrom < n) {
        const closePos = lowerMarkup.indexOf(closeNeedle, searchFrom);
        if (closePos === -1) break;
        const afterIdx = closePos + closeNeedle.length;
        const afterCh = afterIdx < n ? markup.charCodeAt(afterIdx) : 62;
        if (afterCh === 62 || afterCh <= 32 || afterCh === 47) {
          closeGt = markup.indexOf('>', afterIdx);
          break;
        }
        searchFrom = afterIdx;
      }
      if (closeGt === -1) break;
      pos = closeGt + 1;
      continue;
    }

    if (localName === 'table') {
      if (closing) {
        if (tableDepth > 0) tableDepth--;
        if (tableDepth === 0) flushTable();
      } else if (!tagEnd.selfClosing) {
        if (tableDepth === 0) {
          if (!openTable()) break;
        }
        tableDepth++;
      }
    } else if (tableDepth > 1 && inCell) {
      // 嵌套表格内部标签保留空格分隔，避免截断外层单元格或把子表行混入外层列。
      if (localName === 'tr' || localName === 'td' || localName === 'th' || SPACE_BREAK_TAGS.has(localName)) {
        if (cellBuf.length > 0 && cellBuf.length < MARKUP_XLS_CELL_CHARS_MAX && !/\s$/.test(cellBuf)) {
          cellBuf += ' ';
        }
      }
    } else if (localName === 'caption') {
      if (closing) {
        if (inCaption && !currentTableName) {
          const cap = decodeMarkupEntities(captionBuf).replace(/[\s\u00A0]+/g, ' ').trim().slice(0, 64);
          if (cap) currentTableName = cap;
        }
        inCaption = false;
        captionBuf = '';
      } else if (hasTableChunk && !tagEnd.selfClosing && !currentTableName) {
        inCaption = true;
        captionBuf = '';
      }
    } else if (localName === 'tr') {
      if (closing) {
        if (flushRow()) break;
      } else {
        if (inRow && flushRow()) break;
        if (!hasTableChunk && !openTable()) break;
        if (tableRowCount >= XLS_ROWS_MAX) {
          truncated = true;
        } else if (!tagEnd.selfClosing) {
          inRow = true;
          currentRow = [];
        }
      }
    } else if (localName === 'td' || localName === 'th') {
      if (closing) {
        flushCell();
      } else {
        if (inCell) flushCell();
        if (!hasTableChunk && !openTable()) break;
        if (!inRow) {
          if (tableRowCount >= XLS_ROWS_MAX) {
            truncated = true;
            continue;
          }
          inRow = true;
          currentRow = [];
        }
        const csRaw = readMarkupAttr(attrs, 'colspan');
        const rsRaw = readMarkupAttr(attrs, 'rowspan');
        const colSpan = csRaw && /^\d{1,3}$/.test(csRaw)
          ? Math.min(MARKUP_XLS_COLS_MAX, Math.max(1, Number.parseInt(csRaw, 10)))
          : 1;
        const rowSpan = rsRaw && /^\d{1,3}$/.test(rsRaw)
          ? Math.min(MARKUP_XLS_COLS_MAX, Math.max(1, Number.parseInt(rsRaw, 10)))
          : 1;
        if (tagEnd.selfClosing) {
          commitCellSpans('', colSpan, rowSpan);
        } else {
          inCell = true;
          cellBuf = '';
          cellColSpan = colSpan;
          cellRowSpan = rowSpan;
        }
      }
    } else if (inCell && SPACE_BREAK_TAGS.has(localName)) {
      if (cellBuf.length > 0 && cellBuf.length < MARKUP_XLS_CELL_CHARS_MAX && !/\s$/.test(cellBuf)) {
        cellBuf += ' ';
      }
    }
  }

  flushTable();
  const out = cut(clean(chunks.join('\n\n')), limit);
  if (!out.text) {
    return {
      kind: 'xlsx',
      text: '',
      truncated: false,
      ...(sheets.length ? { sheets } : {}),
      reason: '文档里没有可提取的文字',
    };
  }
  return {
    kind: 'xlsx',
    ...out,
    truncated: out.truncated || truncated,
    sheets,
  };
}

/** 安全提取老外贸 ERP 导出的 HTML / SpreadsheetML 2003 XML 伪装 `.xls` 表格正文（纯内存 O(n)，零 xlsx 依赖）。 */
export function extractMarkupXlsText(bytes: Uint8Array, limit: number): FileTextResult {
  const decoded = decodeBoundedMarkupBytes(bytes);
  if (!decoded) {
    return { kind: 'unreadable', text: '', truncated: false, reason: 'Excel (.xls) 文本编码无法识别' };
  }
  const head4k = decoded.text.slice(0, 4096);
  const isSpreadsheetMl =
    /<(?:[a-z0-9_-]+:)?(?:workbook|worksheet)\b|urn:schemas-microsoft-com:office:spreadsheet/i.test(head4k)
    || (/<(?:[a-z0-9_-]+:)?row\b/i.test(head4k) && /<(?:[a-z0-9_-]+:)?cell\b/i.test(head4k));
  return isSpreadsheetMl
    ? extractSpreadsheetMlText(decoded.text, limit, decoded.byteTruncated)
    : extractHtmlTableText(decoded.text, limit, decoded.byteTruncated);
}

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
    const sheetsTruncated = allNames.length > sheetNames.length;
    const summaryLines = [
      '## 表格结构摘要（共 ' + allNames.length + ' 个工作表' + (sheetsTruncated ? '，仅提取前 ' + sheetsMax + ' 个，其余已省略' : '') + '）',
    ];
    const chunks = [];
    let totalChars = 0;
    let truncated = sheetsTruncated;
    for (const sheetName of sheetNames) {
      const sheet = workbook.Sheets && Object.prototype.hasOwnProperty.call(workbook.Sheets, sheetName)
        ? workbook.Sheets[sheetName]
        : undefined;
      if (!sheet) continue;
      let fullRowsExceeded = false;
      if (typeof sheet['!fullref'] === 'string') {
        try {
          if (XLSX.utils.decode_range(sheet['!fullref']).e.r >= rowsMax) {
            truncated = true;
            fullRowsExceeded = true;
          }
        } catch {}
      }
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
      let maxCols = 0;
      let colsTruncated = false;
      let headerPreview = '';
      for (let r = 0; r < rows.length; r++) {
        const rawRow = Array.isArray(rows[r]) ? rows[r] : [];
        if (rawRow.length > maxCols) maxCols = rawRow.length;
        if (rawRow.length > 64) { colsTruncated = true; truncated = true; }
        if (!headerPreview) {
          const nonEmpty = rawRow.slice(0, 8).map((cell) => (cell == null ? '' : String(cell).replace(/[\\r\\n\\t]+/g, ' ').trim())).filter(Boolean);
          if (nonEmpty.length) headerPreview = nonEmpty.join(' / ').slice(0, 80);
        }
      }
      const safeSheetName = String(sheetName).replace(/[\\r\\n\\t]+/g, ' ').trim() || 'Sheet';
      const rowNote = fullRowsExceeded || rows.length > rowsMax ? '（超过 ' + rowsMax + ' 行，已截断）' : '';
      const colNote = colsTruncated ? '（超过 64 列，右侧列已截断）' : '';
      summaryLines.push('- ' + safeSheetName + '：' + rows.length + ' 行 × ' + maxCols + ' 列' + rowNote + colNote + (headerPreview ? ' | 表头：' + headerPreview : ''));
      const lines = ['[' + safeSheetName + ']'];
      const maxRows = Math.min(rows.length, rowsMax);
      if (rows.length > maxRows) truncated = true;
      for (let r = 0; r < maxRows; r++) {
        const row = Array.isArray(rows[r]) ? rows[r].slice(0, 64) : [];
        const textRow = row.map((cell) => (cell == null ? '' : String(cell).replace(/[\\r\\n\\t]+/g, ' ').trim())).join('\\t').trim();
        if (!textRow) continue;
        lines.push(textRow);
        totalChars += textRow.length + 1;
        if (totalChars > limit + 500) { truncated = true; break; }
      }
      if (lines.length > 1) chunks.push(lines.join('\\n'));
      if (totalChars > limit + 500) break;
    }
    const maxSummaryBudget = Math.min(Math.floor(limit * 0.4), 1500);
    if (chunks.length > 0 && maxSummaryBudget >= 32) {
      const fullSummary = summaryLines.join('\\n');
      if (fullSummary.length > maxSummaryBudget) truncated = true;
      chunks.unshift(fullSummary.length <= maxSummaryBudget ? fullSummary : fullSummary.slice(0, maxSummaryBudget));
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
  const isNamedLegacyXls = /\.xls$/i.test(file.name);
  const isLegacyXls = isNamedLegacyXls || /^application\/vnd\.ms-excel\b/i.test(file.mimeType);
  // 误标为 text/plain 等文本 MIME 的 OOXML / 伪装 .xls（PK 头）优先走有界流式 OOXML 解析器，不回退 SheetJS。
  if (isZipBytes(bytes) && (office || isLegacyXls)) {
    return runOfficeExtract(office ?? 'xlsx', bytes, limit);
  }
  // 扩展名为 .xls 且内容为 HTML/SpreadsheetML XML（即使浏览器标为 text/html 或 application/xml）直接走纯内存有界流式表格提取。
  if (isNamedLegacyXls && isMarkupExcelHead(bytes)) {
    return extractMarkupXlsText(bytes, limit);
  }
  if (TEXT_MIME.test(file.mimeType) || TEXT_EXT.test(file.name)) {
    // 零数组分配统计替换符/控制符，并先在有界样本与窗口字节内解码，防止 20MiB 伪装二进制文件触发千万级正则数组分配 OOM。
    const countBadUtf8 = (text: string, stopAt: number) => {
      let count = 0;
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 0xfffd && ++count > stopAt) return count;
      }
      return count;
    };
    const countCtrlChars = (text: string, stopAt: number) => {
      let count = 0;
      for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if (((ch >= 0 && ch <= 8) || ch === 11 || ch === 12 || (ch >= 14 && ch <= 31)) && ++count > stopAt) return count;
      }
      return count;
    };
    const sampleLen = Math.min(bytes.length, 256 * 1024);
    const sampleBytes = sampleLen < bytes.length ? bytes.subarray(0, sampleLen) : bytes;
    const sampleUtf8 = new TextDecoder('utf-8').decode(sampleBytes);
    const sampleUtf8Bad = countBadUtf8(sampleUtf8, Math.floor(sampleUtf8.length * 0.05) + 1);
    let encoding: 'utf-8' | 'gb18030' = 'utf-8';
    if (sampleUtf8Bad > 0) {
      let choseGb = false;
      try {
        const sampleGb = new TextDecoder('gb18030').decode(sampleBytes);
        const gbBadLimit = Math.floor(sampleGb.length * 0.05);
        const gbCtrlLimit = Math.floor(sampleGb.length * 0.02);
        const sampleGbBad = countBadUtf8(sampleGb, gbBadLimit);
        const sampleGbCtrl = countCtrlChars(sampleGb, gbCtrlLimit);
        if (sampleGbBad < sampleUtf8Bad && sampleGbBad <= gbBadLimit && sampleGbCtrl <= gbCtrlLimit) {
          encoding = 'gb18030';
          choseGb = true;
        }
      } catch { /* fallback to utf-8 check */ }
      if (!choseGb && sampleUtf8Bad > sampleUtf8.length * 0.05) {
        return { kind: 'unreadable', text: '', truncated: false, reason: '文本编码无法识别' };
      }
    }
    const maxDecodeBytes = Math.min(bytes.length, Math.max(limit * 4 + 65536, 256 * 1024));
    const sliceBytes = maxDecodeBytes < bytes.length ? bytes.subarray(0, maxDecodeBytes) : bytes;
    const decoded = new TextDecoder(encoding).decode(sliceBytes);
    const cleaned = clean(decoded);
    const sliced = cut(cleaned, limit);
    const truncated = sliced.truncated || maxDecodeBytes < bytes.length;
    return { kind: 'text', encoding, text: sliced.text, truncated };
  }
  if (office) {
    return runOfficeExtract(office, bytes, limit);
  }
  if (isLegacyXls) {
    const isOle2 =
      bytes.length >= 8
      && bytes[0] === 0xd0
      && bytes[1] === 0xcf
      && bytes[2] === 0x11
      && bytes[3] === 0xe0
      && bytes[4] === 0xa1
      && bytes[5] === 0xb1
      && bytes[6] === 0x1a
      && bytes[7] === 0xe1;
    const isZip = isZipBytes(bytes);
    const isBiff = bytes.length >= 4 && bytes[0] === 0x09 && (bytes[1] === 0x00 || bytes[1] === 0x02 || bytes[1] === 0x04 || bytes[1] === 0x08);
    if (isZip) {
      return runOfficeExtract('xlsx', bytes, limit);
    }
    if (isMarkupExcelHead(bytes)) {
      return extractMarkupXlsText(bytes, limit);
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
