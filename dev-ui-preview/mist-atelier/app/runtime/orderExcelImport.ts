/**
 * 确定性订单 Excel / CSV 批量导入解析、校验、分组与模板生成（纯函数，零 AI 幻觉）。
 * - 按需动态加载 `xlsx` 依赖（仅解析 `.xlsx`/`.xls` 或导出模板时加载）；支持 `.xlsx` / `.xls` / `.csv`。
 * - 按「PO/合同号 + 客户」自动聚合多行条目为草稿订单，并生成可直接提交 `order.create` 的载荷。
 */
import { addToMapRounded } from '../../../../server/src/shared/numericMap';
import { assertSafeZipContainer } from '../../../../components/mist/zipSafety';
import { interfaceLocale, ui, uiText, uiUnit } from '../../../../services/interfaceLanguage';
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
export const MAX_SPREADSHEET_SHEETS = 30;
export const HEADER_SCAN_MAX_ROWS = 30;
const MAX_SPREADSHEET_CELLS = 1_000_000;
const MAX_MERGE_CELLS_PER_RANGE = 500;
const MAX_MERGE_CELLS_TOTAL = 10_000;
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

export type OrderColumnKey =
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

const ORDER_COLUMN_LABELS: Record<OrderColumnKey, string> = {
  customer: '客户名/编号',
  poNumber: 'PO号',
  domain: '业务板块',
  tradeScope: '贸易类型',
  season: '季节',
  currency: '币种',
  orderDate: '下单日期',
  headerDue: '表头交期',
  name: '品名',
  nameEn: '英文品名',
  style: '款号/品号',
  qty: '数量',
  unit: '单位',
  price: '单价',
  lineDue: '条目交期',
  color: '颜色',
  note: '条目备注/客户行号',
  owner: '负责人姓名',
};

const ORDER_COLUMN_ALIASES: Record<OrderColumnKey, readonly string[]> = {
  customer: [
    '客户名/编号', '客户名称', '客户名', '客户编号', '客户代码', '客户', '买方', '买手', '采购商',
    'customername', 'customercode', 'customer', 'buyername', 'buyer', 'clientname', 'client',
    'accountname', 'account', 'billto', 'soldto', 'consignee', 'brand',
  ],
  poNumber: [
    'po号', 'po/合同号', '客户po号', '客户po', '客户合同号', '合同号', 'po#', 'po',
    'ponumber', 'pono', 'ponum', 'purchaseordernumber', 'purchaseorderno', 'purchaseorder',
    'customerpo', 'buyerpo', 'contractnumber', 'contractno', 'ordernumber', 'orderno',
  ],
  domain: ['业务板块', '订单类型', '板块', '类型', 'domain', 'businessunit', 'ordertype', 'producttype', 'division', 'category', 'type'],
  tradeScope: ['贸易类型', '贸易范围', '内外贸', 'tradescope', 'tradetype'],
  season: ['季节', '季节/批次', '季度', '批次', 'season', 'seasoncode', 'collection'],
  currency: ['币种', '结算币种', '货币', '币别', 'currency', 'curr', 'ccy'],
  orderDate: ['下单日期', 'po日期', '客户下单日期', '订单日期', 'orderdate', 'podate', 'issuedate', 'poissuedate'],
  headerDue: [
    '表头交期', '订单交期', '主单交期', '交期', '交货日期', '交货期', '出货日期', '出运日期', '出厂日期', '船期', '最晚出货日', '取消日期',
    'headerdue', 'duedate', 'due', 'deliverydate', 'delivery', 'deldate', 'del',
    'exfactorydate', 'exfactory', 'exftydate', 'exfty', 'xfdate', 'xfd',
    'shipdate', 'shipmentdate', 'shippingdate', 'shipwindow', 'etd', 'handoverdate',
    'requesteddeliverydate', 'reqdeldate', 'canceldate', 'cancellationdate', 'indcdate', 'indc', 'inhousedate', 'ead',
  ],
  name: [
    '品名', '产品名称', '商品名称', '款式名称', '商品描述', '产品描述', '款式描述',
    'itemname', 'productname', 'stylename', 'garmentname', 'name',
    'garmentdescription', 'garmentdesc', 'styledescription', 'styledesc',
    'itemdescription', 'itemdesc', 'productdescription', 'productdesc', 'goodsdescription', 'description', 'desc',
  ],
  nameEn: ['英文品名', '英文描述', 'englishname', 'nameen', 'enname', 'englishdescription', 'descen'],
  style: [
    '款号/品号', '款号', '品号', '货号', '布号', '款式编号', '货品编号',
    'styleno', 'styleno.', 'stylenumber', 'stylecode', 'style#', 'style',
    'sku', 'skuno', 'skucode', 'itemno', 'itemcode', 'articleno', 'articlecode', 'article',
    'refno', 'modelno', 'fabricno', 'fabriccode', 'vendorstyle', 'buyerstyle',
  ],
  qty: [
    '数量', '订货数量', '下单数量', '订单数量', '总数量', '件数',
    'orderquantity', 'orderqty', 'ordqty', 'quantity', 'qty',
    'orderunits', 'totalunits', 'totalqty', 'units', 'pcs', 'pieces',
  ],
  unit: ['单位', '计量单位', 'unit', 'uom', 'unitofmeasure'],
  price: [
    '单价', '销售单价', 'fob单价', '含税单价', '单价usd',
    'unitprice', 'fobunitprice', 'fobprice', 'fobcost', 'unitcost', 'price', 'rate',
    'unitpriceusd', 'unitpriceeur', 'unitpricecny', 'unitpricegbp',
    'fobpriceusd', 'fobpriceeur', 'fobusd', 'cifprice', 'exwprice', 'priceusd', 'costprice', 'fob',
  ],
  lineDue: ['条目交期', '行交期', '分交期', '分批交期', 'linedue', 'itemdue', 'linedeliverydate', 'itemdeliverydate', 'lineetd', 'linexfd'],
  color: ['颜色/色号', '色号/颜色', '颜色', '色号', '花色', 'color', 'colour', 'colorway', 'colorcode', 'shade'],
  note: [
    '条目备注/客户行号', '条目备注', '客户行号', '备注', '说明',
    'linenote', 'note', 'notes', 'remark', 'remarks', 'comment', 'comments', 'memo', 'lineno', 'linenumber', 'customerlineno',
  ],
  owner: ['负责人姓名', '负责人', '业务员', '跟单员', '跟单', 'ownername', 'owner', 'salesrep', 'salesperson', 'sales', 'merchandiser', 'accountmanager'],
};

const PRICE_CURRENCY_HEADER_RE = /^(?:unit|fob|cif|exw|sale|selling|cost)?(?:price|cost|rate)(usd|eur|gbp|cny|rmb|jpy|hkd|cad|aud)$/;
const HEADER_CURRENCY_CODE_RE = /(?:^|[^a-z])(usd|eur|gbp|cny|rmb|jpy|hkd|cad|aud)(?:[^a-z]|$)/i;
const LEADING_CURRENCY_TOKEN_RE = /^(US\$|HK\$|USD|CNY|RMB|EUR|GBP|HKD|JPY|CAD|AUD|[$¥￥€£元])\s*/i;
const TRAILING_CURRENCY_TOKEN_RE = /\s*(US\$|HK\$|USD|CNY|RMB|EUR|GBP|HKD|JPY|CAD|AUD|[$¥￥€£元])$/i;
const DATE_WITH_OPT_TIME_RE =
  /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;
