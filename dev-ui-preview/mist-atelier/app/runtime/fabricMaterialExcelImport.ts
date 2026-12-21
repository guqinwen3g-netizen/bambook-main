/**
 * 确定性面料原料参考价 Excel / CSV 批量导入解析、校验与模板生成（纯函数，严格零泄露）。
 * - 模板示例仅使用合成占位名称（如「合成纤维A」），绝不含真实供应商、工厂或商业报价。
 * - 按需动态加载 `xlsx` 依赖（仅导出 `.xlsx` 模板或解析 Excel 时加载）。
 * - 校验规则与服务端 `normalizeFabricCostMaterialInput` 保持一致。
 */
import { interfaceLocale, ui, uiText } from '../../../../services/interfaceLanguage';
import {
  FabricCostError,
  normalizeFabricCostMaterialInput,
  type FabricCostMaterial,
  type FabricCostMaterialInput,
} from '../../../../server/src/shared/mistFabricCosting';
import { downloadGeneratedBlob } from './exportRequests';
import {
  decodeCsvBytes,
  detectSpreadsheetHeaderRow,
  isSpreadsheetSummaryLabel,
  normalizeHeaderKey,
  normalizeLookupText,
  parseSpreadsheetMatrix,
  parseSpreadsheetNumber,
  parseSpreadsheetWorkbook,
  readBrowserSpreadsheetFile,
  type SpreadsheetWorkbookResult,
} from './orderExcelImport';

export {
  decodeCsvBytes,
  parseSpreadsheetMatrix,
  parseSpreadsheetWorkbook,
  readBrowserSpreadsheetFile,
  type SpreadsheetWorkbookResult,
};

export const MATERIAL_IMPORT_MAX_ROWS = 500;

export const MATERIAL_TEMPLATE_HEADERS = [
  '原料名称',
  '规格',
  '纤维归类键',
  '特种纤维',
  '含税单价(CNY/kg)',
  '备注',
] as const;

type MaterialColumnKey = 'name' | 'spec' | 'fiberKey' | 'isSpecialFiber' | 'pricePerKg' | 'note';

const MATERIAL_COLUMN_LABELS: Record<MaterialColumnKey, string> = {
  name: '原料名称',
  spec: '规格',
  fiberKey: '纤维归类键',
  isSpecialFiber: '特种纤维',
  pricePerKg: '含税单价(CNY/kg)',
  note: '备注',
};

const MATERIAL_COLUMN_ALIASES: Record<MaterialColumnKey, readonly string[]> = {
  name: ['原料名称', '名称', '品名', '原料', 'materialname', 'material', 'name'],
  spec: ['规格', '规格/支数/等级', '规格型号', '支数/等级', 'specification', 'spec'],
  fiberKey: ['纤维归类键', '纤维键', '纤维key', 'fiberkey', 'fiber', 'key'],
  isSpecialFiber: ['特种纤维', '是否特种纤维', '用毛分类', '特种', 'isspecialfiber', 'specialfiber', 'special'],
  pricePerKg: ['含税单价(cny/kg)', '含税单价cny/kg', '含税单价', '单价', '参考单价', '参考价', '价格', 'priceperkg', 'unitprice', 'price', 'cost', 'cny/kg'],
  note: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'memo'],
};

const MATERIAL_REQUIRED_COLUMN_KEYS: readonly MaterialColumnKey[] = ['name', 'fiberKey', 'pricePerKg'];
const MATERIAL_REQUIRED_KEY_SET = new Set<MaterialColumnKey>(MATERIAL_REQUIRED_COLUMN_KEYS);

const MATERIAL_ALIAS_INDEX: Map<string, { key: MaterialColumnKey; priority: number }> = (() => {
  const index = new Map<string, { key: MaterialColumnKey; priority: number }>();
  for (const [key, aliases] of Object.entries(MATERIAL_COLUMN_ALIASES) as Array<[MaterialColumnKey, readonly string[]]>) {
    aliases.forEach((alias, priority) => {
      const norm = normalizeHeaderKey(alias);
      if (!norm) return;
      const prev = index.get(norm);
      if (!prev || priority < prev.priority) {
        index.set(norm, { key, priority });
      }
    });
  }
  return index;
})();

