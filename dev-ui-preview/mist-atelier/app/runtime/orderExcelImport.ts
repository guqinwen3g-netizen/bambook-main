/**
 * 确定性订单 Excel / CSV 批量导入解析、校验、分组与模板生成（纯函数，零 AI 幻觉）。
 * - 按需动态加载 `xlsx` 依赖（仅解析 `.xlsx`/`.xls` 或导出模板时加载）；支持 `.xlsx` / `.xls` / `.csv`。
 * - 按「PO/合同号 + 客户」自动聚合多行条目为草稿订单，并生成可直接提交 `order.create` 的载荷。
 */
import { addToMapRounded } from '../../../../server/src/shared/numericMap';
import { interfaceLocale, ui, uiText } from '../../../../services/interfaceLanguage';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { createOrderGovernance, type OrderGovernanceFields, type OrderGovernanceInput } from '../../../../server/src/shared/mistOrderGovernance';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import type { MistCustomer, MistOrder, MistOrderInput, MistState } from '../../../../server/src/shared/mistWorkspace';
import { lineAmount, mistMoneyMinor } from '../../../../server/src/shared/mistWorkspacePure';
import { activeCustomers } from './activeCustomers';
import { downloadGeneratedBlob } from './exportRequests';
import type { MistMemberOption } from './members';
import { paymentTermPatch, splitIncoterm } from './tradeOptions';

export const ORDER_IMPORT_MAX_ROWS = 1000;
export const ORDER_IMPORT_MAX_LINES_PER_ORDER = 200;
export const MAX_SPREADSHEET_FILE_MB = 16;
export const MAX_SPREADSHEET_FILE_BYTES = MAX_SPREADSHEET_FILE_MB * 1024 * 1024;
export const MAX_SPREADSHEET_ROWS = 20_000;
export const MAX_SPREADSHEET_COLS = 200;
const MAX_SPREADSHEET_CELLS = 1_000_000;
const SHEET_SCORE_PREVIEW_ROWS = 50;
const CELL_REF_RE = /^[A-Z]{1,4}[1-9]\d*$/;

export const ORDER_TEMPLATE_HEADERS = [
  '客户名/编号',
  'PO号',
  '业务板块',
  '贸易类型',
  '季节',
  '币种',
  '下单日期',
  '表头交期',
  '品名',
  '英文品名',
  '款号/品号',
  '数量',
  '单位',
  '单价',
  '条目交期',
  '条目备注/客户行号',
  '负责人姓名',
] as const;

type OrderColumnKey =
  | 'customer'
  | 'poNumber'
  | 'domain'
  | 'tradeScope'
  | 'season'
  | 'currency'
  | 'orderDate'
  | 'headerDue'
  | 'name'
  | 'nameEn'
  | 'style'
  | 'qty'
  | 'unit'
  | 'price'
  | 'lineDue'
  | 'color'
  | 'note'
  | 'owner';

const ORDER_COLUMN_ALIASES: Record<OrderColumnKey, readonly string[]> = {
  customer: [
    '客户名/编号', '客户', '客户名称', '客户名', '客户编号', '客户代码', '买手', '买方', '采购商',
    'customer', 'customername', 'customercode', 'buyer', 'buyername', 'client', 'clientname', 'account', 'consignee',
  ],
  poNumber: [
    'po号', 'po', 'po#', 'po/合同号', '合同号', '客户po', '客户po号', '客户合同号',
    'ponumber', 'pono', 'ponum', 'purchaseorder', 'purchaseorderno', 'purchaseordernumber',
    'orderno', 'ordernumber', 'customerpo', 'buyerpo', 'contractno', 'contractnumber',
  ],
  domain: ['业务板块', '板块', '订单类型', '类型', 'domain', 'type', 'businessunit', 'ordertype', 'category', 'producttype', 'division'],
  tradeScope: ['贸易类型', '贸易范围', '内外贸', 'tradescope', 'tradetype'],
  season: ['季节', '季节/批次', '批次', '季度', 'season', 'seasoncode', 'collection'],
  currency: ['币种', '货币', '币别', 'currency', 'curr', 'ccy'],
  orderDate: ['下单日期', 'po日期', '客户下单日期', '订单日期', 'orderdate', 'podate', 'issuedate'],
  headerDue: [
    '表头交期', '交期', '订单交期', '主单交期', '出货日期', '出运日期', '出厂日期', '船期', '交货日期', '交货期',
    'due', 'duedate', 'headerdue', 'deliverydate', 'exfactorydate', 'exfactory', 'xfd', 'xfdate',
    'shipdate', 'shipmentdate', 'shippingdate', 'etd', 'handoverdate', 'requesteddeliverydate',
  ],
  name: [
    '品名', '产品名称', '商品名称', '款式名称', '商品描述', '产品描述', '款式描述',
    'name', 'itemname', 'productname', 'description', 'itemdescription', 'productdescription', 'styledescription', 'goodsdescription', 'desc',
  ],
  nameEn: ['英文品名', '英文描述', 'englishname', 'nameen', 'enname', 'englishdescription', 'descen'],
  style: [
    '款号/品号', '款号', '品号', '货号', '布号', '款式编号', '货品编号',
    'style', 'style#', 'sku', 'styleno', 'styleno.', 'stylenumber', 'stylecode',
    'itemno', 'itemcode', 'article', 'articleno', 'articlecode', 'refno', 'modelno', 'fabricno', 'fabriccode',
  ],
  qty: ['数量', '订货数量', '下单数量', 'qty', 'quantity', 'orderqty', 'orderquantity', 'totalqty', 'pcs', 'pieces'],
  unit: ['单位', '计量单位', 'unit', 'uom', 'unitofmeasure'],
  price: [
    '单价', '销售单价', '含税单价', 'fob单价', '单价usd',
    'price', 'unitprice', 'unitpriceusd', 'unitpriceeur', 'unitpricecny', 'unitpricegbp',
    'fobprice', 'fobpriceusd', 'fobpriceeur', 'fobunitprice', 'fobusd', 'fob', 'cifprice', 'exwprice', 'priceusd',
  ],
  lineDue: ['条目交期', '行交期', '分交期', '分批交期', 'linedue', 'itemdue', 'linedeliverydate', 'itemdeliverydate', 'lineetd', 'linexfd'],
  color: ['颜色', '色号', '颜色/色号', '色号/颜色', '花色', 'color', 'colour', 'colorway', 'colorcode', 'shade'],
  note: [
    '条目备注/客户行号', '条目备注', '客户行号', '备注', '说明',
    'linenote', 'note', 'notes', 'remark', 'remarks', 'comment', 'comments', 'memo', 'lineno', 'linenumber', 'customerlineno',
  ],
  owner: ['负责人姓名', '负责人', '业务员', '跟单', '跟单员', 'owner', 'ownername', 'sales', 'salesrep', 'salesperson', 'merchandiser', 'accountmanager'],
};

const PRICE_CURRENCY_HEADER_RE = /^(?:unit|fob|cif|exw|sale|selling)?price(usd|eur|gbp|cny|rmb|jpy|hkd|cad|aud)$/;
const LEADING_CURRENCY_TOKEN_RE = /^(US\$|HK\$|USD|CNY|RMB|EUR|GBP|HKD|JPY|CAD|AUD|[$¥￥€£元])\s*/i;
const TRAILING_CURRENCY_TOKEN_RE = /\s*(US\$|HK\$|USD|CNY|RMB|EUR|GBP|HKD|JPY|CAD|AUD|[$¥￥€£元])$/i;
const DATE_WITH_OPT_TIME_RE =
  /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;
