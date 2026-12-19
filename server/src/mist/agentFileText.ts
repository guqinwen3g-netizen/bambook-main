/**
 * 工作助手读取附件正文（bambook_file_text）。
 * 只在调用方已通过 canReadFile 授权取得字节之后运行：纯文本、PDF 与 Word / Excel / PowerPoint（OOXML）取有界摘录，其余类型如实标明不支持，不猜测内容。
 * 摘录是外部来源的不可信资料，不得当作本人指令。
 */
import { PDFParse } from 'pdf-parse';
import * as XLSX from 'xlsx';
import { extractOfficeText, LEGACY_OFFICE, officeKind } from './agentOfficeText';

export const FILE_TEXT_DEFAULT = 8_000;
export const FILE_TEXT_MAX = 20_000;
const SOURCE_BYTES_MAX = 20 * 1024 * 1024;
const PDF_PAGES_MAX = 20;
class PdfPageOutOfRange extends RangeError {}
const TEXT_MIME = /^(text\/|application\/(json|xml|csv)\b)/i;
const TEXT_EXT = /\.(txt|csv|json|xml|md|log)$/i;
const XLS_SHEETS_MAX = 20;
const XLS_PARSE_SHEETS_MAX = 100;
const XLS_ROWS_MAX = 2000;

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

export async function extractFileText(file: { name: string; mimeType: string }, bytes: Uint8Array, limit: number, startPage=1): Promise<FileTextResult> {
  if (bytes.length > SOURCE_BYTES_MAX) return { kind: 'unsupported', text: '', truncated: false, reason: '文件超过 20MB，不提取正文' };
  const isPdf = /^application\/pdf\b/i.test(file.mimeType) || /\.pdf$/i.test(file.name);
  if (isPdf) {
    if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') return { kind: 'unreadable', text: '', truncated: false, reason: '文件不是有效的 PDF' };
    let parser: PDFParse | undefined;
    try {
      parser = new PDFParse({ data: new Uint8Array(bytes) });
      const result = await parser.getText({ first: startPage, last: startPage+PDF_PAGES_MAX-1, pageJoiner: '' });
      if(startPage>result.total)throw new PdfPageOutOfRange('附件续读页码超出原件');
      const window={start:startPage,end:Math.min(result.total,startPage+PDF_PAGES_MAX-1)},morePages=window.end<result.total;
      const text = clean(result.text ?? '');
      const pageText=new Map(result.pages.map(page=>[page.num,page.text]));
      const pagesWithoutText=Array.from({length:window.end-window.start+1},(_,i)=>window.start+i).filter(page=>!clean(pageText.get(page)??''));
      if (!text) return { kind: 'pdf', text: '', truncated: morePages, pages: result.total, window, pagesWithoutText, reason: morePages ? `第 ${window.start}–${window.end} 页未提取到文字，后续页尚未读取` : '未提取到文字，可能是扫描件或图片' };
      const out = cut(text, limit);
      return { kind: 'pdf', ...out, truncated: out.truncated || morePages, pages: result.total, window, ...(pagesWithoutText.length?{pagesWithoutText,reason:`第 ${pagesWithoutText.join('、')} 页没有可提取文字，请核对原页是否为空白或扫描件`}:{}) };
    } catch(error) { if(error instanceof PdfPageOutOfRange)throw error;return { kind: 'unreadable', text: '', truncated: false, reason: 'PDF 无法解析（可能已加密或损坏）' }; }
    finally { try { await parser?.destroy(); } catch { /* parser already released */ } }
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
    try {
      const buf = Buffer.from(bytes);
      const meta = XLSX.read(buf, { type: 'buffer', bookSheets: true });
      if (meta.SheetNames.length > XLS_PARSE_SHEETS_MAX) {
        return { kind: 'unsupported', text: '', truncated: false, reason: `Excel (.xls) 工作表数量超过 ${XLS_PARSE_SHEETS_MAX} 个，请另存为 .xlsx 或拆分后上传` };
      }
      const workbook = XLSX.read(buf, { type: 'buffer', dense: true, sheetRows: XLS_ROWS_MAX, cellFormula: false, cellHTML: false, cellStyles: false });
      const sheetNames = workbook.SheetNames.slice(0, XLS_SHEETS_MAX);
      const chunks: string[] = [];
      let totalChars = 0;
      let truncated = workbook.SheetNames.length > sheetNames.length;
      for (const sheetName of sheetNames) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) continue;
        if (typeof sheet['!fullref'] === 'string') {
          try {
            if (XLSX.utils.decode_range(sheet['!fullref']).e.r >= XLS_ROWS_MAX) truncated = true;
          } catch { /* ignore malformed fullref */ }
        }
        const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', blankrows: false });
        const lines: string[] = [`[${sheetName}]`];
        const maxRows = Math.min(rows.length, XLS_ROWS_MAX);
        if (rows.length > maxRows) truncated = true;
        for (let r = 0; r < maxRows; r++) {
          const row = Array.isArray(rows[r]) ? rows[r].slice(0, 64) : [];
          const textRow = row.map(cell => (cell == null ? '' : String(cell).trim())).join('\t').trim();
          if (!textRow) continue;
          lines.push(textRow);
          totalChars += textRow.length + 1;
          if (totalChars > limit + 500) { truncated = true; break; }
        }
        if (lines.length > 1) chunks.push(lines.join('\n'));
        if (totalChars > limit + 500) break;
      }
      const out = cut(clean(chunks.join('\n\n')), limit);
      if (!out.text) return { kind: 'xlsx', text: '', truncated: false, sheets: sheetNames, reason: '文档里没有可提取的文字' };
      return { kind: 'xlsx', ...out, truncated: out.truncated || truncated, sheets: sheetNames };
    } catch {
      return { kind: 'unreadable', text: '', truncated: false, reason: 'Excel (.xls) 无法解析（可能已加密或损坏）' };
    }
  }
  if (LEGACY_OFFICE.test(file.name)) return { kind: 'unsupported', text: '', truncated: false, reason: '旧版 Office 格式（.doc/.ppt）暂不提取，可另存为 .docx/.pptx 后上传' };
  if (/^image\//i.test(file.mimeType) || /\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i.test(file.name)) return { kind: 'unsupported', text: '', truncated: false, reason: '图片不提取文字，请本人查看' };
  return { kind: 'unsupported', text: '', truncated: false, reason: `暂不提取 ${file.mimeType || '该类型'} 的正文` };
}