function matchMaterialHeaderCell(raw: unknown): { key: MaterialColumnKey; priority: number } | undefined {
  const h = normalizeHeaderKey(raw);
  if (!h) return undefined;
  return MATERIAL_ALIAS_INDEX.get(h);
}

function detectMaterialHeaderRowIndex(matrix: unknown[][]): number {
  return detectSpreadsheetHeaderRow(matrix, raw => {
    const hit = matchMaterialHeaderCell(raw);
    if (!hit) return undefined;
    return { key: hit.key, required: MATERIAL_REQUIRED_KEY_SET.has(hit.key) };
  });
}

export type ParsedFabricMaterialRow = {
  rowNumber: number;
  name: string;
  spec: string;
  fiberKey: string;
  isSpecialFiber: boolean;
  pricePerKg: number | null;
  note: string;
  action: 'create' | 'update';
  existingId?: string;
  errors: string[];
  valid: boolean;
  payload: FabricCostMaterialInput | null;
};

export type FabricMaterialImportParseResult = {
  rows: ParsedFabricMaterialRow[];
  validRows: ParsedFabricMaterialRow[];
  invalidRows: ParsedFabricMaterialRow[];
  skippedSummaryRows: number;
  fatalError: string;
  warnings: string[];
  detectedHeaderRow: number;
};

function cellText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw.replace(/^\uFEFF/, '').trim();
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(Number(raw.toPrecision(12))) : '';
  if (typeof raw === 'boolean') return raw ? '是' : '否';
  return String(raw).trim();
}

function listSep(): string {
  return interfaceLocale() === 'en-US' ? ', ' : '、';
}

function parseSpecialFiberFlag(raw: unknown): { value: boolean; error?: string } {
  if (typeof raw === 'boolean') return { value: raw };
  const s = normalizeLookupText(cellText(raw));
  if (!s || ['否', 'false', '0', 'n', 'no', '常规', '常规纤维'].includes(s)) return { value: false };
  if (['是', 'true', '1', 'y', 'yes', '特种', '特种纤维'].includes(s)) return { value: true };
  return { value: false, error: ui`特种纤维标记「${cellText(raw)}」无效（请填 是/否 或 常规纤维/特种纤维）` };
}

function mapMaterialColumns(headerRow: unknown[]): {
  map: Partial<Record<MaterialColumnKey, number>>;
  warnings: string[];
  error?: string;
} {
  const candidates = new Map<MaterialColumnKey, Array<{ index: number; priority: number; rawHeader: string }>>();
  for (let i = 0; i < headerRow.length; i++) {
    const hit = matchMaterialHeaderCell(headerRow[i]);
    if (!hit) continue;
    const rawHeader = cellText(headerRow[i]);
    const list = candidates.get(hit.key) ?? [];
    list.push({ index: i, priority: hit.priority, rawHeader });
    candidates.set(hit.key, list);
  }
  const REQUIRED_MATERIAL_KEYS = new Set<MaterialColumnKey>(['name', 'fiberKey', 'pricePerKg']);
  const map: Partial<Record<MaterialColumnKey, number>> = {};
  const warnings: string[] = [];
  const duplicateRequiredErrors: string[] = [];
  for (const [key, list] of candidates.entries()) {
    list.sort((a, b) => a.priority - b.priority || a.index - b.index);
    const primary = list[0];
    map[key] = primary.index;
    if (list.length > 1) {
      if (REQUIRED_MATERIAL_KEYS.has(key)) {
        const allHeaders = list.map(item => item.rawHeader).join(listSep());
        duplicateRequiredErrors.push(
          ui`必需列「${uiText(MATERIAL_COLUMN_LABELS[key])}」同时匹配到多列（${allHeaders}），请保留唯一一列`,
        );
      } else {
        const ignoredHeaders = list.slice(1).map(item => item.rawHeader).join(listSep());
        warnings.push(
          ui`表头重复命中「${uiText(MATERIAL_COLUMN_LABELS[key])}」，已优先采用「${primary.rawHeader}」并忽略「${ignoredHeaders}」`,
        );
      }
    }
  }
  if (duplicateRequiredErrors.length) {
    return { map, warnings, error: duplicateRequiredErrors.join('；') };
  }
  const missing: string[] = [];
  if (map.name === undefined) missing.push(uiText('原料名称'));
  if (map.fiberKey === undefined) missing.push(uiText('纤维归类键'));
  if (map.pricePerKg === undefined) missing.push(uiText('含税单价(CNY/kg)'));
  if (missing.length) {
    return { map, warnings, error: ui`缺少必需列：${missing.join(listSep())}。请先下载标准模板核对表头` };
  }
  return { map, warnings };
}