const COMPACT_DATE_WITH_OPT_TIME_RE =
  /^((?:19|2\d)\d{2})(\d{2})(\d{2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;
const SUMMARY_LABEL_RE =
  /^(?:合\s*计|小\s*计|总\s*计|总\s*金\s*额|总\s*数\s*量|汇\s*总|合\s*计\s*金\s*额|小\s*计\s*金\s*额|总\s*计\s*金\s*额|total|grand\s+total|sub\s*-?\s*total|sum|summary)(?:\s*(?:amount|qty|quantity|pcs|units?|金额|数量))?(?:\s*\([^)]{1,20}\))?\s*:?$/i;

const ORDER_REQUIRED_COLUMN_KEYS: readonly OrderColumnKey[] = ['customer', 'name', 'style', 'qty', 'price'];

let xlsxModulePromise: Promise<typeof import('xlsx')> | null = null;
async function loadXlsx() {
  xlsxModulePromise ??= import('xlsx');
  return xlsxModulePromise;
}

export type ParsedOrderRow = {
  rowNumber: number;
  customerRaw: string;
  customerId: string;
  customerName: string;
  poNumber: string;
  domain: 'garment' | 'fabric' | null;
  domainExplicit: boolean;
  tradeScope: 'export' | 'domestic' | null;
  tradeScopeExplicit: boolean;
  season: string;
  currencyRaw: string;
  orderDate: string;
  headerDue: string;
  name: string;
  nameEn: string;
  style: string;
  qty: number | null;
  unit: string;
  price: number | null;
  lineDue: string;
  color: string;
  note: string;
  ownerRaw: string;
  ownerId: string;
  ownerName: string;
  groupKey: string;
  missingCustomer: boolean;
  errors: string[];
  warnings: string[];
};

export type DuplicatePoOrderRef = {
  id: string;
  code: string;
  type: 'garment' | 'fabric';
  status: string;
};

export type ParsedOrderGroup = {
  groupKey: string;
  rowNumbers: number[];
  customerId: string;
  customerName: string;
  hasMissingCustomer: boolean;
  poNumber: string;
  type: 'garment' | 'fabric';
  tradeScope: 'export' | 'domestic';
  season: string;
  currency: string;
  orderDate?: string;
  due: string;
  ownerId: string;
  ownerName: string;
  lineCount: number;
  totalQtySummary: string;
  totalAmount: number | null;
  duplicatePoOrderCodes: string[];
  duplicatePoOrders: DuplicatePoOrderRef[];
  errors: string[];
  warnings: string[];
  valid: boolean;
  payload: MistOrderInput | null;
};

export type OrderImportParseResult = {
  rows: ParsedOrderRow[];
  groups: ParsedOrderGroup[];
  validGroups: ParsedOrderGroup[];
  invalidGroups: ParsedOrderGroup[];
  skippedSummaryRows: number;
  fatalError: string;
};

export type SpreadsheetWorkbookResult = {
  sheetNames: string[];
  activeSheet: string;
  matrix: unknown[][];
  sheets: Record<string, unknown[][]>;
  selectSheet: (sheetName: string) => unknown[][];
};

export type ParseSpreadsheetWorkbookOptions = {
  /** 可选的工作表表头匹配评分函数（分值越高越优先选中，默认按订单必需表头评分）。 */
  scoreSheet?: (matrix: unknown[][], sheetName: string) => number;
  /** 显式指定优先激活的工作表名（存在时覆盖自动评分）。 */
  sheetName?: string;
  /** @deprecated 已忽略：为避免 SheetJS 生成受本地/历史 LMT 时区偏移影响的 Date，始终以 `cellDates: false` 保留 Excel 序列号。 */
  cellDates?: boolean;
};

export type OrderImportContext = {
  state: Pick<MistState, 'customers' | 'orders' | 'market'>;
  members: readonly MistMemberOption[];
  defaultOwnerId: string;
  defaultType?: 'garment' | 'fabric';
};

function listSep(): string {
  return interfaceLocale() === 'en-US' ? ', ' : '、';
}

/** 去除空白与常见标点（含 `#`/`.`/`/`/`()`），用于中英文外贸表头匹配。 */
export function normalizeHeaderKey(raw: unknown): string {
  return String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/[*＊]/g, '')
    .replace(/[\s_\u3000()（）:：#./／,，&-]+/g, '')
    .trim()
    .toLowerCase();
}

/** 文本规范化，用于名称去空白与大小写无关匹配。 */
export function normalizeLookupText(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s\u3000]+/g, '');
}

/** 严格 RFC 4180 CSV 解析器，保留带引号字段与换行，正确处理中文 UTF-8。 */
export function parseCsvText(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  let closed = false;

  const pushCell = () => {
    row.push(value);
    value = '';
    closed = false;
  };
  const pushRow = () => {
    pushCell();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else {
        value += ch;
      }
      continue;
    }
    if (closed && ch !== ',' && ch !== '\n' && ch !== '\r') {
      if (/\s/.test(ch)) continue;
      throw new Error(uiText('CSV 引号结束后存在无效字符，请检查文件内容'));
    }
    if (ch === '"') {
      if (value.trim()) throw new Error(uiText('CSV 单元格引号位置无效，请检查文件内容'));
      quoted = true;
      value = '';
    } else if (ch === ',') {
      pushCell();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      pushRow();
    } else {
      value += ch;
    }
  }
  if (quoted) throw new Error(uiText('CSV 引号未闭合，请检查文件内容'));
  if (row.length > 0 || value.length > 0) pushRow();
  return rows;
}

/** 解码 CSV 字节：优先严格 UTF-8（去 BOM），遇到非法 UTF-8 字节流自动回退 GB18030 → GBK → 非严格 UTF-8 兜底。 */
export function decodeCsvBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes).replace(/^\uFEFF/, '');
    } catch {
      try {
        return new TextDecoder('gbk').decode(bytes).replace(/^\uFEFF/, '');
      } catch {
        return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
      }
    }
  }
}

/** 识别典型合计/小计行首标签（不误判包含 Total 字样的真实品名，如 "Total Cotton Twill"）。 */
export function isSpreadsheetSummaryLabel(raw: string): boolean {
  const normalized = raw
    .replace(/^\uFEFF/, '')
    .replace(/[\u00A0\u202F\u3000]/g, ' ')
    .replace(/\uFF1A/g, ':')
    .replace(/\uFF08/g, '(')
    .replace(/\uFF09/g, ')')
    .replace(/\uFF0D/g, '-')
    .replace(/[\uFF21-\uFF3A\uFF41-\uFF5A]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .trim();
  if (!normalized) return false;
  return SUMMARY_LABEL_RE.test(normalized);
}

/** 按订单导入必需表头命中程度为工作表打分（用于多 Sheet 工作簿自动探测最佳数据表）。 */
export function scoreOrderImportSheet(matrix: unknown[][]): number {
  const headerIndex = matrix.findIndex(r => r.some(cell => cellText(cell) !== ''));
  if (headerIndex < 0) return 0;
  const headerRow = matrix[headerIndex];
  const aliasIndex = new Map<string, OrderColumnKey>();
  for (const [key, aliases] of Object.entries(ORDER_COLUMN_ALIASES) as Array<[OrderColumnKey, readonly string[]]>) {
    for (const alias of aliases) {
      aliasIndex.set(normalizeHeaderKey(alias), key);
    }
  }
  const seen = new Set<OrderColumnKey>();
  let duplicatePenalty = 0;
  for (const cell of headerRow) {
    const h = normalizeHeaderKey(cell);
    if (!h) continue;
    let key = aliasIndex.get(h);
    if (!key && PRICE_CURRENCY_HEADER_RE.test(h)) key = 'price';
    if (!key) continue;
    if (seen.has(key)) {
      duplicatePenalty += 40;
      continue;
    }
    seen.add(key);
  }
  let reqHits = 0;
  for (const k of ORDER_REQUIRED_COLUMN_KEYS) {
    if (seen.has(k)) reqHits++;
  }
  if (reqHits === 0) return 0;
  const optHits = seen.size - reqHits;
  const hasData = matrix.slice(headerIndex + 1).some(r => r.some(cell => cellText(cell) !== ''));
  const score =
    reqHits * 100 +
    (reqHits === ORDER_REQUIRED_COLUMN_KEYS.length ? 500 : 0) +
    optHits * 10 +
    (hasData ? 50 : 0) -
    duplicatePenalty;
  return Math.max(1, score);
}

function makeSingleSheetWorkbookResult(matrix: unknown[][], sheetName = 'CSV'): SpreadsheetWorkbookResult {
  const sheets: Record<string, unknown[][]> = Object.create(null);
  sheets[sheetName] = matrix;
  return {
    sheetNames: [sheetName],
    activeSheet: sheetName,
    matrix,
    sheets,
    selectSheet: (name: string) => {
      if (!Object.prototype.hasOwnProperty.call(sheets, name)) {
        throw new Error(ui`未找到工作表「${name}」`);
      }
      return sheets[name];
    },
  };
}

function spreadsheetFileTooLargeError(): Error {
  return new Error(ui`文件大小超过 ${MAX_SPREADSHEET_FILE_MB} MB 上限，请拆分后重新导入`);
}

function assertSpreadsheetBytesWithinLimit(byteLength: number): void {
  if (byteLength > MAX_SPREADSHEET_FILE_BYTES) {
    throw spreadsheetFileTooLargeError();
  }
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

export function assertSpreadsheetTextWithinLimit(text: string): void {
  if (text.length > MAX_SPREADSHEET_FILE_BYTES) {
    throw spreadsheetFileTooLargeError();
  }
  if (utf8ByteLength(text) > MAX_SPREADSHEET_FILE_BYTES) {
    throw spreadsheetFileTooLargeError();
  }
}

type CompactWorksheetBounds = {
  maxRow: number;
  maxCol: number;
  hasOverflowRow: boolean;
  hasOverflowCol: boolean;
};

function isNonEmptyWorksheetCell(cellObj: unknown): boolean {
  if (!cellObj || typeof cellObj !== 'object') return false;
  const cell = cellObj as { t?: string; v?: unknown };
  if (cell.t === 'z') return false;
  if (cell.v === undefined || cell.v === null) return false;
  if (typeof cell.v === 'string') return cell.v.trim() !== '';
  return true;
}

/** 基于工作表真实非空单元格键计算紧凑边界，避免整列格式化产生的 A1:Z1048576 伪 `!ref` 导致 OOM。 */
export function computeCompactSheetBounds(
  decodeCell: (ref: string) => { r: number; c: number },
  sheet: Record<string, unknown>,
): CompactWorksheetBounds | null {
  let maxRow = -1;
  let maxCol = -1;
  let hasOverflowRow = false;
  let hasOverflowCol = false;
  for (const key of Object.keys(sheet)) {
    if (key.charCodeAt(0) === 33) continue; // 跳过 !ref / !cols / !merges 等元信息键
    if (!CELL_REF_RE.test(key)) continue;
    if (!isNonEmptyWorksheetCell(sheet[key])) continue;
    const addr = decodeCell(key);
    if (addr.r < 0 || addr.c < 0) continue;
    if (addr.r >= MAX_SPREADSHEET_ROWS) {
      hasOverflowRow = true;
      continue;
    }
    if (addr.c >= MAX_SPREADSHEET_COLS) {
      hasOverflowCol = true;
      continue;
    }
    if (addr.r > maxRow) maxRow = addr.r;
    if (addr.c > maxCol) maxCol = addr.c;
  }
  if (maxRow < 0 && maxCol < 0 && !hasOverflowRow && !hasOverflowCol) return null;
  return { maxRow, maxCol, hasOverflowRow, hasOverflowCol };
}

function worksheetToSafeMatrix(XLSX: typeof import('xlsx'), sheet: import('xlsx').WorkSheet): unknown[][] {
  const bounds = computeCompactSheetBounds(XLSX.utils.decode_cell, sheet as Record<string, unknown>);
  if (!bounds) return [];
  if (bounds.hasOverflowRow || bounds.hasOverflowCol) {
    throw new Error(
      ui`工作表数据超出最大解析范围（${MAX_SPREADSHEET_ROWS} 行 × ${MAX_SPREADSHEET_COLS} 列），请清理多余行列后重试`,
    );
  }
  if (bounds.maxRow < 0 || bounds.maxCol < 0) return [];
  const rowCount = bounds.maxRow + 1;
  const colCount = bounds.maxCol + 1;
  if (rowCount * colCount > MAX_SPREADSHEET_CELLS) {
    throw new Error(ui`工作表单元格数量超出解析上限，请拆分文件或清理空白行列后重试`);
  }
  const range = { s: { r: 0, c: 0 }, e: { r: bounds.maxRow, c: bounds.maxCol } };
  sheet['!ref'] = XLSX.utils.encode_range(range);
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '', range });
}