const COMPACT_DATE_WITH_OPT_TIME_RE =
  /^((?:19|2\d)\d{2})(\d{2})(\d{2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;
const EN_DMY_MONTH_DATE_RE =
  /^(\d{1,2})[\s\-/.]+([a-z]{3,9})\.?[\s\-/.,]+(\d{2}|\d{4})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;
const EN_MDY_MONTH_DATE_RE =
  /^([a-z]{3,9})\.?[\s\-/]+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,\s*|[\s\-/]+)(\d{2}|\d{4})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;
const SLASH_END_YEAR_DATE_RE =
  /^(\d{1,2})([/-])(\d{1,2})\2(\d{2}|\d{4})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;
const ENGLISH_MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};
const SUMMARY_LABEL_RE =
  /^(?:合\s*计|小\s*计|总\s*计|总\s*金\s*额|总\s*数\s*量|汇\s*总|合\s*计\s*金\s*额|小\s*计\s*金\s*额|总\s*计\s*金\s*额|total|grand\s+total|sub\s*-?\s*total|sum|summary)(?:\s*(?:amount|qty|quantity|pcs|units?|金额|数量))?(?:\s*\([^)]{1,20}\))?\s*:?$/i;

const ORDER_REQUIRED_COLUMN_KEYS: readonly OrderColumnKey[] = ['customer', 'name', 'style', 'qty', 'price'];
const ORDER_REQUIRED_KEY_SET = new Set<OrderColumnKey>(ORDER_REQUIRED_COLUMN_KEYS);
const ORDER_KV_HEADER_KEYS = new Set<OrderColumnKey>(['customer', 'poNumber', 'season', 'headerDue', 'orderDate', 'currency']);