function findExistingMaterial(
  existing: readonly FabricCostMaterial[],
  name: string,
  fiberKey: string,
  spec: string,
): FabricCostMaterial | undefined {
  const normName = normalizeLookupText(name);
  const normKey = fiberKey.trim().toLowerCase();
  const normSpec = normalizeLookupText(spec);

  return existing.find(
    m =>
      normalizeLookupText(m.name) === normName &&
      m.fiberKey.trim().toLowerCase() === normKey &&
      normalizeLookupText(m.spec || '') === normSpec,
  );
}

/** 按原料参考价导入必需表头命中程度为工作表打分（自动扫描前 30 行，用于多 Sheet 工作簿自动探测）。 */
export function scoreFabricMaterialSheet(matrix: unknown[][]): number {
  const headerIndex = detectMaterialHeaderRowIndex(matrix);
  if (headerIndex < 0) return 0;
  const headerRow = matrix[headerIndex];
  const seen = new Set<MaterialColumnKey>();
  let duplicatePenalty = 0;
  for (const cell of headerRow) {
    const hit = matchMaterialHeaderCell(cell);
    if (!hit) continue;
    if (seen.has(hit.key)) {
      duplicatePenalty += 10;
      continue;
    }
    seen.add(hit.key);
  }
  let reqHits = 0;
  for (const k of MATERIAL_REQUIRED_COLUMN_KEYS) {
    if (seen.has(k)) reqHits++;
  }
  if (reqHits === 0) return 0;
  const optHits = seen.size - reqHits;
  const hasData = matrix.slice(headerIndex + 1).some(r => r.some(cell => cellText(cell) !== ''));
  const score =
    reqHits * 100 +
    (reqHits === MATERIAL_REQUIRED_COLUMN_KEYS.length ? 500 : 0) +
    optHits * 10 +
    (hasData ? 50 : 0) -
    duplicatePenalty;
  return Math.max(1, score);
}

function isFabricMaterialSummaryRow(cells: unknown[], map: Partial<Record<MaterialColumnKey, number>>): boolean {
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
  const hasRealDetail = (key: MaterialColumnKey) => {
    const idx = map[key];
    return idx !== undefined && idx !== firstIdx && cellText(cells[idx]) !== '';
  };
  return !hasRealDetail('name') && !hasRealDetail('fiberKey') && !hasRealDetail('spec');
}