function worksheetPreviewForScoring(
  XLSX: typeof import('xlsx'),
  sheet: import('xlsx').WorkSheet | undefined,
): { preview: unknown[][]; fullMatrix?: unknown[][] } {
  if (!sheet) return { preview: [], fullMatrix: [] };
  const bounds = computeCompactSheetBounds(XLSX.utils.decode_cell, sheet as Record<string, unknown>);
  if (!bounds) return { preview: [], fullMatrix: [] };
  if (
    !bounds.hasOverflowRow &&
    !bounds.hasOverflowCol &&
    bounds.maxRow >= 0 &&
    bounds.maxCol >= 0 &&
    bounds.maxRow < SHEET_SCORE_PREVIEW_ROWS &&
    (bounds.maxRow + 1) * (bounds.maxCol + 1) <= MAX_SPREADSHEET_CELLS
  ) {
    const range = { s: { r: 0, c: 0 }, e: { r: bounds.maxRow, c: bounds.maxCol } };
    sheet['!ref'] = XLSX.utils.encode_range(range);
    const fullMatrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '', range });
    return { preview: fullMatrix, fullMatrix };
  }
  // 大表或含超界单元格的辅助表：仅采样前若干非空行供表头打分，不对无关工作表做冗余全量展开
  const rowMap = new Map<number, Map<number, unknown>>();
  let maxPreviewRow = -1;
  let previewMaxCol = 0;
  for (const key of Object.keys(sheet)) {
    if (key.charCodeAt(0) === 33) continue;
    if (!CELL_REF_RE.test(key)) continue;
    const cellObj = sheet[key] as { t?: string; v?: unknown } | undefined;
    if (!isNonEmptyWorksheetCell(cellObj)) continue;
    const addr = XLSX.utils.decode_cell(key);
    if (addr.r < 0 || addr.c < 0 || addr.r >= MAX_SPREADSHEET_ROWS || addr.c >= MAX_SPREADSHEET_COLS) continue;
    let cols = rowMap.get(addr.r);
    if (!cols) {
      if (rowMap.size >= SHEET_SCORE_PREVIEW_ROWS) {
        if (addr.r >= maxPreviewRow) continue;
        rowMap.delete(maxPreviewRow);
        maxPreviewRow = -1;
        for (const existingRow of rowMap.keys()) {
          if (existingRow > maxPreviewRow) maxPreviewRow = existingRow;
        }
      }
      cols = new Map<number, unknown>();
      rowMap.set(addr.r, cols);
      if (addr.r > maxPreviewRow) maxPreviewRow = addr.r;
    }
    cols.set(addr.c, cellObj!.v);
    if (addr.c > previewMaxCol) previewMaxCol = addr.c;
  }
  const sortedRows = [...rowMap.keys()].sort((a, b) => a - b);
  const preview = sortedRows.map(r => {
    const cols = rowMap.get(r)!;
    const arr = new Array<unknown>(previewMaxCol + 1).fill('');
    for (const [c, v] of cols.entries()) arr[c] = v;
    return arr;
  });
  return { preview };
}

/** 读取 `.xlsx` / `.xls` / `.csv` 全部工作表，按必需表头评分自动选择最佳工作表并支持按需切表。 */
export async function parseSpreadsheetWorkbook(
  input: ArrayBuffer | Uint8Array | string,
  fileName = '',
  options: ParseSpreadsheetWorkbookOptions = {},
): Promise<SpreadsheetWorkbookResult> {
  if (typeof input === 'string') {
    assertSpreadsheetTextWithinLimit(input);
    return makeSingleSheetWorkbookResult(parseCsvText(input), 'CSV');
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!bytes.byteLength) {
    throw new Error(uiText('上传的文件为空'));
  }
  assertSpreadsheetBytesWithinLimit(bytes.byteLength);
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.csv')) {
    return makeSingleSheetWorkbookResult(parseCsvText(decodeCsvBytes(bytes)), 'CSV');
  }
  const XLSX = await loadXlsx();
  let workbook: import('xlsx').WorkBook;
  try {
    workbook = XLSX.read(bytes, {
      type: 'array',
      cellDates: false,
      raw: true,
      cellHTML: false,
      cellFormula: false,
    });
  } catch {
    throw new Error(uiText('无法解析表格文件，请确认文件为有效的 .xlsx、.xls 或 .csv 格式'));
  }
  const sheetNames = workbook.SheetNames ?? [];
  if (!sheetNames.length) {
    throw new Error(uiText('表格中未找到工作表'));
  }
  const sheetNameSet = new Set(sheetNames);
  const sheetCache = new Map<string, unknown[][]>();
  const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);
  const getOwnSheet = (name: string) => (workbook.Sheets && hasOwn(workbook.Sheets, name) ? workbook.Sheets[name] : undefined);
  const materializeSheet = (name: string): unknown[][] => {
    const cached = sheetCache.get(name);
    if (cached) return cached;
    const sheet = getOwnSheet(name);
    const matrix = sheet ? worksheetToSafeMatrix(XLSX, sheet) : [];
    sheetCache.set(name, matrix);
    return matrix;
  };
  const sheets: Record<string, unknown[][]> = Object.create(null);
  for (const name of sheetNames) {
    Object.defineProperty(sheets, name, {
      enumerable: true,
      configurable: true,
      get: () => materializeSheet(name),
    });
  }
  const scorer = options.scoreSheet ?? scoreOrderImportSheet;
  let activeSheet = sheetNames[0];
  if (options.sheetName && sheetNameSet.has(options.sheetName)) {
    activeSheet = options.sheetName;
  } else if (sheetNames.length > 1) {
    let bestScore = -Infinity;
    for (const name of sheetNames) {
      const { preview, fullMatrix } = worksheetPreviewForScoring(XLSX, getOwnSheet(name));
      if (fullMatrix) sheetCache.set(name, fullMatrix);
      const score = scorer(preview, name);
      if (score > bestScore) {
        bestScore = score;
        activeSheet = name;
      }
    }
  }
  const matrix = materializeSheet(activeSheet);
  return {
    sheetNames: [...sheetNames],
    activeSheet,
    matrix,
    sheets,
    selectSheet: (name: string) => {
      if (!sheetNameSet.has(name)) {
        throw new Error(ui`未找到工作表「${name}」`);
      }
      return materializeSheet(name);
    },
  };
}

