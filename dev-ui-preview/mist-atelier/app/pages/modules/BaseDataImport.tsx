import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 基础资料批量导入：下载模板 → 选择 Excel/CSV → 预览 → 整批导入（任何一行不通过则不导入）。 */
import React from 'react';
import { FileSpreadsheet, Sparkles, Upload } from 'lucide-react';
import { View } from '../../../../../types';
import { Banner, Button, Drawer, Select } from '../../../../../components/mist';
import { MIST_IMPORT_FIELDS, MIST_IMPORT_KIND_LABEL, MIST_IMPORT_MAX_ROWS, mistImportHeaderMatch, mistImportPermission, type MistImportKind } from '../../../../../server/src/shared/mistImport';
import { useOptionalNav } from '../../nav';
import { handoffToFreshXiaozhuConversation, stableAssistantStorageScope, useAssistantConversation } from '../../runtime/assistantConversation';
import { useOptionalMistSession } from '../../runtime/auth';
import { downloadGeneratedBlob, sanitizeExportFilename } from '../../runtime/exportRequests';
import {
  decodeCsvBytes,
  detectSpreadsheetHeaderRow,
  inferSpreadsheetDateOrder,
  parseSpreadsheetDate,
  parseSpreadsheetWorkbook,
  readBrowserSpreadsheetFile,
  type ParseSpreadsheetDateOptions,
} from '../../runtime/orderExcelImport';
import { useMistWorkspace } from '../../runtime/workspace';
import { useUnsavedGuard } from '../modules/useUnsavedGuard';
import { useRevisionLock, validRevision, type RevisionLockSnapshot } from './useRevisionLock';

export { decodeCsvBytes };

export type ImportDateIssue = {
  row: number;
  field: string;
  label: string;
  raw: unknown;
  value: string;
  message: string;
};

type MappedBaseColumn = {
  header: string;
  key: string;
  label: string;
};

type Parsed = {
  rows: Array<Record<string, string>>;
  detectedHeaderRow: number;
  mapped: MappedBaseColumn[];
  ignored: string[];
  missing: string[];
  duplicateRequiredErrors: string[];
  duplicateWarnings: string[];
  invalidDates: ImportDateIssue[];
  file: string;
  date1904?: boolean;
  dateOrder?: ParseSpreadsheetDateOptions['dateOrder'];
  sheetNames?: string[];
  activeSheet?: string;
  selectSheet?: (name: string) => unknown[][];
  sheets?: Record<string, unknown[][]>;
};

const IMPORT_DATE_KEYS: Record<MistImportKind, ReadonlySet<string>> = {
  customer: new Set(['since']),
  supplier: new Set(),
  product: new Set(),
  openingReceivable: new Set(['issuedAt', 'due']),
  openingPayable: new Set(['invoiceDate', 'due']),
};

function formatNumberCell(value: number): string {
  if (!Number.isFinite(value)) return '';
  return Number.isSafeInteger(value) ? String(value) : String(Number(value.toPrecision(12)));
}