/** 确定性解析并校验原料参考价导入表格（自动扫描前 30 行定位表头，重复列降级为告警优先保留主列）。 */
export function parseFabricMaterialImportRows(
  matrix: unknown[][],
  existingMaterials: readonly FabricCostMaterial[],
): FabricMaterialImportParseResult {
  const empty = (
    fatalError: string,
    skippedSummaryRows = 0,
    warnings: string[] = [],
    detectedHeaderRow = 0,
  ): FabricMaterialImportParseResult => ({
    rows: [],
    validRows: [],
    invalidRows: [],
    skippedSummaryRows,
    fatalError,
    warnings,
    detectedHeaderRow,
  });

  if (!matrix.length) return empty(uiText('表格为空，请至少填写一条原料参考价'));
  const headerIndex = detectMaterialHeaderRowIndex(matrix);
  if (headerIndex < 0) return empty(uiText('表格为空，请至少填写一条原料参考价'));
  const detectedHeaderRow = headerIndex + 1;

  const { map, warnings, error: headerError } = mapMaterialColumns(matrix[headerIndex]);
  if (headerError) return empty(headerError, 0, warnings, detectedHeaderRow);

  const dataSlice = matrix.slice(headerIndex + 1);
  const entries: Array<{ rowNumber: number; cells: unknown[] }> = [];
  let skippedSummaryRows = 0;
  for (let i = 0; i < dataSlice.length; i++) {
    const cells = dataSlice[i] ?? [];
    if (!cells.some(cell => cellText(cell) !== '')) continue;
    if (isFabricMaterialSummaryRow(cells, map)) {
      skippedSummaryRows++;
      continue;
    }
    entries.push({ rowNumber: headerIndex + i + 2, cells });
  }
  if (!entries.length) return empty(uiText('表格中没有数据行，请至少填写一条原料参考价'), skippedSummaryRows, warnings, detectedHeaderRow);
  if (entries.length > MATERIAL_IMPORT_MAX_ROWS) {
    return empty(
      ui`单次最多导入 ${MATERIAL_IMPORT_MAX_ROWS} 条原料参考价（当前 ${entries.length} 条）`,
      skippedSummaryRows,
      warnings,
      detectedHeaderRow,
    );
  }

  const getCell = (cells: unknown[], key: MaterialColumnKey): unknown => {
    const idx = map[key];
    return idx === undefined ? '' : cells[idx];
  };

  const seenKeys = new Map<string, number>();
  const seenExistingIds = new Map<string, number>();
  const rows: ParsedFabricMaterialRow[] = [];

  for (const { rowNumber, cells } of entries) {
    const errors: string[] = [];
    let isDuplicateInFile = false;
    const name = cellText(getCell(cells, 'name'));
    const spec = cellText(getCell(cells, 'spec'));
    const fiberKeyRaw = cellText(getCell(cells, 'fiberKey'));
    const fiberKey = fiberKeyRaw.toLowerCase();
    const specialRes = parseSpecialFiberFlag(getCell(cells, 'isSpecialFiber'));
    if (specialRes.error) errors.push(specialRes.error);

    const priceRes = parseSpreadsheetNumber(getCell(cells, 'pricePerKg'), '含税单价');
    if (priceRes.error) errors.push(priceRes.error);
    else if (priceRes.value === null) errors.push(uiText('缺少含税单价(CNY/kg)'));

    const rawNote = cellText(getCell(cells, 'note'));

    const existing =
      name && fiberKey ? findExistingMaterial(existingMaterials, name, fiberKey, spec) : undefined;
    // 更新已有原料且本次备注留空时，明确保留原备注，避免静默清空。
    const effectiveNote = rawNote || existing?.note || '';

    if (name && fiberKey) {
      const dedupeKey = `${normalizeLookupText(name)}::${fiberKey}::${normalizeLookupText(spec)}`;
      const prevRow = seenKeys.get(dedupeKey);
      if (prevRow !== undefined) {
        isDuplicateInFile = true;
        errors.push(ui`与第 ${prevRow} 行原料重复`);
      } else {
        seenKeys.set(dedupeKey, rowNumber);
      }
    }
    if (existing) {
      const prevExistingRow = seenExistingIds.get(existing.id);
      if (prevExistingRow !== undefined && !isDuplicateInFile) {
        errors.push(ui`与第 ${prevExistingRow} 行命中同一条已有原料记录`);
      } else if (prevExistingRow === undefined) {
        seenExistingIds.set(existing.id, rowNumber);
      }
    }

    let payload: FabricCostMaterialInput | null = null;
    if (errors.length === 0 && priceRes.value !== null) {
      const candidate: FabricCostMaterialInput = {
        ...(existing ? { id: existing.id } : {}),
        name,
        ...(spec ? { spec } : {}),
        fiberKey,
        isSpecialFiber: specialRes.value,
        pricePerKg: priceRes.value,
        ...(effectiveNote ? { note: effectiveNote } : {}),
      };
      try {
        const normalized = normalizeFabricCostMaterialInput(candidate);
        payload = {
          ...(normalized.id ? { id: normalized.id } : {}),
          name: normalized.name,
          ...(normalized.spec ? { spec: normalized.spec } : {}),
          fiberKey: normalized.fiberKey,
          isSpecialFiber: !!normalized.isSpecialFiber,
          pricePerKg: normalized.pricePerKg,
          ...(normalized.note ? { note: normalized.note } : {}),
        };
      } catch (e) {
        errors.push(e instanceof FabricCostError || e instanceof Error ? uiText(e.message) : uiText('原料参数无效'));
      }
    }

    rows.push({
      rowNumber,
      name,
      spec,
      fiberKey,
      isSpecialFiber: specialRes.value,
      pricePerKg: priceRes.value,
      note: effectiveNote,
      action: existing ? 'update' : 'create',
      ...(existing ? { existingId: existing.id } : {}),
      errors,
      valid: errors.length === 0 && payload !== null,
      payload,
    });
  }

  return {
    rows,
    validRows: rows.filter(r => r.valid),
    invalidRows: rows.filter(r => !r.valid),
    skippedSummaryRows,
    fatalError: '',
    warnings,
    detectedHeaderRow,
  };
}