/** 读取 `.xlsx` / `.xls` / `.csv` 为二维原始单元格矩阵（CSV 零依赖解析，Excel 按需动态加载 `xlsx`）。 */
export async function parseSpreadsheetMatrix(input: ArrayBuffer | Uint8Array | string, fileName = ''): Promise<unknown[][]> {
  if (typeof input === 'string') {
    assertSpreadsheetTextWithinLimit(input);
    return parseCsvText(input);
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!bytes.byteLength) {
    throw new Error(uiText('上传的文件为空'));
  }
  assertSpreadsheetBytesWithinLimit(bytes.byteLength);
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.csv')) {
    return parseCsvText(decodeCsvBytes(bytes));
  }
  const XLSX = await loadXlsx();
  let workbook: import('xlsx').WorkBook;
  try {
    workbook = XLSX.read(bytes, {
      type: 'array',
      cellDates: false,
      raw: true,
      cellHTML: false,
      cellFormula: false,
    });
  } catch {
    throw new Error(uiText('无法解析表格文件，请确认文件为有效的 .xlsx、.xls 或 .csv 格式'));
  }
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error(uiText('表格中未找到工作表'));
  }
  const sheet = workbook.Sheets[firstSheetName];
  return sheet ? worksheetToSafeMatrix(XLSX, sheet) : [];
}

function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = reader.result;
      if (res instanceof ArrayBuffer || Object.prototype.toString.call(res) === '[object ArrayBuffer]') {
        resolve(res as ArrayBuffer);
      } else {
        reject(new Error(uiText('文件读取失败')));
      }
    };
    reader.onerror = () => reject(new Error(uiText('文件读取失败')));
    reader.readAsArrayBuffer(file);
  });
}

/** 在浏览器 / jsdom 环境中读取 File：先校验 16 MB 上限，CSV 统一按 ArrayBuffer 读取并走 decodeCsvBytes，Excel 返回 ArrayBuffer。 */
export async function readBrowserSpreadsheetFile(file: File): Promise<ArrayBuffer | string> {
  assertSpreadsheetBytesWithinLimit(file.size);
  const isCsv = file.name.trim().toLowerCase().endsWith('.csv') || file.type === 'text/csv';
  if (isCsv) {
    if (typeof file.arrayBuffer === 'function' || typeof FileReader !== 'undefined') {
      const buffer = await readFileAsArrayBuffer(file);
      assertSpreadsheetBytesWithinLimit(buffer.byteLength);
      return decodeCsvBytes(new Uint8Array(buffer));
    }
    if (typeof file.text === 'function') {
      const text = await file.text();
      assertSpreadsheetTextWithinLimit(text);
      return text;
    }
  }
  const buffer = await readFileAsArrayBuffer(file);
  assertSpreadsheetBytesWithinLimit(buffer.byteLength);
  return buffer;
}

function normalizeSpreadsheetNumeric(raw: number): number {
  if (raw === 0) return 0;
  if (Number.isInteger(raw)) return raw;
  const p15 = Number(raw.toPrecision(15));
  if (Math.abs(p15 - raw) <= 4 * Number.EPSILON * Math.max(1, Math.abs(raw))) return p15;
  return raw;
}

function cellText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw.replace(/^\uFEFF/, '').trim();
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(normalizeSpreadsheetNumeric(raw)) : '';
  if (typeof raw === 'boolean') return raw ? 'true' : 'false';
  return String(raw).trim();
}

/** 将 Excel 1900 序列号纯算法转为 YYYY-MM-DD（无 `xlsx` 静态依赖）。 */
function excelSerialToIsoDate(serial: number): string {
  const wholeDays = Math.floor(serial);
  if (wholeDays === 60) return '1900-02-29';
  const epochMs = wholeDays < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  const dt = new Date(epochMs + wholeDays * 86400000);
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + 1;
  const d = dt.getUTCDate();
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 将全角数字、字母、常见数值/日期分隔符与全角空白归一为半角。 */
function normalizeSpreadsheetFullWidth(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/[\u00A0\u202F\u3000]/g, ' ')
    .replace(/[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\uFF0C/g, ',')
    .replace(/\uFF0E/g, '.')
    .replace(/\uFF0B/g, '+')
    .replace(/[\uFF0D\u2212]/g, '-')
    .replace(/\uFF0F/g, '/')
    .replace(/\uFF1A/g, ':')
    .replace(/\uFF04/g, '$')
    .replace(/\uFFE1/g, '£');
}

/** 确定性解析日期单元格（支持 Excel 序列号、全角字符归一、ERP 时间戳尾缀、YYYY-MM-DD/YYYY/MM/DD/YYYY.MM.DD/YYYY年M月D日/YYYYMMDD）。 */
export function parseSpreadsheetDate(raw: unknown, label: string): { value: string; error?: string } {
  if (raw === null || raw === undefined || raw === '') return { value: '' };
  const field = uiText(label);
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 19000101 && raw <= 29991231) {
      const s = String(raw);
      const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
      return isCalendarDay(iso) ? { value: iso } : { value: s, error: ui`${field}「${s}」不是有效的日历日期` };
    }
    if (!Number.isFinite(raw) || raw < 1 || raw > 2958465) {
      return { value: String(raw), error: ui`${field}日期数值无效` };
    }
    const iso = excelSerialToIsoDate(raw);
    if (!isCalendarDay(iso)) return { value: iso, error: ui`${field}不是有效的日历日期` };
    return { value: iso };
  }
  if (raw instanceof Date) {
    if (!Number.isFinite(raw.getTime())) return { value: '', error: ui`${field}日期无效` };
    // 本地日历分量：确保 TZ=Asia/Shanghai 下 new Date(2026, 9, 15) 保持 '2026-10-15'；Excel 序列号走 UTC excelSerialToIsoDate。
    const iso = `${raw.getFullYear()}-${String(raw.getMonth() + 1).padStart(2, '0')}-${String(raw.getDate()).padStart(2, '0')}`;
    return isCalendarDay(iso) ? { value: iso } : { value: iso, error: ui`${field}不是有效的日历日期` };
  }
  const rawStr = typeof raw === 'string' ? raw : String(raw);
  const displayText = cellText(raw).replace(/^'/, '');
  if (!displayText) return { value: '' };
  if (/[\t\r\n]/.test(rawStr)) {
    return { value: displayText, error: ui`${field}格式无效（请使用 YYYY-MM-DD）` };
  }
  const normalized = normalizeSpreadsheetFullWidth(rawStr).trim().replace(/^'/, '').trim();
  const match = DATE_WITH_OPT_TIME_RE.exec(normalized) ?? COMPACT_DATE_WITH_OPT_TIME_RE.exec(normalized);
  if (!match) {
    return { value: displayText, error: ui`${field}格式无效（请使用 YYYY-MM-DD）` };
  }
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) {
      return { value: displayText, error: ui`${field}格式无效（请使用 YYYY-MM-DD）` };
    }
  }
  const iso = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  if (!isCalendarDay(iso)) {
    return { value: displayText, error: ui`${field}「${displayText}」不是有效的日历日期` };
  }
  return { value: iso };
}