function formatDateInstance(value: Date): string {
  if (!Number.isFinite(value.getTime())) return '';
  return `${String(value.getFullYear()).padStart(4, '0')}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

const cell = (value: unknown): string => {
  if (value == null) return '';
  if (value instanceof Date) return formatDateInstance(value);
  if (typeof value === 'number') return formatNumberCell(value);
  if (typeof value === 'string') return value.replace(/^\uFEFF/, '').trim();
  return String(value).trim();
};

function dateCell(value: unknown, label: string, options: ParseSpreadsheetDateOptions = {}): { value: string; error?: string } {
  if (value == null || value === '') return { value: '' };
  if (typeof value === 'string' && value.replace(/^\uFEFF/, '').trim() === '') return { value: '' };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return { value: String(value), error: ui`${uiText(label)}日期数值无效` };
    }
    const res = parseSpreadsheetDate(Number.isSafeInteger(value) ? value : Number(value.toPrecision(12)), label, options);
    if (res.error) {
      return { value: res.value || String(value), error: res.error };
    }
    return { value: res.value };
  }
  const res = parseSpreadsheetDate(value, label, options);
  if (res.error) {
    const fallback =
      value instanceof Date
        ? 'Invalid Date'
        : typeof value === 'string'
          ? value.replace(/^\uFEFF/, '').trim()
          : String(value).trim();
    return { value: res.value || fallback || String(value), error: res.error };
  }
  return { value: res.value };
}

function localizeImportDetail(detail: string, sep: string): string {
  const trimmed = detail.trim();
  if (!trimmed) return detail;
  const missingMatch = /^(.+)未填写$/.exec(trimmed);
  if (missingMatch) {
    const translatedFields = missingMatch[1]
      .split('、')
      .map(item => uiText(item.trim()))
      .join(sep);
    return ui`${translatedFields}未填写`;
  }
  const dateMatch = /^(.+)须为 YYYY-MM-DD$/.exec(trimmed);
  if (dateMatch) {
    return ui`${uiText(dateMatch[1].trim())}须为 YYYY-MM-DD`;
  }
  const nonNegNumMatch = /^(.+)须为非负数字$/.exec(trimmed);
  if (nonNegNumMatch) {
    return ui`${uiText(nonNegNumMatch[1].trim())}须为非负数字`;
  }
  const nonNegIntMatch = /^(.+)须为非负整数$/.exec(trimmed);
  if (nonNegIntMatch) {
    return ui`${uiText(nonNegIntMatch[1].trim())}须为非负整数`;
  }
  return uiText(trimmed);
}

/** 逐行本地化基础资料导入报错（避免将多行动态校验汇总整块裸传 uiText 导致英文界面漏翻）。 */
export function formatBaseDataImportError(raw: string): string {
  const sep = interfaceLocale() === 'en-US' ? ', ' : '、';
  return raw
    .split('\n')
    .map(line => {
      const trimmed = line.trim();
      if (!trimmed) return '';
      const headerMatch = /^导入未执行，共 (\d+) 行不通过（行号按表格计，第 1 行为表头）：$/.exec(trimmed);
      if (headerMatch) {
        return ui`导入未执行，共 ${headerMatch[1]} 行不通过（行号按表格计，第 1 行为表头）：`;
      }
      const moreMatch = /^……另有 (\d+) 行$/.exec(trimmed);
      if (moreMatch) {
        return ui`……另有 ${moreMatch[1]} 行`;
      }
      const rowMatch = /^第 (\d+) 行：([\s\S]+)$/.exec(trimmed);
      if (rowMatch) {
        return ui`第 ${rowMatch[1]} 行：${localizeImportDetail(rowMatch[2], sep)}`;
      }
      return localizeImportDetail(trimmed, sep);
    })
    .join('\n');
}

function detectBaseDataHeaderRow(kind: MistImportKind, table: unknown[][]): number {
  const requiredKeys = new Set(MIST_IMPORT_FIELDS[kind].filter(f => f.required).map(f => f.key));
  return detectSpreadsheetHeaderRow(table, raw => {
    const hit = mistImportHeaderMatch(kind, cell(raw));
    if (!hit) return undefined;
    return { key: hit.key, required: requiredKeys.has(hit.key) };
  });
}

/** 按基础资料必填列命中程度为工作表打分（自动扫描前 30 行，用于多 Sheet 工作簿自动探测）。 */
function scoreBaseDataSheet(kind: MistImportKind, table: unknown[][]): number {
  const headerIndex = detectBaseDataHeaderRow(kind, table);
  if (headerIndex < 0) return 0;
  const header = table[headerIndex] ?? [];
  const keys = new Set(header.map(h => mistImportHeaderMatch(kind, cell(h))?.key).filter((k): k is string => Boolean(k)));
  if (!keys.size) return 0;
  const requiredFields = MIST_IMPORT_FIELDS[kind].filter(f => f.required);
  const reqHits = requiredFields.filter(f => keys.has(f.key)).length;
  const optHits = keys.size - reqHits;
  const hasData = table.slice(headerIndex + 1).some(r => r.some(v => cell(v) !== ''));
  return reqHits * 100 + (requiredFields.length > 0 && reqHits === requiredFields.length ? 500 : 0) + optHits * 10 + (hasData ? 50 : 0);
}

/** 把表格（自动扫描前 30 行定位表头）解析为导入行；空行跳过并保留原行号，非法日期绝不静默清空。 */
export function parseImportTable(
  kind: MistImportKind,
  table: unknown[][],
  file = '',
  options: { date1904?: boolean } = {},
): Parsed {
  const headerIndex = detectBaseDataHeaderRow(kind, table);
  const detectedHeaderRow = headerIndex >= 0 ? headerIndex + 1 : 0;
  const header = headerIndex >= 0 ? table[headerIndex] ?? [] : [];
  const body = headerIndex >= 0 ? table.slice(headerIndex + 1) : [];
  const fieldByKey = new Map(MIST_IMPORT_FIELDS[kind].map(f => [f.key, f.label]));
  const sep = interfaceLocale() === 'en-US' ? ', ' : '、';

  const candidates = new Map<string, Array<{ col: number; priority: number; rawHeader: string }>>();
  const ignored: string[] = [];
  for (let i = 0; i < header.length; i++) {
    const rawHeader = cell(header[i]);
    if (!rawHeader) continue;
    const hit = mistImportHeaderMatch(kind, rawHeader);
    if (!hit) {
      ignored.push(rawHeader);
      continue;
    }
    const list = candidates.get(hit.key) ?? [];
    list.push({ col: i, priority: hit.priority, rawHeader });
    candidates.set(hit.key, list);
  }

  const requiredKeySet = new Set(MIST_IMPORT_FIELDS[kind].filter(f => f.required).map(f => f.key));
  const keys: Array<string | undefined> = new Array(header.length).fill(undefined);
  const mapped: MappedBaseColumn[] = [];
  const duplicateRequiredErrors: string[] = [];
  const duplicateWarnings: string[] = [];
  for (const [key, list] of candidates.entries()) {
    list.sort((a, b) => a.priority - b.priority || a.col - b.col);
    const primary = list[0];
    keys[primary.col] = key;
    const fieldLabel = fieldByKey.get(key) ?? key;
    mapped.push({ header: primary.rawHeader, key, label: fieldLabel });
    if (list.length > 1) {
      if (requiredKeySet.has(key)) {
        const allHeaders = list.map(item => item.rawHeader).join(sep);
        duplicateRequiredErrors.push(
          ui`必需列「${uiText(fieldLabel)}」同时匹配到多列（${allHeaders}），请保留唯一一列`,
        );
      } else {
        const extraHeaders = list.slice(1).map(item => item.rawHeader).join(sep);
        duplicateWarnings.push(
          ui`表头重复命中「${uiText(fieldLabel)}」，已优先采用「${primary.rawHeader}」并忽略「${extraHeaders}」`,
        );
      }
    }
  }
  mapped.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));

  const matchedKeySet = new Set(candidates.keys());
  const missing = MIST_IMPORT_FIELDS[kind].filter(f => f.required && !matchedKeySet.has(f.key)).map(f => f.label);
  const dateKeys = IMPORT_DATE_KEYS[kind];
  const dateSamples: unknown[] = [];
  if (dateKeys.size > 0) {
    for (const line of body) {
      keys.forEach((key, i) => {
        if (key && dateKeys.has(key)) dateSamples.push(line?.[i]);
      });
    }
  }
  const dateOpts: ParseSpreadsheetDateOptions = {
    date1904: Boolean(options.date1904),
    dateOrder: inferSpreadsheetDateOrder(dateSamples),
  };

  const invalidDates: ImportDateIssue[] = [];
  const rows = body.flatMap((line, index) => {
    const rowNumber = headerIndex + index + 2;
    const row: Record<string, string> = {};
    const rowDateIssues: ImportDateIssue[] = [];
    keys.forEach((key, i) => {
      if (!key) return;
      const raw = line?.[i];
      if (dateKeys.has(key)) {
        const fieldLabel = fieldByKey.get(key) ?? key;
        const parsedDate = dateCell(raw, fieldLabel, dateOpts);
        row[key] = parsedDate.value;
        if (parsedDate.error) {
          rowDateIssues.push({
            row: rowNumber,
            field: key,
            label: fieldLabel,
            raw,
            value: parsedDate.value,
            message: parsedDate.error,
          });
        }
      } else {
        row[key] = cell(raw);
      }
    });
    if (!Object.values(row).some(Boolean)) return [];
    invalidDates.push(...rowDateIssues);
    return [{ ...row, __row: String(rowNumber) }];
  });
  return {
    rows,
    detectedHeaderRow,
    mapped,
    ignored,
    missing,
    duplicateRequiredErrors,
    duplicateWarnings,
    invalidDates,
    file,
    date1904: Boolean(options.date1904),
    dateOrder: dateOpts.dateOrder,
  };
}

export async function downloadBaseDataTemplate(kind: MistImportKind) {
  const XLSX = await import('xlsx');
  const fields = MIST_IMPORT_FIELDS[kind];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([fields.map(f => f.label + (f.required ? '*' : ''))]), MIST_IMPORT_KIND_LABEL[kind]);
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['列名', '必填', '说明', '示例'], ...fields.map(f => [f.label, f.required ? '是' : '', f.hint || '', f.example])]), '填写说明');
  const out = XLSX.write(book, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const blob = new Blob([new Uint8Array(out)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const filename = sanitizeExportFilename(`${MIST_IMPORT_KIND_LABEL[kind]}导入模板.xlsx`, '导入模板.xlsx');
  downloadGeneratedBlob(blob, filename);
  return blob;
}

export async function readImportFile(kind: MistImportKind, file: File): Promise<Parsed> {
  const content = await readBrowserSpreadsheetFile(file);
  const wb = await parseSpreadsheetWorkbook(content, file.name, {
    cellDates: false,
    scoreSheet: matrix => scoreBaseDataSheet(kind, matrix),
  });
  const parsed = parseImportTable(kind, wb.matrix, file.name, { date1904: wb.date1904 });
  return {
    ...parsed,
    sheetNames: wb.sheetNames,
    activeSheet: wb.activeSheet,
    selectSheet: wb.selectSheet,
    sheets: wb.sheets,
  };
}

export function BaseDataImportButton({ kind, disabled, label: buttonLabel = '批量导入' }: { kind: MistImportKind; disabled?: boolean; label?: string }) {
  const locale = useInterfaceLanguage();
  const sep = locale === 'en-US' ? ', ' : '、';
  const workspace = useMistWorkspace();
  const session = useOptionalMistSession();
  const nav = useOptionalNav();
  const [open, setOpen] = React.useState(false), [parsed, setParsed] = React.useState<Parsed | null>(null), [lastFile, setLastFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState(false), [downloading, setDownloading] = React.useState(false), [error, setError] = React.useState(''), [doneCount, setDoneCount] = React.useState<number | null>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const submitRef = React.useRef(false);
  const lastErrorRef = React.useRef('');
  const opEpochRef = React.useRef(0);
  const chooseEpochRef = React.useRef(0);
  const downloadEpochRef = React.useRef(0);
  const importLockRef = React.useRef<RevisionLockSnapshot | null>(null);
  const mountedRef = React.useRef(true);
  const workspaceId = workspace.workspace?.id;
  const scopeKey = `${session?.sessionKey ?? ''}:${session?.user?.id ?? ''}:${workspaceId ?? ''}`;
  const scopeKeyRef = React.useRef(scopeKey);
  const aiScope = `${session?.sessionKey ?? ''}:${workspaceId ?? ''}`;
  const revLock = useRevisionLock(scopeKey, validRevision(workspace.workspace?.revision), () => {
    importLockRef.current = null;
  }, workspace.getLiveRevision);
  const [parsing, setParsing] = React.useState(false);
  const isRowScoped = Array.isArray(workspace.workspace?.access?.manageableCustomerIds);
  const isOpeningKind = kind === 'openingReceivable' || kind === 'openingPayable';
  const canImport = (!session || session.hasPermission(mistImportPermission(kind))) && !(isOpeningKind && isRowScoped);
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const canAdminRelations = !session || session.hasPermission('relations:admin');
  const canAdminRisk = !session || session.hasPermission('risk:admin');
  const canWriteProductCost = !session
    || session.hasPermission('procurement:write')
    || session.hasPermission('reports:admin')
    || session.hasPermission('pricing:read')
    || session.hasPermission('sensitive:cost');
  const canImportRef = React.useRef(canImport);
  canImportRef.current = canImport;
  const wsLocked = Boolean(workspace.saving || workspace.pending || workspace.pendingCreate);
  const unsaved = useUnsavedGuard({ dirty: open && canImport && !!parsed && doneCount === null && !busy && !wsLocked });
  const aiStorageScope = stableAssistantStorageScope(session?.user?.id != null ? String(session.user.id) : '', workspaceId);
  const conversation = useAssistantConversation(aiScope, aiStorageScope);
  const canAiChat = Boolean(session?.hasPermission?.('ai:chat') && (!session.canAccessView || session.canAccessView(View.Assistant)) && nav?.go);
  React.useEffect(() => {
    if (!canImport && !busy && !submitRef.current && !workspace.saving) {
      unsaved.release();
      setOpen(false);
      setParsed(null);
    }
  }, [canImport, busy, workspace.saving]);
  const clearDrawerError = React.useCallback(() => {
    const previousError = lastErrorRef.current;
    lastErrorRef.current = '';
    setError('');
    if (previousError) {
      workspace.dismissError?.(previousError);
    }
  }, [workspace.dismissError]);
  React.useEffect(() => {
    if (scopeKeyRef.current === scopeKey) return;
    scopeKeyRef.current = scopeKey;
    opEpochRef.current++;
    chooseEpochRef.current++;
    downloadEpochRef.current++;
    submitRef.current = false;
    importLockRef.current = null;
    lastErrorRef.current = '';
    unsaved.release();
    setOpen(false);
    setParsed(null);
    setLastFile(null);
    setError('');
    setDoneCount(null);
    setBusy(false);
    setDownloading(false);
    setParsing(false);
  }, [scopeKey]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opEpochRef.current++;
      chooseEpochRef.current++;
      downloadEpochRef.current++;
      submitRef.current = false;
    };
  }, []);
  const label = MIST_IMPORT_KIND_LABEL[kind], fields = MIST_IMPORT_FIELDS[kind];
  const closeImmediately = () => {
    chooseEpochRef.current++;
    importLockRef.current = null;
    unsaved.release();
    setOpen(false);
    setParsed(null);
    setLastFile(null);
    setParsing(false);
    clearDrawerError();
    setDoneCount(null);
  };
  const close = () => {
    if (busy || submitRef.current) return;
    unsaved.guard(closeImmediately);
  };
  const handoffToXiaozhu = () => {
    if (!canAiChat || !lastFile || busy || submitRef.current || !nav?.go) return;
    const sheetNote = parsed?.activeSheet ? `（工作表：${parsed.activeSheet}）` : '';
    const missingNote = parsed?.missing.length ? `常规导入缺少必需列：${parsed.missing.join('、')}。` : '';
    const prompt = locale === 'en-US'
      ? `Please parse the attached ${uiText(label)} import spreadsheet "${lastFile.name}"${parsed?.activeSheet ? ` (sheet: ${parsed.activeSheet})` : ''}, map its columns to Bambook fields, and summarize the rows for my confirmation without directly writing records.`
      : `请帮我解析附件中的${label}导入表格「${lastFile.name}」${sheetNote}。${missingNote}请提取对应字段并整理为核对清单供我确认，不要跳过确认直接写入。`;
    const res = handoffToFreshXiaozhuConversation({
      conversation,
      storageScope: aiStorageScope,
      question: prompt,
      files: [lastFile],
      go: nav.go,
    });
    if (!res.ok) {
      setError(uiText(res.error));
      return;
    }
    chooseEpochRef.current++;
    importLockRef.current = null;
    unsaved.release();
    setOpen(false);
    setParsed(null);
    setLastFile(null);
    setParsing(false);
    clearDrawerError();
    setDoneCount(null);
  };
  const handleDownloadTemplate = async () => {
    if (downloading) return;
    const boundScope = scopeKeyRef.current;
    const token = ++downloadEpochRef.current;
    setDownloading(true);
    clearDrawerError();
    try {
      await downloadBaseDataTemplate(kind);
    } catch (problem) {
      if (mountedRef.current && downloadEpochRef.current === token && scopeKeyRef.current === boundScope) {
        setError(problem instanceof Error && problem.message ? problem.message : '模板下载失败');
      }
    } finally {
      if (mountedRef.current && downloadEpochRef.current === token && scopeKeyRef.current === boundScope) {
        setDownloading(false);
      }
    }
  };
  const choose = async (file?: File) => {
    if (!file) return;
    const boundScope = scopeKeyRef.current;
    const token = ++chooseEpochRef.current;
    setLastFile(file);
    setParsing(true);
    setParsed(null);
    importLockRef.current = null;
    clearDrawerError(); setDoneCount(null);
    try {
      const next = await readImportFile(kind, file);
      if (!mountedRef.current || chooseEpochRef.current !== token || scopeKeyRef.current !== boundScope) return;
      importLockRef.current = revLock.capture();
      unsaved.restore();
      setParsed(next);
    } catch (problem) {
      if (!mountedRef.current || chooseEpochRef.current !== token || scopeKeyRef.current !== boundScope) return;
      setParsed(null);
      setError(problem instanceof Error ? problem.message : '文件读取失败');
    } finally {
      if (mountedRef.current && chooseEpochRef.current === token && scopeKeyRef.current === boundScope) {
        setParsing(false);
      }
    }
  };
  const importPermBlock = React.useMemo(() => {
    if (!parsed?.rows.length) return '';
    if (kind === 'product') {
      if (!canReadSuppliers && parsed.rows.some(row => Boolean((row.supplier || '').trim() || (row.supplierCode || '').trim()))) {
        return uiText('表格包含供应商或供应商产品编码，当前账号缺少供应商查看权限');
      }
      if (!canWriteProductCost && parsed.rows.some(row => {
        const raw = (row.cost || '').replace(/,/g, '').trim();
        return raw !== '' && !/^0+(?:\.0+)?$/.test(raw);
      })) {
        return uiText('表格包含非零成本单价，当前账号缺少产品成本维护权限');
      }
    }
    if (kind === 'customer') {
      if (isRowScoped) {
        const manageable = new Set(workspace.workspace?.access?.manageableCustomerIds ?? []);
        const existingByCode = new Map(
          (workspace.state?.customers ?? [])
            .filter(c => typeof c.code === 'string' && c.code.trim())
            .map(c => [c.code.trim().toLowerCase(), c.id]),
        );
        if (parsed.rows.some(row => {
          const code = (row.code || '').trim().toLowerCase();
          if (!code) return false;
          const existingId = existingByCode.get(code);
          return Boolean(existingId && !manageable.has(existingId));
        })) {
          return uiText('表格包含当前业务范围外的既有客户编码，不能通过批量导入修改');
        }
      }
      if (!canAdminRelations && parsed.rows.some(row => Boolean((row.grade || '').trim()))) {
        return uiText('表格包含客户等级，当前账号缺少客户管理权限');
      }
      if (!canAdminRisk && parsed.rows.some(row => {
        const raw = (row.creditLimit || '').replace(/,/g, '').trim();
        return raw !== '' && !/^0+(?:\.0+)?$/.test(raw);
      })) {
        return uiText('表格包含非零信用额度，当前账号缺少风控管理权限');
      }
    }
    return '';
  }, [kind, parsed, isRowScoped, workspace.workspace?.access?.manageableCustomerIds, workspace.state?.customers, canReadSuppliers, canWriteProductCost, canAdminRelations, canAdminRisk]);
  const blocked = !canImport
    ? uiText('当前账号没有批量导入权限')
    : parsing
      ? uiText('正在处理')
      : !parsed
        ? uiText('请先选择文件')
        : parsed.duplicateRequiredErrors.length
          ? parsed.duplicateRequiredErrors.join('；')
          : parsed.missing.length
            ? ui`缺少必填列：${parsed.missing.map(name => uiText(name)).join(sep)}`
            : !parsed.rows.length
              ? uiText('文件没有数据行')
              : parsed.rows.length > MIST_IMPORT_MAX_ROWS
                ? ui`一次最多 ${MIST_IMPORT_MAX_ROWS} 行，请分批`
                : parsed.invalidDates.length > 0
                  ? ui`存在 ${parsed.invalidDates.length} 处无效日期，请修正后重新导入`
                  : importPermBlock
                    ? importPermBlock
                    : busy || wsLocked
                      ? uiText('正在处理')
                      : '';
  const submit = async () => {
    if (!canImportRef.current) { setError(uiText('当前账号没有批量导入权限')); return; }
    if (submitRef.current || blocked || !parsed) return;
    const token = ++opEpochRef.current;
    submitRef.current = true;
    setBusy(true); clearDrawerError();
    try {
      const cmd = kind === 'openingReceivable'
        ? { type: 'opening.receivable.import' as const, payload: { rows: parsed.rows } }
        : kind === 'openingPayable'
          ? { type: 'opening.payable.import' as const, payload: { rows: parsed.rows } }
          : { type: 'market.import' as const, payload: { kind, rows: parsed.rows } };
      const snap = importLockRef.current;
      const expectedRevision = snap?.expectedRevision;
      const runOpts = expectedRevision !== undefined ? { expectedRevision } : undefined;
      const receipt = await (runOpts ? workspace.run(cmd, runOpts) : workspace.run(cmd));
      if (snap) revLock.recordReceipt(expectedRevision, receipt, snap.scope, snap.epoch);
      if (!mountedRef.current || opEpochRef.current !== token) return;
      const count = (receipt as { result?: { imported?: number } })?.result?.imported ?? parsed.rows.length;
      importLockRef.current = null;
      unsaved.release();
      setDoneCount(count); setParsed(null);
    } catch (problem) {
      if (mountedRef.current && opEpochRef.current === token) {
        if (importLockRef.current) {
          revLock.refreshOnConflict(importLockRef.current, problem);
        }
        const message = problem instanceof Error ? problem.message : '导入未完成';
        setError(message);
        const isPending = Boolean((problem as { mistPendingCommand?: unknown })?.mistPendingCommand);
        const status = (problem as { status?: unknown })?.status;
        const isConfirmedClientRejection = typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429;
        if (!isPending && isConfirmedClientRejection) {
          lastErrorRef.current = message;
          workspace.dismissError?.(message);
        }
      }
    } finally {
      if (opEpochRef.current === token) { submitRef.current = false; setBusy(false); }
    }
  };
  const invalidDateLines = parsed?.invalidDates.slice(0, 30).map(item => {
    const localizedMsg = dateCell(item.raw, item.label, { date1904: parsed.date1904, dateOrder: parsed.dateOrder }).error || item.message;
    return ui`第 ${item.row} 行：${localizedMsg}`;
  }) ?? [];
  const preview = parsed?.rows.slice(0, 5) || [], shown = fields.filter(f => preview.some(r => r[f.key])).slice(0, 6);
  const showStructuredDiagnostics = Boolean(parsed && (parsed.missing.length > 0 || !parsed.rows.length));
  if (!canImport && !open) return null;
  return <>
    {canImport && <Button icon={Upload} disabled={disabled} data-ai-sensitive="false" onClick={() => setOpen(true)}>{uiText(buttonLabel)}</Button>}
    <Drawer open={open} size="xl" onClose={close} preserveTitle title={ui`批量导入${uiText(label)}`} sub={uiText(kind === 'openingReceivable' ? '期初未收客户欠款 · 整批校验' : kind === 'openingPayable' ? '期初未付供应商票据 · 整批校验' : '整批校验，全部通过才导入')}
      footer={<><Button onClick={close} disabled={busy}>{uiText("关闭")}</Button><Button variant="primary" disabled={!!blocked} title={blocked || undefined} onClick={() => void submit()}>{parsed?.rows.length ? ui`导入 ${parsed.rows.length} 行` : uiText('导入')}</Button></>}>
      <ol className="mist-import-steps" style={{ display: 'grid', gap: 12, margin: 0, paddingLeft: 18 }}>
        <li>{uiText("下载模板，按“填写说明”逐行填写（带 * 的列必填）。也可直接用已有表格，只要表头与模板列名一致。")}<div style={{ marginTop: 6 }}><Button icon={FileSpreadsheet} disabled={downloading} onClick={() => void handleDownloadTemplate()}>{ui`下载${uiText(label)}模板`}</Button></div></li>
        <li>{uiText("选择填好的 Excel（.xlsx / .xls）或 CSV 文件。")}<div className="mist-row" style={{ marginTop: 6, gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><Button icon={Upload} disabled={busy || parsing || wsLocked || !canImport} onClick={() => input.current?.click()}>{uiText("选择文件")}</Button>{parsed && <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{parsed.file} · <span style={{ whiteSpace: 'nowrap' }}>{ui`共 ${parsed.rows.length} 行`}</span></span>}{canAiChat && canImport && lastFile && !busy && !parsing && !wsLocked && !showStructuredDiagnostics && !error && <Button size="sm" variant="ai" icon={Sparkles} data-base-import-xiaozhu onClick={handoffToXiaozhu}>{uiText('交给小竹 AI 解析此表格')}</Button>}</div>
          {parsed && parsed.sheetNames && parsed.sheetNames.length >= 2 && (
            <div className="mist-row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }} data-base-import-sheet-picker>
              <span className="mist-cell-sub">{uiText('工作表')}</span>
              <div style={{ minWidth: 160 }}>
                <Select
                  aria-label={uiText('切换工作表')}
                  value={parsed.activeSheet ?? parsed.sheetNames[0]}
                  disabled={busy || parsing || wsLocked || !canImport}
                  options={parsed.sheetNames.map(name => ({ value: name, label: name, preserveLabel: true }))}
                  onChange={e => {
                    const nextSheet = e.target.value;
                    chooseEpochRef.current++;
                    setParsing(false);
                    clearDrawerError();
                    setDoneCount(null);
                    try {
                      const matrix = parsed.selectSheet ? parsed.selectSheet(nextSheet) : parsed.sheets?.[nextSheet];
                      if (!matrix) {
                        importLockRef.current = null;
                        setParsed({ ...parsed, rows: [], missing: [], duplicateRequiredErrors: [], invalidDates: [], activeSheet: nextSheet });
                        setError('工作表切换失败');
                        return;
                      }
                      const nextParsed = parseImportTable(kind, matrix, parsed.file, { date1904: parsed.date1904 });
                      importLockRef.current = revLock.capture();
                      setParsed({
                        ...nextParsed,
                        sheetNames: parsed.sheetNames,
                        activeSheet: nextSheet,
                        selectSheet: parsed.selectSheet,
                        sheets: parsed.sheets,
                      });
                    } catch (problem) {
                      importLockRef.current = null;
                      setParsed({ ...parsed, rows: [], missing: [], duplicateRequiredErrors: [], invalidDates: [], activeSheet: nextSheet });
                      setError(problem instanceof Error ? problem.message : '工作表切换失败');
                    }
                  }}
                />
              </div>
            </div>
          )}
          <input ref={input} hidden type="file" accept="text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,.xlsx,.xls,.csv" aria-label={ui`${uiText(label)}导入文件`} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void choose(file); }} /></li>
        <li>{uiText("核对预览后导入。编码重复、必填缺失、负责人或供应商对不上时整批不导入，并逐行列出原因，改好后重新选择文件即可。")}</li>
      </ol>
      {kind === 'product' && <p style={{ marginTop: 12 }}>{uiText("产品关联供应商时，请先导入供应商。")}</p>}
      {importPermBlock && <Banner tone="bad" title={uiText('无法导入')}>{importPermBlock}</Banner>}
      {kind === 'openingPayable' && <p style={{ marginTop: 12 }}>{uiText("请先导入供应商。每张供应商发票一行，只填截至启用日仍未付的余额；已付清的不必登记。之后按票据照常申请付款、登记付款分配，计入应付账龄与期末调汇。启用前的出口退税不在本系统申报。")}</p>}
      {kind === 'openingReceivable' && <p style={{ marginTop: 12 }}>{uiText("请先导入客户。每张发票一行，只填截至启用日仍未收回的余额；已收清的不必登记。之后到账照常在“收款与核销”核销，催收、对账单、账龄与期末调汇一并计入。")}</p>}
      {parsed?.duplicateWarnings.length ? (
        <Banner tone="warn" title={uiText('表头匹配提醒')}>
          <span className="mist-col" style={{ gap: 4 }}>
            {parsed.duplicateWarnings.map((w, idx) => <span key={idx}>{w}</span>)}
          </span>
        </Banner>
      ) : null}
      {parsed?.ignored.length && !showStructuredDiagnostics ? <Banner tone="warn" title={uiText("以下列不在模板中，将被忽略")} preserveText>{parsed.ignored.join(sep)}</Banner> : null}
      {parsed && parsed.invalidDates.length > 0 && (
        <Banner tone="bad" preserveTitle title={ui`存在 ${parsed.invalidDates.length} 处无效日期，请修正后重新导入`}>
          <span style={{ whiteSpace: 'pre-wrap' }}>
            {[
              ...invalidDateLines,
              ...(parsed.invalidDates.length > 30 ? [ui`……另有 ${parsed.invalidDates.length - 30} 行`] : []),
            ].join('\n')}
          </span>
        </Banner>
      )}
      {parsed && blocked && !busy && (parsed.missing.length > 0 || !parsed.rows.length || parsed.rows.length > MIST_IMPORT_MAX_ROWS || !parsed.invalidDates.length) && (
        <Banner
          tone="warn"
          preserveTitle
          title={blocked}
          actions={
            showStructuredDiagnostics && canAiChat && lastFile ? (
              <Button size="sm" variant="ai" icon={Sparkles} data-base-import-xiaozhu onClick={handoffToXiaozhu}>
                {uiText('交给小竹 AI 解析此表格')}
              </Button>
            ) : undefined
          }
        >
          {showStructuredDiagnostics && (
            <span className="mist-col" style={{ gap: 4 }} data-base-import-diagnostics>
              {parsed.detectedHeaderRow > 0 && (
                <span>{ui`探测表头第 ${parsed.detectedHeaderRow} 行`}</span>
              )}
              <span>
                {uiText('已识别列')}：
                {parsed.mapped.length > 0
                  ? parsed.mapped.map(item => `${item.header} → ${uiText(item.label)}`).join(sep)
                  : uiText('无')}
              </span>
              {parsed.ignored.length > 0 && (
                <span>{uiText('未识别列')}：{parsed.ignored.join(sep)}</span>
              )}
              {parsed.missing.length > 0 && (
                <span>{uiText('缺失必需列')}：{parsed.missing.map(name => uiText(name)).join(sep)}</span>
              )}
            </span>
          )}
        </Banner>
      )}
      {preview.length > 0 && shown.length > 0 && <div style={{ marginTop: 12 }}><div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}><table className="mist-mini-table" aria-label={uiText("导入预览")} style={{ width: '100%', minWidth: 'max-content', borderCollapse: 'collapse' }}>
        <thead><tr><th style={{ textAlign: 'left', whiteSpace: 'nowrap', padding: '6px 10px' }}>{uiText("行")}</th>{shown.map(f => <th key={f.key} style={{ textAlign: 'left', whiteSpace: 'nowrap', padding: '6px 10px' }}>{uiText(f.label)}</th>)}</tr></thead>
        <tbody>{preview.map(r => <tr key={r.__row}><td style={{ whiteSpace: 'nowrap', padding: '6px 10px' }}>{r.__row}</td>{shown.map(f => <td key={f.key} style={{ whiteSpace: 'nowrap', padding: '6px 10px' }}>{r[f.key]}</td>)}</tr>)}</tbody>
      </table></div>{parsed!.rows.length > preview.length && <small style={{ display: 'block', marginTop: 6 }}>{ui`仅显示前 ${preview.length} 行`}</small>}</div>}
      {error && (
        <Banner
          tone="bad"
          title={uiText("导入未执行")}
          actions={
            canAiChat && lastFile && !busy ? (
              <Button size="sm" variant="ai" icon={Sparkles} data-base-import-xiaozhu onClick={handoffToXiaozhu}>
                {uiText('交给小竹 AI 解析此表格')}
              </Button>
            ) : undefined
          }
        >
          <span style={{ whiteSpace: 'pre-wrap' }}>{formatBaseDataImportError(error)}</span>
        </Banner>
      )}
      {doneCount !== null && <Banner tone="ok" preserveTitle title={ui`已导入 ${doneCount} 条${uiText(label)}`} />}
    </Drawer>
    {unsaved.dialog}
  </>;
}