/** 生成标准原料参考价批量导入 `.xlsx` 模板（按需动态加载 `xlsx`，仅含合成占位示例，严格零泄露）。 */
export async function buildFabricMaterialTemplateWorkbook(): Promise<Uint8Array> {
  const XLSX = await import('xlsx');
  const sampleRows: Array<Array<string | number>> = [
    [...MATERIAL_TEMPLATE_HEADERS],
    ['合成纤维A', '示例规格 60S', 'fiber_a', '否', 100, '示例常规纤维'],
    ['合成特种纤维B', '示例规格 26S', 'fiber_b', '是', 480, '示例特种纤维'],
  ];

  const guideRows: Array<Array<string>> = [
    ['列名', '是否必填', '填写说明'],
    ['原料名称', '必填', '原料显示名称，最多 120 字；若与现有原料的名称+纤维键+规格一致则自动更新单价'],
    ['规格', '选填', '如支数、等级或纤度，最多 120 字'],
    ['纤维归类键', '必填', '小写字母、数字、下划线或短横线组成（如 fiber_a），用于匹配核价标准用毛率'],
    ['特种纤维', '选填', '填「是」或「否」（也可填 特种纤维 / 常规纤维），留空默认为否'],
    ['含税单价(CNY/kg)', '必填', '大于 0 的人民币含税单价，最多 4 位小数'],
    ['备注', '选填', '最多 500 字'],
  ];

  const wb = XLSX.utils.book_new();
  const dataSheet = XLSX.utils.aoa_to_sheet(sampleRows);
  dataSheet['!cols'] = [
    { wch: 18 },
    { wch: 16 },
    { wch: 16 },
    { wch: 10 },
    { wch: 18 },
    { wch: 24 },
  ];
  const guideSheet = XLSX.utils.aoa_to_sheet(guideRows);
  guideSheet['!cols'] = [{ wch: 18 }, { wch: 10 }, { wch: 56 }];
  XLSX.utils.book_append_sheet(wb, dataSheet, '原料参考价');
  XLSX.utils.book_append_sheet(wb, guideSheet, '填写说明');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Uint8Array(out);
}

/** 触发下载标准原料参考价批量导入模板 `.xlsx`。 */
export async function downloadFabricMaterialTemplate() {
  const bytes = await buildFabricMaterialTemplateWorkbook();
  const blob = new Blob([bytes as unknown as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  downloadGeneratedBlob(blob, '原料参考价批量导入模板.xlsx');
  return blob;
}