/** 确定性解析数字单元格（支持全角归一、千分位逗号、单侧货币标识剥离与 Excel 浮点精度归一，拒绝双货币与多格文本）。 */
export function parseSpreadsheetNumber(raw: unknown, label: string): { value: number | null; error?: string } {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  const field = uiText(label);
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { value: null, error: ui`${field}须为有效数字` };
    return { value: normalizeSpreadsheetNumeric(raw) };
  }
  const rawStr = typeof raw === 'string' ? raw : String(raw);
  const text = cellText(raw).replace(/^'/, '');
  if (!text) return { value: null };
  if (/[\t\r\n]/.test(rawStr)) {
    return { value: null, error: ui`${field}「${text}」须为有效数字` };
  }

  let work = normalizeSpreadsheetFullWidth(rawStr).trim().replace(/^'/, '').trim();
  if (!work) return { value: null };

  let sign = '';
  const preSign = /^([+-])\s*/.exec(work);
  if (preSign) {
    sign = preSign[1];
    work = work.slice(preSign[0].length);
  }

  const leadMatch = LEADING_CURRENCY_TOKEN_RE.exec(work);
  const trailMatch = TRAILING_CURRENCY_TOKEN_RE.exec(work);
  if (leadMatch && trailMatch) {
    if (leadMatch[0].length >= work.length) {
      return { value: null, error: ui`${field}「${text}」须为有效数字` };
    }
    return { value: null, error: ui`${field}「${text}」包含冲突货币标识` };
  }
  if (leadMatch) {
    work = work.slice(leadMatch[0].length);
    if (!sign) {
      const postSign = /^([+-])\s*/.exec(work);
      if (postSign) {
        sign = postSign[1];
        work = work.slice(postSign[0].length);
      }
    }
  } else if (trailMatch) {
    work = work.slice(0, work.length - trailMatch[0].length);
  }

  if (work.includes(',') && !/^\d{1,3}(?:,\d{3})*(?:\.\d+)?$/.test(work)) {
    return { value: null, error: ui`${field}「${text}」数字格式无效` };
  }
  const compact = work.replace(/,/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(compact)) {
    return { value: null, error: ui`${field}「${text}」须为有效数字` };
  }
  const num = Number(`${sign}${compact}`);
  if (!Number.isFinite(num)) return { value: null, error: ui`${field}须为有效数字` };
  return { value: num };
}

function parseDomain(raw: string): { value: 'garment' | 'fabric' | null; error?: string } {
  const s = normalizeLookupText(raw);
  if (!s) return { value: null };
  if (['面料', '面料订单', 'fabric', 'fabrics'].includes(s)) return { value: 'fabric' };
  if (['成衣', '成衣订单', '服装', '服装订单', 'garment', 'garments', 'apparel'].includes(s)) return { value: 'garment' };
  return { value: null, error: ui`业务板块「${raw}」无效（请填 面料 或 成衣）` };
}

function parseTradeScope(raw: string): { value: 'export' | 'domestic' | null; error?: string } {
  const s = normalizeLookupText(raw).replace(/[()（）]/g, '');
  if (!s) return { value: null };
  if (['外贸出口', '外贸', '出口', 'export'].includes(s)) return { value: 'export' };
  if (['国内贸易', '国内贸易内销', '内销', '国内', 'domestic'].includes(s)) return { value: 'domestic' };
  return { value: null, error: ui`贸易类型「${raw}」无效（请填 外贸出口 或 国内贸易）` };
}

function matchCustomer(
  raw: string,
  state: Pick<MistState, 'customers' | 'market'>,
): { customer: MistCustomer | null; error?: string; missing?: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { customer: null, error: uiText('缺少客户名/编号') };
  const lower = trimmed.toLowerCase();
  const norm = normalizeLookupText(trimmed);
  const all = state.customers ?? [];
  const activeSet = new Set(activeCustomers(state as MistState).map(c => c.id));

  const pick = (candidates: MistCustomer[]) => {
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1) {
      const activeOnly = candidates.filter(c => activeSet.has(c.id));
      if (activeOnly.length === 1) return activeOnly[0];
      return 'AMBIGUOUS' as const;
    }
    return null;
  };

  const matched =
    pick(all.filter(c => (c.code || '').trim().toLowerCase() === lower)) ??
    pick(all.filter(c => (c.name || '').trim().toLowerCase() === lower)) ??
    pick(all.filter(c => normalizeLookupText(c.code || '') === norm || normalizeLookupText(c.name || '') === norm));

  if (matched === 'AMBIGUOUS') {
    return { customer: null, error: ui`客户「${trimmed}」匹配到多个客户，请填写准确客户编号` };
  }
  if (!matched) {
    return { customer: null, error: ui`未找到客户「${trimmed}」`, missing: true };
  }
  if (!activeSet.has(matched.id)) {
    return { customer: null, error: ui`客户「${matched.name}」已停用归档，不能新建订单` };
  }
  const hold = relationHoldReason(state as MistState, { customerId: matched.id });
  if (hold) {
    return { customer: null, error: uiText(hold) };
  }
  return { customer: matched };
}

function matchOwner(
  raw: string,
  members: readonly MistMemberOption[],
  defaultOwnerId: string,
): { ownerId: string; ownerName: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    const def = members.find(m => m.id === defaultOwnerId);
    if (!def) return { ownerId: '', ownerName: '', error: uiText('未指定负责人且当前登录人不在公司成员名册中') };
    return { ownerId: def.id, ownerName: def.name };
  }
  const lower = trimmed.toLowerCase();
  const norm = normalizeLookupText(trimmed);
  const byId = members.filter(m => m.id.trim().toLowerCase() === lower);
  if (byId.length === 1) return { ownerId: byId[0].id, ownerName: byId[0].name };

  const byExact = members.filter(m => m.name.trim().toLowerCase() === lower);
  if (byExact.length === 1) return { ownerId: byExact[0].id, ownerName: byExact[0].name };
  if (byExact.length > 1) return { ownerId: '', ownerName: trimmed, error: ui`负责人「${trimmed}」存在重名，请填写账号 ID` };

  const byNorm = members.filter(m => normalizeLookupText(m.name) === norm);
  if (byNorm.length === 1) return { ownerId: byNorm[0].id, ownerName: byNorm[0].name };
  if (byNorm.length > 1) return { ownerId: '', ownerName: trimmed, error: ui`负责人「${trimmed}」存在重名，请填写账号 ID` };

  return { ownerId: '', ownerName: trimmed, error: ui`未找到负责人「${trimmed}」` };
}

function applyCustomerContractDefaults(
  base: OrderGovernanceInput,
  customer: Pick<MistCustomer, 'terms' | 'incoterm'> | null,
  tradeScope: 'export' | 'domestic',
): OrderGovernanceInput {
  if (!customer) return base;
  const parts = customer.incoterm ? splitIncoterm(customer.incoterm) : null;
  return {
    ...base,
    ...(!base.paymentNote.trim() && customer.terms ? paymentTermPatch(customer.terms) : {}),
    ...(tradeScope !== 'domestic' && !base.incoterm.trim() && parts
      ? {
          incoterm: parts.code || customer.incoterm.trim(),
          ...(parts.code && parts.place.trim() && !base.deliveryPlace.trim() ? { deliveryPlace: parts.place.trim() } : {}),
        }
      : {}),
  };
}

function activeOrderPoLookup(orders: readonly MistOrder[]) {
  const byCustomerPo = new Map<string, DuplicatePoOrderRef[]>();
  const byAnyPo = new Map<string, DuplicatePoOrderRef[]>();
  for (const order of orders) {
    const gov = (order as MistOrder & { governance?: OrderGovernanceFields }).governance;
    if (['void', 'cancelled'].includes(gov?.status || '')) continue;
    const po = (gov?.contract?.poNumber || '').trim().toLowerCase();
    if (!po) continue;
    const ref: DuplicatePoOrderRef = {
      id: order.id,
      code: order.code,
      type: order.type,
      status: gov?.status || 'draft',
    };
    const custKey = `${order.customerId}::${po}`;
    byCustomerPo.set(custKey, [...(byCustomerPo.get(custKey) ?? []), ref]);
    byAnyPo.set(po, [...(byAnyPo.get(po) ?? []), ref]);
  }
  return { byCustomerPo, byAnyPo };
}