let xlsxModulePromise: Promise<typeof import('xlsx')> | null = null;
async function loadXlsx() {
  xlsxModulePromise ??= import('xlsx').catch(err => {
    xlsxModulePromise = null;
    throw err;
  });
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
  priceCellCurrency: string;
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

export type OrderImportColumnMapping = {
  columnIndex: number;
  rawHeader: string;
  targetKey: OrderColumnKey;
  targetLabel: string;
  role: 'primary' | 'secondary';
};

export type OrderImportExtractedDefaults = {
  customerRaw?: string;
  poNumber?: string;
  season?: string;
  due?: string;
  orderDate?: string;
  currency?: string;
};

export type OrderImportDiagnostics = {
  /** 1-based 表头行号（空表为 0）。 */
  detectedHeaderRow: number;
  /** 探测表头行的非空原始列名。 */
  rawHeaders: string[];
  /** 已映射列清单（含主列与次列）。 */
  mappedColumns: OrderImportColumnMapping[];
  /** 未能映射的原始列名。 */
  unmappedColumns: string[];
  /** 缺失的必需列显示名。 */
  missingRequired: string[];
  /** 缺失的必需列内部键。 */
  missingRequiredKeys: OrderColumnKey[];
  /** 表格表头中缺失的可默认补齐字段键（customer / season / headerDue / poNumber）。 */
  missingDefaultableKeys: Array<'customer' | 'season' | 'due' | 'poNumber'>;
  /** 表头重复列降级等结构化告警。 */
  warnings: string[];
  /** 从表头行上方 KV 单据头自动提取的默认字段。 */
  extractedDefaults: OrderImportExtractedDefaults;
};

export type OrderImportParseResult = {
  rows: ParsedOrderRow[];
  groups: ParsedOrderGroup[];
  validGroups: ParsedOrderGroup[];
  invalidGroups: ParsedOrderGroup[];
  skippedSummaryRows: number;
  fatalError: string;
  diagnostics: OrderImportDiagnostics;
};

export type SpreadsheetWorkbookResult = {
  sheetNames: string[];
  activeSheet: string;
  matrix: unknown[][];
  sheets: Record<string, unknown[][]>;
  selectSheet: (sheetName: string) => unknown[][];
  /** Excel 工作簿是否采用 1904 日期纪元（Mac Excel / 老 .xls）。 */
  date1904?: boolean;
};

export type ParseSpreadsheetWorkbookOptions = {
  /** 可选的工作表表头匹配评分函数（分值越高越优先选中，默认按订单必需表头评分）。 */
  scoreSheet?: (matrix: unknown[][], sheetName: string) => number;
  /** 显式指定优先激活的工作表名（存在时覆盖自动评分）。 */
  sheetName?: string;
  /** @deprecated 已忽略：为避免 SheetJS 生成受本地/历史 LMT 时区偏移影响的 Date，始终以 `cellDates: false` 保留 Excel 序列号。 */
  cellDates?: boolean;
};

export type OrderImportDefaults = {
  customerId?: string;
  season?: string;
  due?: string;
  poNumber?: string;
};

export type OrderImportContext = {
  state: Pick<MistState, 'customers' | 'orders' | 'market'>;
  members: readonly MistMemberOption[];
  defaultOwnerId: string;
  defaultType?: 'garment' | 'fabric';
  /** 单客户 PO 表缺列时的默认补齐值（行内值优先，其次本字段，其次单据头 KV 提取值）。 */
  defaults?: OrderImportDefaults;
  /** Excel 1904 日期纪元标记（由 `parseSpreadsheetWorkbook` 读取 `WBProps.date1904` 传入）。 */
  date1904?: boolean;
  /** 无 `relations:admin` 时禁止将负责人指定为其他成员。 */
  canChangeOwner?: boolean;
  /** 受限账号可维护的客户 ID 白名单；为空或未传时不限。 */
  manageableCustomerIds?: readonly string[];
  /** 是否持有 relations:read 客户读权；省略时默认 true 兼容单测。 */
  canReadCustomers?: boolean;
};

export type HeaderCellMatch = { key: string; required: boolean };

function listSep(): string {
  return interfaceLocale() === 'en-US' ? ', ' : '、';
}

function normalizeHeaderCore(raw: unknown, stripParens: boolean): string {
  let s = String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/[*＊]/g, '');
  if (stripParens) {
    const stripped = s.replace(/\([^()]{1,28}\)|（[^（）]{1,28}）/g, '');
    if (stripped.trim()) s = stripped;
  }
  return s
    .replace(/[$€£¥￥\s_\u3000()（）:：#./／,，&-]+/g, '')
    .trim()
    .toLowerCase();
}

/** 去除空白、货币符号（$€£¥）、括号内单位（如 (PCS)/(USD)/($)）与常见标点，用于中英文外贸表头匹配。 */
export function normalizeHeaderKey(raw: unknown): string {
  return normalizeHeaderCore(raw, true);
}

/** 从单价表头原文提取币种提示（如 Unit Price (USD) / Unit Price ($) / FOB Cost (€) / 单价(¥)）。 */
export function extractPriceHeaderCurrency(raw: unknown): string {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').trim();
  if (!text) return '';
  const compactNoParenStrip = normalizeHeaderCore(text, false);
  const compactMatch = PRICE_CURRENCY_HEADER_RE.exec(compactNoParenStrip);
  if (compactMatch) {
    const code = compactMatch[1].toUpperCase();
    return code === 'RMB' ? 'CNY' : code;
  }
  const tokenMatch = HEADER_CURRENCY_CODE_RE.exec(text);
  if (tokenMatch) {
    const code = tokenMatch[1].toUpperCase();
    return code === 'RMB' ? 'CNY' : code;
  }
  if (/us\$/i.test(text)) return 'USD';
  if (/hk\$/i.test(text)) return 'HKD';
  if (/[$＄]/.test(text)) return 'USD';
  if (/€/.test(text)) return 'EUR';
  if (/[£￡]/.test(text)) return 'GBP';
  if (/[¥￥]/.test(text)) return 'CNY';
  return '';
}

const ORDER_ALIAS_INDEX: Map<string, { key: OrderColumnKey; priority: number }> = (() => {
  const index = new Map<string, { key: OrderColumnKey; priority: number }>();
  for (const [key, aliases] of Object.entries(ORDER_COLUMN_ALIASES) as Array<[OrderColumnKey, readonly string[]]>) {
    aliases.forEach((alias, priority) => {
      for (const norm of [normalizeHeaderCore(alias, true), normalizeHeaderCore(alias, false)]) {
        if (!norm) continue;
        const prev = index.get(norm);
        if (!prev || priority < prev.priority) {
          index.set(norm, { key, priority });
        }
      }
    });
  }
  return index;
})();

function matchOrderHeaderCell(raw: unknown): { key: OrderColumnKey; priority: number; priceCurrency: string } | undefined {
  const hStripped = normalizeHeaderCore(raw, true);
  const hFull = normalizeHeaderCore(raw, false);
  if (!hStripped && !hFull) return undefined;
  const hit = (hStripped ? ORDER_ALIAS_INDEX.get(hStripped) : undefined) ?? (hFull ? ORDER_ALIAS_INDEX.get(hFull) : undefined);
  if (hit) {
    return {
      key: hit.key,
      priority: hit.priority,
      priceCurrency: hit.key === 'price' ? extractPriceHeaderCurrency(raw) : '',
    };
  }
  const priceMatch = PRICE_CURRENCY_HEADER_RE.exec(hFull) ?? PRICE_CURRENCY_HEADER_RE.exec(hStripped);
  if (priceMatch) {
    const code = priceMatch[1].toUpperCase();
    return {
      key: 'price',
      priority: ORDER_COLUMN_ALIASES.price.length,
      priceCurrency: code === 'RMB' ? 'CNY' : code,
    };
  }
  return undefined;
}

/** 扫描前 30 行并按列别名命中分（必需列权重 > 可选列 > 非空列数）定位真正表头行。 */
export function detectSpreadsheetHeaderRow(
  matrix: unknown[][],
  matchCell: (raw: unknown) => HeaderCellMatch | undefined,
  maxScanRows = HEADER_SCAN_MAX_ROWS,
): number {
  const firstNonEmpty = matrix.findIndex(r => Array.isArray(r) && r.some(cell => cellText(cell) !== ''));
  if (firstNonEmpty < 0) return -1;
  const limit = Math.min(matrix.length, maxScanRows);
  let bestIdx = firstNonEmpty;
  let bestScore = -Infinity;

  for (let r = 0; r < limit; r++) {
    const row = matrix[r];
    if (!Array.isArray(row)) continue;
    const seenReq = new Set<string>();
    const seenOpt = new Set<string>();
    let nonEmptyCount = 0;
    let kvColonHits = 0;
    let numericNonHeaderCells = 0;
    const distinctTexts = new Set<string>();

    for (let c = 0; c < row.length; c++) {
      const raw = row[c];
      const txt = cellText(raw);
      if (!txt) continue;
      nonEmptyCount++;
      distinctTexts.add(txt.toLowerCase());
      const matched = matchCell(raw);
      if (matched) {
        if (matched.required) seenReq.add(matched.key);
        else seenOpt.add(matched.key);
        if (/[:：]\s*$/.test(txt)) kvColonHits++;
      } else if (typeof raw === 'number' && Number.isFinite(raw)) {
        numericNonHeaderCells++;
      }
    }

    if (nonEmptyCount === 0) continue;
    const totalMatched = seenReq.size + seenOpt.size;
    if (totalMatched === 0) continue;

    const bannerPenalty = nonEmptyCount >= 2 && distinctTexts.size === 1 ? 80 : 0;
    const kvPenalty = kvColonHits * 45;
    const numericPenalty = Math.min(numericNonHeaderCells * 10, 60);
    const multiColBonus = totalMatched >= 2 ? 30 : 0;

    const score =
      seenReq.size * 100 +
      seenOpt.size * 15 +
      Math.min(nonEmptyCount, 20) +
      multiColBonus -
      kvPenalty -
      bannerPenalty -
      numericPenalty;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }
  return bestIdx;
}

function detectOrderHeaderRowIndex(matrix: unknown[][]): number {
  return detectSpreadsheetHeaderRow(matrix, raw => {
    const hit = matchOrderHeaderCell(raw);
    if (!hit) return undefined;
    return { key: hit.key, required: ORDER_REQUIRED_KEY_SET.has(hit.key) };
  });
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

/** 解码 CSV 字节：支持 UTF-16 LE/BE BOM（Excel Unicode 文本导出），否则优先严格 UTF-8（去 BOM），遇到非法 UTF-8 自动回退 GB18030 → GBK → 非严格 UTF-8。 */
export function decodeCsvBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const evenLen = (bytes.length - 2) & ~1;
    return new TextDecoder('utf-16le').decode(bytes.subarray(2, 2 + evenLen)).replace(/^\uFEFF/, '');
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const evenLen = (bytes.length - 2) & ~1;
    const swapped = new Uint8Array(evenLen);
    for (let i = 0; i < evenLen; i += 2) {
      swapped[i] = bytes[2 + i + 1];
      swapped[i + 1] = bytes[2 + i];
    }
    return new TextDecoder('utf-16le').decode(swapped).replace(/^\uFEFF/, '');
  }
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

/** 按订单导入必需表头命中程度为工作表打分（自动扫描前 30 行，用于多 Sheet 工作簿自动探测最佳数据表）。 */
export function scoreOrderImportSheet(matrix: unknown[][]): number {
  const headerIndex = detectOrderHeaderRowIndex(matrix);
  if (headerIndex < 0) return 0;
  const headerRow = matrix[headerIndex];
  const seen = new Set<OrderColumnKey>();
  let duplicatePenalty = 0;
  for (const cell of headerRow) {
    const hit = matchOrderHeaderCell(cell);
    if (!hit) continue;
    if (seen.has(hit.key)) {
      duplicatePenalty += ORDER_REQUIRED_KEY_SET.has(hit.key) ? 40 : 10;
      continue;
    }
    seen.add(hit.key);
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
    date1904: false,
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

/** 有界展开 sheet['!merges']：将合并主格的非空值填充至空白从属格（单区 ≤ 500 格、总展开 ≤ 10,000 格）。 */
function expandSheetMerges(
  matrix: unknown[][],
  merges: unknown,
  maxRow: number,
  maxCol: number,
): unknown[][] {
  if (!Array.isArray(merges) || !merges.length || !matrix.length) return matrix;
  let totalExpanded = 0;
  const rowCap = Math.min(maxRow, matrix.length - 1);
  for (const item of merges) {
    if (totalExpanded >= MAX_MERGE_CELLS_TOTAL) break;
    if (!item || typeof item !== 'object') continue;
    const range = item as { s?: { r?: unknown; c?: unknown }; e?: { r?: unknown; c?: unknown } };
    const sr = Number(range.s?.r);
    const sc = Number(range.s?.c);
    const er = Number(range.e?.r);
    const ec = Number(range.e?.c);
    if (
      !Number.isInteger(sr) || !Number.isInteger(sc) ||
      !Number.isInteger(er) || !Number.isInteger(ec) ||
      sr < 0 || sc < 0 || er < sr || ec < sc ||
      sr > rowCap || sc > maxCol
    ) {
      continue;
    }
    const endR = Math.min(er, rowCap);
    const endC = Math.min(ec, maxCol);
    const area = (endR - sr + 1) * (endC - sc + 1);
    if (area <= 1 || area > MAX_MERGE_CELLS_PER_RANGE) continue;
    const masterRow = matrix[sr];
    if (!Array.isArray(masterRow)) continue;
    const masterValue = masterRow[sc];
    if (cellText(masterValue) === '') continue;
    for (let r = sr; r <= endR && totalExpanded < MAX_MERGE_CELLS_TOTAL; r++) {
      let row = matrix[r];
      if (!Array.isArray(row)) {
        row = [];
        matrix[r] = row;
      }
      if (row.length <= endC) {
        const oldLen = row.length;
        row.length = endC + 1;
        row.fill('', oldLen);
      }
      for (let c = sc; c <= endC && totalExpanded < MAX_MERGE_CELLS_TOTAL; c++) {
        if (r === sr && c === sc) continue;
        if (cellText(row[c]) === '') {
          row[c] = masterValue;
          totalExpanded++;
        }
      }
    }
  }
  return matrix;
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
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '', range });
  return expandSheetMerges(matrix, sheet['!merges'], bounds.maxRow, bounds.maxCol);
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
    const fullMatrix = expandSheetMerges(
      XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '', range }),
      sheet['!merges'],
      bounds.maxRow,
      bounds.maxCol,
    );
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
  assertSafeZipContainer(bytes);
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
  const sheetNames = (workbook.SheetNames ?? []).slice(0, MAX_SPREADSHEET_SHEETS);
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
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  const matrix = materializeSheet(activeSheet);
  return {
    sheetNames: [...sheetNames],
    activeSheet,
    matrix,
    sheets,
    date1904,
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
  assertSafeZipContainer(bytes);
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
  const sheet = Object.prototype.hasOwnProperty.call(workbook.Sheets, firstSheetName)
    ? workbook.Sheets[firstSheetName]
    : undefined;
  return sheet ? worksheetToSafeMatrix(XLSX, sheet) : [];
}

const SUPPORTED_SPREADSHEET_EXT_RE = /\.(?:xlsx|xls|csv)$/i;
const SUPPORTED_SPREADSHEET_MIME_SET = new Set([
  'text/csv',
  'application/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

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
  const fileName = (file.name || '').trim();
  const mime = (file.type || '').trim().toLowerCase();
  if (fileName && !SUPPORTED_SPREADSHEET_EXT_RE.test(fileName) && (!mime || !SUPPORTED_SPREADSHEET_MIME_SET.has(mime))) {
    throw new Error(uiText('仅支持 .xlsx、.xls 或 .csv 表格文件'));
  }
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

const ZERO_WIDTH_CHARS_RE = /[\u200B-\u200D\u2060\uFEFF]/g;

function cellText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw.replace(ZERO_WIDTH_CHARS_RE, '').trim();
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(normalizeSpreadsheetNumeric(raw)) : '';
  if (typeof raw === 'boolean') return raw ? 'true' : 'false';
  return String(raw).replace(ZERO_WIDTH_CHARS_RE, '').trim();
}

/** 将 Excel 1900 / 1904 日期序列号纯算法转为 YYYY-MM-DD（无 `xlsx` 静态依赖）。 */
function excelSerialToIsoDate(serial: number, date1904 = false): string {
  const wholeDays = Math.floor(serial);
  if (date1904) {
    const dt = new Date(Date.UTC(1904, 0, 1) + wholeDays * 86400000);
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  if (wholeDays === 60) return '1900-02-29';
  const epochMs = wholeDays < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  const dt = new Date(epochMs + wholeDays * 86400000);
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + 1;
  const d = dt.getUTCDate();
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 将全角数字、字母、常见数值/日期分隔符与全角空白归一为半角，并剥离零宽不可见字符。 */
function normalizeSpreadsheetFullWidth(raw: string): string {
  return raw
    .replace(ZERO_WIDTH_CHARS_RE, '')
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

function expandTwoDigitYear(rawYear: string): number {
  const n = Number(rawYear);
  if (rawYear.length === 2) {
    return n <= 69 ? 2000 + n : 1900 + n;
  }
  return n;
}

function isValidTimeParts(hourStr?: string, minStr?: string, secStr?: string): boolean {
  if (hourStr === undefined) return true;
  const hour = Number(hourStr);
  const minute = Number(minStr);
  const second = secStr !== undefined ? Number(secStr) : 0;
  return hour <= 23 && minute <= 59 && second <= 59;
}

/** 根据整张表的日期样本推断美式 (MDY) 或欧式 (DMY) 顺序；仅当全表方向一致时才返回推断结果。 */
export function inferSpreadsheetDateOrder(samples: readonly unknown[]): 'mdy' | 'dmy' | undefined {
  let mdyVotes = 0;
  let dmyVotes = 0;
  for (const raw of samples) {
    if (typeof raw !== 'string') continue;
    if (/[\t\r\n]/.test(raw)) continue;
    const normalized = normalizeSpreadsheetFullWidth(raw).trim().replace(/^'/, '').trim();
    const m = SLASH_END_YEAR_DATE_RE.exec(normalized);
    if (!m) continue;
    const p1 = Number(m[1]);
    const p2 = Number(m[3]);
    if (p1 >= 1 && p1 <= 12 && p2 >= 13 && p2 <= 31) mdyVotes++;
    else if (p1 >= 13 && p1 <= 31 && p2 >= 1 && p2 <= 12) dmyVotes++;
  }
  if (mdyVotes > 0 && dmyVotes === 0) return 'mdy';
  if (dmyVotes > 0 && mdyVotes === 0) return 'dmy';
  return undefined;
}

export type ParseSpreadsheetDateOptions = {
  date1904?: boolean;
  dateOrder?: 'mdy' | 'dmy';
};

/** 确定性解析日期单元格（支持 Excel 1900/1904 序列号、全角归一、时间戳尾缀、YYYY-MM-DD/YYYYMMDD、DD-MMM-YYYY、MMM DD, YYYY、无歧义 MM/DD/YYYY 与 M/D/YY）。 */
export function parseSpreadsheetDate(
  raw: unknown,
  label: string,
  options: ParseSpreadsheetDateOptions = {},
): { value: string; error?: string } {
  if (raw === null || raw === undefined || raw === '') return { value: '' };
  const field = uiText(label);
  const date1904 = Boolean(options.date1904);
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 19000101 && raw <= 29991231) {
      const s = String(raw);
      const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
      return isCalendarDay(iso) ? { value: iso } : { value: s, error: ui`${field}「${s}」不是有效的日历日期` };
    }
    const minSerial = date1904 ? 0 : 1;
    const maxSerial = date1904 ? 2957003 : 2958465;
    if (!Number.isFinite(raw) || raw < minSerial || raw > maxSerial) {
      return { value: String(raw), error: ui`${field}日期数值无效` };
    }
    const iso = excelSerialToIsoDate(raw, date1904);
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

  const ymdMatch = DATE_WITH_OPT_TIME_RE.exec(normalized) ?? COMPACT_DATE_WITH_OPT_TIME_RE.exec(normalized);
  if (ymdMatch) {
    if (!isValidTimeParts(ymdMatch[4], ymdMatch[5], ymdMatch[6])) {
      return { value: displayText, error: ui`${field}格式无效（请使用 YYYY-MM-DD）` };
    }
    const iso = `${ymdMatch[1]}-${ymdMatch[2].padStart(2, '0')}-${ymdMatch[3].padStart(2, '0')}`;
    if (!isCalendarDay(iso)) {
      return { value: displayText, error: ui`${field}「${displayText}」不是有效的日历日期` };
    }
    return { value: iso };
  }

  const enDmyMatch = EN_DMY_MONTH_DATE_RE.exec(normalized);
  if (enDmyMatch) {
    const month = ENGLISH_MONTHS[enDmyMatch[2].toLowerCase()];
    if (month && isValidTimeParts(enDmyMatch[4], enDmyMatch[5], enDmyMatch[6])) {
      const year = expandTwoDigitYear(enDmyMatch[3]);
      const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${enDmyMatch[1].padStart(2, '0')}`;
      return isCalendarDay(iso)
        ? { value: iso }
        : { value: displayText, error: ui`${field}「${displayText}」不是有效的日历日期` };
    }
  }

  const enMdyMatch = EN_MDY_MONTH_DATE_RE.exec(normalized);
  if (enMdyMatch) {
    const month = ENGLISH_MONTHS[enMdyMatch[1].toLowerCase()];
    if (month && isValidTimeParts(enMdyMatch[4], enMdyMatch[5], enMdyMatch[6])) {
      const year = expandTwoDigitYear(enMdyMatch[3]);
      const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${enMdyMatch[2].padStart(2, '0')}`;
      return isCalendarDay(iso)
        ? { value: iso }
        : { value: displayText, error: ui`${field}「${displayText}」不是有效的日历日期` };
    }
  }

  const slashMatch = SLASH_END_YEAR_DATE_RE.exec(normalized);
  if (slashMatch) {
    if (!isValidTimeParts(slashMatch[5], slashMatch[6], slashMatch[7])) {
      return { value: displayText, error: ui`${field}格式无效（请使用 YYYY-MM-DD）` };
    }
    const p1 = Number(slashMatch[1]);
    const p2 = Number(slashMatch[3]);
    const year = expandTwoDigitYear(slashMatch[4]);
    if (p1 < 1 || p2 < 1 || p1 > 31 || p2 > 31 || (p1 > 12 && p2 > 12)) {
      return { value: displayText, error: ui`${field}「${displayText}」不是有效的日历日期` };
    }
    let month: number;
    let day: number;
    if (p1 <= 12 && p2 > 12) {
      if (options.dateOrder === 'dmy') {
        return { value: displayText, error: ui`${field}「${displayText}」不是有效的日历日期` };
      }
      month = p1;
      day = p2;
    } else if (p1 > 12 && p2 <= 12) {
      if (options.dateOrder === 'mdy') {
        return { value: displayText, error: ui`${field}「${displayText}」不是有效的日历日期` };
      }
      day = p1;
      month = p2;
    } else if (p1 === p2) {
      month = p1;
      day = p2;
    } else if (options.dateOrder === 'mdy') {
      month = p1;
      day = p2;
    } else if (options.dateOrder === 'dmy') {
      day = p1;
      month = p2;
    } else {
      return { value: displayText, error: ui`${field}「${displayText}」月日顺序不明确（请使用 YYYY-MM-DD）` };
    }
    const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!isCalendarDay(iso)) {
      return { value: displayText, error: ui`${field}「${displayText}」不是有效的日历日期` };
    }
    return { value: iso };
  }

  return { value: displayText, error: ui`${field}格式无效（请使用 YYYY-MM-DD）` };
}

const DOLLAR_FAMILY_CURRENCIES = new Set(['USD', 'HKD', 'CAD', 'AUD']);

function extractSpreadsheetCurrencyCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let work = normalizeSpreadsheetFullWidth(raw).trim().replace(/^'/, '').trim();
  if (!work) return '';
  work = work.replace(/^[+-]\s*/, '');
  const lead = LEADING_CURRENCY_TOKEN_RE.exec(work);
  const trail = TRAILING_CURRENCY_TOKEN_RE.exec(work);
  if (lead && trail) return '';
  const token = (lead?.[1] || trail?.[1] || '').toUpperCase();
  if (!token) return '';
  if (token === 'US$' || token === 'USD') return 'USD';
  if (token === 'HK$' || token === 'HKD') return 'HKD';
  if (token === 'RMB' || token === 'CNY' || token === '¥' || token === '￥' || token === '元') return 'CNY';
  if (token === '€' || token === 'EUR') return 'EUR';
  if (token === '£' || token === 'GBP') return 'GBP';
  if (token === 'JPY' || token === 'CAD' || token === 'AUD') return token;
  if (token === '$') return '$';
  return '';
}

function currencyMatchesCellToken(resolvedCurrency: string, cellCurrency: string): boolean {
  if (!cellCurrency) return true;
  if (cellCurrency === '$') return DOLLAR_FAMILY_CURRENCIES.has(resolvedCurrency);
  return cellCurrency === resolvedCurrency;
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
  canReadCustomers = true,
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
    return { customer: null, error: canReadCustomers ? ui`未找到客户「${trimmed}」` : uiText('未找到所选客户'), missing: true };
  }
  if (!activeSet.has(matched.id)) {
    return { customer: null, error: canReadCustomers ? ui`客户「${matched.name}」已停用归档，不能新建订单` : uiText('所选客户已停用归档，不能新建订单') };
  }
  const hold = relationHoldReason(state as MistState, { customerId: matched.id }, !canReadCustomers);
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

function matchCustomerById(
  customerId: string,
  state: Pick<MistState, 'customers' | 'market'>,
  canReadCustomers = true,
): { customer: MistCustomer | null; error?: string; missing?: boolean } {
  const trimmed = customerId.trim();
  if (!trimmed) return { customer: null, error: uiText('缺少客户名/编号') };
  const matched = (state.customers ?? []).find(c => c.id === trimmed);
  if (!matched) {
    return { customer: null, error: canReadCustomers ? ui`未找到客户「${trimmed}」` : uiText('未找到所选客户'), missing: true };
  }
  const activeSet = new Set(activeCustomers(state as MistState).map(c => c.id));
  if (!activeSet.has(matched.id)) {
    return { customer: null, error: canReadCustomers ? ui`客户「${matched.name}」已停用归档，不能新建订单` : uiText('所选客户已停用归档，不能新建订单') };
  }
  const hold = relationHoldReason(state as MistState, { customerId: matched.id }, !canReadCustomers);
  if (hold) {
    return { customer: null, error: uiText(hold) };
  }
  return { customer: matched };
}

function matchKvHeaderKey(labelRaw: string): OrderColumnKey | undefined {
  const cleaned = labelRaw.replace(/[:：]\s*$/, '').trim();
  if (!cleaned) return undefined;
  const direct = matchOrderHeaderCell(cleaned);
  if (direct && ORDER_KV_HEADER_KEYS.has(direct.key)) return direct.key;
  if (/[\/／]/.test(cleaned)) {
    for (const part of cleaned.split(/[\/／]/)) {
      const hit = matchOrderHeaderCell(part.trim());
      if (hit && ORDER_KV_HEADER_KEYS.has(hit.key)) return hit.key;
    }
  }
  return undefined;
}

type RawExtractedDocMeta = {
  customerRaw?: string;
  poNumber?: string;
  season?: string;
  headerDueRaw?: unknown;
  orderDateRaw?: unknown;
  currency?: string;
};

/** 从表头行上方的单据头 KV 区域提取客户、PO号、季节、交期、下单日期与币种。 */
function extractOrderDocumentHeaderMeta(matrix: unknown[][], headerIndex: number): RawExtractedDocMeta {
  const meta: RawExtractedDocMeta = {};
  if (headerIndex <= 0) return meta;

  const assign = (key: OrderColumnKey, rawVal: unknown) => {
    const valText = cellText(rawVal);
    if (!valText) return;
    if (key === 'customer' && !meta.customerRaw) meta.customerRaw = valText;
    else if (key === 'poNumber' && !meta.poNumber) meta.poNumber = valText;
    else if (key === 'season' && !meta.season) meta.season = valText;
    else if (key === 'headerDue' && meta.headerDueRaw === undefined) meta.headerDueRaw = rawVal;
    else if (key === 'orderDate' && meta.orderDateRaw === undefined) meta.orderDateRaw = rawVal;
    else if (key === 'currency' && !meta.currency) {
      const upper = valText.toUpperCase() === 'RMB' ? 'CNY' : valText.toUpperCase();
      if (/^[A-Z]{3}$/.test(upper)) meta.currency = upper;
    }
  };

  for (let r = 0; r < headerIndex; r++) {
    const row = matrix[r];
    if (!Array.isArray(row)) continue;
    const nonEmptyTexts: string[] = [];
    for (const cell of row) {
      const t = cellText(cell);
      if (t) nonEmptyTexts.push(t.toLowerCase());
    }
    if (nonEmptyTexts.length === 0) continue;
    // 跳过整行合并标题横幅（如 A1:H1 = "PURCHASE ORDER"）
    if (nonEmptyTexts.length >= 2 && new Set(nonEmptyTexts).size === 1) continue;

    for (let c = 0; c < row.length; c++) {
      const txt = cellText(row[c]);
      if (!txt) continue;

      // 形态 1：单格内联 "PO#: PO-2026-888" / "Buyer: Mock Apparel Co"
      const inlineMatch = /^([^:：]{1,48})[:：]\s*(.+)$/.exec(txt);
      if (inlineMatch) {
        const kvKey = matchKvHeaderKey(inlineMatch[1]);
        if (kvKey) {
          assign(kvKey, inlineMatch[2].trim());
          // 跳过因横向合并产生的重复同文本单元格
          while (c + 1 < row.length && cellText(row[c + 1]) === txt) c++;
          continue;
        }
      }

      // 形态 2：相邻格 "Buyer:" | "Mock Apparel Co"（允许合并标签重复与至多 1 个间隔空格）
      const kvKey = matchKvHeaderKey(txt);
      if (!kvKey) continue;
      let cursor = c + 1;
      while (cursor < row.length && cellText(row[cursor]) === txt) cursor++;
      let emptyGaps = 0;
      while (cursor < row.length && cellText(row[cursor]) === '' && emptyGaps < 1) {
        emptyGaps++;
        cursor++;
      }
      if (cursor >= row.length) continue;
      const candidateRaw = row[cursor];
      const candidateText = cellText(candidateRaw);
      if (!candidateText) continue;
      // 候选值本身若是另一 KV 标签（如 "Buyer:" | "" | "PO#:"），绝不误收为值
      if (matchKvHeaderKey(candidateText) && !/^[^:：]{1,48}[:：]\s*.+$/.test(candidateText)) {
        continue;
      }
      if (/^[^:：]{1,48}[:：]\s*.+$/.test(candidateText)) {
        const inlineSub = /^([^:：]{1,48})[:：]\s*(.+)$/.exec(candidateText);
        if (inlineSub && matchKvHeaderKey(inlineSub[1])) continue;
      }
      assign(kvKey, candidateRaw);
      c = cursor;
      while (c + 1 < row.length && cellText(row[c + 1]) === candidateText) c++;
    }
  }
  return meta;
}

type SecondaryOrderColumn = {
  index: number;
  rawHeader: string;
  targetKey: OrderColumnKey;
};

function mapColumns(
  headerRow: unknown[],
  options: { customerSatisfiedByDefault?: boolean } = {},
): {
  map: Partial<Record<OrderColumnKey, number>>;
  secondaryColumns: SecondaryOrderColumn[];
  priceHeaderCurrency: string;
  rawHeaders: string[];
  mappedColumns: OrderImportColumnMapping[];
  unmappedColumns: string[];
  missingRequired: string[];
  missingRequiredKeys: OrderColumnKey[];
  missingDefaultableKeys: Array<'customer' | 'season' | 'due' | 'poNumber'>;
  warnings: string[];
  error?: string;
} {
  const rawHeaders: string[] = [];
  const unmappedColumns: string[] = [];
  const candidates = new Map<
    OrderColumnKey,
    Array<{ index: number; priority: number; rawHeader: string; priceCurrency: string }>
  >();

  for (let i = 0; i < headerRow.length; i++) {
    const rawHeader = cellText(headerRow[i]);
    if (!rawHeader) continue;
    rawHeaders.push(rawHeader);
    const hit = matchOrderHeaderCell(headerRow[i]);
    if (!hit) {
      unmappedColumns.push(rawHeader);
      continue;
    }
    const list = candidates.get(hit.key) ?? [];
    list.push({ index: i, priority: hit.priority, rawHeader, priceCurrency: hit.priceCurrency });
    candidates.set(hit.key, list);
  }

  const map: Partial<Record<OrderColumnKey, number>> = {};
  const secondaryColumns: SecondaryOrderColumn[] = [];
  const mappedColumns: OrderImportColumnMapping[] = [];
  const warnings: string[] = [];
  let priceHeaderCurrency = '';
  let requiredConflictError = '';

  for (const [key, list] of candidates.entries()) {
    list.sort((a, b) => a.priority - b.priority || a.index - b.index);
    const primary = list[0];
    map[key] = primary.index;
    mappedColumns.push({
      columnIndex: primary.index,
      rawHeader: primary.rawHeader,
      targetKey: key,
      targetLabel: uiText(ORDER_COLUMN_LABELS[key]),
      role: 'primary',
    });
    if (key === 'price' && primary.priceCurrency) {
      priceHeaderCurrency = primary.priceCurrency;
    }
    if (list.length > 1) {
      if (ORDER_REQUIRED_KEY_SET.has(key)) {
        if (!requiredConflictError) {
          const dupNames = list.map(item => item.rawHeader).join(listSep());
          requiredConflictError = ui`必需列「${uiText(ORDER_COLUMN_LABELS[key])}」同时匹配到多列（${dupNames}），请保留唯一一列`;
        }
        for (const extra of list.slice(1)) {
          mappedColumns.push({
            columnIndex: extra.index,
            rawHeader: extra.rawHeader,
            targetKey: key,
            targetLabel: uiText(ORDER_COLUMN_LABELS[key]),
            role: 'secondary',
          });
        }
      } else {
        const extraHeaders: string[] = [];
        for (const extra of list.slice(1)) {
          secondaryColumns.push({ index: extra.index, rawHeader: extra.rawHeader, targetKey: key });
          mappedColumns.push({
            columnIndex: extra.index,
            rawHeader: extra.rawHeader,
            targetKey: key,
            targetLabel: uiText(ORDER_COLUMN_LABELS[key]),
            role: 'secondary',
          });
          extraHeaders.push(extra.rawHeader);
        }
        warnings.push(
          ui`表头重复命中「${uiText(ORDER_COLUMN_LABELS[key])}」，已优先采用「${primary.rawHeader}」，次列「${extraHeaders.join(listSep())}」将归入条目备注`,
        );
      }
    }
  }

  mappedColumns.sort((a, b) => a.columnIndex - b.columnIndex);
  secondaryColumns.sort((a, b) => a.index - b.index);

  const missingRequiredKeys: OrderColumnKey[] = [];
  if (map.customer === undefined && !options.customerSatisfiedByDefault) missingRequiredKeys.push('customer');
  if (map.name === undefined) missingRequiredKeys.push('name');
  if (map.style === undefined) missingRequiredKeys.push('style');
  if (map.qty === undefined) missingRequiredKeys.push('qty');
  if (map.price === undefined) missingRequiredKeys.push('price');
  const missingRequired = missingRequiredKeys.map(k => uiText(ORDER_COLUMN_LABELS[k]));

  const missingDefaultableKeys: Array<'customer' | 'season' | 'due' | 'poNumber'> = [];
  if (map.customer === undefined) missingDefaultableKeys.push('customer');
  if (map.season === undefined) missingDefaultableKeys.push('season');
  if (map.headerDue === undefined && map.lineDue === undefined) missingDefaultableKeys.push('due');
  if (map.poNumber === undefined) missingDefaultableKeys.push('poNumber');

  let error: string | undefined;
  if (requiredConflictError) {
    error = requiredConflictError;
  } else if (missingRequired.length) {
    error = ui`缺少必需列：${missingRequired.join(listSep())}。请先下载标准模板核对表头`;
  }

  return {
    map,
    secondaryColumns,
    priceHeaderCurrency,
    rawHeaders,
    mappedColumns,
    unmappedColumns,
    missingRequired,
    missingRequiredKeys,
    missingDefaultableKeys,
    warnings,
    error,
  };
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

function emptyDiagnostics(partial: Partial<OrderImportDiagnostics> = {}): OrderImportDiagnostics {
  return {
    detectedHeaderRow: partial.detectedHeaderRow ?? 0,
    rawHeaders: partial.rawHeaders ?? [],
    mappedColumns: partial.mappedColumns ?? [],
    unmappedColumns: partial.unmappedColumns ?? [],
    missingRequired: partial.missingRequired ?? [],
    missingRequiredKeys: partial.missingRequiredKeys ?? [],
    missingDefaultableKeys: partial.missingDefaultableKeys ?? [],
    warnings: partial.warnings ?? [],
    extractedDefaults: partial.extractedDefaults ?? {},
  };
}

/** 解析并校验订单批量导入表格（确定性分组聚合为草稿订单载荷，支持前 30 行表头探测、KV 单据头提取、默认补齐与重复列降级）。 */
export function parseOrderImportRows(matrix: unknown[][], ctx: OrderImportContext): OrderImportParseResult {
  const empty = (
    fatalError: string,
    skippedSummaryRows = 0,
    diagnostics: OrderImportDiagnostics = emptyDiagnostics(),
  ): OrderImportParseResult => ({
    rows: [],
    groups: [],
    validGroups: [],
    invalidGroups: [],
    skippedSummaryRows,
    fatalError,
    diagnostics,
  });

  if (!matrix.length) return empty(uiText('表格为空，请先填写至少一条订单明细'));

  const headerIndex = detectOrderHeaderRowIndex(matrix);
  if (headerIndex < 0) return empty(uiText('表格为空，请先填写至少一条订单明细'));
  const detectedHeaderRow = headerIndex + 1;

  const rawDocMeta = extractOrderDocumentHeaderMeta(matrix, headerIndex);
  const defaultCustomerId = ctx.defaults?.customerId?.trim() ?? '';
  const defaultSeason = ctx.defaults?.season?.trim() ?? '';
  const defaultDueRaw = ctx.defaults?.due?.trim() ?? '';
  const defaultPoNumber = ctx.defaults?.poNumber?.trim() ?? '';
  const customerSatisfiedByDefault = Boolean(defaultCustomerId || rawDocMeta.customerRaw);

  const headerRow = matrix[headerIndex];
  const mapped = mapColumns(headerRow, { customerSatisfiedByDefault });
  const { map, secondaryColumns, priceHeaderCurrency } = mapped;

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

  const getCell = (cells: unknown[], key: OrderColumnKey): unknown => {
    const idx = map[key];
    return idx === undefined ? '' : cells[idx];
  };

  // 全表一致日期顺序推断（支持无歧义 MM/DD/YYYY 与 M/D/YY）
  const dateSamples: unknown[] = [];
  if (rawDocMeta.headerDueRaw !== undefined) dateSamples.push(rawDocMeta.headerDueRaw);
  if (rawDocMeta.orderDateRaw !== undefined) dateSamples.push(rawDocMeta.orderDateRaw);
  for (const { cells } of nonEmptyEntries) {
    if (map.orderDate !== undefined) dateSamples.push(cells[map.orderDate]);
    if (map.headerDue !== undefined) dateSamples.push(cells[map.headerDue]);
    if (map.lineDue !== undefined) dateSamples.push(cells[map.lineDue]);
  }
  const dateOpts: ParseSpreadsheetDateOptions = {
    date1904: Boolean(ctx.date1904),
    dateOrder: inferSpreadsheetDateOrder(dateSamples),
  };

  const extractedDueParsed =
    rawDocMeta.headerDueRaw !== undefined ? parseSpreadsheetDate(rawDocMeta.headerDueRaw, '表头交期', dateOpts) : null;
  const extractedOrderDateParsed =
    rawDocMeta.orderDateRaw !== undefined ? parseSpreadsheetDate(rawDocMeta.orderDateRaw, '下单日期', dateOpts) : null;
  const extractedDefaults: OrderImportExtractedDefaults = {
    ...(rawDocMeta.customerRaw ? { customerRaw: rawDocMeta.customerRaw } : {}),
    ...(rawDocMeta.poNumber ? { poNumber: rawDocMeta.poNumber } : {}),
    ...(rawDocMeta.season ? { season: rawDocMeta.season } : {}),
    ...(extractedDueParsed && !extractedDueParsed.error && extractedDueParsed.value ? { due: extractedDueParsed.value } : {}),
    ...(extractedOrderDateParsed && !extractedOrderDateParsed.error && extractedOrderDateParsed.value
      ? { orderDate: extractedOrderDateParsed.value }
      : {}),
    ...(rawDocMeta.currency ? { currency: rawDocMeta.currency } : {}),
  };

  const diagnostics = emptyDiagnostics({
    detectedHeaderRow,
    rawHeaders: mapped.rawHeaders,
    mappedColumns: mapped.mappedColumns,
    unmappedColumns: mapped.unmappedColumns,
    missingRequired: mapped.missingRequired,
    missingRequiredKeys: mapped.missingRequiredKeys,
    missingDefaultableKeys: mapped.missingDefaultableKeys,
    warnings: mapped.warnings,
    extractedDefaults,
  });

  if (mapped.error) return empty(mapped.error, 0, diagnostics);

  if (!nonEmptyEntries.length) {
    return empty(uiText('表格中没有数据行，请至少填写一条订单明细'), skippedSummaryRows, diagnostics);
  }
  if (nonEmptyEntries.length > ORDER_IMPORT_MAX_ROWS) {
    return empty(
      ui`单次最多导入 ${ORDER_IMPORT_MAX_ROWS} 行明细（当前 ${nonEmptyEntries.length} 行），请拆分文件后分批导入`,
      skippedSummaryRows,
      diagnostics,
    );
  }

  const parsedRows: ParsedOrderRow[] = [];
  const headerDueErrorRows = new Set<number>();
  const customerById = new Map<string, MistCustomer>();
  for (const c of ctx.state.customers ?? []) customerById.set(c.id, c);

  for (const { rowNumber, cells } of nonEmptyEntries) {
    const errors: string[] = [];
    const warnings: string[] = [];

    const rowCustomerRaw = cellText(getCell(cells, 'customer'));
    let customerRaw = rowCustomerRaw;
    let customerRes: { customer: MistCustomer | null; error?: string; missing?: boolean };
    const canReadCustomers = ctx.canReadCustomers !== false;
    if (rowCustomerRaw) {
      customerRes = matchCustomer(rowCustomerRaw, ctx.state, canReadCustomers);
    } else if (defaultCustomerId) {
      customerRes = matchCustomerById(defaultCustomerId, ctx.state, canReadCustomers);
      customerRaw = customerRes.customer?.name ?? defaultCustomerId;
    } else if (map.customer === undefined && extractedDefaults.customerRaw) {
      customerRaw = extractedDefaults.customerRaw;
      customerRes = matchCustomer(extractedDefaults.customerRaw, ctx.state, canReadCustomers);
    } else {
      customerRes = matchCustomer('', ctx.state, canReadCustomers);
    }
    if (customerRes.error) errors.push(customerRes.error);
    else if (ctx.manageableCustomerIds && customerRes.customer && !ctx.manageableCustomerIds.includes(customerRes.customer.id)) {
      errors.push(uiText('所选客户不在当前可维护范围内'));
    }

    const poNumber = cellText(getCell(cells, 'poNumber')) || defaultPoNumber || (map.poNumber === undefined ? extractedDefaults.poNumber : '') || '';
    if (poNumber.length > 120) errors.push(uiText('PO号最多 120 字'));

    const domainRaw = cellText(getCell(cells, 'domain'));
    const domainRes = parseDomain(domainRaw);
    if (domainRes.error) errors.push(domainRes.error);

    const tradeScopeRaw = cellText(getCell(cells, 'tradeScope'));
    const tradeScopeRes = parseTradeScope(tradeScopeRaw);
    if (tradeScopeRes.error) errors.push(tradeScopeRes.error);

    const season = cellText(getCell(cells, 'season')) || defaultSeason || (map.season === undefined ? extractedDefaults.season : '') || '';
    if (season.length > 60) errors.push(uiText('季节最多 60 字'));

    const rawCurrencyToken = (cellText(getCell(cells, 'currency')) || (map.currency === undefined ? extractedDefaults.currency : '') || '').toUpperCase();
    const currencyRaw = rawCurrencyToken === 'RMB' ? 'CNY' : rawCurrencyToken;

    const rowOrderDateRaw = getCell(cells, 'orderDate');
    const orderDateRes =
      cellText(rowOrderDateRaw) !== ''
        ? parseSpreadsheetDate(rowOrderDateRaw, '下单日期', dateOpts)
        : map.orderDate === undefined && extractedDefaults.orderDate
          ? { value: extractedDefaults.orderDate }
          : { value: '' };
    if (orderDateRes.error) errors.push(orderDateRes.error);

    const rowHeaderDueRaw = getCell(cells, 'headerDue');
    const headerDueRes =
      cellText(rowHeaderDueRaw) !== ''
        ? parseSpreadsheetDate(rowHeaderDueRaw, '表头交期', dateOpts)
        : defaultDueRaw
          ? parseSpreadsheetDate(defaultDueRaw, '表头交期', dateOpts)
          : map.headerDue === undefined && extractedDefaults.due
            ? { value: extractedDefaults.due }
            : { value: '' };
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
    const priceCellCurrency = extractSpreadsheetCurrencyCode(priceCellRaw);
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

    const lineDueRes = parseSpreadsheetDate(getCell(cells, 'lineDue'), '条目交期', dateOpts);
    if (lineDueRes.error) errors.push(lineDueRes.error);

    const color = cellText(getCell(cells, 'color'));
    const rawNote = cellText(getCell(cells, 'note'));
    const colorSegment = color ? `${uiText('颜色')}: ${color}` : '';
    const baseNote = rawNote && colorSegment ? `${rawNote} · ${colorSegment}` : rawNote || colorSegment;
    let note = baseNote;
    if (baseNote.length > 300) {
      errors.push(uiText('条目备注/客户行号最多 300 字'));
    } else if (secondaryColumns.length > 0) {
      for (const sec of secondaryColumns) {
        const secRaw = cells[sec.index];
        let secVal = cellText(secRaw);
        if (!secVal) continue;
        if (sec.targetKey === 'headerDue' || sec.targetKey === 'lineDue' || sec.targetKey === 'orderDate') {
          const secDate = parseSpreadsheetDate(secRaw, sec.rawHeader, dateOpts);
          if (!secDate.error && secDate.value) secVal = secDate.value;
        }
        const primaryVal = cellText(getCell(cells, sec.targetKey));
        if (primaryVal && secVal.toLowerCase() === primaryVal.toLowerCase()) continue;
        const segment = `${sec.rawHeader}: ${secVal}`;
        const candidate = note ? `${note} · ${segment}` : segment;
        if (candidate.length <= 300) {
          note = candidate;
        }
      }
    }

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
      priceCellCurrency,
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
    } else if (ctx.canChangeOwner === false && ctx.defaultOwnerId && resolvedOwnerId !== ctx.defaultOwnerId) {
      pushGroupLevelError(uiText('当前账号无权将订单负责人指定为其他成员'));
    }

    const customer = first.customerId ? customerById.get(first.customerId) ?? null : null;

    // 币种规则：内销自动 CNY；外贸取填写币种、单价表头/单元格币种或客户默认币种或 USD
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
      const cellCurrencies = [...new Set(rows.map(r => r.priceCellCurrency).filter(c => c && c !== '$'))];
      const inferredCellCurrency = !explicitCurrency && !priceHeaderCurrency && cellCurrencies.length === 1 ? cellCurrencies[0] : '';
      resolvedCurrency = explicitCurrency || priceHeaderCurrency || inferredCellCurrency || (customer?.currency || 'USD').toUpperCase();
      if (!/^[A-Z]{3}$/.test(resolvedCurrency)) {
        pushGroupLevelError(ui`币种「${resolvedCurrency}」无效（须为三位代码如 USD / EUR / CNY）`);
      }
    }
    if (/^[A-Z]{3}$/.test(resolvedCurrency)) {
      for (const r of rows) {
        if (r.priceCellCurrency && !currencyMatchesCellToken(resolvedCurrency, r.priceCellCurrency)) {
          const shownToken = r.priceCellCurrency === '$' ? '$' : r.priceCellCurrency;
          r.errors.push(ui`单价单元格币种（${shownToken}）与订单币种（${resolvedCurrency}）不一致`);
        }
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
      [...unitTotals].map(([u, q]) => `${q.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${uiUnit(u)}`).join(' · ') || '—';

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
    diagnostics,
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