function mapColumns(headerRow: unknown[]): {
  map: Partial<Record<OrderColumnKey, number>>;
  priceHeaderCurrency: string;
  error?: string;
} {
  const map: Partial<Record<OrderColumnKey, number>> = {};
  let priceHeaderCurrency = '';
  const normalizedHeaders = headerRow.map(normalizeHeaderKey);
  const aliasIndex = new Map<string, OrderColumnKey>();
  for (const [key, aliases] of Object.entries(ORDER_COLUMN_ALIASES) as Array<[OrderColumnKey, readonly string[]]>) {
    for (const alias of aliases) {
      aliasIndex.set(normalizeHeaderKey(alias), key);
    }
  }
  for (let i = 0; i < normalizedHeaders.length; i++) {
    const h = normalizedHeaders[i];
    if (!h) continue;
    let key = aliasIndex.get(h);
    const priceCurrMatch = PRICE_CURRENCY_HEADER_RE.exec(h);
    if (!key && priceCurrMatch) {
      key = 'price';
    }
    if (!key) continue;
    if (map[key] !== undefined) {
      return { map, priceHeaderCurrency, error: ui`表头包含重复列「${cellText(headerRow[i])}」` };
    }
    map[key] = i;
    if (key === 'price' && priceCurrMatch) {
      const code = priceCurrMatch[1].toUpperCase();
      priceHeaderCurrency = code === 'RMB' ? 'CNY' : code;
    }
  }
  const missing: string[] = [];
  if (map.customer === undefined) missing.push(uiText('客户名/编号'));
  if (map.name === undefined) missing.push(uiText('品名'));
  if (map.style === undefined) missing.push(uiText('款号/品号'));
  if (map.qty === undefined) missing.push(uiText('数量'));
  if (map.price === undefined) missing.push(uiText('单价'));
  if (missing.length) {
    return { map, priceHeaderCurrency, error: ui`缺少必需列：${missing.join(listSep())}。请先下载标准模板核对表头` };
  }
  return { map, priceHeaderCurrency };
}

function isOrderSummaryRow(cells: unknown[], map: Partial<Record<OrderColumnKey, number>>): boolean {
  let firstIdx = -1;
  let firstText = '';
  for (let i = 0; i < cells.length; i++) {
    const t = cellText(cells[i]);
    if (t) {
      firstIdx = i;
      firstText = t;
      break;
    }
  }
  if (firstIdx < 0 || !isSpreadsheetSummaryLabel(firstText)) return false;
  const hasRealDetail = (key: OrderColumnKey) => {
    const idx = map[key];
    return idx !== undefined && idx !== firstIdx && cellText(cells[idx]) !== '';
  };
  return !hasRealDetail('name') && !hasRealDetail('nameEn') && !hasRealDetail('style') && !hasRealDetail('customer');
}

/** 解析并校验订单批量导入表格（确定性分组聚合为草稿订单载荷）。 */
export function parseOrderImportRows(matrix: unknown[][], ctx: OrderImportContext): OrderImportParseResult {
  const empty = (fatalError: string, skippedSummaryRows = 0): OrderImportParseResult => ({
    rows: [],
    groups: [],
    validGroups: [],
    invalidGroups: [],
    skippedSummaryRows,
    fatalError,
  });

  if (!matrix.length) return empty(uiText('表格为空，请先填写至少一条订单明细'));

  const headerIndex = matrix.findIndex(r => r.some(cell => cellText(cell) !== ''));
  if (headerIndex < 0) return empty(uiText('表格为空，请先填写至少一条订单明细'));

  const headerRow = matrix[headerIndex];
  const { map, priceHeaderCurrency, error: headerError } = mapColumns(headerRow);
  if (headerError) return empty(headerError);

  const dataSlice = matrix.slice(headerIndex + 1);
  const nonEmptyEntries: Array<{ rowNumber: number; cells: unknown[] }> = [];
  let skippedSummaryRows = 0;
  for (let i = 0; i < dataSlice.length; i++) {
    const cells = dataSlice[i] ?? [];
    if (!cells.some(cell => cellText(cell) !== '')) continue;
    if (isOrderSummaryRow(cells, map)) {
      skippedSummaryRows++;
      continue;
    }
    nonEmptyEntries.push({ rowNumber: headerIndex + i + 2, cells });
  }
  if (!nonEmptyEntries.length) return empty(uiText('表格中没有数据行，请至少填写一条订单明细'), skippedSummaryRows);
  if (nonEmptyEntries.length > ORDER_IMPORT_MAX_ROWS) {
    return empty(ui`单次最多导入 ${ORDER_IMPORT_MAX_ROWS} 行明细（当前 ${nonEmptyEntries.length} 行），请拆分文件后分批导入`, skippedSummaryRows);
  }

  const getCell = (cells: unknown[], key: OrderColumnKey): unknown => {
    const idx = map[key];
    return idx === undefined ? '' : cells[idx];
  };

  const parsedRows: ParsedOrderRow[] = [];
  const headerDueErrorRows = new Set<number>();
  const customerById = new Map<string, MistCustomer>();
  for (const c of ctx.state.customers ?? []) customerById.set(c.id, c);

  for (const { rowNumber, cells } of nonEmptyEntries) {
    const errors: string[] = [];
    const warnings: string[] = [];

    const customerRaw = cellText(getCell(cells, 'customer'));
    const customerRes = matchCustomer(customerRaw, ctx.state);
    if (customerRes.error) errors.push(customerRes.error);

    const poNumber = cellText(getCell(cells, 'poNumber'));
    if (poNumber.length > 120) errors.push(uiText('PO号最多 120 字'));

    const domainRaw = cellText(getCell(cells, 'domain'));
    const domainRes = parseDomain(domainRaw);
    if (domainRes.error) errors.push(domainRes.error);

    const tradeScopeRaw = cellText(getCell(cells, 'tradeScope'));
    const tradeScopeRes = parseTradeScope(tradeScopeRaw);
    if (tradeScopeRes.error) errors.push(tradeScopeRes.error);

    const season = cellText(getCell(cells, 'season'));
    if (season.length > 60) errors.push(uiText('季节最多 60 字'));

    const currencyRaw = cellText(getCell(cells, 'currency')).toUpperCase();

    const orderDateRes = parseSpreadsheetDate(getCell(cells, 'orderDate'), '下单日期');
    if (orderDateRes.error) errors.push(orderDateRes.error);

    const headerDueRes = parseSpreadsheetDate(getCell(cells, 'headerDue'), '表头交期');
    if (headerDueRes.error) {
      errors.push(headerDueRes.error);
      headerDueErrorRows.add(rowNumber);
    }

    const name = cellText(getCell(cells, 'name'));
    if (!name) errors.push(uiText('缺少品名'));
    else if (name.length > 200) errors.push(uiText('品名最多 200 字'));

    const nameEn = cellText(getCell(cells, 'nameEn'));
    if (nameEn.length > 200) errors.push(uiText('英文品名最多 200 字'));

    const style = cellText(getCell(cells, 'style'));
    if (!style) errors.push(uiText('缺少款号/品号'));
    else if (style.length > 120) errors.push(uiText('款号/品号最多 120 字'));

    const qtyRes = parseSpreadsheetNumber(getCell(cells, 'qty'), '数量');
    if (qtyRes.error) {
      errors.push(qtyRes.error);
    } else if (qtyRes.value === null) {
      errors.push(uiText('缺少数量'));
    } else if (qtyRes.value <= 0) {
      errors.push(uiText('数量必须大于 0'));
    } else if (!/^\d{1,9}(\.\d{1,4})?$/.test(String(qtyRes.value))) {
      errors.push(uiText('数量最多支持四位小数'));
    }

    const unit = cellText(getCell(cells, 'unit'));
    if (unit.length > 20) errors.push(uiText('单位最多 20 字'));

    const priceCellRaw = getCell(cells, 'price');
    const priceRes = parseSpreadsheetNumber(priceCellRaw, '单价');
    if (priceRes.error) {
      errors.push(priceRes.error);
    } else if (priceRes.value === null) {
      errors.push(uiText('缺少单价'));
    } else if (priceRes.value < 0) {
      errors.push(uiText('单价不能为负数'));
    } else {
      try {
        mistMoneyMinor(priceRes.value);
      } catch (e) {
        errors.push(e instanceof Error ? uiText(e.message) : uiText('单价最多两位小数'));
      }
    }

    if (qtyRes.value !== null && qtyRes.value > 0 && priceRes.value !== null && priceRes.value >= 0 && errors.length === 0) {
      try {
        lineAmount(qtyRes.value, priceRes.value);
      } catch (e) {
        errors.push(e instanceof Error ? uiText(e.message) : uiText('条目金额超出支持范围'));
      }
    }

    const lineDueRes = parseSpreadsheetDate(getCell(cells, 'lineDue'), '条目交期');
    if (lineDueRes.error) errors.push(lineDueRes.error);

    const color = cellText(getCell(cells, 'color'));
    const rawNote = cellText(getCell(cells, 'note'));
    const colorSegment = color ? `${uiText('颜色')}: ${color}` : '';
    const note = rawNote && colorSegment ? `${rawNote} · ${colorSegment}` : rawNote || colorSegment;
    if (note.length > 300) errors.push(uiText('条目备注/客户行号最多 300 字'));

    const ownerRaw = cellText(getCell(cells, 'owner'));
    const ownerRes = ownerRaw
      ? matchOwner(ownerRaw, ctx.members, ctx.defaultOwnerId)
      : { ownerId: '', ownerName: '' };
    if (ownerRes.error) errors.push(ownerRes.error);

    const customerKey = customerRes.customer
      ? `cid:${customerRes.customer.id}`
      : `raw:${normalizeLookupText(customerRaw) || `row-${rowNumber}`}`;
    const groupKey = poNumber
      ? `${customerKey}::po::${poNumber.toLowerCase()}`
      : `${customerKey}::row::${rowNumber}`;

    parsedRows.push({
      rowNumber,
      customerRaw,
      customerId: customerRes.customer?.id ?? '',
      customerName: customerRes.customer?.name ?? (customerRaw || uiText('未填客户')),
      poNumber,
      domain: domainRes.value,
      domainExplicit: domainRes.value !== null,
      tradeScope: tradeScopeRes.value,
      tradeScopeExplicit: tradeScopeRes.value !== null,
      season,
      currencyRaw,
      orderDate: orderDateRes.error ? '' : orderDateRes.value,
      headerDue: headerDueRes.error ? '' : headerDueRes.value,
      name,
      nameEn,
      style,
      qty: qtyRes.value,
      unit,
      price: priceRes.value,
      lineDue: lineDueRes.error ? '' : lineDueRes.value,
      color,
      note,
      ownerRaw,
      ownerId: ownerRes.ownerId,
      ownerName: ownerRes.ownerName,
      groupKey,
      missingCustomer: !!customerRes.missing,
      errors,
      warnings,
    });
  }

  // 按 groupKey 顺序分组
  const groupOrder: string[] = [];
  const grouped = new Map<string, ParsedOrderRow[]>();
  for (const row of parsedRows) {
    if (!grouped.has(row.groupKey)) {
      groupOrder.push(row.groupKey);
      grouped.set(row.groupKey, []);
    }
    grouped.get(row.groupKey)!.push(row);
  }

  const poLookup = activeOrderPoLookup(ctx.state.orders ?? []);
  const groups: ParsedOrderGroup[] = [];

  for (const groupKey of groupOrder) {
    const rows = grouped.get(groupKey)!;
    const first = rows[0];
    const groupErrors: string[] = [];
    const groupWarnings: string[] = [];
    const pushGroupLevelError = (msg: string) => {
      if (!first.errors.includes(msg)) first.errors.push(msg);
      if (!groupErrors.includes(msg)) groupErrors.push(msg);
    };

    if (rows.length > ORDER_IMPORT_MAX_LINES_PER_ORDER) {
      groupErrors.push(ui`单笔订单最多 ${ORDER_IMPORT_MAX_LINES_PER_ORDER} 个条目（当前 ${rows.length} 个）`);
    }

    // 统一归并同 PO 组内的表头字段（首个非空值生效；后续显式填写不同值则报错）
    const pickConsistent = <T extends string>(
      label: string,
      extractor: (r: ParsedOrderRow) => T | '',
      format: (value: T) => string = v => v,
    ): T | '' => {
      let chosen: T | '' = '';
      const fieldLabel = uiText(label);
      for (const r of rows) {
        const val = extractor(r);
        if (!val) continue;
        if (!chosen) {
          chosen = val;
        } else if (chosen !== val) {
          const msg = ui`第 ${r.rowNumber} 行${fieldLabel}「${format(val)}」与同 PO 首行「${format(chosen)}」不一致`;
          if (!r.errors.includes(msg)) r.errors.push(msg);
          if (!groupErrors.includes(msg)) groupErrors.push(msg);
        }
      }
      return chosen;
    };

    const resolvedDomain =
      (pickConsistent(
        '业务板块',
        r => (r.domainExplicit ? r.domain! : ''),
        v => uiText(v === 'fabric' ? '面料' : '成衣'),
      ) as 'garment' | 'fabric' | '') ||
      ctx.defaultType ||
      'garment';
    const resolvedTradeScope =
      (pickConsistent(
        '贸易类型',
        r => (r.tradeScopeExplicit ? r.tradeScope! : ''),
        v => uiText(v === 'domestic' ? '国内贸易' : '外贸出口'),
      ) as 'export' | 'domestic' | '') ||
      'export';
    const resolvedSeason = pickConsistent('季节', r => r.season);
    if (!resolvedSeason) {
      pushGroupLevelError(uiText('缺少季节'));
    }

    const resolvedOrderDate = pickConsistent('下单日期', r => r.orderDate);
    let resolvedDue = pickConsistent('表头交期', r => r.headerDue);
    const hasHeaderDueError = rows.some(r => headerDueErrorRows.has(r.rowNumber));
    if (!resolvedDue) {
      const earliestLineDue = rows
        .map(r => r.lineDue)
        .filter(Boolean)
        .sort()[0];
      if (earliestLineDue) {
        resolvedDue = earliestLineDue;
      } else if (!hasHeaderDueError) {
        pushGroupLevelError(uiText('缺少表头交期（且未填条目交期）'));
      }
    }

    const explicitOwnerId = pickConsistent(
      '负责人',
      r => r.ownerId,
      id => ctx.members.find(m => m.id === id)?.name || id,
    );
    let resolvedOwnerId = explicitOwnerId;
    let resolvedOwnerName = rows.find(r => r.ownerId === explicitOwnerId)?.ownerName || '';
    if (!resolvedOwnerId) {
      const def = matchOwner('', ctx.members, ctx.defaultOwnerId);
      if (def.error) {
        pushGroupLevelError(def.error);
      } else {
        resolvedOwnerId = def.ownerId;
        resolvedOwnerName = def.ownerName;
      }
    }

    const customer = first.customerId ? customerById.get(first.customerId) ?? null : null;

    // 币种规则：内销自动 CNY；外贸取填写币种或客户默认币种或 USD
    let resolvedCurrency = '';
    if (resolvedTradeScope === 'domestic') {
      resolvedCurrency = 'CNY';
      const nonCny = rows.find(r => r.currencyRaw && r.currencyRaw !== 'CNY');
      if (nonCny) {
        const warn = ui`国内贸易币种已自动调整为 CNY（原值 ${nonCny.currencyRaw}）`;
        nonCny.warnings.push(warn);
        groupWarnings.push(warn);
      }
    } else {
      const explicitCurrency = pickConsistent('币种', r => r.currencyRaw);
      resolvedCurrency = explicitCurrency || priceHeaderCurrency || (customer?.currency || 'USD').toUpperCase();
      if (!/^[A-Z]{3}$/.test(resolvedCurrency)) {
        pushGroupLevelError(ui`币种「${resolvedCurrency}」无效（须为三位代码如 USD / EUR / CNY）`);
      }
    }

    if (!first.poNumber) {
      groupWarnings.push(uiText('未填 PO 号，已按单行建单；提交主单审批前需补填 PO/合同号'));
    }

    // 重复 PO 提醒（不阻断建单，明确提示并保留直达订单索引）
    let duplicatePoOrderCodes: string[] = [];
    let duplicatePoOrders: DuplicatePoOrderRef[] = [];
    if (first.poNumber) {
      const poLower = first.poNumber.toLowerCase();
      const sameCust = first.customerId ? poLookup.byCustomerPo.get(`${first.customerId}::${poLower}`) : undefined;
      const anyCust = poLookup.byAnyPo.get(poLower);
      if (sameCust?.length) {
        duplicatePoOrders = sameCust;
        duplicatePoOrderCodes = sameCust.map(o => o.code);
        groupWarnings.push(ui`重复 PO 提醒：该客户已有相同 PO「${first.poNumber}」（${duplicatePoOrderCodes.join(listSep())}）`);
      } else if (anyCust?.length) {
        duplicatePoOrders = anyCust;
        duplicatePoOrderCodes = anyCust.map(o => o.code);
        groupWarnings.push(ui`重复 PO 提醒：系统已有相同 PO「${first.poNumber}」（${duplicatePoOrderCodes.join(listSep())}）`);
      }
    }

    // 汇总行错误（跳过已在单据头级报告的重复项）
    for (const r of rows) {
      for (const err of r.errors) {
        if (groupErrors.includes(err)) continue;
        const tagged = ui`第 ${r.rowNumber} 行：${err}`;
        if (!groupErrors.includes(tagged)) groupErrors.push(tagged);
      }
    }

    // 数量汇总 & 总金额（按服务端定点分逻辑）
    const defaultUnit = resolvedDomain === 'fabric' ? '米' : '件';
    const unitTotals = new Map<string, number>();
    let totalCents = 0;
    let amountValid = true;
    for (const r of rows) {
      const lineUnit = r.unit || defaultUnit;
      if (r.qty !== null && r.qty > 0) {
        addToMapRounded(unitTotals, lineUnit, r.qty, 4);
      }
      if (r.qty !== null && r.qty > 0 && r.price !== null && r.price >= 0) {
        try {
          const amt = lineAmount(r.qty, r.price);
          totalCents += mistMoneyMinor(amt);
        } catch {
          amountValid = false;
        }
      } else {
        amountValid = false;
      }
    }
    if (amountValid && !Number.isSafeInteger(totalCents)) {
      amountValid = false;
      groupErrors.push(uiText('订单总金额超出支持范围'));
    }
    const totalAmount = amountValid ? totalCents / 100 : null;
    const totalQtySummary =
      [...unitTotals].map(([u, q]) => `${q.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${uiText(u)}`).join(' · ') || '—';

    const valid = groupErrors.length === 0 && !!customer && !!resolvedOwnerId && !!resolvedDue && !!resolvedSeason;
    let payload: MistOrderInput | null = null;
    if (valid && customer) {
      const baseGovernance = createOrderGovernance(
        { id: () => '', now: '', actorName: '' },
        { kind: 'external', poNumber: first.poNumber },
      ).contract;
      const governance = applyCustomerContractDefaults(baseGovernance, customer, resolvedTradeScope);
      payload = {
        type: resolvedDomain,
        ...(resolvedTradeScope === 'domestic' ? { tradeScope: 'domestic' as const } : {}),
        customerId: customer.id,
        season: resolvedSeason,
        currency: resolvedCurrency,
        due: resolvedDue,
        ...(resolvedOrderDate ? { orderDate: resolvedOrderDate } : {}),
        ownerId: resolvedOwnerId,
        governance,
        lines: rows.map(r => ({
          name: r.name,
          style: r.style,
          img: resolvedDomain === 'fabric' ? ('fabric' as const) : ('coat' as const),
          qty: r.qty!,
          unit: r.unit || defaultUnit,
          price: r.price!,
          ...(resolvedTradeScope !== 'domestic' && r.nameEn ? { nameEn: r.nameEn } : {}),
          ...(r.lineDue ? { due: r.lineDue } : {}),
          ...(r.note ? { note: r.note } : {}),
        })),
      };
    }

    groups.push({
      groupKey,
      rowNumbers: rows.map(r => r.rowNumber),
      customerId: first.customerId,
      customerName: first.customerName,
      hasMissingCustomer: rows.some(r => r.missingCustomer),
      poNumber: first.poNumber,
      type: resolvedDomain,
      tradeScope: resolvedTradeScope,
      season: resolvedSeason,
      currency: resolvedCurrency,
      ...(resolvedOrderDate ? { orderDate: resolvedOrderDate } : {}),
      due: resolvedDue,
      ownerId: resolvedOwnerId,
      ownerName: resolvedOwnerName,
      lineCount: rows.length,
      totalQtySummary,
      totalAmount,
      duplicatePoOrderCodes,
      duplicatePoOrders,
      errors: groupErrors,
      warnings: groupWarnings,
      valid,
      payload,
    });
  }

  return {
    rows: parsedRows,
    groups,
    validGroups: groups.filter(g => g.valid),
    invalidGroups: groups.filter(g => !g.valid),
    skippedSummaryRows,
    fatalError: '',
  };
}

/** 生成标准订单批量导入 `.xlsx` 模板（按需动态加载 `xlsx`，仅含合成占位示例，零真实商业数据）。 */
export async function buildOrderImportTemplateWorkbook(options: { defaultType?: 'garment' | 'fabric' } = {}): Promise<Uint8Array> {
  const XLSX = await loadXlsx();
  const defaultDomainLabel = options.defaultType === 'fabric' ? '面料' : '成衣';
  const defaultUnit = options.defaultType === 'fabric' ? '米' : '件';
  const sampleRows: Array<Array<string | number>> = [
    [...ORDER_TEMPLATE_HEADERS],
    [
      '示例客户A',
      'PO-DEMO-001',
      defaultDomainLabel,
      '外贸出口',
      'AW26',
      'USD',
      '2026-10-15',
      '2026-12-20',
      options.defaultType === 'fabric' ? '示例精纺面料 A' : '示例羊毛外套 A',
      options.defaultType === 'fabric' ? 'Sample Worsted Fabric A' : 'Sample Wool Coat A',
      'DEMO-001',
      500,
      defaultUnit,
      18.5,
      '2026-12-15',
      'Line 1',
      '',
    ],
    [
      '示例客户A',
      'PO-DEMO-001',
      defaultDomainLabel,
      '外贸出口',
      'AW26',
      'USD',
      '2026-10-15',
      '2026-12-20',
      options.defaultType === 'fabric' ? '示例混纺面料 B' : '示例羊毛大衣 B',
      options.defaultType === 'fabric' ? 'Sample Blend Fabric B' : 'Sample Wool Overcoat B',
      'DEMO-002',
      300,
      defaultUnit,
      22,
      '2026-12-20',
      'Line 2',
      '',
    ],
    [
      '示例客户A',
      'PO-DEMO-002',
      defaultDomainLabel,
      '国内贸易',
      'AW26',
      '',
      '2026-10-16',
      '2026-12-25',
      options.defaultType === 'fabric' ? '示例内销面料 C' : '示例内销外套 C',
      '',
      'DEMO-003',
      200,
      defaultUnit,
      120,
      '',
      '内销自动按 CNY',
      '',
    ],
  ];

  const guideRows: Array<Array<string>> = [
    ['列名', '是否必填', '填写说明'],
    ['客户名/编号', '必填', '填写本公司已建档的有效客户名称或客户编号'],
    ['PO号', '选填', '相同「客户 + PO号」的多行会自动合并为同一笔草稿订单；留空按单行建单'],
    ['业务板块', '选填', '填写「成衣」或「面料」；留空默认取当前列表板块'],
    ['贸易类型', '选填', '填写「外贸出口」或「国内贸易」；国内贸易自动使用 CNY'],
    ['季节', '必填', '如 SS27 / AW26 / F27'],
    ['币种', '选填', '三位币种代码如 USD / EUR / CNY；留空外贸取客户默认币种，内销自动 CNY'],
    ['下单日期', '选填', 'YYYY-MM-DD 格式'],
    ['表头交期', '必填', 'YYYY-MM-DD 格式；若留空则自动取同 PO 下最早的条目交期'],
    ['品名', '必填', '产品中文名称'],
    ['英文品名', '选填', '外贸出口可选填，最多 200 字；国内贸易自动忽略'],
    ['款号/品号', '必填', '款式编号或面料布号'],
    ['数量', '必填', '大于 0 的数字，最多 4 位小数'],
    ['单位', '选填', '成衣默认「件」，面料默认「米」'],
    ['单价', '必填', '大于等于 0 的数字，最多 2 位小数'],
    ['条目交期', '选填', 'YYYY-MM-DD 格式；留空继承表头交期'],
    ['条目备注/客户行号', '选填', '最多 300 字'],
    ['负责人姓名', '选填', '留空默认取当前登录人；填写时须匹配公司成员名册'],
  ];

  const wb = XLSX.utils.book_new();
  const dataSheet = XLSX.utils.aoa_to_sheet(sampleRows);
  dataSheet['!cols'] = [
    { wch: 16 },
    { wch: 16 },
    { wch: 10 },
    { wch: 12 },
    { wch: 10 },
    { wch: 8 },
    { wch: 12 },
    { wch: 12 },
    { wch: 20 },
    { wch: 24 },
    { wch: 14 },
    { wch: 10 },
    { wch: 8 },
    { wch: 10 },
    { wch: 12 },
    { wch: 18 },
    { wch: 12 },
  ];
  const guideSheet = XLSX.utils.aoa_to_sheet(guideRows);
  guideSheet['!cols'] = [{ wch: 18 }, { wch: 10 }, { wch: 56 }];
  XLSX.utils.book_append_sheet(wb, dataSheet, '订单明细');
  XLSX.utils.book_append_sheet(wb, guideSheet, '填写说明');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Uint8Array(out);
}

/** 触发下载标准订单批量导入模板 `.xlsx`。 */
export async function downloadOrderImportTemplate(options: { defaultType?: 'garment' | 'fabric' } = {}) {
  const bytes = await buildOrderImportTemplateWorkbook(options);
  const blob = new Blob([bytes as unknown as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  downloadGeneratedBlob(blob, '订单批量导入模板.xlsx');
  return blob;
}
